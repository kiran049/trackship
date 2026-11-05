// https://api.ashbyhq.com/posting-api/job-board/{token}

import { fetchJson } from '../../http.ts';
import { splitLocations, workModeOf } from '../../normalize/location.ts';
import { termsFromText } from '../../normalize/terms.ts';
import type { RawListing } from '../../types.ts';
import { atsSource, isTechInternship, type WatchedCompany } from './common.ts';

export interface AshbyJob {
  id: string;
  title: string;
  jobUrl: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  isRemote?: boolean;
  workplaceType?: string | null;
  employmentType?: string;
  publishedAt?: string;
  isListed?: boolean;
}

export function parseAshby(jobs: AshbyJob[], company: WatchedCompany): RawListing[] {
  return jobs
    .filter((j) => j.isListed !== false && isTechInternship(j.title, j.employmentType))
    .map((j) => {
      const locations = splitLocations([j.location ?? '', ...(j.secondaryLocations ?? []).map((s) => s.location ?? '')]);
      return {
        externalId: `${company.token}:${j.id}`,
        company: company.name,
        title: j.title.trim(),
        locations,
        url: j.jobUrl,
        sourceUrl: j.jobUrl,
        status: 'open' as const,
        datePosted: j.publishedAt ? new Date(j.publishedAt).toISOString() : null,
        terms: termsFromText(j.title),
        workMode: workModeOf(locations, j.workplaceType ?? (j.isRemote ? 'remote' : null)),
      };
    });
}

export const ashby = atsSource({
  id: 'ashby',
  label: 'Ashby',
  async fetchBoard(ctx, company) {
    const data = await fetchJson<{ jobs: AshbyJob[] }>(
      ctx.fetch,
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(company.token)}`,
    );
    return parseAshby(data.jobs ?? [], company);
  },
});
