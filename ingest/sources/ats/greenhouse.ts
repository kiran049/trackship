// https://boards-api.greenhouse.io/v1/boards/{token}/jobs

import { fetchJson } from '../../http.ts';
import { splitLocations } from '../../normalize/location.ts';
import { termsFromText } from '../../normalize/terms.ts';
import type { RawListing } from '../../types.ts';
import { atsSource, isTechInternship, type WatchedCompany } from './common.ts';

export interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location?: { name?: string };
  first_published?: string | null;
  updated_at?: string;
}

export function parseGreenhouse(jobs: GreenhouseJob[], company: WatchedCompany): RawListing[] {
  return jobs
    .filter((j) => isTechInternship(j.title))
    .map((j) => ({
      externalId: `${company.token}:${j.id}`,
      company: company.name,
      title: j.title.trim(),
      locations: splitLocations(j.location?.name),
      url: j.absolute_url,
      sourceUrl: j.absolute_url,
      status: 'open' as const,
      datePosted: j.first_published ? new Date(j.first_published).toISOString() : null,
      terms: termsFromText(j.title),
    }));
}

export const greenhouse = atsSource({
  id: 'greenhouse',
  label: 'Greenhouse',
  async fetchBoard(ctx, company) {
    const data = await fetchJson<{ jobs: GreenhouseJob[] }>(
      ctx.fetch,
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(company.token)}/jobs`,
    );
    return parseGreenhouse(data.jobs ?? [], company);
  },
});
