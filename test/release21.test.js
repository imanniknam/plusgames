// Release 2-1: Penalty, Higher or Lower, referrals and source tracking, levels (now in US dollars).
// Same harness as api.test.js: real HTTP, dev auth header, in-memory PGlite unless TEST_DATABASE_URL is set.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.ALLOW_DEV_AUTH = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; else delete process.env.DATABASE_URL;
process.env.BOT_TOKEN = '123:TEST';
process.env.WEBHOOK_SECRET = 'hook';
process.env.APP_URL = 'https://example.test/index.html';
process.env.ENABLED_GAMES = 'mines,penalty,hilo';
const { default: app, parseStart, rateOk } = await import('../server.js');
const penalty = await import('../lib/games/penalty.js');
const hilo = await import('../lib/games/hilo.js');
const { newSeed } = await import('../lib/core.js');
const dbq = async (sql, p) => (await (await import('../lib/db.js')).getDb()).query(sql, p);

let server, origin;
before(() => new Promise(r => { server = app.listen(0, () => { origin = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(async () => {
  server.close();
  if (process.env.DATABASE_URL) {
    await dbq('DELETE FROM referrals WHERE invitee < 0');
    await dbq('DELETE FROM ledger WHERE user_id < 0');
    await dbq('DELETE FROM games WHERE user_id < 0');
    await dbq('DELETE FROM users WHERE id < 0');
    process.exit(0);
  }
});

// Every player starts at $0: each test player gets a $100 cash deposit (no first-deposit bonus) before their first request.
const { move } = await import('../lib/core.js');
const fund = async uid => { const db = await (await import('../lib/db.js')).getDb(); await db.tx(q => move(q, uid, 'cash', 'deposit', 100 * 100)); };
let uidSeq = -(Date.now() % 1e9) - 5e8; // negative and apart from api.test.js ids
const client = (uid = --uidSeq, start) => {
  let ready;
  const call = async (method, path, body) => {
    const headers = { 'content-type': 'application/json', 'x-dev-user': String(uid) };
    if (start) headers['x-dev-start'] = start;
    const r = await fetch(origin + '/api' + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const c = async (method, path, body) => {
    await (ready ??= call('GET', '/state').then(() => fund(uid)));
    return call(method, path, body);
  };
  c.uid = uid;
  return c;
};
const balance = async c => (await c('GET', '/state')).user.balance;

// ---------- math ----------
test('penalty: ladder = floor((0.92 × 1.25)^n): the house share grows 8% with every goal', () => {
  assert.deepEqual(penalty.LADDER, [115, 132, 152, 174, 201]);
  penalty.LADDER.forEach((m, i) => {
    const ev = 0.8 ** (i + 1) * m / 100;
    assert.ok(ev <= 0.92 ** (i + 1) + 1e-12 && ev > 0.92 ** (i + 1) - 0.01, `n=${i + 1} ev=${ev}`);
  });
});

test('penalty: keeper dives are uniform over 5 corners and reproducible', () => {
  const counts = Array(5).fill(0);
  for (let i = 0; i < 20000; i++) counts[penalty.keeper(newSeed().seed, i % 5)]++;
  assert.ok(counts.every(c => c > 3700 && c < 4300), counts.join(','));
  const { seed } = newSeed();
  assert.deepEqual(penalty.keepersFromSeed(seed), penalty.keepersFromSeed(seed));
});

test('hilo: a right guess always adds to the multiplier, and every pick returns at most 93%', () => {
  for (let r = 2; r <= 14; r++) {
    const o = hilo.options(r);
    for (const p of [o.hi, o.lo]) {
      const wins = [...Array(13).keys()].map(k => k + 2).filter(p.wins).length;
      assert.equal(wins, p.count, `rank ${r} ${p.label}`);
      const m = hilo.nextX100(100, p.count);
      assert.ok(m > 100, `rank ${r} ${p.label} pays ${m}`);
      const ev = (p.count / 13) * m / 100;
      assert.ok(ev <= 0.933 && ev > 0.91, `rank ${r} ${p.label} ev=${ev}`);
    }
  }
  assert.equal(hilo.nextX100(100, 8), 149); // a 7 showing, "higher or same": 0.92 × 13/8
  assert.equal(hilo.nextX100(100, 12), 101); // 0.92 × 13/12 is under 1x: a right guess still adds 0.01x
  let c = 100; for (let i = 0; i < 5; i++) c = hilo.nextX100(c, 7);
  assert.ok(0.538 ** 5 * c / 100 < 0.92 ** 5 + 0.01, 'the share compounds on every guess');
});

test('hilo: simulated 100k rounds of one guess each return about 92%', () => {
  let bet = 0, back = 0;
  for (let i = 0; i < 100000; i++) {
    const { seed } = newSeed(), cur = hilo.card(seed, 0), next = hilo.card(seed, 1), o = hilo.options(cur.rank);
    const p = o.hi.count >= o.lo.count ? o.hi : o.lo; // a sensible player takes the likelier side
    bet += 1;
    if (p.wins(next.rank)) back += hilo.nextX100(100, p.count) / 100;
  }
  assert.ok(back / bet > 0.9 && back / bet < 0.94, `rtp=${back / bet}`);
});

test('penalty: simulated 100k one-shot rounds return about 92%', () => {
  let back = 0;
  for (let i = 0; i < 100000; i++) if (penalty.keeper(newSeed().seed, 0) !== i % 5) back += penalty.LADDER[0] / 100;
  assert.ok(back / 100000 > 0.9 && back / 100000 < 0.935, `rtp=${back / 100000}`);
});

test('start payload: ref_ and src_ parsed, anything else ignored', () => {
  assert.deepEqual(parseStart('ref_123'), { referrer: 123, source: 'ref' });
  assert.deepEqual(parseStart('src_Sport_TV'), { source: 'sport_tv' });
  for (const bad of [undefined, '', 'ref_', 'ref_abc', 'src_', 'src_a-b', 'src_' + 'x'.repeat(33), 'hello']) assert.deepEqual(parseStart(bad), {});
});

test('rate limit: a burst of 6, then 3 per second', () => {
  const t0 = 1e12, uid = 'rl-test';
  for (let i = 0; i < 6; i++) assert.equal(rateOk(uid, t0), true);
  assert.equal(rateOk(uid, t0), false);
  assert.equal(rateOk(uid, t0 + 340), true); // ~1 token back after a third of a second
});

// ---------- penalty over HTTP ----------
test('penalty: keepers hidden while live, retried shot is a no-op, cash out once', async () => {
  const c = client();
  let g = (await c('POST', '/penalty/bet', { bet: 10 })).game;
  assert.equal(g.seed, undefined); assert.deepEqual(g.keepers, []);
  assert.equal((await c('POST', '/penalty/cashout')).status, 400); // no goal yet
  for (let tries = 0; ; tries++) {
    // aim away from the keeper's first dive: only possible because the test can read the seed from the DB
    const { rows: [row] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]);
    const zone = (penalty.keeper(row.seed, 0) + 1) % 5;
    g = (await c('POST', '/penalty/shoot', { zone, shot: 0 })).game;
    assert.equal(g.status, 'active'); assert.equal(g.goals, 1); assert.equal(g.cashout, 11.5);
    const again = (await c('POST', '/penalty/shoot', { zone, shot: 0 })).game; // retry of the same shot
    assert.equal(again.shots.length, 1);
    break;
  }
  const before = await balance(c);
  const rs = await Promise.all(Array.from({ length: 5 }, () => c('POST', '/penalty/cashout')));
  const ok = rs.filter(r => r.status === 200);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].balance, before + 11.5);
  assert.deepEqual(ok[0].game.keepers, penalty.keepersFromSeed(ok[0].game.seed));
  assert.equal(createHash('sha256').update(ok[0].game.seed).digest('hex'), ok[0].game.seedHash);
});

test('penalty: shooting at the keeper loses; five goals auto-pay 2.01x', async () => {
  const c = client();
  let g = (await c('POST', '/penalty/bet', { bet: 1 })).game;
  let { rows: [row] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]);
  g = (await c('POST', '/penalty/shoot', { zone: penalty.keeper(row.seed, 0), shot: 0 })).game;
  assert.equal(g.status, 'busted'); assert.equal(g.payout, 0);
  g = (await c('POST', '/penalty/bet', { bet: 1 })).game;
  ({ rows: [row] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]));
  for (let i = 0; i < 5; i++) g = (await c('POST', '/penalty/shoot', { zone: (penalty.keeper(row.seed, i) + 2) % 5, shot: i })).game;
  assert.equal(g.status, 'cashed'); assert.equal(g.multiplier, 2.01); assert.equal(g.payout, 2.01);
  assert.equal(await balance(c), 100 - 1 - 1 + 2.01);
});

test('penalty: a round abandoned for a day settles itself (refund if no goal)', async () => {
  const c = client();
  const g = (await c('POST', '/penalty/bet', { bet: 5 })).game;
  await dbq(`UPDATE games SET created_at = now() - interval '25 hours' WHERE id=$1`, [g.id]);
  const s = await c('GET', '/state');
  assert.equal(s.game, null);
  assert.equal(s.user.balance, 100);
});

// ---------- higher or lower over HTTP ----------
test('hilo: right guesses multiply, wrong guess loses, skips limited, future card never sent', async () => {
  const c = client();
  let g = (await c('POST', '/hilo/bet', { bet: 10 })).game;
  assert.equal(g.cards.length, 1); assert.equal(g.seed, undefined);
  const { rows: [row] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]);
  assert.equal((await c('POST', '/hilo/cashout')).status, 400);
  for (let i = 0; i < 3; i++) g = (await c('POST', '/hilo/play', { pick: 'skip', step: g.actions.length })).game;
  assert.equal(g.skipsLeft, 0); assert.equal(g.cards.length, 4);
  assert.equal((await c('POST', '/hilo/play', { pick: 'skip', step: g.actions.length })).status, 400);
  // play the side that wins against the known next card (test-only knowledge)
  const n = g.actions.length, next = hilo.card(row.seed, n + 1).rank, o = hilo.options(g.cards[n].rank);
  const pick = o.hi.wins(next) ? 'hi' : 'lo';
  const expect = hilo.nextX100(100, o[pick].count) / 100;
  g = (await c('POST', '/hilo/play', { pick, step: n })).game;
  assert.equal(g.status, 'active'); assert.equal(g.current, expect); assert.equal(g.cards.length, n + 2);
  const replay = (await c('POST', '/hilo/play', { pick, step: n })).game; // retried request
  assert.equal(replay.actions.length, n + 1);
  const cash = await c('POST', '/hilo/cashout');
  assert.equal(cash.game.status, 'cashed'); assert.equal(cash.game.payout, Math.round(expect * 1000) / 100); // $10 bet: payout = multiplier × $10
  // a losing pick
  g = (await c('POST', '/hilo/bet', { bet: 1 })).game;
  const { rows: [r2] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]);
  const nx = hilo.card(r2.seed, 1).rank, o2 = hilo.options(g.cards[0].rank);
  const lose = !o2.hi.wins(nx) ? 'hi' : !o2.lo.wins(nx) ? 'lo' : null;
  if (lose) {
    g = (await c('POST', '/hilo/play', { pick: lose, step: 0 })).game;
    assert.equal(g.status, 'busted'); assert.equal(g.cards.length, 2);
  } else await c('POST', '/hilo/play', { pick: 'hi', step: 0 }); // both sides win (equal ranks): nothing to test
});

