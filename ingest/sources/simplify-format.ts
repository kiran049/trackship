// Parser for the `.github/scripts/listings.json` format used by
// SimplifyJobs/Summer20XX-Internships and its forks (e.g. vanshb03).

import { mapCategory } from '../normalize/category.ts';
import { hasUpcomingTerm, inferYear, normalizeTerms, termsFromText } from '../normalize/terms.ts';
import type { RawListing } from '../types.ts';

export interface SimplifyRow {
  id: string;
  company_name: string;
  title: string;
  url: string;
  locations?: string[];
  active: boolean;
  is_visible?: boolean;
  /** Unix seconds */
  date_posted?: number;
  /** Unix seconds */
  date_updated?: number;
  category?: string;
  /** Simplify: ["Summer 2027"], ["N/A"] */
  terms?: string[];
  /** vanshb03: "Summer" | "Fall" | "Spring/Summer" ... (no year) */
  season?: string | null;
  sponsorship?: string;
  degrees?: string[];
}

export interface ParseOptions {
  now: Date;
  /** Drop closed rows last updated more than this many days ago. */
  closedRetentionDays: number;
  sourceUrl: (row: SimplifyRow) => string;
}

const iso = (unixSeconds: number | undefined) =>
  typeof unixSeconds === 'number' && unixSeconds > 0 ? new Date(unixSeconds * 1000).toISOString() : null;

export function rowTerms(row: SimplifyRow, now: Date): string[] {
  let terms = normalizeTerms(row.terms);
  if (!terms.length && row.season) {
    terms = normalizeTerms(
      row.season
        .split(/[\/,&]/)
        .map((s) => inferYear(s, now))
        .filter((t): t is string => !!t),
    );
  }
  if (!terms.length) terms = termsFromText(row.title);
  return terms;
}

export function parseSimplifyRows(rows: readonly SimplifyRow[], opts: ParseOptions): RawListing[] {
  const cutoff = opts.now.getTime() - opts.closedRetentionDays * 86_400_000;
  const out: RawListing[] = [];
  for (const row of rows) {
    if (row.is_visible === false) continue;
    if (!row.id || !row.company_name || !row.title) continue;
    const updated = (row.date_updated ?? row.date_posted ?? 0) * 1000;
    if (!row.active && updated < cutoff) continue;

    const terms = rowTerms(row, opts.now);
    if (!hasUpcomingTerm(terms, opts.now)) continue;

    out.push({
      externalId: row.id,
      company: row.company_name.trim(),
      title: row.title.trim(),
      locations: (row.locations ?? []).map((l) => l.trim()).filter(Boolean),
      url: row.url || null,
      sourceUrl: opts.sourceUrl(row),
      status: row.active ? 'open' : 'closed',
      datePosted: iso(row.date_posted),
      closedAt: row.active ? null : iso(row.date_updated),
      terms,
      category: mapCategory(row.category),
      sponsorship: row.sponsorship && row.sponsorship !== 'Other' ? row.sponsorship : undefined,
      degrees: row.degrees?.length ? [...new Set(row.degrees)] : undefined,
    });
  }
  return out;
}
