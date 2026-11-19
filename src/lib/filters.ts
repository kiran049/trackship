import type { Category, Listing, Region } from '../../ingest/types.ts';

export type Posted = 'all' | '24h' | '3d' | '7d';
export type Mine = 'all' | 'saved' | 'applied' | 'hidden';
export type Sort = 'newest' | 'company';
export type UserStatus = 'saved' | 'applied' | 'hidden';

export const UNSPECIFIED_TERM = 'Unspecified';
/** Location filter value for listings with no location, so they can be kept alongside e.g. US. */
export const UNSPECIFIED_REGION = 'Unspecified';
export type RegionFilter = Region | typeof UNSPECIFIED_REGION;

export interface Filters {
  q: string;
  /** Empty = all categories. */
  categories: Category[];
  sources: string[];
  regions: RegionFilter[];
  terms: string[];
  posted: Posted;
  hideClosed: boolean;
  mine: Mine;
  sort: Sort;
}

export const DEFAULT_FILTERS: Filters = {
  q: '',
  categories: ['Software'],
  sources: [],
  regions: [],
  terms: [],
  posted: 'all',
  hideClosed: true,
  mine: 'all',
  sort: 'newest',
};

const POSTED_MS: Record<Posted, number> = { all: Infinity, '24h': 86_400_000, '3d': 3 * 86_400_000, '7d': 7 * 86_400_000 };
export const NEW_WINDOW_MS = 86_400_000;

export const postedAt = (l: Listing) => l.datePosted ?? l.firstSeenAt;
export const isNew = (l: Listing, now: number) => now - Date.parse(l.firstSeenAt) < NEW_WINDOW_MS;
export const termsOf = (l: Listing) => (l.terms.length ? l.terms : [UNSPECIFIED_TERM]);
export const regionsOf = (l: Listing): RegionFilter[] => (l.regions.length ? l.regions : [UNSPECIFIED_REGION]);

/** Pre-lowercased search haystack per listing. */
export function haystack(l: Listing): string {
  return `${l.company} ${l.title} ${l.locations.join(' ')} ${l.terms.join(' ')}`.toLowerCase();
}

export type Facet = 'categories' | 'sources' | 'regions' | 'terms';

export interface Indexed {
  listing: Listing;
  hay: string;
  posted: number;
}

export function index(listings: Listing[]): Indexed[] {
  return listings.map((listing) => ({ listing, hay: haystack(listing), posted: Date.parse(postedAt(listing)) }));
}

function matches(
  item: Indexed,
  f: Filters,
  tokens: string[],
  statuses: Record<string, UserStatus>,
  now: number,
  skip?: Facet,
): boolean {
  const l = item.listing;
  for (const t of tokens) if (!item.hay.includes(t)) return false;
  if (skip !== 'categories' && f.categories.length && !f.categories.includes(l.category)) return false;
  if (skip !== 'sources' && f.sources.length && !l.sources.some((s) => f.sources.includes(s.id))) return false;
  if (skip !== 'regions' && f.regions.length && !regionsOf(l).some((r) => f.regions.includes(r))) return false;
  if (skip !== 'terms' && f.terms.length && !termsOf(l).some((t) => f.terms.includes(t))) return false;
  if (f.posted !== 'all' && now - item.posted > POSTED_MS[f.posted]) return false;
  if (f.hideClosed && l.status === 'closed') return false;
  const s = statuses[l.id];
  if (f.mine === 'all' ? s === 'hidden' : s !== f.mine) return false;
  return true;
}

export const tokenize = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

export function applyFilters(items: Indexed[], f: Filters, statuses: Record<string, UserStatus>, now: number): Listing[] {
  const tokens = tokenize(f.q);
  const out = items.filter((i) => matches(i, f, tokens, statuses, now)).map((i) => i.listing);
  if (f.sort === 'company') {
    out.sort((a, b) => a.company.localeCompare(b.company, undefined, { sensitivity: 'base' }) || a.title.localeCompare(b.title));
  } else {
    out.sort((a, b) => postedAt(b).localeCompare(postedAt(a)));
  }
  return out;
}

/** Option counts for a facet, applying every *other* filter. */
export function facetCounts(
  items: Indexed[],
  f: Filters,
  facet: Facet,
  statuses: Record<string, UserStatus>,
  now: number,
): Map<string, number> {
  const tokens = tokenize(f.q);
  const counts = new Map<string, number>();
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const i of items) {
    if (!matches(i, f, tokens, statuses, now, facet)) continue;
    const l = i.listing;
    if (facet === 'categories') bump(l.category);
    else if (facet === 'sources') new Set(l.sources.map((s) => s.id)).forEach(bump);
    else if (facet === 'regions') regionsOf(l).forEach(bump);
    else termsOf(l).forEach(bump);
  }
  return counts;
}

// ---- URL (de)serialization: only non-default values are written ----

const list = (v: string | null) => (v ? v.split(',').map(decodeURIComponent).filter(Boolean) : []);

export function filtersFromSearch(search: string): Filters {
  const p = new URLSearchParams(search);
  const f: Filters = { ...DEFAULT_FILTERS };
  if (p.has('q')) f.q = p.get('q') ?? '';
  if (p.has('cat')) f.categories = p.get('cat') === 'all' ? [] : (list(p.get('cat')) as Category[]);
  if (p.has('src')) f.sources = list(p.get('src'));
  if (p.has('region')) f.regions = list(p.get('region')) as RegionFilter[];
  if (p.has('term')) f.terms = list(p.get('term'));
  const posted = p.get('posted');
  if (posted === '24h' || posted === '3d' || posted === '7d') f.posted = posted;
  if (p.get('closed') === '1') f.hideClosed = false;
  const mine = p.get('list');
  if (mine === 'saved' || mine === 'applied' || mine === 'hidden') f.mine = mine;
  if (p.get('sort') === 'company') f.sort = 'company';
  return f;
}

export function filtersToSearch(f: Filters): string {
  const p = new URLSearchParams();
  const enc = (xs: string[]) => xs.map(encodeURIComponent).join(',');
  if (f.q) p.set('q', f.q);
  const sameCats =
    f.categories.length === DEFAULT_FILTERS.categories.length && f.categories.every((c) => DEFAULT_FILTERS.categories.includes(c));
  if (!sameCats) p.set('cat', f.categories.length ? enc(f.categories) : 'all');
  if (f.sources.length) p.set('src', enc(f.sources));
  if (f.regions.length) p.set('region', enc(f.regions));
  if (f.terms.length) p.set('term', enc(f.terms));
  if (f.posted !== 'all') p.set('posted', f.posted);
  if (!f.hideClosed) p.set('closed', '1');
  if (f.mine !== 'all') p.set('list', f.mine);
  if (f.sort !== 'newest') p.set('sort', f.sort);
  const s = p.toString().replace(/%2C/g, ',');
  return s ? `?${s}` : '';
}

export function isDefault(f: Filters): boolean {
  return filtersToSearch(f) === '';
}
