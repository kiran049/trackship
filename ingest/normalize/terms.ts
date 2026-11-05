// Internship terms ("Summer 2027", "Fall 2026", ...).

export const SEASONS = ['Winter', 'Spring', 'Summer', 'Fall'] as const;
export type Season = (typeof SEASONS)[number];

/** Month (1-12) a term starts and ends in. Winter = Jan–Apr (co-op convention). */
const SPAN: Record<Season, [number, number]> = {
  Winter: [1, 4],
  Spring: [1, 5],
  Summer: [5, 8],
  Fall: [9, 12],
};

function canonicalSeason(s: string): Season | null {
  const l = s.toLowerCase();
  if (l === 'autumn' || l === 'fall') return 'Fall';
  if (l === 'summer') return 'Summer';
  if (l === 'winter') return 'Winter';
  if (l === 'spring') return 'Spring';
  return null;
}

/** "summer 2027" / "Summer '27" / "2027 Summer" -> "Summer 2027"; anything else -> null. */
export function normalizeTerm(input: string): string | null {
  let seasonStr: string | undefined;
  let yearStr: string | undefined;
  const seasonFirst = input.match(/\b(summer|fall|autumn|winter|spring)\b[\s,\-–'’]*(20\d{2}|\d{2})\b/i);
  if (seasonFirst) [, seasonStr, yearStr] = seasonFirst;
  else {
    const yearFirst = input.match(/\b(20\d{2})\s*[\-–]?\s*(summer|fall|autumn|winter|spring)\b/i);
    if (yearFirst) [, yearStr, seasonStr] = yearFirst;
  }
  const season = canonicalSeason(seasonStr ?? '');
  if (!season || !yearStr) return null;
  const year = yearStr.length === 2 ? 2000 + Number(yearStr) : Number(yearStr);
  return `${season} ${year}`;
}

/** Normalize a list of source terms, dropping "N/A" and unknowns, deduped. */
export function normalizeTerms(terms: readonly string[] | undefined | null): string[] {
  const out = new Set<string>();
  for (const t of terms ?? []) {
    const n = normalizeTerm(t);
    if (n) out.add(n);
  }
  return sortTerms([...out]);
}

/** Find all terms mentioned in a title like "SWE Intern (Summer/Fall 2027)". */
export function termsFromText(text: string): string[] {
  const out = new Set<string>();
  // "Summer/Fall 2027", "Summer & Fall 2027"
  for (const m of text.matchAll(/\b((?:(?:summer|fall|autumn|winter|spring)\s*(?:\/|&|and|,|or)\s*)+)(summer|fall|autumn|winter|spring)[\s,\-–'’]*(20\d{2})\b/gi)) {
    for (const s of m[1]!.split(/\s*(?:\/|&|and|,|or)\s*/i)) {
      const n = normalizeTerm(`${s} ${m[3]}`);
      if (n) out.add(n);
    }
  }
  for (const m of text.matchAll(/\b(summer|fall|autumn|winter|spring)[\s,\-–'’]*(20\d{2}|'\d{2})\b/gi)) {
    const n = normalizeTerm(`${m[1]} ${m[2]!.replace(/'/, '')}`);
    if (n) out.add(n);
  }
  for (const m of text.matchAll(/\b(20\d{2})\s*[\-–]?\s*(summer|fall|autumn|winter|spring)\b/gi)) {
    const n = normalizeTerm(`${m[2]} ${m[1]}`);
    if (n) out.add(n);
  }
  return sortTerms([...out]);
}

/**
 * A bare season with no year ("Summer") means its next occurrence that hasn't
 * started yet, relative to `now`.
 */
export function inferYear(season: string, now: Date): string | null {
  const s = canonicalSeason(season.trim());
  if (!s) return null;
  const [startMonth] = SPAN[s];
  const y = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return `${s} ${month >= startMonth ? y + 1 : y}`;
}

function parse(term: string): { season: Season; year: number } | null {
  const m = term.match(/^(Winter|Spring|Summer|Fall) (\d{4})$/);
  return m ? { season: m[1] as Season, year: Number(m[2]) } : null;
}

/** True when the term's last month is entirely in the past. */
export function termEnded(term: string, now: Date): boolean {
  const p = parse(term);
  if (!p) return false;
  const endMonth = SPAN[p.season][1];
  // first instant of the month after the term ends
  const end = Date.UTC(p.year, endMonth, 1);
  return now.getTime() >= end;
}

/** Keep a listing if it has no known terms, or any term not yet ended. */
export function hasUpcomingTerm(terms: readonly string[], now: Date): boolean {
  return terms.length === 0 || terms.some((t) => !termEnded(t, now));
}

export function sortTerms(terms: string[]): string[] {
  const order = (t: string) => {
    const p = parse(t);
    return p ? p.year * 10 + SEASONS.indexOf(p.season) : 0;
  };
  return terms.sort((a, b) => order(a) - order(b));
}
