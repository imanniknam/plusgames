// Reports page: the key business numbers by day and by week, deposits and withdrawals by payment method,
// and how players use the bot. All from real rows, in the dashboard timezone.
//
// Definitions (shown on the page):
// - Joined: a Telegram account opened the bot / mini app for the first time (users.created_at).
// - Played: at least one round started (any game, real money or free demo).
//   "Played for real money" leaves out demo rounds and coin-era rounds.
// - Depositors: at least one confirmed deposit (ledger kind 'deposit'). Deposit amounts are what was credited, in USD.
// - Withdrawers: at least one withdrawal actually paid out (status 'sent'). Amounts are what left the balance (fee included);
//   the player received that minus the fee.
// - Weeks start on Saturday 00:00 (Iranian week), like the in-app leaderboard.
import { CENTS } from '../core.js';
import { tgSend } from './campaigns.js';
import { envOwners } from './auth.js';

const n = v => Number(v ?? 0);
const usd = v => n(v) / CENTS;
const dstr = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const day = col => `(${col} AT TIME ZONE $1)::date`;
// the Saturday that starts the week of a date expression
const week = d => `(date_trunc('week', (${d}) + 2) - interval '2 days')::date`;
const change = (a, b) => (n(b) > 0 ? ((n(a) - n(b)) / n(b)) * 100 : null);

// One row per event that the six key numbers count: who did it, which day, and the dollars.
const EVENTS = `
  (SELECT 'joined' AS k, id AS user_id, ${day('created_at')} AS d, 0::bigint AS cents FROM users
   UNION ALL SELECT 'played', user_id, ${day('created_at')}, 0 FROM games
   UNION ALL SELECT 'played_real', user_id, ${day('created_at')}, 0 FROM games WHERE NOT (coin_era OR demo)
   UNION ALL SELECT 'deposit', user_id, ${day('created_at')}, amount FROM ledger WHERE kind = 'deposit'
   UNION ALL SELECT 'withdraw', user_id, ${day('sent_at')}, amount_cents FROM withdrawals WHERE status = 'sent' AND sent_at IS NOT NULL)`;
const AGG = `count(DISTINCT user_id) FILTER (WHERE k = 'joined') AS joined,
  count(DISTINCT user_id) FILTER (WHERE k = 'played') AS played,
  count(DISTINCT user_id) FILTER (WHERE k = 'played_real') AS played_real,
  count(DISTINCT user_id) FILTER (WHERE k = 'deposit') AS depositors,
  count(*) FILTER (WHERE k = 'deposit') AS deposits_n,
  COALESCE(sum(cents) FILTER (WHERE k = 'deposit'), 0) AS deposits,
  count(DISTINCT user_id) FILTER (WHERE k = 'withdraw') AS withdrawers,
  count(*) FILTER (WHERE k = 'withdraw') AS withdrawals_n,
  COALESCE(sum(cents) FILTER (WHERE k = 'withdraw'), 0) AS withdrawals`;
const shape = r => ({
  joined: n(r.joined), played: n(r.played), playedReal: n(r.played_real),
  depositors: n(r.depositors), deposits: usd(r.deposits), depositCount: n(r.deposits_n),
  withdrawers: n(r.withdrawers), withdrawals: usd(r.withdrawals), withdrawalCount: n(r.withdrawals_n),
  net: usd(n(r.deposits) - n(r.withdrawals)),
});
const KEYS = ['joined', 'played', 'playedReal', 'depositors', 'deposits', 'withdrawers', 'withdrawals', 'net'];

