// Admin sign-in, sessions and roles.
//
// Sign-in goes through the bot: an admin sends /admin, the bot answers with a one-time link (10 minutes, one use).
// Opening it trades the link for a session cookie (HttpOnly, SameSite=Strict, Secure on https). Every state-changing
// call also needs the session's CSRF token in the X-CSRF header. Only hashes of tokens are stored.
// Owners come from ADMIN_IDS (always owner, cannot be removed from the dashboard) or from the admins table.
import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from '../core.js';

export const ROLES = ['owner', 'admin', 'analyst'];
export const PERMS = {
  'analytics.view': 'See analytics',
  'users.view': 'See users and profiles',
  'users.export': 'Export users to CSV',
  'users.message': 'Message a user',
  'users.restrict': 'Restrict or restore a user',
  'wallet.bonus': 'Grant or remove bonus money',
  'wallet.cash': 'Add or remove cash (real money)',
  'wallet.bulk': 'Run bulk rewards',
  'campaigns.view': 'See campaigns',
  'campaigns.send': 'Create and send campaigns',
  'transactions.view': 'See the ledger',
  'audit.view': 'See the audit log',
  'settings.view': 'See settings and health',
  'settings.edit': 'Change settings and role permissions',
  'admins.manage': 'Add and remove admins',
};
// only an owner may ever manage admins; everything else an owner can hand to the other roles in Settings
export const OWNER_ONLY = ['admins.manage'];
export const DEFAULT_ROLE_PERMS = {
  admin: ['analytics.view', 'users.view', 'users.export', 'users.message', 'users.restrict', 'wallet.bonus', 'wallet.bulk',
    'campaigns.view', 'campaigns.send', 'transactions.view', 'audit.view', 'settings.view'],
  analyst: ['analytics.view', 'users.view', 'campaigns.view', 'transactions.view'],
};

const hash = s => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
export const envOwners = () => (process.env.ADMIN_IDS || '').split(',').map(Number).filter(n => Number.isSafeInteger(n) && n !== 0);
const SESSION_HOURS = 12, LOGIN_MINUTES = 10;

export async function rolePerms(q) {
  const { rows: [r] } = await q(`SELECT value FROM settings WHERE key='role_perms'`);
  const saved = r?.value ?? {};
  const clean = role => (Array.isArray(saved[role]) ? saved[role] : DEFAULT_ROLE_PERMS[role]).filter(p => PERMS[p] && !OWNER_ONLY.includes(p));
  return { owner: Object.keys(PERMS), admin: clean('admin'), analyst: clean('analyst') };
}

// The admin behind a Telegram id, or null. ADMIN_IDS always count as active owners.
export async function adminOf(q, id) {
  const { rows: [a] } = await q('SELECT telegram_id, role, name, active FROM admins WHERE telegram_id=$1', [id]);
  if (envOwners().includes(Number(id))) return { id: Number(id), role: 'owner', name: a?.name ?? null, fromEnv: true };
  return a?.active ? { id: Number(a.telegram_id), role: a.role, name: a.name, fromEnv: false } : null;
}

// /admin in the bot: a one-time sign-in link for an admin, null for anyone else (the bot then says nothing special)
export async function createLoginLink(db, id, origin) {
  const a = await adminOf(db.query, id);
  if (!a) return null;
  const t = token();
  await db.query(`DELETE FROM admin_login_tokens WHERE expires_at < now() - interval '1 day'`);
  await db.query(`INSERT INTO admin_login_tokens (token_hash, admin_id, expires_at) VALUES ($1,$2, now() + make_interval(mins => $3))`, [hash(t), id, LOGIN_MINUTES]);
  return `${origin}/admin/#login=${t}`; // after #, so the token never reaches server logs or a Referer header
}

export async function login(db, t, ip) {
  if (typeof t !== 'string' || !/^[\w-]{20,100}$/.test(t)) throw new HttpError(400, 'This sign-in link is not valid');
  const { rows: [row] } = await db.query(
    `UPDATE admin_login_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING admin_id`, [hash(t)]);
  if (!row) throw new HttpError(401, 'This sign-in link has expired or was already used. Send /admin to the bot for a new one.');
  return startSession(db, Number(row.admin_id), ip);
}

export async function startSession(db, id, ip) {
  const a = await adminOf(db.query, id);
  if (!a) throw new HttpError(403, 'You are not an admin');
  if (a.fromEnv) await db.query(`INSERT INTO admins (telegram_id, role) VALUES ($1,'owner') ON CONFLICT (telegram_id) DO UPDATE SET role='owner', active=true`, [id]);
  const sid = token(), csrf = token();
  await db.query(`DELETE FROM admin_sessions WHERE expires_at < now()`);
  await db.query(`INSERT INTO admin_sessions (token_hash, admin_id, csrf, ip, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5))`,
    [hash(sid), id, csrf, ip, SESSION_HOURS]);
  return { sid, admin: a };
}

export const COOKIE = 'pg_admin';
export function setCookie(req, res, sid) {
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? '; Secure' : ''}`);
}
export const clearCookie = res => res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
const cookieOf = req => /(?:^|;\s*)pg_admin=([\w-]{20,100})/.exec(req.get('cookie') || '')?.[1] ?? null;

// Per-session token bucket: bursts of 30, refilling 5 per second.
const buckets = new Map();
function rateOk(key, now = Date.now()) {
  const b = buckets.get(key) ?? { t: 30, at: now };
  b.t = Math.min(30, b.t + ((now - b.at) / 1000) * 5); b.at = now;
  if (buckets.size > 10000) buckets.clear();
  buckets.set(key, b);
  if (b.t < 1) return false;
  b.t -= 1; return true;
}
export const loginRateOk = ip => rateOk(`login:${ip}`);

// Express middleware: req.admin = { id, role, name, perms, csrf } or 401.
export function requireAdmin(getDb) {
  return async (req, _res, next) => {
    try {
      const sid = cookieOf(req);
      if (!sid) throw new HttpError(401, 'Sign in first');
      if (!rateOk(`s:${sid}`)) throw new HttpError(429, 'Too many requests, slow down');
      const db = await getDb();
      const { rows: [s] } = await db.query(`SELECT admin_id, csrf FROM admin_sessions WHERE token_hash=$1 AND expires_at > now()`, [hash(sid)]);
      if (!s) throw new HttpError(401, 'Your session has ended. Sign in again.');
      const a = await adminOf(db.query, s.admin_id);
      if (!a) throw new HttpError(401, 'Your admin access was removed');
      if (req.method !== 'GET') {
        if (req.get('x-csrf') !== s.csrf) throw new HttpError(403, 'Security check failed. Reload the page.');
        const origin = req.get('origin');
        let host = null; try { host = origin && new URL(origin).host; } catch { /* "null" or garbage */ }
        if (origin && host !== req.get('host')) throw new HttpError(403, 'Security check failed. Reload the page.');
      }
      req.db = db; req.sid = sid;
      req.admin = { ...a, perms: (await rolePerms(db.query))[a.role], csrf: s.csrf };
      next();
    } catch (e) { next(e); }
  };
}

export const endSession = (db, sid) => db.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hash(sid)]);
export const endSessionsOf = (db, id) => db.query('DELETE FROM admin_sessions WHERE admin_id=$1', [id]);
