import { $, $$, api, busy, can, confirmDialog, ctx, dt, empty, esc, num, pager, qs, section, skeleton, table, toast } from './ui.js';
import { auditTable } from './p-users.js';

export const auditPage = {
  title: 'Audit log', perm: 'audit.view',
  render(el, _m, query) {
    const f = Object.fromEntries(['admin', 'action', 'target', 'from', 'to', 'page'].filter(k => query.get(k)).map(k => [k, query.get(k)]));
    el.innerHTML = `<div class="card"><p class="sub" style="margin-bottom:12px">Every admin action, including refused ones. Entries can never be changed or deleted.</p><form class="filters" id="af">
        <label class="field"><span>Admin ID</span><input class="in" name="admin" value="${esc(f.admin ?? '')}" inputmode="numeric"></label>
        <label class="field"><span>Action</span><select class="in" name="action"><option value="">Any</option></select></label>
        <label class="field"><span>Target ID</span><input class="in" name="target" value="${esc(f.target ?? '')}"></label>
        <label class="field"><span>From (UTC)</span><input class="in" type="date" name="from" value="${esc(f.from ?? '')}"></label>
        <label class="field"><span>To (UTC)</span><input class="in" type="date" name="to" value="${esc(f.to ?? '')}"></label>
        <span class="actions" style="margin-left:auto"><button class="btn primary">Apply</button><a class="btn ghost" href="#/audit">Reset</a></span></form><div id="al"></div></div>`;
    $('#af').onsubmit = e => { e.preventDefault(); location.hash = `#/audit${qs(Object.fromEntries(new FormData(e.target)))}`; };
    section($('#al'), async box => {
      const r = await api(`/audit${qs(f)}`);
      $('#af [name=action]').innerHTML = `<option value="">Any</option>${r.actions.map(a => `<option ${a === f.action ? 'selected' : ''}>${esc(a)}</option>`).join('')}`;
      box.innerHTML = table([
        { label: 'When', render: a => esc(dt(a.at)) }, { label: 'Admin', render: a => (a.admin ? `${esc(a.adminName || '')} <small class="mono muted">${a.admin}</small>` : '<span class="muted">system</span>') },
        { label: 'Action', render: a => `<span class="mono small">${esc(a.action)}</span>` },
        { label: 'Target', render: a => (a.targetId ? (a.targetType === 'user' ? `<a href="#/users/${esc(a.targetId)}">user ${esc(a.targetId)}</a>` : a.targetType === 'campaign' ? `<a href="#/campaigns/${esc(a.targetId)}">campaign ${esc(a.targetId)}</a>` : `${esc(a.targetType ?? '')} ${esc(a.targetId)}`) : '') },
        { label: 'Status', render: a => `<span class="pill ${a.status === 'ok' ? 'ok' : 'bad'}">${esc(a.status)}</span>` },
        { label: 'Reason', render: a => esc(a.reason ?? '') },
        { label: 'Details', render: a => (a.before || a.after ? `<details><summary class="small">Show</summary><pre class="mono small" style="white-space:pre-wrap;max-width:420px">${a.before ? `before: ${esc(JSON.stringify(a.before, null, 1))}\n` : ''}${a.after ? `after: ${esc(JSON.stringify(a.after, null, 1))}` : ''}</pre></details>` : '') },
      ], r.items) + pager(r.total, r.page, r.size);
      $$('[data-page]', box).forEach(b => { b.onclick = () => { location.hash = `#/audit${qs({ ...f, page: b.dataset.page })}`; }; });
    }, skeleton(8, 18));
  },
};

