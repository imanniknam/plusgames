// One filter language for the user table, campaigns and bulk rewards, turned into SQL over `users u`.
// Every value is validated and passed as a parameter; nothing from the request is pasted into SQL.
import { CENTS, HttpError } from '../core.js';

// When a player was last active: the app opened (users.last_seen_at), a round played, or any tracked event.
export const LAST_ACTIVE = `GREATEST(u.last_seen_at,
  (SELECT max(g.created_at) FROM games g WHERE g.user_id = u.id),
  (SELECT max(e.created_at) FROM events e WHERE e.user_id = u.id AND e.type NOT IN ('campaign_received')))`;

const GAMES = ['mines', 'penalty', 'hilo', 'crash', 'roulette', 'poop'];
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const days = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 3650) throw new HttpError(400, `${name} must be a whole number of days from 1 to 3650`);
  return n;
};
const dollars = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e7) throw new HttpError(400, `${name} must be a dollar amount`);
  return Math.round(n * CENTS);
};
const blank = v => v === undefined || v === null || v === '';

// Normalise a filter object coming from the browser (query string or JSON). Unknown keys are dropped.
export function parseAudience(f = {}) {
  const out = {};
  if (!blank(f.q)) { if (typeof f.q !== 'string' || f.q.length > 64) throw new HttpError(400, 'Search is too long'); out.q = f.q.trim(); }
  for (const k of ['registeredFrom', 'registeredTo']) if (!blank(f[k])) { if (!isDate(f[k])) throw new HttpError(400, 'Dates must look like 2026-12-31'); out[k] = f[k]; }
  for (const k of ['activeWithinDays', 'inactiveForDays', 'newWithinDays']) if (!blank(f[k])) out[k] = days(f[k], k);
  for (const k of ['balanceMin', 'balanceMax']) if (!blank(f[k])) out[k] = dollars(f[k], k);
  if (!blank(f.playedGame)) { if (!GAMES.includes(f.playedGame)) throw new HttpError(400, 'Unknown game'); out.playedGame = f.playedGame; }
  if (f.neverPlayed === true || f.neverPlayed === 'true' || f.neverPlayed === '1') out.neverPlayed = true;
  if (!blank(f.lang)) { if (!['en', 'fa', 'none'].includes(f.lang)) throw new HttpError(400, 'Unknown language'); out.lang = f.lang; }
  if (!blank(f.status)) { if (!['active', 'restricted'].includes(f.status)) throw new HttpError(400, 'Unknown status'); out.status = f.status; }
  if (!blank(f.deposited)) out.deposited = f.deposited === true || f.deposited === 'true' || f.deposited === '1';
  return out;
}

// SQL condition for a parsed filter. `p` is the parameter array to append to; `tz` the dashboard timezone.
export function audienceSql(f, p, tz) {
  const w = ['true'];
  const add = v => { p.push(v); return `$${p.length}`; };
  if (f.q) {
    const like = add(`%${f.q.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`);
    w.push(`(u.id::text = ${add(f.q.replace(/^@/, ''))} OR lower(coalesce(u.username,'')) LIKE ${like} OR lower(coalesce(u.first_name,'')) LIKE ${like})`);
  }
  const tzp = (f.registeredFrom || f.registeredTo) ? add(tz) : null;
  if (f.registeredFrom) w.push(`u.created_at >= (${add(f.registeredFrom)}::date::timestamp AT TIME ZONE ${tzp})`);
  if (f.registeredTo) w.push(`u.created_at < ((${add(f.registeredTo)}::date + 1)::timestamp AT TIME ZONE ${tzp})`);
  if (f.newWithinDays) w.push(`u.created_at > now() - make_interval(days => ${add(f.newWithinDays)})`);
  if (f.activeWithinDays) w.push(`${LAST_ACTIVE} > now() - make_interval(days => ${add(f.activeWithinDays)})`);
  if (f.inactiveForDays) w.push(`COALESCE(${LAST_ACTIVE}, u.created_at) <= now() - make_interval(days => ${add(f.inactiveForDays)})`);
  if (f.balanceMin !== undefined) w.push(`u.balance + u.bonus >= ${add(f.balanceMin)}`);
  if (f.balanceMax !== undefined) w.push(`u.balance + u.bonus <= ${add(f.balanceMax)}`);
  if (f.playedGame) w.push(`EXISTS (SELECT 1 FROM games g WHERE g.user_id = u.id AND g.game = ${add(f.playedGame)})`);
  if (f.neverPlayed) w.push(`NOT EXISTS (SELECT 1 FROM games g WHERE g.user_id = u.id)`);
  if (f.lang === 'none') w.push('u.lang IS NULL'); else if (f.lang) w.push(`u.lang = ${add(f.lang)}`);
  if (f.status) w.push(`u.status = ${add(f.status)}`);
  if (f.deposited !== undefined) w.push(`${f.deposited ? '' : 'NOT '}EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = u.id AND l.kind = 'deposit')`);
  return w.join(' AND ');
}

// Campaigns and bulk rewards never go to restricted accounts; campaigns also skip people who blocked the bot.
export async function audienceIds(q, f, tz, { forMessages = false } = {}) {
  const p = [];
  const extra = `u.status = 'active'${forMessages ? ' AND u.bot_blocked_at IS NULL' : ''}`;
  const { rows } = await q(`SELECT u.id FROM users u WHERE ${audienceSql(f, p, tz)} AND ${extra} ORDER BY u.id LIMIT 200000`, p);
  return rows.map(r => Number(r.id));
}
