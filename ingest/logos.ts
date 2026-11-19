// Company logos.
//
// 1. Work out each company's own website domain. Posting URLs are the main
//    clue: a careers page on stripe.com or careers.google.com gives the domain
//    away. URLs on job-board hosts (Greenhouse, Workday, iCIMS...) don't, which
//    is why a domain is only accepted when it resembles the company name.
//    config/company-domains.json fills in companies that only post on job boards.
// 2. Check once per domain that Google's favicon service has a real icon
//    (it answers 404 + a generic globe otherwise), and note whether it's only a
//    16px one. Results are cached in state, so later runs make almost no requests.
//
// The frontend shows the icon for listings with `domain` set (small ones at
// their native size so they stay crisp) and a letter avatar otherwise.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { mapLimit } from './http.ts';
import { normalizeCompany } from './normalize/text.ts';
import { logoUrl } from './logo-url.ts';
import type { Listing } from './types.ts';

export { logoUrl };

const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'co.nz', 'co.jp', 'co.kr', 'co.in', 'com.br', 'com.cn',
  'com.hk', 'com.sg', 'com.tw', 'com.mx', 'co.za', 'co.il', 'com.tr', 'com.ar', 'com.my', 'com.ph', 'co.id',
]);

/** "careers.google.com" -> "google.com", "jobs.bbc.co.uk" -> "bbc.co.uk". */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  return MULTI_PART_SUFFIXES.has(parts.slice(-2).join('.')) ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
}

const FILLER = new Set([
  'the', 'and', 'of', 'inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh',
  'ag', 'sa', 'group', 'holdings', 'technologies', 'technology', 'labs', 'systems', 'solutions', 'services',
  'international', 'global', 'usa', 'us', 'na',
]);
// Careers sites often wrap the brand: metacareers.com, datadoghq.com, joinhoney.com.
const LABEL_PREFIX = /^(join|careers|jobs|work|life|team|get|go|hello|try|use|meet)(?=[a-z0-9]{3})/;
const LABEL_SUFFIX = /(?<=[a-z0-9]{3})(careers|career|jobs|hq|inc|corp|app|team|group|usa|us|global|world|tech|ai|io)$/;

function fold(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function nameCandidates(company: string): Set<string> {
  const folded = fold(company).replace(/&/g, ' and ');
  const inParens = [...folded.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.replace(/[^a-z0-9]/g, ''));
  const words = folded.replace(/\(.*?\)/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
  const sig = words.filter((w) => !FILLER.has(w));
  return new Set([words.join(''), sig.join(''), sig[0] ?? '', ...inParens].filter((c) => c.length >= 2));
}

const initials = (company: string) =>
  fold(company)
    .replace(/\(.*?\)/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => w[0])
    .join('');

/** Does a domain's main label ("datadoghq", "metacareers", "gs") plausibly belong to this company? */
export function labelMatchesCompany(label: string, company: string): boolean {
  const base = label.replace(/-/g, '');
  const variants = new Set([base, base.replace(LABEL_PREFIX, ''), base.replace(LABEL_SUFFIX, '')]);
  const cands = nameCandidates(company);
  const abbr = initials(company);
  for (const v of variants) {
    if (abbr.length >= 2 && v === abbr) return true;
    for (const c of cands) {
      if (v === c) return true;
      if (c.length >= 4 && v.includes(c)) return true;
      if (v.length >= 4 && c.startsWith(v)) return true;
    }
  }
  return false;
}

/** The company's own domain if this posting URL is on it, else null. */
export function companyDomainCandidate(company: string, url: string | null | undefined): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (/^[\d.]+$|^\[/.test(host)) return null;
  const domain = registrableDomain(host);
  return labelMatchesCompany(domain.split('.')[0]!, company) ? domain : null;
}

/** normalizeCompany(name) -> most common matching domain across the company's listings. */
export function pickCompanyDomains(
  listings: readonly Pick<Listing, 'company' | 'url'>[],
  overrides: Record<string, string> = {},
): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const l of listings) {
    const d = companyDomainCandidate(l.company, l.url);
    if (!d) continue;
    const key = normalizeCompany(l.company);
    const v = votes.get(key) ?? new Map<string, number>();
    v.set(d, (v.get(d) ?? 0) + 1);
    votes.set(key, v);
  }
  const out = new Map<string, string>();
  for (const [key, v] of votes) out.set(key, [...v.entries()].sort((a, b) => b[1] - a[1])[0]![0]);
  for (const [name, domain] of Object.entries(overrides)) out.set(normalizeCompany(name), domain.toLowerCase());
  return out;
}

