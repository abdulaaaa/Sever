# Sever

A personal Chrome extension that blocks distracting websites, caps daily social media time and shows where the time goes. It's built for one person. Everything lives in your own Supabase project and syncs between your Chrome profiles and devices.

- **Blocking rules**: block whole sites or single pages, always or on a schedule, with allow rules for exceptions.
- **Daily limit**: 80 minutes of social media a day by default, shared between websites and the Instagram and LinkedIn iPhone apps.
- **People**: block someone's profiles and any search for them, including lookalike spellings.
- **Lock-in mode**: a focus timer that blocks more, trims YouTube down and plays background audio.
- **Analytics**: time per site per day, plus weekly averages and totals, including iPhone app time and lock-in sessions.
- **Settings lock**: settings can only be changed during a time window you choose.
- **Sync**: one private database for every Chrome profile and device. Blocking keeps working offline.

## Contents

- [Quick start](#quick-start)
- [Setup](#setup)
- [How it works](#how-it-works)
- [iPhone setup (optional)](#iphone-setup-optional)
- [Web dashboard (optional)](#web-dashboard-optional)
- [Upgrading an existing install](#upgrading-an-existing-install)
- [Development](#development)
- [Troubleshooting](#troubleshooting)

## Quick start

1. Create a Supabase project and run [`supabase/schema.sql`](supabase/schema.sql), then [`supabase/queue.sql`](supabase/queue.sql), in its SQL Editor.
2. Create one user under **Authentication → Users**.
3. `npm install`, copy `.env.example` to `.env` and fill in your project URL and anon key.
4. `npm run build`, then load the `dist` folder in `chrome://extensions/`.
5. Sign in once per Chrome profile with the [console script](#3-sign-in).

The [Setup](#setup) section walks through each step.

## Setup

You need Chrome (or another Chromium browser such as Brave or Edge), a free [Supabase](https://supabase.com) account and Node.js 22 (the version in `.nvmrc`).

### 1. Create the database

1. Create a Supabase project.
2. In **Project Settings → API**, copy the **Project URL** and the **anon public key**.
3. In **SQL Editor**, run [`supabase/schema.sql`](supabase/schema.sql). It's safe to run again on an existing database: it only adds what's missing and replaces the functions. Row-level security keeps every row private to its user.
4. Run [`supabase/queue.sql`](supabase/queue.sql) the same way. It adds the 24-hour queue for loosening changes.
5. In **Authentication → Users**, create **one** user with an email and password.

### 2. Build and load the extension

```bash
git clone https://github.com/abdulaaaa/Sever.git
cd Sever
npm install
cp .env.example .env
```

Put your Supabase values in `.env`:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_KEY=your_anon_public_key_here
```

Then run `npm run build`. In Chrome, open `chrome://extensions/`, turn on **Developer mode**, click **Load unpacked** and choose the `dist` folder.

### 3. Sign in

There's no login screen. Sign in once per Chrome profile with a console script:

1. Click the Sever icon and open **Settings**.
2. Open the console (F12 → **Console**).
3. Fill in your details and run:

```javascript
const email = 'your@email.com';
const password = 'your_password';
const supabaseUrl = 'https://your-project.supabase.co'; // same as VITE_SUPABASE_URL
const supabaseKey = 'your_anon_key'; // same as VITE_SUPABASE_KEY

fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: supabaseKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password })
})
  .then((r) => r.json())
  .then((j) => {
    chrome.storage.local.set(
      {
        session: {
          access_token: j.access_token,
          refresh_token: j.refresh_token,
          expires_at: Math.floor(Date.now() / 1000) + j.expires_in,
          user: { id: j.user.id, email: j.user.email }
        }
      },
      () => location.reload()
    );
  });
```

The page reloads and Sever is signed in. The session survives restarts and refreshes itself.

### 4. Set up your rules

In Settings, add your people, blocks and allow rules, and check the daily limit and its sites. [How it works](#how-it-works) explains each one.

## How it works

### Blocking rules

All rules live on the Settings page (popup → **Settings**).

| Rule | What it does | Example |
|---|---|---|
| **Always blocked** | Blocks a page or a whole site at all times | `reddit.com/settings/profile` |
| **Scheduled** | Blocks during a time window on chosen days | `x.com` from 21:00 to 12:00 every day |
| **Always allowed** | Lets a page through, overriding every other rule | `linkedin.com/jobs` |

For each URL you choose **This page** or **Whole site**. Matching ignores `www.`, `m.` and similar subdomains, and treats `twitter.com` as `x.com`.

A new install starts with these rules:
- night-time blocks (21:00 to 12:00) on X, LinkedIn, Instagram, Facebook and Reddit
- a couple of settings pages blocked
- LinkedIn Jobs allowed

They're copied into your database the first time you sign in, and you can change them from then on.

### Daily limit

Time on the daily-limit sites counts against one daily allowance. By default those are X, Reddit, Instagram, Facebook, LinkedIn, TikTok, Threads, Snapchat, Pinterest and Tumblr. Both the sites and the minutes can be changed in Settings.

- **Open wait**: a limit site first shows an **Open** button. Click it and stay on the tab for 30 seconds before the page appears. Switching tabs closes the site again, and leaving during the wait starts it over. Time only counts once the page is open. Change the wait in Settings (0 turns it off); the change follows the settings lock.
- **Counting**: time only counts while the tab is the active tab in the focused window.
- **Countdown**: pages show a countdown, and the toolbar badge shows the website minutes left.
- **Limit reached**: once the limit is used up, every limit site is blocked until midnight.

The default 80 minutes is split into 60 for websites, 15 for Instagram on the iPhone and 5 for LinkedIn on the iPhone.

The 20 phone minutes are always held back from website time, whether you use them or not. Websites are blocked after 60 minutes, and a day can never go over 80. Unused phone time isn't passed on to websites. If a phone app goes over its allowance (say ScreenZen is overridden), every extra minute comes off website time.

The popup, Settings and the blocked page all show time against the full 80 minutes, and say how much is kept for the phone.

The phone allowances are `PHONE_LIMITS` in `src/lib/utils/config.ts`. Sever doesn't block the apps on the phone itself, so keep these values equal to your ScreenZen limits by hand and rebuild after changing them. Without the [iPhone setup](#iphone-setup-optional), the 20 minutes are still held back: either set the limit to 60 or lower `PHONE_LIMITS`.

### iPhone apps

iOS Shortcuts automations report when an app is opened and closed, and the database turns each open/close pair into seconds.

| App | Counts against the limit | Shown on Analytics as |
|---|---|---|
| Instagram | Yes, 15-minute allowance | Instagram (phone) |
| LinkedIn | Yes, 5-minute allowance | LinkedIn (phone) |

- **While an app is open**: its time so far shows on the laptop within about a minute and counts against the limit. The final time is saved when the app closes.
- **Missed closes**: one session adds at most 2 hours, so a missed close can't add a whole day. If an app is opened again before its close arrived, the earlier open counts as nothing.
- **Which day**: a session counts on the day it started, by the phone's local date.
- **Offline**: requests made while the phone is offline are lost, so that session isn't counted.

### People

Add someone under **People** with a name and their profile URLs. Then:

- **Their pages** are blocked.
- **Searches** for their full name, or a username from their links, are blocked on Google, Bing, DuckDuckGo, YouTube and the search pages of social sites.
- **Lookalikes** still match: other capitalisation, dots, underscores, trailing numbers, letter swaps like `j4ne`, and one or two typos. Profiles with a similar username are blocked too.
- **Typing** a match into a text box on a search engine or social site clears it and blocks the page. The text is compared inside the page and never stored or sent.
- **Extra terms** (nicknames, other usernames) can be added per person. Removing them follows the settings lock.

A first name on its own never matches. This only covers this browser; allow the extension in incognito from `chrome://extensions/` to cover incognito windows too.

### Lock-in mode

Start a focus session from the popup: type what you're working on, set the length (60 minutes by default) and click **Lock in**.

- **Blocked for the session**: your daily-limit sites plus a separate lock-in list from Settings.
- **YouTube**: search and watching stay open. The home feed, Shorts, side menu, suggestions and comments are removed, autoplay is switched off, and time there doesn't count against the daily limit while the timer runs.
- **Audio**: a YouTube video of your choice loops in a pinned tab. If Chrome won't start the sound itself, press play once in that tab.
- **Pause**: stops the timer and the audio; the blocks stay on. After 10 minutes paused you get a reminder.
- **Ending early**: type a sentence and wait 30 seconds.
- **Afterwards**: a break timer (10 minutes by default; sites stay blocked), then you rate how the session went.

Lock-in settings and history sync like everything else. A running session belongs to the Chrome profile it was started in.

### Analytics

Click **Analytics** in the popup to see time per daily-limit site per day, and each week (Sunday to Saturday) as an average per day or a total.

- **Weekly table**: switch between **Average per day** and **Total**. The current week covers the days so far. The **This week** and **Last week** tiles show the average with the week's total underneath.
- **Phone columns**: Instagram (phone) and LinkedIn (phone) count as limit time and rank like any other limit site.
- **Lock-in sessions** are listed with their length and how each one went. YouTube watched during a session shows there as "On YouTube".

### Settings lock

Set an unlock schedule in Settings to stop you switching blocks off in a weak moment. With no schedule, settings are always unlocked.

- **Inside the unlock window**: every change applies at once.
- **Outside it**: changes that tighten Sever still apply at once, such as adding a site or block, raising the open wait, or turning the lock on. Changes that loosen it wait 24 hours, such as raising the limit or access window, removing a site, block or name, adding an allow rule, or changing the lock. They show under **Pending changes** with the time left, and you can cancel them until then.
- **The database enforces it**, so editing the extension can't skip the wait. Run [`supabase/queue.sql`](supabase/queue.sql) once to set this up.

### Sync and offline use

Every Chrome profile or device you sign in on shares the same blocks, settings and daily limit. Changes reach the others within about a minute. Offline, the last synced rules keep applying, and time used offline is uploaded when the connection returns.

## iPhone setup (optional)

This sends Instagram and LinkedIn time from your iPhone. [iPhone apps](#iphone-apps) explains how it's counted.

### 1. Add the phone tables and function

Run [`supabase/phone.sql`](supabase/phone.sql) in the Supabase SQL Editor. It's safe to run again.

### 2. Register a secret for the phone

Make a long random secret (for example with `openssl rand -hex 32`) and keep it for the Shortcuts. Then fill it in here and run this:

```sql
INSERT INTO phone_tokens (token_hash, user_id)
VALUES (
  encode(sha256(convert_to('YOUR-PHONE-SECRET', 'UTF8')), 'hex'),
  (SELECT id FROM auth.users LIMIT 1)
);
```

### 3. Create the Shortcuts automations

Create four automations, an opened one and a closed one for each app:

| App | `p_app` | Automations |
|---|---|---|
| Instagram | `instagram` | Is Opened → `open`, Is Closed → `close` |
| LinkedIn | `linkedin` | Is Opened → `open`, Is Closed → `close` |

For each one:

1. In **Shortcuts → Automation**, tap **+** and choose **App**.
2. Pick the app, tick only **Is Opened** or only **Is Closed**, and choose **Run Immediately**.
3. Tap **Next**, then **New Blank Automation**, and add these actions:
   - **Date**: Current Date
   - **Format Date**: Date Format **ISO 8601**, with **Include ISO 8601 Time** on
   - **Get Contents of URL**:
     - URL: `https://YOUR-PROJECT.supabase.co/rest/v1/rpc/phone_event`
     - Method: **POST**
     - Headers: `apikey` = your anon key, `Content-Type` = `application/json`
     - Request Body: **JSON** with four text fields:
       - `p_secret`: your phone secret
       - `p_app`: from the table, in lowercase
       - `p_event`: `open` or `close`
       - `p_time`: the **Formatted Date** from the action above

Once one automation works, copy its **Get Contents of URL** action into the others and change only `p_app` and `p_event`.

### 4. Check it

Open one of the apps, wait a minute and close it. Then run this in the SQL Editor:

```sql
SELECT site, seconds FROM site_usage WHERE day = current_date AND site LIKE '%phone:%';
```

The app's row should show about 60 seconds. If nothing arrives, run the automation by hand in Shortcuts to see its error. `unknown app` means `p_app` is misspelled; `unknown secret` means the secret doesn't match.

### Security

The URL and anon key are the same values the extension uses, and on their own they can't do anything here. The secret is what lets the phone add time, and only for these two apps. Someone holding it could use up website time through Instagram or LinkedIn (at most 2 hours per session), but couldn't read anything or remove time. To stop a phone from adding time, delete its row from `phone_tokens`.

## Web dashboard (optional)

A read-only copy of the Analytics page that runs as a normal website on Firebase Hosting. It's meant for showing Sever to someone with a demo account, not for your own data.

1. In Supabase, go to **Authentication → Users → Add user** and create `demo@sever-dashboard.app` with **Auto Confirm** on. To use another email, change it in `sever_demo_email()` at the top of `supabase/demo.sql`.
2. Under **Authentication → Sign In / Providers**, turn off **Allow new users to sign up**.
3. Run `supabase/demo.sql` in the SQL Editor. It makes the demo user read-only and fills 12 weeks of fake usage. Run it again any time to reset the demo data.
4. Build and deploy:

```bash
npm run build:web                    # builds dist-web/ using the same .env
firebase deploy --only hosting       # project set in .firebaserc
```

The page signs in with email and password and keeps the session in `sessionStorage`, so it ends when the tab closes. The Supabase URL and anon key end up in the public bundle, just like in the extension; row-level security keeps each account to its own rows.

## Upgrading an existing install

1. Pull the latest code, then run `npm install` and `npm run build`.
2. Re-run [`supabase/schema.sql`](supabase/schema.sql). It adds any missing tables, columns and functions and leaves your data alone. Saving the access window length in Settings fails until the `access_window_minutes` column it adds exists.
3. Run [`supabase/queue.sql`](supabase/queue.sql) for the 24-hour queue. It's safe to run again.
4. If you use the iPhone apps, re-run [`supabase/phone.sql`](supabase/phone.sql). Your secret and tables are kept. It only accepts Instagram and LinkedIn, so delete any Shortcuts automation for another app.
5. Reload the extension on **every** device. A device on an older build doesn't hold back the phone minutes, so it would let websites use them.
6. Check the daily limit in Settings. Out of 80 minutes, the 20 phone minutes are held back; if the limit is still 60, websites only get 40.
7. Attempt counts for blocked people were removed. If your database still has the `attempts` table, you can drop it with `DROP TABLE IF EXISTS attempts;`. Nothing reads it any more.

## Development

### Commands

```bash
npm run dev          # Build to dist/ and rebuild on change
npm run build        # Production build
npm run check        # Type checking (TypeScript and Svelte)
npm run lint         # ESLint
npm run format       # Format with Prettier (format:check to check only)
npm test             # Unit tests (test:watch to re-run on change)
just verify          # check, lint, format:check and test in one go
```

Reload the extension in `chrome://extensions/` after a build. Tests live next to the code as `*.test.ts` and use stub configuration, never your `.env`. GitHub Actions runs check, lint, format:check, test and build on pushes to `main` and on pull requests.

### Tech stack

TypeScript 5.6, Svelte 5, Vite 5.4 with `@crxjs/vite-plugin`, `@supabase/postgrest-js`, Vitest, ESLint and Prettier. The extension uses Chrome's `declarativeNetRequest`, `storage`, `alarms`, `idle`, `tabs` and `webNavigation` APIs.

### Project structure

```
supabase/
├── schema.sql       Tables, functions and row-level security
├── queue.sql        The 24-hour queue and the guard on loosening changes
└── phone.sql        Optional iPhone tables and functions
src/
├── background/      Service worker: blocking rules, time counting, sync every minute
├── content/         Content scripts: open wait, countdown, typing checks, lock-in page changes
├── pages/
│   ├── popup/       Time left, lock-in controls
│   ├── options/     Settings page
│   ├── blocked/     Page shown when something is blocked
│   └── analytics/   Time per site per day, weekly averages and totals, lock-in history
├── lib/
│   ├── services/    Supabase access and session refresh
│   ├── types/       Shared TypeScript types
│   └── utils/
│       ├── match.ts      URL normalisation and matching
│       ├── schedule.ts   Schedules, the settings lock, day keys
│       ├── state.ts      Extension state, the daily limit, what to block
│       ├── people.ts     Blocked-people search and lookalike matching
│       ├── focus.ts      Lock-in helpers
│       ├── watch.ts      Fuzzy name matching (shared with the typing check)
│       ├── gate.ts       The wait before a limit site opens
│       ├── analytics.ts  Turns usage rows into days and weekly averages and totals
│       ├── config.ts     Configuration, phone allowances
│       └── defaults.ts   Starting blocks and settings
└── assets/          Icons and the shared theme
```

## Troubleshooting

**The extension doesn't load**
- Load the `dist` folder, not the project folder, and check that `npm run build` succeeded.
- Look for errors on the Sever card in `chrome://extensions/`.

**The build fails**
- Check that `.env` exists with `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` set.
- Check Node.js with `node --version` (22 is expected), then run `npm install`.

**Nothing syncs, or "signed-out" errors**
- Run the sign-in script again on that profile.
- Check that the Supabase project is active, the user exists and `schema.sql` ran without errors.
- Look in the console of the Settings page (F12) for errors.

**Rules or settings don't apply**
- Changes from another device take about a minute. Reload open tabs afterwards.

**The time left looks wrong**
- Reload the extension in `chrome://extensions/` after every build. Pages can pick up the new build before the background worker does, and the two then disagree.
- Make sure every device runs the same build.

**iPhone time doesn't show**
- See [Check it](#4-check-it) in the iPhone setup.

## License

[MIT](LICENSE)
