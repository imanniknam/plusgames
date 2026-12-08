// The admin dashboard API: sign-in, sessions, roles, analytics, balance changes, bulk rewards, campaigns, audit.
// Runs on in-memory PGlite. Telegram is faked: nothing leaves this process.
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.WEBHOOK_SECRET = 'hook';
process.env.APP_URL = 'https://example.test/index.html';
process.env.ADMIN_IDS = '555';
process.env.CRON_SECRET = 'cron-secret';

// ---------- fake Telegram ----------
const sent = [];
let tgReply = () => ({ ok: true, result: { message_id: 1 } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.telegram.org/')) return realFetch(url, opts);
  const method = u.split('/').pop(), body = JSON.parse(opts.body ?? '{}');
  sent.push({ method, body });
  const r = await tgReply(method, body);
  if (r instanceof Error) throw r;
  return new Response(JSON.stringify(r), { status: r.ok ? 200 : r.error_code ?? 400, headers: { 'content-type': 'application/json' } });
};

const { default: app } = await import('../server.js');
const { getDb } = await import('../lib/db.js');
const { createLoginLink } = await import('../lib/admin/auth.js');
const db = await getDb();

let server, origin;
after(() => server.close());

let seq = 9_000_000;
const newUser = async (name = 'Player', { cash = 0, bonus = 0, daysAgo = 0 } = {}) => {
  const id = ++seq;
  await db.query(`INSERT INTO users (id, first_name, balance, bonus, created_at) VALUES ($1,$2,$3,$4, now() - make_interval(days => $5))`, [id, name, cash * 100, bonus * 100, daysAgo]);
  return id;
};
const setRole = (id, role, active = true) => db.query(`INSERT INTO admins (telegram_id, role, active) VALUES ($1,$2,$3)
  ON CONFLICT (telegram_id) DO UPDATE SET role=$2, active=$3`, [id, role, active]);

// a signed-in dashboard session
async function signIn(id) {
  const link = await createLoginLink(db, id, origin);
  assert.ok(link, 'expected a sign-in link');
  const token = link.split('#login=')[1];
  const r = await realFetch(`${origin}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body, { csrf = true, headers = {} } = {}) => {
    const res = await realFetch(`${origin}/admin-api${path}`, { method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', cookie, ...(csrf && s.csrf && { 'x-csrf': s.csrf }), ...headers } });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, body: json, text };
  };
  const s = { id, cookie, csrf: null, get: p => call('GET', p), post: (p, b, o) => call('POST', p, b ?? {}, o) };
  s.csrf = (await s.get('/me')).body.admin.csrf;
  return s;
}
const lastAudit = async (action) => (await db.query('SELECT * FROM admin_audit WHERE action=$1 ORDER BY id DESC LIMIT 1', [action])).rows[0];
const ledgerSum = async (uid, wallet) => Number((await db.query(`SELECT COALESCE(sum(amount),0) AS s FROM ledger WHERE user_id=$1 AND wallet=$2`, [uid, wallet])).rows[0].s);
const wallet = async uid => (await db.query('SELECT balance, bonus FROM users WHERE id=$1', [uid])).rows[0];

let owner;
before(async () => {
  await new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); });
  owner = await signIn(555);
});
beforeEach(async () => { if (origin) owner = await signIn(555); }); // a fresh session per test keeps clear of the per-session rate limit

// ---------- auth ----------
test('admin API refuses requests without a session', async () => {
  const r = await realFetch(`${origin}/admin-api/overview`);
  assert.equal(r.status, 401);
  const r2 = await realFetch(`${origin}/admin-api/users`, { headers: { cookie: 'pg_admin=' + 'x'.repeat(40) } });
  assert.equal(r2.status, 401);
});

test('a sign-in link works once and only for admins', async () => {
  assert.equal(await createLoginLink(db, 424242, origin), null, 'non-admins get no link');
  const link = await createLoginLink(db, 555, origin);
  const token = link.split('#login=')[1];
  const go = () => realFetch(`${origin}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  assert.equal((await go()).status, 200);
  assert.equal((await go()).status, 401, 'second use is refused');
  // an expired link
  const old = (await createLoginLink(db, 555, origin)).split('#login=')[1];
  await db.query(`UPDATE admin_login_tokens SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL`);
  const r = await realFetch(`${origin}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: old }) });
  assert.equal(r.status, 401);
  assert.equal((await lastAudit('auth.login')).admin_id, 555);
});

test('session cookie is HttpOnly and SameSite=Strict', async () => {
  const link = await createLoginLink(db, 555, origin);
  const r = await realFetch(`${origin}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: link.split('#login=')[1] }) });
  const c = r.headers.get('set-cookie');
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/);
});

