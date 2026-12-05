import { describe, expect, it } from 'vitest';
import { fetchWorkdaySite, findInternFacet, parseWorkdayUrl, postedOnToDate, workday, type WorkdayPage } from './workday.ts';

const NOW = new Date('2026-11-19T12:00:00Z');
const company = { name: 'NVIDIA', ats: 'workday' as const, token: 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite' };

// Shaped like the real response (trimmed), including the nested location facets.
const FACETS = [
  { facetParameter: 'jobFamilyGroup', descriptor: 'Job Category', values: [{ descriptor: 'Engineering', id: 'eng', count: 900 }] },
  {
    facetParameter: 'workerSubType',
    descriptor: 'Job Type',
    values: [
      { descriptor: 'Regular', id: 'reg', count: 2000 },
      { descriptor: 'Intern (Fixed Term)', id: 'intern-id', count: 45 },
    ],
  },
  {
    facetParameter: 'locationMainGroup',
    values: [{ facetParameter: 'locations', descriptor: 'Sites', values: [{ descriptor: 'Student Union Building', id: 'loc', count: 999 }] }],
  },
];

const posting = (i: number, over: Record<string, unknown> = {}) => ({
  title: `Software Engineering Intern ${i}`,
  externalPath: `/job/US-CA-Santa-Clara/Software-Engineering-Intern_JR${i}`,
  locationsText: 'US, CA, Santa Clara',
  postedOn: 'Posted 3 Days Ago',
  bulletFields: [`JR${i}`],
  ...over,
});

function mockSite(pages: Record<string, WorkdayPage>, details: Record<string, unknown> = {}) {
  const calls: { url: string; body?: Record<string, unknown> }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url, body });
    if (!body) return Response.json(details[new URL(url).pathname.split('/NVIDIAExternalCareerSite')[1]!] ?? {});
    const facet = Object.keys(body.appliedFacets as object).length ? 'facet' : 'search';
    return Response.json(pages[`${facet}:${body.offset}`] ?? { jobPostings: [] });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('workday helpers', () => {
  it('parses career site URLs, with or without a locale', () => {
    expect(parseWorkdayUrl(company.token)).toEqual({ origin: 'https://nvidia.wd5.myworkdayjobs.com', tenant: 'nvidia', site: 'NVIDIAExternalCareerSite' });
    expect(parseWorkdayUrl('https://wd1.myworkdaysite.com/recruiting/wf/WellsFargoJobs')).toEqual({
      origin: 'https://wd1.myworkdaysite.com',
      tenant: 'wf',
      site: 'WellsFargoJobs',
    });
    expect(parseWorkdayUrl('https://example.com/careers')).toBeNull();
  });

  it("finds the site's intern job-type filter and ignores location facets", () => {
    expect(findInternFacet(FACETS)).toEqual({ param: 'workerSubType', id: 'intern-id', count: 45 });
    expect(findInternFacet([FACETS[0]!, FACETS[2]!])).toBeNull();
  });

  it('turns "Posted N Days Ago" into a date, and "30+" into unknown', () => {
    expect(postedOnToDate('Posted Today', NOW)).toBe(NOW.toISOString());
    expect(postedOnToDate('Posted Yesterday', NOW)).toBe('2026-11-18T12:00:00.000Z');
    expect(postedOnToDate('Posted 8 Days Ago', NOW)).toBe('2026-11-11T12:00:00.000Z');
    expect(postedOnToDate('Posted 30+ Days Ago', NOW)).toBeNull();
  });
});

describe('fetchWorkdaySite', () => {
  it('uses the intern filter, pages through it, and reads multi-location postings', async () => {
    const page0 = Array.from({ length: 20 }, (_, i) => posting(i));
    const page1 = [
      ...Array.from({ length: 23 }, (_, i) => posting(20 + i)),
      posting(98, { title: 'Marketing Intern' }), // not technical: dropped
      posting(99, { locationsText: '2 Locations' }),
    ];
    const { impl, calls } = mockSite(
      { 'search:0': { total: 600, facets: FACETS, jobPostings: [posting(500)] }, 'facet:0': { jobPostings: page0 }, 'facet:20': { jobPostings: page1 }, 'facet:40': { jobPostings: [] } },
      { '/job/US-CA-Santa-Clara/Software-Engineering-Intern_JR99': { jobPostingInfo: { location: 'US, CA, Santa Clara', additionalLocations: ['Canada, Toronto'] } } },
    );
    const out = await fetchWorkdaySite(impl, company, NOW, { pauseMs: 0 });

    expect(calls[0]!.body).toMatchObject({ searchText: 'intern', offset: 0, limit: 20 });
    expect(calls[1]!.body).toMatchObject({ appliedFacets: { workerSubType: ['intern-id'] }, offset: 0 });
    // 45 interns => pages at offsets 0, 20, 40, then one detail request; never more.
    expect(calls.filter((c) => c.body).map((c) => c.body!.offset)).toEqual([0, 0, 20, 40]);
    expect(calls.filter((c) => !c.body)).toHaveLength(1);

    // 20 + 23 + the multi-location one + the first search page's match; not the marketing intern.
    expect(out).toHaveLength(45);
    expect(out.find((l) => l.externalId === 'nvidia:JR0')).toMatchObject({
      externalId: 'nvidia:JR0',
      company: 'NVIDIA',
      url: 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Software-Engineering-Intern_JR0',
      locations: ['US, CA, Santa Clara'],
      datePosted: '2026-11-16T12:00:00.000Z',
    });
    expect(out.find((l) => l.externalId === 'nvidia:JR99')!.locations).toEqual(['US, CA, Santa Clara', 'Canada, Toronto']);
  });

  it('falls back to the intern search, capped at 15 pages', async () => {
    const pages: Record<string, WorkdayPage> = { 'search:0': { total: 5000, facets: [], jobPostings: [posting(0)] } };
    for (let p = 1; p < 40; p++) pages[`search:${p * 20}`] = { jobPostings: [posting(p)] };
    const { impl, calls } = mockSite(pages);
    const out = await fetchWorkdaySite(impl, company, NOW, { pauseMs: 0 });
    expect(calls).toHaveLength(15);
    expect(out).toHaveLength(15);
  });
});

