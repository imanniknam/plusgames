// Telegram bot over HTTP: the language pick and welcome, and the retired Stars coin shop (it must never credit money).
// Telegram itself is replaced by a fake at the fetch layer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.WEBHOOK_SECRET = 'hook';
process.env.APP_URL = 'https://example.test/index.html?game=mines'; // a leftover game= must not leak into the links
const { default: app } = await import('../server.js');
const dbq = async (sql, p) => (await (await import('../lib/db.js')).getDb()).query(sql, p);

const realFetch = globalThis.fetch, calls = [];
let photoFails = false;
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith('https://api.telegram.org/')) return realFetch(url, opts);
  const method = String(url).split('/').pop(), body = JSON.parse(opts.body);
  calls.push({ method, body });
  if (method === 'sendPhoto' && photoFails) return Response.json({ ok: false, description: 'Bad Request: wrong file identifier/HTTP URL specified' });
  return Response.json({ ok: true, result: true });
};

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(async () => {
  server.close();
  if (process.env.DATABASE_URL) {
    await dbq('DELETE FROM purchases WHERE user_id < 0');
    await dbq('DELETE FROM ledger WHERE user_id < 0');
    await dbq('DELETE FROM users WHERE id < 0');
    process.exit(0);
  }
});

let uidSeq = -(Date.now() % 1e9) - 7e8;
const client = (uid = --uidSeq) => {
  const c = async (method, path, body) => {
    const r = await realFetch(origin + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-dev-user': String(uid) }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  c.uid = uid;
  return c;
};
const hook = body => realFetch(origin + '/bot', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook' }, body: JSON.stringify(body) });
const balance = async c => (await c('GET', '/state')).user.balance;

test('stars shop is retired: no invoice route, every pre-checkout is refused', async () => {
  const c = client();
  await c('GET', '/state');
  assert.equal((await c('POST', '/shop/invoice', { pack: 'p3' })).status, 404);
  calls.length = 0;
  await hook({ pre_checkout_query: { id: 'q1', from: { id: c.uid }, currency: 'XTR', total_amount: 250, invoice_payload: 'pg:1' } });
  const ans = calls.find(x => x.method === 'answerPreCheckoutQuery').body;
  assert.equal(ans.ok, false); assert.match(ans.error_message, /no longer sold/);
});

test('stars: a payment or refund that still arrives never moves money', async () => {
  const c = client();
  await c('GET', '/state');
  await dbq(`INSERT INTO purchases (user_id, pack, stars, coins, status, charge_id) VALUES ($1,'p3',250,6000,'paid',$2)`, [c.uid, `old-${c.uid}`]);
  const { rows: [p] } = await dbq('SELECT id FROM purchases WHERE user_id=$1', [c.uid]);
  const pay = { currency: 'XTR', total_amount: 250, invoice_payload: `pg:${p.id}`, telegram_payment_charge_id: `old-${c.uid}` };
  assert.equal((await hook({ message: { chat: { id: c.uid }, from: { id: c.uid }, successful_payment: pay } })).status, 200);
  assert.equal(await balance(c), 0);
  await hook({ message: { chat: { id: c.uid }, from: { id: c.uid }, refunded_payment: pay } });
  assert.equal(await balance(c), 0);
  const { rows: [after] } = await dbq('SELECT status FROM purchases WHERE id=$1', [p.id]);
  assert.equal(after.status, 'refunded');
  assert.equal((await dbq('SELECT count(*)::int AS n FROM ledger WHERE user_id=$1', [c.uid])).rows[0].n, 0);
});

test('bot: /start asks the language once, the pick is saved and shared with the app', async () => {
  const c = client(), say = text => { calls.length = 0; return hook({ message: { text, chat: { id: c.uid }, from: { id: c.uid, first_name: 'L' } } }); };
  // a welcome is a photo with its text as the caption; treat both kinds of message alike
  const sent = () => calls.filter(x => x.method === 'sendMessage' || x.method === 'sendPhoto').map(x => ({ ...x.body, text: x.body.text ?? x.body.caption }));
  await say('/start');
  assert.deepEqual(sent()[0].reply_markup.keyboard, [[{ text: 'فارسی' }, { text: 'English' }]]);
  assert.equal((await c('GET', '/state')).user.lang, null);
  await say('فارسی');
  assert.ok(sent()[0].reply_markup.remove_keyboard);
  assert.match(sent()[1].text, /پلاس گیمز/);
  const kb = sent()[1].reply_markup.inline_keyboard;
  assert.ok(kb.flat().some(b => b.text.includes('پنالتی')));
  assert.match(kb[0][0].text, /لابی/); // lobby first
  assert.equal(sent()[1].parse_mode, 'HTML');
  assert.equal(sent()[1].photo, 'https://example.test/img/welcome-fa.jpg'); // the Persian banner
  assert.match(sent()[1].text, /سلام L، به پلاس گیمز خوش آمدی/);
  assert.match(sent()[1].text, /هدیه خوش‌آمد/); assert.match(sent()[1].text, /۲۱/); assert.doesNotMatch(sent()[1].text, /سکه/);
  assert.equal(new URL(kb[0][0].web_app.url).searchParams.getAll('game').length, 0);
  assert.deepEqual(kb.flat().filter(b => b.text.includes('پنالتی')).map(b => new URL(b.web_app.url).searchParams.getAll('game')), [['penalty']]);
  assert.equal((await c('GET', '/state')).user.lang, 'fa');
  await say('/start'); // every /start asks the language first, even after a pick; the banner waits for the answer
  assert.equal(sent().length, 1); assert.ok(sent()[0].reply_markup.keyboard); assert.equal(sent()[0].photo, undefined);
  assert.doesNotMatch((await (async () => { await say('فارسی'); return sent()[1].text; })()), /دعوت/); // no invite reward in the welcome
  await say('/terms'); assert.match(sent()[0].text, /دلار/); assert.doesNotMatch(sent()[0].text, /سکه/);
  await say('/language'); assert.ok(sent()[0].reply_markup.keyboard);
  assert.equal((await c('POST', '/lang', { lang: 'en' })).lang, 'en');
  await say('English'); assert.match(sent()[1].text, /Plus Games/); assert.match(sent()[1].photo, /welcome-en\.jpg$/);
  assert.doesNotMatch(sent()[1].text, /invite/i);
  assert.equal((await c('POST', '/lang', { lang: 'de' })).status, 400);
});

test('bot: if the welcome picture fails, the welcome text still arrives', async () => {
  const c = client();
  await c('POST', '/lang', { lang: 'fa' });
  photoFails = true; calls.length = 0;
  await hook({ message: { text: 'فارسی', chat: { id: c.uid }, from: { id: c.uid, first_name: 'M' } } });
  photoFails = false;
  const msg = calls.filter(x => x.method === 'sendMessage').at(-1)?.body; // after the "language saved" note
  assert.match(msg.text, /پلاس گیمز/); assert.ok(msg.reply_markup.inline_keyboard.length);
});

test('webhook secret still guards payment updates', async () => {
  const r = await realFetch(origin + '/bot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: { successful_payment: {} } }) });
  assert.equal(r.status, 401);
});

test('no test player got money out of the bot', async () => {
  const { rows } = await dbq(`SELECT u.id, u.balance, COALESCE(SUM(l.amount),0) AS total FROM users u LEFT JOIN ledger l ON l.user_id=u.id WHERE u.id < 0 GROUP BY u.id`);
  assert.ok(rows.length >= 4);
  for (const u of rows) { assert.equal(Number(u.balance), 0, `user ${u.id}`); assert.equal(Number(u.total), 0); }
});
