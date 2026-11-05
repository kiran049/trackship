// northern.dev #swe-intern (or any channel the bot can read).
//
// Setup A: the northern.dev admins add your bot to their server.
// Setup B: if the channel is an Announcement channel, "Follow" it into your own
//          server and point DISCORD_CHANNEL_ID at the followed copy.
// Either way the bot reads with GET /channels/{id}/messages on a schedule.

import type { RawListing, Source } from '../../types.ts';
import { fetchMessages, snowflakeTime } from './client.ts';
import { parseMessage } from './parser.ts';
import type { DiscordMessage } from './types.ts';

export const NORTHERN_DEV_GUILD_ID = '1045555763264880640';
export const SWE_INTERN_CHANNEL_ID = '1286069729710309446';
const IS_CROSSPOST = 1 << 1;

interface DiscordScratch {
  /** channelId -> newest message id processed */
  cursors?: Record<string, string>;
}

/** Link to the original message (the northern.dev one, for followed crossposts). */
export function messageLink(m: DiscordMessage, guildId: string): string {
  const ref = m.message_reference;
  if (ref?.message_id && ref.channel_id && ref.guild_id && ((m.flags ?? 0) & IS_CROSSPOST)) {
    return `https://discord.com/channels/${ref.guild_id}/${ref.channel_id}/${ref.message_id}`;
  }
  return `https://discord.com/channels/${guildId}/${m.channel_id}/${m.id}`;
}

export function messageToListings(m: DiscordMessage, guildId: string): RawListing[] {
  const postings = parseMessage(m);
  const link = messageLink(m, guildId);
  const posted = new Date(m.timestamp || snowflakeTime(m.id)).toISOString();
  return postings.map((p, i) => ({
    externalId: postings.length > 1 ? `${m.channel_id}:${m.id}#${i}` : `${m.channel_id}:${m.id}`,
    company: p.company,
    title: p.title,
    locations: p.locations,
    url: p.url,
    sourceUrl: link,
    status: 'open',
    datePosted: posted,
    terms: p.terms,
    ...(p.parseFailed ? { parseFailed: true, raw: p.raw } : {}),
  }));
}

export const discord: Source = {
  id: 'discord',
  label: 'Discord',
  mode: 'incremental',
  enabled: (env) => (env.DISCORD_BOT_TOKEN ? true : 'DISCORD_BOT_TOKEN not set'),

  async fetch(ctx) {
    const token = ctx.env.DISCORD_BOT_TOKEN!;
    const channelId = ctx.env.DISCORD_CHANNEL_ID || SWE_INTERN_CHANNEL_ID;
    const guildId = ctx.env.DISCORD_GUILD_ID || NORTHERN_DEV_GUILD_ID;
    const backfillDays = Number(ctx.env.DISCORD_BACKFILL_DAYS || 30);
    const scratch = ctx.state as DiscordScratch;
    scratch.cursors ??= {};

    const refetch = ctx.env.DISCORD_REFETCH === '1';
    const afterId = refetch ? undefined : scratch.cursors[channelId];
    const messages = await fetchMessages(ctx.fetch, {
      token,
      channelId,
      afterId,
      notBefore: ctx.now.getTime() - backfillDays * 86_400_000,
    });
    ctx.log(`${messages.length} new message(s) in channel ${channelId}${afterId ? '' : ` (backfill ${backfillDays}d)`}`);

    const blank = messages.filter((m) => !m.content && !m.embeds?.length).length;
    if (messages.length >= 3 && blank === messages.length) {
      ctx.log('WARNING: every message has empty content. Enable the "Message Content Intent" for your bot in the Developer Portal.');
    }

    if (messages[0]) scratch.cursors[channelId] = messages[0].id;
    const listings = messages.flatMap((m) => messageToListings(m, guildId));
    const failed = listings.filter((l) => l.parseFailed).length;
    if (failed) ctx.log(`${failed} posting(s) kept as raw text (parser could not extract company/title)`);
    return { listings };
  },
};
