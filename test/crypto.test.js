// USD deposits paid with crypto, end to end over HTTP. The payment gateway is replaced by a fake at the fetch layer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.APP_URL = 'https://example.test/index.html';
process.env.PARSPAY_URL = 'https://gw.test';
process.env.PARSPAY_TRC20 = 'TOKEN-TRC20';
process.env.PARSPAY_TRX = 'TOKEN-TRX'; // BEP20 stays unset: that network must not be offered
delete process.env.PARSPAY_BEP20;
const { default: app } = await import('../server.js');
const { rot13, toHex, scramble } = await import('../lib/crypto.js');
const dbq = async (sql, p) => (await (await import('../lib/db.js')).getDb()).query(sql, p);

// ---- fake gateway ----
const realFetch = globalThis.fetch, hits = [], tx = new Map();
let nextTx = 5000, startFails = false, verifyDown = false;
globalThis.fetch = async (url, opts = {}) => {
  if (!String(url).startsWith('https://gw.test/')) return realFetch(url, opts);
  const path = new URL(url).pathname;
  const body = opts.body instanceof FormData ? Object.fromEntries(opts.body) : opts.body;
  hits.push({ path, body, headers: opts.headers });
  if (path === '/service/start') {
    if (startFails) return Response.json({ status: 0 });
    const transaction = String(++nextTx);
    tx.set(transaction, { account: body.account, paid: false, usd: body.amount, paidUsd: body.amount });
    return Response.json({ Status: 1, status: 1, pg: 'x', transaction, fid: body.fid, secret: 's' });
  }
  if (path === '/ws/getconfig') {
    // the body is hex(rot13("tid=..&account=..")); decode it the way the gateway would
    const plain = rot13(Buffer.from(body, 'hex').toString());
    const f = Object.fromEntries(new URLSearchParams(plain));
    assert.ok(tx.has(f.tid) && f.account === tx.get(f.tid).account);
    return Response.json({ status: 1, message: '', data: { time: 1, order_id: 'x', amount_buy: 60000, amount_toman: 1, amount_usdt: tx.get(f.tid).usd, callback: 'c', wallet: `TWALLET${f.tid}`, wallet_qr: 'https://gw.test/qr.png' } });
  }
  if (path === '/service/verify') {
    if (verifyDown) throw new Error('network down');
    const t = tx.get(body.transaction);
    assert.equal(body.account, t.account);
    return Response.json(t.paid ? { status: 1, updated_amount_usd: t.paidUsd, cardNumber: 'TUSER' } : { status: 0 });
  }
  throw new Error('unexpected gateway call ' + path);
};

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(async () => {
  server.close();
  if (process.env.DATABASE_URL) {
    await dbq('DELETE FROM crypto_payments WHERE user_id < 0');
    await dbq('DELETE FROM bonuses WHERE user_id < 0');
    await dbq('DELETE FROM ledger WHERE user_id < 0');
    await dbq('DELETE FROM users WHERE id < 0');
    process.exit(0);
  }
});

