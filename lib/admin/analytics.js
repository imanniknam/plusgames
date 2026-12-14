// Dashboard analytics, all computed from real rows.
//
// Definitions (the dashboard shows them next to the numbers):
// - A player is "active" on a day when they played a round or a tracked event was recorded for them that day
//   (app opened, game opened, wallet viewed, ...), in the dashboard timezone. Rounds go back to the first round ever;
//   other events only exist from settings.tracking_started on, so earlier activity is rounds only.
// - DAU = active players on one calendar day; WAU = in the 7 days ending that day; MAU = in the 30 days ending that day.
// - Retention: for players who registered on day 0, Dn = share active on day n. A player counts only once day n is over.
// - Money is real US dollars. Coin-era rounds (games.coin_era) and free demo rounds (games.demo) count as activity, never as money.
import { CENTS, HttpError } from '../core.js';

const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const ymd = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1;
export const today = tz => ymd(new Date(), tz);

// from/to as local calendar dates (inclusive). Default: the last `days` days. At most 366 days.
export function parseRange({ from, to } = {}, tz, days = 30) {
  const t = isDate(to) ? to : today(tz);
  const f = isDate(from) ? from : addDays(t, -(days - 1));
  if (f > t) throw new HttpError(400, 'The start date is after the end date');
  if (span(f, t) > 366) throw new HttpError(400, 'Pick a range of at most a year');
  return { from: f, to: t, days: span(f, t), prevFrom: addDays(f, -span(f, t)), prevTo: addDays(f, -1) };
}

// every activity row: rounds (all eras) and tracked events
const ACT = `(SELECT user_id, created_at FROM games UNION ALL
  SELECT user_id, created_at FROM events WHERE type NOT IN ('campaign_received','campaign_clicked'))`;
const day = (col, tzp) => `(${col} AT TIME ZONE ${tzp})::date`;
const n = v => Number(v ?? 0);
const usd = v => n(v) / CENTS;
const pct = (a, b) => (n(b) > 0 ? ((n(a) - n(b)) / n(b)) * 100 : null); // null = no meaningful % change

export async function trackingStarted(q) {
  const { rows: [r] } = await q(`SELECT value FROM settings WHERE key='tracking_started'`);
  return r ? new Date(r.value).toISOString() : null;
}

