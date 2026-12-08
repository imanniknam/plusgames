// Admin balance changes: single adjustments and bulk rewards.
//
// Every change goes through core.move / core.grantBonus inside a database transaction, so the ledger and the
// balances can never disagree. Each change carries an operation id: the ledger_op_once index allows one row per
// operation, user and wallet, so a retried request or a second runner can never pay twice.
// Bonus grants follow the normal bonus rules (wagering, max bet, cap, expiry). Cash is real, withdrawable money.
import { CENTS, HttpError, grantBonus, move, usd } from '../core.js';
import { audienceIds } from './audience.js';
import { audit } from './audit.js';

export const LIMITS = { single: 1000, bulkPerUser: 100, bulkTotal: 10000 }; // dollars

const parseCents = (v, max) => {
  const c = typeof v === 'number' ? Math.round(v * CENTS) : NaN;
  if (!Number.isSafeInteger(c) || Math.abs(v * CENTS - c) > 1e-6 || c <= 0) throw new HttpError(400, 'Enter an amount in dollars, like 5 or 2.50');
  if (c > max * CENTS) throw new HttpError(400, `The most you can move at once is $${max}`);
  return c;
};
const parseReason = r => {
  if (typeof r !== 'string' || r.trim().length < 3 || r.length > 200) throw new HttpError(400, 'Write a reason (3 to 200 characters)');
  return r.trim();
};
const parseKey = k => {
  if (typeof k !== 'string' || !/^[\w-]{8,64}$/.test(k)) throw new HttpError(400, 'Missing request id, reload the page');
  return k;
};
const balances = async (q, uid) => {
  const { rows: [u] } = await q('SELECT balance, bonus, status FROM users WHERE id=$1 FOR UPDATE', [uid]);
  if (!u) throw new HttpError(404, 'User not found');
  return u;
};
const snap = u => ({ cash: Number(u.balance) / CENTS, bonus: Number(u.bonus) / CENTS });

// One grant or deduction for one player. Returns { before, after, repeat }.
export async function adjust(db, admin, body, rid) {
  const wallet = body.wallet === 'cash' ? 'cash' : body.wallet === 'bonus' ? 'bonus' : null;
  if (!wallet) throw new HttpError(400, 'Pick cash or bonus');
  const dir = body.direction === 'deduct' ? -1 : body.direction === 'grant' ? 1 : 0;
  if (!dir) throw new HttpError(400, 'Pick grant or deduct');
  const uid = Number(body.userId);
  if (!Number.isSafeInteger(uid)) throw new HttpError(400, 'Bad user id');
  const cents = parseCents(body.amount, LIMITS.single), reason = parseReason(body.reason), opId = `adj:${parseKey(body.key)}`;
  const action = `wallet.${dir > 0 ? 'grant' : 'deduct'}_${wallet}`;
  try {
    return await db.tx(async q => {
      const u = await balances(q, uid);
      const { rows: [dup] } = await q('SELECT amount FROM ledger WHERE op_id=$1 AND user_id=$2', [opId, uid]);
      if (dup) return { repeat: true, before: null, after: snap(u) };
      const before = snap(u);
      const meta = { adminId: admin.id, reason, opId };
      if (dir < 0) {
        const have = Number(wallet === 'cash' ? u.balance : u.bonus);
        if (cents > have) throw new HttpError(400, `The player only has ${usd(have)} in ${wallet}`);
        await move(q, uid, wallet, 'admin_deduct', -cents, null, meta);
      } else if (wallet === 'bonus') await grantBonus(q, uid, 'admin', cents, meta);
      else await move(q, uid, 'cash', 'admin_grant', cents, null, meta);
      const after = snap((await q('SELECT balance, bonus FROM users WHERE id=$1', [uid])).rows[0]);
      await audit(q, { admin: admin.id, action, targetType: 'user', targetId: uid, reason, before, after: { ...after, amount: cents / CENTS }, rid });
      return { repeat: false, before, after };
    });
  } catch (e) {
    if (e.code === '23505') return { repeat: true, before: null, after: null }; // the same operation won a race
    throw e;
  }
}

// ---------- bulk rewards ----------
export async function bulkPreview(q, audience, tz, amount) {
  const cents = parseCents(amount, LIMITS.bulkPerUser);
  const ids = await audienceIds(q, audience, tz);
  return { users: ids.length, amount: cents / CENTS, total: (ids.length * cents) / CENTS, limit: LIMITS.bulkTotal };
}

