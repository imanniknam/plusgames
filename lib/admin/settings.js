// Dashboard settings, admin accounts, role permissions and system health. Secrets are never returned: only whether
// a variable is set.
import { HttpError } from '../core.js';
import { enabledNetworks } from '../crypto.js';
import { payoutNetworks } from '../payouts.js';
import { DEFAULT_ROLE_PERMS, LOGIN_RE, OWNER_ONLY, PERMS, ROLES, checkNewPassword, endSessionsOf, envOwners, hashPassword, rolePerms } from './auth.js';
import { audit } from './audit.js';
import { tgSend } from './campaigns.js';

const DEFAULTS = { timezone: 'America/New_York', defaultRangeDays: 30 };

export async function getSettings(q) {
  const { rows } = await q(`SELECT key, value FROM settings WHERE key IN ('timezone','defaultRangeDays','tracking_started')`);
  const v = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return { timezone: v.timezone ?? DEFAULTS.timezone, defaultRangeDays: v.defaultRangeDays ?? DEFAULTS.defaultRangeDays, trackingStarted: v.tracking_started ?? null };
}
export const tzOf = async q => (await getSettings(q)).timezone;

export async function saveSettings(db, admin, body, rid) {
  const out = {};
  if (body.timezone !== undefined) {
    const ok = typeof body.timezone === 'string' && Intl.supportedValuesOf('timeZone').includes(body.timezone);
    if (!ok) throw new HttpError(400, 'Unknown timezone');
    await db.query('SELECT now() AT TIME ZONE $1', [body.timezone]).catch(() => { throw new HttpError(400, 'The database does not know this timezone'); });
    out.timezone = body.timezone;
  }
  if (body.defaultRangeDays !== undefined) {
    if (![7, 14, 30, 90].includes(body.defaultRangeDays)) throw new HttpError(400, 'Pick 7, 14, 30 or 90 days');
    out.defaultRangeDays = body.defaultRangeDays;
  }
  return db.tx(async q => {
    const before = await getSettings(q);
    for (const [k, v] of Object.entries(out)) {
      await q(`INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=$2, updated_by=$3, updated_at=now()`, [k, JSON.stringify(v), admin.id]);
    }
    await audit(q, { admin: admin.id, action: 'settings.update', targetType: 'settings', before, after: out, rid });
    return getSettings(q);
  });
}

export async function savePerms(db, admin, body, rid) {
  const next = {};
  for (const role of ['admin', 'analyst']) {
    const list = body?.[role];
    if (!Array.isArray(list) || list.some(p => !PERMS[p] || OWNER_ONLY.includes(p))) throw new HttpError(400, 'Unknown permission');
    next[role] = [...new Set(list)];
  }
  return db.tx(async q => {
    const before = await rolePerms(q);
    await q(`INSERT INTO settings (key, value, updated_by) VALUES ('role_perms',$1,$2) ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()`, [JSON.stringify(next), admin.id]);
    await audit(q, { admin: admin.id, action: 'permissions.update', targetType: 'settings', before: { admin: before.admin, analyst: before.analyst }, after: next, rid });
    return rolePerms(q);
  });
}
export const permsInfo = async q => ({ perms: PERMS, ownerOnly: OWNER_ONLY, defaults: DEFAULT_ROLE_PERMS, roles: await rolePerms(q) });

// ---------- admins ----------
export async function listAdmins(q) {
  const env = envOwners();
  const { rows } = await q(`SELECT a.*, u.first_name, u.username, (SELECT max(created_at) FROM admin_sessions s WHERE s.admin_id = a.telegram_id) AS last_login
    FROM admins a LEFT JOIN users u ON u.id = a.telegram_id ORDER BY a.created_at`);
  const list = rows.map(r => ({ id: Number(r.telegram_id), role: env.includes(Number(r.telegram_id)) ? 'owner' : r.role, active: env.includes(Number(r.telegram_id)) || r.active,
    name: r.name || r.first_name, username: r.username, login: r.login ?? null, telegram: Number(r.telegram_id) > 0,
    fromEnv: env.includes(Number(r.telegram_id)), lastLogin: r.last_login, addedAt: r.created_at }));
  for (const id of env) if (!list.some(a => a.id === id)) list.push({ id, role: 'owner', active: true, name: null, username: null, login: null, telegram: true, fromEnv: true, lastLogin: null });
  return list;
}

