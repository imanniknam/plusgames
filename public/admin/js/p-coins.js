import { $, $$, api, busy, can, confirmDialog, ctx, dt, empty, esc, newKey, num, pager, qs, section, skeleton, table, toast, usd } from './ui.js';
import { adjustDialog, audienceForm, kindLabel, ledgerTable, readAudience } from './p-users.js';

// "Coins" in the brief: here everything is US dollars, in two wallets (cash and bonus).
export const coinsPage = {
  title: 'Balance management', perm: 'transactions.view',
  render(el) {
    const single = can('wallet.bonus') || can('wallet.cash'), bulk = can('wallet.bulk');
    el.innerHTML = `<div class="banner">Plus Games balances are US dollars in two wallets: <b>cash</b> (real money, can be withdrawn) and <b>bonus</b> (must be wagered 30x first).
        Every change is written to the ledger and the audit log with your name and reason. Limits: $${1000} per single change, $${100} per player and $${'10,000'} in total per bulk reward.</div>
      <div class="grid g2" style="align-items:start">
        <div class="card"><h2>One player</h2><p class="sub">Find a player, then grant or deduct.</p>
          ${single ? `<div class="form" style="margin-top:12px"><label class="field"><span>Player</span><input class="in" id="who" placeholder="Name, @username or Telegram ID" autocomplete="off"></label><div id="whoRes"></div></div>` : '<p class="muted">Your role cannot change balances.</p>'}</div>
        <div class="card"><h2>Bulk reward</h2><p class="sub">Give the same amount to every player who matches a filter. Restricted players are skipped. Safe to retry: nobody is paid twice.</p>
          ${bulk ? `<form class="form" id="bf" style="margin-top:12px"><div class="filters" style="padding:0">${audienceForm({}, { search: false })}</div>
            <div class="row2"><label class="field"><span>Wallet</span><select class="in" name="wallet"><option value="bonus">Bonus</option>${can('wallet.cash') ? '<option value="cash">Cash (real money)</option>' : ''}</select></label>
              <label class="field"><span>Amount per player ($)</span><input class="in" name="amount" type="number" min="0.01" max="100" step="0.01" required></label></div>
            <label class="field"><span>Reason (required)</span><input class="in" name="reason" maxlength="200" required></label>
            <div class="banner" id="bpv">Pick an amount to see the total.</div>
            <div class="actions"><button class="btn primary" type="submit">Review and send</button></div></form>` : '<p class="muted">Your role cannot run bulk rewards.</p>'}</div></div>
      <div class="card" style="margin-top:14px"><h2>Bulk rewards</h2><div id="bl"></div></div>
      <div class="card" style="margin-top:14px"><div class="card-head"><div><h2>Latest admin changes</h2></div><a class="btn sm" href="#/transactions?admin=any">All of them →</a></div><div id="al"></div></div>`;

    if (single) {
      let t;
      $('#who').oninput = e => {
        clearTimeout(t);
        const q = e.target.value.trim();
        if (!q) { $('#whoRes').innerHTML = ''; return; }
        t = setTimeout(async () => {
          const { items } = await api(`/search${qs({ q })}`);
          $('#whoRes').innerHTML = items.length ? `<div class="search-results" style="position:static;display:block">${items.map(u => `<button type="button" data-id="${u.id}">${esc(u.name || 'No name')} <small class="muted">${u.username ? `@${esc(u.username)} · ` : ''}${u.id} · ${usd(u.balance)} balance</small></button>`).join('')}</div>` : empty('No player found');
        }, 250);
      };
      $('#whoRes').onclick = async e => {
        const b = e.target.closest('[data-id]'); if (!b) return;
        const p = await api(`/users/${b.dataset.id}`);
        if (await adjustDialog(p.user, p.wallet)) { $('#who').value = ''; $('#whoRes').innerHTML = ''; loadAdmin(); }
      };
    }

    if (bulk) {
      const f = $('#bf');
      const val = () => { const d = Object.fromEntries(new FormData(f)); return { audience: readAudience(f), wallet: d.wallet, amount: Number(d.amount), reason: d.reason.trim() }; };
      let t;
      const pv = () => {
        clearTimeout(t);
        const v = val();
        if (!(v.amount > 0)) { $('#bpv').textContent = 'Pick an amount to see the total.'; return; }
        t = setTimeout(async () => {
          try {
            const r = await api('/wallet/bulk/preview', { audience: v.audience, amount: v.amount });
            $('#bpv').innerHTML = `<b>${num(r.users)}</b> players × ${usd(r.amount)} = <b>${usd(r.total)}</b> ${v.wallet}${r.total > r.limit ? ` — <span class="neg">over the $${num(r.limit)} limit</span>` : ''}`;
          } catch (e) { $('#bpv').textContent = e.message; }
        }, 300);
      };
      f.addEventListener('input', pv); f.addEventListener('change', pv);
      let key = newKey();
      f.onsubmit = async e => {
        e.preventDefault();
        const v = val(), btn = $('[type=submit]', f);
        if (v.reason.length < 3) return toast('Write a reason', 'bad');
        const r = await api('/wallet/bulk/preview', { audience: v.audience, amount: v.amount }).catch(err => { toast(err.message, 'bad'); return null; });
        if (!r) return;
        const ok = await confirmDialog({ title: 'Send this reward?', danger: v.wallet === 'cash', confirm: `Give ${usd(r.total)}`, type: v.wallet === 'cash' ? 'CASH' : null,
          html: `${num(r.users)} players each get <b>${usd(r.amount)}</b> ${v.wallet === 'cash' ? '<b>cash (real, withdrawable money)</b>' : 'bonus'}. Total <b>${usd(r.total)}</b>.<br>Reason: ${esc(v.reason)}` });
        if (!ok) return;
        await busy(btn, async () => {
          const out = await api('/wallet/bulk', { ...v, key });
          key = newKey(); f.reset(); pv();
          toast(out.status === 'done' ? `Done: ${num(out.done)} players paid` : 'Started. It continues in the list below.');
          loadBulk();
        });
      };
    }

    let timer;
    const loadBulk = quiet => section($('#bl'), async box => {
      const { items } = await api('/wallet/bulk');
      box.innerHTML = items.length ? table([
        { label: 'When', render: o => esc(dt(o.createdAt)) }, { label: 'By', render: o => esc(o.adminName || o.admin) },
        { label: 'Reward', render: o => `${usd(o.amount)} <span class="pill ${o.wallet === 'cash' ? 'warn' : 'acc'}">${o.wallet}</span><br><small class="muted">${esc(o.reason)}</small>` },
        { label: 'Progress', render: o => `<div class="progress"><i style="width:${(o.done / Math.max(1, o.total)) * 100}%;background:var(--ok)"></i><i style="width:${((o.skipped + o.cancelled) / Math.max(1, o.total)) * 100}%;background:var(--muted)"></i></div>
            <small class="muted">${num(o.done)} of ${num(o.total)} paid${o.skipped ? `, ${num(o.skipped)} skipped` : ''}${o.cancelled ? `, ${num(o.cancelled)} cancelled` : ''}</small>` },
        { label: 'Paid', right: true, render: o => usd(o.paid) },
        { label: 'Status', render: o => `<span class="pill ${o.status === 'done' ? 'ok' : o.status === 'running' ? 'warn' : 'bad'}">${esc(o.status)}</span>` },
        { label: '', render: o => (o.status === 'running' && bulk ? `<span class="actions"><button class="btn sm" data-run="${o.id}">Continue</button><button class="btn sm danger" data-stop="${o.id}">Stop</button></span>` : '') },
      ], items) : empty('No bulk rewards yet');
      $$('[data-run]', box).forEach(b => { b.onclick = () => busy(b, async () => { await api(`/wallet/bulk/${b.dataset.run}/run`, {}); loadBulk(true); }); });
      $$('[data-stop]', box).forEach(b => {
        b.onclick = async () => {
          if (await confirmDialog({ title: 'Stop this reward?', danger: true, confirm: 'Stop', html: 'Players already paid keep it. Nobody else is paid.' })) {
            await busy(b, async () => { await api(`/wallet/bulk/${b.dataset.stop}/cancel`, {}); toast('Stopped'); loadBulk(true); });
          }
        };
      });
      clearTimeout(timer);
      const running = items.find(o => o.status === 'running');
      if (running && bulk) timer = setTimeout(async () => { await api(`/wallet/bulk/${running.id}/run`, {}).catch(() => {}); loadBulk(true); }, 1500);
    }, quiet ? $('#bl').innerHTML : skeleton(3, 22));
    const loadAdmin = () => section($('#al'), async box => {
      const r = await api('/transactions?admin=any&size=10');
      box.innerHTML = adminRows(r.items);
    }, skeleton(3, 18));
    loadBulk(); loadAdmin();
    return () => clearTimeout(timer);
  },
};
const adminRows = rows => table([
  { label: 'Player', render: l => `<a href="#/users/${l.user}">${esc(l.name || l.user)}</a>` }, { label: 'Change', render: l => `${esc(kindLabel(l.kind))} <span class="pill">${l.wallet}</span>` },
  { label: 'Amount', right: true, render: l => `<span class="${l.amount >= 0 ? 'pos' : 'neg'}">${l.amount >= 0 ? '+' : '−'}${usd(Math.abs(l.amount))}</span>` },
  { label: 'Reason', render: l => esc(l.reason ?? '') }, { label: 'By', render: l => esc(l.adminName || l.admin) }, { label: 'When', render: l => esc(dt(l.at)) }], rows);

