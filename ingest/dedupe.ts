// Cross-source deduplication.
//
// Pass 1 — strong match: members whose canonical application URL is the same
//   are the same posting (Greenhouse job id, Lever/Ashby UUID, Workday path...).
// Pass 2 — fuzzy match: same normalized company + title, compatible terms and
//   overlapping locations, *from different sources*. Within one source, two rows
//   with the same title are distinct postings (e.g. one per city), so a group
//   never absorbs a second member from a source it already contains. Ambiguous
//   fuzzy matches (more than one candidate) are left unmerged: a visible
//   duplicate is better than a wrong merge.

export interface DedupeMember {
  /** `${sourceId}:${externalId}` — unique across everything. */
  key: string;
  sourceId: string;
  urlKey: string | null;
  companyKey: string;
  titleKey: string;
  terms: readonly string[];
  locations: readonly string[];
}

export interface Group<M extends DedupeMember> {
  members: M[];
  sourceIds: Set<string>;
  terms: Set<string>;
  cities: Set<string>;
}

const CITY_ALIASES: Record<string, string> = {
  nyc: 'new york',
  'new york city': 'new york',
  sf: 'san francisco',
  'sf bay area': 'san francisco',
  'bay area': 'san francisco',
  la: 'los angeles',
  dc: 'washington',
  'washington dc': 'washington',
};

/** "San Francisco, CA" -> "san francisco"; "Remote in USA" -> "remote". */
export function cityKey(loc: string): string {
  const first = loc.toLowerCase().split(',')[0]!.trim().replace(/\./g, '');
  if (/^remote\b/.test(first)) return 'remote';
  return CITY_ALIASES[first] ?? first;
}

/** URL keys that point at a generic page (careers home, search) rather than one posting. */
export function isWeakUrlKey(urlKey: string): boolean {
  if (/^(greenhouse|lever|ashby|workday):/.test(urlKey)) return false;
  const [hostPath, query] = urlKey.split('?');
  const segments = hostPath!.split('/').slice(1).filter(Boolean);
  if (query) return false;
  if (segments.length === 0) return true;
  return segments.length === 1 && /^(careers?|jobs?|students?|university|early-?careers?|internships?|search|opportunities)$/.test(segments[0]!);
}

function newGroup<M extends DedupeMember>(m: M): Group<M> {
  return {
    members: [m],
    sourceIds: new Set([m.sourceId]),
    terms: new Set(m.terms),
    cities: new Set(m.locations.map(cityKey)),
  };
}

function absorb<M extends DedupeMember>(g: Group<M>, other: Group<M>) {
  g.members.push(...other.members);
  for (const s of other.sourceIds) g.sourceIds.add(s);
  for (const t of other.terms) g.terms.add(t);
  for (const c of other.cities) g.cities.add(c);
}

const intersects = <T>(a: Set<T>, b: Set<T>) => {
  for (const x of a) if (b.has(x)) return true;
  return false;
};

function termsCompatible(a: Set<string>, b: Set<string>) {
  return a.size === 0 || b.size === 0 || intersects(a, b);
}

function locationsCompatible(a: Set<string>, b: Set<string>) {
  return a.size === 0 || b.size === 0 || intersects(a, b);
}

/**
 * Members must be pre-sorted by source priority (best source first); the first
 * member of each returned group is its primary.
 */
export function dedupe<M extends DedupeMember>(members: readonly M[]): Group<M>[] {
  // Pass 1: URL
  const byUrl = new Map<string, Group<M>[]>();
  const groups: Group<M>[] = [];
  for (const m of members) {
    const key = m.urlKey && !isWeakUrlKey(m.urlKey) ? m.urlKey : null;
    if (key) {
      const candidates = byUrl.get(key) ?? [];
      // Same source + same URL + different title = distinct roles on a shared page.
      const target = candidates.find(
        (g) => !g.sourceIds.has(m.sourceId) || g.members.some((x) => x.sourceId === m.sourceId && x.titleKey === m.titleKey),
      );
      if (target) {
        absorb(target, newGroup(m));
        continue;
      }
      const g = newGroup(m);
      candidates.push(g);
      byUrl.set(key, candidates);
      groups.push(g);
    } else {
      groups.push(newGroup(m));
    }
  }

  // Pass 2: company + title
  const byName = new Map<string, Group<M>[]>();
  const out: Group<M>[] = [];
  for (const g of groups) {
    const primary = g.members[0]!;
    if (!primary.companyKey || !primary.titleKey) {
      out.push(g);
      continue;
    }
    const nameKey = `${primary.companyKey}|${primary.titleKey}`;
    const existing = byName.get(nameKey) ?? [];
    let candidates = existing.filter((c) => !intersects(c.sourceIds, g.sourceIds) && termsCompatible(c.terms, g.terms));
    if (candidates.length > 1) candidates = candidates.filter((c) => locationsCompatible(c.cities, g.cities) && c.cities.size && g.cities.size);
    else candidates = candidates.filter((c) => locationsCompatible(c.cities, g.cities));
    if (candidates.length === 1) {
      absorb(candidates[0]!, g);
      continue;
    }
    existing.push(g);
    byName.set(nameKey, existing);
    out.push(g);
  }
  return out;
}
