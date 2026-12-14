import express from 'express';
import { getDb } from './lib/db.js';
import { verifyInitData } from './lib/telegram.js';
import { BET, BETS, BONUS, CENTS, CONTRIB, DEMO, HttpError, NAMES, activeBonus, afterSettle, balanceOf, getActive, grantBonus, settle, tickers, track } from './lib/core.js';
import { adminRouter, createLoginLink } from './lib/admin/router.js';
import { click } from './lib/admin/campaigns.js';
import * as mines from './lib/games/mines.js';
import * as crash from './lib/games/crash.js';
import * as roulette from './lib/games/roulette.js';
import * as poop from './lib/games/poop.js';
import * as penalty from './lib/games/penalty.js';
import * as hilo from './lib/games/hilo.js';
import { checkPreCheckout, refundPayment, tgApi } from './lib/shop.js';
import { DEPOSIT, createOrder, enabledNetworks, getOrder, onCallback } from './lib/crypto.js';
import { adminAct, adminList, cancelWithdrawal, overview, payoutNetworks, requestWithdrawal } from './lib/payouts.js';

const ALL = { mines, penalty, hilo, crash, roulette, poop };
// Release 2-1 offers Mines, Penalty and Higher or Lower. The rest stay in the code, switched off: ENABLED_GAMES lists what is on.
const ENABLED = (process.env.ENABLED_GAMES || 'mines,penalty,hilo').split(',').filter(id => Object.hasOwn(ALL, id));
const GAMES = Object.fromEntries(ENABLED.map(id => [id, ALL[id]]));

// A round a player left open in a switched-off game would block Mines ("finish your round first") with no screen to finish it.
// Close it on first touch instead: cash out at its current value (crash: the live multiplier), or refund the bet if nothing was won yet.
for (const id of Object.keys(ALL).filter(id => !GAMES[id])) {
  const own = tickers[id];
  tickers[id] = async (q, g) => (await own?.(q, g)) || settle(q, g, {
    won: true, multX100: id === 'crash' ? crash.multAt(Date.now() - g.data.startsAt) : g.mult_x100 || 100,
  });
}
const { BOT_TOKEN, WEBHOOK_SECRET, APP_URL, BOT_USERNAME } = process.env;
const DEV_AUTH = process.env.ALLOW_DEV_AUTH === '1' && !process.env.VERCEL; // never on the deployed app
// Real money: every player starts at $0, and the only free money is bonus money with wagering rules (lib/core.js BONUS).
// Referral: nothing for signing up. The inviter gets a $5 bonus once the friend has deposited at least $20 and
// wagered at least as much as they deposited, within 30 days of joining; at most 20 paid invites per 30 days.
const REF = { reward: 5 * CENTS, minDeposit: 20 * CENTS, windowDays: 30, monthlyCap: 20 };

const view = g => g && ALL[g.game].view(g);
// Telegram ids of the people who approve withdrawals (ADMIN_IDS="123,456"). Read on each call so a change needs no code.
const adminIds = () => (process.env.ADMIN_IDS || '').split(',').map(Number).filter(n => Number.isSafeInteger(n) && n !== 0);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public')); // on Vercel public/ is served by the CDN instead

// Launch payload from a bot /start or a mini-app link: ref_<telegram id> = invited by, src_<code> = marketing source.
export function parseStart(p) {
  if (typeof p !== 'string') return {};
  const ref = /^ref_(-?\d{1,15})$/.exec(p)?.[1], src = /^src_([a-z0-9_]{1,32})$/i.exec(p)?.[1];
  return ref ? { referrer: Number(ref), source: 'ref' } : src ? { source: src.toLowerCase() } : {};
}

// First visit creates the account with a $0 balance. The source and the inviter are fixed on that first contact
// and never change afterwards.
async function ensureUser(q, tg, { referrer = null, source = null } = {}) {
  const { rows: [r] } = await q(
    `INSERT INTO users (id, username, first_name, balance, referred_by, source)
     VALUES ($1,$2,$3,0,(SELECT id FROM users WHERE id=$4 AND id<>$1),$5)
     ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, first_name = EXCLUDED.first_name
     RETURNING (xmax = 0) AS inserted, referred_by`,
    [tg.id, tg.username ?? null, (tg.first_name ?? '').slice(0, 64), referrer, source]);
  if (r.inserted) await track(q, tg.id, 'user_registered', { meta: source ? { source } : null });
  if (!r.inserted || !r.referred_by) return; // only brand-new users count as an invite
  const { rows: [{ n }] } = await q(
    `SELECT COUNT(*)::int AS n FROM referrals WHERE inviter=$1 AND signup_paid AND created_at > now() - interval '30 days'`, [r.referred_by]);
  // signup_paid = "counts toward the monthly cap and will be rewarded"; over the cap the invite is still recorded
  await q(`INSERT INTO referrals (invitee, inviter, signup_paid) VALUES ($1,$2,$3)`, [tg.id, r.referred_by, n < REF.monthlyCap]);
}

