import { describe, expect, it } from 'vitest';
import { inferCategory, mapCategory } from './category.ts';
import { regionsOf, splitLocations, workModeOf } from './location.ts';
import { hasUpcomingTerm, inferYear, normalizeTerm, normalizeTerms, termEnded, termsFromText } from './terms.ts';
import { cleanText, normalizeCompany, normalizeTitle } from './text.ts';
import { canonicalUrlKey, cleanUrl, extractUrls, isLikelyJobUrl } from './url.ts';

describe('canonicalUrlKey', () => {
  it('unifies Greenhouse hosts and gh_jid company pages', () => {
    expect(canonicalUrlKey('https://boards.greenhouse.io/neuralink/jobs/6083322003')).toBe('greenhouse:6083322003');
    expect(canonicalUrlKey('https://job-boards.greenhouse.io/neuralink/jobs/6083322003?gh_src=abc')).toBe('greenhouse:6083322003');
    expect(canonicalUrlKey('https://www.mongodb.com/careers/job/?gh_jid=8209134')).toBe('greenhouse:8209134');
  });

  it('extracts Lever and Ashby UUIDs, ignoring /apply', () => {
    expect(canonicalUrlKey('https://jobs.lever.co/palantir/AC0DC094-2480-43c2-8495-26ade227ff4f/apply')).toBe(
      'lever:ac0dc094-2480-43c2-8495-26ade227ff4f',
    );
    expect(canonicalUrlKey('https://jobs.ashbyhq.com/notion/3fba1c39-c5cb-47d7-9ad2-1cec4d7e9d0c/application?utm_source=x')).toBe(
      'ashby:3fba1c39-c5cb-47d7-9ad2-1cec4d7e9d0c',
    );
  });

  it('keys Workday by tenant + requisition id, ignoring locale/location/title slugs', () => {
    const a = canonicalUrlKey('https://magna.wd3.myworkdayjobs.com/en-US/magna/job/Troy-Michigan-US/Robotics_R00232838?utm_source=Simplify');
    const b = canonicalUrlKey('https://magna.wd3.myworkdayjobs.com/magna/job/Detroit/Robotics-AI-Intern_R00232838/apply');
    expect(a).toBe(b);
    expect(a).toBe('workday:magna:r00232838');
    expect(canonicalUrlKey('https://ngc.wd1.myworkdayjobs.com/x/job/roy/xmlname-2027-swe-intern---roy-ut_R10259181')).toBe('workday:ngc:r10259181');
  });

  it('drops tracking params, locale segments and trailing /apply for generic URLs', () => {
    const a = canonicalUrlKey('https://careers.acme.com/en-US/jobs/12345/swe-intern?utm_source=Simplify');
    const b = canonicalUrlKey('https://careers.acme.com/jobs/12345/swe-intern/apply');
    expect(a).toBe(b);
    expect(a).toBe('careers.acme.com/jobs/12345/swe-intern');
  });

  it('keeps identifying query params', () => {
    expect(canonicalUrlKey('https://example.com/careers?jobId=42&utm_campaign=x')).toBe('example.com/careers?jobid=42');
  });

  it('rejects junk', () => {
    expect(canonicalUrlKey('not a url')).toBeNull();
    expect(canonicalUrlKey(null)).toBeNull();
  });
});

describe('url helpers', () => {
  it('cleanUrl strips utm params but keeps the rest', () => {
    expect(cleanUrl('https://x.com/jobs/1?utm_source=a&id=3#frag')).toBe('https://x.com/jobs/1?id=3');
  });
  it('extractUrls finds bare and markdown URLs without trailing punctuation', () => {
    expect(extractUrls('Apply: https://a.com/x. Or [here](https://b.com/y?z=1), thanks!')).toEqual([
      'https://a.com/x',
      'https://b.com/y?z=1',
    ]);
  });
  it('isLikelyJobUrl filters chat/media links', () => {
    expect(isLikelyJobUrl('https://discord.com/channels/1/2/3')).toBe(false);
    expect(isLikelyJobUrl('https://cdn.example.com/img.png')).toBe(false);
    expect(isLikelyJobUrl('https://careers.google.com/jobs/123')).toBe(true);
  });
});

describe('text normalization', () => {
  it('normalizes company names', () => {
    expect(normalizeCompany('Stripe, Inc.')).toBe('stripe');
    expect(normalizeCompany('Hewlett Packard (HP)')).toBe('hewlettpackard');
    expect(normalizeCompany('The Trade Desk')).toBe('tradedesk');
    expect(normalizeCompany('Nestlé')).toBe('nestle');
  });

  it('normalizes titles so wording variants collide', () => {
    const a = normalizeTitle('Software Engineer Intern (Summer 2027)');
    expect(a).toBe('software engineer intern');
    expect(normalizeTitle('Software Engineering Internship - 2027')).toBe(a);
    expect(normalizeTitle('SWE Intern, Summer 2027')).toBe(a);
  });

  it('cleans Discord markdown', () => {
    expect(cleanText('**Stripe** 🚀 <@123> [link](https://x.com)')).toBe('Stripe link');
  });
});

