// Workday career sites: https://{tenant}.wd{N}.myworkdayjobs.com/{site}
//
// A career site's own search page calls POST /wday/cxs/{tenant}/{site}/jobs
// (public, no login), which is what we use. robots.txt on these sites allows
// the public career pages. Unlike Greenhouse/Lever/Ashby this isn't a published
// API, so we keep the load low:
//   - only intern postings: the site's own "intern" job-type filter when it has
//     one, otherwise its "intern" search, capped at MAX_PAGES
//   - one site at a time, a pause between requests, our honest user agent
//   - every WORKDAY_INTERVAL_HOURS (default 3), not every ingest run
//
// WORKDAY_MODE=upload makes this source never contact Workday and instead apply
// the latest `npm run push:workday` upload (see workday-upload.ts): for servers
// whose IP Workday refuses with 429.
//
// Watchlist entries use the career site URL as the token, copied from the browser:
//   { "name": "NVIDIA", "ats": "workday", "token": "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite" }

import { fetchJson, HttpError } from '../../http.ts';
import { dataDir } from '../../paths.ts';
import { splitLocations } from '../../normalize/location.ts';
import { termsFromText } from '../../normalize/terms.ts';
import type { RawListing, Source } from '../../types.ts';
import { atsSource, isTechInternship, type WatchedCompany } from './common.ts';
import { readUpload, uploadVersion } from './workday-upload.ts';

const PAGE_SIZE = 20; // Workday's maximum
const MAX_PAGES = 15; // 300 postings per site per run
const PAUSE_MS = 700;
const DAY = 86_400_000;

export interface WorkdaySite {
  /** e.g. https://nvidia.wd5.myworkdayjobs.com */
  origin: string;
  tenant: string;
  site: string;
}

/** Parse a career site URL; tolerates a locale segment and trailing paths. */
export function parseWorkdayUrl(url: string): WorkdaySite | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const segs = u.pathname.split('/').filter((s) => s && !/^[a-z]{2}-[A-Z]{2}$/.test(s));
  const host = u.hostname.toLowerCase();
  const jobs = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/);
  if (jobs && segs[0]) return { origin: `https://${host}`, tenant: jobs[1]!, site: segs[0] };
  // https://wd1.myworkdaysite.com/recruiting/{tenant}/{site}
  if (/^wd\d+\.myworkdaysite\.com$/.test(host) && segs[0] === 'recruiting' && segs[1] && segs[2]) {
    return { origin: `https://${host}`, tenant: segs[1], site: segs[2] };
  }
  return null;
}

interface FacetValue {
  descriptor?: string;
  id?: string;
  count?: number;
  facetParameter?: string;
  values?: FacetValue[];
}
interface Facet {
  facetParameter?: string;
  descriptor?: string;
  values?: FacetValue[];
}
export interface WorkdayPosting {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}
export interface WorkdayPage {
  total?: number;
  jobPostings?: WorkdayPosting[];
  facets?: Facet[];
}

// Not "university"/"campus": sites use those for new-grad roles too.
const INTERN_VALUE = /\b(intern(ship)?s?|co-?ops?|students?|apprentice(ship)?s?)\b/i;
const TYPE_FACET = /type|time|worker|employ|category|class/i;

/**
 * The site's own job-type filter value for interns ("Intern (Fixed Term)",
 * "Internship", "Co-op/Intern", ...), if it has one. Location facets are ignored.
 */
export function findInternFacet(facets: Facet[] = []): { param: string; id: string; count: number } | null {
  let best: { param: string; id: string; count: number } | null = null;
  const visit = (param: string | undefined, label: string | undefined, values: FacetValue[] = []) => {
    if (!param || /location|site|country|region|city/i.test(param) || !TYPE_FACET.test(`${param} ${label ?? ''}`)) {
      for (const v of values) if (v.values) visit(v.facetParameter, v.descriptor, v.values);
      return;
    }
    for (const v of values) {
      if (v.values) visit(v.facetParameter, v.descriptor, v.values);
      else if (v.id && INTERN_VALUE.test(v.descriptor ?? '') && (v.count ?? 0) > (best?.count ?? 0)) {
        best = { param, id: v.id, count: v.count ?? 0 };
      }
    }
  };
  for (const f of facets) visit(f.facetParameter, f.descriptor, f.values);
  return best;
}