// What an invited friend has done so far: dollars deposited and dollars wagered in finished rounds.
const friendProgress = async (q, uid) => (await q(
  `SELECT (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE user_id=$1 AND kind='deposit')::bigint AS deposited,
          (SELECT COALESCE(SUM(bet), 0) FROM games WHERE user_id=$1 AND status <> 'active' AND NOT coin_era AND NOT demo)::bigint AS wagered`, [uid])).rows[0];

// After each finished round of an invited player: reward the inviter once the friend has deposited and played it through.
afterSettle.push(async (q, g) => {
  const { rows: [ref] } = await q(`SELECT * FROM referrals WHERE invitee=$1 AND status='pending' FOR UPDATE`, [g.user_id]);
  if (!ref) return;
  if (Date.now() - new Date(ref.created_at) > REF.windowDays * 864e5) {
    await q(`UPDATE referrals SET status='expired' WHERE invitee=$1`, [g.user_id]);
    return;
  }
  const p = await friendProgress(q, g.user_id);
  if (Number(p.deposited) < REF.minDeposit || Number(p.wagered) < Number(p.deposited)) return;
  await q(`UPDATE referrals SET status='active', activated_at=now() WHERE invitee=$1`, [g.user_id]);
  // the inviter may be in the middle of a round: a bonus added now only joins (or starts) their bonus, it never touches a bet
  if (ref.signup_paid) await grantBonus(q, ref.inviter, 'referral', REF.reward);
});

// Users whose row already exists: a warm instance skips the upsert, saving one DB transaction on every tap.
const known = new Set();

// Per-instance token bucket for state-changing calls: bursts of 6, refilling 3 per second. Stops scripted clicking;
// the real guarantees (one round, exact balances) live in the database.
const buckets = new Map();
export function rateOk(uid, now = Date.now()) {
  const b = buckets.get(uid) ?? { t: 6, at: now };
  b.t = Math.min(6, b.t + ((now - b.at) / 1000) * 3); b.at = now;
  if (buckets.size > 50000) buckets.clear();
  buckets.set(uid, b);
  if (b.t < 1) return false;
  b.t -= 1; return true;
}

// An admin can restrict an account from the dashboard. Remembered for 30 seconds per instance, so a restriction
// takes effect within half a minute without an extra query on every tap.
const statuses = new Map();
async function statusOf(db, uid) {
  const c = statuses.get(uid);
  if (c && Date.now() - c.at < 30000) return c.s;
  const { rows: [u] } = await db.query('SELECT status FROM users WHERE id=$1', [uid]);
  if (statuses.size > 50000) statuses.clear();
  statuses.set(uid, { s: u?.status ?? 'active', at: Date.now() });
  return u?.status ?? 'active';
}

// ---------- auth: every /api call carries Telegram initData; the server verifies its HMAC ----------
async function auth(req, _res, next) {
  try {
    const raw = (req.get('authorization') || '').replace(/^tma /, '');
    const signed = verifyInitData(raw, BOT_TOKEN);
    let tg = signed?.user, start = parseStart(signed?.startParam);
    if (!tg && DEV_AUTH && req.get('x-dev-user')) {
      tg = { id: Number(req.get('x-dev-user')), first_name: 'Dev' };
      start = parseStart(req.get('x-dev-start'));
    }
    if (!tg || !Number.isSafeInteger(tg.id)) throw new HttpError(401, 'Open the game from Telegram');
    if (signed && req.method === 'POST' && !rateOk(tg.id)) throw new HttpError(429, 'Slow down a little'); // dev auth (local tests) is not limited
    const db = await getDb();
    if (!known.has(tg.id)) {
      await db.tx(q => ensureUser(q, tg, start));
      if (known.size > 50000) known.clear();
      known.add(tg.id);
    }
    if (await statusOf(db, tg.id) === 'restricted') throw new HttpError(403, 'Your account is restricted. Contact support.');
    req.uid = tg.id; req.db = db;
    next();
  } catch (e) { next(e); }
}

const api = express.Router();
api.use(auth);

