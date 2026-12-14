// Withdrawals: cash out in crypto through the gateway's payout call (POST /wsm/withdraw).
//
// That call has no request id and no status lookup, so money safety comes from here:
//   - the dollars leave the player's cash balance when they ask, so they cannot be spent twice;
//   - nothing is paid until an admin approves it, and one approval sends at most one gateway call;
//   - nothing is ever re-sent automatically. If we cannot tell whether the gateway paid (timeout, broken answer),
//     the request becomes 'unknown' and stays frozen until an admin checks the gateway panel and says which it was.
import { createHash } from 'node:crypto';
import { CENTS, HttpError, activeBonus, endBonus, getActive, move, parseRid } from './core.js';
import { NETWORKS } from './crypto.js';

// Dollars. The fee comes out of the amount withdrawn; from feeFreeFrom up there is none.
export const WITHDRAW = { min: 10, fee: 1, feeFreeFrom: 50 };
export const feeOf = cents => (cents >= WITHDRAW.feeFreeFrom * CENTS ? 0 : WITHDRAW.fee * CENTS);

// One payout token per network, separate from the deposit tokens: a network can be withdrawn to only when it is set.
const tokenOf = n => (Object.hasOwn(NETWORKS, n) ? process.env[`PAYOUT_${n.toUpperCase()}`] || null : null);
export const payoutNetworks = () => Object.entries(NETWORKS).filter(([id]) => tokenOf(id)).map(([id, n]) => ({ id, label: n.label }));
const payoutUrl = () => process.env.PAYOUT_URL || 'https://crypt.apinewpay.com/wsm/withdraw';
const TIMEOUT_MS = 20000;

// ---------- address check: a mistyped address means lost money ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha = b => createHash('sha256').update(b).digest();
function tronOk(a) { // base58check: 0x41 + 20 bytes + 4 checksum bytes
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return false;
  let n = 0n;
  for (const c of a) n = n * 58n + BigInt(B58.indexOf(c));
  const hex = n.toString(16).padStart(50, '0');
  if (hex.length !== 50 || !hex.startsWith('41')) return false;
  const raw = Buffer.from(hex, 'hex');
  return sha(sha(raw.subarray(0, 21))).subarray(0, 4).equals(raw.subarray(21));
}
export const addressOk = (network, a) => typeof a === 'string' && (network === 'bep20' ? /^0x[0-9a-fA-F]{40}$/.test(a) : tronOk(a));

export function parseAmount(dollars) {
  const cents = typeof dollars === 'number' ? Math.round(dollars * CENTS) : NaN;
  if (!Number.isSafeInteger(cents) || Math.abs(dollars * CENTS - cents) > 1e-6) throw new HttpError(400, 'Enter an amount in dollars');
  if (cents < WITHDRAW.min * CENTS) throw new HttpError(400, `The minimum withdrawal is $${WITHDRAW.min}`);
  return cents;
}

// ---------- rules ----------
// Every deposited dollar has to be played once before money can leave. Refunded rounds (1.00x) do not count.
async function wagerLeft(q, uid) {
  const { rows: [r] } = await q(
    `SELECT (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE user_id=$1 AND kind='deposit')::bigint AS deposited,
            (SELECT COALESCE(SUM(bet), 0) FROM games WHERE user_id=$1 AND status <> 'active' AND NOT coin_era AND NOT demo
               AND NOT (status='cashed' AND mult_x100=100))::bigint AS wagered`, [uid]);
  return Math.max(0, Number(r.deposited) - Number(r.wagered));
}
// Money goes out only on a network the player has paid in with.
const depositNetworks = async (q, uid) =>
  (await q(`SELECT DISTINCT network FROM crypto_payments WHERE user_id=$1 AND pack='deposit' AND status='paid'`, [uid])).rows.map(r => r.network);

const OPEN = `('pending','sending','failed','unknown')`;
// The player never sees the operator's states: approved-but-not-confirmed all reads as "processing".
const playerView = w => ({
  id: w.id, network: w.network, label: NETWORKS[w.network]?.label ?? w.network, wallet: w.wallet,
  amount: Number(w.amount_cents) / CENTS, fee: Number(w.fee_cents) / CENTS, receive: (Number(w.amount_cents) - Number(w.fee_cents)) / CENTS,
  status: ['sending', 'failed', 'unknown'].includes(w.status) ? 'processing' : w.status, at: w.created_at,
});

