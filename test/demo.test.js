// Free demo mode: 1,000 play coins, bets from coins only, no deposits or withdrawals, and demo rounds never count as money.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
delete process.env.BOT_TOKEN;
process.env.PAYOUT_URL = 'https://pay.test/wsm/withdraw';
process.env.PAYOUT_TRC20 = 'tok-trc';
process.env.PARSPAY_URL = 'https://gw.test';
process.env.PARSPAY_TRC20 = 'tok-dep';

const realFetch = globalThis.fetch;
const gatewayCalls = [];
globalThis.fetch = async (url, init) => {
  if (/^https:\/\/(pay|gw)\.test\//.test(String(url))) { gatewayCalls.push(String(url)); return new Response('{"status":0}', { status: 200 }); }
  return realFetch(url, init);
};

const { default: app } = await import('../server.js');
const { getDb } = await import('../lib/db.js');
const { creditDeposit } = await import('../lib/core.js');
const db = await getDb();

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => server.close());

let uidSeq = -(Date.now() % 1e9) - 7e8;
const client = (uid = --uidSeq) => {
  const c = async (method, path, body) => {
    const r = await realFetch(origin + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-dev-user': String(uid) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  c.uid = uid;
  return c;
};
const row = async uid => (await db.query('SELECT balance, bonus, coins, mode FROM users WHERE id=$1', [uid])).rows[0];
const ledgerCount = async uid => Number((await db.query('SELECT count(*) AS n FROM ledger WHERE user_id=$1', [uid])).rows[0].n);
// play a Penalty round in the current mode: bet, one shot, then cash out or lose
async function playPenalty(c, bet) {
  const r = await c('POST', '/penalty/bet', { bet });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = await c('POST', '/penalty/shoot', { zone: 0, shot: 0 });
  if (s.body.game.status === 'active') return c('POST', '/penalty/cashout', {});
  return s;
}

test('a new player has 1,000 demo coins and starts in real mode with $0', async () => {
  const c = client();
  const { body } = await c('GET', '/state');
  assert.equal(body.user.mode, 'real');
  assert.equal(body.user.coins, 1000);
  assert.equal(body.user.balance, 0);
  assert.equal(body.config.demoStart, 1000);
});

test('demo bets come from coins only: no cash, no bonus, no ledger rows', async () => {
  const c = client();
  await c('GET', '/state');
  await db.tx(q => creditDeposit(q, c.uid, 2000)); // $20 cash + $20 bonus that must stay untouched
  const before = await row(c.uid), rows = await ledgerCount(c.uid);
  assert.equal((await c('POST', '/mode', { mode: 'demo' })).body.balance, 1000);
  const st = await c('GET', '/state');
  assert.equal(st.body.user.mode, 'demo');
  assert.equal(st.body.user.balance, 1000);

  const r = await c('POST', '/penalty/bet', { bet: 50 });
  assert.equal(r.body.balance, 950);
  assert.equal(r.body.game.demo, true);
  assert.equal(Number((await row(c.uid)).coins), 95000);
  const end = await c('POST', '/penalty/shoot', { zone: 0, shot: 0 });
  if (end.body.game.status === 'active') await c('POST', '/penalty/cashout', {});

  const after = await row(c.uid);
  assert.equal(Number(after.balance), Number(before.balance), 'cash untouched');
  assert.equal(Number(after.bonus), Number(before.bonus), 'bonus untouched');
  assert.equal(await ledgerCount(c.uid), rows, 'no ledger rows for demo play');
  const { rows: [b] } = await db.query(`SELECT wagered FROM bonuses WHERE user_id=$1 AND status='active'`, [c.uid]);
  assert.equal(Number(b.wagered), 0, 'demo bets do not count toward bonus wagering');
});

test('real bets still use dollars after switching back', async () => {
  const c = client();
  await c('GET', '/state');
  await db.tx(q => creditDeposit(q, c.uid, 1000));
  await c('POST', '/mode', { mode: 'demo' });
  await playPenalty(c, 10);
  await c('POST', '/mode', { mode: 'real' });
  const r = await c('POST', '/penalty/bet', { bet: 1 });
  assert.equal(r.body.game.demo, false);
  assert.equal(r.body.balance, 19); // $10 cash + $10 bonus − $1
});

test('demo mode refuses deposits and withdrawals', async () => {
  const c = client();
  await c('GET', '/state');
  await c('POST', '/mode', { mode: 'demo' });
  gatewayCalls.length = 0;
  const d = await c('POST', '/crypto/order', { amount: 10, network: 'trc20' });
  assert.equal(d.status, 403);
  const w = await c('POST', '/withdraw', { amount: 10, network: 'trc20', wallet: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' });
  assert.equal(w.status, 403);
  assert.equal(gatewayCalls.length, 0, 'the gateway is never called');
});

test('the mode cannot change in the middle of a round', async () => {
  const c = client();
  await c('GET', '/state');
  await c('POST', '/mode', { mode: 'demo' });
  await c('POST', '/penalty/bet', { bet: 5 });
  const r = await c('POST', '/mode', { mode: 'real' });
  assert.equal(r.status, 409);
  assert.equal(r.body.activeGame, 'penalty');
  assert.equal((await row(c.uid)).mode, 'demo');
  assert.equal((await c('POST', '/mode', { mode: 'demo' })).status, 200, 'staying in the same mode is fine');
  assert.equal((await c('POST', '/mode', { mode: 'other' })).status, 400);
});

test('not enough coins, then a free refill (only when they run out)', async () => {
  const c = client();
  await c('GET', '/state');
  await c('POST', '/mode', { mode: 'demo' });
  assert.equal((await c('POST', '/demo/refill', {})).status, 400, 'no refill while coins are left');
  await db.query('UPDATE users SET coins = 50 WHERE id=$1', [c.uid]); // 0.50 coins left
  const bet = await c('POST', '/penalty/bet', { bet: 1 });
  assert.equal(bet.status, 400);
  assert.equal(bet.body.error, 'Not enough coins');
  const r = await c('POST', '/demo/refill', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.coins, 1000);
  assert.equal(Number((await row(c.uid)).coins), 100000);
});

test('Mines bet change in demo moves coins, not dollars', async () => {
  const c = client();
  await c('GET', '/state');
  await c('POST', '/mode', { mode: 'demo' });
  await c('POST', '/mines/bet', { bet: 10 });
  const r = await c('POST', '/mines/bet', { bet: 25 });
  assert.equal(r.status, 200);
  assert.equal(r.body.balance, 975);
  assert.equal(await ledgerCount(c.uid), 0);
});

test('demo rounds never count as money: withdrawal wagering, leaderboard, history', async () => {
  const c = client();
  await c('GET', '/state');
  await db.tx(q => creditDeposit(q, c.uid, 2000));
  await db.query(`INSERT INTO crypto_payments (user_id, pack, network, usd_cents, coins, fid, tid, wallet, status) VALUES ($1,'deposit','trc20',2000,2000,$2,'t','w','paid')`, [c.uid, `fd${c.uid}`]);
  await c('POST', '/mode', { mode: 'demo' });
  for (let i = 0; i < 3; i++) await playPenalty(c, 100); // 300 coins wagered in demo
  await c('POST', '/mode', { mode: 'real' });
  const w = await c('GET', '/withdraw');
  assert.equal(w.body.wagerLeft, 20, 'demo play does not clear the $20 still to wager');

  const { rows: [g] } = await db.query(`SELECT count(*) AS n FROM games WHERE user_id=$1 AND demo`, [c.uid]);
  assert.ok(Number(g.n) >= 3);
  const lb = await c('GET', '/leaderboard');
  assert.ok(!lb.body.top.some(p => p.me), 'demo profit is not on the leaderboard');
  const hist = await c('GET', '/history');
  assert.equal(hist.body.games.length, 0, 'real-mode history shows no demo rounds');
  await c('POST', '/mode', { mode: 'demo' });
  assert.ok((await c('GET', '/history')).body.games.every(x => x.demo), 'demo history shows demo rounds');
});

test('demo play never unlocks a referral reward (that one is real bonus money)', async () => {
  const inviter = client();
  await inviter('GET', '/state');
  const uid = --uidSeq;
  const r = await realFetch(origin + '/api/state', { headers: { 'x-dev-user': String(uid), 'x-dev-start': `ref_${inviter.uid}` } });
  assert.equal(r.status, 200);
  const friend = client(uid);
  await db.tx(q => creditDeposit(q, uid, 2000)); // deposited $20: the reward needs $20 played with real money
  await friend('POST', '/mode', { mode: 'demo' });
  for (let i = 0; i < 3; i++) await playPenalty(friend, 100);
  const { rows: [ref] } = await db.query('SELECT status FROM referrals WHERE invitee=$1', [uid]);
  assert.equal(ref.status, 'pending');
  assert.equal(Number((await row(inviter.uid)).bonus), 0, 'inviter got nothing');
});
