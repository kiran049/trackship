import { describe, expect, it } from 'vitest';
import { parseAshby } from './ashby.ts';
import { isTechInternship } from './common.ts';
import { parseGreenhouse } from './greenhouse.ts';
import { parseLever } from './lever.ts';

describe('isTechInternship', () => {
  it.each([
    ['2027 - Software Engineering Intern, AMER', true],
    ['Machine Learning Research Intern (Summer 2027)', true],
    ['Software Engineer Intern, Mobile (Winter 2027)', true],
    ['Data Engineer Intern (2027)', true],
    ['Hardware Engineering Co-op', true],
    ['Software Engineer, Infrastructure', false],
    ['Accounting Intern', false],
    ['Account Development Representative Intern - Atlanta', false],
    ['Investment Analyst MBA Intern, Robinhood Ventures (Summer 2027)', false],
    ['Internal Tools Engineer', false],
  ])('%s -> %s', (title, expected) => {
    expect(isTechInternship(title)).toBe(expected);
  });

  it('accepts the ATS employment type as the intern signal', () => {
    expect(isTechInternship('Forward Deployed Software Engineer', 'Internship')).toBe(true);
    expect(isTechInternship('Deployment Strategist', 'Internship')).toBe(false);
  });
});

describe('ATS parsers', () => {
  it('greenhouse', () => {
    const [l, ...rest] = parseGreenhouse(
      [
        {
          id: 8209134,
          title: '2027 - Software Engineering Intern, AMER',
          absolute_url: 'https://www.mongodb.com/careers/job/?gh_jid=8209134',
          location: { name: 'Austin; New York City; San Francisco' },
          first_published: '2026-10-23T08:57:16-04:00',
        },
        { id: 1, title: 'Senior Software Engineer', absolute_url: 'https://x' },
      ],
      { name: 'MongoDB', ats: 'greenhouse', token: 'mongodb' },
    );
    expect(rest).toHaveLength(0);
    expect(l).toMatchObject({
      externalId: 'mongodb:8209134',
      company: 'MongoDB',
      locations: ['Austin', 'New York City', 'San Francisco'],
      datePosted: '2026-10-23T12:57:16.000Z',
      status: 'open',
    });
  });

  it('lever', () => {
    const [l] = parseLever(
      [
        {
          id: '774cf5c9-bf6a-4d77-bf60-d50ef1beb1a0',
          text: 'Software Engineer, Internship',
          hostedUrl: 'https://jobs.lever.co/palantir/774cf5c9-bf6a-4d77-bf60-d50ef1beb1a0',
          createdAt: 1778517108152,
          workplaceType: 'onsite',
          categories: { commitment: 'Internship', location: 'Paris, France', allLocations: ['Paris, France', 'London, UK'] },
        },
      ],
      { name: 'Palantir', ats: 'lever', token: 'palantir' },
    );
    expect(l).toMatchObject({ locations: ['Paris, France', 'London, UK'], workMode: 'onsite', externalId: 'palantir:774cf5c9-bf6a-4d77-bf60-d50ef1beb1a0' });
  });

  it('ashby', () => {
    const [l] = parseAshby(
      [
        {
          id: '3fba1c39',
          title: 'Software Engineer Intern (Summer 2027)',
          jobUrl: 'https://jobs.ashbyhq.com/notion/3fba1c39',
          location: 'San Francisco, California',
          secondaryLocations: [{ location: 'New York, New York' }],
          isRemote: true,
          workplaceType: 'Hybrid',
          employmentType: 'Intern',
          publishedAt: '2026-08-14T19:07:13.459+00:00',
          isListed: true,
        },
        { id: 'x', title: 'Software Engineer Intern', jobUrl: 'https://x', isListed: false },
      ],
      { name: 'Notion', ats: 'ashby', token: 'notion' },
    );
    expect(l).toMatchObject({
      locations: ['San Francisco, California', 'New York, New York'],
      workMode: 'hybrid',
      terms: ['Summer 2027'],
    });
  });
});