export async function overview(db, uid) {
  return db.tx(async q => {
    const { rows: [u] } = await q('SELECT balance FROM users WHERE id=$1', [uid]);
    const { rows } = await q('SELECT * FROM withdrawals WHERE user_id=$1 ORDER BY id DESC LIMIT 10', [uid]);
    const used = await depositNetworks(q, uid);
    const open = rows.find(w => ['pending', 'sending', 'failed', 'unknown'].includes(w.status));
    return {
      cash: Number(u.balance) / CENTS, ...WITHDRAW,
      networks: payoutNetworks().filter(n => used.includes(n.id)).map(n => ({ ...n, last: rows.find(w => w.network === n.id && w.status === 'sent')?.wallet ?? '' })),
      deposited: used.length > 0,
      wagerLeft: (await wagerLeft(q, uid)) / CENTS,
      open: open ? playerView(open) : null,
      items: rows.filter(w => w !== open).map(playerView),
    };
  });
}

export async function requestWithdrawal(db, uid, { amount, network, wallet, rid }) {
  const id = parseRid(rid);
  const cents = parseAmount(amount);
  if (typeof network !== 'string' || !tokenOf(network)) throw new HttpError(400, 'Withdrawals are not available on this network');
  const address = typeof wallet === 'string' ? wallet.trim() : '';
  if (!addressOk(network, address)) throw new HttpError(400, 'This wallet address is not valid');
  return db.tx(async q => {
    await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [uid]); // serialises this user's money
    if (id) {
      const { rows: [dup] } = await q('SELECT * FROM withdrawals WHERE user_id=$1 AND rid=$2', [uid, id]);
      if (dup) return { ...playerView(dup), repeat: true };
    }
    if (await getActive(q, uid)) throw new HttpError(409, 'Finish your round first');
    const { rows: [open] } = await q(`SELECT 1 FROM withdrawals WHERE user_id=$1 AND status IN ${OPEN}`, [uid]);
    if (open) throw new HttpError(409, 'You already have a withdrawal in progress');
    if (!(await depositNetworks(q, uid)).includes(network)) throw new HttpError(400, 'Withdraw on the network you deposited with');
    const left = await wagerLeft(q, uid);
    if (left > 0) throw new HttpError(400, `Bet $${(left / CENTS).toFixed(2)} more before you can withdraw`);
    const { rows: [u] } = await q('SELECT balance FROM users WHERE id=$1', [uid]);
    if (cents > Number(u.balance)) throw new HttpError(400, 'Not enough cash');
    const bonus = await activeBonus(q, uid);
    if (bonus) await endBonus(q, bonus, 'cancelled'); // only cash leaves; what is left of the bonus is given up
    await move(q, uid, 'cash', 'withdraw', -cents);
    const { rows: [w] } = await q(
      `INSERT INTO withdrawals (user_id, network, wallet, amount_cents, fee_cents, rid) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [uid, network, address, cents, feeOf(cents), id]);
    return playerView(w);
  });
}

// Give the money back and close the request. `from` lists the statuses where we know nothing was paid.
async function giveBack(db, id, status, from, { uid = null, by = null } = {}) {
  return db.tx(async q => {
    const { rows: [owner] } = await q('SELECT user_id FROM withdrawals WHERE id=$1', [id]);
    if (!owner || (uid !== null && Number(owner.user_id) !== uid)) throw new HttpError(404, 'Withdrawal not found');
    await q('SELECT id FROM users WHERE id=$1 FOR UPDATE', [owner.user_id]);
    const { rows: [w] } = await q(
      `UPDATE withdrawals SET status=$2, decided_by=COALESCE($4, decided_by), decided_at=now() WHERE id=$1 AND status = ANY($3) RETURNING *`,
      [id, status, from, by]);
    if (!w) throw new HttpError(409, 'This withdrawal can no longer be cancelled');
    await move(q, w.user_id, 'cash', 'withdraw_return', Number(w.amount_cents));
    return w;
  });
}
export const cancelWithdrawal = async (db, uid, id) => playerView(await giveBack(db, id, 'cancelled', ['pending'], { uid }));

// ---------- the gateway call ----------
// 'sent' = the gateway registered it; 'failed' = it clearly did not; 'unknown' = it may or may not have paid.
export async function sendPayout(w) {
  const body = new URLSearchParams({
    account: tokenOf(w.network),
    'DepositeForm[amount]': ((Number(w.amount_cents) - Number(w.fee_cents)) / CENTS).toFixed(2),
    'DepositeForm[dest_wallet]': w.wallet,
    'DepositeForm[description]': `withdrawal ${w.id}`,
  });
  let status, text;
  try {
    const r = await fetch(payoutUrl(), { method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = r.status; text = (await r.text()).trim();
  } catch (e) { return { outcome: 'unknown', message: e.name === 'TimeoutError' ? 'The gateway did not answer in time' : `Connection failed: ${e.message}` }; }
  if (status === 200 && !text) return { outcome: 'failed', message: 'Empty answer: the payout token is missing or wrong' };
  let j = null;
  try { j = JSON.parse(text); } catch {}
  const message = String(j?.message ?? '').slice(0, 200);
  if (status === 200 && j?.status == 1) return { outcome: 'sent', message };
  if (status === 200 && j && j.status !== '' && j.status == 0) return { outcome: 'failed', message: message || 'The gateway refused it' };
  return { outcome: 'unknown', message: `Unexpected answer (HTTP ${status}): ${text.slice(0, 120)}` };
}

// ---------- admin ----------
const STALE = `interval '2 minutes'`; // a 'sending' row older than this lost its server mid-call

export async function adminList(db) {
  const { rows } = await db.query(
    `SELECT w.*, u.first_name, u.username,
       (w.status = 'sending' AND w.decided_at < now() - ${STALE}) AS stale,
       (SELECT COALESCE(SUM(amount), 0) FROM ledger l WHERE l.user_id = w.user_id AND l.kind='deposit')::bigint AS deposited,
       (SELECT COALESCE(SUM(amount_cents), 0) FROM withdrawals x WHERE x.user_id = w.user_id AND x.status='sent')::bigint AS withdrawn,
       (SELECT COUNT(*) FROM withdrawals x WHERE x.user_id = w.user_id AND x.status='sent' AND x.wallet = w.wallet)::int AS used_before,
       (SELECT COUNT(DISTINCT x.user_id) FROM withdrawals x WHERE x.wallet = w.wallet AND x.user_id <> w.user_id)::int AS shared_with
     FROM withdrawals w JOIN users u ON u.id = w.user_id
     WHERE w.status IN ${OPEN} ORDER BY w.id LIMIT 100`);
  return rows.map(w => ({
    ...playerView(w), status: w.stale ? 'unknown' : w.status, message: w.gateway_message,
    user: { id: Number(w.user_id), name: w.first_name || 'Player', username: w.username },
    deposited: Number(w.deposited) / CENTS, withdrawn: Number(w.withdrawn) / CENTS,
    newAddress: w.used_before === 0, sharedWith: w.shared_with,
  }));
}

// approve = send it now; reject = refund (only when nothing was paid);
// paid / unpaid = the admin looked in the gateway panel after an unclear result.
export async function adminAct(db, adminId, id, action) {
  if (action === 'reject') return giveBack(db, id, 'rejected', ['pending', 'failed'], { by: adminId });
  if (action === 'paid' || action === 'unpaid') {
    const { rows: [w] } = await db.query(
      `UPDATE withdrawals SET status=$2, decided_by=$3, decided_at=now(), sent_at = CASE WHEN $2='sent' THEN now() END
       WHERE id=$1 AND (status='unknown' OR (status='sending' AND decided_at < now() - ${STALE})) RETURNING *`,
      [id, action === 'paid' ? 'sent' : 'failed', adminId]);
    if (!w) throw new HttpError(409, 'This withdrawal is not waiting for a check');
    return w;
  }
  if (action !== 'approve') throw new HttpError(400, 'Unknown action');
  // claim it first, in its own statement: a double tap or a second admin finds nothing left to claim
  const { rows: [row] } = await db.query('SELECT network FROM withdrawals WHERE id=$1', [id]);
  if (!row) throw new HttpError(404, 'Withdrawal not found');
  if (!tokenOf(row.network)) throw new HttpError(400, 'No payout token is set for this network');
  const { rows: [claimed] } = await db.query(
    `UPDATE withdrawals SET status='sending', decided_by=$2, decided_at=now(), attempts = attempts + 1
     WHERE id=$1 AND status IN ('pending','failed') RETURNING *`, [id, adminId]);
  if (!claimed) throw new HttpError(409, 'This withdrawal is already being handled');
  const { outcome, message } = await sendPayout(claimed);
  if (outcome !== 'sent') console.error('payout', { id, outcome, message });
  const { rows: [w] } = await db.query(
    `UPDATE withdrawals SET status=$2, gateway_message=$3, sent_at = CASE WHEN $2='sent' THEN now() END WHERE id=$1 AND status='sending' RETURNING *`,
    [id, outcome, message]);
  return w ?? (await db.query('SELECT * FROM withdrawals WHERE id=$1', [id])).rows[0];
}
