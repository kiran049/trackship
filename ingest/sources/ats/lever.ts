// https://api.lever.co/v0/postings/{token}?mode=json

import { fetchJson } from '../../http.ts';
import { splitLocations, workModeOf } from '../../normalize/location.ts';
import { termsFromText } from '../../normalize/terms.ts';
import type { RawListing } from '../../types.ts';
import { atsSource, isTechInternship, type WatchedCompany } from './common.ts';

export interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number;
  workplaceType?: string;
  categories?: { commitment?: string; location?: string; allLocations?: string[]; team?: string };
}

export function parseLever(postings: LeverPosting[], company: WatchedCompany): RawListing[] {
  return postings
    .filter((p) => isTechInternship(p.text, p.categories?.commitment))
    .map((p) => {
      const locations = splitLocations(p.categories?.allLocations?.length ? p.categories.allLocations : p.categories?.location);
      return {
        externalId: `${company.token}:${p.id}`,
        company: company.name,
        title: p.text.trim(),
        locations,
        url: p.hostedUrl,
        sourceUrl: p.hostedUrl,
        status: 'open' as const,
        datePosted: p.createdAt ? new Date(p.createdAt).toISOString() : null,
        terms: termsFromText(p.text),
        workMode: workModeOf(locations, p.workplaceType === 'unspecified' ? null : p.workplaceType),
      };
    });
}

export const lever = atsSource({
  id: 'lever',
  label: 'Lever',
  async fetchBoard(ctx, company) {
    const postings = await fetchJson<LeverPosting[]>(
      ctx.fetch,
      `https://api.lever.co/v0/postings/${encodeURIComponent(company.token)}?mode=json`,
    );
    return parseLever(postings, company);
  },
});