api.get('/state', async (req, res) => {
  res.json(await req.db.tx(async q => {
    const g = await getActive(q, req.uid); // also settles a crash round that ended while the app was closed
    // "app opened" for the dashboard: at most once per 10 minutes per player
    const { rows: seen } = await q(`UPDATE users SET last_seen_at=now() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '10 minutes') RETURNING 1`, [req.uid]);
    if (seen.length) await track(q, req.uid, 'app_opened');
    const b = g ? (await q(`SELECT * FROM bonuses WHERE user_id=$1 AND status='active'`, [req.uid])).rows[0] : await activeBonus(q, req.uid); // expiry only between rounds
    const { rows: [u] } = await q(
      `SELECT id, first_name, balance, bonus, coins, mode, lang,
         (SELECT COUNT(*) FROM users r WHERE r.referred_by = u.id) AS invited,
         EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = u.id AND l.kind = 'deposit') AS deposited
       FROM users u WHERE id=$1`, [req.uid]);
    return {
      user: {
        id: u.id, name: u.first_name, lang: u.lang ?? null, invited: Number(u.invited), deposited: u.deposited, admin: adminIds().includes(req.uid),
        mode: u.mode, coins: Number(u.coins) / CENTS,
        // balance = what the bet buttons spend in the current mode (dollars, or coins in demo)
        balance: (u.mode === 'demo' ? Number(u.coins) : Number(u.balance) + Number(u.bonus)) / CENTS,
        cash: Number(u.balance) / CENTS, bonus: Number(u.bonus) / CENTS,
        bonusInfo: b ? {
          amount: b.amount / CENTS, wagered: Math.min(Number(b.wagered), Number(b.wager_required)) / CENTS, required: b.wager_required / CENTS,
          maxBet: b.max_bet / CENTS, maxConvert: b.max_convert / CENTS, expiresAt: new Date(b.expires_at).getTime(),
        } : null,
      },
      game: view(g) ?? null,
      serverNow: Date.now(),
      config: {
        bets: BETS, bet: BET, bot: BOT_USERNAME ?? null, demoStart: DEMO.start / CENTS, crypto: enabledNetworks(), deposit: DEPOSIT, withdraw: payoutNetworks().length > 0,
        firstBonus: { pct: BONUS.pct, max: BONUS.max / CENTS, minDeposit: BONUS.minDeposit / CENTS, wagerX: BONUS.wagerX, maxBet: BONUS.maxBet / CENTS,
          convertX: BONUS.convertX, days: BONUS.days, contrib: CONTRIB },
        referral: { reward: REF.reward / CENTS, minDeposit: REF.minDeposit / CENTS, windowDays: REF.windowDays },
        games: Object.fromEntries(Object.entries(GAMES).map(([id, m]) => [id, m.config])),
      },
    };
  }));
});

for (const m of Object.values(GAMES)) m.routes(api);

// The player's language, shared by the app and the bot
export const LANGS = ['en', 'fa'];
api.post('/lang', async (req, res) => {
  const lang = req.body?.lang;
  if (!LANGS.includes(lang)) throw new HttpError(400, 'Unknown language');
  await req.db.query('UPDATE users SET lang=$2 WHERE id=$1', [req.uid, lang]);
  res.json({ lang });
});

// Free demo mode: switch between real money and demo coins. Not in the middle of a round (it is paid in what it was bet with).
api.post('/mode', async (req, res) => {
  const mode = req.body?.mode;
  if (mode !== 'real' && mode !== 'demo') throw new HttpError(400, 'Unknown mode');
  res.json(await req.db.tx(async q => {
    await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.uid]);
    const g = await getActive(q, req.uid);
    if (g && g.demo !== (mode === 'demo')) throw new HttpError(409, `Finish your ${NAMES[g.game]} round first`, { activeGame: g.game });
    await q('UPDATE users SET mode=$2 WHERE id=$1', [req.uid, mode]);
    return { mode, balance: await balanceOf(q, req.uid) };
  }));
});
// Out of demo coins: start again with the full amount. Only when there is not enough left for the smallest bet.
api.post('/demo/refill', async (req, res) => {
  res.json(await req.db.tx(async q => {
    const { rows: [u] } = await q('SELECT coins FROM users WHERE id=$1 FOR UPDATE', [req.uid]);
    if (Number(u.coins) >= BET.min * CENTS) throw new HttpError(400, 'You still have coins to play with');
    const g = await getActive(q, req.uid);
    if (g?.demo) throw new HttpError(409, `Finish your ${NAMES[g.game]} round first`, { activeGame: g.game });
    await q('UPDATE users SET coins=$2 WHERE id=$1', [req.uid, DEMO.start]);
    await track(q, req.uid, 'demo_refill');
    return { coins: DEMO.start / CENTS, balance: await balanceOf(q, req.uid) };
  }));
});
// Real money only: deposits and withdrawals are refused while the player is in demo mode.
const realOnly = async (req, _res, next) => {
  try {
    const { rows: [u] } = await req.db.query('SELECT mode FROM users WHERE id=$1', [req.uid]);
    if (u?.mode === 'demo') throw new HttpError(403, 'Not available in demo mode. Switch to real money first.');
    next();
  } catch (e) { next(e); }
};
api.post(['/crypto/order', '/withdraw'], realOnly);

