// Admin sign-in, sessions and roles.
//
// Sign-in goes through the bot: an admin sends /admin, the bot answers with a one-time link (10 minutes, one use).
// Opening it trades the link for a session cookie (HttpOnly, SameSite=Strict, Secure on https). Every state-changing
// call also needs the session's CSRF token in the X-CSRF header. Only hashes of tokens are stored.
// Owners come from ADMIN_IDS (always owner, cannot be removed from the dashboard) or from the admins table.
// Or on the web: username + password (scrypt), set by an owner in Settings. Wrong passwords are limited per username and IP.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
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
const SESSION_HOURS = 12, LONG_SESSION_HOURS = 24 * 14, LOGIN_MINUTES = 10;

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

// ---------- web sign-in (username + password) ----------
const scrypt = promisify(scryptCb);
const N = 16384, KEYLEN = 32;
export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, KEYLEN, { N, r: 8, p: 1 });
  return `scrypt$${N}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
async function checkPassword(pw, stored) {
  const [kind, n, salt, key] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64url');
  const got = await scrypt(pw, Buffer.from(salt, 'base64url'), want.length, { N: Number(n), r: 8, p: 1 });
  return timingSafeEqual(got, want);
}
export const LOGIN_RE = /^[a-z0-9._-]{3,32}$/;
export function checkNewPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'The password must be at least 10 characters');
  if (pw.length > 200) throw new HttpError(400, 'The password is too long');
}
// 5 wrong passwords per username, or 20 per IP, within 15 minutes -> wait
const fails = new Map();
const WINDOW = 15 * 60 * 1000;
const failCount = key => { const f = fails.get(key); return f && Date.now() - f.at < WINDOW ? f.n : 0; };
const addFail = key => {
  const n = failCount(key) + 1;
  if (fails.size > 10000) fails.clear();
  fails.set(key, { n, at: n === 1 ? Date.now() : fails.get(key).at });
};
const DUMMY = `scrypt$${N}$${'A'.repeat(22)}$${'A'.repeat(43)}`;

export async function passwordLogin(db, login, pw, ip, remember = false) {
  const name = typeof login === 'string' ? login.trim().toLowerCase().slice(0, 64) : '';
  if (!name || typeof pw !== 'string' || !pw) throw new HttpError(400, 'Enter your username and password');
  if (failCount(`u:${name}`) >= 5 || failCount(`ip:${ip}`) >= 20) throw new HttpError(429, 'Too many wrong passwords. Wait 15 minutes and try again.');
  const { rows: [a] } = await db.query('SELECT telegram_id, pass_hash FROM admins WHERE lower(login) = $1 AND pass_hash IS NOT NULL', [name]);
  const ok = await checkPassword(pw.slice(0, 200), a?.pass_hash ?? DUMMY); // same work whether or not the username exists
  if (!a || !ok) { addFail(`u:${name}`); addFail(`ip:${ip}`); throw new HttpError(401, 'Wrong username or password'); }
  fails.delete(`u:${name}`);
  return startSession(db, Number(a.telegram_id), ip, remember ? LONG_SESSION_HOURS : SESSION_HOURS);
}

export async function startSession(db, id, ip, hours = SESSION_HOURS) {
  const a = await adminOf(db.query, id);
  if (!a) throw new HttpError(403, 'You are not an admin');
  if (a.fromEnv) await db.query(`INSERT INTO admins (telegram_id, role) VALUES ($1,'owner') ON CONFLICT (telegram_id) DO UPDATE SET role='owner', active=true`, [id]);
  const sid = token(), csrf = token();
  await db.query(`DELETE FROM admin_sessions WHERE expires_at < now()`);
  await db.query(`INSERT INTO admin_sessions (token_hash, admin_id, csrf, ip, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5))`,
    [hash(sid), id, csrf, ip, hours]);
  return { sid, admin: a, hours };
}

export const COOKIE = 'pg_admin';
export function setCookie(req, res, sid, hours = SESSION_HOURS) {
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${hours * 3600}${secure ? '; Secure' : ''}`);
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
