import { describe, expect, it } from 'vitest';
import { cityKey, dedupe, isWeakUrlKey, type DedupeMember } from './dedupe.ts';
import { normalizeCompany, normalizeTitle } from './normalize/text.ts';
import { canonicalUrlKey } from './normalize/url.ts';

let n = 0;
function m(sourceId: string, company: string, title: string, url: string | null, extra: Partial<DedupeMember> = {}): DedupeMember {
  return {
    key: `${sourceId}:${++n}`,
    sourceId,
    urlKey: canonicalUrlKey(url),
    companyKey: normalizeCompany(company),
    titleKey: normalizeTitle(title),
    terms: ['Summer 2027'],
    locations: [],
    ...extra,
  };
}

const sizes = (groups: { members: unknown[] }[]) => groups.map((g) => g.members.length);

describe('dedupe', () => {
  it('merges the same posting across sources by canonical URL', () => {
    const groups = dedupe([
      m('simplify', 'MongoDB', 'Software Engineering Intern', 'https://job-boards.greenhouse.io/mongodb/jobs/8209134'),
      m('greenhouse', 'MongoDB', '2027 - Software Engineering Intern, AMER', 'https://www.mongodb.com/careers/job/?gh_jid=8209134'),
    ]);
    expect(sizes(groups)).toEqual([2]);
  });

  it('merges by company + title when URLs differ (different sources)', () => {
    const groups = dedupe([
      m('simplify', 'Stripe, Inc.', 'Software Engineer Intern (Summer 2027)', 'https://stripe.com/jobs/listing/123'),
      m('discord', 'Stripe', 'Software Engineering Internship', 'https://example.com/redirect/abc', { terms: [] }),
    ]);
    expect(sizes(groups)).toEqual([2]);
    expect(groups[0]!.members[0]!.sourceId).toBe('simplify');
  });

  it('does not merge same-title rows from the same source (distinct cities)', () => {
    const groups = dedupe([
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://roku.wd5.myworkdayjobs.com/a/job/Manchester/SWE_1', {
        locations: ['Manchester, UK'],
      }),
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://roku.wd5.myworkdayjobs.com/a/job/Cambridge/SWE_2', {
        locations: ['Cambridge, UK'],
      }),
    ]);
    expect(sizes(groups)).toEqual([1, 1]);
  });

  it('uses location to pick between ambiguous fuzzy candidates', () => {
    const groups = dedupe([
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://x.com/1', { locations: ['Manchester, UK'] }),
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://x.com/2', { locations: ['Cambridge, UK'] }),
      m('vanshb03', 'Roku', 'Software Engineer Intern', 'https://y.com/9', { locations: ['Cambridge, UK'] }),
    ]);
    expect(sizes(groups)).toEqual([1, 2]);
    expect(groups[1]!.members.map((x) => x.sourceId)).toEqual(['simplify', 'vanshb03']);
  });

  it('leaves ambiguous fuzzy matches unmerged', () => {
    const groups = dedupe([
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://x.com/1', { locations: ['Manchester, UK'] }),
      m('simplify', 'Roku', 'Software Engineer Intern', 'https://x.com/2', { locations: ['Cambridge, UK'] }),
      m('discord', 'Roku', 'Software Engineer Intern', null, { locations: [] }),
    ]);
    expect(sizes(groups)).toEqual([1, 1, 1]);
  });

  it('does not fuzzy-merge different terms', () => {
    const groups = dedupe([
      m('simplify', 'Nokia', 'Research Co-op', 'https://a.com/1', { terms: ['Winter 2027'] }),
      m('vanshb03', 'Nokia', 'Research Co-op', 'https://b.com/2', { terms: ['Fall 2027'] }),
    ]);
    expect(sizes(groups)).toEqual([1, 1]);
  });

  it('does not merge different roles that share a generic careers URL', () => {
    const groups = dedupe([
      m('discord', 'Acme', 'Backend Intern', 'https://acme.com/careers'),
      m('discord', 'Acme', 'ML Intern', 'https://acme.com/careers'),
    ]);
    expect(sizes(groups)).toEqual([1, 1]);
  });

  it('does not URL-merge two different titles from the same source on a shared page', () => {
    const groups = dedupe([
      m('simplify', 'Tesla', 'Software Engineer Intern', 'https://tesla.com/careers/search/job/12'),
      m('simplify', 'Tesla', 'Hardware Engineer Intern', 'https://tesla.com/careers/search/job/12'),
    ]);
    expect(sizes(groups)).toEqual([1, 1]);
  });

  it('merges transitively: URL match then fuzzy match', () => {
    const groups = dedupe([
      m('simplify', 'Notion', 'Software Engineer Intern (Summer 2027)', 'https://jobs.ashbyhq.com/notion/3fba1c39-c5cb-47d7-9ad2-1cec4d7e9d0c'),
      m('ashby', 'Notion', 'Software Engineer Intern (Summer 2027)', 'https://jobs.ashbyhq.com/notion/3fba1c39-c5cb-47d7-9ad2-1cec4d7e9d0c/application'),
      m('discord', 'Notion', 'SWE Intern', 'https://notion.so/careers/xyz', { terms: [] }),
    ]);
    expect(sizes(groups)).toEqual([3]);
  });
});

describe('helpers', () => {
  it('cityKey normalizes aliases', () => {
    expect(cityKey('NYC')).toBe('new york');
    expect(cityKey('New York, NY')).toBe('new york');
    expect(cityKey('SF')).toBe('san francisco');
    expect(cityKey('Remote in USA')).toBe('remote');
  });

  it('isWeakUrlKey detects landing pages', () => {
    expect(isWeakUrlKey('acme.com/')).toBe(true);
    expect(isWeakUrlKey('acme.com/careers')).toBe(true);
    expect(isWeakUrlKey('acme.com/careers?jobid=1')).toBe(false);
    expect(isWeakUrlKey('acme.com/careers/swe-intern-123')).toBe(false);
    expect(isWeakUrlKey('greenhouse:123')).toBe(false);
    expect(isWeakUrlKey('workday:ngc:r10259181')).toBe(false);
  });
});