// Deposits, crypto: the order shows the wallet to pay into; polling it makes the server ask the gateway, which is what credits the dollars
const originOf = req => { try { return new URL(APP_URL).origin; } catch { return `${req.protocol}://${req.get('host')}`; } };
const clientIp = req => (req.get('x-forwarded-for')?.split(',')[0].trim() || req.socket.remoteAddress || '0.0.0.0').replace(/^::ffff:/, '');
api.post('/crypto/order', async (req, res) => {
  res.json(await createOrder(req.db, { uid: req.uid, amount: req.body?.amount, network: req.body?.network, ip: clientIp(req), callback: `${originOf(req)}/crypto/callback` }));
});
api.get('/crypto/order/:id', async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new HttpError(400, 'Bad payment id');
  res.json(await getOrder(req.db, req.uid, Number(req.params.id)));
});

// Withdrawals: the player asks (cash is taken at once), an admin approves, then the gateway pays (lib/payouts.js).
const idOf = req => {
  if (!/^\d{1,15}$/.test(req.params.id)) throw new HttpError(400, 'Bad withdrawal id');
  return Number(req.params.id);
};
api.get('/withdraw', async (req, res) => res.json(await overview(req.db, req.uid)));
api.post('/withdraw', async (req, res) => {
  const w = await requestWithdrawal(req.db, req.uid, req.body ?? {});
  if (!w.repeat) await Promise.all(adminIds().map(id => notify(id, T => T.wdNew(`$${w.amount}`, w.label))));
  res.json(w);
});
api.post('/withdraw/:id/cancel', async (req, res) => res.json(await cancelWithdrawal(req.db, req.uid, idOf(req))));

// For anyone else these routes do not exist
const adminOnly = req => { if (!adminIds().includes(req.uid)) throw new HttpError(404, 'Not found'); };
api.get('/admin/withdrawals', async (req, res) => { adminOnly(req); res.json({ items: await adminList(req.db) }); });
api.post('/admin/withdrawals/:id', async (req, res) => {
  adminOnly(req);
  const w = await adminAct(req.db, req.uid, idOf(req), req.body?.action);
  const net = `$${((Number(w.amount_cents) - Number(w.fee_cents)) / CENTS).toFixed(2)}`;
  if (w.status === 'sent') await notify(Number(w.user_id), T => T.wdSent(net));
  if (w.status === 'rejected') await notify(Number(w.user_id), T => T.wdRejected(`$${(Number(w.amount_cents) / CENTS).toFixed(2)}`));
  res.json({ status: w.status, message: w.gateway_message });
});

// Screen views the dashboard counts. Only these names, and at most one per type and game per minute per player.
const TRACKED = ['game_opened', 'wallet_viewed', 'deposit_opened', 'withdraw_opened'];
api.post('/track', async (req, res) => {
  const type = req.body?.type, game = req.body?.game ?? null;
  if (!TRACKED.includes(type) || (game !== null && !Object.hasOwn(GAMES, game))) throw new HttpError(400, 'Unknown event');
  await req.db.query(`INSERT INTO events (user_id, type, game) SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM events
    WHERE user_id=$1 AND type=$2 AND game IS NOT DISTINCT FROM $3 AND created_at > now() - interval '1 minute')`, [req.uid, type, game]);
  res.json({ ok: true });
});

// Invites tab: who joined through my link and where each reward stands
api.get('/referrals', async (req, res) => {
  const { rows } = await req.db.query(
    `SELECT r.status, r.signup_paid, r.created_at, u.first_name,
       EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = r.invitee AND l.kind = 'deposit') AS deposited
     FROM referrals r JOIN users u ON u.id = r.invitee WHERE r.inviter=$1 ORDER BY r.created_at DESC LIMIT 50`, [req.uid]);
  // only whether the friend has deposited, never how much: a friend's money is their business
  res.json({ items: rows.map(r => ({ name: r.first_name || 'Player', status: r.status, rewarded: r.signup_paid, deposited: r.deposited, at: r.created_at })) });
});

api.get('/history', async (req, res) => {
  const game = req.query.game || undefined;
  if (game !== undefined && !(typeof game === 'string' && Object.hasOwn(GAMES, game))) throw new HttpError(400, 'Unknown game');
  const { rows } = await req.db.query(
    `SELECT * FROM games WHERE user_id=$1 AND status <> 'active' AND NOT coin_era AND ($2::text IS NULL OR game = $2) AND game = ANY($3)
       AND demo = (SELECT mode = 'demo' FROM users WHERE id=$1)
     ORDER BY id DESC LIMIT 10`, [req.uid, game ?? null, ENABLED]); // rounds of the mode the player is in
  res.json({ games: rows.map(view) });
});