describe('workday schedule', () => {
  it('runs every WORKDAY_INTERVAL_HOURS, persisted in state', async () => {
    const state: Record<string, unknown> = {};
    expect(workday.due!({}, state, NOW)).toBe(true);
    // No watchlist and no network: only the schedule matters here.
    const saved = process.env.COMPANIES_PATH;
    process.env.COMPANIES_PATH = '/nonexistent/companies.json';
    const noNetwork = (() => Promise.reject(new Error('network used in test'))) as unknown as typeof fetch;
    try {
      await workday.fetch({ env: {}, state, log: () => {}, fetch: noNetwork, now: NOW }).catch(() => {});
    } finally {
      if (saved === undefined) delete process.env.COMPANIES_PATH;
      else process.env.COMPANIES_PATH = saved;
    }
    expect(state.nextRunAt).toBe('2026-11-19T15:00:00.000Z');
    expect(workday.due!({}, state, new Date('2026-11-19T14:59:00Z'))).toMatch(/^next run after/);
    expect(workday.due!({ WORKDAY_FORCE: '1' }, state, NOW)).toBe(true);
  });
});

describe('workday failures', () => {
  const withWatchlist = async (companies: object[], fn: () => Promise<void>) => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'wd-'));
    const saved = process.env.COMPANIES_PATH;
    process.env.COMPANIES_PATH = join(dir, 'companies.json');
    await writeFile(process.env.COMPANIES_PATH, JSON.stringify(companies));
    try {
      await fn();
    } finally {
      if (saved === undefined) delete process.env.COMPANIES_PATH;
      else process.env.COMPANIES_PATH = saved;
      await rm(dir, { recursive: true, force: true });
    }
  };
  const blocked = (async () => new Response('<html>Access denied</html>', { status: 403 })) as unknown as typeof fetch;
  const ctx = (f: typeof fetch) => ({ env: {}, state: {}, log: () => {}, fetch: f, now: NOW });

  it('says why when every site fails', async () => {
    await withWatchlist([company], async () => {
      await expect(workday.fetch(ctx(blocked))).rejects.toThrow(/every board failed, e\.g\. NVIDIA: HTTP 403/);
    });
  });

  it("keeps a failed site's listings open (prefix is the tenant, not the URL)", async () => {
    const other = { name: 'Intel', ats: 'workday', token: 'https://intel.wd1.myworkdayjobs.com/External' };
    const intelOnly = (async (url: string) =>
      url.includes('intel') ? Response.json({ total: 0, facets: [], jobPostings: [] }) : new Response('nope', { status: 403 })) as unknown as typeof fetch;
    await withWatchlist([company, other], async () => {
      const res = await workday.fetch(ctx(intelOnly));
      expect(res.preservePrefixes).toEqual(['nvidia:']);
    });
  });
});

describe('workday rate limiting', () => {
  it('stops at the first 429, asks no other site, and waits a day', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'wd-429-'));
    const saved = process.env.COMPANIES_PATH;
    process.env.COMPANIES_PATH = join(dir, 'companies.json');
    const others = ['intel', 'micron', 'hp'].map((t) => ({ name: t, ats: 'workday', token: `https://${t}.wd1.myworkdayjobs.com/External` }));
    await writeFile(process.env.COMPANIES_PATH, JSON.stringify([company, ...others]));
    const urls: string[] = [];
    const limited = (async (url: string) => {
      urls.push(url);
      return new Response('<html><head><title>Too Many Requests</title><style>body{}</style></head><body>Slow down</body></html>', { status: 429 });
    }) as unknown as typeof fetch;
    const state: Record<string, unknown> = {};
    try {
      await expect(workday.fetch({ env: {}, state, log: () => {}, fetch: limited, now: NOW })).rejects.toThrow(
        /refusing requests from this server \(HTTP 429\).*trying again in 24 h/,
      );
    } finally {
      if (saved === undefined) delete process.env.COMPANIES_PATH;
      else process.env.COMPANIES_PATH = saved;
      await rm(dir, { recursive: true, force: true });
    }
    expect(urls).toHaveLength(1); // nobody after NVIDIA was asked
    expect(state.nextRunAt).toBe('2026-11-20T12:00:00.000Z');
  });

  it('can be turned off', () => {
    expect(workday.enabled({ WORKDAY_ENABLED: '0' })).toMatch(/turned off/);
    expect(workday.enabled({})).toBe(true);
  });
});
