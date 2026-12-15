// Reports: the six key numbers by day and week, per payment method, player behaviour, and the weekly Telegram report.
// Runs on in-memory PGlite. Telegram is faked: nothing leaves this process.
import test from 'node:test';
import assert from 'node:assert/strict';

delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.ADMIN_IDS = '555';

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  if (!String(url).startsWith('https://api.telegram.org/')) return realFetch(url, opts);
  sent.push(JSON.parse(opts.body ?? '{}'));
  return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const { getDb } = await import('../lib/db.js');
const Rp = await import('../lib/admin/reports.js');
const db = await getDb();
const q = db.query;
const TZ = 'UTC';

// fixed dates so weeks are predictable: 2026-12-05 is a Saturday
const at = (d, h = 12) => `${d}T${String(h).padStart(2, '0')}:00:00Z`;
let seq = 7_000_000, fid = 0;
const user = async (d, name = 'P') => { const id = ++seq; await q(`INSERT INTO users (id, first_name, balance, created_at) VALUES ($1,$2,0,$3)`, [id, name, at(d)]); return id; };
const round = (u, d, { demo = false, bet = 100, payout = 0 } = {}) => q(`INSERT INTO games (user_id, game, bet, mines, status, payout, seed, seed_hash, demo, created_at, ended_at)
  VALUES ($1,'penalty',$2,'{}','busted',$3,'s','h',$4,$5,$5)`, [u, bet, payout, demo, at(d)]);
const deposit = async (u, d, cents, network = 'trc20') => {
  await q(`INSERT INTO crypto_payments (user_id, pack, network, usd_cents, coins, fid, tid, wallet, status, paid_at, created_at)
    VALUES ($1,'deposit',$2,$3,1,$4,'t','w','paid',$5,$5)`, [u, network, cents, `f${++fid}`, at(d)]);
  await q(`INSERT INTO ledger (user_id, kind, wallet, amount, balance_after, created_at) VALUES ($1,'deposit','cash',$2,0,$3)`, [u, cents, at(d)]);
};
const withdraw = (u, d, cents, status = 'sent', network = 'bep20') => q(`INSERT INTO withdrawals (user_id, network, wallet, amount_cents, fee_cents, status, sent_at, created_at)
  VALUES ($1,$2,'0xabc',$3,100,$4,$5,$6)`, [u, network, cents, status, status === 'sent' ? at(d, 14) : null, at(d)]);

const R = { from: '2026-12-05', to: '2026-12-11', prevFrom: '2026-11-28', prevTo: '2026-12-04' };

const a = await user('2026-11-30'), b = await user('2026-12-05'), c = await user('2026-12-06'), dUser = await user('2026-12-10');
await round(a, '2026-12-01');                      // previous week only
await round(b, '2026-12-05'); await round(b, '2026-12-05'); await round(b, '2026-12-07');
await round(c, '2026-12-06', { demo: true });      // demo still counts as "played", not as real money
await deposit(a, '2026-12-02', 1000);              // previous week
await deposit(b, '2026-12-05', 2000); await deposit(b, '2026-12-08', 500, 'bep20');
await deposit(c, '2026-12-09', 1500, 'trx');
await withdraw(b, '2026-12-09', 1200);
await withdraw(dUser, '2026-12-10', 300, 'rejected', 'trc20'); // refused: not a withdrawal

test('the six key numbers for the period, all time, and vs the period before', async () => {
  const s = await Rp.summary(q, TZ, R);
  assert.deepEqual(
    [s.range.joined, s.range.played, s.range.playedReal, s.range.depositors, s.range.deposits, s.range.withdrawers, s.range.withdrawals],
    [3, 2, 1, 2, 40, 1, 12]);
  assert.equal(s.range.depositCount, 3);
  assert.equal(s.range.net, 28);
  assert.deepEqual([s.previous.joined, s.previous.played, s.previous.depositors, s.previous.deposits], [1, 1, 1, 10]);
  assert.equal(s.change.deposits, 300);
  assert.deepEqual([s.allTime.joined, s.allTime.played, s.allTime.depositors, s.allTime.deposits, s.allTime.withdrawers, s.allTime.withdrawals], [4, 3, 3, 50, 1, 12]);
});