// Wallet tab: the user's own ledger, newest first
api.get('/wallet', async (req, res) => {
  const { rows } = await req.db.query(
    `SELECT l.id, l.kind, l.wallet, l.amount, l.balance_after, l.created_at, g.game
     FROM ledger l LEFT JOIN games g ON g.id = l.game_id WHERE l.user_id=$1 AND l.kind <> 'coin_switch' AND l.id > COALESCE(
       (SELECT MAX(id) FROM ledger WHERE user_id=$1 AND kind='coin_switch'), 0) ORDER BY l.id DESC LIMIT 20`, [req.uid]); // dollar history only
  res.json({ items: rows.map(r => ({ id: r.id, kind: r.kind, wallet: r.wallet, game: r.game, amount: r.amount / CENTS, balance: r.balance_after / CENTS, at: r.created_at })) });
});

// Levels. XP comes from finished rounds, not from money wagered, so depositing or betting big does not
// level anyone up: a round gives 5 XP plus 1 per $2 bet (6..15; coin-era rounds: 1 per 10 coins), refunded rounds
// give none, and a day counts at most 600 XP (~50 rounds). Level n starts at 200·(n−1)² XP: level 2 after ~20 rounds,
// level 5 after ~300, level 10 after ~1,600 rounds of steady play. Levels earned with coins carry over.
export const XP_PER_DAY = 600;
export const levelFloor = n => 200 * (n - 1) ** 2;
export function levelOf(xp) {
  const n = Math.floor(Math.sqrt(xp / 200)) + 1;
  return { level: n, xp, from: levelFloor(n), to: levelFloor(n + 1) };
}
async function xpOf(q, uid) {
  const { rows: [r] } = await q(
    `SELECT COALESCE(SUM(LEAST(day_xp, $2)), 0)::int AS xp FROM (
       SELECT SUM(5 + CASE WHEN coin_era THEN LEAST(bet, 10000) / 1000 ELSE LEAST(bet, 2000) / 200 END) AS day_xp FROM games
       WHERE user_id=$1 AND status <> 'active' AND NOT (status='cashed' AND mult_x100=100)
       GROUP BY (ended_at AT TIME ZONE 'Asia/Tehran')::date) d`, [uid, XP_PER_DAY]);
  return Number(r.xp);
}

// Profile tab: stats from the rounds of the current mode (real money, or demo coins). Levels count both.
api.get('/profile', async (req, res) => {
  const { rows: [s] } = await req.db.query(
    `SELECT COUNT(*) AS rounds, COUNT(*) FILTER (WHERE status='cashed') AS wins,
       COALESCE(SUM(payout - bet), 0) AS net, COALESCE(SUM(bet), 0) AS wagered,
       COALESCE(MAX(mult_x100) FILTER (WHERE status='cashed'), 0) AS best
     FROM games WHERE user_id=$1 AND status <> 'active' AND NOT coin_era AND game = ANY($2)
       AND demo = (SELECT mode = 'demo' FROM users WHERE id=$1)`, [req.uid, ENABLED]);
  res.json({ rounds: Number(s.rounds), wins: Number(s.wins), net: Number(s.net) / CENTS, best: Number(s.best) / 100, ...levelOf(await xpOf(req.db.query, req.uid)) });
});

// This week's profit (weeks start Saturday 00:00 Tehran time); ties go to whoever got there first.
api.get('/leaderboard', async (req, res) => {
  const { rows } = await req.db.query(
    `SELECT u.id, u.first_name AS name, SUM(g.payout - g.bet) AS profit, COUNT(*) AS games, MAX(g.ended_at) AS last
     FROM games g JOIN users u ON u.id = g.user_id
     WHERE g.status <> 'active' AND NOT g.coin_era AND NOT g.demo AND g.game = ANY($1)
       AND g.ended_at >= (date_trunc('week', (now() AT TIME ZONE 'Asia/Tehran') + interval '2 days') - interval '2 days') AT TIME ZONE 'Asia/Tehran'
     GROUP BY u.id ORDER BY profit DESC, last ASC LIMIT 10`, [ENABLED]);
  res.json({ top: rows.map(r => ({ name: r.name || 'Player', profit: Number(r.profit) / CENTS, games: Number(r.games), me: Number(r.id) === req.uid })) });
});

app.use('/api', api);
app.use('/admin-api', adminRouter({ enabledGames: ENABLED, originOf, devAuth: DEV_AUTH }));
app.get('/admin', (_req, res) => res.redirect('/admin/'));
// a tracked campaign button: count the click once, then go where the button points
app.get('/c/:token', async (req, res) => {
  const url = await click(await getDb(), req.params.token).catch(e => { console.error('click', e); return null; });
  if (!url) return res.status(404).send('This link has expired.');
  res.redirect(302, url);
});
app.get('/', (_req, res) => res.redirect('/index.html')); // on Vercel the function owns "/", static files live on the CDN
app.get('/config', (_req, res) => res.json({ bot: BOT_USERNAME || null }));