/** "Posted Today" / "Posted Yesterday" / "Posted 8 Days Ago" -> ISO date; "30+ Days Ago" -> null (unknown). */
export function postedOnToDate(text: string | undefined, now: Date): string | null {
  const t = (text ?? '').toLowerCase();
  if (/today/.test(t)) return now.toISOString();
  if (/yesterday/.test(t)) return new Date(now.getTime() - DAY).toISOString();
  const m = t.match(/(\d+)\s*\+?\s*days?/);
  if (!m || t.includes('+')) return null;
  return new Date(now.getTime() - Number(m[1]) * DAY).toISOString();
}

/** Workday's "US, CA, Santa Clara" style; "3 Locations" means "see the posting". */
const isLocationCount = (s: string | undefined) => /^\d+\s+locations?$/i.test((s ?? '').trim());

export function parseWorkday(
  postings: WorkdayPosting[],
  company: WatchedCompany,
  site: WorkdaySite,
  now: Date,
  details: Map<string, string[]> = new Map(),
): RawListing[] {
  return postings
    .filter((p) => p.title && p.externalPath && isTechInternship(p.title))
    .map((p) => {
      const url = `${site.origin}/${site.site}${p.externalPath}`;
      const locations = details.get(p.externalPath) ?? (isLocationCount(p.locationsText) ? [] : splitLocations(p.locationsText));
      return {
        externalId: `${site.tenant}:${p.bulletFields?.[0] ?? p.externalPath}`,
        company: company.name,
        title: p.title.trim(),
        locations,
        url,
        sourceUrl: url,
        status: 'open' as const,
        datePosted: postedOnToDate(p.postedOn, now),
        terms: termsFromText(p.title),
      };
    });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchWorkdaySite(
  fetchImpl: typeof fetch,
  company: WatchedCompany,
  now: Date,
  opts: { pauseMs?: number; log?: (...a: unknown[]) => void } = {},
): Promise<RawListing[]> {
  const site = parseWorkdayUrl(company.token);
  if (!site) throw new Error(`not a Workday career site URL: ${company.token}`);
  const pause = opts.pauseMs ?? PAUSE_MS;
  const api = `${site.origin}/wday/cxs/${site.tenant}/${site.site}`;
  const search = (body: object) =>
    fetchJson<WorkdayPage>(fetchImpl, `${api}/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: PAGE_SIZE, ...body }),
    });

  // First page of the "intern" search: also returns the site's filters.
  const first = await search({ appliedFacets: {}, offset: 0, searchText: 'intern' });
  const facet = findInternFacet(first.facets);
  const query = facet ? { appliedFacets: { [facet.param]: [facet.id] }, searchText: '' } : { appliedFacets: {}, searchText: 'intern' };
  const total = facet ? facet.count : (first.total ?? 0);

  // Keep the first search page either way (already fetched): it catches intern
  // roles a company filed under the wrong job type.
  const byPath = new Map((first.jobPostings ?? []).map((p) => [p.externalPath, p]));
  for (let page = facet ? 0 : 1; page < MAX_PAGES && page * PAGE_SIZE < total; page++) {
    await sleep(pause);
    const res = await search({ ...query, offset: page * PAGE_SIZE });
    if (!res.jobPostings?.length) break;
    for (const p of res.jobPostings) byPath.set(p.externalPath, p);
  }
  const postings = [...byPath.values()];

  // Postings listed as "N Locations": read the posting for the actual places (only matching roles).
  const details = new Map<string, string[]>();
  for (const p of postings) {
    if (!isLocationCount(p.locationsText) || !isTechInternship(p.title) || details.has(p.externalPath)) continue;
    await sleep(pause);
    try {
      const d = await fetchJson<{ jobPostingInfo?: { location?: string; additionalLocations?: string[] } }>(fetchImpl, `${api}${p.externalPath}`);
      const info = d.jobPostingInfo;
      details.set(p.externalPath, [info?.location, ...(info?.additionalLocations ?? [])].filter((x): x is string => !!x).flatMap((x) => splitLocations(x)));
    } catch (e) {
      opts.log?.(`  ${company.name}: couldn't read locations for ${p.title}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return parseWorkday(postings, company, site, now, details);
}

interface WorkdayScratch {
  /** Earliest time (ISO) of the next Workday run. */
  nextRunAt?: string;
  /** Upload mode: version (mtime) of the last upload already applied. */
  appliedUpload?: number;
}

/** WORKDAY_MODE=upload: never contact Workday; apply what `npm run push:workday` uploaded. */
const uploadMode = (env: Record<string, string | undefined>) => env.WORKDAY_MODE === 'upload';

/**
 * All Workday career sites share Workday's front door, and a 429 from it applies
 * to this server as a whole, not one employer. So the first 429 ends the run
 * and we wait at least a day (longer if Workday's Retry-After says so).
 */
export const RATE_LIMIT_BACKOFF_MS = 24 * 3_600_000;
const isRateLimited = (e: unknown): e is HttpError => e instanceof HttpError && e.status === 429;

const base = atsSource({
  id: 'workday',
  label: 'Workday',
  concurrency: 1,
  prefixOf: (company) => parseWorkdayUrl(company.token)?.tenant ?? company.token,
  stopOn: isRateLimited,
  fetchBoard: (ctx, company) => fetchWorkdaySite(ctx.fetch, company, ctx.now, { log: ctx.log }),
});

export const workday: Source = {
  ...base,
  enabled: (env) => (env.WORKDAY_ENABLED === '0' ? 'turned off (WORKDAY_ENABLED=0)' : true),
  due(env, state, now) {
    if (uploadMode(env)) {
      const version = uploadVersion(dataDir(env));
      if (version === null) return 'waiting for the first upload (npm run push:workday)';
      return version !== (state as WorkdayScratch).appliedUpload ? true : `waiting for the next upload (last one ${new Date(version).toISOString()})`;
    }
    if (env.WORKDAY_FORCE === '1') return true;
    const next = (state as WorkdayScratch).nextRunAt;
    return !next || Date.parse(next) <= now.getTime() ? true : `next run after ${next} (WORKDAY_FORCE=1 to run now)`;
  },
  async fetch(ctx) {
    const state = ctx.state as WorkdayScratch;
    if (uploadMode(ctx.env)) {
      const dir = dataDir(ctx.env);
      const version = uploadVersion(dir);
      const upload = readUpload(dir);
      if (!upload || version === null) throw new Error('no upload to apply (npm run push:workday)');
      state.appliedUpload = version;
      ctx.log(`applying upload fetched ${upload.fetchedAt}: ${upload.listings.length} listing(s)`);
      return { listings: upload.listings, preservePrefixes: upload.preservePrefixes };
    }
    const hours = Number(ctx.env.WORKDAY_INTERVAL_HOURS);
    const interval = (Number.isFinite(hours) && hours >= 1 ? hours : 3) * 3_600_000;
    state.nextRunAt = new Date(ctx.now.getTime() + interval).toISOString();
    try {
      return await base.fetch(ctx);
    } catch (e) {
      if (!isRateLimited(e)) throw e;
      const wait = Math.max(RATE_LIMIT_BACKOFF_MS, e.retryAfterMs ?? 0);
      state.nextRunAt = new Date(ctx.now.getTime() + wait).toISOString();
      throw new Error(`Workday is refusing requests from this server (HTTP 429), so no further sites were asked; trying again in ${Math.round(wait / 3_600_000)} h`);
    }
  },
};