test('changes need the CSRF token and a matching Origin', async () => {
  const uid = await newUser('Csrf');
  const body = { userId: uid, wallet: 'bonus', direction: 'grant', amount: 1, reason: 'csrf test', key: 'csrf-1-testkey' };
  assert.equal((await owner.post('/wallet/adjust', body, { csrf: false })).status, 403);
  assert.equal((await owner.post('/wallet/adjust', body, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await owner.post('/wallet/adjust', body, { headers: { origin: 'null' } })).status, 403);
  assert.equal(Number((await wallet(uid)).bonus), 0, 'nothing changed');
  assert.equal((await owner.post('/wallet/adjust', body)).status, 200);
});

test('logout ends the session', async () => {
  const s = await signIn(555);
  assert.equal((await s.post('/logout')).status, 200);
  assert.equal((await s.get('/me')).status, 401);
});

// ---------- roles ----------
test('analysts can read analytics but not change anything; refusals are audited', async () => {
  await setRole(601, 'analyst');
  const a = await signIn(601);
  assert.deepEqual((await a.get('/me')).body.admin.role, 'analyst');
  assert.equal((await a.get('/overview')).status, 200);
  assert.equal((await a.get('/audit')).status, 403);
  assert.equal((await a.get('/users.csv')).status, 403);
  const uid = await newUser('RoleTarget');
  const r = await a.post('/wallet/adjust', { userId: uid, wallet: 'bonus', direction: 'grant', amount: 5, reason: 'nope', key: 'deny-1-testkey' });
  assert.equal(r.status, 403);
  assert.equal(Number((await wallet(uid)).bonus), 0);
  const d = await lastAudit('denied.wallet.bonus');
  assert.equal(d.status, 'denied'); assert.equal(d.admin_id, 601);
  assert.equal((await a.post('/campaigns', { name: 'x', text: 'y' })).status, 403);
});

test('admins can grant bonus but not cash by default; only owners manage admins', async () => {
  await setRole(602, 'admin');
  const a = await signIn(602);
  const uid = await newUser('AdminTarget');
  assert.equal((await a.post('/wallet/adjust', { userId: uid, wallet: 'bonus', direction: 'grant', amount: 5, reason: 'welcome back', key: 'adm-b-testkey' })).status, 200);
  assert.equal((await a.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'grant', amount: 5, reason: 'cash attempt', key: 'adm-c-testkey' })).status, 403);
  assert.equal((await a.post('/admins', { id: 777, role: 'owner' })).status, 403);
  assert.equal((await owner.post('/admins', { id: 777, role: 'analyst' })).status, 200);
});

test('owner can change role permissions; the server applies them on the next request', async () => {
  await setRole(603, 'analyst');
  const a = await signIn(603);
  assert.equal((await a.get('/audit')).status, 403);
  const p = (await owner.get('/permissions')).body;
  assert.equal((await owner.post('/permissions', { admin: p.roles.admin, analyst: [...p.roles.analyst, 'audit.view'] })).status, 200);
  assert.equal((await a.get('/audit')).status, 200);
  assert.equal((await owner.post('/permissions', { admin: p.roles.admin, analyst: [...p.roles.analyst, 'admins.manage'] })).status, 400, 'owner-only perms cannot be given away');
  await owner.post('/permissions', { admin: p.roles.admin, analyst: p.roles.analyst });
});

test('removing an admin signs them out at once; the last owner cannot be removed', async () => {
  await setRole(604, 'admin');
  const a = await signIn(604);
  assert.equal((await owner.post('/admins', { id: 604, role: 'admin', active: false })).status, 200);
  assert.equal((await a.get('/me')).status, 401);
  assert.equal((await owner.post('/admins', { id: 555, role: 'analyst' })).status, 400, 'ADMIN_IDS owners are fixed');
});

