import { $, $$, ago, api, busy, can, chart, COLORS, confirmDialog, ctx, date, dt, empty, esc, gameName, initial, newKey, num, onResize, pager, qs, rowLinks, section, signed, skeleton, table, toast, usd, who } from './ui.js';

const FILTERS = ['q', 'registeredFrom', 'registeredTo', 'activeWithinDays', 'inactiveForDays', 'balanceMin', 'balanceMax', 'playedGame', 'neverPlayed', 'status'];

// The filter controls, shared with campaigns and bulk rewards (audience pickers).
export function audienceForm(f = {}, { search = true } = {}) {
  const games = ctx.allGames.map(g => `<option value="${g}" ${f.playedGame === g ? 'selected' : ''}>${esc(gameName(g))}</option>`).join('');
  return `${search ? `<label class="field"><span>Search</span><input class="in" name="q" value="${esc(f.q ?? '')}" placeholder="Name, @username or ID"></label>` : ''}
    <label class="field"><span>Registered from</span><input class="in" type="date" name="registeredFrom" value="${esc(f.registeredFrom ?? '')}"></label>
    <label class="field"><span>Registered to</span><input class="in" type="date" name="registeredTo" value="${esc(f.registeredTo ?? '')}"></label>
    <label class="field"><span>Activity</span><select class="in" name="activity">
      <option value="">Any</option>${[1, 7, 30].map(d => `<option value="a${d}" ${Number(f.activeWithinDays) === d ? 'selected' : ''}>Active in last ${d} day${d > 1 ? 's' : ''}</option>`).join('')}
      ${[7, 14, 30, 60].map(d => `<option value="i${d}" ${Number(f.inactiveForDays) === d ? 'selected' : ''}>Inactive ${d}+ days</option>`).join('')}</select></label>
    <label class="field"><span>Balance from ($)</span><input class="in" type="number" min="0" step="0.01" name="balanceMin" value="${esc(f.balanceMin ?? '')}"></label>
    <label class="field"><span>Balance to ($)</span><input class="in" type="number" min="0" step="0.01" name="balanceMax" value="${esc(f.balanceMax ?? '')}"></label>
    <label class="field"><span>Games</span><select class="in" name="games"><option value="">Any</option>
      <option value="never" ${f.neverPlayed ? 'selected' : ''}>Never played</option>${games.replace(/value="(\w+)"/g, 'value="played:$1"').replace(/>(.+?)</g, '>Played $1<')}</select></label>`;
}
export function readAudience(form) {
  const d = Object.fromEntries(new FormData(form));
  const f = {};
  for (const k of ['q', 'registeredFrom', 'registeredTo', 'balanceMin', 'balanceMax', 'status']) if (d[k]) f[k] = d[k];
  if (d.activity?.startsWith('a')) f.activeWithinDays = Number(d.activity.slice(1));
  if (d.activity?.startsWith('i')) f.inactiveForDays = Number(d.activity.slice(1));
  if (d.games === 'never') f.neverPlayed = true; else if (d.games?.startsWith('played:')) f.playedGame = d.games.slice(7);
  return f;
}

