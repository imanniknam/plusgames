// Coin packs paid with crypto through the Parspay-style gateway (service/start -> ws/getconfig -> service/verify).
// Same rule as the Stars shop: the client is never trusted. Coins are credited only after THIS server asks the
// gateway whether the transaction is paid (polling from the app, or the gateway's callback which only triggers a check).
import { randomBytes } from 'node:crypto';
import { CENTS, HttpError } from './core.js';
import { PACKS } from './shop.js';

// One merchant token per network. A network is offered only when its token is set (PARSPAY_<ID> env var).
export const NETWORKS = {
  trc20: { label: 'USDT · TRC20', env: 'PARSPAY_TRC20' },
  bep20: { label: 'USDT · BEP20', env: 'PARSPAY_BEP20' },
  trx: { label: 'TRX · Tron', env: 'PARSPAY_TRX' },
};
const baseUrl = () => (process.env.PARSPAY_URL || 'https://crypt.apinewpay.com').replace(/\/+$/, '');
const tokenOf = n => (Object.hasOwn(NETWORKS, n) ? process.env[NETWORKS[n].env] || null : null);
export const enabledNetworks = () => Object.entries(NETWORKS).filter(([id]) => tokenOf(id)).map(([id, n]) => ({ id, label: n.label }));

// ws/getconfig wants its form body scrambled: ROT13 over the letters, then every character as two hex digits.
export const rot13 = s => s.replace(/[a-zA-Z]/g, c => String.fromCharCode((c <= 'Z' ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26));
export const toHex = s => Array.from(String(s), ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
export const scramble = fields => toHex(rot13(new URLSearchParams(fields).toString()));

async function call(path, init) {
  let r;
  try { r = await fetch(`${baseUrl()}${path}`, { method: 'POST', signal: AbortSignal.timeout(8000), ...init }); }
  catch (e) { throw new Error(`${path}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`); }
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`${path}: not JSON (HTTP ${r.status})`); }
}
const form = fields => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); return f; };

const usdText = pack => (pack.stars / 50).toFixed(2); // 50 Stars = 1 USD: 1, 5, 10, 25
export const priceUsd = pack => Number(usdText(pack));
const packOf = id => PACKS.find(p => p.id === id);

// Ask the gateway for a transaction and the wallet to pay into. Returns the row data to store.
async function openTransaction({ token, pack, uid, ip, callback, fid }) {
  const start = await call('/service/start', { body: form({
    account: token, amount: usdText(pack), currency: 'usd', callback, userip: ip, userid: String(uid), fid, site: 'Plus Games',
  }) });
  if (!(start.status == 1 || start.Status == 1) || !start.transaction) throw new Error(`service/start refused: ${JSON.stringify(start).slice(0, 200)}`);
  const tid = String(start.transaction);
  const cfg = await call('/ws/getconfig', { headers: { 'content-type': 'application/parspay' }, body: scramble({ account: token, tid }) });
  const d = cfg.data;
  if (cfg.status != 1 || !d?.wallet) throw new Error(`ws/getconfig refused: ${JSON.stringify(cfg).slice(0, 200)}`);
  return { tid, wallet: String(d.wallet), qr: d.wallet_qr ? String(d.wallet_qr) : null, amount: d.amount_usdt != null ? String(d.amount_usdt) : null, raw: JSON.stringify({ start, cfg }) };
}

const view = row => ({
  id: row.id, status: row.status, network: row.network, label: NETWORKS[row.network]?.label ?? row.network,
  pack: row.pack, coins: row.coins / CENTS, usd: row.usd_cents / 100, wallet: row.wallet, qr: row.wallet_qr, amount: row.amount_pay,
  createdAt: row.created_at,
});

const REUSE = `interval '30 minutes'`, WATCH = `interval '24 hours'`, MAX_OPEN = 8;

