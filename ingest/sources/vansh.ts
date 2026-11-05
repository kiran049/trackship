// vanshb03/Summer2027-Internships — same listings.json family as Simplify,
// but every `url` is a go.vansh.nyc shortlink. We resolve each shortlink once
// (one request, 302 Location header, no redirect followed) and cache the
// target in state, so dedupe can match the real ATS URL.

import { fetchJson, mapLimit, USER_AGENT } from '../http.ts';
import type { Source } from '../types.ts';
import { parseSimplifyRows, type SimplifyRow } from './simplify-format.ts';

const REPO = 'vanshb03/Summer2027-Internships';
const LISTINGS_URL = `https://raw.githubusercontent.com/${REPO}/dev/.github/scripts/listings.json`;
const SHORTLINK = /^https:\/\/go\.vansh\.nyc\/[0-9A-Za-z]{1,6}$/;

interface VanshScratch {
  resolved?: Record<string, string>;
}

async function resolveShortlink(fetchImpl: typeof fetch, url: string): Promise<string | null> {
  try {
    const res = await fetchImpl(url, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    const loc = res.headers.get('location');
    return res.status >= 300 && res.status < 400 && loc ? new URL(loc, url).toString() : null;
  } catch {
    return null;
  }
}

export const vansh: Source = {
  id: 'vanshb03',
  label: 'vanshb03',
  mode: 'snapshot',
  enabled: () => true,
  async fetch(ctx) {
    const rows = await fetchJson<SimplifyRow[]>(ctx.fetch, LISTINGS_URL, { timeoutMs: 60_000 });
    const listings = parseSimplifyRows(rows, {
      now: ctx.now,
      closedRetentionDays: 30,
      sourceUrl: () => `https://github.com/${REPO}`,
    });

    const scratch = ctx.state as VanshScratch;
    const cache = (scratch.resolved ??= {});
    const limit = Number(ctx.env.VANSH_RESOLVE_LIMIT || 3000);
    const todo = [...new Set(listings.map((l) => l.url).filter((u): u is string => !!u && SHORTLINK.test(u) && !cache[u]))].slice(0, limit);
    if (todo.length) {
      ctx.log(`resolving ${todo.length} shortlink(s)...`);
      const results = await mapLimit(todo, 8, (u) => resolveShortlink(ctx.fetch, u));
      todo.forEach((u, i) => results[i] && (cache[u] = results[i]!));
    }

    // Drop cache entries for listings that no longer exist.
    const live = new Set(listings.map((l) => l.url));
    for (const k of Object.keys(cache)) if (!live.has(k)) delete cache[k];

    for (const l of listings) if (l.url && cache[l.url]) l.url = cache[l.url]!;
    const unresolved = listings.filter((l) => l.url && SHORTLINK.test(l.url)).length;
    ctx.log(`${rows.length} rows, ${listings.length} kept, ${unresolved} shortlink(s) unresolved`);
    return { listings };
  },
};