export const usersPage = {
  title: 'Users', perm: 'users.view',
  render(el, _m, query) {
    const f = Object.fromEntries(FILTERS.filter(k => query.get(k)).map(k => [k, query.get(k)]));
    const sort = query.get('sort') || 'joined', dir = query.get('dir') || 'desc', page = Number(query.get('page') || 1);
    const go = extra => { location.hash = `#/users${qs({ ...f, sort, dir, page, ...extra })}`; };
    el.innerHTML = `<div class="card"><form class="filters" id="uf">${audienceForm(f)}
        <label class="field"><span>Status</span><select class="in" name="status"><option value="">Any</option>
          <option value="active" ${f.status === 'active' ? 'selected' : ''}>Active</option><option value="restricted" ${f.status === 'restricted' ? 'selected' : ''}>Restricted</option></select></label>
        <span class="actions" style="margin-left:auto"><button class="btn primary" type="submit">Apply</button><button class="btn ghost" type="button" data-reset>Reset</button>
        ${can('users.export') ? '<button class="btn" type="button" data-csv>Export CSV</button>' : ''}</span></form>
      <div id="ut"></div></div>`;
    const form = $('#uf');
    form.onsubmit = e => { e.preventDefault(); location.hash = `#/users${qs({ ...readAudience(form), sort, dir })}`; };
    $('[data-reset]', form).onclick = () => { location.hash = '#/users'; };
    $('[data-csv]', form)?.addEventListener('click', () => { location.href = `/admin-api/users.csv${qs(readAudience(form))}`; toast('Export started. It includes every user matching the filters.'); });
    section($('#ut'), async box => {
      const r = await api(`/users${qs({ ...f, sort, dir, page, size: 25 })}`);
      box.innerHTML = table([
        { label: 'User', sort: 'name', render: u => who(u) },
        { label: 'Registered', sort: 'joined', render: u => `<span title="${esc(dt(u.joined))}">${esc(date(u.joined))}</span>` },
        { label: 'Last active', sort: 'active', render: u => `<span title="${esc(dt(u.lastActive))}">${esc(ago(u.lastActive))}</span>` },
        { label: 'Rounds', sort: 'rounds', right: true, render: u => num(u.rounds) },
        { label: 'Favorite game', render: u => esc(u.favorite ? gameName(u.favorite) : '—') },
        { label: 'Balance', sort: 'balance', right: true, render: u => `${usd(u.balance)}${u.bonus ? `<br><small class="muted">${usd(u.bonus)} bonus</small>` : ''}` },
        { label: 'Status', render: u => `<span class="pill ${u.status === 'active' ? 'ok' : 'bad'}">${esc(u.status)}</span>${u.blockedBot ? ' <span class="pill warn" title="Blocked the bot">blocked bot</span>' : ''}` },
      ], r.items, { sort, dir, link: u => `#/users/${u.id}` }) + pager(r.total, r.page, r.size);
      rowLinks(box);
      $$('[data-sort]', box).forEach(b => { b.onclick = () => go({ sort: b.dataset.sort, dir: sort === b.dataset.sort && dir === 'desc' ? 'asc' : 'desc', page: 1 }); });
      $$('[data-page]', box).forEach(b => { b.onclick = () => go({ page: Number(b.dataset.page) }); });
    }, skeleton(8, 20));
  },
};

const EVENT_LABEL = {
  app_opened: 'Opened the app', game_opened: 'Opened a game', game_started: 'Started a round', game_completed: 'Finished a round', wallet_viewed: 'Viewed the wallet',
  deposit_opened: 'Opened deposit', withdraw_opened: 'Opened withdraw', bot_started: 'Started the bot', user_registered: 'Registered',
  campaign_received: 'Received a campaign', campaign_clicked: 'Clicked a campaign button',
};
const KIND_LABEL = { deposit: 'Deposit', bet: 'Bet', win: 'Win', bonus_grant: 'Bonus given', bonus_convert: 'Bonus turned into cash', bonus_forfeit: 'Bonus ended',
  withdraw: 'Withdrawal', withdraw_return: 'Withdrawal returned', admin_grant: 'Added by admin', admin_deduct: 'Removed by admin', referral: 'Referral' };
export const kindLabel = k => KIND_LABEL[k] ?? k;

