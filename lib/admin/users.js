// The user table and a user's profile.
import { CENTS, HttpError } from '../core.js';
import { LAST_ACTIVE, audienceSql } from './audience.js';

const usd = v => Number(v ?? 0) / CENTS;
const SORTS = {
  id: 'u.id', joined: 'u.created_at', active: 'last_active', rounds: 'rounds', balance: '(u.balance + u.bonus)', name: 'lower(u.first_name)',
};

const ROW = `u.id, u.username, u.first_name, u.created_at, u.status, u.lang, u.balance, u.bonus, u.bot_blocked_at,
  ${LAST_ACTIVE} AS last_active,
  (SELECT count(*) FROM games g WHERE g.user_id = u.id) AS rounds,
  (SELECT g.game FROM games g WHERE g.user_id = u.id GROUP BY g.game ORDER BY count(*) DESC, max(g.id) DESC LIMIT 1) AS favorite`;
const view = r => ({
  id: Number(r.id), username: r.username, name: r.first_name, joined: r.created_at, lastActive: r.last_active, status: r.status, lang: r.lang,
  rounds: Number(r.rounds), favorite: r.favorite, cash: usd(r.balance), bonus: usd(r.bonus), balance: usd(Number(r.balance) + Number(r.bonus)),
  blockedBot: !!r.bot_blocked_at,
});

export async function listUsers(q, f, { sort = 'joined', dir = 'desc', page = 1, size = 25 } = {}, tz) {
  const col = SORTS[sort] ?? SORTS.joined;
  const order = dir === 'asc' ? 'ASC' : 'DESC';
  const pg = Math.max(1, Math.min(100000, Number(page) || 1)), ps = Math.max(5, Math.min(100, Number(size) || 25));
  const p = [];
  const where = audienceSql(f, p, tz);
  const { rows: [{ total }] } = await q(`SELECT count(*) AS total FROM users u WHERE ${where}`, p);
  const { rows } = await q(`SELECT * FROM (SELECT ${ROW} FROM users u WHERE ${where}) u
    ORDER BY ${col} ${order} NULLS LAST, u.id ${order} LIMIT ${ps} OFFSET ${(pg - 1) * ps}`, p);
  return { total: Number(total), page: pg, size: ps, items: rows.map(view) };
}

