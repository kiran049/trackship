import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../../test/fixtures/discord-messages.ts';
import { companyFromUrl, parseMessage, splitCompanyRole, titleFromUrl } from './parser.ts';

const one = (key: keyof typeof MESSAGES) => {
  const out = parseMessage(MESSAGES[key]);
  expect(out).toHaveLength(1);
  return out[0]!;
};

describe('parseMessage', () => {
  it('embed with author + fields', () => {
    expect(one('embedWithFields')).toMatchObject({
      company: 'Stripe',
      title: 'Software Engineer Intern (Summer 2027)',
      locations: ['San Francisco, CA', 'Seattle, WA'],
      url: 'https://stripe.com/jobs/listing/software-engineer-intern/7123456',
      terms: ['Summer 2027'],
      parseFailed: false,
    });
  });

  it('embed with "Company | Role" title and 📍 location in description', () => {
    expect(one('embedTitleSplit')).toMatchObject({
      company: 'Shopify',
      title: 'Backend Developer Intern - Winter 2027',
      locations: ['Toronto, ON'],
      url: 'https://www.shopify.com/careers/backend-developer-intern-winter-2027_8a7b6c',
      terms: ['Winter 2027'],
      parseFailed: false,
    });
  });

  it('author-less embed takes the company from the "# [Company](url)" heading', () => {
    expect(one('headingCompany')).toMatchObject({
      company: 'Abridge',
      title: 'Member of Technical Staff - Intern',
      locations: ['New York, NY', 'San Francisco, CA'],
      url: 'https://job.northern.dev/abridge-member-of-technical-staff-intern-2a2eba55',
      terms: ['Summer 2027'],
      parseFailed: false,
    });
  });

  it('labeled plain text with markdown + angle-bracket URL', () => {
    expect(one('labeledText')).toMatchObject({
      company: 'Wealthsimple',
      title: 'Software Developer Intern (Summer 2027)',
      locations: ['Toronto, ON', 'Remote in Canada'],
      url: 'https://jobs.ashbyhq.com/wealthsimple/5f0a1b2c-3d4e-4f50-8a9b-0c1d2e3f4a5b',
      parseFailed: false,
    });
  });

  it('"Company – Role (City)" free text', () => {
    expect(one('dashSeparated')).toMatchObject({
      company: 'Jane Street',
      title: 'Software Engineer Intern',
      locations: ['NYC'],
      parseFailed: false,
    });
  });

  it('"Role @ Company — City"', () => {
    expect(one('atSeparated')).toMatchObject({
      company: 'Ramp',
      title: 'Software Engineering Intern',
      locations: ['New York, NY'],
      parseFailed: false,
    });
  });

  it('casual one-liner', () => {
    expect(one('casualOneLiner')).toMatchObject({
      company: 'Databricks',
      title: 'SWE intern',
      url: 'https://www.databricks.com/company/careers/open-positions/job?gh_jid=7123999',
      parseFailed: false,
    });
  });

  it('link only (Lever) recovers company from URL; title unknown -> fallback', () => {
    const p = one('linkOnlyLever');
    expect(p.company).toBe('Palantir');
    expect(p.parseFailed).toBe(true);
    expect(p.url).toContain('jobs.lever.co/palantir');
  });

  it('link only (Workday) recovers company and title from URL', () => {
    expect(one('linkOnlyWorkday')).toMatchObject({
      company: 'Nvidia',
      title: 'Software Engineering Intern Summer 2027',
      terms: ['Summer 2027'],
      parseFailed: false,
    });
  });

  it('multi-listing message yields one posting per line', () => {
    const out = parseMessage(MESSAGES.multiListing);
    expect(out.map((p) => [p.company, p.title, p.parseFailed])).toEqual([
      ['Figma', 'Software Engineer Intern', false],
      ['Notion', 'SWE Intern (Summer 2027)', false],
      ['Spotify', expect.any(String), true],
    ]);
  });

  it('ignores chatter and image-only messages', () => {
    expect(parseMessage(MESSAGES.chatter)).toEqual([]);
    expect(parseMessage(MESSAGES.imageOnly)).toEqual([]);
  });

  it('keeps unparseable posts with a link as raw', () => {
    const p = one('unparseableWithLink');
    expect(p).toMatchObject({ parseFailed: true, url: 'https://bit.ly/3xYzAbc', company: 'Unknown' });
    expect(p.raw).toContain('check this out');
  });

  it('parses crossposted (followed-channel) messages like any other', () => {
    expect(one('crosspost')).toMatchObject({
      company: 'Coinbase',
      title: 'Software Engineer Intern, Summer 2027',
      parseFailed: false,
    });
  });
});

describe('helpers', () => {
  it('companyFromUrl', () => {
    expect(companyFromUrl('https://boards.greenhouse.io/figma/jobs/1')).toBe('Figma');
    expect(companyFromUrl('https://jobs.ashbyhq.com/notion/uuid')).toBe('Notion');
    expect(companyFromUrl('https://nvidia.wd5.myworkdayjobs.com/x')).toBe('Nvidia');
    expect(companyFromUrl('https://careers.acme.co.uk/jobs/1')).toBe('Acme');
    expect(companyFromUrl('https://www.linkedin.com/jobs/view/1')).toBeNull();
    expect(companyFromUrl('https://bit.ly/x')).toBeNull();
  });

  it('titleFromUrl', () => {
    expect(titleFromUrl('https://x.wd1.myworkdayjobs.com/a/job/NYC/2027-Technology-Summer-Internship_R6688')).toBe(
      '2027 Technology Summer Internship',
    );
    expect(titleFromUrl('https://jobs.lever.co/palantir/uuid')).toBeNull();
  });

  it('splitCompanyRole', () => {
    expect(splitCompanyRole('Figma: Software Engineer Intern')).toMatchObject({ company: 'Figma', title: 'Software Engineer Intern' });
    expect(splitCompanyRole('Software Engineer Intern - Figma')).toMatchObject({ company: 'Figma', title: 'Software Engineer Intern' });
    expect(splitCompanyRole('ML Intern at Cohere')).toMatchObject({ company: 'Cohere', title: 'ML Intern' });
  });
});
