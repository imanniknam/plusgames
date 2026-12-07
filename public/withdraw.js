// The Withdraw screen (player) and the Withdrawal requests screen (admins). The server decides everything about money;
// these screens only collect the request and show where it stands. Each handles its own clicks through data-wd.
import { $, S, ago, api, esc, fmt, haptic, setBalance, toast } from './core.js';
import { ltr, t } from './i18n.js';

const usd = n => ltr(`$${fmt(n)}`);
const root = () => $('#screen');

// What the player has typed survives re-renders: they often leave the app to copy their wallet address.
const form = { network: null, wallet: '', amount: '', confirm: false, rid: null };
let data = null, rows = null, armed = '', busy = false;

export function resetWithdraw() { Object.assign(form, { network: null, wallet: '', amount: '', confirm: false, rid: null }); data = rows = null; armed = ''; }
// the app's back arrow: from the confirm step back to the form
export function withdrawBack() {
  if (!form.confirm) return false;
  form.confirm = false; draw(); return true;
}

// Persian and Arabic digits are normal on a Persian keyboard
const latin = s => s.replace(/[۰-۹]/g, c => c.charCodeAt(0) - 1776).replace(/[٠-٩]/g, c => c.charCodeAt(0) - 1632).replace(/[,٬]/g, '').replace(/٫/g, '.').trim();
const amountOf = () => (/^\d+(\.\d{1,2})?$/.test(latin(form.amount)) ? Number(latin(form.amount)) : NaN);
const feeFor = a => (a >= data.feeFreeFrom ? 0 : data.fee);

const STATUS = { pending: 'Waiting for review', processing: 'Processing', sent: 'Sent', rejected: 'Not approved · money returned', cancelled: 'Cancelled · money returned' };
const title = s => `<div class="sec-title" style="margin-top:4px">${t(s)}</div>`;
const line = (label, value) => `<div class="wd-line"><span>${t(label)}</span><b>${value}</b></div>`;

function summary() {
  const a = amountOf();
  if (!(a >= data.min)) return `<small class="muted">${t('Minimum {m}. Fee {f}, free from {x}.', { m: usd(data.min), f: usd(data.fee), x: usd(data.feeFreeFrom) })}</small>`;
  if (a > data.cash) return `<small class="neg">${t('Not enough cash')}</small>`;
  return `${line('Fee', usd(feeFor(a)))}${line('You receive', usd(a - feeFor(a)))}`;
}

const history = () => (data.items.length ? `${title('Past withdrawals')}<ul class="list">${data.items.map(w => `
  <li class="row panel"><div class="mid"><b>${usd(w.amount)} · ${esc(w.label)}</b><small>${ago(w.at)} · <bdi dir="ltr">${esc(w.wallet.slice(0, 6))}…${esc(w.wallet.slice(-4))}</bdi></small></div>
  <div class="end"><small>${t(STATUS[w.status])}</small></div></li>`).join('')}</ul>` : '');

