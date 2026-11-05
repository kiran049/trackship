import { describe, expect, it } from 'vitest';
import { parseSimplifyRows, type SimplifyRow } from './simplify-format.ts';

const now = new Date('2026-11-04T12:00:00Z');
const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const row = (over: Partial<SimplifyRow>): SimplifyRow => ({
  id: 'id-1',
  company_name: 'Nutanix',
  title: 'Software Engineer Intern',
  url: 'https://jobs.jobvite.com/nutanix/job/otr1Afwf',
  locations: ['Cambridge, UK'],
  active: true,
  is_visible: true,
  date_posted: unix('2026-11-01T00:00:00Z'),
  date_updated: unix('2026-11-02T00:00:00Z'),
  category: 'Software',
  terms: ['Summer 2027'],
  sponsorship: 'Other',
  degrees: ["Bachelor's", "Bachelor's", "Master's"],
  ...over,
});

const parse = (rows: SimplifyRow[]) =>
  parseSimplifyRows(rows, { now, closedRetentionDays: 30, sourceUrl: (r) => `https://simplify.jobs/p/${r.id}` });

describe('parseSimplifyRows', () => {
  it('maps a Simplify row', () => {
    const [l] = parse([row({})]);
    expect(l).toMatchObject({
      externalId: 'id-1',
      company: 'Nutanix',
      status: 'open',
      terms: ['Summer 2027'],
      category: 'Software',
      datePosted: '2026-11-01T00:00:00.000Z',
      sourceUrl: 'https://simplify.jobs/p/id-1',
      degrees: ["Bachelor's", "Master's"],
    });
    expect(l!.sponsorship).toBeUndefined(); // "Other" is noise
  });

  it('hides invisible rows and ended terms', () => {
    expect(parse([row({ is_visible: false })])).toHaveLength(0);
    expect(parse([row({ terms: ['Summer 2026'] })])).toHaveLength(0);
    expect(parse([row({ terms: ['Summer 2026', 'Fall 2026'] })])).toHaveLength(1);
  });

  it('treats N/A terms as unspecified (kept)', () => {
    const [l] = parse([row({ terms: ['N/A'] })]);
    expect(l!.terms).toEqual([]);
  });

  it('keeps recently closed rows as closed, drops old closed rows', () => {
    const recent = parse([row({ active: false, date_updated: unix('2026-10-20T00:00:00Z') })]);
    expect(recent[0]).toMatchObject({ status: 'closed', closedAt: '2026-10-20T00:00:00.000Z' });
    expect(parse([row({ active: false, date_updated: unix('2026-09-01T00:00:00Z') })])).toHaveLength(0);
  });

  it('handles the vanshb03 variant (season without year, no category)', () => {
    const [l] = parse([row({ terms: undefined, season: 'Summer', category: undefined })]);
    expect(l!.terms).toEqual(['Summer 2027']);
    expect(l!.category).toBeUndefined();
    const [l2] = parse([row({ terms: undefined, season: 'Spring/Summer' })]);
    expect(l2!.terms).toEqual(['Spring 2027', 'Summer 2027']);
  });
});