// ---------- overview ----------
export async function overview(q, tz) {
  const t = today(tz);
  const p = [tz, t];
  const active = (fromOffset, toOffset) => `(SELECT count(DISTINCT user_id) FROM ${ACT} a
    WHERE ${day('a.created_at', '$1')} BETWEEN $2::date - ${fromOffset} AND $2::date - ${toOffset})`;
  const { rows: [r] } = await q(`SELECT
      (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM users WHERE created_at < ($2::date - 29)::timestamp AT TIME ZONE $1) AS users_30_ago,
      ${active(0, 0)} AS dau, ${active(1, 1)} AS dau_prev,
      ${active(6, 0)} AS wau, ${active(13, 7)} AS wau_prev,
      ${active(29, 0)} AS mau, ${active(59, 30)} AS mau_prev,
      (SELECT count(*) FROM users WHERE ${day('created_at', '$1')} = $2::date) AS new_today,
      (SELECT count(*) FROM users WHERE ${day('created_at', '$1')} = $2::date - 1) AS new_yesterday,
      (SELECT count(*) FROM games) AS rounds,
      (SELECT count(*) FROM games WHERE ${day('created_at', '$1')} > $2::date - 30) AS rounds_30,
      (SELECT count(*) FROM games WHERE ${day('created_at', '$1')} BETWEEN $2::date - 59 AND $2::date - 30) AS rounds_30_prev,
      (SELECT COALESCE(sum(balance), 0) FROM users) AS cash, (SELECT COALESCE(sum(bonus), 0) FROM users) AS bonus,
      (SELECT COALESCE(sum(amount_cents), 0) FROM withdrawals WHERE status IN ('pending','sending','failed','unknown')) AS held`, p);
  // returning rate: of the players active in a 30-day window, the share who had been active before that window
  const returning = async (fromOffset, toOffset) => {
    const { rows: [x] } = await q(`WITH a AS (SELECT user_id, ${day('created_at', '$1')} AS d FROM ${ACT} s),
      cur AS (SELECT DISTINCT user_id FROM a WHERE d BETWEEN $2::date - ${fromOffset} AND $2::date - ${toOffset})
      SELECT count(*) AS active, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM a WHERE a.user_id = cur.user_id AND a.d < $2::date - ${fromOffset})) AS returning FROM cur`, p);
    return n(x.active) ? (n(x.returning) / n(x.active)) * 100 : null;
  };
  const [ret, retPrev] = [await returning(29, 0), await returning(59, 30)];
  const spark = (await q(`WITH days AS (SELECT generate_series($2::date - 13, $2::date, '1 day')::date AS d)
    SELECT d, (SELECT count(DISTINCT user_id) FROM ${ACT} a WHERE ${day('a.created_at', '$1')} = d) AS dau,
      (SELECT count(*) FROM users WHERE ${day('created_at', '$1')} = d) AS new,
      (SELECT count(*) FROM games WHERE ${day('created_at', '$1')} = d) AS rounds FROM days ORDER BY d`, p)).rows;
  const s = k => spark.map(x => n(x[k]));
  return {
    today: t,
    kpis: [
      { id: 'users', label: 'Registered users', value: n(r.users), change: pct(r.users, r.users_30_ago), vs: 'vs 30 days ago', spark: null },
      { id: 'dau', label: 'Daily active users', value: n(r.dau), change: pct(r.dau, r.dau_prev), vs: 'vs yesterday', spark: s('dau') },
      { id: 'wau', label: 'Weekly active users', value: n(r.wau), change: pct(r.wau, r.wau_prev), vs: 'vs previous 7 days', spark: null },
      { id: 'mau', label: 'Monthly active users', value: n(r.mau), change: pct(r.mau, r.mau_prev), vs: 'vs previous 30 days', spark: null },
      { id: 'new', label: 'New users today', value: n(r.new_today), change: pct(r.new_today, r.new_yesterday), vs: 'vs yesterday', spark: s('new') },
      { id: 'rounds', label: 'Rounds played', value: n(r.rounds), change: pct(r.rounds_30, r.rounds_30_prev), vs: 'last 30 days vs previous 30', spark: s('rounds') },
      { id: 'money', label: 'Player money held', value: usd(n(r.cash) + n(r.bonus)), money: true, change: null,
        vs: `${'$'}${(usd(r.cash)).toFixed(2)} cash · $${usd(r.bonus).toFixed(2)} bonus`, spark: null },
      { id: 'returning', label: 'Returning user rate', value: ret, percent: true, change: ret != null && retPrev != null ? ret - retPrev : null, points: true,
        vs: 'last 30 days vs previous 30', spark: null },
    ],
    held: usd(r.held),
    trackingStarted: await trackingStarted(q),
  };
}