const csvCell = v => {
  const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // a cell starting with = + - @ would run as a formula in Excel
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export async function exportCsv(q, f, tz) {
  const p = [];
  const { rows } = await q(`SELECT ${ROW} FROM users u WHERE ${audienceSql(f, p, tz)} ORDER BY u.id LIMIT 100000`, p);
  const head = ['telegram_id', 'username', 'display_name', 'registered_at', 'last_active', 'rounds', 'favorite_game', 'cash_usd', 'bonus_usd', 'status', 'language'];
  const lines = rows.map(view).map(u => [u.id, u.username, u.name, u.joined, u.lastActive, u.rounds, u.favorite, u.cash.toFixed(2), u.bonus.toFixed(2), u.status, u.lang].map(csvCell).join(','));
  return { count: rows.length, csv: [head.join(','), ...lines].join('\r\n') + '\r\n' };
}

export async function profile(q, id, tz) {
  const { rows: [u] } = await q(`SELECT ${ROW}, u.referred_by, u.source, u.last_seen_at FROM users u WHERE u.id = $1`, [id]);
  if (!u) throw new HttpError(404, 'User not found');
  const [byGame, recent, timeline, days, wallet, ledger, audit, bonus, withdrawals] = await Promise.all([
    q(`SELECT game, count(*) AS rounds, count(*) FILTER (WHERE status = 'cashed') AS wins, max(created_at) AS last,
         COALESCE(sum(bet) FILTER (WHERE NOT (coin_era OR demo)), 0) AS wagered, COALESCE(sum(payout - bet) FILTER (WHERE NOT (coin_era OR demo) AND status <> 'active'), 0) AS net
       FROM games WHERE user_id = $1 GROUP BY game ORDER BY rounds DESC`, [id]),
    q(`SELECT id, game, status, bet, payout, mult_x100, (coin_era OR demo) AS coin_era, created_at, ended_at FROM games WHERE user_id = $1 ORDER BY id DESC LIMIT 20`, [id]),
    q(`SELECT type, game, meta, created_at FROM events WHERE user_id = $1 ORDER BY id DESC LIMIT 40`, [id]),
    q(`SELECT d, count(*) AS c FROM (SELECT (created_at AT TIME ZONE $2)::date AS d FROM games WHERE user_id = $1
         UNION ALL SELECT (created_at AT TIME ZONE $2)::date FROM events WHERE user_id = $1) x
       WHERE d > (now() AT TIME ZONE $2)::date - 30 GROUP BY d ORDER BY d`, [id, tz]),
    q(`SELECT COALESCE(sum(amount) FILTER (WHERE kind = 'deposit'), 0) AS deposited,
         COALESCE(sum(amount) FILTER (WHERE kind IN ('bonus_grant')), 0) AS bonus_received,
         COALESCE(sum(amount) FILTER (WHERE kind = 'admin_grant'), 0) AS admin_granted,
         COALESCE(-sum(amount) FILTER (WHERE kind = 'admin_deduct'), 0) AS admin_deducted,
         COALESCE(-sum(amount) FILTER (WHERE kind = 'withdraw'), 0) + COALESCE(sum(amount) FILTER (WHERE kind = 'withdraw_return'), 0) AS withdrawn,
         (SELECT COALESCE(sum(bet), 0) FROM games WHERE user_id = $1 AND NOT (coin_era OR demo)) AS wagered,
         (SELECT COALESCE(sum(payout), 0) FROM games WHERE user_id = $1 AND NOT (coin_era OR demo) AND status <> 'active') AS won
       FROM ledger WHERE user_id = $1 AND id > COALESCE((SELECT max(id) FROM ledger WHERE user_id = $1 AND kind = 'coin_switch'), 0)`, [id]),
    q(`SELECT id, kind, wallet, amount, balance_after, reason, admin_id, op_id, game_id, created_at FROM ledger WHERE user_id = $1 AND kind <> 'coin_switch'
         AND id > COALESCE((SELECT max(id) FROM ledger WHERE user_id = $1 AND kind = 'coin_switch'), 0) ORDER BY id DESC LIMIT 30`, [id]),
    q(`SELECT id, admin_id, action, status, reason, before, after, created_at FROM admin_audit WHERE target_type = 'user' AND target_id = $1 ORDER BY id DESC LIMIT 30`, [String(id)]),
    q(`SELECT kind, amount, wager_required, wagered, max_bet, max_convert, expires_at FROM bonuses WHERE user_id = $1 AND status = 'active'`, [id]),
    q(`SELECT id, network, wallet, amount_cents, status, created_at FROM withdrawals WHERE user_id = $1 ORDER BY id DESC LIMIT 10`, [id]),
  ]);
  const w = wallet.rows[0];
  const playDays = days.rows.length;
  return {
    user: { ...view(u), referredBy: u.referred_by ? Number(u.referred_by) : null, source: u.source, lastSeen: u.last_seen_at },
    engagement: {
      byGame: byGame.rows.map(r => ({ game: r.game, rounds: Number(r.rounds), wins: Number(r.wins), last: r.last, wagered: usd(r.wagered), net: usd(r.net) })),
      recent: recent.rows.map(r => ({ id: Number(r.id), game: r.game, status: r.status, bet: r.coin_era ? null : usd(r.bet), payout: r.coin_era ? null : usd(r.payout),
        mult: r.mult_x100 / 100, coinEra: r.coin_era, at: r.created_at, secs: r.ended_at ? (new Date(r.ended_at) - new Date(r.created_at)) / 1000 : null })),
      timeline: timeline.rows.map(r => ({ type: r.type, game: r.game, meta: r.meta, at: r.created_at })),
      activeDays30: playDays,
      daily: days.rows.map(r => ({ d: r.d instanceof Date ? r.d.toISOString().slice(0, 10) : String(r.d).slice(0, 10), c: Number(r.c) })),
    },
    wallet: {
      cash: usd(u.balance), bonus: usd(u.bonus),
      deposited: usd(w.deposited), bonusReceived: usd(w.bonus_received), adminGranted: usd(w.admin_granted), adminDeducted: usd(w.admin_deducted),
      withdrawn: usd(w.withdrawn), wagered: usd(w.wagered), won: usd(w.won),
      activeBonus: bonus.rows[0] ? { kind: bonus.rows[0].kind, amount: usd(bonus.rows[0].amount), required: usd(bonus.rows[0].wager_required),
        wagered: usd(bonus.rows[0].wagered), maxBet: usd(bonus.rows[0].max_bet), expiresAt: bonus.rows[0].expires_at } : null,
      ledger: ledger.rows.map(r => ({ id: Number(r.id), kind: r.kind, wallet: r.wallet, amount: usd(r.amount), after: usd(r.balance_after),
        before: usd(Number(r.balance_after) - Number(r.amount)), reason: r.reason, admin: r.admin_id ? Number(r.admin_id) : null, op: r.op_id, game: r.game_id ? Number(r.game_id) : null, at: r.created_at })),
      withdrawals: withdrawals.rows.map(r => ({ id: Number(r.id), network: r.network, wallet: r.wallet, amount: usd(r.amount_cents), status: r.status, at: r.created_at })),
    },
    audit: audit.rows.map(r => ({ id: Number(r.id), admin: Number(r.admin_id), action: r.action, status: r.status, reason: r.reason, before: r.before, after: r.after, at: r.created_at })),
  };
}

// quick lookup for the global search box
export async function search(q, term) {
  const p = [];
  const { rows } = await q(`SELECT u.id, u.username, u.first_name, u.balance + u.bonus AS bal FROM users u WHERE ${audienceSql({ q: term }, p)}
    ORDER BY u.id LIMIT 8`, p);
  return rows.map(r => ({ id: Number(r.id), username: r.username, name: r.first_name, balance: usd(r.bal) }));
}
