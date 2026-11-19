import type { Region, WorkMode } from '../types.ts';

const US_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split(' '),
);
const CA_PROVINCES = new Set('ON BC QC AB MB NS NB SK PE NL YT NT NU'.split(' '));

const US_WORDS = /\b(usa|u\.s\.a?\.?|united states( of america)?|us)\b/i;
const US_SHORT = /^(nyc|sf|la)$/i;
const US_METROS = /\b(new york( city)?|san francisco|bay area|silicon valley|seattle|boston|chicago|austin)\b/i;
const CA_CITIES =
  /\b(toronto|vancouver|montr[eé]al|ottawa|waterloo|kitchener|calgary|edmonton|markham|mississauga|qu[eé]bec city|halifax|winnipeg|burnaby|victoria)\b/i;
// Countries that show up in internship postings. Not Georgia or Jersey (US
// states too), and not "New Mexico".
const OTHER_COUNTRIES =
  /\b(united kingdom|uk|england|scotland|wales|ireland|india|china|taiwan|japan|korea|singapore|hong kong|israel|germany|france|netherlands|switzerland|poland|spain|italy|portugal|sweden|denmark|finland|norway|belgium|austria|czech\w*|romania|hungary|greece|turkey|ukraine|(?<!new )mexico|brazil|argentina|chile|colombia|peru|costa rica|australia|new zealand|malaysia|vietnam|philippines|thailand|indonesia|uae|united arab emirates|dubai|saudi arabia|qatar|egypt|south africa|nigeria|kenya|pakistan|bangladesh|sri lanka|luxembourg|estonia|lithuania|latvia|serbia|croatia|bulgaria|slovakia|slovenia)\b/i;

/** Split "Austin; New York City; San Francisco" style strings into separate locations. */
export function splitLocations(input: string | string[] | null | undefined): string[] {
  const parts = (Array.isArray(input) ? input : [input ?? ''])
    .flatMap((s) => s.split(/\s*(?:;|\||\s\/\s|\bor\b|\n)\s*/))
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

/**
 * Which coarse region a single location string belongs to. Explicit country
 * names win over guesses from city names and state codes, so
 * "Vancouver, Washington, United States" is US and "Edinburgh, SC, United
 * Kingdom" isn't South Carolina.
 */
export function regionOf(loc: string): Region {
  const l = loc.trim();
  if (/\bremote\b/i.test(l)) return 'Remote';
  if (US_WORDS.test(l)) return 'US';
  if (/\bcanada\b/i.test(l)) return 'Canada';
  if (OTHER_COUNTRIES.test(l)) return 'Other';
  // "City, ST", "City, ST, Country", or Workday's "Boise, ID - Main Site"
  const parts = l.split(',').map((p) => p.split(/\s+-\s+|\s*\(/)[0]!.trim().toUpperCase());
  for (const code of parts.slice(1)) {
    if (CA_PROVINCES.has(code)) return 'Canada';
    if (US_STATES.has(code)) return 'US';
  }
  if (CA_CITIES.test(l)) return 'Canada';
  if (US_SHORT.test(l) || US_METROS.test(l)) return 'US';
  return 'Other';
}

export function regionsOf(locations: readonly string[]): Region[] {
  const set = new Set<Region>();
  for (const loc of locations) {
    set.add(regionOf(loc));
    // "Remote in Canada" is both Remote and Canada.
    if (/\bremote\b/i.test(loc)) {
      const rest = loc.replace(/\bremote\b( in)?/i, '').trim();
      if (rest) set.add(regionOf(rest));
    }
  }
  return [...set];
}

/** Derive a work mode from location strings, optionally overridden by an ATS hint. */
export function workModeOf(locations: readonly string[], hint?: string | null): WorkMode {
  const h = (hint ?? '').toLowerCase();
  if (h.includes('remote')) return 'remote';
  if (h.includes('hybrid')) return 'hybrid';
  if (h === 'onsite' || h === 'on-site' || h === 'in office') return 'onsite';
  const joined = locations.join(' | ');
  if (/\bremote\b/i.test(joined)) return 'remote';
  if (/\bhybrid\b/i.test(joined)) return 'hybrid';
  return locations.length ? 'onsite' : 'unknown';
}