let uidSeq = -(Date.now() % 1e9) - 9e8;
const client = (uid = --uidSeq) => {
  const c = async (method, path, body) => {
    const r = await realFetch(origin + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-dev-user': String(uid) }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  c.uid = uid;
  return c;
};
const balance = async c => (await c('GET', '/state')).user.balance;
const money = async c => { const u = (await c('GET', '/state')).user; return [u.cash, u.bonus]; };
const settleGateway = (id, over = {}) => Object.assign(tx.get(String(id)), { paid: true }, over);
const unthrottle = id => dbq('UPDATE crypto_payments SET checked_at = NULL WHERE id=$1', [id]);

test('scramble: ROT13 then hex, same as the gateway documents', () => {
  assert.equal(rot13('tid=7381&account=01BA'), 'gvq=7381&nppbhag=01ON');
  assert.equal(toHex('gvq='), '6776713d'); // the first bytes of the gateway's sample output
  assert.equal(scramble({ tid: '7381' }), '6776713d37333831');
});

test('config: only networks with a merchant token are offered; deposit limits and presets in dollars', async () => {
  const s = await client()('GET', '/state');
  assert.deepEqual(s.config.crypto.map(n => n.id), ['trc20', 'trx']);
  assert.deepEqual(s.config.deposit, { min: 10, max: 1000, presets: [10, 25, 50, 100, 250] });
  assert.equal(s.config.shop, undefined); assert.equal(s.user.balance, 0); // every player starts at $0
});

test('order: opens a gateway transaction in USD with the right token, returns the wallet, reuses it while unpaid', async () => {
  const c = client();
  hits.length = 0;
  const a = await c('POST', '/crypto/order', { amount: 25, network: 'trc20' });
  assert.equal(a.error, undefined); // (the client helper lets the order's own "status" win over the HTTP status)
  assert.deepEqual([a.status, a.wallet, a.usd, a.coins, a.pack], ['pending', `TWALLET${nextTx}`, 25, undefined, undefined]);
  assert.equal(a.amount, '25.00'); assert.equal(a.qr, 'https://gw.test/qr.png');
  const start = hits.find(h => h.path === '/service/start').body;
  assert.equal(start.account, 'TOKEN-TRC20'); assert.equal(start.currency, 'usd'); assert.equal(start.amount, '25.00');
  assert.equal(start.userid, String(c.uid)); assert.equal(start.site, 'Plus Games');
  assert.equal(start.callback, 'https://example.test/crypto/callback'); assert.match(start.fid, /^pg[a-z0-9]+$/);
  assert.equal(hits.find(h => h.path === '/ws/getconfig').headers['content-type'], 'application/parspay');
  const b = await c('POST', '/crypto/order', { amount: 25, network: 'trc20' });
  assert.equal(b.id, a.id);
  assert.equal(hits.filter(h => h.path === '/service/start').length, 1);
  const x = await c('POST', '/crypto/order', { amount: 25, network: 'trx' }); // another network: its own token and transaction
  assert.notEqual(x.id, a.id); assert.equal(hits.filter(h => h.path === '/service/start').at(-1).body.account, 'TOKEN-TRX');
  assert.equal(await balance(c), 0); // an order alone gives nothing
});

test('order: bad amount, unknown or unconfigured network are refused; a gateway failure is a clean 502 with no row', async () => {
  const c = client();
  for (const body of [{ amount: 5, network: 'trc20' }, { amount: 1001, network: 'trc20' }, { amount: 10.5, network: 'trc20' }, { amount: '25', network: 'trc20' }, { network: 'trc20' },
    { amount: 10, network: 'bep20' }, { amount: 10, network: '__proto__' }, { amount: 10 }])
    assert.equal((await c('POST', '/crypto/order', body)).status, 400, JSON.stringify(body));
  startFails = true;
  assert.equal((await c('POST', '/crypto/order', { amount: 10, network: 'trc20' })).status, 502);
  startFails = false;
  assert.equal((await dbq('SELECT id FROM crypto_payments WHERE user_id=$1', [c.uid])).rows.length, 0);
});

test('payment: stays pending until the gateway says paid, then credits exactly once', async () => {
  const c = client();
  const { id } = await c('POST', '/crypto/order', { amount: 25, network: 'trc20' });
  assert.equal((await c('GET', `/crypto/order/${id}`)).status, 'pending');
  assert.equal(await balance(c), 0);
  settleGateway(nextTx);
  await unthrottle(id);
  const rs = await Promise.all([c('GET', `/crypto/order/${id}`), c('GET', `/crypto/order/${id}`), c('GET', `/crypto/order/${id}`)]);
  assert.ok(rs.every(r => r.status === 'paid' || r.status === 'pending'));
  await unthrottle(id);
  const done = await c('GET', `/crypto/order/${id}`);
  assert.deepEqual([done.status, done.usd, done.balance], ['paid', 25, 50]);
  await c('GET', `/crypto/order/${id}`);
  assert.deepEqual(await money(c), [25, 25]); // $25 cash + the 100% first-deposit bonus
  const w = await c('GET', '/wallet');
  assert.deepEqual(w.items.filter(i => i.kind === 'deposit').map(i => [i.wallet, i.amount]), [['cash', 25]]);
  assert.deepEqual(w.items.filter(i => i.kind === 'bonus_grant').map(i => [i.wallet, i.amount]), [['bonus', 25]]);
});

test('bonus: a big first deposit is matched up to $50; a second deposit gets no bonus', async () => {
  const c = client();
  const a = await c('POST', '/crypto/order', { amount: 100, network: 'trc20' });
  settleGateway(nextTx); await unthrottle(a.id);
  assert.equal((await c('GET', `/crypto/order/${a.id}`)).status, 'paid');
  assert.deepEqual(await money(c), [100, 50]);
  const b = await c('POST', '/crypto/order', { amount: 50, network: 'trc20' });
  settleGateway(nextTx); await unthrottle(b.id);
  assert.equal((await c('GET', `/crypto/order/${b.id}`)).status, 'paid');
  assert.deepEqual(await money(c), [150, 50]);
  const { rows } = await dbq('SELECT kind, amount, status FROM bonuses WHERE user_id=$1', [c.uid]);
  assert.deepEqual(rows.map(r => [r.kind, Number(r.amount), r.status]), [['first_deposit', 5000, 'active']]);
});

test('polling is spaced: a second check inside 3 seconds does not call the gateway again', async () => {
  const c = client();
  const { id } = await c('POST', '/crypto/order', { amount: 10, network: 'trx' });
  await unthrottle(id);
  hits.length = 0;
  await c('GET', `/crypto/order/${id}`); await c('GET', `/crypto/order/${id}`); await c('GET', `/crypto/order/${id}`);
  assert.equal(hits.filter(h => h.path === '/service/verify').length, 1);
});

test('payment: someone else cannot read or poll the order', async () => {
  const c = client(), other = client();
  const { id } = await c('POST', '/crypto/order', { amount: 10, network: 'trc20' });
  assert.equal((await other('GET', `/crypto/order/${id}`)).status, 404);
  assert.equal((await c('GET', '/crypto/order/abc')).status, 400);
});

test('payment: an underpayment does not credit; the full amount later does', async () => {
  const c = client();
  const { id } = await c('POST', '/crypto/order', { amount: 25, network: 'trc20' });
  settleGateway(nextTx, { paidUsd: '2.00' });
  await unthrottle(id);
  assert.equal((await c('GET', `/crypto/order/${id}`)).status, 'pending');
  assert.equal(await balance(c), 0);
  tx.get(String(nextTx)).paidUsd = '25.00';
  await unthrottle(id);
  assert.equal((await c('GET', `/crypto/order/${id}`)).status, 'paid');
  assert.deepEqual(await money(c), [25, 25]); // $25 cash + the 100% first-deposit bonus
});

test('payment: a gateway outage while polling is not an error, the order just stays pending', async () => {
  const c = client();
  const { id } = await c('POST', '/crypto/order', { amount: 10, network: 'trc20' });
  verifyDown = true; await unthrottle(id);
  const r = await c('GET', `/crypto/order/${id}`);
  verifyDown = false;
  assert.equal(r.status, 'pending');
});

test('callback: only names the order, the credit still comes from service/verify', async () => {
  const c = client();
  const a = await c('POST', '/crypto/order', { amount: 25, network: 'trc20' });
  const post = (body, ctype = 'application/x-www-form-urlencoded') => realFetch(origin + '/crypto/callback', { method: 'POST', headers: { 'content-type': ctype }, body });
  const tidA = String(nextTx);
  // a forged callback while the gateway says unpaid: nothing happens
  assert.equal((await post(`transaction=${tidA}&status=1&amount=999`)).status, 200);
  assert.equal(await balance(c), 0);
  // junk and unknown ids are harmless
  assert.equal((await post('transaction=%27%3B--')).status, 200);
  assert.equal((await post('{}', 'application/json')).status, 200);
  assert.equal((await post('transaction=424242')).status, 200);
  assert.equal(await balance(c), 0);
  // the gateway really has the payment: the callback triggers the check, even right after another one
  settleGateway(tidA);
  assert.equal((await post(`transaction=${tidA}`)).status, 200);
  assert.deepEqual(await money(c), [25, 25]); // $25 cash + the 100% first-deposit bonus
  assert.equal((await post(`transaction=${tidA}`)).status, 200);
  assert.deepEqual(await money(c), [25, 25]); // $25 cash + the 100% first-deposit bonus
  assert.equal((await c('GET', `/crypto/order/${a.id}`)).status, 'paid');
});

test('ledger invariant holds per wallet through crypto deposits', async () => {
  const { rows } = await dbq(`SELECT u.id, u.balance, u.bonus,
      COALESCE(SUM(l.amount) FILTER (WHERE l.wallet='cash'),0) AS cash, COALESCE(SUM(l.amount) FILTER (WHERE l.wallet='bonus'),0) AS bonus_sum
    FROM users u LEFT JOIN ledger l ON l.user_id=u.id WHERE u.id < 0 GROUP BY u.id`);
  assert.ok(rows.length > 5);
  for (const u of rows) {
    assert.equal(Number(u.balance), Number(u.cash), `user ${u.id}`); assert.equal(Number(u.bonus), Number(u.bonus_sum), `user ${u.id} bonus`);
    assert.ok(Number(u.balance) >= 0 && Number(u.bonus) >= 0);
  }
});