test('hilo: payout capped at $10,000 and auto cashed', async () => {
  const c = client();
  const g = (await c('POST', '/hilo/bet', { bet: 10 })).game;
  await dbq(`UPDATE games SET mult_x100 = 99999 WHERE id=$1`, [g.id]); // pretend a long winning run: any right guess now reaches the cap
  const { rows: [row] } = await dbq(`SELECT seed FROM games WHERE id=$1`, [g.id]);
  const o = hilo.options(g.cards[0].rank), next = hilo.card(row.seed, 1).rank;
  const pick = o.hi.wins(next) ? 'hi' : 'lo';
  const r = await c('POST', '/hilo/play', { pick, step: 0 });
  assert.equal(r.game.status, 'cashed'); assert.equal(r.game.payout, 10000);
});

test('bad payloads on the new games are clean 4xx and never charged', async () => {
  const c = client();
  for (const [path, body] of [
    ['/penalty/bet', { bet: 2.5 }], ['/penalty/bet', { bet: 101 }], ['/penalty/shoot', { zone: 0 }], ['/penalty/cashout', {}], ['/hilo/bet', { bet: '10' }],
    ['/hilo/play', { pick: 'hi' }], ['/hilo/play', { pick: 'up' }], ['/hilo/play', { pick: '__proto__' }], ['/hilo/cashout', {}],
  ]) {
    const r = await c('POST', path, body);
    assert.ok(r.status >= 400 && r.status < 500, `${path} ${JSON.stringify(body)} -> ${r.status}`);
  }
  await c('POST', '/penalty/bet', { bet: 1 });
  for (const zone of [-1, 5, 1.5, '1', null]) assert.equal((await c('POST', '/penalty/shoot', { zone })).status, 400);
  assert.equal(await balance(c), 99);
});