export const settingsPage = {
  title: 'Settings', perm: 'settings.view',
  render(el) {
    const edit = can('settings.edit');
    el.innerHTML = `<div class="grid g2" style="align-items:start"><div class="card" id="sg"></div><div class="card" id="sh"></div>
      <div class="card span2" id="sa"></div><div class="card span2" id="sp"></div></div>`;

    section($('#sg'), async box => {
      const { settings: s, timezones } = await api('/settings');
      box.innerHTML = `<h2>Dashboard</h2><form class="form" id="sf" style="margin-top:12px">
        <label class="field"><span>Timezone for days and charts</span><select class="in" name="timezone" ${edit ? '' : 'disabled'}>${timezones.map(t => `<option ${t === s.timezone ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <label class="field"><span>Default date range</span><select class="in" name="defaultRangeDays" ${edit ? '' : 'disabled'}>${[7, 14, 30, 90].map(d => `<option value="${d}" ${d === s.defaultRangeDays ? 'selected' : ''}>Last ${d} days</option>`).join('')}</select></label>
        <p class="small muted">Event tracking (app opens, screen views) started ${s.trackingStarted ? esc(dt(s.trackingStarted)) : 'not yet'}. Earlier activity comes from rounds played only.</p>
        ${edit ? '<div class="actions"><button class="btn primary">Save</button></div>' : ''}</form>`;
      $('#sf').onsubmit = e => {
        e.preventDefault();
        const d = Object.fromEntries(new FormData(e.target));
        busy($('button', e.target), async () => {
          ctx.settings = await api('/settings', { timezone: d.timezone, defaultRangeDays: Number(d.defaultRangeDays) });
          toast('Saved');
        });
      };
    }, skeleton(4, 20));

    section($('#sh'), async box => {
      const h = await api('/health');
      const dot = ok => `<span class="pill ${ok ? 'ok' : ok === false ? 'bad' : ''}">${ok ? 'OK' : ok === false ? 'Problem' : 'Not set'}</span>`;
      box.innerHTML = `<h2>System health</h2><dl class="dl" style="margin-top:12px">
        <dt>Database</dt><dd>${dot(h.database.ok)} ${esc(h.database.kind)}${h.database.ms != null ? ` · ${h.database.ms} ms` : ''}</dd>
        <dt>Database tables</dt><dd>${dot(h.database.schemaCurrent)}</dd>
        <dt>Telegram bot</dt><dd>${h.telegram.bot ? `${dot(h.telegram.bot.ok)} ${h.telegram.bot.ok ? `@${esc(h.telegram.bot.username)}` : esc(h.telegram.bot.error)}` : dot(null)}</dd>
        <dt>Bot webhook</dt><dd>${h.telegram.webhook ? `${dot(h.telegram.webhook.ok)} ${esc(h.telegram.webhook.host ?? h.telegram.webhook.error ?? 'not set')}${h.telegram.webhook.pending ? ` · ${num(h.telegram.webhook.pending)} waiting` : ''}` : dot(null)}</dd>
        ${h.telegram.webhook?.lastError ? `<dt>Last webhook error</dt><dd class="neg">${esc(h.telegram.webhook.lastError)}<br><small class="muted">${esc(dt(h.telegram.webhook.lastErrorAt))}</small></dd>` : ''}
        ${['BOT_TOKEN', 'WEBHOOK_SECRET', 'APP_URL', 'CRON_SECRET'].map(k => `<dt class="mono small">${k}</dt><dd>${h.config[k] ? '<span class="pill ok">set</span>' : '<span class="pill warn">missing</span>'}</dd>`).join('')}
        <dt>Owners from ADMIN_IDS</dt><dd>${num(h.config.ADMIN_IDS)}</dd>
        <dt>Deposit networks</dt><dd>${esc(h.config.depositNetworks.join(', ') || 'none')}</dd><dt>Payout networks</dt><dd>${esc(h.config.payoutNetworks.join(', ') || 'none')}</dd>
        <dt>Campaigns going out</dt><dd>${num(h.queues.campaigns)}</dd><dt>Bulk rewards running</dt><dd>${num(h.queues.bulk)}</dd><dt>Withdrawals waiting</dt><dd>${num(h.queues.withdrawals)}</dd></dl>
        <p class="small muted" style="margin-top:10px">Secret values are never shown here, only whether they are set.</p>`;
    }, skeleton(6, 18));

    const loadAdmins = () => section($('#sa'), async box => {
      const { items } = await api('/admins');
      const manage = can('admins.manage');
      box.innerHTML = `<div class="card-head"><div><h2>Admins</h2><p>People who can sign in here: on the web with a username and password, or (with Telegram) by sending /admin to the bot. Changing a role or password signs that person out.</p></div></div>
        ${table([{ label: 'Admin', render: a => `<b>${esc(a.name || 'No name')}</b>${a.username ? ` <small class="muted">@${esc(a.username)}</small>` : ''}<br><small class="mono muted">${a.telegram ? a.id : 'web only'}</small>` },
          { label: 'Web login', render: a => (a.login ? `<span class="mono">${esc(a.login)}</span>` : '<span class="muted">none</span>')
            + (manage ? ` <button type="button" class="btn sm" data-pw="${a.id}">${a.login ? 'Change' : 'Set up'}</button>` : '') },
          { label: 'Role', render: a => `<span class="pill ${a.role === 'owner' ? 'acc' : ''}">${esc(a.role)}</span>${a.fromEnv ? ' <small class="muted">from ADMIN_IDS</small>' : ''}` },
          { label: 'Status', render: a => `<span class="pill ${a.active ? 'ok' : 'bad'}">${a.active ? 'active' : 'removed'}</span>` },
          { label: 'Last sign-in', render: a => esc(dt(a.lastLogin)) },
          { label: '', render: a => (manage && !a.fromEnv ? `<span class="actions"><select class="in sm" data-role="${a.id}">${['owner', 'admin', 'analyst'].map(r => `<option ${r === a.role ? 'selected' : ''}>${r}</option>`).join('')}</select>
            <button class="btn sm ${a.active ? 'danger' : ''}" data-toggle="${a.id}" data-active="${a.active}">${a.active ? 'Remove' : 'Restore'}</button></span>` : '') }], items)}
        ${manage ? `<h3 style="margin:16px 0 4px">Add an admin</h3><p class="small muted">Give a username and password for web sign-in. The Telegram user ID is optional (only needed to sign in through the bot and get the weekly report in Telegram).</p>
          <form class="filters" id="na" style="padding:8px 0 0">
          <label class="field"><span>Name</span><input class="in" name="name" maxlength="60" required></label>
          <label class="field"><span>Username</span><input class="in" name="login" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32" pattern="[A-Za-z0-9._\\-]{3,32}"></label>
          <label class="field"><span>Password</span><span class="actions" style="flex-wrap:nowrap"><input class="in mono" name="password" autocomplete="new-password" minlength="10" maxlength="200"><button type="button" class="btn sm" data-gen>Generate</button></span></label>
          <label class="field"><span>Telegram user ID (optional)</span><input class="in" name="id" inputmode="numeric"></label>
          <label class="field"><span>Role</span><select class="in" name="role"><option value="analyst">analyst (view only)</option><option>admin</option><option>owner</option></select></label>
          <span class="actions"><button class="btn primary">Add admin</button></span></form>` : ''}`;
      const gen = () => { const a = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.getRandomValues(new Uint32Array(14)), x => a[x % a.length]).join(''); };
      $('[data-gen]', box)?.addEventListener('click', () => { $('#na [name=password]').value = gen(); });
      $$('[data-pw]', box).forEach(b => { b.onclick = async () => {
        const a = items.find(x => x.id === Number(b.dataset.pw)), d = $('#dialog');
        d.innerHTML = `<form method="dialog"><div class="d-body"><h3>Web login for ${esc(a.name || a.id)}</h3>
          <div class="d-text"><div class="grid" style="gap:10px;margin-top:8px">
          <label class="field"><span>Username</span><input class="in" name="login" value="${esc(a.login ?? '')}" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32"></label>
          <label class="field"><span>New password (at least 10 characters)</span><span class="actions" style="flex-wrap:nowrap"><input class="in mono" name="password" autocomplete="new-password" value="${gen()}"><button type="button" class="btn sm" data-g>Generate</button></span></label>
          <p class="small muted">Copy the password now and send it to them privately. It is stored only as a hash and cannot be shown again. They are signed out everywhere.</p></div></div></div>
          <div class="d-foot">${a.login && a.telegram ? '<button type="button" class="btn ghost danger" data-rm>Remove web login</button>' : ''}<button type="button" class="btn ghost" data-no>Cancel</button><button type="button" class="btn primary" data-ok>Save</button></div></form>`;
        const close = () => d.close();
        $('[data-g]', d).onclick = () => { $('[name=password]', d).value = gen(); };
        $('[data-no]', d).onclick = close;
        const send = (body, btn) => busy(btn, async () => { await api(`/admins/${a.id}/web-login`, body); toast('Saved'); close(); loadAdmins(); });
        $('[data-ok]', d).onclick = e => send({ login: $('[name=login]', d).value.trim(), password: $('[name=password]', d).value }, e.currentTarget);
        $('[data-rm]', d)?.addEventListener('click', e => send({ remove: true }, e.currentTarget));
        d.showModal();
      }; });
      const save = async (body, btn) => busy(btn, async () => { await api('/admins', body); toast('Saved'); loadAdmins(); });
      $$('[data-role]', box).forEach(s => { s.onchange = async () => {
        const a = items.find(x => x.id === Number(s.dataset.role));
        if (await confirmDialog({ title: `Make ${a.name || a.id} ${s.value}?`, html: 'They will be signed out and get the new permissions when they sign in again.', confirm: 'Change role' })) save({ id: a.id, role: s.value, active: a.active }, s);
        else s.value = a.role;
      }; });
      $$('[data-toggle]', box).forEach(b => { b.onclick = async () => {
        const a = items.find(x => x.id === Number(b.dataset.toggle));
        if (await confirmDialog({ title: a.active ? 'Remove this admin?' : 'Restore this admin?', danger: a.active, confirm: a.active ? 'Remove' : 'Restore', html: a.active ? 'They are signed out at once and cannot sign in again.' : 'They can sign in again.' })) save({ id: a.id, role: a.role, active: !a.active }, b);
      }; });
      $('#na')?.addEventListener('submit', e => {
        e.preventDefault();
        const d = Object.fromEntries(new FormData(e.target));
        if (!d.id && !d.login) return toast('Give a username and password, or a Telegram user ID', 'bad');
        save({ id: d.id ? Number(d.id) : null, name: d.name, role: d.role, active: true, ...(d.login && { login: d.login.trim(), password: d.password }) }, $('button.primary', e.target));
      });
    }, skeleton(4, 20));
    loadAdmins();

    section($('#sp'), async box => {
      const p = await api('/permissions');
      const keys = Object.keys(p.perms);
      box.innerHTML = `<div class="card-head"><div><h2>Role permissions</h2><p>Owners can do everything. ${edit ? 'Tick what admins and analysts may do.' : ''} The server checks these on every request.</p></div></div>
        <form id="pf"><div class="table-wrap"><table><thead><tr><th>Permission</th><th class="r">Owner</th><th class="r">Admin</th><th class="r">Analyst</th></tr></thead><tbody>
        ${keys.map(k => `<tr><td>${esc(p.perms[k])} <small class="mono muted">${k}</small></td><td class="r">✓</td>${['admin', 'analyst'].map(r => `<td class="r">${p.ownerOnly.includes(k) ? '<span class="muted">owner only</span>'
          : `<input type="checkbox" name="${r}" value="${k}" ${p.roles[r].includes(k) ? 'checked' : ''} ${edit ? '' : 'disabled'} aria-label="${esc(p.perms[k])} for ${r}">`}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        ${edit ? '<div class="actions" style="margin-top:12px"><button class="btn primary">Save permissions</button><button type="button" class="btn ghost" data-def>Reset to defaults</button></div>' : ''}</form>`;
      const f = $('#pf');
      f.onsubmit = e => {
        e.preventDefault();
        const fd = new FormData(f);
        busy($('button', f), async () => { await api('/permissions', { admin: fd.getAll('admin'), analyst: fd.getAll('analyst') }); toast('Permissions saved. They apply on the next request.'); });
      };
      $('[data-def]', f)?.addEventListener('click', () => {
        $$('input[type=checkbox]', f).forEach(c => { c.checked = p.defaults[c.name].includes(c.value); });
        toast('Defaults restored. Press Save to keep them.');
      });
    }, skeleton(8, 18));
  },
};
export { empty };
