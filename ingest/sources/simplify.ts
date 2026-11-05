import { fetchJson } from '../http.ts';
import type { Source } from '../types.ts';
import { parseSimplifyRows, type SimplifyRow } from './simplify-format.ts';

// SimplifyJobs/Summer2027-Internships — one file covers Summer and Off-Season
// (Fall/Winter/Spring) roles; off-season rows just have different `terms`.
const REPO = 'SimplifyJobs/Summer2027-Internships';
const BRANCH = 'dev';
const LISTINGS_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/.github/scripts/listings.json`;

export const simplify: Source = {
  id: 'simplify',
  label: 'Simplify',
  mode: 'snapshot',
  enabled: () => true,
  async fetch(ctx) {
    const rows = await fetchJson<SimplifyRow[]>(ctx.fetch, ctx.env.SIMPLIFY_LISTINGS_URL || LISTINGS_URL, {
      timeoutMs: 120_000,
    });
    ctx.log(`simplify: ${rows.length} rows in listings.json`);
    const listings = parseSimplifyRows(rows, {
      now: ctx.now,
      closedRetentionDays: 30,
      sourceUrl: (row) => `https://simplify.jobs/p/${row.id}`,
    });
    return { listings };
  },
};
