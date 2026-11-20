// Pure pipeline steps: reconcile a source's fetch with its previous state, then
// normalize + dedupe all stored entries into the Listing[] the frontend reads.

import { createHash } from 'node:crypto';
import { dedupe, type DedupeMember } from './dedupe.ts';
import type { LogoCheck } from './logos.ts';
import { inferCategory } from './normalize/category.ts';
import { regionsOf, splitLocations, workModeOf } from './normalize/location.ts';
import { hasUpcomingTerm, sortTerms, termsFromText } from './normalize/terms.ts';
import { cleanText, normalizeCompany, normalizeTitle } from './normalize/text.ts';
import { canonicalUrlKey, cleanUrl } from './normalize/url.ts';
import type { FetchResult, Listing, RawListing, Source } from './types.ts';

export const CLOSED_RETENTION_DAYS = 30;
const DAY = 86_400_000;

export interface StoredEntry extends RawListing {
  sourceId: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface SourceState {
  entries: Record<string, StoredEntry>;
  /** Free-form per-source data (cursors, caches). */
  scratch: Record<string, unknown>;
  lastSuccessAt?: string;
  /** Outcome of the last run that actually fetched, so it stays visible while the source waits for its schedule. */
  lastRun?: { at: string; status: 'ok' | 'error'; message?: string };
}

export interface State {
  version: 1;
  sources: Record<string, SourceState>;
  /** memberKey (`source:externalId`) -> listing id, so ids survive merges/splits. */
  ids: Record<string, string>;
  /** domain -> whether a real favicon exists (see logos.ts). */
  logos?: Record<string, LogoCheck>;
}

export const emptyState = (): State => ({ version: 1, sources: {}, ids: {}, logos: {} });

const minIso = (a: string, b: string) => (a < b ? a : b);

/**
 * Merge one source's fetch result into its stored entries.
 * - New entries get firstSeenAt = now (or datePosted on the very first run, so
 *   a fresh install doesn't flag thousands of rows as "New").
 * - Snapshot sources: entries that vanished are marked closed (unless their
 *   prefix failed to fetch this run).
 * - Incremental sources: vanished entries are simply kept.
 * - Closed entries older than the retention window are pruned.
 */
export function reconcile(
  prev: Record<string, StoredEntry> | undefined,
  result: FetchResult,
  source: Pick<Source, 'id' | 'mode'>,
  now: Date,
): Record<string, StoredEntry> {
  const nowIso = now.toISOString();
  const bootstrap = !prev || Object.keys(prev).length === 0;
  const next: Record<string, StoredEntry> = {};

  for (const l of result.listings) {
    const old = prev?.[l.externalId];
    const firstSeenAt = old?.firstSeenAt ?? (bootstrap && l.datePosted ? minIso(l.datePosted, nowIso) : nowIso);
    next[l.externalId] = {
      ...l,
      sourceId: source.id,
      firstSeenAt,
      lastSeenAt: nowIso,
      closedAt: l.status === 'closed' ? (l.closedAt ?? old?.closedAt ?? nowIso) : null,
    };
  }

  const preserve = result.preservePrefixes ?? [];
  for (const [id, old] of Object.entries(prev ?? {})) {
    if (next[id]) continue;
    if (source.mode === 'incremental' || preserve.some((p) => id.startsWith(p)) || old.status === 'closed') {
      next[id] = old;
    } else {
      next[id] = { ...old, status: 'closed', closedAt: nowIso };
    }
  }

  const cutoff = now.getTime() - CLOSED_RETENTION_DAYS * DAY;
  for (const [id, e] of Object.entries(next)) {
    if (e.status === 'closed' && e.closedAt && Date.parse(e.closedAt) < cutoff) delete next[id];
  }
  return next;
}

interface Member extends DedupeMember {
  entry: StoredEntry;
  company: string;
  title: string;
}

function toMember(e: StoredEntry): Member {
  const company = cleanText(e.company) || 'Unknown';
  const title = cleanText(e.title) || 'Internship';
  const locations = splitLocations(e.locations);
  const terms = e.terms?.length ? e.terms : termsFromText(title);
  return {
    key: `${e.sourceId}:${e.externalId}`,
    sourceId: e.sourceId,
    urlKey: canonicalUrlKey(e.url),
    companyKey: e.parseFailed ? '' : normalizeCompany(company),
    titleKey: e.parseFailed ? '' : normalizeTitle(title),
    terms,
    locations,
    entry: { ...e, locations, terms },
    company,
    title,
  };
}

const shortHash = (s: string) => createHash('sha1').update(s).digest('base64url').slice(0, 10);

export interface BuildOptions {
  now: Date;
  /** Source ids in priority order; earlier sources supply company/title/url. */
  priority: string[];
  labels: Record<string, string>;
  /** Sources whose open/closed flag is trustworthy (snapshot sources). */
  authoritative: Set<string>;
  /** Mutated: memberKey -> listing id. */
  ids: Record<string, string>;
}

export function buildListings(entries: StoredEntry[], opts: BuildOptions): Listing[] {
  const rank = (id: string) => {
    const i = opts.priority.indexOf(id);
    return i === -1 ? opts.priority.length : i;
  };
  const members = entries
    .map(toMember)
    .sort((a, b) => rank(a.sourceId) - rank(b.sourceId) || a.entry.firstSeenAt.localeCompare(b.entry.firstSeenAt) || a.key.localeCompare(b.key));

  const groups = dedupe(members);
  const usedIds = new Set<string>();
  const nextIds: Record<string, string> = {};
  const cutoff = opts.now.getTime() - CLOSED_RETENTION_DAYS * DAY;
  const listings: Listing[] = [];

  for (const g of groups) {
    const ms = g.members;
    const primary = ms[0]!;
    const p = primary.entry;

    // Stable id: reuse the first previously-assigned id among members.
    let id = ms.map((m) => opts.ids[m.key]).find((x): x is string => !!x && !usedIds.has(x));
    if (!id) {
      id = shortHash(primary.key);
      while (usedIds.has(id)) id = shortHash(id);
    }
    usedIds.add(id);
    for (const m of ms) nextIds[m.key] = id;

    const authoritative = ms.filter((m) => opts.authoritative.has(m.sourceId));
    const statusPool = authoritative.length ? authoritative : ms;
    const open = statusPool.some((m) => m.entry.status === 'open');
    const closedAt = open
      ? undefined
      : statusPool.map((m) => m.entry.closedAt).filter((x): x is string => !!x).sort().at(-1);
    if (!open && closedAt && Date.parse(closedAt) < cutoff) continue;

    const terms = sortTerms([...new Set(ms.flatMap((m) => m.terms))]);
    if (!hasUpcomingTerm(terms, opts.now)) continue;

    const locations = primary.locations.length ? [...primary.locations] : [...new Set(ms.flatMap((m) => m.locations))];

    const seenSources = new Set<string>();
    const sources = ms
      .filter((m) => !seenSources.has(m.sourceId) && seenSources.add(m.sourceId))
      .map((m) => ({ id: m.sourceId, label: opts.labels[m.sourceId] ?? m.sourceId, url: m.entry.sourceUrl }));

    const urlMember = ms.find((m) => m.entry.url);
    const datePosted = ms.map((m) => m.entry.datePosted).filter((x): x is string => !!x).sort()[0] ?? null;
    const workMode =
      ms.map((m) => m.entry.workMode).find((w) => w && w !== 'unknown') ?? workModeOf(locations);
    const parseFailed = ms.every((m) => m.entry.parseFailed);

    listings.push({
      id,
      company: primary.company,
      title: primary.title,
      locations,
      regions: regionsOf(locations),
      workMode,
      terms,
      category: ms.map((m) => m.entry.category).find(Boolean) ?? inferCategory(primary.title),
      url: urlMember?.entry.url ? cleanUrl(urlMember.entry.url) : p.sourceUrl,
      sources,
      datePosted,
      firstSeenAt: ms.map((m) => m.entry.firstSeenAt).sort()[0]!,
      lastSeenAt: ms.map((m) => m.entry.lastSeenAt).sort().at(-1)!,
      status: open ? 'open' : 'closed',
      ...(closedAt ? { closedAt } : {}),
      ...(pick(ms, 'sponsorship') ? { sponsorship: pick(ms, 'sponsorship') } : {}),
      ...(ms.find((m) => m.entry.degrees?.length) ? { degrees: ms.find((m) => m.entry.degrees?.length)!.entry.degrees } : {}),
      ...(parseFailed ? { parseFailed: true, raw: p.raw } : {}),
    });
  }

  // Replace the id map so it only references live members.
  for (const k of Object.keys(opts.ids)) delete opts.ids[k];
  Object.assign(opts.ids, nextIds);

  const postedAt = (l: Listing) => l.datePosted ?? l.firstSeenAt;
  return listings.sort((a, b) => postedAt(b).localeCompare(postedAt(a)) || a.company.localeCompare(b.company));
}

function pick(ms: Member[], field: 'sponsorship'): string | undefined {
  return ms.map((m) => m.entry[field]).find(Boolean);
}
