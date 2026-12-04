// The real-money economy (ECONOMY_PLAN.md): USD only, $0 start, cash + bonus wallets, 100% first-deposit bonus
// with wagering, max bet, conversion cap and expiry; deposit-based referrals; the one-time coin -> USD switch.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.ENABLED_GAMES = 'mines,penalty,hilo,crash,roulette,poop';
const { default: app } = await import('../server.js');
const { getDb, SCHEMA } = await import('../lib/db.js');
const { creditDeposit, BONUS } = await import('../lib/core.js');
const db = await getDb();

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => server.close());

let uidSeq = -(Date.now() % 1e9) - 5e8;
const client = (uid = --uidSeq, start) => {
  const c = async (method, path, body) => {
    const headers = { 'content-type': 'application/json', 'x-dev-user': String(uid), ...(start && { 'x-dev-start': start }) };
    const r = await fetch(origin + '/api' + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  };
  c.uid = uid;
  return c;
};
const state = async c => (await c('GET', '/state')).user;
const deposit = async (c, dollars) => { await c('GET', '/state'); await db.tx(q => creditDeposit(q, c.uid, Math.round(dollars * 100))); };
const bonusRow = async c => (await db.query(`SELECT * FROM bonuses WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, [c.uid])).rows[0];
// Mines: read the board from the DB to pick a safe tile (tests only)
const safeTile = async gameId => {
  const { rows: [g] } = await db.query('SELECT mines, revealed FROM games WHERE id=$1', [gameId]);
  return [...Array(9).keys()].find(c => !g.mines.includes(c) && !g.revealed.includes(c));
};
const bombTile = async gameId => (await db.query('SELECT mines FROM games WHERE id=$1', [gameId])).rows[0].mines[0];
async function minesWin(c, bet) { // bet, open one safe tile, cash out: wins bet x 1.18
  const r = await c('POST', '/mines/bet', { bet });
  assert.equal(r.status, 200, r.error);
  await c('POST', '/mines/reveal', { cell: await safeTile(r.game.id) });
  return c('POST', '/mines/cashout', {});
}
async function minesLose(c, bet) {
  const r = await c('POST', '/mines/bet', { bet });
  assert.equal(r.status, 200, r.error);
  return c('POST', '/mines/reveal', { cell: await bombTile(r.game.id) });
}

test('a new player starts at $0 with no free money and no coin features', async () => {
  const c = client();
  const u = await state(c);
  assert.deepEqual([u.balance, u.cash, u.bonus, u.bonusInfo, u.deposited], [0, 0, 0, null, false]);
  for (const [m, p] of [['POST', '/bonus'], ['POST', '/rescue'], ['POST', '/shop/invoice']]) assert.equal((await c(m, p, {})).status, 404, p);
  const r = await c('POST', '/mines/bet', { bet: 1 });
  assert.equal(r.status, 400);
  assert.match(r.error, /Not enough balance/);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM ledger WHERE user_id=$1', [c.uid])).rows[0].n, 0);
});

test('a bet is any whole dollar amount from $1 to $100', async () => {
  const c = client(); await deposit(c, 5); await deposit(c, 250); // the first deposit was under $10: no bonus, so no $5 cap
  assert.equal((await state(c)).bonusInfo, null);
  for (const bet of [0, 0.5, 2.5, 101, 1000, -1, '1', 1.005, null, undefined]) {
    const r = await c('POST', '/mines/bet', { bet });
    assert.equal(r.status, 400, String(bet));
    assert.match(r.error, /whole amount from \$1 to \$100/);
  }
  for (const bet of [1, 37, 100]) {
    const r = await minesLose(c, bet);
    assert.equal(r.game.bet, bet);
  }
  assert.equal((await state(c)).cash, 255 - 1 - 37 - 100);
  const { body } = await fetch(origin + '/api/state', { headers: { 'x-dev-user': String(c.uid) } }).then(async r => ({ body: await r.json() }));
  assert.deepEqual(body.config.bet, { min: 1, max: 100 });
  assert.deepEqual(body.config.bets, [1, 2, 5, 10, 25, 50, 100]);
});

test('with an active bonus a bet is $1 to $5', async () => {
  const c = client(); await deposit(c, 50);
  assert.match((await c('POST', '/mines/bet', { bet: 6 })).error, /Max bet is \$5/);
  assert.equal((await c('POST', '/mines/bet', { bet: 5 })).status, 200);
});

test('mines: the player picks 2 to 8 bombs; the ladder follows the count', async () => {
  const mines = await import('../lib/games/mines.js');
  const c = client(); await deposit(c, 5); await deposit(c, 200);
  for (const m of [1, 9, 2.5, '3', 0]) assert.match((await c('POST', '/mines/bet', { bet: 1, mines: m })).error ?? '', /Bombs must be from 2 to 8/, String(m));
  // no count: the old default of 2
  let r = await c('POST', '/mines/bet', { bet: 1 });
  assert.equal(r.game.count, 2);
  let { rows: [row] } = await db.query('SELECT seed, mines FROM games WHERE id=$1', [r.game.id]);
  assert.equal(row.mines.length, 2);
  // before the first tile the count can change: same round, bombs re-drawn from the same committed seed
  r = await c('POST', '/mines/bet', { bet: 1, mines: 6 });
  ({ rows: [row] } = await db.query('SELECT seed, mines FROM games WHERE id=$1', [r.game.id]));
  assert.deepEqual([r.game.count, r.game.next], [6, mines.ladderOf(6)[0] / 100]);
  assert.deepEqual(row.mines, mines.minesFromSeed(row.seed, 6));
  assert.equal(r.game.mines, undefined); // never shown while live
  assert.equal((await state(c)).cash, 205 - 1); // charged once
  // 6 bombs: 3 safe tiles; clearing them pays the top of the 6-bomb ladder and ends the round
  for (let i = 0; i < 3; i++) r = await c('POST', '/mines/reveal', { cell: await safeTile(r.game.id) });
  assert.equal(r.game.status, 'cashed');
  assert.equal(r.game.multiplier, mines.ladderOf(6)[2] / 100);
  assert.equal(r.game.payout, mines.ladderOf(6)[2] / 100);
  assert.deepEqual(r.game.mines, mines.minesFromSeed(r.game.seed, 6));
  // 8 bombs: one safe tile, 8.28x
  r = await c('POST', '/mines/bet', { bet: 10, mines: 8 });
  r = await c('POST', '/mines/reveal', { cell: await safeTile(r.game.id) });
  assert.deepEqual([r.game.status, r.game.multiplier, r.game.payout], ['cashed', 8.28, 82.8]);
  // after the first tile the count is locked: a new count is just a new round attempt, refused while one is live
  r = await c('POST', '/mines/bet', { bet: 1, mines: 3 });
  await c('POST', '/mines/reveal', { cell: await safeTile(r.game.id) });
  r = await c('POST', '/mines/bet', { bet: 1, mines: 5 });
  assert.equal(r.status, 409);
  const cfg = (await c('GET', '/state')).config.games.mines;
  assert.deepEqual([cfg.minMines, cfg.maxMines, Object.keys(cfg.ladders).length], [2, 8, 7]);
});

test('mines ladders: more bombs pay more, the first pick always returns 92%', async () => {
  const mines = await import('../lib/games/mines.js');
  assert.deepEqual(mines.ladderOf(2), mines.LADDER);
  for (let m = 2; m <= 8; m++) {
    const lad = mines.ladderOf(m);
    assert.equal(lad.length, 9 - m);
    const ev = ((9 - m) / 9) * lad[0] / 100;
    assert.ok(ev <= 0.92 && ev > 0.91, `${m} bombs: first pick returns ${ev}`);
    if (m > 2) assert.ok(lad[0] > mines.ladderOf(m - 1)[0]);
  }
  assert.equal(Math.max(...[2, 3, 4, 5, 6, 7, 8].map(m => mines.ladderOf(m).at(-1))), 9026); // 90.26x is the biggest top prize
});

test('first deposit: 100% bonus as locked money, capped at $50; later deposits get none', async () => {
  const a = client(); await deposit(a, 20);
  let u = await state(a);
  assert.deepEqual([u.cash, u.bonus, u.balance], [20, 20, 40]);
  assert.deepEqual([u.bonusInfo.amount, u.bonusInfo.required, u.bonusInfo.maxBet, u.bonusInfo.maxConvert], [20, 600, 5, 100]);
  await deposit(a, 100);
  u = await state(a);
  assert.deepEqual([u.cash, u.bonus], [120, 20]);

  const b = client(); await deposit(b, 250);
  u = await state(b);
  assert.deepEqual([u.cash, u.bonus, u.bonusInfo.required], [250, 50, 1500]);

  const small = client(); await deposit(small, 5); // under the $10 minimum: no bonus, and never one later
  await deposit(small, 50);
  u = await state(small);
  assert.deepEqual([u.cash, u.bonus, u.bonusInfo], [55, 0, null]);
});

test('while a bonus is active every bet is capped at $5, cash included', async () => {
  const c = client(); await deposit(c, 100);
  const r = await c('POST', '/mines/bet', { bet: 10 });
  assert.equal(r.status, 400);
  assert.match(r.error, /Max bet is \$5/);
  assert.equal((await c('POST', '/mines/bet', { bet: 5 })).status, 200);
});

test('bets take cash first, then bonus; wins go back in the same proportion', async () => {
  const c = client(); await deposit(c, 10); // cash 10, bonus 10
  await minesLose(c, 5); await minesLose(c, 2);
  let u = await state(c);
  assert.deepEqual([u.cash, u.bonus], [3, 10]);
  // $5 bet = $3 cash + $2 bonus; a 1.18x win pays $5.90 = $3.54 cash + $2.36 bonus
  const w = await minesWin(c, 5);
  assert.equal(w.game.payout, 5.9);
  u = await state(c);
  assert.deepEqual([u.cash, u.bonus], [3.54, 10.36]);
  assert.equal(u.bonusInfo.wagered, 12); // 5 + 2 + 5
});

test('roulette counts 50% toward the wagering requirement', async () => {
  const c = client(); await deposit(c, 10);
  await c('POST', '/roulette/spin', { bet: 2, type: 'red' });
  assert.equal(Number((await bonusRow(c)).wagered), 100); // $2 x 50% = $1, in cents
});

test('completing the wagering turns the bonus into cash, at most 5x the bonus', async () => {
  const c = client(); await deposit(c, 10);
  await minesLose(c, 5); await minesLose(c, 5); // cash gone, bonus untouched at $10
  const b = await bonusRow(c);
  await db.query('UPDATE bonuses SET wagered = wager_required - 100, max_convert = 400 WHERE id=$1', [b.id]); // $1 left, cap $4
  await minesWin(c, 1); // the last $1 of wagering, from bonus money
  const u = await state(c);
  assert.equal(u.bonusInfo, null);
  assert.deepEqual([u.cash, u.bonus], [4, 0]); // $10.18 of bonus, capped at $4, the rest removed
  const done = await bonusRow(c);
  assert.deepEqual([done.status, Number(done.converted)], ['completed', 400]);
});

test('an expired bonus is removed; a spent bonus closes itself', async () => {
  const c = client(); await deposit(c, 10);
  await db.query(`UPDATE bonuses SET expires_at = now() - interval '1 minute' WHERE user_id=$1`, [c.uid]);
  let u = await state(c);
  assert.deepEqual([u.cash, u.bonus, u.bonusInfo], [10, 0, null]);
  assert.equal((await bonusRow(c)).status, 'expired');
  assert.equal((await c('POST', '/mines/bet', { bet: 10 })).status, 200); // no bonus: no max bet

  const s = client(); await deposit(s, 10);
  await minesLose(s, 5); await minesLose(s, 5); await minesLose(s, 5); await minesLose(s, 5);
  u = await state(s);
  assert.deepEqual([u.balance, u.bonusInfo], [0, null]);
  assert.equal((await bonusRow(s)).status, 'spent');
});

test('changing the Mines bet before the first tile refunds to the right wallets', async () => {
  const c = client(); await deposit(c, 10);
  await minesLose(c, 5); await minesLose(c, 2); // cash 3, bonus 10
  const r = await c('POST', '/mines/bet', { bet: 5 }); // 3 cash + 2 bonus
  assert.equal(r.status, 200);
  const r2 = await c('POST', '/mines/bet', { bet: 1 }); // back to 3 cash + 10 bonus, then 1 cash
  assert.equal(r2.status, 200);
  const u = await state(c);
  assert.deepEqual([u.cash, u.bonus], [2, 10]);
  assert.deepEqual([Number(r2.game.bet), Number((await db.query('SELECT bet_bonus FROM games WHERE id=$1', [r2.game.id])).rows[0].bet_bonus)], [1, 0]);
  assert.equal(u.bonusInfo.wagered, 8); // 5 + 2 + 1 (the replaced $5 no longer counts)
});

test('parallel bets never overdraw either wallet', async () => {
  const c = client(); await deposit(c, 10);
  await Promise.all(Array.from({ length: 12 }, () => c('POST', '/roulette/spin', { bet: 5, type: 'red' })));
  const u = await state(c);
  assert.ok(u.cash >= 0 && u.bonus >= 0);
});

test('referral: the inviter gets a $5 bonus only after the friend deposits $20 and wagers it', async () => {
  const inviter = client(); await state(inviter);
  const friend = client(undefined, `ref_${inviter.uid}`);
  assert.equal((await state(friend)).balance, 0); // no welcome money
  assert.equal((await state(inviter)).bonus, 0);
  await deposit(friend, 20); // cash 20 + bonus 20
  for (let i = 0; i < 3; i++) await minesLose(friend, 5); // $15 wagered: not yet
  assert.equal((await state(inviter)).bonus, 0);
  await minesLose(friend, 5); // $20 wagered
  const u = await state(inviter);
  assert.deepEqual([u.bonus, u.bonusInfo.required, u.bonusInfo.maxConvert], [5, 150, 25]);
  const { items } = await inviter('GET', '/referrals');
  assert.deepEqual([items[0].status, items[0].deposited], ['active', true]);
});

test('the wallet lists dollar transactions with their wallet', async () => {
  const c = client(); await deposit(c, 10);
  const { items } = await c('GET', '/wallet');
  assert.deepEqual(items.map(i => [i.kind, i.wallet, i.amount]).reverse(), [['deposit', 'cash', 10], ['bonus_grant', 'bonus', 10]]);
});

test('ledger invariant per wallet: cash and bonus always equal the sum of their ledger rows', async () => {
  const { rows } = await db.query(`
    SELECT u.id, u.balance, u.bonus,
      COALESCE((SELECT SUM(amount) FROM ledger l WHERE l.user_id = u.id AND l.wallet = 'cash'), 0) AS cash_sum,
      COALESCE((SELECT SUM(amount) FROM ledger l WHERE l.user_id = u.id AND l.wallet = 'bonus'), 0) AS bonus_sum
    FROM users u`);
  for (const r of rows) {
    assert.equal(Number(r.balance), Number(r.cash_sum), `cash of ${r.id}`);
    assert.equal(Number(r.bonus), Number(r.bonus_sum), `bonus of ${r.id}`);
  }
  // no money appears from nowhere: every cent of cash or bonus traces back to a deposit or a bonus grant
  const { rows: [m] } = await db.query(`SELECT COUNT(*)::int AS n FROM ledger WHERE amount > 0 AND kind NOT IN ('deposit','bonus_grant','bonus_convert','win','bet')`);
  assert.equal(m.n, 0);
  const { rows: [over] } = await db.query(`SELECT COUNT(*)::int AS n FROM bonuses WHERE converted > max_convert`);
  assert.equal(over.n, 0);
});

test('coin -> USD switch: coin balances are archived and zeroed, never turned into dollars', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { readFile } = await import('node:fs/promises');
  const old = new PGlite();
  await old.exec(await readFile(new URL('./fixtures/schema-v6.sql', import.meta.url), 'utf8'));
  await old.exec(`
    INSERT INTO users (id, first_name, balance) VALUES (1, 'Buyer', 1250000), (2, 'Free', 30000), (3, 'Broke', 0);
    INSERT INTO ledger (user_id, kind, amount, balance_after) VALUES (1,'signup',100000,100000),(1,'purchase',1200000,1300000),(1,'bet',-50000,1250000),(2,'signup',30000,30000);
    INSERT INTO purchases (user_id, pack, stars, coins, status, charge_id) VALUES (1,'p3',500,1200000,'paid','ch1');
    INSERT INTO games (user_id, game, bet, mines, status, seed, seed_hash) VALUES (1,'mines',10000,'{1,2}','active','s','h'), (2,'mines',1000,'{1,2}','cashed','s2','h2');`);
  await old.exec(SCHEMA); // what a deploy does on the first cold start
  await old.exec(SCHEMA); // and again on the next one: a no-op
  const q = async s => (await old.query(s)).rows;
  assert.deepEqual((await q('SELECT id, balance::int, bonus::int FROM users ORDER BY id')).map(r => [r.id, r.balance, r.bonus]).map(r => r.map(Number)), [[1, 0, 0], [2, 0, 0], [3, 0, 0]]);
  assert.deepEqual((await q('SELECT user_id, coins::int, stars_paid FROM coin_archive ORDER BY user_id')).map(r => [Number(r.user_id), Number(r.coins), r.stars_paid]),
    [[1, 1260000, 500], [2, 30000, 0], [3, 0, 0]]); // the open round's bet is archived too
  assert.deepEqual((await q(`SELECT status, coin_era FROM games ORDER BY id`)).map(r => [r.status, r.coin_era]), [['busted', true], ['cashed', true]]);
  const sums = await q(`SELECT user_id, SUM(amount)::int AS s FROM ledger GROUP BY user_id ORDER BY user_id`);
  assert.deepEqual(sums.map(r => Number(r.s)), [0, 0]);
  await old.close();
});

test('bonus rules match the economy plan', () => {
  assert.deepEqual(BONUS, { pct: 100, max: 5000, minDeposit: 1000, wagerX: 30, maxBet: 500, convertX: 5, days: 14 });
});
