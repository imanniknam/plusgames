// Web sign-in for the admin dashboard: username + password accounts set up by an owner, with or without Telegram.
// Runs on in-memory PGlite. Telegram is faked: nothing leaves this process.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.WEBHOOK_SECRET = 'hook';
process.env.APP_URL = 'https://example.test/index.html';
process.env.ADMIN_IDS = '555';

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => (String(url).startsWith('https://api.telegram.org/')
  ? new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  : realFetch(url, opts));

const { default: app } = await import('../server.js');
const { getDb } = await import('../lib/db.js');
const { createLoginLink } = await import('../lib/admin/auth.js');
const db = await getDb();

let server, origin;
before(async () => { await new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }); });
after(() => server.close());

// a session from a cookie: get/post with the CSRF token
async function session(cookie) {
  const call = async (method, path, body) => {
    const res = await realFetch(`${origin}/admin-api${path}`, { method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', cookie, ...(s.csrf && { 'x-csrf': s.csrf }) } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const s = { csrf: null, get: p => call('GET', p), post: (p, b) => call('POST', p, b ?? {}) };
  const me = await s.get('/me');
  s.me = me.body?.admin; s.csrf = me.body?.admin?.csrf;
  return s;
}
const botSignIn = async id => {
  const token = (await createLoginLink(db, id, origin)).split('#login=')[1];
  const r = await realFetch(`${origin}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  return session(r.headers.get('set-cookie').split(';')[0]);
};
const pwSignIn = async (username, password, remember = false, ip = '10.0.0.1') => {
  const r = await realFetch(`${origin}/admin-api/login-password`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ username, password, remember }) });
  return { status: r.status, cookie: r.headers.get('set-cookie'), body: await r.json().catch(() => null) };
};

test('an owner adds a web-only analyst; they sign in with username and password and can only view', async () => {
  const owner = await botSignIn(555);
  const add = await owner.post('/admins', { id: null, name: 'Boss', role: 'analyst', login: 'Boss.Viewer', password: 'correct horse battery' });
  assert.equal(add.status, 200);
  const boss = add.body.items.find(a => a.login === 'boss.viewer');
  assert.ok(boss.id < 0, 'web-only admins get a negative id');
  assert.equal(boss.telegram, false);
  const row = (await db.query('SELECT pass_hash FROM admins WHERE telegram_id=$1', [boss.id])).rows[0];
  assert.match(row.pass_hash, /^scrypt\$/);
  assert.ok(!row.pass_hash.includes('correct horse'));

  const r = await pwSignIn('BOSS.viewer', 'correct horse battery');
  assert.equal(r.status, 200);
  assert.match(r.cookie, /HttpOnly; SameSite=Strict; Max-Age=43200/);
  const s = await session(r.cookie.split(';')[0]);
  assert.equal(s.me.role, 'analyst');
  assert.equal((await s.get('/reports/summary')).status, 200);
  assert.equal((await s.post('/admins', { id: 123, role: 'owner' })).status, 403);
  assert.equal((await s.post('/wallet/adjust', { user: 1, wallet: 'cash', amount: 5, reason: 'x' })).status, 403);
});

test('"keep me signed in" lasts 14 days', async () => {
  const r = await pwSignIn('boss.viewer', 'correct horse battery', true);
  assert.equal(r.status, 200);
  assert.match(r.cookie, /Max-Age=1209600/);
});

test('wrong passwords: same answer for unknown users, and a lockout after 5 tries', async () => {
  const unknown = await pwSignIn('nobody', 'whatever whatever', false, '10.0.0.2');
  const wrong = await pwSignIn('boss.viewer', 'not the password', false, '10.0.0.2');
  assert.equal(unknown.status, 401); assert.equal(wrong.status, 401);
  assert.equal(unknown.body.error, wrong.body.error);
  for (let i = 0; i < 4; i++) await pwSignIn('boss.viewer', 'not the password', false, '10.0.0.2');
  const locked = await pwSignIn('boss.viewer', 'correct horse battery', false, '10.0.0.3');
  assert.equal(locked.status, 429);
});

test('an owner gives a Telegram admin a web login; changing it signs them out; removing it works', async () => {
  const owner = await botSignIn(555);
  assert.equal((await owner.post('/admins', { id: 777, name: 'Ali', role: 'admin' })).status, 200);
  const tg = await botSignIn(777);
  assert.equal((await owner.post('/admins/777/web-login', { login: 'ali', password: 'short' })).status, 400);
  assert.equal((await owner.post('/admins/777/web-login', { login: 'boss.viewer', password: 'long enough pass' })).status, 409);
  assert.equal((await owner.post('/admins/777/web-login', { login: 'ali', password: 'long enough pass' })).status, 200);
  assert.equal((await tg.get('/me')).status, 401, 'setting a password signs them out');
  assert.equal((await pwSignIn('ali', 'long enough pass', false, '10.0.0.4')).status, 200);
  assert.equal((await owner.post('/admins/777/web-login', { remove: true })).status, 200);
  assert.equal((await pwSignIn('ali', 'long enough pass', false, '10.0.0.4')).status, 401);
});

test('owners from ADMIN_IDS can get a web login too; non-owners cannot set passwords', async () => {
  const owner = await botSignIn(555);
  assert.equal((await owner.post('/admins/555/web-login', { login: 'owner', password: 'owner password 1' })).status, 200);
  const r = await pwSignIn('owner', 'owner password 1', false, '10.0.0.5');
  assert.equal(r.status, 200);
  assert.equal((await session(r.cookie.split(';')[0])).me.role, 'owner');
  const ali = await botSignIn(777);
  assert.equal((await ali.post('/admins/555/web-login', { login: 'x', password: 'xxxxxxxxxxxx' })).status, 403);
});

test('a removed web-only admin cannot sign in, and web-only admins get no Telegram report', async () => {
  const owner = await botSignIn(555);
  const items = (await owner.post('/admins', { id: null, name: 'Temp', role: 'analyst', login: 'temp.viewer', password: 'temporary pass 1' })).body.items;
  const t = items.find(a => a.login === 'temp.viewer');
  assert.equal((await owner.post('/admins/' + t.id + '/web-login', { remove: true })).status, 400); // the password is their only way in
  assert.equal((await pwSignIn('temp.viewer', 'temporary pass 1', false, '10.0.0.6')).status, 200);
  assert.equal((await owner.post('/admins', { id: t.id, role: 'analyst', active: false })).status, 200);
  assert.equal((await pwSignIn('temp.viewer', 'temporary pass 1', false, '10.0.0.6')).status, 403);
  await owner.post('/admins', { id: t.id, role: 'analyst', active: true });
  const out = await owner.post('/reports/weekly/send', {});
  const tgAdmins = (await db.query('SELECT count(*) AS c FROM admins WHERE active AND role IN (\'owner\',\'admin\') AND telegram_id > 0')).rows[0].c;
  assert.equal(out.body.to, Number(tgAdmins)); // 555 and 777, not the web-only ones
});
