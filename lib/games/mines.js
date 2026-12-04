import { HttpError, baseView, balanceOf, changeBet, getActive, openRound, parseBet, parseRid, settle, sha256 } from '../core.js';

// The player chooses how many bombs hide among the 9 tiles: MIN_MINES to MAX_MINES (MINES is the default).
export const CELLS = 9, MINES = 2, MIN_MINES = 2, MAX_MINES = 8, STEP_PCT = 92;
export const SAFE = CELLS - MINES; // safe tiles on the default board
export const safeOf = mines => CELLS - mines;
export function parseMines(m) {
  if (m == null) return MINES;
  if (!Number.isInteger(m) || m < MIN_MINES || m > MAX_MINES) throw new HttpError(400, `Bombs must be from ${MIN_MINES} to ${MAX_MINES}`);
  return m;
}

// P(k safe in a row with m bombs) = C(9-m,k)/C(9,k); multiplier = 0.92^k / P floored to 2dp, integer math. 118 = 1.18x.
// More bombs = fewer safe tiles and a steeper ladder. The house share grows with every step (92% back at the first tile).
export function multiplierX100(k, mines = MINES) {
  const safe = safeOf(mines);
  if (!Number.isInteger(k) || k < 1 || k > safe) throw new RangeError('bad k');
  let num = 1n, den = 1n;
  for (let i = 0; i < k; i++) { num *= BigInt(safe - i); den *= BigInt(CELLS - i); }
  return Number((100n * BigInt(STEP_PCT) ** BigInt(k) * den) / (100n ** BigInt(k) * num));
}
export const ladderOf = mines => Array.from({ length: safeOf(mines) }, (_, i) => multiplierX100(i + 1, mines));
export const LADDER = ladderOf(MINES);

// the bombs = the `count` cells with the smallest sha256(seed:cell)
export const minesFromSeed = (seed, count = MINES) => [...Array(CELLS).keys()]
  .map(c => [c, sha256(`${seed}:${c}`)])
  .sort((a, b) => (a[1] < b[1] ? -1 : 1))
  .slice(0, count).map(([c]) => c).sort((a, b) => a - b);

// a round's bomb count is the length of its bomb list (stored from the start, shown only at the end)
export function view(g) {
  const active = g.status === 'active', k = g.revealed.length, count = g.mines.length;
  return {
    ...baseView(g),
    count,
    revealed: g.revealed,
    safe: k - (g.status === 'busted' ? 1 : 0),
    next: active && k < safeOf(count) ? multiplierX100(k + 1, count) / 100 : null,
    cashout: active && k ? (g.bet * multiplierX100(k, count)) / 100 / 100 : 0,
    ...(!active && { mines: g.mines }), // never while the round is live
  };
}

const ladders = {};
for (let m = MIN_MINES; m <= MAX_MINES; m++) ladders[m] = ladderOf(m).map(x => x / 100);
export const config = { cells: CELLS, mines: MINES, minMines: MIN_MINES, maxMines: MAX_MINES, ladder: LADDER.map(m => m / 100), ladders };

export function routes(api) {
  api.post('/mines/bet', async (req, res) => {
    const bet = parseBet(req.body?.bet), rid = parseRid(req.body?.rid), count = parseMines(req.body?.mines);
    const { g, balance } = await req.db.tx(async q => {
      await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.uid]);
      let cur = await getActive(q, req.uid, 'mines');
      // No tile opened yet (e.g. the player bet, left, and came back): nothing about the board is known,
      // so the bet and the bomb count can still be changed in place. A new bomb count re-draws the bombs from the
      // same committed seed; a new bet gives the old one back and charges the new one under the usual rules.
      // (a replay of the request that opened this round keeps going through openRound's rid check instead)
      if (cur && !cur.revealed.length && (rid == null || cur.rid !== rid) && (bet !== Number(cur.bet) || count !== cur.mines.length)) {
        if (count !== cur.mines.length) ({ rows: [cur] } = await q('UPDATE games SET mines=$2 WHERE id=$1 RETURNING *', [cur.id, minesFromSeed(cur.seed, count)]));
        if (bet !== Number(cur.bet)) return changeBet(q, req.uid, cur, bet);
        return { g: cur, balance: Math.round((await balanceOf(q, req.uid)) * 100) };
      }
      return openRound(q, req.uid, { game: 'mines', bet, rid, mines: seed => minesFromSeed(seed, count) });
    });
    res.json({ game: view(g), balance: balance / 100 });
  });

  api.post('/mines/reveal', async (req, res) => {
    const cell = req.body?.cell;
    if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS) throw new HttpError(400, 'Bad cell');
    res.json(await req.db.tx(async q => {
      const g = await getActive(q, req.uid, 'mines');
      if (!g) throw new HttpError(409, 'No active round');
      if (g.revealed.includes(cell)) return { game: view(g) }; // double tap / retry: idempotent
      const revealed = [...g.revealed, cell];
      let done;
      if (g.mines.includes(cell)) done = await settle(q, g, { won: false, revealed });
      else if (revealed.length === safeOf(g.mines.length)) done = await settle(q, g, { won: true, multX100: multiplierX100(revealed.length, g.mines.length), revealed }); // board cleared
      else ({ rows: [done] } = await q(`UPDATE games SET revealed=$2, mult_x100=$3 WHERE id=$1 RETURNING *`, [g.id, revealed, multiplierX100(revealed.length, g.mines.length)]));
      return { game: view(done), balance: await balanceOf(q, req.uid) };
    }));
  });

  api.post('/mines/cashout', async (req, res) => {
    res.json(await req.db.tx(async q => {
      const g = await getActive(q, req.uid, 'mines');
      if (!g) throw new HttpError(409, 'No active round'); // a second cash-out lands here
      if (!g.revealed.length) throw new HttpError(400, 'Open at least one tile first');
      const done = await settle(q, g, { won: true, multX100: multiplierX100(g.revealed.length, g.mines.length) });
      return { game: view(done), balance: await balanceOf(q, req.uid) };
    }));
  });
}
