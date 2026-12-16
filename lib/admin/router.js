// /admin-api: the dashboard's API. Every route checks the session and the permission it needs on the server;
// the dashboard hiding a button is only convenience. Every change writes the audit log.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { HttpError } from '../core.js';
import { getDb } from '../db.js';
import * as A from './analytics.js';
import { audit, listAudit } from './audit.js';
import { clearCookie, createLoginLink, endSession, login, loginRateOk, passwordLogin, requireAdmin, setCookie, startSession } from './auth.js';
import { parseAudience } from './audience.js';
import * as C from './campaigns.js';
import * as Rp from './reports.js';
import * as S from './settings.js';
import * as U from './users.js';
import * as W from './wallet.js';

const GAME_IDS = ['mines', 'penalty', 'hilo', 'crash', 'roulette', 'poop'];

export function adminRouter({ enabledGames, originOf, devAuth }) {
  const r = express.Router();
  r.use(express.json({ limit: '50kb' }));
  r.use((req, res, next) => { req.rid = randomUUID(); res.setHeader('X-Request-Id', req.rid); res.setHeader('Cache-Control', 'no-store'); next(); });
  const ip = req => (req.get('x-forwarded-for')?.split(',')[0].trim() || req.socket.remoteAddress || '').replace(/^::ffff:/, '');

  // ---------- sign-in (no session yet) ----------
  r.post('/login', async (req, res) => {
    if (!loginRateOk(ip(req))) throw new HttpError(429, 'Too many attempts, wait a minute');
    const db = await getDb();
    const { sid, admin } = await login(db, req.body?.token, ip(req));
    await audit(db.query, { admin: admin.id, action: 'auth.login', targetType: 'admin', targetId: admin.id, after: { ip: ip(req) }, rid: req.rid });
    setCookie(req, res, sid);
    res.json({ ok: true });
  });
  // web sign-in with username + password (accounts are set up by an owner in Settings)
  r.post('/login-password', async (req, res) => {
    if (!loginRateOk(ip(req))) throw new HttpError(429, 'Too many attempts, wait a minute');
    const db = await getDb();
    const { sid, admin, hours } = await passwordLogin(db, req.body?.username, req.body?.password, ip(req), req.body?.remember === true);
    await audit(db.query, { admin: admin.id, action: 'auth.login', targetType: 'admin', targetId: admin.id, after: { ip: ip(req), method: 'password' }, rid: req.rid });
    setCookie(req, res, sid, hours);
    res.json({ ok: true });
  });
  if (devAuth) { // local development only (ALLOW_DEV_AUTH=1, never on Vercel)
    r.get('/dev-login', async (req, res) => {
      const db = await getDb();
      const { sid } = await startSession(db, Number(req.query.id), 'dev');
      setCookie(req, res, sid);
      res.redirect('/admin/');
    });
  }
  // Vercel Cron (Authorization: Bearer CRON_SECRET): continues campaigns and bulk rewards
  r.all('/cron', async (req, res) => {
    const s = process.env.CRON_SECRET;
    if (!s || req.get('authorization') !== `Bearer ${s}`) throw new HttpError(401, 'Unauthorized');
    const db = await getDb();
    const out = await C.tick(db, originOf(req), 5000);
    const { rows } = await db.query(`SELECT id FROM bulk_ops WHERE status='running'`);
    for (const o of rows) await W.bulkRun(db, Number(o.id), 2000);
    // weekly report to the admins in Telegram (Saturday morning, once per week)
    let weekly = null;
    try { const t = await S.tzOf(db.query); const due = await Rp.weeklyDue(db, t); if (due) weekly = await Rp.sendWeekly(db, t, due); }
    catch (e) { console.error('weekly report failed', e.message); }
    res.json({ ...out, bulk: rows.length, weekly });
  });

  r.use(requireAdmin(getDb));
  const can = (req, p) => req.admin.perms.includes(p);
  const need = perm => async (req, _res, next) => {
    if (can(req, perm)) return next();
    if (req.method !== 'GET') await audit(req.db.query, { admin: req.admin.id, action: `denied.${perm}`, status: 'denied', targetType: 'route', targetId: req.path.slice(0, 40), rid: req.rid }).catch(() => {});
    next(new HttpError(403, 'You do not have permission for this'));
  };
  const tz = req => S.tzOf(req.db.query);
  const range = async req => A.parseRange(req.query, await tz(req), (await S.getSettings(req.db.query)).defaultRangeDays);
  const idOf = v => { if (!/^-?\d{1,15}$/.test(v)) throw new HttpError(400, 'Bad id'); return Number(v); };

  r.post('/logout', async (req, res) => {
    await endSession(req.db, req.sid);
    await audit(req.db.query, { admin: req.admin.id, action: 'auth.logout', rid: req.rid });
    clearCookie(res); res.json({ ok: true });
  });
  r.get('/me', async (req, res) => {
    const { rows: [u] } = await req.db.query('SELECT first_name, username FROM users WHERE id=$1', [req.admin.id]);
    res.json({
      admin: { id: req.admin.id, role: req.admin.role, name: req.admin.name || u?.first_name || null, username: u?.username ?? null, perms: req.admin.perms, csrf: req.admin.csrf },
      settings: await S.getSettings(req.db.query), games: enabledGames, allGames: GAME_IDS,
    });
  });
  r.get('/notifications', async (req, res) => {
    const { rows: [n] } = await req.db.query(`SELECT
        (SELECT count(*) FROM withdrawals WHERE status IN ('pending','failed','unknown')) AS withdrawals,
        (SELECT count(*) FROM campaigns WHERE status IN ('sending','scheduled')) AS campaigns,
        (SELECT count(*) FROM bulk_ops WHERE status='running') AS bulk,
        (SELECT count(*) FROM users WHERE created_at > now() - interval '24 hours') AS new_users`);
    const items = [];
    if (Number(n.withdrawals)) items.push({ kind: 'warn', text: `${n.withdrawals} withdrawal request(s) waiting. Approve them in the app: Profile → Withdrawal requests.` });
    if (Number(n.campaigns)) items.push({ kind: 'info', text: `${n.campaigns} campaign(s) sending or scheduled`, href: '#/campaigns' });
    if (Number(n.bulk)) items.push({ kind: 'info', text: `${n.bulk} bulk reward(s) running`, href: '#/coins' });
    if (Number(n.new_users)) items.push({ kind: 'ok', text: `${n.new_users} new user(s) in the last 24 hours`, href: '#/users' });
    res.json({ items });
  });
  r.get('/search', need('users.view'), async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    res.json({ items: q ? await U.search(req.db.query, q.slice(0, 64)) : [] });
  });

  // ---------- analytics ----------
  r.get('/overview', need('analytics.view'), async (req, res) => res.json(await A.overview(req.db.query, await tz(req))));
  r.get('/analytics/:chart', need('analytics.view'), async (req, res) => {
    const t = await tz(req), R = await range(req);
    const game = req.query.game ? (GAME_IDS.includes(req.query.game) ? req.query.game : (() => { throw new HttpError(400, 'Unknown game'); })()) : null;
    const fn = { growth: () => A.growth(req.db.query, t, R), activity: () => A.activity(req.db.query, t, R), retention: () => A.retention(req.db.query, t, R),
      funnel: () => A.funnel(req.db.query, t, R, game), money: () => A.money(req.db.query, t, R) }[req.params.chart];
    if (!fn) throw new HttpError(404, 'Unknown chart');
    res.json({ range: R, data: await fn(), trackingStarted: await A.trackingStarted(req.db.query) });
  });
  r.get('/games', need('analytics.view'), async (req, res) => {
    const R = await range(req);
    res.json({ range: R, ...(await A.gamesSummary(req.db.query, await tz(req), R, enabledGames)) });
  });
  r.get('/games/:id', need('analytics.view'), async (req, res) => {
    if (!GAME_IDS.includes(req.params.id)) throw new HttpError(404, 'Unknown game');
    const R = await range(req);
    res.json({ range: R, ...(await A.gameDetail(req.db.query, await tz(req), R, req.params.id)) });
  });

  // ---------- reports ----------
  r.get('/reports/summary', need('analytics.view'), async (req, res) => {
    const R = await range(req);
    res.json({ range: R, ...(await Rp.summary(req.db.query, await tz(req), R)) });
  });
  r.get('/reports/summary.csv', need('analytics.view'), async (req, res) => {
    const R = await range(req), by = req.query.by === 'week' ? 'week' : 'day';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="plusgames-${by}-${R.from}-${R.to}.csv"`);
    res.send(Rp.csv(await Rp.summary(req.db.query, await tz(req), R), by));
  });
  r.get('/reports/payments', need('transactions.view'), async (req, res) => {
    const R = await range(req);
    res.json({ range: R, ...(await Rp.payments(req.db.query, await tz(req), R)) });
  });
  r.get('/reports/players', need('analytics.view'), async (req, res) => {
    const R = await range(req);
    res.json({ range: R, ...(await Rp.players(req.db.query, await tz(req), R, { sort: String(req.query.sort ?? 'rounds') })) });
  });
  // sends the last full week's report (Saturday to Friday) to the admins now
  r.post('/reports/weekly/send', need('analytics.view'), async (req, res) => {
    const t = await tz(req), w = Rp.lastWeek(A.today(t));
    const out = await Rp.sendWeekly(req.db, t, w);
    await audit(req.db.query, { admin: req.admin.id, action: 'reports.weekly_send', targetType: 'report', targetId: w.from, after: out, rid: req.rid });
    res.json(out);
  });

  // ---------- users ----------
  r.get('/users', need('users.view'), async (req, res) => {
    res.json(await U.listUsers(req.db.query, parseAudience(req.query), req.query, await tz(req)));
  });
  r.get('/users.csv', need('users.export'), async (req, res) => {
    const f = parseAudience(req.query);
    const { csv, count } = await U.exportCsv(req.db.query, f, await tz(req));
    await audit(req.db.query, { admin: req.admin.id, action: 'users.export', targetType: 'users', after: { rows: count, filters: f }, rid: req.rid });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="plusgames-users-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('﻿' + csv);
  });
  r.get('/users/:id', need('users.view'), async (req, res) => res.json(await U.profile(req.db.query, idOf(req.params.id), await tz(req))));
  r.post('/users/:id/message', need('users.message'), async (req, res) => {
    const id = idOf(req.params.id), text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 4096) throw new HttpError(400, 'Write a message of up to 4096 characters');
    const out = await C.tgSend('sendMessage', { chat_id: id, text });
    await audit(req.db.query, { admin: req.admin.id, action: 'user.message', targetType: 'user', targetId: id, status: out.ok ? 'ok' : 'failed',
      reason: out.ok ? null : out.desc, after: { text: text.slice(0, 500) }, rid: req.rid });
    if (!out.ok) throw new HttpError(502, `Telegram did not deliver it: ${out.desc}`);
    res.json({ ok: true });
  });
  r.post('/users/:id/status', need('users.restrict'), async (req, res) => {
    const id = idOf(req.params.id), status = req.body?.status;
    if (!['active', 'restricted'].includes(status)) throw new HttpError(400, 'Pick active or restricted');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) throw new HttpError(400, 'Write a reason (3 to 200 characters)');
    const out = await req.db.tx(async q => {
      const { rows: [u] } = await q('SELECT status FROM users WHERE id=$1 FOR UPDATE', [id]);
      if (!u) throw new HttpError(404, 'User not found');
      await q('UPDATE users SET status=$2 WHERE id=$1', [id, status]);
      await audit(q, { admin: req.admin.id, action: status === 'restricted' ? 'user.restrict' : 'user.restore', targetType: 'user', targetId: id, reason, before: { status: u.status }, after: { status }, rid: req.rid });
      return { status };
    });
    res.json(out);
  });

  // ---------- wallet ----------
  r.post('/wallet/adjust', async (req, res) => {
    const perm = req.body?.wallet === 'cash' ? 'wallet.cash' : 'wallet.bonus';
    await new Promise((ok, no) => need(perm)(req, res, e => (e ? no(e) : ok())));
    try { res.json(await W.adjust(req.db, req.admin, req.body ?? {}, req.rid)); }
    catch (e) {
      if (e.status && e.status < 500) await audit(req.db.query, { admin: req.admin.id, action: 'wallet.adjust', status: 'failed', targetType: 'user', targetId: req.body?.userId ?? null, reason: e.message, rid: req.rid });
      throw e;
    }
  });
  r.get('/wallet/bulk', need('transactions.view'), async (req, res) => res.json({ items: await W.bulkList(req.db.query), limits: W.LIMITS }));
  r.post('/wallet/bulk/preview', need('wallet.bulk'), async (req, res) => res.json(await W.bulkPreview(req.db.query, parseAudience(req.body?.audience), await tz(req), req.body?.amount)));
  r.post('/wallet/bulk', need('wallet.bulk'), async (req, res) => {
    if (req.body?.wallet === 'cash' && !can(req, 'wallet.cash')) throw new HttpError(403, 'Bulk cash rewards need the cash permission');
    const op = await W.bulkCreate(req.db, req.admin, { ...req.body, audience: parseAudience(req.body?.audience) }, await tz(req), req.rid);
    res.json(await W.bulkRun(req.db, op.id, 3000));
  });
  r.post('/wallet/bulk/:id/run', need('wallet.bulk'), async (req, res) => res.json(await W.bulkRun(req.db, idOf(req.params.id), 6000)));
  r.post('/wallet/bulk/:id/cancel', need('wallet.bulk'), async (req, res) => res.json(await W.bulkCancel(req.db, req.admin, idOf(req.params.id), req.rid)));
  r.get('/transactions', need('transactions.view'), async (req, res) => res.json(await W.ledger(req.db.query, req.query)));

  // ---------- campaigns ----------
  r.get('/campaigns', need('campaigns.view'), async (req, res) => res.json({ items: await C.list(req.db.query) }));
  r.get('/campaigns/:id', need('campaigns.view'), async (req, res) => res.json(await C.stats(req.db.query, idOf(req.params.id))));
  r.post('/campaigns/preview', need('campaigns.view'), async (req, res) => res.json(await C.previewCount(req.db.query, req.body?.audience ?? {}, await tz(req))));
  r.post('/campaigns/tick', need('campaigns.view'), async (req, res) => res.json(await C.tick(req.db, originOf(req), 6000)));
  r.post('/campaigns', need('campaigns.send'), async (req, res) => res.json(await C.saveDraft(req.db, req.admin, null, req.body, req.rid)));
  r.post('/campaigns/:id', need('campaigns.send'), async (req, res) => res.json(await C.saveDraft(req.db, req.admin, idOf(req.params.id), req.body, req.rid)));
  r.post('/campaigns/:id/test', need('campaigns.send'), async (req, res) => res.json(await C.testSend(req.db, req.admin, idOf(req.params.id), originOf(req))));
  r.post('/campaigns/:id/launch', need('campaigns.send'), async (req, res) => res.json(await C.launch(req.db, req.admin, idOf(req.params.id), await tz(req), req.rid)));
  r.post('/campaigns/:id/cancel', need('campaigns.send'), async (req, res) => res.json(await C.cancel(req.db, req.admin, idOf(req.params.id), req.rid)));

  // ---------- audit, settings ----------
  r.get('/audit', need('audit.view'), async (req, res) => res.json(await listAudit(req.db.query, req.query)));
  r.get('/settings', need('settings.view'), async (req, res) => res.json({ settings: await S.getSettings(req.db.query), timezones: Intl.supportedValuesOf('timeZone') }));
  r.post('/settings', need('settings.edit'), async (req, res) => res.json(await S.saveSettings(req.db, req.admin, req.body ?? {}, req.rid)));
  r.get('/permissions', need('settings.view'), async (req, res) => res.json(await S.permsInfo(req.db.query)));
  r.post('/permissions', need('settings.edit'), async (req, res) => res.json(await S.savePerms(req.db, req.admin, req.body ?? {}, req.rid)));
  r.get('/admins', need('settings.view'), async (req, res) => res.json({ items: await S.listAdmins(req.db.query) }));
  r.post('/admins', need('admins.manage'), async (req, res) => res.json({ items: await S.saveAdmin(req.db, req.admin, req.body ?? {}, req.rid) }));
  r.post('/admins/:id/web-login', need('admins.manage'), async (req, res) => res.json({ items: await S.setWebLogin(req.db, req.admin, idOf(req.params.id), req.body ?? {}, req.rid) }));
  r.get('/health', need('settings.view'), async (req, res) => res.json(await S.health(req.db)));

  return r;
}

export { createLoginLink };
