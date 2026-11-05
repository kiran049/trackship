import type { Region, WorkMode } from '../types.ts';

const US_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split(' '),
);
const CA_PROVINCES = new Set('ON BC QC AB MB NS NB SK PE NL YT NT NU'.split(' '));

const US_CITY_ALIASES = /^(nyc|sf|la|new york( city)?|san francisco|bay area|silicon valley|seattle|boston|chicago|austin)$/i;
const CA_CITIES =
  /\b(toronto|vancouver|montr[eé]al|ottawa|waterloo|kitchener|calgary|edmonton|markham|mississauga|qu[eé]bec city|halifax|winnipeg|burnaby|victoria)\b/i;

/** Split "Austin; New York City; San Francisco" style strings into separate locations. */
export function splitLocations(input: string | string[] | null | undefined): string[] {
  const parts = (Array.isArray(input) ? input : [input ?? ''])
    .flatMap((s) => s.split(/\s*(?:;|\||\s\/\s|\bor\b|\n)\s*/))
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

/** Which coarse region a single location string belongs to. */
export function regionOf(loc: string): Region {
  const l = loc.trim();
  if (/\bremote\b/i.test(l)) return 'Remote';
  if (/\bcanada\b/i.test(l) || CA_CITIES.test(l)) return 'Canada';
  if (/\b(usa|u\.s\.a?\.?|united states|us)\b/i.test(l)) return 'US';
  if (US_CITY_ALIASES.test(l)) return 'US';
  // "City, ST" or "City, ST, Country"
  const parts = l.split(',').map((p) => p.trim());
  for (const p of parts.slice(1)) {
    const code = p.toUpperCase();
    if (CA_PROVINCES.has(code)) return 'Canada';
    if (US_STATES.has(code)) return 'US';
  }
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