function body() {
  const w = data.open;
  if (w) {
    return `<div class="panel pay-box">
      <div class="pay-sum"><b>${usd(w.amount)}</b></div>
      <p><b>${t(STATUS[w.status])}</b></p>
      ${line('You receive', usd(w.receive))}${line('Network', esc(w.label))}
      <div class="addr mono" data-copy="${esc(w.wallet)}">${esc(w.wallet)}</div>
      ${w.status === 'pending' ? `<button type="button" class="btn2 wide" data-wd="cancel" data-id="${w.id}">${t('Cancel and keep the money here')}</button>` : ''}
    </div><p class="note center">${t('We check every withdrawal before it is sent.')}</p>`;
  }
  const blocked = !S.config.withdraw ? t('Withdrawals are not available right now.')
    : !data.deposited ? t('Make a deposit first. Withdrawals go out on the network you deposited with.')
    : data.wagerLeft > 0 ? t('Bet {n} more before you can withdraw. Every deposit has to be played once.', { n: usd(data.wagerLeft) })
    : !data.networks.length ? t('Withdrawals are not available on your deposit network yet.')
    : data.cash < data.min ? t('You need at least {m} in cash to withdraw.', { m: usd(data.min) }) : '';
  if (blocked) return `<div class="panel pay-box"><p>${blocked}</p></div>`;

  if (!data.networks.some(n => n.id === form.network)) form.network = data.networks[0].id;
  const net = data.networks.find(n => n.id === form.network);
  if (!form.wallet) form.wallet = net.last;
  const bonusWarn = S.user.bonus > 0 ? `<p class="neg">${t('Withdrawing cancels your bonus of {n}. It does not come back if you cancel the withdrawal.', { n: usd(S.user.bonus) })}</p>` : '';
  if (form.confirm) {
    const a = amountOf();
    return `<div class="panel pay-box">
      <div class="pay-sum"><b>${usd(a)}</b></div>
      ${line('Fee', usd(feeFor(a)))}${line('You receive', usd(a - feeFor(a)))}${line('Network', esc(net.label))}
      <small class="muted">${t('Check the address carefully. Money sent to a wrong address cannot be recovered.')}</small>
      <div class="addr mono">${esc(form.wallet.trim())}</div>
      ${bonusWarn}
      <button type="button" class="btn-green wide" data-wd="send">${t('Confirm withdrawal')}</button>
      <button type="button" class="btn2 wide" data-wd="edit">${t('Change')}</button>
    </div>`;
  }
  return `<div class="panel wd-form">
    ${line('Cash you can withdraw', usd(data.cash))}
    ${data.networks.length > 1 ? `<div class="filters">${data.networks.map(n => `<button type="button" class="pill ${n.id === form.network ? 'on' : ''}" data-wd="net" data-net="${n.id}">${esc(n.label)}</button>`).join('')}</div>` : line('Network', esc(net.label))}
    <label>${t('Your wallet address')}<input class="wd-in mono" data-wd-in="wallet" dir="ltr" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="64" value="${esc(form.wallet)}"></label>
    <label>${t('Amount in dollars')}<span class="wd-amount"><input class="wd-in" data-wd-in="amount" dir="ltr" inputmode="decimal" maxlength="10" value="${esc(form.amount)}">
      <button type="button" class="btn2" data-wd="all">${t('All')}</button></span></label>
    <div data-wd-sum>${summary()}</div>
    ${bonusWarn}
    <button type="button" class="btn-green wide" data-wd="next">${t('Continue')}</button>
  </div>`;
}

function draw() {
  const el = $('[data-wd-body]');
  if (el && data) el.innerHTML = body() + history();
}

export async function renderWithdraw() {
  root().innerHTML = `${title('Withdraw')}<div data-wd-body><p class="empty">${t('Loading…')}</p></div>`;
  draw(); // what we already had, while the fresh answer is on its way
  try { data = await api('/withdraw'); draw(); }
  catch (e) { const el = $('[data-wd-body]'); if (el) el.innerHTML = `<p class="empty">${esc(t(e.message))}</p>`; }
}

// after anything that moved money: the wallet balance at the top and the screen itself
async function refresh() {
  const s = await api('/state');
  Object.assign(S.user, { cash: s.user.cash, bonus: s.user.bonus, bonusInfo: s.user.bonusInfo });
  setBalance(s.user.balance);
  data = await api('/withdraw');
  draw();
}

// ---------- admin ----------
const button = (cls, w, action, label) => `<button type="button" class="${cls} wide" data-wd="admin" data-id="${w.id}" data-action="${action}">
  ${armed === `${w.id}:${action}` ? t('Tap again to confirm') : t(label, { n: usd(w.receive) })}</button>`;
const ADMIN_STATUS = { pending: 'Waiting for your approval', failed: 'Not paid · the gateway refused it', unknown: 'Unclear · it may already be paid', sending: 'Sending…' };