// ---------- charts ----------
export async function growth(q, tz, R) {
  const { rows } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d),
      reg AS (SELECT ${day('created_at', '$1')} AS d, count(*) AS c FROM users GROUP BY 1)
    SELECT days.d, COALESCE(reg.c, 0) AS new,
      (SELECT count(*) FROM users WHERE ${day('created_at', '$1')} <= days.d) AS total
    FROM days LEFT JOIN reg ON reg.d = days.d ORDER BY days.d`, [tz, R.from, R.to]);
  return rows.map(r => ({ d: r.d instanceof Date ? r.d.toISOString().slice(0, 10) : String(r.d).slice(0, 10), new: n(r.new), total: n(r.total) }));
}
const dstr = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

export async function activity(q, tz, R) {
  const { rows } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d),
      act AS (SELECT DISTINCT user_id, ${day('created_at', '$1')} AS d FROM ${ACT} s WHERE created_at >= ($2::date - 30)::timestamp AT TIME ZONE $1)
    SELECT days.d,
      count(DISTINCT act.user_id) FILTER (WHERE act.d = days.d) AS dau,
      count(DISTINCT act.user_id) FILTER (WHERE act.d > days.d - 7) AS wau,
      count(DISTINCT act.user_id) AS mau
    FROM days LEFT JOIN act ON act.d > days.d - 30 AND act.d <= days.d GROUP BY days.d ORDER BY days.d`, [tz, R.from, R.to]);
  const { rows: [b] } = await q(`WITH last AS (SELECT u.id, (SELECT max(created_at) FROM ${ACT} a WHERE a.user_id = u.id) AS at FROM users u)
    SELECT count(*) FILTER (WHERE at > now() - interval '7 days') AS week,
      count(*) FILTER (WHERE at <= now() - interval '7 days' AND at > now() - interval '30 days') AS month,
      count(*) FILTER (WHERE at <= now() - interval '30 days') AS inactive,
      count(*) FILTER (WHERE at IS NULL) AS never FROM last`);
  return {
    series: rows.map(r => ({ d: dstr(r.d), dau: n(r.dau), wau: n(r.wau), mau: n(r.mau) })),
    split: [
      { label: 'Active in the last 7 days', value: n(b.week) },
      { label: 'Active 8 to 30 days ago', value: n(b.month) },
      { label: 'Inactive for 30+ days', value: n(b.inactive) },
      { label: 'Never active', value: n(b.never) },
    ],
  };
}

