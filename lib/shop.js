// Telegram Bot API helper, plus what is left of the old Stars coin shop.
// Coins were retired in the switch to US dollars: Stars cannot buy anything any more, and a refund of an old
// coin purchase is only recorded (its coins were archived in coin_archive and are not in any dollar balance).

export async function tgApi(token, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`${method}: ${j.description ?? r.status}`);
  return j.result;
}

// Telegram asks before charging an (old, still open) Stars invoice: always refuse.
export const checkPreCheckout = () => 'Coin packs are no longer sold. Deposit in dollars from the Wallet tab.';

// A refunded Stars purchase from the coin days: mark it, move no money. Safe to receive twice.
export async function refundPayment(db, msg) {
  const charge = msg.refunded_payment?.telegram_payment_charge_id;
  const { rows } = await db.query(
    `UPDATE purchases SET status='refunded', refunded_at=now(), coins_taken_back=0 WHERE charge_id=$1 AND status='paid' RETURNING id`, [charge]);
  return rows.length > 0;
}
