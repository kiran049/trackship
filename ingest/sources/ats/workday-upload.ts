// Workday results uploaded from the site owner's computer (`npm run push:workday`),
// for servers whose IP Workday refuses. The server checks every upload against
// the watchlist before saving it, and the Workday source in upload mode
// (WORKDAY_MODE=upload) reads the latest one instead of contacting Workday.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RawListing } from '../../types.ts';
import type { WatchedCompany } from './common.ts';
import { parseWorkdayUrl } from './workday.ts';

export interface WorkdayUpload {
  /** When the push script fetched from Workday. */
  fetchedAt: string;
  /** When the server accepted the upload. */
  uploadedAt: string;
  listings: RawListing[];
  /** externalId prefixes of sites that failed in that fetch: keep their listings as they were. */
  preservePrefixes: string[];
}

export const MAX_UPLOAD_LISTINGS = 5000;

export const uploadPath = (dataDir: string) => join(dataDir, 'uploads', 'workday.json');

export class UploadError extends Error {}

// Control and invisible formatting characters (bidi overrides, zero-width).
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return s && s.length <= max ? s : null;
};

/**
 * Check an upload against the watchlist: every listing must belong to a watched
 * Workday site, under that site's company name, and link only to that site.
 * So even with a leaked token, nobody can put other companies or links on the
 * public page. Bad listings are dropped and counted; a malformed body is rejected.
 */
export function validateUpload(
  body: unknown,
  watchlist: WatchedCompany[],
  now: Date,
): { fetchedAt: string; listings: RawListing[]; preservePrefixes: string[]; dropped: number } {
  const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
  if (!b || !Array.isArray(b.listings)) throw new UploadError('Expected { fetchedAt, listings: [...], preservePrefixes: [...] }.');
  if (b.listings.length > MAX_UPLOAD_LISTINGS) throw new UploadError(`At most ${MAX_UPLOAD_LISTINGS} listings per upload.`);
  const fetchedAt = typeof b.fetchedAt === 'string' ? Date.parse(b.fetchedAt) : NaN;
  if (Number.isNaN(fetchedAt) || fetchedAt > now.getTime() + 5 * 60_000 || now.getTime() - fetchedAt > 2 * 86_400_000) {
    throw new UploadError('fetchedAt must be a time within the last two days.');
  }

  // tenant -> the watched site it belongs to
  const sites = new Map<string, { name: string; origin: string; site: string }>();
  for (const c of watchlist) {
    const s = c.ats === 'workday' ? parseWorkdayUrl(c.token) : null;
    if (s) sites.set(s.tenant, { name: c.name, origin: s.origin, site: s.site });
  }
  const linkOk = (v: unknown, origin: string, site: string) => {
    if (typeof v !== 'string' || v.length > 600) return false;
    try {
      const u = new URL(v);
      return u.origin === origin && u.pathname.startsWith(`/${site}/`) && !u.username && !u.password;
    } catch {
      return false;
    }
  };

  const listings: RawListing[] = [];
  let dropped = 0;
  for (const raw of b.listings as unknown[]) {
    const l = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const externalId = text(l.externalId, 300);
    const tenant = externalId?.split(':')[0] ?? '';
    const site = sites.get(tenant);
    const title = text(l.title, 300);
    const locations = Array.isArray(l.locations) && l.locations.length <= 30 ? l.locations.map((x) => text(x, 200)) : null;
    const terms = l.terms === undefined ? [] : Array.isArray(l.terms) && l.terms.length <= 10 ? l.terms.map((x) => text(x, 40)) : null;
    const posted = l.datePosted == null ? null : typeof l.datePosted === 'string' ? Date.parse(l.datePosted) : NaN;
    const ok =
      externalId &&
      site &&
      l.company === site.name &&
      title &&
      locations?.every(Boolean) &&
      terms?.every(Boolean) &&
      linkOk(l.url, site.origin, site.site) &&
      linkOk(l.sourceUrl, site.origin, site.site) &&
      l.status === 'open' &&
      (posted === null || (!Number.isNaN(posted) && posted <= now.getTime() + 86_400_000));
    if (!ok) {
      dropped++;
      continue;
    }
    listings.push({
      externalId: externalId!,
      company: site!.name,
      title: title!,
      locations: locations as string[],
      url: l.url as string,
      sourceUrl: l.sourceUrl as string,
      status: 'open',
      datePosted: posted === null ? null : new Date(posted).toISOString(),
      terms: terms as string[],
    });
  }

  const prefixes = Array.isArray(b.preservePrefixes) ? b.preservePrefixes : [];
  const preservePrefixes = prefixes.filter((p): p is string => typeof p === 'string' && p.endsWith(':') && sites.has(p.slice(0, -1)));
  return { fetchedAt: new Date(fetchedAt).toISOString(), listings, preservePrefixes, dropped };
}

export async function writeUpload(dataDir: string, upload: WorkdayUpload): Promise<void> {
  const path = uploadPath(dataDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(upload));
  await rename(`${path}.tmp`, path);
}

/** The saved upload's modification time (ms), or null if there isn't one. Cheap: for the schedule check. */
export function uploadVersion(dataDir: string): number | null {
  const path = uploadPath(dataDir);
  return existsSync(path) ? statSync(path).mtimeMs : null;
}

export function readUpload(dataDir: string): WorkdayUpload | null {
  const path = uploadPath(dataDir);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8')) as WorkdayUpload;
}