// ---------- users ----------
test('user search, filters, sorting and pagination', async () => {
  const ids = [];
  for (let i = 0; i < 7; i++) ids.push(await newUser(`Zebra${i}`, { cash: i * 10, daysAgo: i }));
  let r = (await owner.get('/users?q=zebra&size=5&sort=balance&dir=desc')).body;
  assert.equal(r.total, 7); assert.equal(r.items.length, 5);
  assert.equal(r.items[0].id, ids[6], 'richest first');
  r = (await owner.get('/users?q=zebra&size=5&page=2')).body;
  assert.equal(r.items.length, 2);
  r = (await owner.get('/users?q=zebra&balanceMin=35')).body;
  assert.deepEqual(r.items.map(u => u.id).sort(), ids.slice(4).sort());
  r = (await owner.get(`/users?q=${ids[2]}`)).body;
  assert.equal(r.items[0].id, ids[2], 'search by Telegram id');
  r = (await owner.get('/search?q=zebra3')).body;
  assert.equal(r.items[0].id, ids[3]);
  assert.equal((await owner.get('/users?balanceMin=abc')).status, 400);
});

test('CSV export neutralises formulas and is audited', async () => {
  await newUser('=HYPERLINK("x")');
  const r = await owner.get('/users.csv?q=hyperlink');
  assert.equal(r.status, 200);
  assert.match(r.text, /'=HYPERLINK/);
  assert.ok(await lastAudit('users.export'));
});

test('profile shows wallet and admin history', async () => {
  const uid = await newUser('Profiled', { cash: 12 });
  await owner.post('/wallet/adjust', { userId: uid, wallet: 'bonus', direction: 'grant', amount: 3, reason: 'profile test', key: 'prof-1-testkey' });
  const p = (await owner.get(`/users/${uid}`)).body;
  assert.equal(p.user.id, uid);
  assert.equal(p.wallet.bonus, 3);
  assert.ok(p.audit.some(a => a.action === 'wallet.grant_bonus'));
  assert.equal((await owner.get('/users/99999999999')).status, 404);
});

test('restricted players are blocked from the game API', async () => {
  const uid = await newUser('Restricted');
  assert.equal((await owner.post(`/users/${uid}/status`, { status: 'restricted' })).status, 400, 'a reason is required');
  assert.equal((await owner.post(`/users/${uid}/status`, { status: 'restricted', reason: 'fraud check' })).status, 200);
  const r = await realFetch(`${origin}/api/state`, { headers: { 'x-dev-user': String(uid) } });
  assert.equal(r.status, 403);
  assert.equal((await lastAudit('user.restrict')).target_id, String(uid));
});

// ---------- analytics ----------
test('daily actives and day-1 retention come from real rows', async () => {
  // a cohort 50 days ago, owned by this test only: 4 players join, 2 come back the next day
  const day = d => `now() - interval '${d} days'`;
  const cohort = [];
  for (let i = 0; i < 4; i++) {
    const id = ++seq; cohort.push(id);
    await db.query(`INSERT INTO users (id, first_name, balance, created_at) VALUES ($1,'Cohort',0, date_trunc('day', ${day(50)}) + interval '16 hours')`, [id]);
    await db.query(`INSERT INTO events (user_id, type, created_at) VALUES ($1,'app_opened', date_trunc('day', ${day(50)}) + interval '16 hours')`, [id]);
  }
  for (const id of cohort.slice(0, 2)) await db.query(`INSERT INTO events (user_id, type, created_at) VALUES ($1,'app_opened', date_trunc('day', ${day(49)}) + interval '16 hours')`, [id]);
  const { rows: [{ d }] } = await db.query(`SELECT to_char((date_trunc('day', ${day(50)}) + interval '16 hours') AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS d`);
  const ret = (await owner.get(`/analytics/retention?from=${d}&to=${d}`)).body.data;
  assert.equal(ret.cohort, 4);
  assert.equal(ret.days[0].eligible, 4); assert.equal(ret.days[0].returned, 2); assert.equal(ret.days[0].rate, 50);
  const act = (await owner.get(`/analytics/activity?from=${d}&to=${d}`)).body.data;
  assert.equal(act.series[0].dau, 4);
  const fun = (await owner.get(`/analytics/funnel?from=${d}&to=${d}`)).body.data;
  assert.equal(fun.stages[0].users, 4);
  assert.equal((await owner.get('/analytics/retention?from=2020-01-01&to=2024-01-01')).status, 400, 'range is capped');
  const ov = (await owner.get('/overview')).body;
  assert.equal(ov.kpis.length, 8);
});

// ---------- balances ----------
test('grant and deduct: atomic, logged, and never below zero', async () => {
  const uid = await newUser('Wallet', { cash: 0 });
  const g = await owner.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'grant', amount: 25.5, reason: 'goodwill', key: 'w-1-testkey' });
  assert.equal(g.status, 200); assert.equal(g.body.after.cash, 25.5);
  const d = await owner.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'deduct', amount: 5.5, reason: 'correction', key: 'w-2-testkey' });
  assert.equal(d.body.after.cash, 20);
  const over = await owner.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'deduct', amount: 21, reason: 'too much', key: 'w-3-testkey' });
  assert.equal(over.status, 400);
  assert.equal(Number((await wallet(uid)).balance), 2000);
  assert.equal(await ledgerSum(uid, 'cash'), 2000, 'ledger matches the balance');
  const { rows } = await db.query(`SELECT kind, admin_id, reason FROM ledger WHERE user_id=$1 ORDER BY id`, [uid]);
  assert.deepEqual(rows.map(r => [r.kind, r.admin_id, r.reason]), [['admin_grant', 555, 'goodwill'], ['admin_deduct', 555, 'correction']]);
  assert.equal((await lastAudit('wallet.deduct_cash')).target_id, String(uid));
  assert.equal((await owner.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'grant', amount: 1001, reason: 'limit', key: 'w-4-testkey' })).status, 400);
  assert.equal((await owner.post('/wallet/adjust', { userId: uid, wallet: 'cash', direction: 'grant', amount: 5, reason: '', key: 'w-5-testkey' })).status, 400, 'reason required');
});

