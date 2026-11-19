// Realistic sample messages in the shapes seen in internship channels:
// bot embeds, labeled posts, casual one-liners, link drops, multi-listing
// posts, and chatter. Keyed by scenario name.

import type { DiscordMessage } from '../../sources/discord/types.ts';

const base = (id: string, over: Partial<DiscordMessage>): DiscordMessage => ({
  id,
  channel_id: '1286069729710309446',
  content: '',
  timestamp: '2026-11-03T15:04:05.000000+00:00',
  author: { id: '1', username: 'poster' },
  embeds: [],
  ...over,
});

export const MESSAGES = {
  embedWithFields: base('1300000000000000001', {
    author: { id: '2', username: 'JobBot', bot: true },
    embeds: [
      {
        title: 'Software Engineer Intern (Summer 2027)',
        url: 'https://stripe.com/jobs/listing/software-engineer-intern/7123456',
        author: { name: 'Stripe' },
        fields: [
          { name: 'Location', value: 'San Francisco, CA / Seattle, WA', inline: true },
          { name: 'Season', value: 'Summer 2027', inline: true },
        ],
      },
    ],
  }),

  embedTitleSplit: base('1300000000000000002', {
    embeds: [
      {
        title: 'Shopify | Backend Developer Intern - Winter 2027',
        description: '📍 Toronto, ON\n[Apply here](https://www.shopify.com/careers/backend-developer-intern-winter-2027_8a7b6c)',
      },
    ],
  }),

  labeledText: base('1300000000000000003', {
    content: [
      '🚨 **New Internship Alert** 🚨',
      '**Company:** Wealthsimple',
      '**Role:** Software Developer Intern (Summer 2027)',
      '**Location:** Toronto, ON or Remote in Canada',
      '**Apply:** <https://jobs.ashbyhq.com/wealthsimple/5f0a1b2c-3d4e-4f50-8a9b-0c1d2e3f4a5b>',
    ].join('\n'),
  }),

  dashSeparated: base('1300000000000000004', {
    content: 'Jane Street – Software Engineer Intern (NYC)\nhttps://www.janestreet.com/join-jane-street/position/7654321001/',
  }),

  atSeparated: base('1300000000000000005', {
    content: 'Software Engineering Intern @ Ramp — New York, NY https://jobs.ashbyhq.com/ramp/0c3e1a7e-2b5d-4c3f-9e8a-1f2a3b4c5d6e',
  }),

  casualOneLiner: base('1300000000000000006', {
    content: 'Databricks SWE intern apps are open!! https://www.databricks.com/company/careers/open-positions/job?gh_jid=7123999',
  }),

  linkOnlyLever: base('1300000000000000007', {
    content: 'https://jobs.lever.co/palantir/ac0dc094-2480-43c2-8495-26ade227ff4f',
  }),

  linkOnlyWorkday: base('1300000000000000008', {
    content:
      'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Software-Engineering-Intern--Summer-2027_JR1999999',
  }),

  multiListing: base('1300000000000000009', {
    content: [
      'New postings today:',
      '- Figma: Software Engineer Intern https://boards.greenhouse.io/figma/jobs/5550001',
      '- Notion — SWE Intern (Summer 2027) https://jobs.ashbyhq.com/notion/3fba1c39-c5cb-47d7-9ad2-1cec4d7e9d0c',
      '- https://jobs.lever.co/spotify/11111111-2222-4333-8444-555555555555',
    ].join('\n'),
  }),

  chatter: base('1300000000000000010', {
    content: 'anyone heard back from amazon yet? <:pepe_cry:123456789012345678>',
  }),

  unparseableWithLink: base('1300000000000000011', {
    content: 'yo check this out lol https://bit.ly/3xYzAbc',
  }),

  crosspost: base('1300000000000000012', {
    channel_id: '999999999999999999',
    author: { id: '3', username: 'northern.dev #swe-intern', bot: true },
    flags: 2,
    message_reference: {
      guild_id: '1045555763264880640',
      channel_id: '1286069729710309446',
      message_id: '1299999999999999999',
    },
    content: '**Coinbase** - Software Engineer Intern, Summer 2027 https://www.coinbase.com/careers/positions/7000001?gh_jid=7000001',
  }),

  imageOnly: base('1300000000000000013', {
    content: 'https://cdn.discordapp.com/attachments/1/2/meme.png',
  }),

  // northern.dev's bot: the company is only in the "# [Company](<url>)" heading;
  // the embed has the role, fields, and no author. The second embed is an ad.
  headingCompany: base('1300000000000000014', {
    author: { id: '4', username: 'Nordique', bot: true },
    content: '# [Abridge](<https://job.northern.dev/abridge-member-of-technical-staff-intern-2a2eba55>)',
    embeds: [
      {
        title: 'Member of Technical Staff - Intern',
        url: 'https://job.northern.dev/abridge-member-of-technical-staff-intern-2a2eba55',
        fields: [
          { name: 'Level', value: '🚀 Internship' },
          { name: 'Location', value: '📍 New York, NY | San Francisco, CA', inline: true },
          { name: 'Sponsorship', value: '❌ Not available', inline: true },
          { name: 'Start', value: '📅 Summer 2027', inline: true },
        ],
      },
      {
        description:
          '🍀 find warm intros to recruiters and professionals at Abridge & more\n\n✅ create a [Happenstance account](<https://happenstance.ai/invite/friend/x>)',
      },
    ],
  }),
} satisfies Record<string, DiscordMessage>;