export async function saveAdmin(db, admin, body, rid) {
  // no Telegram id = a web-only account (username + password); it gets the next free negative id
  const webOnly = body.id === undefined || body.id === null || body.id === '';
  let id = webOnly ? null : Number(body.id);
  if (!webOnly && (!Number.isSafeInteger(id) || id === 0)) throw new HttpError(400, 'Enter the Telegram user id (a number)');
  if (webOnly && !body.login) throw new HttpError(400, 'Enter a Telegram user id, or a username and password for a web-only account');
  if (webOnly) id = Number((await db.query('SELECT LEAST(-1, COALESCE(min(telegram_id), 0) - 1) AS id FROM admins')).rows[0].id);
  if (!ROLES.includes(body.role)) throw new HttpError(400, 'Pick a role');
  const active = body.active !== false;
  if (envOwners().includes(id)) throw new HttpError(400, 'This owner comes from ADMIN_IDS. Change it in the server settings.');
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) || null : null;
  return db.tx(async q => {
    const { rows: [before] } = await q('SELECT role, active, name FROM admins WHERE telegram_id=$1 FOR UPDATE', [id]);
    if (before?.role === 'owner' && before.active && (body.role !== 'owner' || !active)) {
      const { rows: [{ c }] } = await q(`SELECT count(*) AS c FROM admins WHERE role='owner' AND active AND telegram_id <> $1`, [id]);
      if (Number(c) + envOwners().filter(x => x !== id).length === 0) throw new HttpError(400, 'There must always be at least one owner');
    }
    await q(`INSERT INTO admins (telegram_id, role, name, active, added_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (telegram_id) DO UPDATE SET role=$2, name=COALESCE($3, admins.name), active=$4`, [id, body.role, name, active, admin.id]);
    if (!active || (before && before.role !== body.role)) await endSessionsOf({ query: q }, id); // takes effect at once
    if (body.login) await setLoginIn(q, id, body.login, body.password);
    await audit(q, { admin: admin.id, action: before ? 'admin.update' : 'admin.add', targetType: 'admin', targetId: id, before: before ?? null,
      after: { role: body.role, active, name, ...(body.login && { login: String(body.login).toLowerCase() }) }, rid });
    return listAdmins(q);
  });
}

// username + password for the web sign-in. Setting a new password signs the person out everywhere.
async function setLoginIn(q, id, login, password) {
  const name = typeof login === 'string' ? login.trim().toLowerCase() : '';
  if (!LOGIN_RE.test(name)) throw new HttpError(400, 'The username must be 3 to 32 characters: letters, numbers, dot, dash or underscore');
  checkNewPassword(password);
  const { rows: [taken] } = await q('SELECT telegram_id FROM admins WHERE lower(login) = $1 AND telegram_id <> $2', [name, id]);
  if (taken) throw new HttpError(409, 'This username is already used by another admin');
  await q('UPDATE admins SET login = $2, pass_hash = $3 WHERE telegram_id = $1', [id, name, await hashPassword(password)]);
  await endSessionsOf({ query: q }, id);
}
export async function setWebLogin(db, admin, id, body, rid) {
  if (envOwners().includes(id)) await db.query(`INSERT INTO admins (telegram_id, role) VALUES ($1,'owner') ON CONFLICT DO NOTHING`, [id]);
  return db.tx(async q => {
    const { rows: [a] } = await q('SELECT login FROM admins WHERE telegram_id = $1 FOR UPDATE', [id]);
    if (!a) throw new HttpError(404, 'No such admin');
    if (body.remove) {
      if (id < 0) throw new HttpError(400, 'This admin has no Telegram account, so the password is their only way in. Remove the admin instead.');
      await q('UPDATE admins SET login = NULL, pass_hash = NULL WHERE telegram_id = $1', [id]);
      await endSessionsOf({ query: q }, id);
    } else await setLoginIn(q, id, body.login ?? a.login, body.password);
    await audit(q, { admin: admin.id, action: body.remove ? 'admin.web_login_remove' : 'admin.web_login_set', targetType: 'admin', targetId: id,
      after: { login: body.remove ? null : String(body.login ?? a.login).toLowerCase() }, rid });
    return listAdmins(q);
  });
}

// ---------- health ----------
export async function health(db) {
  const t0 = Date.now();
  let dbOk = true, dbMs = null, schema = null;
  try {
    await db.query('SELECT 1'); dbMs = Date.now() - t0;
    schema = (await db.query(`SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='campaign_clicks') AS ok`)).rows[0].ok;
  } catch { dbOk = false; }
  let bot = null, webhook = null;
  if (process.env.BOT_TOKEN) {
    const me = await tgSend('getMe', {});
    bot = me.ok ? { ok: true, username: me.result.username } : { ok: false, error: me.desc };
    const wh = await tgSend('getWebhookInfo', {});
    webhook = wh.ok ? { ok: !!wh.result.url && !wh.result.last_error_message, host: wh.result.url ? new URL(wh.result.url).host : null,
      pending: wh.result.pending_update_count, lastError: wh.result.last_error_message ?? null,
      lastErrorAt: wh.result.last_error_date ? new Date(wh.result.last_error_date * 1000).toISOString() : null } : { ok: false, error: wh.desc };
  }
  const { rows: [q] } = dbOk ? await db.query(`SELECT
      (SELECT count(*) FROM campaigns WHERE status IN ('sending','scheduled')) AS campaigns,
      (SELECT count(*) FROM bulk_ops WHERE status='running') AS bulk,
      (SELECT count(*) FROM withdrawals WHERE status IN ('pending','failed','unknown')) AS withdrawals`) : { rows: [{}] };
  const set = k => !!process.env[k];
  return {
    database: { ok: dbOk, ms: dbMs, schemaCurrent: schema, kind: process.env.DATABASE_URL ? 'Postgres' : 'PGlite (local)' },
    telegram: { configured: set('BOT_TOKEN'), bot, webhook },
    config: {
      BOT_TOKEN: set('BOT_TOKEN'), WEBHOOK_SECRET: set('WEBHOOK_SECRET'), APP_URL: set('APP_URL'), CRON_SECRET: set('CRON_SECRET'),
      ADMIN_IDS: envOwners().length, depositNetworks: enabledNetworks().map(n => n.label), payoutNetworks: payoutNetworks().map(n => n.label),
    },
    queues: { campaigns: Number(q.campaigns ?? 0), bulk: Number(q.bulk ?? 0), withdrawals: Number(q.withdrawals ?? 0) },
  };
}