export async function bulkCreate(db, admin, { audience, wallet, amount, reason, key }, tz, rid) {
  if (!['cash', 'bonus'].includes(wallet)) throw new HttpError(400, 'Pick cash or bonus');
  const cents = parseCents(amount, LIMITS.bulkPerUser), why = parseReason(reason), k = parseKey(key);
  return db.tx(async q => {
    const { rows: [old] } = await q('SELECT id FROM bulk_ops WHERE idem_key=$1', [k]);
    if (old) return { id: Number(old.id), repeat: true };
    const ids = await audienceIds(q, audience, tz);
    if (!ids.length) throw new HttpError(400, 'No players match this audience');
    if (ids.length * cents > LIMITS.bulkTotal * CENTS) throw new HttpError(400, `That is ${usd(ids.length * cents)} in total; the limit per operation is $${LIMITS.bulkTotal}`);
    const { rows: [op] } = await q(`INSERT INTO bulk_ops (idem_key, admin_id, wallet, amount, reason, audience, total) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [k, admin.id, wallet, cents, why, JSON.stringify(audience), ids.length]);
    await q(`INSERT INTO bulk_op_items (op_id, user_id) SELECT $1, unnest($2::bigint[])`, [op.id, ids]);
    await audit(q, { admin: admin.id, action: `bulk.create_${wallet}`, targetType: 'bulk', targetId: op.id, reason: why,
      after: { users: ids.length, amount: cents / CENTS, total: (ids.length * cents) / CENTS, audience }, rid });
    return { id: Number(op.id), repeat: false };
  });
}

// Pays pending items until `budgetMs` runs out. Safe to run from several places at once.
export async function bulkRun(db, id, budgetMs = 7000) {
  const end = Date.now() + budgetMs;
  const { rows: [op] } = await db.query('SELECT * FROM bulk_ops WHERE id=$1', [id]);
  if (!op) throw new HttpError(404, 'Operation not found');
  if (op.status !== 'running') return bulkStatus(db.query, id);
  while (Date.now() < end) {
    const did = await db.tx(async q => {
      const { rows: [it] } = await q(`SELECT user_id FROM bulk_op_items WHERE op_id=$1 AND status='pending' ORDER BY user_id LIMIT 1 FOR UPDATE SKIP LOCKED`, [id]);
      if (!it) return false;
      const uid = Number(it.user_id);
      const { rows: [u] } = await q('SELECT status FROM users WHERE id=$1 FOR UPDATE', [uid]);
      const { rows: [paid] } = await q('SELECT 1 FROM ledger WHERE op_id=$1 AND user_id=$2', [`bulk:${id}`, uid]);
      if (!u || u.status !== 'active') {
        await q(`UPDATE bulk_op_items SET status='skipped', error=$3, done_at=now() WHERE op_id=$1 AND user_id=$2`, [id, uid, u ? 'account restricted' : 'user not found']);
      } else {
        if (!paid) {
          const meta = { adminId: Number(op.admin_id), reason: op.reason, opId: `bulk:${id}` };
          if (op.wallet === 'bonus') await grantBonus(q, uid, 'admin', Number(op.amount), meta);
          else await move(q, uid, 'cash', 'admin_grant', Number(op.amount), null, meta);
        }
        await q(`UPDATE bulk_op_items SET status='done', done_at=now() WHERE op_id=$1 AND user_id=$2`, [id, uid]);
      }
      return true;
    });
    if (!did) {
      const { rows: [fin] } = await db.query(`UPDATE bulk_ops SET status='done', finished_at=now() WHERE id=$1 AND status='running'
        AND NOT EXISTS (SELECT 1 FROM bulk_op_items WHERE op_id=$1 AND status='pending') RETURNING *`, [id]);
      if (fin) await audit(db.query, { admin: Number(fin.admin_id), action: 'bulk.completed', targetType: 'bulk', targetId: id, after: await bulkStatus(db.query, id) });
      break;
    }
  }
  return bulkStatus(db.query, id);
}

export async function bulkCancel(db, admin, id, rid) {
  return db.tx(async q => {
    const { rows: [op] } = await q(`UPDATE bulk_ops SET status='cancelled', finished_at=now() WHERE id=$1 AND status='running' RETURNING id`, [id]);
    if (!op) throw new HttpError(409, 'This operation is not running');
    await q(`UPDATE bulk_op_items SET status='cancelled' WHERE op_id=$1 AND status='pending'`, [id]);
    await audit(q, { admin: admin.id, action: 'bulk.cancel', targetType: 'bulk', targetId: id, after: await bulkStatus(q, id), rid });
    return bulkStatus(q, id);
  });
}

export async function bulkStatus(q, id) {
  const { rows: [op] } = await q(`SELECT o.*, (SELECT name FROM admins WHERE telegram_id = o.admin_id) AS admin_name,
      count(i.*) FILTER (WHERE i.status='done') AS done, count(i.*) FILTER (WHERE i.status='pending') AS pending,
      count(i.*) FILTER (WHERE i.status='skipped') AS skipped, count(i.*) FILTER (WHERE i.status='cancelled') AS cancelled
    FROM bulk_ops o LEFT JOIN bulk_op_items i ON i.op_id = o.id WHERE o.id=$1 GROUP BY o.id`, [id]);
  if (!op) throw new HttpError(404, 'Operation not found');
  return {
    id: Number(op.id), status: op.status, wallet: op.wallet, amount: Number(op.amount) / CENTS, reason: op.reason, audience: op.audience,
    total: Number(op.total), done: Number(op.done), pending: Number(op.pending), skipped: Number(op.skipped), cancelled: Number(op.cancelled),
    paid: (Number(op.done) * Number(op.amount)) / CENTS, admin: Number(op.admin_id), adminName: op.admin_name, createdAt: op.created_at, finishedAt: op.finished_at,
  };
}
export async function bulkList(q) {
  const { rows } = await q('SELECT id FROM bulk_ops ORDER BY id DESC LIMIT 30');
  return Promise.all(rows.map(r => bulkStatus(q, Number(r.id))));
}

// ---------- the ledger ----------
export async function ledger(q, { user, kind, wallet, admin, from, to, page = 1, size = 50 } = {}) {
  const p = [], w = [`l.kind <> 'coin_switch'`];
  const add = v => { p.push(v); return `$${p.length}`; };
  if (user && /^-?\d{1,15}$/.test(user)) w.push(`l.user_id = ${add(Number(user))}`);
  if (kind && /^[a-z_]{2,20}$/.test(kind)) w.push(`l.kind = ${add(kind)}`);
  if (wallet === 'cash' || wallet === 'bonus') w.push(`l.wallet = ${add(wallet)}`);
  if (admin === 'any') w.push('l.admin_id IS NOT NULL'); else if (admin && /^\d{1,15}$/.test(admin)) w.push(`l.admin_id = ${add(Number(admin))}`);
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) w.push(`l.created_at >= ${add(from)}::date`);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) w.push(`l.created_at < ${add(to)}::date + 1`);
  // coin-era rows are coins, not dollars: only rows after a player's switch are shown
  w.push(`l.id > COALESCE((SELECT max(x.id) FROM ledger x WHERE x.user_id = l.user_id AND x.kind = 'coin_switch'), 0)`);
  const pg = Math.max(1, Number(page) || 1), ps = Math.max(10, Math.min(200, Number(size) || 50));
  const where = w.join(' AND ');
  const { rows: [{ total }] } = await q(`SELECT count(*) AS total FROM ledger l WHERE ${where}`, p);
  const { rows } = await q(`SELECT l.*, u.first_name, u.username, g.game, a.name AS admin_name FROM ledger l
    JOIN users u ON u.id = l.user_id LEFT JOIN games g ON g.id = l.game_id LEFT JOIN admins a ON a.telegram_id = l.admin_id
    WHERE ${where} ORDER BY l.id DESC LIMIT ${ps} OFFSET ${(pg - 1) * ps}`, p);
  return {
    total: Number(total), page: pg, size: ps,
    items: rows.map(r => ({ id: Number(r.id), user: Number(r.user_id), name: r.first_name, username: r.username, kind: r.kind, wallet: r.wallet,
      amount: Number(r.amount) / CENTS, before: (Number(r.balance_after) - Number(r.amount)) / CENTS, after: Number(r.balance_after) / CENTS,
      reason: r.reason, admin: r.admin_id == null ? null : Number(r.admin_id), adminName: r.admin_name, op: r.op_id, game: r.game, gameId: r.game_id ? Number(r.game_id) : null, at: r.created_at })),
  };
}
