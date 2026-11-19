import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../../test/fixtures/discord-messages.ts';
import { fetchMessages, snowflakeTime } from './client.ts';
import { discord, messageLink, messageToListings, nextReadAt, NORTHERN_DEV_GUILD_ID } from './index.ts';
import type { DiscordMessage } from './types.ts';

// Build a snowflake for a given time so pagination cutoffs are testable.
const sf = (ms: number, seq = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(seq));
const msg = (id: string, content = 'Acme - SWE Intern https://acme.com/jobs/1'): DiscordMessage => ({
  id,
  channel_id: 'chan',
  content,
  timestamp: new Date(snowflakeTime(id)).toISOString(),
});

function mockFetch(pages: DiscordMessage[][], extra: { status?: number; body?: unknown }[] = []) {
  const calls: string[] = [];
  const queue = [...extra];
  const impl = (async (url: string) => {
    calls.push(url);
    const special = queue.shift();
    if (special) return new Response(JSON.stringify(special.body ?? {}), { status: special.status });
    const before = new URL(url).searchParams.get('before');
    const idx = before ? pages.findIndex((p) => p[0] && BigInt(p[0].id) < BigInt(before)) : 0;
    return new Response(JSON.stringify(idx === -1 ? [] : pages[idx]), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('fetchMessages', () => {
  const now = Date.parse('2026-11-04T00:00:00Z');
  // 150 messages, one per hour, newest first, split into pages of 100 + 50.
  const all = Array.from({ length: 150 }, (_, i) => msg(sf(now - i * 3_600_000)));
  const pages = [all.slice(0, 100), all.slice(100)];

  it('paginates with before= until the end', async () => {
    const { impl, calls } = mockFetch(pages);
    const out = await fetchMessages(impl, { token: 't', channelId: 'chan', notBefore: 0, pageDelayMs: () => 0 });
    expect(out).toHaveLength(150);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain(`before=${all[99]!.id}`);
  });

  it('stops at the cursor (incremental run)', async () => {
    const { impl, calls } = mockFetch(pages);
    const out = await fetchMessages(impl, { token: 't', channelId: 'chan', afterId: all[10]!.id, notBefore: 0 });
    expect(out).toHaveLength(10);
    expect(calls).toHaveLength(1);
  });

  it('stops at the backfill cutoff', async () => {
    const { impl } = mockFetch(pages);
    const out = await fetchMessages(impl, { token: 't', channelId: 'chan', notBefore: now - 24 * 3_600_000 + 1 });
    expect(out).toHaveLength(24);
  });

  it('retries after a 429', async () => {
    const { impl, calls } = mockFetch([all.slice(0, 5)], [{ status: 429, body: { retry_after: 0.01 } }]);
    const out = await fetchMessages(impl, { token: 't', channelId: 'chan', notBefore: 0 });
    expect(out).toHaveLength(5);
    expect(calls).toHaveLength(2);
  });

  it('explains 403s', async () => {
    const { impl } = mockFetch([], [{ status: 403, body: { message: 'Missing Access' } }]);
    await expect(fetchMessages(impl, { token: 't', channelId: 'chan', notBefore: 0 })).rejects.toThrow(/View Channel/);
  });
});

describe('discord source', () => {
  it('is skipped (not failed) without a token', () => {
    expect(discord.enabled({})).toBe('DISCORD_BOT_TOKEN not set');
    expect(discord.enabled({ DISCORD_BOT_TOKEN: 'x' })).toBe(true);
  });

  it('links crossposts back to the original northern.dev message', () => {
    expect(messageLink(MESSAGES.crosspost, 'my-guild')).toBe(
      'https://discord.com/channels/1045555763264880640/1286069729710309446/1299999999999999999',
    );
    expect(messageLink(MESSAGES.dashSeparated, NORTHERN_DEV_GUILD_ID)).toBe(
      `https://discord.com/channels/${NORTHERN_DEV_GUILD_ID}/1286069729710309446/1300000000000000004`,
    );
  });

  it('turns multi-posting messages into distinct listings', () => {
    const ls = messageToListings(MESSAGES.multiListing, NORTHERN_DEV_GUILD_ID);
    expect(ls.map((l) => l.externalId)).toEqual([
      '1286069729710309446:1300000000000000009#0',
      '1286069729710309446:1300000000000000009#1',
      '1286069729710309446:1300000000000000009#2',
    ]);
    expect(ls[2]).toMatchObject({ parseFailed: true });
  });

  it('advances the cursor and returns listings end-to-end', async () => {
    const now = new Date('2026-11-04T00:00:00Z');
    const m1 = msg(sf(now.getTime() - 1000), 'Figma: Software Engineer Intern https://boards.greenhouse.io/figma/jobs/1');
    const m2 = msg(sf(now.getTime() - 2000), 'lol');
    const { impl } = mockFetch([[m1, m2]]);
    const state: Record<string, unknown> = {};
    const res = await discord.fetch({ env: { DISCORD_BOT_TOKEN: 't', DISCORD_CHANNEL_ID: 'chan' }, state, log: () => {}, fetch: impl, now });
    expect(res.listings).toHaveLength(1);
    expect(res.listings[0]).toMatchObject({ company: 'Figma', status: 'open' });
    expect((state.cursors as Record<string, string>).chan).toBe(m1.id);
  });

  it('reads on its own irregular schedule, persisted in state', async () => {
    const env = { DISCORD_BOT_TOKEN: 't', DISCORD_CHANNEL_ID: 'chan' };
    const now = new Date('2026-11-04T00:00:00Z');
    const state: Record<string, unknown> = {};
    expect(discord.due!(env, state, now)).toBe(true);

    const { impl } = mockFetch([[]]);
    await discord.fetch({ env, state, log: () => {}, fetch: impl, now });
    const next = Date.parse(state.nextReadAt as string);
    expect(next - now.getTime()).toBeGreaterThanOrEqual(6 * 3_600_000);
    expect(next - now.getTime()).toBeLessThanOrEqual(18 * 3_600_000);

    expect(discord.due!(env, state, new Date(next - 1))).toMatch(/^next read after/);
    expect(discord.due!(env, state, new Date(next))).toBe(true);
    expect(discord.due!({ ...env, DISCORD_FORCE: '1' }, state, now)).toBe(true);
  });

  it('spreads reads 0.5x-1.5x the configured interval', () => {
    const now = new Date(0);
    expect(nextReadAt({}, now, () => 0).getTime()).toBe(6 * 3_600_000);
    expect(nextReadAt({}, now, () => 1).getTime()).toBe(18 * 3_600_000);
    expect(nextReadAt({ DISCORD_INTERVAL_HOURS: '24' }, now, () => 0.5).getTime()).toBe(24 * 3_600_000);
  });
});
