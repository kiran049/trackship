import { describe, expect, it } from 'vitest';
import { attachLogos, companyDomainCandidate, labelMatchesCompany, pickCompanyDomains, registrableDomain, type LogoCheck } from './logos.ts';
import type { Listing } from './types.ts';

describe('registrableDomain', () => {
  it('strips subdomains', () => {
    expect(registrableDomain('careers.google.com')).toBe('google.com');
    expect(registrableDomain('jobs.careers.microsoft.com')).toBe('microsoft.com');
    expect(registrableDomain('stripe.com')).toBe('stripe.com');
  });
  it('keeps multi-part public suffixes', () => {
    expect(registrableDomain('jobs.bbc.co.uk')).toBe('bbc.co.uk');
    expect(registrableDomain('careers.atlassian.com.au')).toBe('atlassian.com.au');
  });
});

describe('labelMatchesCompany', () => {
  it.each([
    ['stripe', 'Stripe, Inc.'],
    ['metacareers', 'Meta'],
    ['datadoghq', 'Datadog'],
    ['lifeattiktok', 'TikTok'],
    ['joinbytedance', 'ByteDance'],
    ['gs', 'Goldman Sachs'],
    ['janestreet', 'Jane Street'],
    ['palantir', 'Palantir Technologies'],
    ['l3harris', 'L3Harris Technologies'],
    ['hpe', 'Hewlett Packard Enterprise (HPE)'],
    ['tower-research', 'Tower Research Capital'],
  ])('%s belongs to %s', (label, company) => {
    expect(labelMatchesCompany(label, company)).toBe(true);
  });

  it.each([
    ['myworkdayjobs', 'NVIDIA'],
    ['greenhouse', 'Stripe'],
    ['icims', 'Shure'],
    ['lever', 'Palantir'],
    ['notion', 'Acme Robotics'],
    ['google', 'Goldman Sachs'],
  ])('%s does not belong to %s', (label, company) => {
    expect(labelMatchesCompany(label, company)).toBe(false);
  });
});

describe('companyDomainCandidate', () => {
  it('accepts the company site, rejects job boards', () => {
    expect(companyDomainCandidate('Tesla', 'https://www.tesla.com/careers/search/job/123')).toBe('tesla.com');
    expect(companyDomainCandidate('NVIDIA', 'https://nvidia.wd5.myworkdayjobs.com/en-US/x/job/1')).toBeNull();
    expect(companyDomainCandidate('Stripe', 'https://job-boards.greenhouse.io/stripe/jobs/1')).toBeNull();
    expect(companyDomainCandidate('Acme', 'not a url')).toBeNull();
    expect(companyDomainCandidate('Acme', 'http://10.0.0.1/jobs')).toBeNull();
  });
});

describe('pickCompanyDomains', () => {
  it('votes per company and lets overrides win', () => {
    const domains = pickCompanyDomains(
      [
        { company: 'ByteDance', url: 'https://joinbytedance.com/a' },
        { company: 'ByteDance', url: 'https://jobs.bytedance.com/b' },
        { company: 'ByteDance', url: 'https://jobs.bytedance.com/c' },
        { company: 'Meta', url: 'https://www.metacareers.com/jobs/1' },
        { company: 'Zoox', url: 'https://jobs.lever.co/zoox/1' },
      ],
      { 'Meta, Inc.': 'Meta.com', Zoox: 'zoox.com' },
    );
    expect(domains.get('bytedance')).toBe('bytedance.com'); // 2 votes beat 1
    expect(domains.get('meta')).toBe('meta.com'); // override beats the careers-site vote, matched after normalizing
    expect(domains.get('zoox')).toBe('zoox.com'); // override fills a job-board-only company
  });
});

describe('attachLogos', () => {
  const png = (width: number) => {
    const buf = new Uint8Array(24);
    buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(buf.buffer).setUint32(16, width);
    return buf;
  };
  const listing = (company: string, url: string) => ({ company, url }) as Listing;

  it('checks each domain once, records small icons, tries www., and caches', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: string | URL) => {
      const domain = new URL(String(input)).searchParams.get('domain')!;
      calls.push(domain);
      if (domain === 'stripe.com') return new Response(png(64));
      if (domain === 'tesla.com') return new Response(png(16));
      if (domain === 'www.bp.com') return new Response(png(64));
      return new Response(png(16), { status: 404 });
    }) as typeof fetch;

    const listings = [
      listing('Stripe', 'https://stripe.com/jobs/1'),
      listing('Stripe', 'https://stripe.com/jobs/2'),
      listing('Tesla', 'https://www.tesla.com/careers/1'),
      listing('BP', 'https://jobs.lever.co/bp/1'),
      listing('Nowhere Labs', 'https://nowhere.com/jobs/1'),
      listing('Acme', 'https://acme.wd1.myworkdayjobs.com/x'),
    ];
    const cache: Record<string, LogoCheck> = {};
    const now = new Date('2026-11-19T00:00:00Z');
    await attachLogos(listings, { cache, overrides: { BP: 'bp.com' }, fetch: fakeFetch, now });

    expect(listings.map((l) => [l.domain ?? null, l.logoSmall ?? false])).toEqual([
      ['stripe.com', false],
      ['stripe.com', false],
      ['tesla.com', true],
      ['www.bp.com', false],
      [null, false],
      [null, false],
    ]);
    expect(calls.sort()).toEqual(['bp.com', 'nowhere.com', 'stripe.com', 'tesla.com', 'www.bp.com', 'www.nowhere.com']);

    calls.length = 0;
    await attachLogos(listings, { cache, overrides: { BP: 'bp.com' }, fetch: fakeFetch, now });
    expect(calls).toEqual([]); // all cached
    expect(listings[3]!.domain).toBe('www.bp.com');
  });

  it('leaves a domain uncached when the check errors, so it retries next run', async () => {
    const cache: Record<string, LogoCheck> = {};
    const failing = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    const listings = [listing('Stripe', 'https://stripe.com/jobs/1')];
    await attachLogos(listings, { cache, fetch: failing });
    expect(cache).toEqual({});
    expect(listings[0]!.domain).toBeUndefined();
  });
});
