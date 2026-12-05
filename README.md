# SWE Internship Tracker

One fast, filterable feed of software-engineering internships, aggregated from:

| Source | How | Notes |
|---|---|---|
| **Simplify** | `listings.json` from [SimplifyJobs/Summer2027-Internships](https://github.com/SimplifyJobs/Summer2027-Internships) (`dev` branch) | Primary. Includes Summer **and** Off-Season roles (same file, different `terms`). |
| **vanshb03** | `listings.json` from [vanshb03/Summer2027-Internships](https://github.com/vanshb03/Summer2027-Internships) (`dev`) | Same format; URLs are `go.vansh.nyc` shortlinks, resolved once and cached. |
| **Greenhouse / Lever / Ashby** | Public job-board APIs for a watchlist in [`ingest/config/companies.json`](ingest/config/companies.json) | Filtered to technical intern/co-op titles. |
| **Workday** | Employers' public career sites (the JSON their own search page uses), same watchlist | Intern postings only, via each site's intern job-type filter when it has one. Every 3 h, one site at a time. |
| **Discord** | northern.dev `#swe-intern`, read by a bot over REST | Optional; skipped when no token is configured. |

Everything is normalized into one schema, deduplicated across sources, and served by a small Node server that also refreshes the data on a timer. No database, no cron.

## Quick start

Requires Node 22.23+.

```sh
npm install
cp .env.example .env      # optional, only needed for Discord
npm run dev               # http://localhost:4321
```

`npm run dev` fetches listings by itself. With no data yet, the page says "Fetching listings for the first time" and fills in after about 30 seconds. After that it refreshes whenever the data is older than `INGEST_INTERVAL_MINUTES` (default 60), both when the dev server starts and while it runs. An open tab picks up the new data without reloading.

| Script | What it does |
|---|---|
| `npm run dev` | Astro dev server + background refresh (`INGEST_ON_DEV=0` turns the refresh off) |
| `npm run ingest` | Refresh now: run every enabled source, reconcile with `data/state.json`, write `data/listings.json` |
| `npm run build` | Static build of the page to `dist/` |
| `npm start` | Production server: serves `dist/` + the live feed, refreshes on a timer (what Railway runs) |
| `npm run preview` | `build` + `start`, to try the production setup locally |
| `npm test` | Unit tests (parsers, normalizers, dedupe, pipeline, logos, server, filters) |
| `npm run typecheck` | `tsc --noEmit` |

`SOURCES=simplify,discord npm run ingest` runs only the listed sources (others keep their cached data).

### Local data files (git-ignored)

- **`data/state.json`**: the pipeline's memory: every source's entries with `firstSeenAt`, the Discord cursor, the shortlink cache, and the listing-id map. **Keep it between runs.** Deleting it resets "New" badges and makes Discord backfill again.
- **`data/listings.json`**: the feed the page loads from `/data/listings.json` (~5 MB raw, ~570 KB brotli).

- **`data/tracker/<provider>-<id>.csv`**: each signed-in user's application tracker.
- **`data/session-secret`**: signs session cookies (generated on first start unless `SESSION_SECRET` is set).

Set `DATA_DIR` to keep all of it somewhere else.

## Application tracker

The **Tracker** tab is a small per-user spreadsheet of applications: company, role, status (Waiting for reply, OA, Recruiter screen, Technical / Behavioral with a round number, Final round, Offer, Rejected, Withdrawn), date applied, and notes. Browsing never needs an account; the tab only asks to sign in when you open it.

- Signed in, clicking **Apply** or **✓** on a listing adds it to the tracker as "Waiting for reply". Un-checking ✓ removes it (asking first if it has progress or notes).
- **Download CSV** / **Upload CSV**. Upload replaces the tracker and accepts your own spreadsheet as long as it has a header row with at least `Company` or `Role` (also recognized: `Position`, `Title`, `Status`/`Stage`, `Round`, `Date Applied`, `Notes`, `Link`/`URL`, `Location`). Other columns are ignored; free-form statuses like "Technical round 2" or "HackerRank OA" are mapped to the closest stage.
- Uploads are never stored as-is: they're parsed into the fixed tracker columns, every field is validated (plain one-line text with control/bidi/zero-width characters removed, http(s)-only links, real dates, length caps), and a fresh CSV is written from those rows. Binary files are refused, cells that spreadsheets would run as formulas are neutralized, and the download is served as an attachment with `nosniff`.
- Limits so the tracker can't be used as free storage: 1,000 rows and 512 KB per user (a real full season is ~300 KB), `TRACKER_STORAGE_MB` (default 500) for all users together, 120 edits/min and 20 uploads/hour per account. See `server/hardening.test.ts`.
- Accounts are OAuth only (Google, GitHub); no passwords, no user table. A user is `<provider>-<provider user id>`, so a Google and a GitHub login are separate trackers. Only the name and avatar are read.

Setup (each provider is optional):

| Provider | Create credentials | Callback URL |
|---|---|---|
| Google | [Google Cloud console](https://console.cloud.google.com/apis/credentials) → Create credentials → OAuth client ID → Web application | `<site>/auth/google/callback` |
| GitHub | [GitHub](https://github.com/settings/developers) → OAuth Apps → New OAuth App | `<site>/auth/github/callback` |

`<site>` is `http://localhost:4321` for `npm run dev`, or your Railway URL (set `PUBLIC_URL` to it if it differs from what the request says). Put the ids and secrets in `.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`) and restart. On Railway, attach a volume so trackers survive deploys.

Code: `server/api.ts` (routes), `server/auth.ts` (OAuth + signed session cookie), `server/tracker-model.ts` + `server/csv.ts` (row model, CSV), `server/tracker-store.ts` (files), `src/components/Tracker.tsx` (the tab).

## How it works

```
 sources/*  ──fetch──▶  RawListing[] ──reconcile with state──▶ StoredEntry[] (per source)
                                                                    │
                           normalize + dedupe + filter + logos ◀────┘
                                                │
                                 data/listings.json ──▶ /data/listings.json ──▶ Preact island

 scheduler: `npm run dev` and `npm start` re-run the whole thing every INGEST_INTERVAL_MINUTES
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
    ats/                 greenhouse.ts lever.ts ashby.ts workday.ts common.ts
    discord/             client.ts (REST) parser.ts (tolerant) index.ts (Source)
  logos.ts               company website + favicon check (logo-url.ts is shared with the page)
  scheduler.ts           runs run.ts in a child process on a timer
  paths.ts               where data lives (DATA_DIR / Railway volume / ./data)
  config/companies.json  ATS watchlist
  config/company-domains.json  company -> website, for logos
  test/fixtures/         sample Discord messages
server/
  index.ts               production server (static files, feed, /healthz, scheduler)
  feed.ts                /data/listings.json handler, shared by dev and prod
  static.ts              in-memory, pre-compressed dist/
  dev.ts                 Astro integration that gives `npm run dev` the same feed + refresh
src/
  pages/index.astro      static shell
  components/            App.tsx (state, filters) ListingRow.tsx Dropdown.tsx icons.tsx
  lib/                   filters.ts (pure, tested) feed.ts (load + live refresh) storage.ts time.ts sources.ts
```

### Listing schema

```ts
interface Listing {
  id: string;                    // stable across runs, even when new sources merge in
  company: string; title: string;
  domain?: string;               // company website, set only when a real favicon exists
  logoSmall?: boolean;           // that favicon is only 16px, so show it at native size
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

### Company logos

Logos are favicons from Google's favicon service, so they need the company's own website. Ingest works it out in two ways:

1. **From posting URLs.** `careers.google.com` → `google.com`, `metacareers.com` → Meta, `gs.com` → Goldman Sachs. A domain only counts if it resembles the company name, so job-board hosts (Workday, Greenhouse, iCIMS, Lever…) are ignored.
2. **From [`ingest/config/company-domains.json`](ingest/config/company-domains.json)**, a hand-written list for companies that only post on job boards. This list wins over (1).

Each domain is checked once: Google answers 404 with a generic globe when it has nothing, so those are skipped (then `www.` is tried). Results are cached in `state.json` for 30 days (7 days for misses), so later runs make almost no requests.

About two-thirds of listings get a logo; the rest keep the colored letter. To add one, put `"Company Name": "company.com"` in `company-domains.json`. Leave a company out rather than guess, because a wrong logo is worse than a letter.

## Deploying to Railway

The repo is ready to deploy as-is. Railway finds the [`Dockerfile`](Dockerfile), builds the page, and runs `server/index.ts`. That one process serves the site, the feed and `/healthz`, and re-runs ingest every `INGEST_INTERVAL_MINUTES`. You don't need a cron job, a second service or a database.

1. **New project → Deploy from GitHub repo** → pick this repo. The first build takes a couple of minutes.
2. **Settings → Networking → Generate Domain.** If it asks for a port, use the one shown in the deploy logs (`listening on :…`). Railway sets `PORT`, and the server uses it.
3. **Add a volume** (strongly recommended): right-click the service → *Attach volume* → mount path `/data`. The server detects it through `RAILWAY_VOLUME_MOUNT_PATH`. Without a volume, every deploy starts from scratch. The page then shows "Fetching listings…" for about 30 seconds after each deploy, "New" badges reset, and Discord re-reads its backfill window.
4. **Variables** (optional):

   | Variable | Default | |
   |---|---|---|
   | `DISCORD_BOT_TOKEN` | – | Enables the Discord source (see below) |
   | `INGEST_INTERVAL_MINUTES` | `60` | How often to refresh (min 5) |
   | `SOURCES` | all | e.g. `simplify,greenhouse` |
   | `DATA_DIR` | volume or `/app/data` | Override the data location |
   | `INGEST_SCHEDULE` | on | `0` disables the timer (serve only) |

5. Optional: **Settings → Deploy → Healthcheck Path** `/healthz`. It returns `200` as soon as the server is up and includes the ingest status (`running`, `lastFinishedAt`, `lastExitCode`, `nextRunAt`).

Every push to `main` redeploys. Logs show each ingest run line by line, prefixed `[ingest]`.

Railway's `railway.json` "config as code" is deprecated, and the replacement isn't read on deploy. That's why the build is described entirely by the Dockerfile and needs no Railway-specific file.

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

For **Workday**, `token` is the career site URL as it appears in the browser (a locale like `/en-US` is fine):

```json
{ "name": "NVIDIA", "ats": "workday", "token": "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite" }
```

27 Workday sites were verified on 2026-11-19 (Dell, Qualcomm, Walmart, Comcast and Expedia need their correct site names before they can be added). Workday runs every `WORKDAY_INTERVAL_HOURS` (default 3); `WORKDAY_FORCE=1 npm run ingest` runs it now. At the first `429 Too Many Requests` it stops asking any further site and waits at least 24 h.

### Workday from your own computer (`npm run push:workday`)

Workday answers 429 to the Railway server's (shared) IP, so production gets Workday data from the owner's Mac instead, on a schedule:

```sh
npm run schedule:workday             # set up once: this Mac pushes on its own from now on
npm run schedule:workday -- --remove # stop it
npm run push:workday                 # or push once by hand (--force: even if one ran recently)
tail -f ~/Library/Logs/trackship-push-workday.log
```

The scheduled job is a launchd agent that starts the push every hour while you're logged in. Each run decides for itself whether a Workday fetch is due, so a fetch happens about every 6 hours, counting manual runs and uploads from any other computer. When the Mac was asleep or offline, it catches up within an hour of coming back. Hours with nothing to do end in one log line. Problems that need you (token mismatch, server not set up, Workday blocking your IP) show a macOS notification, once per problem.

Every push checks first that the server is reachable and accepts the token, then fetches one site at a time, identifies itself as trackship.tech, and at the first 429 stops, uploads nothing, and won't contact Workday again for 24 hours. The server checks every upload against the watchlist (company names, ids, and links must belong to the watched Workday sites) before saving it, then refreshes the site within a minute.

Setup, once:

1. `openssl rand -hex 32` and put the result in **both** places as `INGEST_UPLOAD_TOKEN`: your `.env` and Railway's variables.
2. Set `WORKDAY_MODE=upload` in **both** places: the server stops contacting Workday, and your local `npm run dev` shows the last upload instead of fetching Workday a second time.
3. `npm run schedule:workday`. Run it again if you move the project folder or reinstall Node.

**Not included, on purpose:** LinkedIn, Indeed and Handshake forbid automated access in their terms, offer no public API for reading postings, and Handshake requires a student login. levels.fyi's robots.txt asks sites that repackage its content not to crawl it. Most postings on those sites come from company career sites anyway, so growing this watchlist is how coverage grows.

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

Astro renders a static shell; one Preact island (about 28 KB of JS) loads `listings.json` and does everything client-side:

- Instant search across company, role and location (all words must match). Press `/` to focus, `Esc` to clear.
- Filters: category (default **Software**), season, location region (US / Canada / Remote / Other), source, posted within, Saved / Applied / Hidden list, hide closed. Each option shows a live count.
- Sort by newest or company A–Z.
- "New" badge for roles first seen in the last 24h. Source badges link to the original posting.
- Saved / Applied / Hidden statuses are stored in `localStorage` on your device only. Signed in, Applied also syncs with the Tracker tab (see [Application tracker](#application-tracker)).
- Filter state lives in the URL, so a filtered view can be bookmarked or shared.
- Company logos (see above), with a letter avatar as fallback.
- Live updates: while the server is refreshing, the header pill says *Refreshing…*. When the new data lands, it's swapped in without a reload, keeping your filters and scroll position.
- `/feedback`: pick a topic (new internship source, bug, feature request, other) and write a message; **Send** opens the visitor's own email app addressed to support@trackship.tech (with a **Copy message** fallback). Nothing is sent to or stored on the server.
- `/privacy-policy`: written against what the code actually does (`src/pages/privacy-policy.astro` names the files each section describes). Update it when data handling changes.
- Dark by default with a light toggle. Dense table on desktop, cards on mobile. Rows render incrementally as you scroll.

## Not done yet

- speedyapply/2027-SWE-College-Jobs only publishes Markdown tables; a Markdown-table source would be needed to include it.
