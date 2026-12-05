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
  /**
   * The externalId prefix of a company's listings (default `${token}`), so a
   * board that fails this run keeps its listings open instead of closing them.
   */
  prefixOf?: (company: WatchedCompany) => string;
  /**
   * An error that means "stop asking" for the whole provider (e.g. a 429 from
   * shared infrastructure): the run ends there, no other board is requested,
   * and the error is thrown so every stored listing is kept as-is.
   */
  stopOn?: (error: unknown) => boolean;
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
      const reasons: string[] = [];
      let stop: { error: unknown; company: string } | undefined;
      const results = await mapLimit(companies, opts.concurrency ?? 4, async (c) => {
        if (stop) return [];
        try {
          return await opts.fetchBoard(ctx, c);
        } catch (e) {
          if (opts.stopOn?.(e)) {
            stop ??= { error: e, company: c.name };
            return [];
          }
          const reason = e instanceof Error ? e.message : String(e);
          failed.push(`${opts.prefixOf?.(c) ?? c.token}:`);
          reasons.push(`${c.name}: ${reason.slice(0, 160)}`);
          ctx.log(`  ${c.name} (${c.token}) failed: ${reason}`);
          return [];
        }
      });
      if (stop) {
        const why = stop.error instanceof Error ? stop.error.message : String(stop.error);
        ctx.log(`stopped at ${stop.company}: ${why}`);
        throw stop.error instanceof Error ? stop.error : new Error(why);
      }
      const listings = results.flat();
      ctx.log(`${companies.length} board(s), ${listings.length} matching internship(s), ${failed.length} failed`);
      // Say why, not just that: this message is what the feed (and the page) shows.
      if (companies.length && failed.length === companies.length) {
        throw new Error(`every board failed, e.g. ${reasons.slice(0, 3).join(' | ')}`);
      }
      return { listings, preservePrefixes: failed };
    },
  };
}
