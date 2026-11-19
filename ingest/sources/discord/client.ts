// Minimal Discord REST client for a bot token. No gateway connection.

import { USER_AGENT } from '../../http.ts';
import type { DiscordMessage } from './types.ts';

const API = 'https://discord.com/api/v10';
const DISCORD_EPOCH = 1420070400000n;

export const snowflakeTime = (id: string) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);

export class DiscordError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get<T>(fetchImpl: typeof fetch, token: string, path: string, attempt = 0): Promise<T> {
  const res = await fetchImpl(`${API}${path}`, {
    headers: { authorization: `${token}`, 'user-agent': `DiscordBot (${USER_AGENT}, 1.0)` },
    signal: AbortSignal.timeout(30_000),
  });

  if (res.status === 429 && attempt < 2) {
    const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
    await sleep(Math.ceil((body.retry_after ?? 1) * 1000) + 100);
    return get(fetchImpl, token, path, attempt + 1);
  }
  if (res.status >= 500 && attempt < 2) {
    await sleep(1000 * 2 ** attempt);
    return get(fetchImpl, token, path, attempt + 1);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const hint =
      res.status === 401
        ? 'DISCORD_BOT_TOKEN is invalid (use a *bot* token from the Developer Portal).'
        : res.status === 403
          ? 'The bot cannot see this channel: it must be in the server and have View Channel + Read Message History there.'
          : res.status === 404
            ? 'Unknown channel: check DISCORD_CHANNEL_ID.'
            : '';
    throw new DiscordError(`Discord ${res.status} on ${path}. ${hint} ${text.slice(0, 200)}`.trim());
  }

  // Pre-emptively respect the bucket when we're about to run dry.
  if (res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset-after') ?? '1');
    await sleep(Math.ceil(reset * 1000));
  }
  return (await res.json()) as T;
}

export interface FetchMessagesOptions {
  token: string;
  channelId: string;
  /** Stop at (and exclude) this message id: everything newer than the last run. */
  afterId?: string;
  /** Stop at messages older than this (ms since epoch). */
  notBefore: number;
  /** Default 10 (1,000 messages); a twice-daily incremental read is usually 1 page. */
  maxPages?: number;
  /** Pause before each page after the first. Default: random 3–8 s. */
  pageDelayMs?: () => number;
}

const defaultPageDelay = () => 3000 + Math.random() * 5000;

/**
 * Page backwards from the newest message (GET /channels/{id}/messages?before=)
 * until we reach `afterId`, `notBefore`, or `maxPages`. Returns newest first.
 */
export async function fetchMessages(fetchImpl: typeof fetch, opts: FetchMessagesOptions): Promise<DiscordMessage[]> {
  const out: DiscordMessage[] = [];
  const after = opts.afterId ? BigInt(opts.afterId) : null;
  let before: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? 10); page++) {
    if (page > 0) await sleep((opts.pageDelayMs ?? defaultPageDelay)());
    const q = new URLSearchParams({ limit: '100' });
    if (before) q.set('before', before);
    const batch = await get<DiscordMessage[]>(fetchImpl, opts.token, `/channels/${opts.channelId}/messages?${q}`);
    if (!batch.length) break;
    for (const m of batch) {
      if (after !== null && BigInt(m.id) <= after) return out;
      if (snowflakeTime(m.id) < opts.notBefore) return out;
      out.push(m);
    }
    if (batch.length < 100) break;
    before = batch.at(-1)!.id;
  }
  return out;
}