const KINDS = ['deposit', 'bet', 'win', 'bonus_grant', 'bonus_convert', 'bonus_forfeit', 'withdraw', 'withdraw_return', 'admin_grant', 'admin_deduct', 'referral'];
export const transactionsPage = {
  title: 'Transactions', perm: 'transactions.view',
  render(el, _m, query) {
    const f = Object.fromEntries(['user', 'kind', 'wallet', 'admin', 'from', 'to', 'page'].filter(k => query.get(k)).map(k => [k, query.get(k)]));
    el.innerHTML = `<div class="card"><form class="filters" id="tf">
        <label class="field"><span>Player ID</span><input class="in" name="user" value="${esc(f.user ?? '')}" inputmode="numeric"></label>
        <label class="field"><span>Type</span><select class="in" name="kind"><option value="">Any</option>${KINDS.map(k => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${esc(kindLabel(k))}</option>`).join('')}</select></label>
        <label class="field"><span>Wallet</span><select class="in" name="wallet"><option value="">Both</option><option value="cash" ${f.wallet === 'cash' ? 'selected' : ''}>Cash</option><option value="bonus" ${f.wallet === 'bonus' ? 'selected' : ''}>Bonus</option></select></label>
        <label class="field"><span>Made by</span><select class="in" name="admin"><option value="">Anyone</option><option value="any" ${f.admin === 'any' ? 'selected' : ''}>Admins only</option></select></label>
        <label class="field"><span>From (UTC)</span><input class="in" type="date" name="from" value="${esc(f.from ?? '')}"></label>
        <label class="field"><span>To (UTC)</span><input class="in" type="date" name="to" value="${esc(f.to ?? '')}"></label>
        <span class="actions" style="margin-left:auto"><button class="btn primary">Apply</button><a class="btn ghost" href="#/transactions">Reset</a></span></form><div id="tl"></div></div>`;
    $('#tf').onsubmit = e => { e.preventDefault(); location.hash = `#/transactions${qs(Object.fromEntries(new FormData(e.target)))}`; };
    section($('#tl'), async box => {
      const r = await api(`/transactions${qs(f)}`);
      box.innerHTML = `<p class="sub">Dollar history only. Rows from the old coin version are hidden. Before and after are the player's balance in that wallet.</p>${ledgerTable(r.items, { player: true })}` + pager(r.total, r.page, r.size);
      $$('[data-page]', box).forEach(b => { b.onclick = () => { location.hash = `#/transactions${qs({ ...f, page: b.dataset.page })}`; }; });
    }, skeleton(8, 18));
  },
};
export { ctx };
