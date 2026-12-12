# trackship

trackship compiles multiple CS job boards into one list with a built in tracker, streamlining the internship application process.

Live at **https://trackship.tech**

## What it does

- Collects internships from several places and removes duplicates.
- Lets you search and filter by category, season, location, and posting date.
- Marks roles added in the last day as **New**.
- Lets you save, apply to, or hide a role. These are kept on your device.
- Has a **Tracker** tab for your applications and where each one stands. Sign in with Google or GitHub. You can download or upload it as a CSV.
- Refreshes on its own every hour.

## Where the listings come from

- [Simplify's internship list](https://github.com/SimplifyJobs/Summer2027-Internships)
- [vanshb03's internship list](https://github.com/vanshb03/Summer2027-Internships)
- Company job boards (Greenhouse, Lever, Ashby, Workday) for the companies in [`ingest/config/companies.json`](ingest/config/companies.json)
- Discord channels: The northern.dev Discord `#swe-intern` channel (optional)

It does not pull from LinkedIn, Indeed, or Handshake as of right now.

## Run it yourself

Node 22.23 or newer.

```sh
git clone https://github.com/kiran049/swe-tracker
cd swe-tracker
npm install
npm run dev
```

Open http://localhost:4321.


### Example `.env`

Copy `.env.example` to `.env`. Everything is optional.

```sh
# Listings from Discord (needs a bot that can read the channel)
DISCORD_BOT_TOKEN=

# Sign-in for the Tracker tab (Google, GitHub, or both)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=

# How often to refresh listings, in minutes
INGEST_INTERVAL_MINUTES=60
```

`.env.example` has every option, with a short note on each.

**Sign-in:** make an OAuth app in the [Google Cloud console](https://console.cloud.google.com/apis/credentials) or in [GitHub's developer settings](https://github.com/settings/developers). Set the callback URL to `http://localhost:4321/auth/google/callback` (or `/auth/github/callback`). Once the site is online, use its real address instead.

**Discord:** make a bot at https://discord.com/developers/applications and turn on **Message Content Intent**. 

## Add a company

Add a line to [`ingest/config/companies.json`](ingest/config/companies.json):

```json
{ "name": "Stripe", "ats": "greenhouse", "token": "stripe" }
```

`token` is the company's name in its job board link. For `boards.greenhouse.io/stripe`, it's `stripe`. This works for `greenhouse`, `lever`, and `ashby`. For `workday`, use the full careers page link as the token.


## Feedback

Found a bug, know a good source of internships, or have an idea for trackship? Use https://trackship.tech/feedback or email support@trackship.tech.