export async function loadDomainOverrides(): Promise<Record<string, string>> {
  const path = process.env.COMPANY_DOMAINS_PATH ?? resolve(import.meta.dirname, 'config/company-domains.json');
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, string>;
    return Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('$')));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- icon checks

export interface LogoCheck {
  ok: boolean;
  /** Icon is under 32px wide. */
  small?: boolean;
  /** Host the icon was found under, when it isn't the bare domain (e.g. "www.bp.com"). */
  host?: string;
  checkedAt: string;
}

const RECHECK_OK_DAYS = 30;
const RECHECK_MISSING_DAYS = 7;
const DAY = 86_400_000;

/** Width from a PNG header, or null for other formats. */
function pngWidth(buf: Uint8Array): number | null {
  const sig = [0x89, 0x50, 0x4e, 0x47];
  if (buf.length < 24 || sig.some((b, i) => buf[i] !== b)) return null;
  return new DataView(buf.buffer, buf.byteOffset).getUint32(16);
}

async function checkIcon(fetchImpl: typeof fetch, domain: string): Promise<Omit<LogoCheck, 'checkedAt'>> {
  // Google sometimes only knows a site under www. (bp.com 404s, www.bp.com doesn't).
  for (const host of domain.startsWith('www.') ? [domain] : [domain, `www.${domain}`]) {
    const res = await fetchImpl(logoUrl(host), { signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const width = pngWidth(new Uint8Array(await res.arrayBuffer()));
    return {
      ok: true,
      ...(width !== null && width < 32 && { small: true }),
      ...(host !== domain && { host }),
    };
  }
  return { ok: false };
}

export interface AttachLogosOptions {
  cache: Record<string, LogoCheck>;
  overrides?: Record<string, string>;
  fetch?: typeof fetch;
  now?: Date;
  /** Max icon checks per run, so a cold start stays bounded. */
  limit?: number;
  log?: (...args: unknown[]) => void;
}

/** Sets `listing.domain` (+ `logoSmall`) where a real icon exists. Mutates listings and cache. */
export async function attachLogos(listings: Listing[], opts: AttachLogosOptions): Promise<void> {
  const { cache, now = new Date(), limit = 2000, log = () => {} } = opts;
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const domains = pickCompanyDomains(listings, opts.overrides);

  const stale = (c: LogoCheck | undefined) =>
    !c || now.getTime() - Date.parse(c.checkedAt) > (c.ok ? RECHECK_OK_DAYS : RECHECK_MISSING_DAYS) * DAY;
  const toCheck = [...new Set(domains.values())].filter((d) => stale(cache[d])).slice(0, limit);

  let failed = 0;
  await mapLimit(toCheck, 8, async (d) => {
    try {
      cache[d] = { ...(await checkIcon(fetchImpl, d)), checkedAt: now.toISOString() };
    } catch {
      failed++; // network hiccup: leave uncached, retry next run
    }
  });

  // Forget domains no company uses any more.
  const used = new Set(domains.values());
  for (const d of Object.keys(cache)) if (!used.has(d)) delete cache[d];

  let withLogo = 0;
  for (const l of listings) {
    const d = domains.get(normalizeCompany(l.company));
    const check = d ? cache[d] : undefined;
    delete l.domain;
    delete l.logoSmall;
    if (d && check?.ok) {
      l.domain = check.host ?? d;
      if (check.small) l.logoSmall = true;
      withLogo++;
    }
  }
  log(`${domains.size} company domains, ${toCheck.length} icons checked${failed ? ` (${failed} failed)` : ''}, ${withLogo}/${listings.length} listings with a logo`);
}