// ---------- referrals and sources ----------
// (the deposit-based referral reward itself is covered in usd.test.js)
test('referral: playing less than the friend deposited never rewards the inviter; source is stored once', async () => {
  const inviter = client();
  await inviter('GET', '/state');
  const friend = client(undefined, `ref_${inviter.uid}`); // deposits $100 (test funding)
  for (let i = 0; i < 10; i++) { // $10 wagered of the $100 deposited
    await friend('POST', '/penalty/bet', { bet: 1 });
    await friend('POST', '/penalty/shoot', { zone: 0, shot: 0 });
    if ((await friend('GET', '/state')).game) await friend('POST', '/penalty/cashout');
  }
  assert.equal((await inviter('GET', '/referrals')).items[0].status, 'pending');
  const inv = (await inviter('GET', '/state')).user;
  assert.deepEqual([inv.balance, inv.bonus], [100, 0]);
  const ad = client(undefined, 'src_sport_tv');
  await ad('GET', '/state');
  const { rows: [u] } = await dbq('SELECT source, referred_by FROM users WHERE id=$1', [ad.uid]);
  assert.deepEqual([u.source, u.referred_by], ['sport_tv', null]);
});

test('ledger invariant after all of the above: cash and bonus == sum(ledger) per wallet, never negative', async () => {
  const { rows } = await dbq(`SELECT u.id, u.balance, u.bonus,
      COALESCE(SUM(l.amount) FILTER (WHERE l.wallet='cash'),0) AS cash, COALESCE(SUM(l.amount) FILTER (WHERE l.wallet='bonus'),0) AS bonus_sum
    FROM users u LEFT JOIN ledger l ON l.user_id=u.id WHERE u.id < 0 GROUP BY u.id`);
  assert.ok(rows.length > 5);
  for (const u of rows) {
    assert.equal(Number(u.balance), Number(u.cash), `user ${u.id}`);
    assert.equal(Number(u.bonus), Number(u.bonus_sum), `user ${u.id} bonus`);
  }
});