export async function gamesSummary(q, tz, R, enabled) {
  const p = [tz, R.from, R.to];
  const inRange = `${day('g.created_at', '$1')} BETWEEN $2::date AND $3::date`;
  const { rows } = await q(`SELECT g.game, count(*) AS rounds, count(DISTINCT g.user_id) AS players,
      count(*) FILTER (WHERE g.status = 'cashed') AS wins,
      avg(extract(epoch FROM g.ended_at - g.created_at)) FILTER (WHERE g.ended_at IS NOT NULL) AS secs,
      COALESCE(sum(g.bet) FILTER (WHERE NOT (g.coin_era OR g.demo)), 0) AS wagered, COALESCE(sum(g.payout) FILTER (WHERE NOT (g.coin_era OR g.demo) AND g.status <> 'active'), 0) AS paid,
      (SELECT count(*) FROM (SELECT x.user_id FROM games x WHERE x.game = g.game AND ${inRange.replaceAll('g.', 'x.')}
         GROUP BY x.user_id HAVING count(DISTINCT ${day('x.created_at', '$1')}) > 1) r) AS returning
    FROM games g WHERE ${inRange} GROUP BY g.game`, p);
  const { rows: [a] } = await q(`SELECT count(DISTINCT user_id) AS c FROM ${ACT} s WHERE ${day('created_at', '$1')} BETWEEN $2::date AND $3::date`, p);
  const { rows: trend } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d)
    SELECT days.d, g.game, count(g.id) AS rounds FROM days LEFT JOIN games g ON ${day('g.created_at', '$1')} = days.d
    GROUP BY days.d, g.game ORDER BY days.d`, p);
  const ids = [...new Set([...enabled, ...rows.map(r => r.game)])];
  const games = ids.map(id => {
    const r = rows.find(x => x.game === id) ?? {};
    const wag = usd(r.wagered), paid = usd(r.paid);
    return {
      id, enabled: enabled.includes(id), rounds: n(r.rounds), players: n(r.players),
      perPlayer: n(r.players) ? n(r.rounds) / n(r.players) : null,
      avgSeconds: r.secs == null ? null : Number(r.secs),
      winRate: n(r.rounds) ? (n(r.wins) / n(r.rounds)) * 100 : null,
      reach: n(a.c) ? (n(r.players) / n(a.c)) * 100 : null,
      returning: n(r.returning), wagered: wag, paid, rtp: wag > 0 ? (paid / wag) * 100 : null,
    };
  }).sort((x, y) => y.rounds - x.rounds).map((g, i) => ({ ...g, rank: i + 1 }));
  const days = [...new Set(trend.map(t => dstr(t.d)))];
  return {
    activePlayers: n(a.c), games,
    trend: days.map(d => ({ d, ...Object.fromEntries(ids.map(id => [id, n(trend.find(t => dstr(t.d) === d && t.game === id)?.rounds)])) })),
  };
}

export async function gameDetail(q, tz, R, game) {
  const p = [tz, R.from, R.to, game];
  const where = `g.game = $4 AND ${day('g.created_at', '$1')} BETWEEN $2::date AND $3::date`;
  const { rows: series } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d)
    SELECT days.d, count(g.id) AS rounds, count(DISTINCT g.user_id) AS players FROM days
    LEFT JOIN games g ON g.game = $4 AND ${day('g.created_at', '$1')} = days.d GROUP BY days.d ORDER BY days.d`, p);
  const { rows: outcomes } = await q(`SELECT CASE WHEN g.status = 'active' THEN 'In play' WHEN g.status = 'busted' THEN 'Lost'
      WHEN g.mult_x100 = 100 THEN 'Refunded' ELSE 'Won' END AS label, count(*) AS value FROM games g WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, p);
  const { rows: mult } = await q(`SELECT round(avg(g.mult_x100) / 100.0, 2) AS avg, max(g.mult_x100) / 100.0 AS best
    FROM games g WHERE ${where} AND g.status = 'cashed' AND g.mult_x100 > 100`, p);
  const { rows: players } = await q(`SELECT u.id, u.first_name, u.username, count(*) AS rounds,
      count(DISTINCT ${day('g.created_at', '$1')}) AS days, COALESCE(sum(g.bet) FILTER (WHERE NOT (g.coin_era OR g.demo)), 0) AS wagered,
      COALESCE(sum(g.payout - g.bet) FILTER (WHERE NOT (g.coin_era OR g.demo) AND g.status <> 'active'), 0) AS net
    FROM games g JOIN users u ON u.id = g.user_id WHERE ${where} GROUP BY u.id ORDER BY rounds DESC LIMIT 10`, p);
  const { rows: recent } = await q(`SELECT g.id, g.user_id, u.first_name, g.status, g.bet, g.payout, g.mult_x100, (g.coin_era OR g.demo) AS coin_era, g.created_at,
      CASE WHEN g.game = 'mines' THEN array_length(g.mines, 1) END AS bombs
    FROM games g JOIN users u ON u.id = g.user_id WHERE g.game = $1 ORDER BY g.id DESC LIMIT 15`, [game]);
  const extra = game === 'mines' ? (await q(`SELECT array_length(g.mines, 1) AS label, count(*) AS value FROM games g
    WHERE ${where} AND g.mines IS NOT NULL GROUP BY 1 ORDER BY 1`, p)).rows.map(r => ({ label: `${r.label} bombs`, value: n(r.value) })) : null;
  return {
    series: series.map(r => ({ d: dstr(r.d), rounds: n(r.rounds), players: n(r.players) })),
    outcomes: outcomes.map(r => ({ label: r.label, value: n(r.value) })),
    multiplier: { avg: mult[0]?.avg == null ? null : Number(mult[0].avg), best: mult[0]?.best == null ? null : Number(mult[0].best) },
    players: players.map(r => ({ id: Number(r.id), name: r.first_name, username: r.username, rounds: n(r.rounds), days: n(r.days), wagered: usd(r.wagered), net: usd(r.net) })),
    recent: recent.map(r => ({ id: Number(r.id), user: Number(r.user_id), name: r.first_name, status: r.status, bet: r.coin_era ? null : usd(r.bet),
      payout: r.coin_era ? null : usd(r.payout), mult: r.mult_x100 / 100, coinEra: r.coin_era, bombs: r.bombs, at: r.created_at })),
    bombs: extra,
  };
}

// ---------- retention ----------
export async function retention(q, tz, R) {
  const t = today(tz);
  const p = [tz, R.from, R.to, t];
  const { rows: [d] } = await q(`WITH c AS (SELECT id, ${day('created_at', '$1')} AS d0 FROM users WHERE ${day('created_at', '$1')} BETWEEN $2::date AND $3::date),
      a AS (SELECT DISTINCT user_id, ${day('created_at', '$1')} AS d FROM ${ACT} s)
    SELECT count(*) AS cohort,
      ${[1, 7, 30].map(k => `count(*) FILTER (WHERE d0 + ${k} < $4::date) AS e${k},
      count(*) FILTER (WHERE d0 + ${k} < $4::date AND EXISTS (SELECT 1 FROM a WHERE a.user_id = c.id AND a.d = c.d0 + ${k})) AS r${k}`).join(',')}
    FROM c`, p);
  const rate = k => (n(d[`e${k}`]) ? (n(d[`r${k}`]) / n(d[`e${k}`])) * 100 : null);
  // weekly cohorts: share of each registration week active in each later week (only weeks that are over)
  const { rows: cohorts } = await q(`WITH c AS (SELECT id, date_trunc('week', (created_at AT TIME ZONE $1))::date AS w FROM users
        WHERE ${day('created_at', '$1')} BETWEEN $2::date AND $3::date),
      a AS (SELECT DISTINCT user_id, date_trunc('week', (created_at AT TIME ZONE $1))::date AS w FROM ${ACT} s)
    SELECT c.w, count(DISTINCT c.id) AS size,
      ${[1, 2, 3, 4].map(k => `CASE WHEN c.w + ${7 * (k + 1)} <= $4::date THEN count(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM a WHERE a.user_id = c.id AND a.w = c.w + ${7 * k})) END AS w${k}`).join(',')}
    FROM c GROUP BY c.w ORDER BY c.w`, p);
  return {
    cohort: n(d.cohort),
    days: [1, 7, 30].map(k => ({ day: k, rate: rate(k), eligible: n(d[`e${k}`]), returned: n(d[`r${k}`]) })),
    cohorts: cohorts.map(r => ({ week: dstr(r.w), size: n(r.size), weeks: [1, 2, 3, 4].map(k => (r[`w${k}`] == null ? null : (n(r[`w${k}`]) / n(r.size)) * 100)) })),
  };
}

// ---------- funnel ----------
// Players who registered in the range, each stage a subset of the one before.
export async function funnel(q, tz, R, game = null) {
  const p = [tz, R.from, R.to, game];
  const firstRound = `(SELECT min(g.created_at) FROM games g WHERE g.user_id = c.id AND ($4::text IS NULL OR g.game = $4))`;
  const { rows: [r] } = await q(`WITH c AS (SELECT id, created_at, ${day('created_at', '$1')} AS d0 FROM users
        WHERE ${day('created_at', '$1')} BETWEEN $2::date AND $3::date),
      f AS (SELECT c.*, ${firstRound} AS first_at,
        (SELECT min(${day('a.created_at', '$1')}) FROM ${ACT} a WHERE a.user_id = c.id AND ${day('a.created_at', '$1')} > c.d0) AS second_day,
        EXISTS (SELECT 1 FROM ${ACT} a WHERE a.user_id = c.id AND ${day('a.created_at', '$1')} >= c.d0 + 7) AS returned,
        (SELECT min(l.created_at) FROM ledger l WHERE l.user_id = c.id AND l.kind = 'deposit') AS deposit_at,
        EXISTS (SELECT 1 FROM events e WHERE e.user_id = c.id AND e.type = 'bot_started') AS bot FROM c)
    SELECT count(*) AS registered,
      count(*) FILTER (WHERE bot) AS bot_started,
      count(*) FILTER (WHERE first_at IS NOT NULL) AS played,
      count(*) FILTER (WHERE first_at IS NOT NULL AND second_day IS NOT NULL) AS second,
      count(*) FILTER (WHERE first_at IS NOT NULL AND second_day IS NOT NULL AND returned) AS returning,
      count(*) FILTER (WHERE first_at IS NOT NULL AND second_day IS NOT NULL AND returned AND deposit_at IS NOT NULL) AS deposited,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_at - created_at)) FILTER (WHERE first_at IS NOT NULL) AS to_first,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY (second_day - d0)) FILTER (WHERE second_day IS NOT NULL) AS to_second,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM deposit_at - created_at)) FILTER (WHERE deposit_at IS NOT NULL) AS to_deposit
    FROM f`, p);
  const stages = [
    ['Registered', r.registered, null],
    [game ? 'Played a first round of this game' : 'Played a first round', r.played, r.to_first == null ? null : `median ${Math.round(Number(r.to_first) / 60)} min after joining`],
    ['Active again on a later day', r.second, r.to_second == null ? null : `median ${Number(r.to_second)} days after joining`],
    ['Came back 7+ days after joining', r.returning, null],
    ['Deposited', r.deposited, r.to_deposit == null ? null : `median ${(Number(r.to_deposit) / 3600).toFixed(1)} h after joining (all depositors)`],
  ];
  return {
    botStarted: n(r.bot_started),
    stages: stages.map(([label, v, time], i) => {
      const prev = i ? n(stages[i - 1][1]) : null;
      return { label, users: n(v), conversion: i === 0 ? 100 : prev ? (n(v) / prev) * 100 : null, dropOff: i === 0 || !prev ? null : ((prev - n(v)) / prev) * 100, time };
    }),
  };
}

// ---------- money ----------
export async function money(q, tz, R) {
  const p = [tz, R.from, R.to];
  const { rows } = await q(`WITH days AS (SELECT generate_series($2::date, $3::date, '1 day')::date AS d),
      l AS (SELECT ${day('created_at', '$1')} AS d, kind, wallet, amount FROM ledger WHERE created_at >= $2::date::timestamp AT TIME ZONE $1),
      g AS (SELECT ${day('created_at', '$1')} AS d, bet, payout, status FROM games WHERE NOT (coin_era OR demo) AND created_at >= $2::date::timestamp AT TIME ZONE $1),
      w AS (SELECT ${day('sent_at', '$1')} AS d, amount_cents, fee_cents FROM withdrawals WHERE status = 'sent' AND sent_at >= $2::date::timestamp AT TIME ZONE $1)
    SELECT days.d,
      (SELECT COALESCE(sum(amount), 0) FROM l WHERE l.d = days.d AND kind = 'deposit') AS deposits,
      (SELECT COALESCE(sum(amount_cents), 0) FROM w WHERE w.d = days.d) AS withdrawn,
      (SELECT COALESCE(sum(bet), 0) FROM g WHERE g.d = days.d) AS wagered,
      (SELECT COALESCE(sum(payout), 0) FROM g WHERE g.d = days.d AND status <> 'active') AS paid,
      (SELECT COALESCE(sum(amount), 0) FROM l WHERE l.d = days.d AND kind = 'bonus_grant') AS bonus_granted,
      (SELECT COALESCE(sum(amount), 0) FROM l WHERE l.d = days.d AND kind = 'bonus_convert' AND wallet = 'cash') AS bonus_converted,
      (SELECT COALESCE(sum(amount), 0) FROM l WHERE l.d = days.d AND kind IN ('admin_grant','admin_deduct') AND wallet = 'cash') AS admin_cash
    FROM days ORDER BY days.d`, p);
  const series = rows.map(r => ({
    d: dstr(r.d), deposits: usd(r.deposits), withdrawn: usd(r.withdrawn), wagered: usd(r.wagered), paid: usd(r.paid),
    ggr: usd(n(r.wagered) - n(r.paid)), bonusGranted: usd(r.bonus_granted), bonusConverted: usd(r.bonus_converted), adminCash: usd(r.admin_cash),
  }));
  const sum = k => series.reduce((a, x) => a + x[k], 0);
  const { rows: [h] } = await q(`SELECT COALESCE(sum(balance), 0) AS cash, COALESCE(sum(bonus), 0) AS bonus,
      (SELECT COALESCE(sum(amount_cents), 0) FROM withdrawals WHERE status IN ('pending','sending','failed','unknown')) AS held FROM users`);
  return {
    series,
    totals: Object.fromEntries(['deposits', 'withdrawn', 'wagered', 'paid', 'ggr', 'bonusGranted', 'bonusConverted', 'adminCash'].map(k => [k, sum(k)])),
    now: { cash: usd(h.cash), bonus: usd(h.bonus), held: usd(h.held) },
  };
}
