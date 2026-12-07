// Withdrawals (lib/payouts.js): the rules, the money holds, admin approval and every way the gateway can answer.
// The gateway is faked by intercepting fetch; no test ever reaches a real payout endpoint.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
delete process.env.BOT_TOKEN; // no Telegram messages from tests
process.env.PAYOUT_URL = 'https://pay.test/wsm/withdraw';
process.env.PAYOUT_TRC20 = 'tok-trc';
process.env.PAYOUT_BEP20 = 'tok-bep';
delete process.env.PAYOUT_TRX;
const ADMIN = 777000111;
process.env.ADMIN_IDS = String(ADMIN);

const calls = [];
let answer; // what the fake gateway does next
const reply = (body, status = 200) => () => new Response(body, { status });
const ok = reply('{"status":1,"message":"Withdraw added."}');
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://pay.test/')) return realFetch(url, init);
  calls.push(Object.fromEntries(new URLSearchParams(String(init.body))));
  return answer();
};

const { default: app } = await import('../server.js');
const { getDb } = await import('../lib/db.js');
const { creditDeposit } = await import('../lib/core.js');
const { addressOk } = await import('../lib/payouts.js');
const db = await getDb();

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => server.close());

let uidSeq = -(Date.now() % 1e9) - 9e8;
const client = (uid = --uidSeq) => {
  const c = async (method, path, body) => {
    const r = await realFetch(origin + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-dev-user': String(uid) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  c.uid = uid;
  return c;
};
const admin = client(ADMIN);
const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';
const cash = async c => (await c('GET', '/state')).body.user.cash;

// A player who paid in `dollars` on a network and has already played it once (rounds inserted directly).
async function player({ dollars = 100, network = 'trc20', played = true } = {}) {
  const c = client();
  await c('GET', '/state');
  await db.tx(async q => {
    await creditDeposit(q, c.uid, dollars * 100);
    await q(`INSERT INTO crypto_payments (user_id, pack, network, usd_cents, coins, fid, tid, wallet, status) VALUES ($1,'deposit',$2,$3,$4,$5,'t','w','paid')`,
      [c.uid, network, dollars * 100, dollars * 100, `f${c.uid}`]);
    if (played) await q(`INSERT INTO games (user_id, game, bet, status, mult_x100, seed, seed_hash) VALUES ($1,'mines',$2,'busted',0,'s','h')`, [c.uid, dollars * 100]);
  });
  return c;
}
const ask = (c, amount, extra = {}) => c('POST', '/withdraw', { amount, network: 'trc20', wallet: TRON, ...extra });
const act = (id, action) => admin('POST', `/admin/withdrawals/${id}`, { action });
const statusOf = async id => (await db.query('SELECT status FROM withdrawals WHERE id=$1', [id])).rows[0].status;
const ledgerOk = async c => {
  const { rows: [r] } = await db.query(`SELECT u.balance, u.bonus, (SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=u.id AND wallet='cash')::bigint AS c,
    (SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=u.id AND wallet='bonus')::bigint AS b FROM users u WHERE id=$1`, [c.uid]);
  assert.deepEqual([Number(r.balance), Number(r.bonus)], [Number(r.c), Number(r.b)]);
};

test('wallet addresses are checked, checksum included', () => {
  assert.ok(addressOk('trc20', TRON));
  assert.ok(addressOk('trx', TRON));
  assert.ok(!addressOk('trc20', TRON.slice(0, -1) + 'u'), 'one wrong letter');
  assert.ok(!addressOk('trc20', EVM));
  assert.ok(addressOk('bep20', EVM));
  for (const bad of ['', null, 'T123', '0x123', `${TRON} `]) assert.ok(!addressOk('trc20', bad));
});

test('rules: minimum, address, network, wagering and cash', async () => {
  const c = await player();
  for (const [body, msg] of [
    [{ amount: 9.99 }, /minimum withdrawal is \$10/],
    [{ amount: '20' }, /amount in dollars/],
    [{ amount: 10.001 }, /amount in dollars/],
    [{ amount: 20, wallet: 'TXnotanaddress' }, /address is not valid/],
    [{ amount: 20, network: 'trx' }, /not available on this network/],
    [{ amount: 20, network: 'bep20', wallet: EVM }, /network you deposited with/],
    [{ amount: 500 }, /Not enough cash/],
  ]) {
    const r = await c('POST', '/withdraw', { network: 'trc20', wallet: TRON, ...body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, msg);
  }
  const fresh = await player({ played: false });
  assert.match((await ask(fresh, 20)).body.error, /Bet \$100\.00 more/);
  assert.equal(await cash(fresh), 100);
  assert.equal(await cash(c), 100);
});

test('a request takes the cash at once, cancels the bonus, and cancelling it returns only the cash', async () => {
  const c = await player(); // first deposit: $100 cash + $50 bonus
  assert.equal((await c('GET', '/state')).body.user.bonus, 50);
  const r = await ask(c, 30, { rid: 'request-0001' });
  assert.equal(r.status, 200, r.body.error);
  assert.deepEqual([r.body.amount, r.body.fee, r.body.receive, r.body.status], [30, 1, 29, 'pending']);
  const u = (await c('GET', '/state')).body.user;
  assert.deepEqual([u.cash, u.bonus, u.bonusInfo], [70, 0, null]);
  assert.equal((await ask(c, 30, { rid: 'request-0001' })).body.id, r.body.id, 'a retried request is the same one');
  assert.match((await ask(c, 20)).body.error, /already have a withdrawal/);
  assert.equal(await cash(c), 70);

  const other = await player();
  assert.equal((await other('POST', `/withdraw/${r.body.id}/cancel`, {})).status, 404, 'only the owner may cancel');
  assert.equal((await c('POST', `/withdraw/${r.body.id}/cancel`, {})).body.status, 'cancelled');
  assert.equal((await c('POST', `/withdraw/${r.body.id}/cancel`, {})).status, 409);
  assert.equal((await act(r.body.id, 'approve')).status, 409, 'a cancelled request can never be paid');
  assert.equal(await cash(c), 100);
  await ledgerOk(c);
});

test('only admins see or decide requests', async () => {
  const c = await player();
  const { body } = await ask(c, 20);
  assert.equal((await c('GET', '/admin/withdrawals')).status, 404);
  assert.equal((await c('POST', `/admin/withdrawals/${body.id}`, { action: 'approve' })).status, 404);
  assert.equal((await c('GET', '/state')).body.user.admin, false);
  assert.equal((await admin('GET', '/state')).body.user.admin, true);
  const item = (await admin('GET', '/admin/withdrawals')).body.items.find(w => w.id === body.id);
  assert.deepEqual([item.wallet, item.receive, item.deposited, item.newAddress], [TRON, 19, 100, true]);
  assert.equal(calls.length, 0, 'asking sends nothing to the gateway');
});

test('approving sends exactly one payout with the documented fields', async () => {
  const c = await player();
  const { body } = await ask(c, 60); // from $50 there is no fee
  let release;
  answer = () => new Promise(r => { release = () => r(ok()); });
  calls.length = 0;
  const first = act(body.id, 'approve');
  while (!release) await new Promise(r => setTimeout(r, 10));
  assert.equal((await act(body.id, 'approve')).status, 409, 'double tap');
  assert.equal((await act(body.id, 'reject')).status, 409, 'cannot refund while it is being sent');
  assert.equal((await c('POST', `/withdraw/${body.id}/cancel`, {})).status, 409);
  release();
  assert.equal((await first).body.status, 'sent');
  assert.deepEqual(calls, [{ account: 'tok-trc', 'DepositeForm[amount]': '60.00', 'DepositeForm[dest_wallet]': TRON, 'DepositeForm[description]': `withdrawal ${body.id}` }]);
  for (const a of ['approve', 'reject', 'paid', 'unpaid']) assert.equal((await act(body.id, a)).status, 409, a);
  assert.equal(await cash(c), 40);
  await ledgerOk(c);
});

test('a clear refusal can be retried or refunded', async () => {
  const c = await player();
  const { body } = await ask(c, 20);
  answer = reply('{"status":0,"message":"Insufficient balance"}');
  const r = await act(body.id, 'approve');
  assert.deepEqual([r.body.status, r.body.message], ['failed', 'Insufficient balance']);
  assert.equal((await c('GET', '/withdraw')).body.open.status, 'processing', 'the player does not see operator errors');
  assert.equal((await c('POST', `/withdraw/${body.id}/cancel`, {})).status, 409);
  answer = reply(''); // bad token
  assert.equal((await act(body.id, 'approve')).body.status, 'failed');
  assert.equal((await act(body.id, 'reject')).body.status, 'rejected');
  assert.equal(await cash(c), 100);
  await ledgerOk(c);
});

test('an unclear answer is never re-sent or refunded until an admin has checked', async () => {
  for (const broken of [
    () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); },
    () => { throw new Error('socket hang up'); },
    reply('<html>Bad gateway</html>', 502),
    reply('<html>not the endpoint</html>'),
    reply('{"status":1}', 500),
    reply('{"hello":"world"}'),
    reply('{"status":"","message":""}'),
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.test' } }),
  ]) {
    const c = await player();
    const { body } = await ask(c, 20);
    answer = broken; calls.length = 0;
    assert.equal((await act(body.id, 'approve')).body.status, 'unknown');
    for (const a of ['approve', 'reject']) assert.equal((await act(body.id, a)).status, 409, a);
    assert.equal((await c('POST', `/withdraw/${body.id}/cancel`, {})).status, 409);
    assert.equal(calls.length, 1);
    assert.equal(await cash(c), 80);
    assert.equal((await act(body.id, 'unpaid')).body.status, 'failed');
    assert.equal((await act(body.id, 'reject')).body.status, 'rejected');
    assert.equal(await cash(c), 100);
  }
  const c = await player();
  const { body } = await ask(c, 20);
  answer = reply('oops'); await act(body.id, 'approve');
  assert.equal((await act(body.id, 'paid')).body.status, 'sent');
  assert.equal(await cash(c), 80);
});

test('a request stuck in "sending" (server died) can be resolved only after two minutes', async () => {
  const c = await player();
  const { body } = await ask(c, 20);
  await db.query(`UPDATE withdrawals SET status='sending', decided_at=now() WHERE id=$1`, [body.id]);
  assert.equal((await act(body.id, 'paid')).status, 409);
  await db.query(`UPDATE withdrawals SET decided_at = now() - interval '3 minutes' WHERE id=$1`, [body.id]);
  assert.equal((await admin('GET', '/admin/withdrawals')).body.items.find(w => w.id === body.id).status, 'unknown');
  assert.equal((await act(body.id, 'approve')).status, 409, 'never re-sent directly');
  assert.equal((await act(body.id, 'paid')).status, 200);
  assert.equal(await statusOf(body.id), 'sent');
});

test('parallel requests never take more than one withdrawal', async () => {
  const c = await player();
  const out = await Promise.all([ask(c, 100), ask(c, 100), ask(c, 100)]);
  assert.equal(out.filter(r => r.status === 200).length, 1);
  assert.equal(await cash(c), 0);
  await ledgerOk(c);
});