export async function createOrder(db, { uid, packId, network, ip, callback }) {
  const pack = typeof packId === 'string' ? packOf(packId) : null;
  if (!pack) throw new HttpError(400, 'Unknown coin pack');
  const token = typeof network === 'string' ? tokenOf(network) : null;
  if (!token) throw new HttpError(400, 'This payment method is not available');
  const { rows: [open] } = await db.query(
    `SELECT * FROM crypto_payments WHERE user_id=$1 AND pack=$2 AND network=$3 AND status='pending' AND created_at > now() - ${REUSE} ORDER BY id DESC LIMIT 1`, [uid, pack.id, network]);
  if (open) return view(open);
  const { rows: [{ n }] } = await db.query(`SELECT COUNT(*)::int AS n FROM crypto_payments WHERE user_id=$1 AND status='pending' AND created_at > now() - interval '1 hour'`, [uid]);
  if (n >= MAX_OPEN) throw new HttpError(429, 'Too many open payments, try again later');
  const fid = `pg${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  let t;
  try { t = await openTransaction({ token, pack, uid, ip, callback, fid }); }
  catch (e) { console.error('crypto start', e.message); throw new HttpError(502, 'Payment is unavailable right now, try again'); }
  const { rows: [row] } = await db.query(
    `INSERT INTO crypto_payments (user_id, pack, network, usd_cents, coins, fid, tid, wallet, wallet_qr, amount_pay, raw)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [uid, pack.id, network, Math.round(priceUsd(pack) * 100), pack.coins * CENTS, fid, t.tid, t.wallet, t.qr, t.amount, t.raw]);
  return view(row);
}

// The gateway says "paid" -> credit once. The row lock makes parallel checks and repeated callbacks a no-op.
async function settle(db, id, paidUsd) {
  return db.tx(async q => {
    const { rows: [row] } = await q('SELECT * FROM crypto_payments WHERE id=$1 FOR UPDATE', [id]);
    if (!row || row.status !== 'pending') return false;
    await q(`UPDATE crypto_payments SET status='paid', paid_at=now(), paid_usd=$2 WHERE id=$1`, [id, paidUsd]);
    const { rows: [u] } = await q('UPDATE users SET balance = balance + $2 WHERE id=$1 RETURNING balance', [row.user_id, row.coins]);
    await q(`INSERT INTO ledger (user_id, kind, amount, balance_after) VALUES ($1,'purchase',$2,$3)`, [row.user_id, row.coins, u.balance]);
    return true;
  });
}

// Ask the gateway about one pending order. `force` skips the 3-second spacing (used by the gateway's callback).
export async function checkOrder(db, row, { force = false } = {}) {
  if (row.status !== 'pending') return row;
  const { rows: [claimed] } = await db.query(
    `UPDATE crypto_payments SET checked_at = now() WHERE id=$1 AND status='pending' AND created_at > now() - ${WATCH}
       AND ($2 OR checked_at IS NULL OR checked_at < now() - interval '3 seconds') RETURNING *`, [row.id, force]);
  if (!claimed) return row;
  let v;
  try { v = await call('/service/verify', { body: form({ account: tokenOf(claimed.network), transaction: claimed.tid }) }); }
  catch (e) { console.error('crypto verify', e.message); return row; }
  if (v.status != 1) return row;
  const paid = Number(v.updated_amount_usd);
  // a partial payment is not enough: when the gateway reports the paid USD, it must cover (almost) the price
  if (Number.isFinite(paid) && paid > 0 && paid < (claimed.usd_cents / 100) * 0.95) {
    console.error('crypto payment needs review (underpaid)', { id: claimed.id, paid, price: claimed.usd_cents / 100 });
    return row;
  }
  await settle(db, claimed.id, Number.isFinite(paid) && paid > 0 ? paid.toFixed(2) : null);
  return (await db.query('SELECT * FROM crypto_payments WHERE id=$1', [claimed.id])).rows[0];
}

// What the app polls: the order (only the owner may read it), re-checked with the gateway while it is pending.
export async function getOrder(db, uid, id) {
  const { rows: [row] } = await db.query('SELECT * FROM crypto_payments WHERE id=$1 AND user_id=$2', [id, uid]);
  if (!row) throw new HttpError(404, 'Payment not found');
  const now = await checkOrder(db, row);
  const { rows: [u] } = await db.query('SELECT balance FROM users WHERE id=$1', [uid]);
  const expired = now.status === 'pending' && Date.now() - new Date(now.created_at) > 24 * 3600e3;
  return { ...view(now), status: expired ? 'expired' : now.status, balance: u.balance / CENTS };
}

// The gateway's callback: whatever it sends only tells us WHICH order to look at. The answer comes from service/verify.
export async function onCallback(db, hints) {
  const keys = hints.filter(h => typeof h === 'string' && /^[\w.-]{1,64}$/.test(h));
  if (!keys.length) return false;
  const { rows: [row] } = await db.query(`SELECT * FROM crypto_payments WHERE status='pending' AND (tid = ANY($1) OR fid = ANY($1)) LIMIT 1`, [keys]);
  if (!row) return false;
  await checkOrder(db, row, { force: true });
  return true;
}
