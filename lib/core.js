// Shared money + round plumbing used by every game. All balance changes go through this file
// (openRound/settle for play, creditDeposit/grantBonus for money coming in), so the anti-double-spend
// and bonus rules live in exactly one place.
//
// Money is US dollars, stored as integer cents. A player has two balances:
//   users.balance = cash  (deposits + winnings from cash bets; withdrawable)
//   users.bonus   = bonus (locked promo money; becomes cash only by completing its wagering requirement)
// Every ledger row names the wallet it moved ('cash' or 'bonus') and that wallet's balance afterwards.
//
// Demo mode (users.mode = 'demo'): bets come from users.coins, free play money that starts at 1,000 coins. A demo
// round (games.demo) never touches cash, bonus, the ledger, bonus wagering or the after-settle hooks (referrals),
// and every money figure leaves it out. Coins can never become dollars.
import { createHash, randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; }
}

export const CENTS = 100; // balances are integer US cents
// A bet is any whole dollar amount from BET.min to BET.max. BETS are only the quick steps the app's +/- buttons use.
export const BET = { min: 1, max: 100 }; // dollars
export const BETS = [1, 2, 5, 10, 25, 50, 100]; // dollars
export const NAMES = { mines: 'Mines', crash: 'Crash', roulette: 'Roulette', poop: 'Poop', penalty: 'Penalty', hilo: 'Higher or Lower' };

// The 100% first-deposit bonus (ECONOMY_PLAN.md section 3). All amounts in cents.
export const BONUS = {
  pct: 100,           // first deposit matched 100%
  max: 50 * CENTS,    // at most $50 of bonus
  minDeposit: 10 * CENTS,
  wagerX: 30,         // bets needed = 30x the bonus
  maxBet: 5 * CENTS,  // largest bet allowed while a bonus is active (cash bets included)
  convertX: 5,        // the bonus can turn into at most 5x its amount in cash
  days: 14,           // expires after 14 days
};
// How much of each bet counts toward the wagering requirement, in percent (low-edge games count less).
export const CONTRIB = { roulette: 50 };
const contrib = game => CONTRIB[game] ?? 100;

export const sha256 = s => createHash('sha256').update(s).digest('hex');

// Provably fair: the round's outcome is derived from `seed`; the client sees sha256(seed) before playing
// and the seed itself after the round ends.
export function newSeed() {
  const seed = randomBytes(32).toString('hex');
  return { seed, hash: sha256(seed) };
}

// Demo coins, in hundredths like cents: a new account has 1,000 coins and can refill to that once it runs out.
export const DEMO = { start: 1000 * CENTS };

export const usd = cents => `$${(cents / CENTS).toFixed(2).replace(/\.00$/, '')}`;

// Bets arrive in whole dollars (1 … 100) and are stored in cents.
export function parseBet(dollars) {
  if (!Number.isInteger(dollars) || dollars < BET.min || dollars > BET.max) throw new HttpError(400, `Bet must be a whole amount from $${BET.min} to $${BET.max}`);
  return dollars * CENTS;
}

// Optional client request id: a retried/double-tapped "start" returns the same round instead of a second one.
export function parseRid(rid) {
  if (rid == null) return null;
  if (typeof rid !== 'string' || !/^[\w-]{8,64}$/.test(rid)) throw new HttpError(400, 'Bad request id');
  return rid;
}