// The crypto gateway calls this when it sees a payment. Its content is not trusted: it only names the order, and the
// server then asks service/verify. Always answers 200 so the gateway does not keep retrying.
app.all('/crypto/callback', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  const b = { ...req.query, ...req.body };
  await getDb().then(db => onCallback(db, [b.transaction, b.tid, b.fid, b.order_id].map(v => (v == null ? v : String(v))))).catch(e => console.error('crypto callback', e));
  res.send('ok');
});

// ---------- bot webhook ----------
const tgSend = body => fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000),
}).catch(e => console.error('sendMessage failed', e));

const BOT_BUTTONS = {
  en: { mines: '💎 Mines', penalty: '⚽ Penalty', hilo: '🃏 Higher or Lower', crash: '🚀 Crash', roulette: '🎡 Roulette', poop: '💩 Poop' },
  fa: { mines: '💎 ماینز', penalty: '⚽ پنالتی', hilo: '🃏 بالاتر یا پایین‌تر', crash: '🚀 کرش', roulette: '🎡 رولت', poop: '💩 پوپ' },
};
// No game = the lobby. A game= already in APP_URL (left over from the Mines-only days) would send every button,
// the lobby included, straight into that game, so it is always replaced.
const appLink = game => {
  const u = new URL(APP_URL);
  u.searchParams.delete('game');
  if (game) u.searchParams.set('game', game);
  return u.href;
};