function drawAdmin() {
  const el = $('[data-wd-admin]');
  if (!el || !rows) return;
  el.innerHTML = rows.map(w => `<div class="panel pay-box">
    <div class="pay-sum"><b>${usd(w.receive)}</b></div>
    <p><bdi>${esc(w.user.name)}</bdi>${w.user.username ? ` · <bdi dir="ltr">@${esc(w.user.username)}</bdi>` : ''} · <bdi dir="ltr">ID ${w.user.id}</bdi></p>
    ${line('Network', esc(w.label))}${line('Taken from balance', usd(w.amount))}${line('Deposited in total', usd(w.deposited))}${line('Paid out before', usd(w.withdrawn))}${line('Asked', ago(w.at))}
    <div class="addr mono" data-copy="${esc(w.wallet)}">${esc(w.wallet)}</div>
    ${w.newAddress ? `<small class="muted">${t('First payout to this address')}</small>` : ''}
    ${w.sharedWith ? `<small class="neg">${t('⚠ {n} other players have used this address', { n: fmt(w.sharedWith) })}</small>` : ''}
    <p><b>${t(ADMIN_STATUS[w.status])}</b></p>
    ${w.message && w.status !== 'pending' ? `<small class="muted"><bdi>${esc(w.message)}</bdi></small>` : ''}
    ${w.status === 'pending' ? button('btn-green', w, 'approve', 'Approve and send {n}') + button('btn2', w, 'reject', 'Reject and refund') : ''}
    ${w.status === 'failed' ? button('btn-green', w, 'approve', 'Try sending {n} again') + button('btn2', w, 'reject', 'Reject and refund') : ''}
    ${w.status === 'unknown' ? `<p>${t('Check the gateway panel before choosing. Choosing wrong pays twice or not at all.')}</p>${button('btn2', w, 'paid', 'The panel shows it was paid')}${button('btn2', w, 'unpaid', 'The panel shows it was not paid')}` : ''}
  </div>`).join('') || `<p class="empty">${t('No open withdrawals')}</p>`;
}

export async function renderAdmin() {
  root().innerHTML = `${title('Withdrawal requests')}<div data-wd-admin><p class="empty">${t('Loading…')}</p></div>`;
  drawAdmin();
  try { rows = (await api('/admin/withdrawals')).items; drawAdmin(); }
  catch (e) { const el = $('[data-wd-admin]'); if (el) el.innerHTML = `<p class="empty">${esc(t(e.message))}</p>`; }
}

// ---------- events ----------
async function once(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } catch (e) { toast(e.message); } finally { busy = false; }
}

root().addEventListener('input', e => {
  const key = e.target.dataset.wdIn;
  if (!key) return;
  form[key] = e.target.value;
  $('[data-wd-sum]').innerHTML = summary();
});

root().addEventListener('click', e => {
  const b = e.target.closest('[data-wd]');
  if (!b) return;
  const what = b.dataset.wd;
  haptic('impactOccurred', 'light');
  if (what === 'net') { form.network = b.dataset.net; form.wallet = ''; return draw(); }
  if (what === 'all') { form.amount = String(data.cash); return draw(); }
  if (what === 'edit') { form.confirm = false; return draw(); }
  if (what === 'next') {
    const a = amountOf(), addr = form.wallet.trim();
    const looksRight = form.network === 'bep20' ? /^0x[0-9a-fA-F]{40}$/.test(addr) : /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr);
    if (!looksRight) return toast('This wallet address is not valid');
    if (!(a >= data.min)) return toast('The minimum withdrawal is $10');
    if (a > data.cash) return toast('Not enough cash');
    form.confirm = true;
    form.rid = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; // a retried send is the same request
    return draw();
  }
  if (what === 'send') {
    return once(async () => {
      await api('/withdraw', { amount: amountOf(), network: form.network, wallet: form.wallet.trim(), rid: form.rid });
      Object.assign(form, { amount: '', confirm: false, rid: null });
      toast('Withdrawal requested');
      await refresh();
    });
  }
  if (what === 'cancel') {
    return once(async () => {
      try { await api(`/withdraw/${b.dataset.id}/cancel`, {}); toast('Withdrawal cancelled'); }
      finally { await refresh(); }
    });
  }
  if (what === 'admin') {
    const key = `${b.dataset.id}:${b.dataset.action}`;
    if (armed !== key) { armed = key; return drawAdmin(); } // every money decision takes two taps
    armed = '';
    return once(async () => {
      b.disabled = true;
      try {
        const r = await api(`/admin/withdrawals/${b.dataset.id}`, { action: b.dataset.action });
        toast({ sent: 'Sent', failed: 'Not paid', unknown: 'Unclear · check the gateway panel', rejected: 'Refunded' }[r.status] ?? r.status);
      } finally { await renderAdmin(); }
    });
  }
});