test('day by day, newest first, and a player counts once per day', async () => {
  const s = await Rp.summary(q, TZ, R);
  assert.equal(s.daily.length, 7);
  assert.equal(s.daily[0].d, '2026-12-11');
  const d5 = s.daily.find(x => x.d === '2026-12-05');
  assert.deepEqual([d5.joined, d5.played, d5.depositors, d5.deposits, d5.firstDeposits], [1, 1, 1, 20, 1]);
  const d8 = s.daily.find(x => x.d === '2026-12-08');
  assert.deepEqual([d8.depositors, d8.deposits, d8.firstDeposits], [1, 5, 0]);
});

test('weeks run Saturday to Friday', async () => {
  const s = await Rp.summary(q, TZ, R);
  assert.deepEqual(s.weekly.map(w => w.week), ['2026-12-05']);
  assert.deepEqual([s.weekly[0].played, s.weekly[0].depositors, s.weekly[0].deposits], [2, 2, 40]);
  assert.deepEqual(Rp.lastWeek('2026-12-12'), { from: '2026-12-05', to: '2026-12-11' }); // on a Saturday
  assert.deepEqual(Rp.lastWeek('2026-12-15'), { from: '2026-12-05', to: '2026-12-11' }); // on a Tuesday
});

test('CSV of the daily and weekly numbers', async () => {
  const s = await Rp.summary(q, TZ, R);
  const daily = Rp.csv(s).trim().split('\n'), weekly = Rp.csv(s, 'week').trim().split('\n');
  assert.equal(daily.length, 8);
  assert.match(daily[0], /^date,joined,played/);
  assert.match(weekly[1], /^2026-12-05,3,2,1,2,40\.00,3,1,12\.00,1,28\.00$/);
});

test('deposits and withdrawals per payment method', async () => {
  const p = await Rp.payments(q, TZ, R);
  const by = Object.fromEntries(p.deposits.map(x => [x.network, x]));
  assert.deepEqual([by.trc20.total, by.bep20.total, by.trx.total], [20, 5, 15]);
  assert.equal(by.trc20.label, 'USDT · TRC20');
  const w = Object.fromEntries(p.withdrawals.map(x => [x.network, x]));
  assert.deepEqual([w.bep20.sent, w.bep20.total, w.bep20.fees], [1, 12, 1]);
  assert.deepEqual([w.trc20.sent, w.trc20.refused, w.trc20.total], [0, 1, 0]);
  assert.equal(p.recentDeposits.length, 3);
  assert.equal(p.recentWithdrawals.length, 2);
});

test('rounds per player and time active in the bot', async () => {
  const p = await Rp.players(q, TZ, R);
  assert.equal(p.players, 2);
  assert.equal(p.rounds, 4);
  assert.equal(p.avgRounds, 2);
  assert.equal(p.top[0].id, b);
  assert.deepEqual([p.top[0].rounds, p.top[0].realRounds, p.top[0].days, p.top[0].deposited, p.top[0].withdrawn], [3, 3, 2, 25, 12]);
  assert.equal(p.top[0].lifetimeDays, 2);
  assert.equal(p.buckets.find(x => x.label === '1 round').value, 1);
  const bySort = await Rp.players(q, TZ, R, { sort: 'deposited' });
  assert.equal(bySort.top[0].id, b);
});

test('weekly report: due once on Saturday from 09:00, sent to the owners', async () => {
  assert.equal(await Rp.weeklyDue(db, TZ, new Date('2026-12-12T08:30:00Z')), null); // too early
  assert.equal(await Rp.weeklyDue(db, TZ, new Date('2026-12-11T10:00:00Z')), null); // Friday
  const due = await Rp.weeklyDue(db, TZ, new Date('2026-12-12T09:05:00Z'));
  assert.deepEqual(due, { from: '2026-12-05', to: '2026-12-11' });
  assert.equal(await Rp.weeklyDue(db, TZ, new Date('2026-12-12T09:10:00Z')), null); // already claimed
  const out = await Rp.sendWeekly(db, TZ, due);
  assert.deepEqual(out, { week: '2026-12-05', sent: 1, to: 1 });
  assert.equal(sent.at(-1).chat_id, 555);
  assert.match(sent.at(-1).text, /Joined the bot: 3 \(▲200%\)/);
  assert.match(sent.at(-1).text, /Deposited: 2 players · \$40\.00/);
  assert.match(sent.at(-1).text, /Withdrew: 1 players · \$12\.00/);
});