// Bot texts. The language picker is a reply keyboard (plain text messages), so no callback_query updates are needed.
const PICK = { 'فارسی': 'fa', 'English': 'en' };
const ASK_LANG = 'Choose your language\nزبانت را انتخاب کن';
const BOT_TEXT = {
  en: {
    saved: 'Language set to English. You can change it any time with /language.',
    lobby: '🏠 Open lobby',
    terms: b => `Plus Games is played with real US dollars, 21+ only. You deposit in crypto (USDT or TRX) and your balance is shown in dollars. `
      + `Your first deposit of at least ${b.min} gets a ${b.pct}% bonus, up to ${b.max}. Bonus money is locked: to turn it into cash, bet ${b.wagerX} times the bonus within ${b.days} days, `
      + `with bets of at most ${b.maxBet} while the bonus is active. A bonus turns into at most ${b.convertX} times its amount in cash. Withdrawing before that cancels what is left of the bonus. Play responsibly.`,
    support: c => `Problem with a deposit? Contact ${c} with the amount, the network and your transaction id.`,
    noSupport: 'Payment support is not available yet. Please keep the transaction id of your deposit.',
    wdNew: (amount, net) => `New withdrawal request: ${amount} (${net}). Open the app → Profile → Withdrawal requests.`,
    wdSent: amount => `✅ Your withdrawal of ${amount} was sent to your wallet. It can take a few minutes to arrive.`,
    wdRejected: amount => `Your withdrawal was not approved. ${amount} is back in your cash balance.`,
  },
  fa: {
    saved: 'زبان بات فارسی شد ✅ هر وقت خواستی با /language عوضش کن.',
    lobby: '🏠 ورود به لابی بازی‌ها',
    terms: b => `در پلاس گیمز با دلار واقعی آمریکا بازی می‌کنی و فقط بالای ۲۱ سال مجاز است. واریز با ارز دیجیتال (USDT یا TRX) انجام می‌شود و موجودی‌ات به دلار نشان داده می‌شود. `
      + `اولین واریزت اگر دست‌کم ${b.min} باشد، ${b.pct}٪ بونوس تا سقف ${b.max} می‌گیرد. پول بونوس قفل است: برای تبدیلش به پول نقد باید ظرف ${b.days} روز ${b.wagerX} برابر مبلغ بونوس شرط ببندی، `
      + `و تا وقتی بونوس فعال است هر شرط حداکثر ${b.maxBet} است. هر بونوس حداکثر به ${b.convertX} برابر مبلغش پول نقد تبدیل می‌شود. اگر قبل از آن برداشت کنی، باقی‌مانده بونوس لغو می‌شود. مسئولانه بازی کن.`,
    support: c => `مشکلی در واریز داری؟ مبلغ، شبکه و شناسه تراکنشت را برای ${c} بفرست.`,
    noSupport: 'پشتیبانی پرداخت هنوز راه نیفتاده. لطفاً شناسه تراکنش واریزت را نگه دار.',
    wdNew: (amount, net) => `درخواست برداشت جدید: ${amount} (${net}). اپ را باز کن ← پروفایل ← درخواست‌های برداشت.`,
    wdSent: amount => `✅ برداشت ${amount} به کیف پولت فرستاده شد. رسیدنش ممکن است چند دقیقه طول بکشد.`,
    wdRejected: amount => `برداشتت تأیید نشد. ${amount} به موجودی نقدت برگشت.`,
  },
};
const money = c => `$${(c / CENTS).toLocaleString('en-US')}`;
const BONUS_TERMS = { min: money(BONUS.minDeposit), pct: BONUS.pct, max: money(BONUS.max), wagerX: BONUS.wagerX, days: BONUS.days, maxBet: money(BONUS.maxBet), convertX: BONUS.convertX };
const langOf = async uid => {
  const { rows: [u] } = await (await getDb()).query('SELECT lang FROM users WHERE id=$1', [uid]);
  return u?.lang ?? null;
};
// A bot message in the person's language. A failed notification never fails the money action behind it.
async function notify(uid, text) {
  if (!BOT_TOKEN) return;
  try { await tgSend({ chat_id: uid, text: text(BOT_TEXT[await langOf(uid) ?? 'en']) }); } catch (e) { console.error('notify', e.message); }
}
const askLang = chat_id =>tgSend({ chat_id, text: ASK_LANG, reply_markup: { keyboard: [[{ text: 'فارسی' }, { text: 'English' }]], resize_keyboard: true, one_time_keyboard: true } });
// The /start welcome: who we are, the games, the gifts, fairness, then the game buttons.
// Numbers come from the real settings, so the text never promises more than the app gives.
const htmlEsc = v => String(v).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const GAME_LINES = {
  en: { mines: '💎 <b>Mines</b> · open the safe tiles, dodge the mines', penalty: '⚽ <b>Penalty</b> · pick a corner and beat the keeper',
    hilo: '🃏 <b>Higher or Lower</b> · call the next card', crash: '🚀 <b>Crash</b> · cash out before it blows', roulette: '🎡 <b>Roulette</b> · red, black or your lucky number', poop: '💩 <b>Poop</b> · the luckiest little poop' },
  fa: { mines: '💎 <b>ماینز</b> · خانه‌های امن را باز کن، به مین نخور', penalty: '⚽ <b>پنالتی</b> · گوشه را انتخاب کن، دروازه‌بان را جا بگذار',
    hilo: '🃏 <b>بالاتر یا پایین‌تر</b> · کارت بعدی را درست حدس بزن', crash: '🚀 <b>کرش</b> · قبل از انفجار جایزه‌ات را بگیر', roulette: '🎡 <b>رولت</b> · قرمز، سیاه یا عدد شانست', poop: '💩 <b>پوپ</b> · خوش‌شانس‌ترین بازی کوچک' },
};
function welcomeText(lang, name) {
  const games = ENABLED.map(id => GAME_LINES[lang][id]).join('\n');
  const b = BONUS_TERMS;
  const who = name ? ` ${htmlEsc(name.slice(0, 32))}` : '';
  return lang === 'fa' ? [
    `👋 <b>سلام${who}، به پلاس گیمز خوش آمدی!</b>`,
    'سریع‌ترین بازی‌های تلگرام، همه در یک اپ و با یک کیف پول دلاری. هر دور فقط چند ثانیه طول می‌کشد و هر وقت بخواهی جایزه‌ات را می‌گیری.',
    `🕹 <b>بازی‌ها</b>\n${games}`,
    `🎁 <b>هدیه خوش‌آمد</b>\n• ${b.pct}٪ بونوس روی اولین واریز، تا سقف ${b.max}\n• هفته‌ای یک بار رتبه‌بندی برترین‌ها`,
    '🔒 <b>منصفانه و قابل بررسی</b>\nنتیجه هر دور قبل از شروع با یک کد مخفی قفل می‌شود و بعد از بازی خودت می‌توانی آن را بررسی کنی.',
    '<i>بازی با پول واقعی، فقط بالای ۲۱ سال. شرایط بونوس: /terms</i>',
    '👇 <b>یک بازی انتخاب کن یا وارد لابی شو:</b>',
  ].join('\n\n') : [
    `👋 <b>Hi${who}, welcome to Plus Games!</b>`,
    'The fastest games on Telegram, all in one app with one dollar wallet. Every round takes seconds, and you can collect your prize whenever you like.',
    `🕹 <b>Games</b>\n${games}`,
    `🎁 <b>Welcome gift</b>\n• A ${b.pct}% bonus on your first deposit, up to ${b.max}\n• A weekly leaderboard of the top players`,
    '🔒 <b>Provably fair</b>\nEvery round is locked by a secret code before it starts, and you can check it yourself once it ends.',
    '<i>Real-money games, 21+ only. Bonus terms: /terms</i>',
    '👇 <b>Pick a game or open the lobby:</b>',
  ].join('\n\n');
}
// The welcome banner in the player's language, served with the app (public/img/welcome-<lang>.jpg).
const welcomePhoto = lang => new URL(`img/welcome-${lang}.jpg`, APP_URL).href;
const visibleLength = html => html.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp);/g, '_').length;
async function sendWelcome(chat_id, lang, name) {
  const T = BOT_TEXT[lang], buttons = ENABLED.map(id => ({ text: BOT_BUTTONS[lang][id], web_app: { url: appLink(id) } }));
  const text = welcomeText(lang, name);
  const reply_markup = { inline_keyboard: [ // the lobby comes first: it is the main way in
    ...(ENABLED.length > 1 ? [[{ text: T.lobby, web_app: { url: appLink() } }]] : []),
    ...Array.from({ length: Math.ceil(buttons.length / 2) }, (_, i) => buttons.slice(i * 2, i * 2 + 2)),
  ] };
  // banner first, the welcome as its caption with the buttons under it; a caption holds at most 1024 characters,
  // so a longer welcome goes as its own message right after the picture
  const fits = visibleLength(text) <= 1024;
  try {
    await tgApi(BOT_TOKEN, 'sendPhoto', { chat_id, photo: welcomePhoto(lang), ...(fits && { caption: text, parse_mode: 'HTML', reply_markup }) });
    if (fits) return;
  } catch (e) { console.error('welcome photo', e.message); } // no picture (Telegram could not fetch it): the text alone still welcomes
  return tgSend({ chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup });
}

