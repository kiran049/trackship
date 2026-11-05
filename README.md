# SWE Internship Tracker

One fast, filterable feed of software-engineering internships, aggregated from:

| Source | How | Notes |
|---|---|---|
| **Simplify** | `listings.json` from [SimplifyJobs/Summer2027-Internships](https://github.com/SimplifyJobs/Summer2027-Internships) (`dev` branch) | Primary. Includes Summer **and** Off-Season roles (same file, different `terms`). |
| **vanshb03** | `listings.json` from [vanshb03/Summer2027-Internships](https://github.com/vanshb03/Summer2027-Internships) (`dev`) | Same format; URLs are `go.vansh.nyc` shortlinks, resolved once and cached. |
| **Greenhouse / Lever / Ashby** | Public job-board APIs for a watchlist in [`ingest/config/companies.json`](ingest/config/companies.json) | Filtered to technical intern/co-op titles. |
| **Discord** | northern.dev `#swe-intern`, read by a bot over REST | Optional; skipped when no token is configured. |

Everything is normalized into one schema, deduplicated across sources, and served as a static page. No server, no database.

## Quick start

Requires Node 22.23+.

```sh
npm install
cp .env.example .env      # optional, only needed for Discord
npm run ingest            # fetch all sources -> public/data/listings.json (~1 min first run)
npm run dev               # http://localhost:4321
```

| Script | What it does |
|---|---|
| `npm run ingest` | Run every enabled source, reconcile with `data/state.json`, write `public/data/listings.json` |
| `npm run dev` | Astro dev server |
| `npm run build` / `preview` | Static build to `dist/` / serve it |
| `npm test` | Unit tests (parsers, normalizers, dedupe, pipeline, filters) |
| `npm run typecheck` | `tsc --noEmit` |

`SOURCES=simplify,discord npm run ingest` runs only the listed sources (others keep their cached data).

### Local data files (git-ignored)

- **`data/state.json`**: the pipeline's memory: every source's entries with `firstSeenAt`, the Discord cursor, the shortlink cache, and the listing-id map. **Keep it between runs.** Deleting it resets "New" badges and makes Discord backfill again.
- **`public/data/listings.json`**: the feed the frontend loads (~500 KB gzipped).

## How it works

```
 sources/*  ──fetch──▶  RawListing[] ──reconcile with state──▶ StoredEntry[] (per source)
                                                                    │
                                    normalize + dedupe + filter ◀───┘
                                                │
                                public/data/listings.json ──▶ Astro page + Preact island
```

```
ingest/
  types.ts               Source interface, RawListing, Listing (shared with the frontend)
  run.ts                 entry point
  pipeline.ts            reconcile() + buildListings(): pure, tested
  dedupe.ts              cross-source dedupe: pure, tested
  normalize/             url · text · terms · category · location
  sources/
    index.ts             registry (priority order)
    simplify-format.ts   parser shared by Simplify + vanshb03
    simplify.ts  vansh.ts
    ats/                 greenhouse.ts lever.ts ashby.ts common.ts
    discord/             client.ts (REST) parser.ts (tolerant) index.ts (Source)
  config/companies.json  ATS watchlist
  test/fixtures/         sample Discord messages
src/
  pages/index.astro      static shell
  components/            App.tsx (state, filters) ListingRow.tsx Dropdown.tsx icons.tsx
  lib/                   filters.ts (pure, tested) storage.ts time.ts sources.ts
```

### Listing schema

```ts
interface Listing {
  id: string;                    // stable across runs, even when new sources merge in
  company: string; title: string;
  locations: string[];
  regions: ('US' | 'Canada' | 'Remote' | 'Other')[];
  workMode: 'remote' | 'hybrid' | 'onsite' | 'unknown';
  terms: string[];               // ["Summer 2027"]; [] = unspecified
  category: 'Software' | 'AI/ML/Data' | 'Quant' | 'Hardware' | 'Product' | 'Other';
  url: string;                   // apply link
  sources: { id; label; url }[]; // per-source links (Simplify page, Discord message, ATS posting)
  datePosted: string | null;     // earliest across sources
  firstSeenAt: string;           // when *we* first saw it ("New" = last 24h)
  lastSeenAt: string;
  status: 'open' | 'closed';
  closedAt?: string;
  sponsorship?: string; degrees?: string[];
  parseFailed?: boolean; raw?: string;   // Discord posts the parser couldn't structure
}
```

### Deduplication

1. **Canonical URL (strong).** Tracking params, locale segments and `/apply` suffixes are stripped. Known ATSes are keyed by their posting ID, so the same job matches across hosts:
   `greenhouse:<id>` (including company sites using `?gh_jid=`), `lever:<uuid>`, `ashby:<uuid>`, `workday:<tenant>:<req-id>`.
   Generic landing pages (`acme.com/careers`) never count as a match.
2. **Company + title (fuzzy).** Company names are normalized ("Stripe, Inc." → `stripe`), and so are titles ("Software Engineering Internship – Summer 2027" → `software engineer intern`). A fuzzy match only merges listings from **different** sources with compatible terms and locations. Two Simplify rows with the same title in different cities stay separate. Ambiguous matches are left unmerged, because a visible duplicate is better than a wrong merge.

When a role merges, the highest-priority source supplies company, title and URL; dates take the earliest value; every source gets a badge.

### Status, retention, scope

- **Simplify / vanshb03:** `active: false` → closed; `is_visible: false` → dropped.
- **ATS boards:** a posting that disappears from its board → closed. If one company's board fails to fetch, its postings are left untouched.
- **Discord** has no close signal, so Discord posts stay open. When a listing also appears in Simplify or an ATS, those sources decide its status.
- Closed roles are kept for **30 days**, then dropped.
- Roles whose terms have all ended are dropped. Roles with no stated term are kept and shown as *Unspecified*. Winter = Jan–Apr, Spring = Jan–May, Summer = May–Aug, Fall = Sep–Dec.
- On the first run of a source, `firstSeenAt` is backdated to `datePosted`, so a fresh install doesn't flag thousands of roles as New.

## Discord setup (northern.dev `#swe-intern`)

The bot uses only the REST endpoint `GET /channels/{id}/messages` (paginated with `before=`) on each ingest run. There is no gateway connection and no always-on process. **Never use a user token or a self-bot; it violates Discord's ToS.**

### 1. Create the bot

1. Go to <https://discord.com/developers/applications> → **New Application**.
2. **Bot** tab → **Reset Token** → copy it into `.env` as `DISCORD_BOT_TOKEN`.
3. In the same tab, enable **Message Content Intent**. Without it Discord returns empty `content`/`embeds`, and the ingest log will warn you. Bots in fewer than 100 servers can toggle this freely.
4. Turn off **Public Bot** if you don't want others to be able to invite it.
5. Build the invite link with only the permissions the bot needs: *View Channel* + *Read Message History* (`66560`):
   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot&permissions=66560
   ```

### 2a. Option A (current path): northern.dev adds the bot

Send the invite link above to a northern.dev admin; adding a bot requires *Manage Server*. Useful points to include:
- It's read-only: View Channel + Read Message History, nothing else.
- It reads only `#swe-intern`, a few times a day.
- It never posts and doesn't hold a gateway connection.

Then keep the defaults:

```
DISCORD_CHANNEL_ID=1286069729710309446   # #swe-intern
DISCORD_GUILD_ID=1045555763264880640     # northern.dev
```

If the admins restrict `#swe-intern` by role, they'll need to grant the bot's role access to that channel.

### 2b. Option B: follow the channel into your own server

> As of 2026-11-04, `#swe-intern` has **no Follow button**: it's a regular text channel, not an Announcement channel. Option B only works if the admins convert it.

If it ever becomes an Announcement channel:
1. Create a private server and a channel (e.g. `#swe-intern-mirror`).
2. In northern.dev, click **Follow** on `#swe-intern` → pick your channel. You need *Manage Webhooks* in your server.
3. Invite your bot to **your** server with the link above.
4. Point the bot at the copy:
   ```
   DISCORD_CHANNEL_ID=<your mirror channel id>
   DISCORD_GUILD_ID=<your server id>
   ```

Crossposted messages carry a `message_reference` to the original, so "Discord" badges still link to the northern.dev message.

To copy IDs, enable *User Settings → Advanced → Developer Mode*, then right-click a server or channel → **Copy ID**.

### How messages are parsed

[`ingest/sources/discord/parser.ts`](ingest/sources/discord/parser.ts) tries, in order:
1. **Embeds**: author, title, fields, url. Handles titles like "Company | Role".
2. **Labeled text**: `Company:`, `Role:`, `Location:`, `Apply:` (markdown and emoji tolerated).
3. **Multi-listing messages**: one posting per line that carries a job URL.
4. **Free text**: `Company – Role (City)`, `Role @ Company — City`, "Databricks SWE intern apps are open!".
5. **Link only**: company and title recovered from ATS URL shapes (Greenhouse/Lever/Ashby board slug, Workday tenant and title slug).

Messages without a job-looking URL (chatter, memes) are ignored. If a message has a URL but no recognizable company or title, it is **kept**: it's stored with `parseFailed: true` and the raw text, and shows a "Raw post" tag in the UI. Test cases are in [`ingest/test/fixtures/discord-messages.ts`](ingest/test/fixtures/discord-messages.ts); add real messages there whenever the parser misses one.

Runs are incremental: each run reads only messages newer than the stored cursor. The first run backfills `DISCORD_BACKFILL_DAYS` (default 30). After a parser change, run `DISCORD_REFETCH=1 npm run ingest` to re-read and re-parse that window. Edits to old messages are not picked up.

## ATS watchlist

Edit [`ingest/config/companies.json`](ingest/config/companies.json):

```json
{ "name": "Stripe", "ats": "greenhouse", "token": "stripe" }
```

`token` is the board slug: `boards.greenhouse.io/<token>`, `jobs.lever.co/<token>`, `jobs.ashbyhq.com/<token>`. To check a token, open the API URL directly:
`https://boards-api.greenhouse.io/v1/boards/<token>/jobs` · `https://api.lever.co/v0/postings/<token>?mode=json` · `https://api.ashbyhq.com/posting-api/job-board/<token>`.
The seed list contains 28 boards, all verified on 2026-11-04. Some have no intern postings yet; they'll appear when roles open.

## Adding a source

1. Create `ingest/sources/<name>.ts` implementing `Source`:

   ```ts
   import type { Source } from '../types.ts';

   export const mySource: Source = {
     id: 'mysource',                 // also the badge color key in src/lib/sources.ts
     label: 'My Source',
     mode: 'snapshot',               // 'snapshot': full set each run (missing => closed)
                                     // 'incremental': only new items each run (kept forever)
     enabled: (env) => (env.MY_TOKEN ? true : 'MY_TOKEN not set'),   // string = skipped, not failed
     async fetch(ctx) {
       const rows = await (await ctx.fetch('https://example.com/jobs.json')).json();
       return {
         listings: rows.map((r) => ({
           externalId: String(r.id),
           company: r.company,
           title: r.title,
           locations: r.locations ?? [],
           url: r.applyUrl,
           sourceUrl: r.pageUrl,
           status: 'open',
           datePosted: r.postedAt ?? null,
           // optional: terms, category, workMode. Inferred from title/locations if omitted.
         })),
       };
     },
   };
   ```

2. Add it to `SOURCES` in [`ingest/sources/index.ts`](ingest/sources/index.ts). Its position sets its priority when merging.
3. Optionally add a badge color in [`src/lib/sources.ts`](src/lib/sources.ts).
4. Add a parser test with a fixture.

`ctx.state` is a persistent per-source object for cursors and caches. If a source throws, the run continues and that source's previous data is kept.

## Frontend

Astro renders a static shell; one Preact island (about 27 KB of JS) loads `listings.json` and does everything client-side:

- Instant search across company, role and location (all words must match). Press `/` to focus, `Esc` to clear.
- Filters: category (default **Software**), season, location region (US / Canada / Remote / Other), source, posted within, Saved / Applied / Hidden list, hide closed. Each option shows a live count.
- Sort by newest or company A–Z.
- "New" badge for roles first seen in the last 24h. Source badges link to the original posting.
- Saved / Applied / Hidden statuses are stored in `localStorage` on your device only.
- Filter state lives in the URL, so a filtered view can be bookmarked or shared.
- Dark by default with a light toggle. Dense table on desktop, cards on mobile. Rows render incrementally as you scroll.

## Not done yet

- Hosting and the scheduled GitHub Actions run (ingest every ~2h → deploy), deferred for now. When added, `data/state.json` needs to persist between runs (e.g. on a `data` branch).
- speedyapply/2027-SWE-College-Jobs only publishes Markdown tables; a Markdown-table source would be needed to include it.
