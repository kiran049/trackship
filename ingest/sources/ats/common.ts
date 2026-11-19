// Shared plumbing for public ATS job boards (Greenhouse, Lever, Ashby, Workday).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mapLimit } from '../../http.ts';
import type { RawListing, Source, SourceContext } from '../../types.ts';

export type AtsKind = 'greenhouse' | 'lever' | 'ashby' | 'workday';

export interface WatchedCompany {
  name: string;
  ats: AtsKind;
  /** Board token / slug, e.g. boards.greenhouse.io/<token>; for Workday, the career site URL. */
  token: string;
}

const COMPANIES_PATH = resolve(import.meta.dirname, '../../config/companies.json');

export function loadCompanies(path = process.env.COMPANIES_PATH || COMPANIES_PATH): WatchedCompany[] {
  return JSON.parse(readFileSync(path, 'utf8')) as WatchedCompany[];
}

const INTERN = /\b(intern(ship)?s?|co-?ops?|apprentice(ship)?|student researcher)\b/i;
const TECH =
  /\b(software|engineer\w*|developer|swe|sde|machine learning|ml|ai|data|research\w*|scien\w*|backend|back-end|frontend|front-end|full[- ]?stack|mobile|ios|android|infrastructure|platform|security|quant\w*|sre|devops|systems?|hardware|embedded|firmware|computer|technical|technology|product manag\w*|programmer|cloud|web)\b/i;
const EXCLUDE = /\b(mba|jd|law|legal|accounting|marketing|sales|recruit\w*|people ops|communications|account (development|executive)|business development|investment analyst)\b/i;

/**
 * Keep intern-type roles that look technical.
 * `typeHint` is the ATS's own employment type (Lever commitment, Ashby employmentType).
 */
export function isTechInternship(title: string, typeHint?: string | null): boolean {
  const intern = INTERN.test(title) || /intern/i.test(typeHint ?? '');
  return intern && TECH.test(title) && !EXCLUDE.test(title);
}

/** Build a snapshot Source that fetches each watched company's board for one ATS. */
export function atsSource(opts: {
  id: AtsKind;
  label: string;
  /** Boards fetched at once (default 4). */
  concurrency?: number;
  fetchBoard: (ctx: SourceContext, company: WatchedCompany) => Promise<RawListing[]>;
}): Source {
  return {
    id: opts.id,
    label: opts.label,
    mode: 'snapshot',
    enabled: () => true,
    async fetch(ctx) {
      const companies = loadCompanies().filter((c) => c.ats === opts.id);
      const failed: string[] = [];
      const results = await mapLimit(companies, opts.concurrency ?? 4, async (c) => {
        try {
          return await opts.fetchBoard(ctx, c);
        } catch (e) {
          failed.push(`${c.token}:`);
          ctx.log(`  ${c.name} (${c.token}) failed: ${e instanceof Error ? e.message : e}`);
          return [];
        }
      });
      const listings = results.flat();
      ctx.log(`${companies.length} board(s), ${listings.length} matching internship(s), ${failed.length} failed`);
      if (companies.length && failed.length === companies.length) throw new Error('every board failed');
      return { listings, preservePrefixes: failed };
    },
  };
}