app.post('/bot', async (req, res) => {
  if (!WEBHOOK_SECRET || req.get('x-telegram-bot-api-secret-token') !== WEBHOOK_SECRET) return res.sendStatus(401);
  // Stars no longer buy anything: an old invoice someone still tries to pay is refused before any charge
  const pre = req.body?.pre_checkout_query;
  if (pre) {
    await tgApi(BOT_TOKEN, 'answerPreCheckoutQuery', { pre_checkout_query_id: pre.id, ok: false, error_message: checkPreCheckout() });
    return res.sendStatus(200);
  }
  const msg = req.body?.message;
  if (msg?.successful_payment) { console.error('unexpected Stars payment, needs review', msg.successful_payment.telegram_payment_charge_id); return res.sendStatus(200); }
  if (msg?.refunded_payment) { await refundPayment(await getDb(), msg); return res.sendStatus(200); }
  if (!msg?.text || !msg.from) return res.sendStatus(200);
  const chat_id = msg.chat.id, cmd = msg.text.trim().split(/[\s@]/)[0];
  try {
    if (cmd === '/terms' || cmd === '/paysupport') {
      const T = BOT_TEXT[await langOf(msg.from.id) ?? 'en'];
      await tgSend({ chat_id, text: cmd === '/terms' ? T.terms(BONUS_TERMS) : process.env.PAY_SUPPORT ? T.support(process.env.PAY_SUPPORT) : T.noSupport });
    } else if (cmd === '/language') {
      await askLang(chat_id);
    } else if (cmd === '/admin' && msg.chat.type === 'private' && APP_URL) {
      // a one-time dashboard sign-in link, only for admins; everyone else gets no answer at all
      const link = await createLoginLink(await getDb(), msg.from.id, new URL(APP_URL).origin);
      if (link) await tgSend({ chat_id, text: 'Your dashboard sign-in link. It works once, for 10 minutes. Do not forward it.',
        reply_markup: { inline_keyboard: [[{ text: 'Open dashboard', url: link }]] } });
    } else if (Object.hasOwn(PICK, msg.text.trim()) && APP_URL) {
      const lang = PICK[msg.text.trim()];
      const db = await getDb();
      await db.tx(q => ensureUser(q, msg.from));
      await db.query('UPDATE users SET lang=$2 WHERE id=$1', [msg.from.id, lang]);
      await tgSend({ chat_id, text: BOT_TEXT[lang].saved, reply_markup: { remove_keyboard: true } });
      await sendWelcome(chat_id, lang, msg.from.first_name);
    } else if (cmd === '/start' && APP_URL) {
      // /start ref_<id>: Telegram is the trusted source of who invited whom (webhook is secret-checked)
      const start = parseStart(msg.text.trim().split(/\s+/)[1]);
      await getDb().then(db => db.tx(async q => { await ensureUser(q, msg.from, start); await track(q, msg.from.id, 'bot_started'); }));
      await askLang(chat_id); // the banner and the welcome follow the language pick
    }
  } catch (e) { console.error('bot', e); }
  res.sendStatus(200);
});

app.use((err, _req, res, _next) => {
  if (err.status) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err.code === '23505') return res.status(409).json({ error: 'Finish your current round first' }); // unique index backstop
  console.error(err);
  res.status(500).json({ error: 'Server error, try again' });
});

if (!process.env.VERCEL && process.argv[1]?.endsWith('server.js')) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`http://localhost:${port}`));
}

export default app;