export const profilePage = {
  title: 'User profile', perm: 'users.view', crumbs: () => '<a href="#/users">Users</a><span>/</span>',
  render(el, [id]) {
    let tab = 'overview';
    const load = () => section(el, async box => {
      const p = await api(`/users/${id}`);
      const u = p.user, w = p.wallet, e = p.engagement;
      document.title = `${u.name || u.id} · Plus Games Admin`;
      box.innerHTML = `<div class="card prof-head" style="margin-bottom:14px"><span class="av">${initial(u.name || u.username)}</span>
          <div style="flex:1;min-width:200px"><h2>${esc(u.name || 'No name')} <span class="pill ${u.status === 'active' ? 'ok' : 'bad'}">${esc(u.status)}</span>${u.blockedBot ? ' <span class="pill warn">blocked the bot</span>' : ''}</h2>
            <div class="meta"><span class="mono">ID ${esc(u.id)}</span>${u.username ? `<span>@${esc(u.username)}</span>` : ''}<span>Joined ${esc(dt(u.joined))}</span><span>Last active ${esc(ago(u.lastActive))}</span>
            ${u.lang ? `<span>Language: ${esc(u.lang)}</span>` : ''}${u.source ? `<span>Source: ${esc(u.source)}</span>` : ''}${u.referredBy ? `<span>Invited by <a href="#/users/${u.referredBy}">${u.referredBy}</a></span>` : ''}</div></div>
          <div class="actions">${can('wallet.bonus') || can('wallet.cash') ? '<button class="btn primary" data-act="adjust">Adjust balance</button>' : ''}
            ${can('users.message') ? '<button class="btn" data-act="message">Message</button>' : ''}
            ${can('users.restrict') ? `<button class="btn ${u.status === 'active' ? 'danger' : ''}" data-act="status">${u.status === 'active' ? 'Restrict' : 'Restore access'}</button>` : ''}</div></div>
        <div class="grid g4" style="margin-bottom:14px">
          <div class="card kpi"><span class="label">Balance</span><span class="value">${usd(w.cash + w.bonus)}</span><small class="muted">${usd(w.cash)} cash · ${usd(w.bonus)} bonus</small></div>
          <div class="card kpi"><span class="label">Rounds played</span><span class="value">${num(u.rounds)}</span><small class="muted">Favorite: ${esc(u.favorite ? gameName(u.favorite) : '—')}</small></div>
          <div class="card kpi"><span class="label">Deposited</span><span class="value">${usd(w.deposited)}</span><small class="muted">Withdrawn ${usd(w.withdrawn)}</small></div>
          <div class="card kpi"><span class="label">Player result</span><span class="value ${w.won - w.wagered >= 0 ? 'pos' : 'neg'}">${signed(w.won - w.wagered, usd)}</span><small class="muted">${usd(w.wagered)} wagered</small></div></div>
        <div class="tabs" role="tablist">${['overview', 'engagement', 'wallet', 'audit'].map(t => `<button type="button" role="tab" data-tab="${t}" class="${tab === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
        <div id="tab"></div>`;
      const tabs = {
        overview: () => `<div class="grid g2"><div class="card"><h2>Activity, last 30 days</h2><p class="sub">${num(e.activeDays30)} active day${e.activeDays30 === 1 ? '' : 's'}. Each square is a day.</p>
            <div class="heat" style="margin-top:12px">${heat(e.daily)}</div></div>
          <div class="card"><h2>Account</h2><dl class="dl" style="margin-top:10px"><dt>Telegram ID</dt><dd class="mono">${esc(u.id)}</dd><dt>Username</dt><dd>${u.username ? `@${esc(u.username)}` : '—'}</dd>
            <dt>Display name</dt><dd>${esc(u.name || '—')}</dd><dt>Registered</dt><dd>${esc(dt(u.joined))}</dd><dt>Last opened the app</dt><dd>${esc(dt(u.lastSeen))}</dd>
            <dt>Status</dt><dd>${esc(u.status)}</dd>${w.activeBonus ? `<dt>Active bonus</dt><dd>${usd(w.activeBonus.amount)} · wagered ${usd(w.activeBonus.wagered)} of ${usd(w.activeBonus.required)}</dd>` : ''}</dl></div>
          <div class="card span2"><h2>Recent activity</h2><ul class="timeline" style="margin-top:10px">${e.timeline.map(t => `<li><span>${esc(EVENT_LABEL[t.type] ?? t.type)}${t.game ? ` · ${esc(gameName(t.game))}` : ''}</span><small class="muted">${esc(dt(t.at))}</small></li>`).join('') || '<li class="muted">No tracked events yet.</li>'}</ul></div></div>`,
        engagement: () => `<div class="grid g2"><div class="card"><h2>Rounds by game</h2>${table([
            { label: 'Game', render: g => esc(gameName(g.game)) }, { label: 'Rounds', right: true, render: g => num(g.rounds) },
            { label: 'Won', right: true, render: g => num(g.wins) }, { label: 'Wagered', right: true, render: g => usd(g.wagered) },
            { label: 'Net', right: true, render: g => `<span class="${g.net >= 0 ? 'pos' : 'neg'}">${signed(g.net, usd)}</span>` }, { label: 'Last', render: g => esc(ago(g.last)) }], e.byGame)}</div>
          <div class="card"><h2>Recent rounds</h2>${table([
            { label: 'Game', render: g => esc(gameName(g.game)) }, { label: 'Result', render: g => `<span class="pill ${g.status === 'cashed' ? 'ok' : g.status === 'busted' ? 'bad' : ''}">${g.status === 'cashed' ? `won ${g.mult.toFixed(2)}x` : g.status === 'busted' ? 'lost' : 'in play'}</span>` },
            { label: 'Bet', right: true, render: g => (g.coinEra ? '<small class="muted">coins</small>' : usd(g.bet)) }, { label: 'Length', right: true, render: g => (g.secs == null ? '—' : `${Math.round(g.secs)}s`) },
            { label: 'When', render: g => esc(ago(g.at)) }], e.recent)}</div></div>`,
        wallet: () => `<div class="grid g3" style="margin-bottom:14px">${[['Cash', w.cash], ['Bonus', w.bonus], ['Deposited', w.deposited], ['Bonus received', w.bonusReceived], ['Wagered', w.wagered], ['Won back', w.won],
            ['Added by admins', w.adminGranted], ['Removed by admins', w.adminDeducted], ['Withdrawn', w.withdrawn]].map(([l, v]) => `<div class="card kpi"><span class="label">${l}</span><span class="value" style="font-size:18px">${usd(v)}</span></div>`).join('')}</div>
          <div class="card"><h2>Transactions</h2><p class="sub">Dollar history only; coin-era rows are not shown.</p>${ledgerTable(w.ledger)}</div>
          ${w.withdrawals.length ? `<div class="card" style="margin-top:14px"><h2>Withdrawals</h2>${table([{ label: 'Amount', render: x => usd(x.amount) }, { label: 'Network', key: 'network' },
            { label: 'Wallet', render: x => `<span class="mono small">${esc(x.wallet)}</span>` }, { label: 'Status', render: x => `<span class="pill">${esc(x.status)}</span>` }, { label: 'When', render: x => esc(dt(x.at)) }], w.withdrawals)}</div>` : ''}`,
        audit: () => `<div class="card"><h2>Admin actions on this user</h2>${auditTable(p.audit)}</div>`,
      };
      const drawTab = () => { $('#tab').innerHTML = tabs[tab](); $$('[data-tab]', box).forEach(b => b.classList.toggle('on', b.dataset.tab === tab)); };
      drawTab();
      $$('[data-tab]', box).forEach(b => { b.onclick = () => { tab = b.dataset.tab; drawTab(); }; });
      $('[data-act=adjust]', box)?.addEventListener('click', () => adjustDialog(u, w).then(ok => ok && load()));
      $('[data-act=message]', box)?.addEventListener('click', () => messageDialog(u));
      $('[data-act=status]', box)?.addEventListener('click', async () => {
        const restrict = u.status === 'active';
        const ok = await confirmDialog({ title: restrict ? 'Restrict this account?' : 'Restore access?', danger: restrict, confirm: restrict ? 'Restrict' : 'Restore',
          html: `${restrict ? 'The player can no longer open the app, play, deposit or withdraw. Their balance stays as it is.' : 'The player can use the app again.'}
            <label class="field" style="margin-top:12px"><span>Reason (saved in the audit log)</span><input class="in" id="why" maxlength="200"></label>` });
        if (!ok) return;
        try { await api(`/users/${u.id}/status`, { status: restrict ? 'restricted' : 'active', reason: $('#why').value }); toast(restrict ? 'Account restricted' : 'Access restored'); load(); }
        catch (err) { toast(err.message, 'bad'); }
      });
    }, `<div class="card">${skeleton(4, 18)}</div>`);
    load();
  },
};
const heat = daily => {
  const map = Object.fromEntries(daily.map(d => [d.d, d.c])), max = Math.max(1, ...daily.map(d => d.c));
  return Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 864e5).toLocaleDateString('en-CA', { timeZone: ctx.settings.timezone });
    const v = map[d] ?? 0;
    return `<i title="${d}: ${v} action${v === 1 ? '' : 's'}" style="${v ? `background:rgba(139,92,246,${0.25 + 0.75 * (v / max)})` : ''}"></i>`;
  }).join('');
};
export const ledgerTable = (rows, { player } = {}) => table([
  ...(player ? [{ label: 'Player', render: l => `<a href="#/users/${l.user}">${esc(l.name || l.user)}</a>` }] : []),
  { label: 'ID', render: l => `<span class="mono small">${l.id}</span>` }, { label: 'Type', render: l => `${esc(kindLabel(l.kind))}${l.game ? ` <small class="muted">${esc(gameName(l.game))}</small>` : ''}` },
  { label: 'Wallet', render: l => `<span class="pill ${l.wallet === 'bonus' ? 'acc' : ''}">${esc(l.wallet)}</span>` },
  { label: 'Amount', right: true, render: l => `<span class="${l.amount >= 0 ? 'pos' : 'neg'}">${signed(l.amount, usd)}</span>` },
  { label: 'Before', right: true, render: l => usd(l.before) }, { label: 'After', right: true, render: l => usd(l.after) },
  { label: 'Reason', render: l => (l.reason ? esc(l.reason) : '<span class="muted">—</span>') + (l.admin ? `<br><small class="muted">by ${esc(l.adminName || l.admin)}${l.op ? ` · ${esc(l.op)}` : ''}</small>` : '') },
  { label: 'When', render: l => `<span title="${esc(dt(l.at))}">${esc(ago(l.at))}</span>` }], rows);
export const auditTable = rows => table([
  { label: 'When', render: a => esc(dt(a.at)) }, { label: 'Admin', render: a => `${esc(a.adminName || a.admin || 'system')}` },
  { label: 'Action', render: a => `<span class="mono small">${esc(a.action)}</span>` }, { label: 'Status', render: a => `<span class="pill ${a.status === 'ok' ? 'ok' : 'bad'}">${esc(a.status)}</span>` },
  { label: 'Reason', render: a => esc(a.reason ?? '') }, { label: 'Before → after', render: a => `<small class="mono muted">${esc(JSON.stringify(a.before ?? ''))} → ${esc(JSON.stringify(a.after ?? ''))}</small>` }], rows);

// grant or deduct, with a preview step
export async function adjustDialog(u, w) {
  const wallets = [can('wallet.bonus') && 'bonus', can('wallet.cash') && 'cash'].filter(Boolean);
  const d = $('#dialog'), key = newKey();
  d.innerHTML = `<form method="dialog"><div class="d-body"><h3>Adjust balance · ${esc(u.name || u.id)}</h3>
    <div class="form" style="margin-top:12px">
      <div class="seg" data-g="direction"><button type="button" data-v="grant" class="on">Grant</button><button type="button" data-v="deduct">Deduct</button></div>
      <div class="seg" data-g="wallet">${wallets.map((x, i) => `<button type="button" data-v="${x}" class="${i ? '' : 'on'}">${x === 'bonus' ? 'Bonus' : 'Cash (real money)'}</button>`).join('')}</div>
      <label class="field"><span>Amount in dollars</span><input class="in" id="amt" type="number" min="0.01" step="0.01" max="1000" required></label>
      <label class="field"><span>Reason (required, saved with the transaction)</span><input class="in" id="why" maxlength="200" required></label>
      <div class="banner" id="pv">Now: ${usd(w.cash)} cash · ${usd(w.bonus)} bonus</div>
      <p class="small muted" id="hint"></p></div></div>
    <div class="d-foot"><button type="button" class="btn ghost" data-no>Cancel</button><button type="button" class="btn primary" data-go>Review</button></div></form>`;
  const st = { direction: 'grant', wallet: wallets[0] };
  const hint = () => {
    $('#hint', d).textContent = st.wallet === 'bonus' ? 'Bonus money follows the bonus rules: it must be wagered 30x and bets stay at $5 or less while a bonus is active.'
      : 'Cash is real money the player can withdraw.';
    const a = Number($('#amt', d).value) || 0, s = st.direction === 'grant' ? 1 : -1;
    const after = { cash: w.cash + (st.wallet === 'cash' ? s * a : 0), bonus: w.bonus + (st.wallet === 'bonus' ? s * a : 0) };
    $('#pv', d).innerHTML = `Now: ${usd(w.cash)} cash · ${usd(w.bonus)} bonus${a ? `<br>After: <b>${usd(after.cash)} cash · ${usd(after.bonus)} bonus</b>` : ''}`;
  };
  $$('.seg', d).forEach(g => { g.onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; st[g.dataset.g] = b.dataset.v; $$('button', g).forEach(x => x.classList.toggle('on', x === b)); hint(); }; });
  $('#amt', d).oninput = hint; hint();
  return new Promise(res => {
    $('[data-no]', d).onclick = () => { d.close(); res(false); };
    $('[data-go]', d).onclick = async e => {
      const amount = Number($('#amt', d).value), reason = $('#why', d).value.trim();
      if (!(amount > 0)) return toast('Enter an amount', 'bad');
      if (reason.length < 3) return toast('Write a reason', 'bad');
      const btn = e.currentTarget;
      if (!btn.dataset.armed) { btn.dataset.armed = '1'; btn.textContent = `${st.direction === 'grant' ? 'Grant' : 'Deduct'} ${usd(amount)} ${st.wallet}`; return; }
      await busy(btn, async () => {
        const r = await api('/wallet/adjust', { userId: u.id, wallet: st.wallet, direction: st.direction, amount, reason, key });
        toast(r.repeat || !r.after ? 'Already done (same request)' : `Done. New balance: ${usd(r.after.cash)} cash · ${usd(r.after.bonus)} bonus`);
        d.close(); res(true);
      });
    };
    d.showModal();
  });
}

async function messageDialog(u) {
  const ok = await confirmDialog({ title: `Message ${u.name || u.id}`, confirm: 'Send',
    html: `<p>The bot sends this text to the player in Telegram. It is saved in the audit log.</p><textarea class="in" id="msg" maxlength="4096"></textarea>` });
  if (!ok) return;
  try { await api(`/users/${u.id}/message`, { text: $('#msg').value }); toast('Message sent'); } catch (e) { toast(e.message, 'bad'); }
}
export { chart, COLORS, onResize, empty };