// ---------- levels ----------
test('levels: XP per round (not per dollar), no XP for refunds, 600 XP a day at most', async () => {
  const { levelOf, levelFloor } = await import('../server.js');
  assert.deepEqual([levelFloor(1), levelFloor(2), levelFloor(5), levelFloor(10)], [0, 200, 3200, 16200]);
  assert.deepEqual(levelOf(199), { level: 1, xp: 199, from: 0, to: 200 });
  assert.equal(levelOf(3200).level, 5);
  const c = client();
  await c('POST', '/penalty/bet', { bet: 10 });
  await c('POST', '/penalty/shoot', { zone: 0, shot: 0 });
  if ((await c('GET', '/state')).game) await c('POST', '/penalty/cashout');
  let p = await c('GET', '/profile');
  assert.deepEqual([p.xp, p.level], [10, 1]); // 5 + 1 per $2 of a $10 bet
  // a refunded (abandoned, untouched) round gives nothing
  const g = (await c('POST', '/penalty/bet', { bet: 1 })).game;
  await dbq(`UPDATE games SET created_at = now() - interval '25 hours' WHERE id=$1`, [g.id]);
  await c('GET', '/state');
  assert.equal((await c('GET', '/profile')).xp, 10);
  // a heavy day is capped: pretend 80 rounds of $100 finished today
  for (let i = 0; i < 80; i++) await dbq(`INSERT INTO games (user_id, game, bet, status, seed, seed_hash, ended_at) VALUES ($1,'penalty',10000,'busted','s','h',now())`, [c.uid]);
  p = await c('GET', '/profile');
  assert.equal(p.xp, 600); assert.equal(p.level, 2);
});