// ---------- wallet ----------
// Move `amount` cents (positive or negative) in one wallet and write its ledger row. Returns the new user row.
// `meta` is for admin changes: who made it (adminId), why (reason), and which operation (opId; one row per
// operation, user and wallet, enforced by the ledger_op_once index).
export async function move(q, uid, wallet, kind, amount, gameId = null, meta = {}) {
  const col = wallet === 'bonus' ? 'bonus' : 'balance';
  const { rows: [u] } = await q(`UPDATE users SET ${col} = ${col} + $2 WHERE id=$1 RETURNING balance, bonus`, [uid, amount]);
  await q(`INSERT INTO ledger (user_id, game_id, kind, wallet, amount, balance_after, admin_id, reason, op_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [uid, gameId, kind, wallet, amount, wallet === 'bonus' ? u.bonus : u.balance, meta.adminId ?? null, meta.reason ?? null, meta.opId ?? null]);
  return u;
}

// Activity events for the admin dashboard (lib/admin/analytics.js). Same transaction as the action they describe.
export const track = (q, uid, type, { game = null, gameId = null, meta = null } = {}) =>
  q(`INSERT INTO events (user_id, type, game, game_id, meta) VALUES ($1,$2,$3,$4,$5)`, [uid, type, game, gameId, meta]);
const total = u => Number(u.balance) + Number(u.bonus);
// What the player can bet with in their current mode: dollars (cash + bonus) or demo coins.
const playable = u => (u.mode === 'demo' ? Number(u.coins) : total(u));

// The user's active bonus (row-locked). An expired one is closed here, its remaining bonus money removed.
// Callers make sure no round is in play, so no bonus money is at stake while it ends.
export async function activeBonus(q, uid) {
  const { rows: [b] } = await q(`SELECT * FROM bonuses WHERE user_id=$1 AND status='active' FOR UPDATE`, [uid]);
  if (b && new Date(b.expires_at) <= new Date()) { await endBonus(q, b, 'expired'); return null; }
  return b ?? null;
}

// Close a bonus. 'completed' turns what is left of the bonus balance into cash (up to the cap) and drops the rest;
// any other status ('expired', 'cancelled', 'spent') just drops what is left.
export async function endBonus(q, b, status) {
  const { rows: [u] } = await q('SELECT bonus FROM users WHERE id=$1 FOR UPDATE', [b.user_id]);
  const left = Number(u.bonus);
  const convert = status === 'completed' ? Math.min(left, Number(b.max_convert)) : 0;
  if (convert > 0) {
    await move(q, b.user_id, 'bonus', 'bonus_convert', -convert);
    await move(q, b.user_id, 'cash', 'bonus_convert', convert);
  }
  if (left - convert > 0) await move(q, b.user_id, 'bonus', 'bonus_forfeit', -(left - convert));
  await q(`UPDATE bonuses SET status=$2, converted=$3, ended_at=now() WHERE id=$1`, [b.id, status, convert]);
  return convert;
}

// Give bonus money with the standard rules. A player has at most one active bonus: a second grant
// (e.g. a referral reward) is added onto it, together with its own wagering and cap.
export async function grantBonus(q, uid, kind, amount, meta = {}) {
  const add = { amount, wager: amount * BONUS.wagerX, convert: amount * BONUS.convertX };
  const cur = await activeBonus(q, uid);
  if (cur) {
    await q(`UPDATE bonuses SET amount = amount + $2, wager_required = wager_required + $3, max_convert = max_convert + $4 WHERE id=$1`,
      [cur.id, add.amount, add.wager, add.convert]);
  } else {
    await q(`INSERT INTO bonuses (user_id, kind, amount, wager_required, max_bet, max_convert, expires_at)
             VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7))`, [uid, kind, add.amount, add.wager, BONUS.maxBet, add.convert, BONUS.days]);
  }
  return move(q, uid, 'bonus', 'bonus_grant', amount, null, meta);
}

// A confirmed deposit: cash in, then the first-deposit bonus if this is the player's first one.
export async function creditDeposit(q, uid, cents) {
  const { rows: [{ n }] } = await q(`SELECT COUNT(*)::int AS n FROM ledger WHERE user_id=$1 AND kind='deposit'`, [uid]);
  await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [uid]);
  await move(q, uid, 'cash', 'deposit', cents);
  if (n === 0 && cents >= BONUS.minDeposit) {
    const { rows: [had] } = await q(`SELECT 1 FROM bonuses WHERE user_id=$1 AND kind='first_deposit'`, [uid]);
    if (!had) await grantBonus(q, uid, 'first_deposit', Math.min(BONUS.max, Math.floor((cents * BONUS.pct) / 100)));
  }
}

// After a round ends: complete the bonus once its wagering is done, or close it once its money is gone.
async function reviewBonus(q, uid) {
  const b = await activeBonus(q, uid);
  const { rows: [u] } = await q('SELECT bonus FROM users WHERE id=$1', [uid]);
  if (!b) {
    if (Number(u.bonus) > 0) await move(q, uid, 'bonus', 'bonus_forfeit', -Number(u.bonus)); // never left without rules
    return;
  }
  if (Number(b.wagered) >= Number(b.wager_required)) await endBonus(q, b, 'completed');
  else if (Number(u.bonus) === 0) await endBonus(q, b, 'spent');
}

// Take a bet from the player's wallets: cash first, then bonus. Enforces the bonus max bet and counts wagering.
async function charge(q, u, game, bet, gameId) {
  const b = await activeBonus(q, u.id);
  if (b && bet > Number(b.max_bet)) throw new HttpError(400, `Max bet is ${usd(Number(b.max_bet))} while your bonus is active`);
  const { rows: [w] } = await q('SELECT balance, bonus FROM users WHERE id=$1', [u.id]);
  if (total(w) < bet) throw new HttpError(400, 'Not enough balance');
  const fromCash = Math.min(Number(w.balance), bet), fromBonus = bet - fromCash;
  if (fromCash) await move(q, u.id, 'cash', 'bet', -fromCash, gameId);
  if (fromBonus) await move(q, u.id, 'bonus', 'bet', -fromBonus, gameId);
  if (b) await q('UPDATE bonuses SET wagered = wagered + $2 WHERE id=$1', [b.id, Math.floor((bet * contrib(game)) / 100)]);
  return fromBonus;
}

// Lazy settlement hooks (crash rounds end on the clock, not on a request). Registered by game modules.
export const tickers = {};

// The user's active round (row-locked), after letting time-based games settle themselves.
export async function getActive(q, uid, game) {
  const { rows: [g] } = await q(`SELECT * FROM games WHERE user_id=$1 AND status='active' FOR UPDATE`, [uid]);
  if (!g) return null;
  if (tickers[g.game] && await tickers[g.game](q, g)) return null; // it just ended
  if (game && g.game !== game) return null;
  return g;
}

// Debit the bet and create the round in one transaction. One active round per user across ALL games.
// Demo bets: coins only, no ledger, no bonus rules.
async function chargeCoins(q, uid, bet) {
  const { rows: [u] } = await q('UPDATE users SET coins = coins - $2 WHERE id=$1 AND coins >= $2 RETURNING coins', [uid, bet]);
  if (!u) throw new HttpError(400, 'Not enough coins');
}

export async function openRound(q, uid, { game, bet, rid, mines = null, data = {} }) {
  const { rows: [u] } = await q('SELECT id, balance, bonus, coins, mode FROM users WHERE id=$1 FOR UPDATE', [uid]); // serialises this user's requests
  if (rid) {
    const { rows: [dup] } = await q('SELECT * FROM games WHERE user_id=$1 AND rid=$2', [uid, rid]);
    if (dup && dup.game !== game) throw new HttpError(409, 'Request id already used');
    if (dup) return { g: dup, balance: playable(u) };
  }
  const active = await getActive(q, uid);
  if (active) throw new HttpError(409, `Finish your ${NAMES[active.game]} round first`, { activeGame: active.game });
  const demo = u.mode === 'demo';
  const { seed, hash } = newSeed();
  const seeded = typeof data === 'function' ? data(seed) : data;
  // the round row exists first so the bet's ledger rows can point at it; a failed charge rolls the whole thing back
  const { rows: [g0] } = await q(
    `INSERT INTO games (user_id, game, bet, mines, data, status, seed, seed_hash, rid, demo)
     VALUES ($1,$2,$3,$4,$5,'active',$6,$7,$8,$9) RETURNING *`,
    [uid, game, bet, typeof mines === 'function' ? mines(seed) : mines, seeded, seed, hash, rid, demo]);
  let g = g0;
  if (demo) await chargeCoins(q, uid, bet);
  else {
    const fromBonus = await charge(q, u, game, bet, g0.id);
    ({ rows: [g] } = await q('UPDATE games SET bet_bonus=$2 WHERE id=$1 RETURNING *', [g0.id, fromBonus]));
  }
  await track(q, uid, 'game_started', { game, gameId: g.id, meta: demo ? { demo: true } : null });
  return { g, balance: await totalOf(q, uid) };
}

// Change the bet of a round nobody has made a move in yet (Mines): give the old bet back to the wallets it came from,
// then charge the new one under the same rules as a new round.
export async function changeBet(q, uid, g, bet) {
  const { rows: [u] } = await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [uid]);
  if (g.demo) {
    await q('UPDATE users SET coins = coins + $2 WHERE id=$1', [uid, Number(g.bet)]);
    await chargeCoins(q, uid, bet);
    const { rows: [ng] } = await q('UPDATE games SET bet=$2 WHERE id=$1 RETURNING *', [g.id, bet]);
    return { g: ng, balance: await totalOf(q, uid) };
  }
  const back = Number(g.bet), backBonus = Number(g.bet_bonus);
  if (back - backBonus) await move(q, uid, 'cash', 'bet', back - backBonus, g.id);
  if (backBonus) await move(q, uid, 'bonus', 'bet', backBonus, g.id);
  await q(`UPDATE bonuses SET wagered = GREATEST(0, wagered - $2) WHERE user_id=$1 AND status='active'`, [uid, Math.floor((back * contrib(g.game)) / 100)]);
  const fromBonus = await charge(q, u, g.game, bet, g.id);
  const { rows: [ng] } = await q('UPDATE games SET bet=$2, bet_bonus=$3 WHERE id=$1 RETURNING *', [g.id, bet, fromBonus]);
  return { g: ng, balance: await totalOf(q, uid) };
}

// End a round exactly once (the status guard makes a second settle a no-op error) and pay out if won.
// Winnings go back to the wallets the bet came from, in the same proportion.
export async function settle(q, g, { won, multX100, revealed, data }) {
  const payout = won ? Math.floor((g.bet * multX100) / 100) : 0;
  const { rows: [done] } = await q(
    `UPDATE games SET status=$2, mult_x100=$3, payout=$4, revealed=COALESCE($5, revealed),
       data = data || COALESCE($6, '{}'::jsonb), ended_at=now()
     WHERE id=$1 AND status='active' RETURNING *`,
    [g.id, won ? 'cashed' : 'busted', won ? multX100 : 0, payout, revealed ?? null, data ?? null]);
  if (!done) throw new HttpError(409, 'Round already finished');
  if (done.demo) { // play money: coins back, nothing else (no ledger, no bonus, no referral hooks)
    if (payout > 0) await q('UPDATE users SET coins = coins + $2 WHERE id=$1', [g.user_id, payout]);
    await track(q, g.user_id, 'game_completed', { game: g.game, gameId: g.id, meta: { won, multX100: won ? multX100 : 0, demo: true } });
    return done;
  }
  if (payout > 0) {
    const toBonus = Math.floor((payout * Number(done.bet_bonus)) / Number(done.bet));
    if (payout - toBonus) await move(q, g.user_id, 'cash', 'win', payout - toBonus, g.id);
    if (toBonus) await move(q, g.user_id, 'bonus', 'win', toBonus, g.id);
  }
  await reviewBonus(q, g.user_id);
  await track(q, g.user_id, 'game_completed', { game: g.game, gameId: g.id, meta: { won, multX100: won ? multX100 : 0 } });
  for (const hook of afterSettle) await hook(q, done); // same transaction (e.g. a referral that just became active)
  return done;
}

// Called inside settle's transaction for every finished round. Registered by server.js.
export const afterSettle = [];

const totalOf = async (q, uid) => playable((await q('SELECT balance, bonus, coins, mode FROM users WHERE id=$1', [uid])).rows[0]);
// What the app shows as the playable balance: cash + bonus in dollars, or demo coins in demo mode.
export const balanceOf = async (q, uid) => (await totalOf(q, uid)) / CENTS;

// Fields every game exposes; secrets (seed) only once the round is over.
export const baseView = g => ({
  id: g.id,
  game: g.game,
  demo: !!g.demo,
  bet: g.bet / CENTS,
  status: g.status,
  won: g.status === 'cashed',
  multiplier: g.mult_x100 / 100,
  payout: g.payout / CENTS,
  net: g.status === 'active' ? 0 : (g.payout - g.bet) / CENTS,
  seedHash: g.seed_hash,
  ...(g.status !== 'active' && { seed: g.seed }),
  createdAt: g.created_at,
});