test('the same request twice changes the balance once (idempotency)', async () => {
  const uid = await newUser('Idem');
  const body = { userId: uid, wallet: 'bonus', direction: 'grant', amount: 10, reason: 'double click', key: 'idem-key-1' };
  const [a, b] = await Promise.all([owner.post('/wallet/adjust', body), owner.post('/wallet/adjust', body)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal([a.body.repeat, b.body.repeat].filter(Boolean).length, 1);
  assert.equal(Number((await wallet(uid)).bonus), 1000);
  assert.equal(await ledgerSum(uid, 'bonus'), 1000);
});

// ---------- bulk ----------
test('bulk reward pays each matching player once, survives a retry, and can be stopped', async () => {
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await newUser('Bulkie'));
  const restricted = await newUser('Bulkie');
  await db.query(`UPDATE users SET status='restricted' WHERE id=$1`, [restricted]);
  const pv = (await owner.post('/wallet/bulk/preview', { audience: { q: 'bulkie' }, amount: 2 })).body;
  assert.equal(pv.users, 5, 'restricted players are left out'); assert.equal(pv.total, 10);
  const req = { audience: { q: 'bulkie' }, wallet: 'bonus', amount: 2, reason: 'weekend gift', key: 'bulk-key-1' };
  const r = (await owner.post('/wallet/bulk', req)).body;
  assert.equal(r.status, 'done'); assert.equal(r.done, 5);
  const again = await owner.post('/wallet/bulk', req);
  assert.equal(again.body.id, r.id, 'same key, same operation');
  for (const id of ids) assert.equal(Number((await wallet(id)).bonus), 200);
  assert.equal(Number((await wallet(restricted)).bonus), 0);
  // a half-done op resumes without paying anyone twice
  await db.query(`UPDATE bulk_ops SET status='running' WHERE id=$1`, [r.id]);
  await db.query(`UPDATE bulk_op_items SET status='pending' WHERE op_id=$1 AND user_id=$2`, [r.id, ids[0]]);
  const resumed = (await owner.post(`/wallet/bulk/${r.id}/run`)).body;
  assert.equal(resumed.status, 'done');
  assert.equal(Number((await wallet(ids[0])).bonus), 200, 'not paid twice');
  // limits and cancel
  assert.equal((await owner.post('/wallet/bulk', { ...req, amount: 101, key: 'bulk-key-2' })).status, 400);
  await setRole(605, 'admin');
  const adm = await signIn(605);
  assert.equal((await adm.post('/wallet/bulk', { ...req, wallet: 'cash', key: 'bulk-key-3' })).status, 403, 'cash needs the cash permission');
  const op = (await db.query(`INSERT INTO bulk_ops (idem_key, admin_id, wallet, amount, reason, audience, total) VALUES ('cancel-me',555,'bonus',100,'x','{}',1) RETURNING id`)).rows[0];
  await db.query(`INSERT INTO bulk_op_items (op_id, user_id) VALUES ($1,$2)`, [op.id, ids[1]]);
  const c = (await owner.post(`/wallet/bulk/${op.id}/cancel`)).body;
  assert.equal(c.status, 'cancelled'); assert.equal(c.cancelled, 1);
  assert.equal(Number((await wallet(ids[1])).bonus), 200, 'cancelled item not paid');
});

// ---------- campaigns ----------
test('campaign: audience, test send, delivery, blocked users, rate limits, unknown results, clicks', async () => {
  const ok1 = await newUser('Campy'), ok2 = await newUser('Campy'), blocker = await newUser('Campy'), slow = await newUser('Campy'), lost = await newUser('Campy');
  const gone = await newUser('Campy');
  await db.query(`UPDATE users SET bot_blocked_at = now() WHERE id=$1`, [gone]);
  const draft = { name: 'Spring promo', text: 'Hello players', buttons: [{ text: 'Site', url: 'https://example.com/promo' }, { text: 'Play', app: true }], audience: { q: 'campy' } };
  assert.equal((await owner.post('/campaigns', { ...draft, buttons: [{ text: 'Bad', url: 'http://insecure' }] })).status, 400);
  const c = (await owner.post('/campaigns', draft)).body;
  assert.equal(c.status, 'draft');
  assert.equal((await owner.post('/campaigns/preview', { audience: draft.audience })).body.users, 5, 'users who blocked the bot are left out');

  sent.length = 0;
  assert.equal((await owner.post(`/campaigns/${c.id}/test`)).status, 200);
  assert.equal(sent.length, 1); assert.equal(sent[0].body.chat_id, 555, 'test goes to the admin only');

  let slowCalls = 0;
  tgReply = (method, body) => {
    if (body.chat_id === blocker) return { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' };
    if (body.chat_id === slow && slowCalls++ === 0) return { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0 } };
    if (body.chat_id === lost) return new Error('socket hang up');
    return { ok: true, result: { message_id: 2 } };
  };
  sent.length = 0;
  const l = (await owner.post(`/campaigns/${c.id}/launch`)).body;
  assert.equal(l.recipients, 5);
  await owner.post('/campaigns/tick');
  assert.equal((await db.query(`SELECT status FROM campaign_recipients WHERE campaign_id=$1 AND user_id=$2`, [c.id, slow])).rows[0].status, 'pending', 'rate-limited one waits');
  await db.query(`UPDATE campaign_recipients SET next_at = now() WHERE campaign_id=$1`, [c.id]); // skip Telegram's retry_after wait
  await owner.post('/campaigns/tick');
  const s = (await owner.get(`/campaigns/${c.id}`)).body;
  assert.equal(s.status, 'done');
  assert.deepEqual(s.counts, { total: 5, sent: 3, failed: 1, blocked: 1, pending: 0, cancelled: 0 });
  assert.equal(sent.filter(x => x.body.chat_id === lost).length, 1, 'an unknown result is never resent');
  assert.equal(sent.filter(x => x.body.chat_id === ok1).length, 1, 'each player gets it once');
  assert.equal(sent.filter(x => x.body.chat_id === slow).length, 2, '429 is retried');
  assert.ok((await db.query('SELECT bot_blocked_at FROM users WHERE id=$1', [blocker])).rows[0].bot_blocked_at);
  assert.equal((await owner.post(`/campaigns/${c.id}/launch`)).status, 409, 'cannot send twice');

  // click tracking: link buttons go through a signed redirect
  const msg = sent.find(x => x.body.chat_id === ok2);
  const link = msg.body.reply_markup.inline_keyboard[0][0].url;
  assert.match(link, /\/c\//);
  assert.ok(msg.body.reply_markup.inline_keyboard[1][0].web_app, 'app button opens the mini app');
  const r = await realFetch(link.replace(/^https?:\/\/[^/]+/, origin), { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://example.com/promo');
  await realFetch(link.replace(/^https?:\/\/[^/]+/, origin), { redirect: 'manual' });
  const bad = await realFetch(`${origin}/c/${link.split('/c/')[1].slice(0, -3)}xyz`, { redirect: 'manual' });
  assert.notEqual(bad.headers.get('location'), 'https://example.com/promo', 'a forged token goes nowhere');
  const after = (await owner.get(`/campaigns/${c.id}`)).body;
  assert.equal(after.clickers, 1); assert.equal(after.clicks[0].clicks, 1, 'a player tapping twice counts once');
  tgReply = () => ({ ok: true, result: { message_id: 1 } });
});

test('campaign: cancel stops the rest, schedule waits, cron needs its secret', async () => {
  for (let i = 0; i < 3; i++) await newUser('Stoppy');
  const c = (await owner.post('/campaigns', { name: 'Stop me', text: 'Hi', audience: { q: 'stoppy' } })).body;
  await owner.post(`/campaigns/${c.id}/launch`);
  const x = (await owner.post(`/campaigns/${c.id}/cancel`)).body;
  assert.equal(x.status, 'cancelled');
  sent.length = 0;
  await owner.post('/campaigns/tick');
  assert.equal(sent.length, 0, 'nothing sent after cancel');
  assert.equal((await owner.get(`/campaigns/${c.id}`)).body.counts.cancelled, 3);

  const later = new Date(Date.now() + 3600e3).toISOString();
  const sc = (await owner.post('/campaigns', { name: 'Later', text: 'Soon', audience: { q: 'stoppy' }, scheduledAt: later })).body;
  assert.equal((await owner.post(`/campaigns/${sc.id}/launch`)).body.status, 'scheduled');
  await owner.post('/campaigns/tick');
  assert.equal(sent.length, 0, 'not before its time');
  await db.query(`UPDATE campaigns SET scheduled_at = now() - interval '1 second' WHERE id=$1`, [sc.id]);
  assert.equal((await realFetch(`${origin}/admin-api/cron`)).status, 401);
  const cr = await realFetch(`${origin}/admin-api/cron`, { headers: { authorization: 'Bearer cron-secret' } });
  assert.equal(cr.status, 200);
  assert.equal(sent.length, 3);
});

// ---------- audit ----------
test('the audit log cannot be edited or deleted', async () => {
  await assert.rejects(db.query(`UPDATE admin_audit SET reason='edited'`));
  await assert.rejects(db.query(`DELETE FROM admin_audit`));
  const r = (await owner.get('/audit?action=wallet.grant_cash')).body;
  assert.ok(r.items.length >= 1);
  assert.ok(r.items.every(a => a.action === 'wallet.grant_cash'));
});

// ---------- bot ----------
test('/admin in the bot sends a sign-in link to admins only', async () => {
  const hook = (from, text) => realFetch(`${origin}/bot`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook' },
    body: JSON.stringify({ message: { text, from: { id: from, first_name: 'A' }, chat: { id: from, type: 'private' } } }) });
  sent.length = 0;
  await hook(424242, '/admin');
  assert.equal(sent.length, 0, 'strangers get no answer');
  await hook(555, '/admin');
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.reply_markup.inline_keyboard[0][0].url, /^https:\/\/example\.test\/admin\/#login=[\w-]+$/);
});

test('settings and health never reveal secret values', async () => {
  const h = (await owner.get('/health')).body;
  assert.equal(h.config.BOT_TOKEN, true);
  assert.ok(!JSON.stringify(h).includes('123:TEST'));
  assert.equal((await owner.post('/settings', { timezone: 'Mars/Base' })).status, 400);
  assert.equal((await owner.post('/settings', { timezone: 'Europe/London', defaultRangeDays: 14 })).body.timezone, 'Europe/London');
  await owner.post('/settings', { timezone: 'America/New_York', defaultRangeDays: 30 });
});
