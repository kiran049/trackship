import { describe, expect, it } from 'vitest';
import { buildListings, reconcile, type StoredEntry } from './pipeline.ts';
import type { RawListing } from './types.ts';

const T0 = new Date('2026-11-01T00:00:00Z');
const T1 = new Date('2026-11-02T00:00:00Z');

const raw = (id: string, over: Partial<RawListing> = {}): RawListing => ({
  externalId: id,
  company: 'Acme',
  title: `Software Engineer Intern ${id}`,
  locations: ['NYC'],
  url: `https://acme.com/jobs/${id}`,
  sourceUrl: `https://src/${id}`,
  status: 'open',
  datePosted: '2026-10-15T00:00:00.000Z',
  terms: ['Summer 2027'],
  ...over,
});

const snapshot = { id: 's', mode: 'snapshot' as const };
const incremental = { id: 'd', mode: 'incremental' as const };

describe('reconcile', () => {
  it('bootstrap uses datePosted as firstSeenAt; later new rows use now', () => {
    const first = reconcile(undefined, { listings: [raw('a')] }, snapshot, T0);
    expect(first.a!.firstSeenAt).toBe('2026-10-15T00:00:00.000Z');
    const second = reconcile(first, { listings: [raw('a'), raw('b')] }, snapshot, T1);
    expect(second.a!.firstSeenAt).toBe('2026-10-15T00:00:00.000Z');
    expect(second.b!.firstSeenAt).toBe(T1.toISOString());
  });

  it('snapshot: vanished entries are closed; incremental: kept', () => {
    const prev = reconcile(undefined, { listings: [raw('a'), raw('b')] }, snapshot, T0);
    const next = reconcile(prev, { listings: [raw('a')] }, snapshot, T1);
    expect(next.b).toMatchObject({ status: 'closed', closedAt: T1.toISOString() });

    const prevI = reconcile(undefined, { listings: [raw('a'), raw('b')] }, incremental, T0);
    const nextI = reconcile(prevI, { listings: [] }, incremental, T1);
    expect(nextI.b!.status).toBe('open');
  });

  it('preservePrefixes keeps entries from a failed scope', () => {
    const prev = reconcile(undefined, { listings: [raw('stripe:1'), raw('figma:1')] }, snapshot, T0);
    const next = reconcile(prev, { listings: [raw('figma:1')], preservePrefixes: ['stripe:'] }, snapshot, T1);
    expect(next['stripe:1']!.status).toBe('open');
  });

  it('prunes entries closed longer than the retention window', () => {
    const prev = reconcile(undefined, { listings: [raw('a', { status: 'closed', closedAt: '2026-09-01T00:00:00.000Z' })] }, snapshot, T0);
    expect(prev.a).toBeUndefined();
  });
});

describe('buildListings', () => {
  const entry = (sourceId: string, r: RawListing, firstSeenAt = T0.toISOString()): StoredEntry => ({
    ...r,
    sourceId,
    firstSeenAt,
    lastSeenAt: T1.toISOString(),
  });
  const opts = (ids: Record<string, string> = {}) => ({
    now: T1,
    priority: ['simplify', 'discord'],
    labels: { simplify: 'Simplify', discord: 'Discord' },
    authoritative: new Set(['simplify']),
    ids,
  });

  it('merges sources, keeps primary fields, earliest dates, all source links', () => {
    const s = entry('simplify', raw('x', { company: 'Stripe', title: 'Software Engineer Intern', datePosted: '2026-10-20T00:00:00.000Z', category: 'Software' }));
    const d = entry(
      'discord',
      raw('m1', { company: 'Stripe', title: 'SWE Intern', url: 'https://acme.com/jobs/x', datePosted: '2026-10-18T00:00:00.000Z' }),
      '2026-10-18T00:00:00.000Z',
    );
    const [l, ...rest] = buildListings([d, s], opts());
    expect(rest).toHaveLength(0);
    expect(l).toMatchObject({
      company: 'Stripe',
      title: 'Software Engineer Intern',
      datePosted: '2026-10-18T00:00:00.000Z',
      firstSeenAt: '2026-10-18T00:00:00.000Z',
      category: 'Software',
    });
    expect(l!.sources.map((x) => x.id)).toEqual(['simplify', 'discord']);
  });

  it('authoritative sources decide status (Discord can not keep a closed role open)', () => {
    const s = entry('simplify', raw('x', { status: 'closed', closedAt: '2026-11-01T00:00:00.000Z' }));
    const d = entry('discord', raw('m1', { url: 'https://acme.com/jobs/x' }));
    const [l] = buildListings([s, d], opts());
    expect(l!.status).toBe('closed');
  });

  it('keeps listing ids stable when a later source merges in', () => {
    const ids: Record<string, string> = {};
    const s = entry('simplify', raw('x'));
    const [before] = buildListings([s], opts(ids));
    const d = entry('discord', raw('m1', { url: 'https://acme.com/jobs/x' }));
    const [after] = buildListings([d, s], opts(ids));
    expect(after!.id).toBe(before!.id);
    expect(ids['discord:m1']).toBe(before!.id);
  });

  it('drops listings whose terms have all ended', () => {
    const s = entry('simplify', raw('x', { terms: ['Summer 2026'] }));
    expect(buildListings([s], opts())).toHaveLength(0);
  });
});
