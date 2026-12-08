# 🎮 Plus Games — Telegram Mini App game hub

Four quick games in one Telegram bot, one wallet, one account: **💣 Mines · 🚀 Crash · 🎡 Roulette · 💩 Poop**. Virtual coins only.

> **Currently only Mines is switched on.** The other games stay in the code; set `ENABLED_GAMES=mines,crash,roulette,poop` on Vercel to bring them back. A round a player left open in a switched-off game is closed on their next request (cashed out at its current value, or refunded), so it never blocks Mines.

- **Bot:** [@Plusgames_bot](https://t.me/Plusgames_bot) → `/start` → pick a game (or the **Play** menu button for the lobby)
- **App:** https://mines-tma.vercel.app (runs inside Telegram; outside it shows an "Open in Telegram" screen)

## Features

| Area | What's there |
|---|---|
| Telegram | `/start` sends 4 game buttons + lobby; deep link `?game=` opens a game directly; user identified from signed `initData` (no sign-up); native BackButton, theme colors, haptics |
| Wallet | 1,000 coins on first open · bets 10/50/100 · live balance shared by all games · every change in an append-only `ledger` |
| Mines | 3×3, 2 bombs · multiplier ladder shown up front · cash out after the 1st safe tile · board cleared → auto cash-out at 34.20x |
| Crash | Multiplier rises from 1.00x on the server clock · Waiting / Running / Crashed / Cashed out · live curve + rocket · **auto cash-out** · your recent crash points |
| Roulette | European 0–36 · Red/Black 2x, Odd/Even 2x, Straight number 36x · zero loses outside bets · SVG wheel lands exactly on the server's number |
| Poop | 💩 or 😂, 50/50 per stage, up to 5 stages · table 1.90 / 3.80 / 7.60 / 15.20 / 30.40x · cash out after any win · stage 5 auto-pays |
| History | Last 10 rounds, filterable per game, with game-specific details (crash point, winning number, stages…) |
| Bonus | 🎁 Daily +100 · 🏆 Leaderboard by total virtual profit · 👥 Referral +200 per new friend · 🔒 Provably fair with an in-browser verifier for every game |

## Odds (5% house edge everywhere, unit tested)

- **Mines:** `P(k) = C(7,k)/C(9,k)`, multiplier = `0.95 / P(k)` floored → 1.22, 1.62, 2.28, 3.42, 5.70, 11.40, 34.20x.
- **Crash:** `r` = 52 bits of `sha256(seed)` / 2^52, crash point `C = floor(95 / (1 − r)) / 100`, minimum 1.00x, capped at 1000x. A cash-out at M wins iff `M < C`, so `P(win) = 0.95 / (M + 0.01)` and RTP ≤ 95% for every M (≈5.9% of rounds bust instantly at 1.00x). Curve: `m(t) = e^(0.00006·t_ms)`.
- **Roulette:** standard European payouts (RTP 36/37 ≈ 97.3%); number = 32-bit chunks of `sha256(seed:i)` with rejection sampling, so there's no modulo bias.
- **Poop:** fixed table from the brief (`0.95 / 0.5^k`); each stage's answer is one bit of `sha256(seed:stage)`, fixed at bet time.

## Architecture

```
Telegram ──/start──▶ POST /bot (secret-token checked) ──▶ 4 web_app buttons (+ referral capture)
Mini App (public/, vanilla JS modules) ──Authorization: tma <initData>──▶ Express API ──▶ Postgres (Neon)
                                                            server.js        lib/core.js  (wallet, rounds)
                                                                             lib/games/{mines,crash,roulette,poop}.js
```

- **One core, four thin game modules.** All money moves through `openRound()` (debit + create round) and `settle()` (end once + pay) in `lib/core.js`, so the anti-double-spend rules exist in exactly one place.
- **Crash without websockets:** the crash point is fixed and hidden at bet time. The client animates the curve using a synced server clock and polls `/crash/status` (400 ms). The server prices a cash-out with **its own clock** and settles rounds lazily on any request, so a round still ends correctly if the player closes the app (auto cash-out included).
- **Vercel** runs `server.js` as one function; `public/` is served from the CDN. **Postgres** tables: `users`, `games` (`game`, `data jsonb`, seed, status), `ledger`.

## Anti-cheat and consistency

| Threat | Defense |
|---|---|
| Fake user | `initData` HMAC-SHA256 checked on **every** request, timing-safe, 24h freshness |
| Seeing the outcome | Bombs, crash point and stage answers stay server-side until the round ends; roulette is decided and settled in the same request |
| Tampering with amount or multiplier | Client sends only the bet (whitelist), cell, choice or bet type; every payout is computed server-side |
| Double spend / two games at once | Bet transaction locks the user row (`FOR UPDATE`), plus a partial unique index `one_active_game(user_id) WHERE status='active'` across **all** games |
| Double cash-out, late cash-out | Active round row-locked; the first request moves it out of `active`, later ones get `409`; crash cash-outs past the crash point lose |
| Retried or double-tapped start | Client request id (`rid`) with a unique index: a replay returns the same round and isn't charged twice |
| Double daily bonus, fake referral | Conditional `UPDATE … WHERE last_bonus_at <= now()-24h`; referrals only come from the Telegram webhook, only for brand-new users, never self |
| Refresh / disconnect | Rounds live in the DB; the app reopens the unfinished game automatically; crash rounds settle on the server clock |
| "Rigged" claims | `sha256(seed)` shown before play and the seed after; **Verify** recomputes the result in the browser |

**Tests**
- `npm test` (68 tests, on in-memory PGlite or real Postgres via `TEST_DATABASE_URL`):
  - odds and RTP per game, uniform roulette, crash resolution
  - full-board Mines (34.20x) and perfect-run Poop (30.40x), cash-out after the crash point
  - 30+ fuzzed payloads (never a 500, never charged)
  - parallel bets, cash-outs, spins and bonus claims; replayed request ids; referrals
  - a ledger invariant over every user: balance == Σ ledger, exact payouts, one win entry per won round
- `npm run e2e` is a black-box suite against the **deployed** app:
  - signs real Telegram `initData` and checks auth (forged, expired, other bot, dev header all rejected)
  - recomputes every Mines, Crash, Roulette and Poop outcome from the revealed seed, independently of `lib/`
  - runs concurrency races and checks the same accounting invariants in the production DB
  - then deletes its test users

  Run it with `BOT_TOKEN=… DATABASE_URL=… npm run e2e`. It needs all four games switched on.
- `npm run e2e:mines` is the strict Mines-only suite (same env), for the current Mines-only setup:
  - auth and 40 malformed payloads, 40 random rounds checked against the seed to the cent, full board and first-tile bust
  - bet change before the first tile (up, down, stale replay, unaffordable), and races: parallel bet changes, bet change vs reveal, 9 reveals + 3 cash-outs
  - no bomb leak through any view, bomb-position chi² over 120 rounds, 15 players at once, DB accounting invariants, latency per endpoint

## Run locally

```bash
npm install
echo ALLOW_DEV_AUTH=1 > .env        # dev-only header auth, ignored on Vercel
npm run dev                         # http://localhost:3000/index.html?dev=123  (in-memory Postgres via PGlite)
npm test
```

Deploy: `vercel deploy --prod` with env `DATABASE_URL`, `BOT_TOKEN`, `WEBHOOK_SECRET`, `APP_URL`, `BOT_USERNAME`, then `npm run setup-bot`.

**Crypto coin packs** (course project: test merchant accounts, no real money). Packs can be paid with Telegram Stars or with crypto through the Parspay-style gateway (`lib/crypto.js`). A network is offered only when its merchant token is set:

| Env var | Meaning |
|---|---|
| `PARSPAY_URL` | gateway base URL (default `https://crypt.apinewpay.com`) |
| `PARSPAY_TRC20` / `PARSPAY_BEP20` / `PARSPAY_TRX` | merchant token per network (USDT TRC20, USDT BEP20, TRX) |

Flow: `POST /api/crypto/order` calls `service/start` (price in USD, 50 Stars = 1 USD) and `ws/getconfig` (the scrambled body), and returns the wallet and QR. The app polls `GET /api/crypto/order/:id`, which makes the **server** call `service/verify`; only a verified payment credits the coins (once, under a row lock). The gateway's callback (`/crypto/callback`) only says which order to re-check. Tokens live in `.env` / Vercel env, never in the repo.

## Admin dashboard (`/admin/`)

A separate web dashboard for the team, at `https://<your-domain>/admin/`. Plain JS (no build step), served by Vercel like the game; its API lives at `/admin-api` in `server.js` (`lib/admin/*`).

**Signing in.** An admin opens the bot and sends `/admin`. The bot replies only to admins, with a one-time link that is good for 10 minutes. The link token travels after `#`, so it never reaches server logs. It is exchanged for a 12-hour session cookie (HttpOnly, SameSite=Strict, Secure on https). Every change also needs the session's CSRF token and a same-site `Origin`. Login and API calls are rate limited.

**Roles.** These are checked on the server for every request:

| Role | Default access |
|---|---|
| owner | everything, including adding and removing admins |
| admin | analytics, users (view, export, message, restrict), bonus grants, bulk rewards, campaigns, ledger, audit, settings (view) |
| analyst | analytics, users (view), campaigns (view), ledger |

Owners can change what admins and analysts may do in Settings. Only owners can manage admins, and cash (real-money) changes are off for admins until an owner enables them. The Telegram ids in `ADMIN_IDS` are always owners and cannot be edited from the dashboard.

**Pages:**
- **Overview:** KPIs with comparisons, growth, actives, popular games, money.
- **Users:** filters, sort, CSV export, and a profile with activity, rounds, wallet, ledger and audit. From a profile you can message, restrict or adjust the balance.
- **Games:** a table of all games plus a page per game.
- **Analytics:** activity, D1/D7/D30 and weekly cohorts, the registration-to-deposit funnel, and money.
- **Campaigns:** Telegram broadcasts with audience filters, a live recipient count, a preview, a test send to yourself, scheduling and cancel. Link buttons have click tracking.
- **Balances:** grant or deduct for one player, or a bulk reward to everyone who matches a filter.
- **Transactions:** the ledger.
- **Audit log** and **Settings:** timezone, default range, role permissions, admins and system health.

**Money safety:**
- Every grant or deduction needs a reason.
- It writes a ledger row (admin, reason, operation id) and an audit row in the same transaction.
- It is idempotent: a double click or a retry pays once (`ledger_op_once` unique index).
- A balance can never go below zero.
- Limits: $1,000 per change, $100 per player in a bulk reward, $10,000 per bulk reward.
- Bulk rewards snapshot their recipients, then pay in small transactions. They can be resumed or stopped, and nobody is paid twice.

**Campaign delivery:**
- Recipients are fixed when the campaign is launched. Restricted players and players who blocked the bot are skipped.
- Sends are paced at 40 ms each, in batches of 25.
- If Telegram answers 429, the recipient waits `retry_after` and is retried.
- 5xx errors are retried up to 3 times.
- A 403 or "blocked" answer marks the player as having blocked the bot.
- A timeout is never resent, because the message might have been delivered.
- Sending continues while a dashboard tab is open, and the Vercel Cron job (`/admin-api/cron`) picks it up otherwise.

**Audit log.** It records every admin action, including refused ones. A database trigger makes it append-only: UPDATE and DELETE fail.

**Data honesty.** Activity means rounds played plus tracked events (`events` table: app opened, game opened, wallet, deposit/withdraw opened, bot start, round start/end, campaign received/clicked). Event tracking starts when this version is first deployed (`settings.tracking_started`). Before that date only rounds count, and the dashboard says so. Coin-era rows are never shown as dollars.

**Database.** The schema migrates itself on boot (block v9 in `lib/db.js`, idempotent `IF NOT EXISTS`). It adds:
- New columns on `users` and `ledger`.
- New tables: `events`, `admins`, `admin_login_tokens`, `admin_sessions`, `admin_audit`, `settings`, `bulk_ops`, `bulk_op_items`, `campaigns`, `campaign_recipients` and `campaign_clicks`.

Nothing existing is dropped.

| Env var | Meaning |
|---|---|
| `ADMIN_IDS` | comma-separated Telegram user ids of the owners (required to sign in at all) |
| `CRON_SECRET` | Vercel sends it to `/admin-api/cron`; without it the cron route refuses |
| `CLICK_SECRET` | optional; signs campaign click links (default: derived from `BOT_TOKEN`) |
| `APP_URL`, `BOT_TOKEN`, `WEBHOOK_SECRET` | as before; `/admin` in the bot needs `APP_URL` |

**Cron.** `vercel.json` runs `/admin-api/cron` once a day, the most often the Hobby plan allows. On Pro, change the schedule to `*/5 * * * *` so scheduled campaigns go out on time. On Hobby, a scheduled campaign goes out at the next daily run or as soon as someone opens the Campaigns page.

**Local:** add `ADMIN_IDS=<your id>` and `ALLOW_DEV_AUTH=1` to `.env`, run `npm run dev`, then open `http://localhost:3000/admin-api/dev-login?id=<your id>`. That route exists only with dev auth, never on Vercel.

## Process

**Withdrawals** (`lib/payouts.js`). A player's request takes the cash at once; an admin approves it in the app (Profile → Withdrawal requests), which sends one `POST /wsm/withdraw` to the gateway. The gateway has no request id and no status lookup, so nothing is ever re-sent automatically: an unclear answer stays frozen until an admin checks the gateway panel.

| Env var | Meaning |
|---|---|
| `PAYOUT_TRC20` / `PAYOUT_BEP20` / `PAYOUT_TRX` | payout token per network; a network can be withdrawn to only when it is set |
| `ADMIN_IDS` | Telegram user ids (comma separated) who approve withdrawals |
| `PAYOUT_URL` | payout endpoint (default `https://crypt.apinewpay.com/wsm/withdraw`) |

Built following the [Ponytail](https://github.com/DietrichGebert/ponytail) rules: write the least code that fully solves the task, but never cut validation, security or tests. Hence no framework, DB constraints instead of app-level locks, and one shared money path for all four games.

## Product decisions

- **Hub instead of four apps:** one wallet means coins won in one game can be played in another, which drives retention. One bot is also one place to grow (referrals, daily bonus).
- **One active round across all games:** simpler for players and closes a whole class of double-spend bugs.
- **Integer cents + floored multipliers:** the house edge never leaks through rounding.
- **Polling over websockets for Crash:** works on serverless with no extra infrastructure. The server clock stays authoritative, so polling latency can only cost the player a later cash-out, never let them cheat.

## Known limits / next steps

- Crash is single-player with ~400 ms polling (`shortcut:` move to websockets/SSE for a shared multiplayer round).
- No per-user rate limiting (`shortcut:` add Upstash rate limit if abused).
- Leaderboard is computed on the fly (fine to ~100k rounds; then materialize it).
- Next: missions for Poop, a channel-membership bonus via `getChatMember`, sound effects.
