import { describe, expect, it } from 'vitest';
import type { Listing } from '../../ingest/types.ts';
import { DEFAULT_FILTERS, UNSPECIFIED_REGION, applyFilters, facetCounts, filtersFromSearch, filtersToSearch, index, type Filters } from './filters.ts';

const NOW = Date.parse('2026-11-04T12:00:00Z');

const L = (over: Partial<Listing>): Listing => ({
  id: over.id ?? Math.random().toString(36).slice(2),
  company: 'Acme',
  title: 'Software Engineer Intern',
  locations: ['NYC'],
  regions: ['US'],
  workMode: 'onsite',
  terms: ['Summer 2027'],
  category: 'Software',
  url: 'https://acme.com',
  sources: [{ id: 'simplify', label: 'Simplify', url: 'https://s' }],
  datePosted: '2026-11-04T00:00:00Z',
  firstSeenAt: '2026-11-04T00:00:00Z',
  lastSeenAt: '2026-11-04T00:00:00Z',
  status: 'open',
  ...over,
});

const items = index([
  L({ id: 'a', company: 'Google', locations: ['Mountain View, CA'] }),
  L({ id: 'b', company: 'Jane Street', title: 'Quant Trader Intern', category: 'Quant', datePosted: '2026-10-01T00:00:00Z' }),
  L({ id: 'c', company: 'Shopify', locations: ['Toronto, ON, Canada'], regions: ['Canada'], terms: [] }),
  L({ id: 'd', company: 'Closed Co', status: 'closed' }),
  L({ id: 'e', company: 'Discord Co', sources: [{ id: 'discord', label: 'Discord', url: 'https://d' }] }),
]);

const run = (f: Partial<Filters>, statuses = {}) => applyFilters(items, { ...DEFAULT_FILTERS, ...f }, statuses, NOW).map((l) => l.id);

describe('applyFilters', () => {
  it('defaults: all categories, closed hidden', () => {
    expect(run({}).sort()).toEqual(['a', 'b', 'c', 'e']);
  });
  it('filters by category', () => {
    expect(run({ categories: ['Software'] }).sort()).toEqual(['a', 'c', 'e']);
  });
  it('search matches all tokens across company/title/location', () => {
    expect(run({ q: 'google mountain' })).toEqual(['a']);
    expect(run({ q: 'toronto' })).toEqual(['c']);
  });
  it('filters by region, source, term, posted', () => {
    expect(run({ regions: ['Canada'] })).toEqual(['c']);
    expect(run({ sources: ['discord'] })).toEqual(['e']);
    expect(run({ terms: ['Unspecified'] })).toEqual(['c']);
    expect(run({ categories: [], posted: '7d' }).includes('b')).toBe(false);
  });
  it('local statuses: hidden excluded by default; list filters', () => {
    expect(run({}, { a: 'hidden' }).includes('a')).toBe(false);
    expect(run({ mine: 'hidden' }, { a: 'hidden' })).toEqual(['a']);
    expect(run({ mine: 'saved' }, { c: 'saved' })).toEqual(['c']);
  });
  it('sorts by company', () => {
    expect(run({ sort: 'company' })).toEqual(['e', 'a', 'b', 'c']);
  });
});

describe('facetCounts', () => {
  it('ignores its own facet but applies others', () => {
    const counts = facetCounts(items, DEFAULT_FILTERS, 'categories', {}, NOW);
    expect(counts.get('Software')).toBe(3);
    expect(counts.get('Quant')).toBe(1);
  });
});

describe('URL round trip', () => {
  it('omits defaults and round-trips changes', () => {
    expect(filtersToSearch(DEFAULT_FILTERS)).toBe('');
    const f: Filters = { ...DEFAULT_FILTERS, q: 'ml', categories: ['Software'], regions: ['US', 'Remote'], posted: '3d', hideClosed: false, mine: 'saved' };
    const s = filtersToSearch(f);
    expect(s).toBe('?q=ml&cat=Software&region=US,Remote&posted=3d&closed=1&list=saved');
    expect(filtersFromSearch(s)).toEqual(f);
  });
  it('still reads cat=all from links shared before all categories became the default', () => {
    expect(filtersFromSearch('?cat=all').categories).toEqual([]);
  });
});

describe('listings with no location', () => {
  const withUnlisted = index([
    L({ id: 'us', regions: ['US'] }),
    L({ id: 'ca', locations: ['Toronto, ON'], regions: ['Canada'] }),
    L({ id: 'none', locations: [], regions: [] }),
  ]);
  const ids = (regions: Filters['regions']) =>
    applyFilters(withUnlisted, { ...DEFAULT_FILTERS, regions }, {}, NOW).map((l) => l.id).sort();

  it('can be kept alongside a region, or shown on their own', () => {
    expect(ids(['US'])).toEqual(['us']);
    expect(ids(['US', UNSPECIFIED_REGION])).toEqual(['none', 'us']);
    expect(ids([UNSPECIFIED_REGION])).toEqual(['none']);
    expect(ids([])).toEqual(['ca', 'none', 'us']);
  });

  it('are counted under the "not listed" option and round-trip through the URL', () => {
    expect(facetCounts(withUnlisted, DEFAULT_FILTERS, 'regions', {}, NOW).get(UNSPECIFIED_REGION)).toBe(1);
    const f = { ...DEFAULT_FILTERS, regions: ['US', UNSPECIFIED_REGION] as Filters['regions'] };
    expect(filtersFromSearch(filtersToSearch(f)).regions).toEqual(['US', UNSPECIFIED_REGION]);
  });
});