describe('terms', () => {
  const now = new Date('2026-11-04T00:00:00Z');

  it('normalizes term strings', () => {
    expect(normalizeTerm('summer 2027')).toBe('Summer 2027');
    expect(normalizeTerm('Autumn 26')).toBe('Fall 2026');
    expect(normalizeTerm('2027 Winter')).toBe('Winter 2027');
    expect(normalizeTerm('N/A')).toBeNull();
    expect(normalizeTerms(['Summer 2027', 'N/A', 'Fall 2026'])).toEqual(['Fall 2026', 'Summer 2027']);
  });

  it('finds terms in titles, including combined seasons', () => {
    expect(termsFromText('SWE Intern (Summer/Fall 2027)')).toEqual(['Summer 2027', 'Fall 2027']);
    expect(termsFromText('2027 Summer Internship')).toEqual(['Summer 2027']);
    expect(termsFromText('Software Engineer Intern')).toEqual([]);
  });

  it('infers the next occurrence of a bare season', () => {
    expect(inferYear('Summer', now)).toBe('Summer 2027');
    expect(inferYear('Fall', now)).toBe('Fall 2027');
    expect(inferYear('Winter', now)).toBe('Winter 2027');
    expect(inferYear('Summer', new Date('2026-03-01Z'))).toBe('Summer 2026');
  });

  it('knows which terms have ended', () => {
    expect(termEnded('Summer 2026', now)).toBe(true);
    expect(termEnded('Winter 2026', now)).toBe(true);
    expect(termEnded('Fall 2026', now)).toBe(false);
    expect(termEnded('Summer 2027', now)).toBe(false);
    expect(hasUpcomingTerm([], now)).toBe(true);
    expect(hasUpcomingTerm(['Summer 2026', 'Fall 2026'], now)).toBe(true);
    expect(hasUpcomingTerm(['Summer 2026'], now)).toBe(false);
  });
});

describe('category', () => {
  it('maps Simplify labels', () => {
    expect(mapCategory('Software')).toBe('Software');
    expect(mapCategory('Software Engineering')).toBe('Software');
    expect(mapCategory('AI/ML/Data')).toBe('AI/ML/Data');
    expect(mapCategory('Data Science, AI & Machine Learning')).toBe('AI/ML/Data');
    expect(mapCategory('Quantitative Finance')).toBe('Quant');
    expect(mapCategory('Product Management')).toBe('Product');
    expect(mapCategory(undefined)).toBeUndefined();
  });

  it('infers from titles', () => {
    expect(inferCategory('Software Engineer Intern')).toBe('Software');
    expect(inferCategory('Machine Learning Engineer Intern')).toBe('AI/ML/Data');
    expect(inferCategory('Quantitative Trader Intern')).toBe('Quant');
    expect(inferCategory('Firmware Engineer Co-op')).toBe('Hardware');
    expect(inferCategory('Associate Product Manager Intern')).toBe('Product');
    expect(inferCategory('Marketing Intern')).toBe('Other');
  });

  it('keeps non-software engineering out of Software', () => {
    expect(inferCategory('Manufacturing Engineer Intern')).toBe('Other');
    expect(inferCategory('Healthcare Mechanical Engineering Co-op (Spring)')).toBe('Other');
    expect(inferCategory('Biomedical Engineering Intern')).toBe('Other');
    expect(inferCategory('Software Engineer Intern, Manufacturing Systems')).toBe('Software');
    expect(inferCategory('Process Automation Developer Co-op')).toBe('Software');
    expect(inferCategory('Quality Engineering Intern, SDET')).toBe('Software');
    expect(inferCategory('Quality Assurance Automation Engineer Intern')).toBe('Software');
    expect(inferCategory('Autonomy & Active Safety Engineer Intern')).toBe('Software');
    expect(inferCategory('Quality Engineering Intern')).toBe('Other');
    expect(inferCategory('Intern - Process Safety Engineer')).toBe('Other');
    expect(inferCategory('Electrical Engineering Intern')).toBe('Hardware');
  });
});

describe('location', () => {
  it('splits multi-location strings', () => {
    expect(splitLocations('Austin; New York City; San Francisco')).toEqual(['Austin', 'New York City', 'San Francisco']);
    expect(splitLocations(['NYC', 'NYC', 'SF'])).toEqual(['NYC', 'SF']);
  });

  it('assigns regions', () => {
    expect(regionsOf(['San Jose, CA'])).toEqual(['US']);
    expect(regionsOf(['Toronto, ON, Canada'])).toEqual(['Canada']);
    expect(regionsOf(['Waterloo, ON'])).toEqual(['Canada']);
    expect(regionsOf(['NYC'])).toEqual(['US']);
    expect(regionsOf(['London, UK'])).toEqual(['Other']);
    expect(regionsOf(['Remote in Canada']).sort()).toEqual(['Canada', 'Remote']);
    expect(regionsOf(['Remote'])).toEqual(['Remote']);
  });

  it('handles Workday location formats', () => {
    expect(regionsOf(['US, CA, Santa Clara'])).toEqual(['US']);
    expect(regionsOf(['Vancouver, Washington, United States of America'])).toEqual(['US']);
    expect(regionsOf(['Vancouver, BC'])).toEqual(['Canada']);
    expect(regionsOf(['United Kingdom, Edinburgh, SC, Freer'])).toEqual(['Other']);
    expect(regionsOf(['Boise, ID - Main Site'])).toEqual(['US']);
    expect(regionsOf(['Greater Chicago Area'])).toEqual(['US']);
    expect(regionsOf(['London, ON'])).toEqual(['Canada']);
    expect(regionsOf(['Jalisco, Mexico'])).toEqual(['Other']);
    expect(regionsOf(['Albuquerque, New Mexico, United States'])).toEqual(['US']);
    expect(regionsOf(['Taipei, Taiwan (ZTW27)'])).toEqual(['Other']);
  });

  it('derives work mode', () => {
    expect(workModeOf(['Remote in USA'])).toBe('remote');
    expect(workModeOf(['Seattle, WA'], 'Hybrid')).toBe('hybrid');
    expect(workModeOf(['Seattle, WA'])).toBe('onsite');
    expect(workModeOf([])).toBe('unknown');
  });
});