// ---------- summary: the six numbers, all time and for the range (vs the range before), by day and by week ----------
export async function summary(q, tz, R) {
  const p = [tz, R.from, R.to, R.prevFrom, R.prevTo];
  const { rows: [all] } = await q(`SELECT ${AGG} FROM ${EVENTS} e`, [tz]);
  const { rows: [cur] } = await q(`SELECT ${AGG} FROM ${EVENTS} e WHERE d BETWEEN $2::date AND $3::date`, p.slice(0, 3));
  const { rows: [prev] } = await q(`SELECT ${AGG} FROM ${EVENTS} e WHERE d BETWEEN $2::date AND $3::date`, [tz, R.prevFrom, R.prevTo]);
  const { rows: daily } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d),
      e AS (SELECT * FROM ${EVENTS} x WHERE d BETWEEN $2::date AND $3::date),
      firsts AS (SELECT user_id, min(d) AS d FROM ${EVENTS} x WHERE k = 'deposit' GROUP BY user_id)
    SELECT days.d, ${AGG.replaceAll('user_id', 'e.user_id').replaceAll('(cents)', '(e.cents)')},
      (SELECT count(*) FROM firsts f WHERE f.d = days.d) AS first_deposits
    FROM days LEFT JOIN e ON e.d = days.d GROUP BY days.d ORDER BY days.d DESC`, p.slice(0, 3));
  const { rows: weekly } = await q(`WITH e AS (SELECT *, ${week('d')} AS w FROM ${EVENTS} x WHERE ${week('d')} BETWEEN ${week('$2::date')} AND $3::date),
      weeks AS (SELECT generate_series(${week('$2::date')}, $3::date, '7 days')::date AS w)
    SELECT weeks.w, ${AGG.replaceAll('user_id', 'e.user_id').replaceAll('(cents)', '(e.cents)')}
    FROM weeks LEFT JOIN e ON e.w = weeks.w GROUP BY weeks.w ORDER BY weeks.w DESC`, p.slice(0, 3));
  const c = shape(cur), pv = shape(prev);
  return {
    allTime: shape(all),
    range: c,
    previous: pv,
    change: Object.fromEntries(KEYS.map(k => [k, change(c[k], pv[k])])),
    daily: daily.map(r => ({ d: dstr(r.d), ...shape(r), firstDeposits: n(r.first_deposits) })),
    weekly: weekly.map(r => ({ week: dstr(r.w), ...shape(r) })),
  };
}

// ---------- payments: deposits and withdrawals per payment method ----------
const LABEL = { trc20: 'USDT · TRC20', bep20: 'USDT · BEP20', trx: 'TRX' };
export async function payments(q, tz, R) {
  const p = [tz, R.from, R.to];
  // deposit orders opened in the range: how many got paid, and the money per network
  const { rows: dep } = await q(`SELECT network, count(*) AS orders, count(*) FILTER (WHERE status = 'paid') AS paid,
      count(DISTINCT user_id) FILTER (WHERE status = 'paid') AS users, COALESCE(sum(usd_cents) FILTER (WHERE status = 'paid'), 0) AS cents,
      max(usd_cents) FILTER (WHERE status = 'paid') AS biggest,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM paid_at - created_at)) FILTER (WHERE status = 'paid') AS secs
    FROM crypto_payments WHERE pack = 'deposit' AND ${day('created_at')} BETWEEN $2::date AND $3::date GROUP BY network ORDER BY cents DESC`, p);
  const { rows: wd } = await q(`SELECT network, count(*) AS requests, count(*) FILTER (WHERE status = 'sent') AS sent,
      count(DISTINCT user_id) FILTER (WHERE status = 'sent') AS users,
      COALESCE(sum(amount_cents) FILTER (WHERE status = 'sent'), 0) AS cents, COALESCE(sum(fee_cents) FILTER (WHERE status = 'sent'), 0) AS fees,
      count(*) FILTER (WHERE status IN ('rejected','cancelled')) AS refused, count(*) FILTER (WHERE status IN ('pending','sending','failed','unknown')) AS open,
      COALESCE(sum(amount_cents) FILTER (WHERE status IN ('pending','sending','failed','unknown')), 0) AS open_cents,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - created_at)) FILTER (WHERE status = 'sent') AS secs
    FROM withdrawals WHERE ${day('created_at')} BETWEEN $2::date AND $3::date GROUP BY network ORDER BY cents DESC`, p);
  const { rows: recentDep } = await q(`SELECT c.id, c.user_id, u.first_name, u.username, c.network, c.usd_cents, c.status, c.created_at, c.paid_at
    FROM crypto_payments c JOIN users u ON u.id = c.user_id WHERE c.pack = 'deposit' AND ${day('c.created_at')} BETWEEN $2::date AND $3::date
    ORDER BY c.id DESC LIMIT 30`, p);
  const { rows: recentWd } = await q(`SELECT w.id, w.user_id, u.first_name, u.username, w.network, w.amount_cents, w.fee_cents, w.status, w.created_at, w.sent_at
    FROM withdrawals w JOIN users u ON u.id = w.user_id WHERE ${day('w.created_at')} BETWEEN $2::date AND $3::date ORDER BY w.id DESC LIMIT 30`, p);
  const who = r => ({ id: Number(r.user_id), name: r.first_name, username: r.username });
  return {
    deposits: dep.map(r => ({ network: r.network, label: LABEL[r.network] ?? r.network, orders: n(r.orders), paid: n(r.paid), users: n(r.users),
      total: usd(r.cents), average: n(r.paid) ? usd(r.cents) / n(r.paid) : null, biggest: r.biggest == null ? null : usd(r.biggest),
      paidRate: n(r.orders) ? (n(r.paid) / n(r.orders)) * 100 : null, medianMinutes: r.secs == null ? null : Number(r.secs) / 60 })),
    withdrawals: wd.map(r => ({ network: r.network, label: LABEL[r.network] ?? r.network, requests: n(r.requests), sent: n(r.sent), users: n(r.users),
      total: usd(r.cents), fees: usd(r.fees), average: n(r.sent) ? usd(r.cents) / n(r.sent) : null, refused: n(r.refused), open: n(r.open), openTotal: usd(r.open_cents),
      medianHours: r.secs == null ? null : Number(r.secs) / 3600 })),
    recentDeposits: recentDep.map(r => ({ id: Number(r.id), user: who(r), network: LABEL[r.network] ?? r.network, amount: usd(r.usd_cents), status: r.status, at: r.created_at, paidAt: r.paid_at })),
    recentWithdrawals: recentWd.map(r => ({ id: Number(r.id), user: who(r), network: LABEL[r.network] ?? r.network, amount: usd(r.amount_cents), fee: usd(r.fee_cents),
      status: r.status, at: r.created_at, sentAt: r.sent_at })),
  };
}

// ---------- players: how much people play and how long they stay ----------
// Lifetime = first activity to last activity (rounds and tracked events), in days. Rounds per player counts players
// who played at least one round in the range.
const ACT = `(SELECT user_id, created_at FROM games UNION ALL
  SELECT user_id, created_at FROM events WHERE type NOT IN ('campaign_received','campaign_clicked'))`;
export async function players(q, tz, R, { sort = 'rounds' } = {}) {
  const p = [tz, R.from, R.to];
  const { rows: [s] } = await q(`WITH r AS (SELECT user_id, count(*) AS rounds, count(*) FILTER (WHERE NOT (coin_era OR demo)) AS real_rounds,
        count(DISTINCT ${day('created_at')}) AS days
      FROM games WHERE ${day('created_at')} BETWEEN $2::date AND $3::date GROUP BY user_id)
    SELECT count(*) AS players, avg(rounds) AS avg_rounds, percentile_cont(0.5) WITHIN GROUP (ORDER BY rounds) AS median_rounds,
      avg(real_rounds) FILTER (WHERE real_rounds > 0) AS avg_real_rounds, avg(days) AS avg_days, sum(rounds) AS rounds,
      count(*) FILTER (WHERE rounds = 1) AS b1, count(*) FILTER (WHERE rounds BETWEEN 2 AND 5) AS b2,
      count(*) FILTER (WHERE rounds BETWEEN 6 AND 20) AS b3, count(*) FILTER (WHERE rounds BETWEEN 21 AND 100) AS b4, count(*) FILTER (WHERE rounds > 100) AS b5
    FROM r`, p);
  // lifetime of everyone who has ever been active (all time): first to last activity
  const { rows: [life] } = await q(`WITH a AS (SELECT user_id, min(created_at) AS first, max(created_at) AS last FROM ${ACT} x GROUP BY user_id)
    SELECT count(*) AS users, avg(extract(epoch FROM last - first)) / 86400 AS avg_days,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM last - first)) / 86400 AS median_days,
      count(*) FILTER (WHERE last - first < interval '1 day') AS one_day, count(*) FILTER (WHERE last > now() - interval '7 days') AS active_week FROM a`);
  const order = { rounds: 'rounds DESC', days: 'days DESC, rounds DESC', deposited: 'deposited DESC, rounds DESC', lifetime: 'lifetime DESC NULLS LAST', last: 'last DESC NULLS LAST' }[sort] ?? 'rounds DESC';
  const { rows: top } = await q(`WITH r AS (SELECT user_id, count(*) AS rounds, count(*) FILTER (WHERE NOT (coin_era OR demo)) AS real_rounds,
        count(DISTINCT ${day('created_at')}) AS days FROM games WHERE ${day('created_at')} BETWEEN $2::date AND $3::date GROUP BY user_id)
    SELECT u.id, u.first_name, u.username, u.created_at, r.rounds, r.real_rounds, r.days,
      (SELECT min(created_at) FROM ${ACT} a WHERE a.user_id = u.id) AS first, (SELECT max(created_at) FROM ${ACT} a WHERE a.user_id = u.id) AS last,
      extract(epoch FROM (SELECT max(created_at) - min(created_at) FROM ${ACT} a WHERE a.user_id = u.id)) / 86400 AS lifetime,
      (SELECT COALESCE(sum(amount), 0) FROM ledger l WHERE l.user_id = u.id AND l.kind = 'deposit') AS deposited,
      (SELECT COALESCE(sum(amount_cents), 0) FROM withdrawals w WHERE w.user_id = u.id AND w.status = 'sent') AS withdrawn
    FROM r JOIN users u ON u.id = r.user_id ORDER BY ${order} LIMIT 50`, p);
  return {
    players: n(s.players), rounds: n(s.rounds),
    avgRounds: s.avg_rounds == null ? null : Number(s.avg_rounds), medianRounds: s.median_rounds == null ? null : Number(s.median_rounds),
    avgRealRounds: s.avg_real_rounds == null ? null : Number(s.avg_real_rounds), avgDays: s.avg_days == null ? null : Number(s.avg_days),
    buckets: [['1 round', s.b1], ['2–5 rounds', s.b2], ['6–20 rounds', s.b3], ['21–100 rounds', s.b4], ['100+ rounds', s.b5]].map(([label, v]) => ({ label, value: n(v) })),
    lifetime: { users: n(life.users), avgDays: life.avg_days == null ? null : Number(life.avg_days), medianDays: life.median_days == null ? null : Number(life.median_days),
      oneDay: n(life.one_day), activeWeek: n(life.active_week) },
    top: top.map(r => ({ id: Number(r.id), name: r.first_name, username: r.username, joined: r.created_at, rounds: n(r.rounds), realRounds: n(r.real_rounds), days: n(r.days),
      first: r.first, last: r.last, lifetimeDays: r.lifetime == null ? null : Number(r.lifetime), deposited: usd(r.deposited), withdrawn: usd(r.withdrawn) })),
  };
}

// ---------- CSV of the daily (or weekly) numbers ----------
export function csv(s, by = 'day') {
  const rows = by === 'week' ? s.weekly : s.daily;
  const head = [by === 'week' ? 'week_starting' : 'date', 'joined', 'played', 'played_real_money', 'depositors', 'deposits_usd', 'deposit_count',
    'withdrawers', 'withdrawals_usd', 'withdrawal_count', 'net_usd', ...(by === 'week' ? [] : ['first_deposits'])];
  const line = r => [by === 'week' ? r.week : r.d, r.joined, r.played, r.playedReal, r.depositors, r.deposits.toFixed(2), r.depositCount,
    r.withdrawers, r.withdrawals.toFixed(2), r.withdrawalCount, r.net.toFixed(2), ...(by === 'week' ? [] : [r.firstDeposits])].join(',');
  return [head.join(','), ...rows.map(line)].join('\n') + '\n';
}

// ---------- weekly Telegram report to the owners and admins ----------
// Sent once per week, on Saturday from 09:00 dashboard time, for the week that just ended (Saturday–Friday).
const ymd = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (s, k) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const money = v => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const arrow = (a, b) => { const c = change(a, b); return c == null ? '' : ` (${c >= 0 ? '▲' : '▼'}${Math.abs(c).toFixed(0)}%)`; };

export function weeklyText(s, from, to) {
  const c = s.range, p = s.previous;
  return [
    `📊 Plus Games · weekly report`, `${from} → ${to}`, '',
    `👤 Joined the bot: ${c.joined}${arrow(c.joined, p.joined)}`,
    `🎮 Played at least one round: ${c.played}${arrow(c.played, p.played)}  (real money: ${c.playedReal})`,
    `💵 Deposited: ${c.depositors} players · ${money(c.deposits)}${arrow(c.deposits, p.deposits)}`,
    `🏧 Withdrew: ${c.withdrawers} players · ${money(c.withdrawals)}${arrow(c.withdrawals, p.withdrawals)}`,
    `➕ Deposits − withdrawals: ${money(c.net)}`, '',
    `All time: ${s.allTime.joined} joined · ${s.allTime.played} played · ${s.allTime.depositors} deposited (${money(s.allTime.deposits)}) · ${s.allTime.withdrawers} withdrew (${money(s.allTime.withdrawals)})`,
    `Change is vs the week before.`,
  ].join('\n');
}

// the last full Saturday–Friday week before the given local date
export function lastWeek(local) {
  const back = (new Date(`${local}T12:00:00Z`).getUTCDay() + 1) % 7; // days since the latest Saturday
  const from = addDays(local, -back - 7);
  return { from, to: addDays(from, 6) };
}

export async function weeklyDue(db, tz, now = new Date()) {
  const local = ymd(now, tz);
  const dow = new Date(`${local}T12:00:00Z`).getUTCDay(); // 6 = Saturday
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now));
  if (dow !== 6 || hour < 9) return null;
  const { from, to } = lastWeek(local);
  // claim the week first, so two cron runs never both send it
  const { rows } = await db.query(`INSERT INTO settings (key, value) VALUES ('weekly_report_week', to_jsonb($1::text))
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE settings.value IS DISTINCT FROM EXCLUDED.value RETURNING 1`, [from]);
  return rows.length ? { from, to } : null;
}

export async function sendWeekly(db, tz, { from, to }) {
  const R = { from, to, prevFrom: addDays(from, -7), prevTo: addDays(from, -1) };
  const s = await summary(db.query, tz, R);
  const text = weeklyText(s, from, to);
  const { rows } = await db.query(`SELECT telegram_id FROM admins WHERE active AND role IN ('owner','admin')`);
  const ids = [...new Set([...envOwners(), ...rows.map(r => Number(r.telegram_id))])].filter(id => id > 0); // web-only admins have no Telegram
  let sent = 0;
  for (const chat_id of ids) {
    const r = await tgSend('sendMessage', { chat_id, text }).catch(() => null);
    if (r?.ok) sent++;
  }
  return { week: from, sent, to: ids.length };
}
