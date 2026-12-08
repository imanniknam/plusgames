import { $, $$, api, busy, can, confirmDialog, dt, empty, esc, num, pct, rowLinks, section, skeleton, table, toast } from './ui.js';
import { audienceForm, readAudience } from './p-users.js';

const STATUS = { draft: '', scheduled: 'acc', sending: 'warn', done: 'ok', cancelled: 'bad' };
const pill = s => `<span class="pill ${STATUS[s] ?? ''}">${esc(s)}</span>`;
const progress = c => {
  const t = Math.max(1, c.counts.total), w = k => `${(c.counts[k] / t) * 100}%`;
  return `<div class="progress" title="${num(c.counts.sent)} sent, ${num(c.counts.failed)} failed, ${num(c.counts.blocked)} blocked, ${num(c.counts.pending)} waiting">
    <i style="width:${w('sent')};background:var(--ok)"></i><i style="width:${w('blocked')};background:var(--warn)"></i><i style="width:${w('failed')};background:var(--bad)"></i></div>`;
};
// Keeps a sending campaign moving while the dashboard is open (a cron also does it in the background).
function pump(onTick) {
  let stop = false, t;
  const run = async () => {
    if (stop) return;
    try { await api('/campaigns/tick', {}); } catch { /* the next run retries */ }
    if (!stop) { await onTick(); t = setTimeout(run, 2500); }
  };
  t = setTimeout(run, 300);
  return () => { stop = true; clearTimeout(t); };
}

export const campaignsPage = {
  title: 'Campaigns', perm: 'campaigns.view',
  render(el) {
    el.innerHTML = `<div class="card"><div class="card-head"><div><h2>Telegram campaigns</h2><p>Messages the bot sends to players. Players who blocked the bot or are restricted are skipped.</p></div>
      ${can('campaigns.send') ? '<a class="btn primary" href="#/campaigns/new">New campaign</a>' : ''}</div><div id="cl"></div></div>`;
    let live = null;
    const load = quiet => section($('#cl'), async box => {
      const { items } = await api('/campaigns');
      box.innerHTML = items.length ? table([
        { label: 'Campaign', render: c => `<b>${esc(c.name)}</b><br><small class="muted">${esc(c.text.slice(0, 70))}${c.text.length > 70 ? '…' : ''}</small>` },
        { label: 'Status', render: c => pill(c.status) + (c.status === 'scheduled' ? `<br><small class="muted">${esc(dt(c.scheduledAt))}</small>` : '') },
        { label: 'Delivery', render: c => (c.counts.total ? `${progress(c)}<small class="muted">${num(c.counts.sent)} of ${num(c.counts.total)} sent</small>` : '<span class="muted">—</span>') },
        { label: 'Clicked', right: true, render: c => (c.counts.sent ? `${num(c.clickers)} <small class="muted">${pct((c.clickers / c.counts.sent) * 100)}</small>` : '—') },
        { label: 'Created', render: c => esc(dt(c.createdAt)) },
      ], items, { link: c => `#/campaigns/${c.id}` }) : empty('No campaigns yet', can('campaigns.send') ? 'Create one to message your players.' : '');
      rowLinks(box);
      if (items.some(c => c.status === 'sending' || (c.status === 'scheduled' && new Date(c.scheduledAt) <= new Date())) && !live) live = pump(() => load(true));
    }, quiet ? $('#cl').innerHTML : skeleton(5, 22));
    load();
    return () => live?.();
  },
};

// ---------- editor ----------
const preview = c => `<div class="tg-preview"><div class="tg-bubble">${c.mediaType ? `<div class="media">${c.mediaType === 'photo' ? 'Photo' : 'Video'}${c.mediaUrl ? `<br><small>${esc(c.mediaUrl.slice(0, 50))}</small>` : ''}</div>` : ''}
  <p>${esc(c.text || 'Your message appears here.')}</p></div>
  ${c.buttons.length ? `<div class="tg-btns">${c.buttons.map(b => `<span>${esc(b.text || 'Button')}${b.app ? ' ↗' : ''}</span>`).join('')}</div>` : ''}</div>`;
const localInput = iso => { if (!iso) return ''; const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };

export const campaignEdit = {
  title: m => (m[1] ? 'Edit campaign' : 'New campaign'), perm: 'campaigns.send', crumbs: () => '<a href="#/campaigns">Campaigns</a><span>/</span>',
  render(el, [id]) {
    section(el, async box => {
      const c = id ? await api(`/campaigns/${id}`) : { name: '', text: '', mediaType: null, mediaUrl: '', buttons: [{ text: 'Play now', app: true }], audience: {}, scheduledAt: null };
      if (id && !['draft', 'scheduled'].includes(c.status)) { location.hash = `#/campaigns/${id}`; return; }
      const st = { ...c, buttons: (c.buttons ?? []).map(b => ({ ...b })) };
      box.innerHTML = `<div class="grid g2" style="align-items:start">
        <div class="card"><form class="form" id="cf">
          <label class="field"><span>Name (only admins see it)</span><input class="in" name="name" maxlength="80" required value="${esc(st.name)}"></label>
          <label class="field"><span>Message</span><textarea class="in" name="text" maxlength="4096" rows="6" required>${esc(st.text)}</textarea><small class="muted" id="len"></small></label>
          <div class="row2"><label class="field"><span>Media</span><select class="in" name="mediaType"><option value="">None</option>
              <option value="photo" ${st.mediaType === 'photo' ? 'selected' : ''}>Photo</option><option value="video" ${st.mediaType === 'video' ? 'selected' : ''}>Video</option></select></label>
            <label class="field"><span>Media link (https)</span><input class="in" name="mediaUrl" value="${esc(st.mediaUrl ?? '')}" placeholder="https://…"></label></div>
          <div class="field"><span>Buttons (up to 6)</span><div id="btns" class="form" style="gap:6px"></div>
            <button type="button" class="btn sm" id="addb" style="justify-self:start">Add button</button></div>
          <h3 style="margin:8px 0 0">Audience</h3><div class="filters" id="aud" style="padding:0">${audienceForm(st.audience, { search: false })}
            <label class="field"><span>Language</span><select class="in" name="lang"><option value="">Any</option>${[['en', 'English'], ['fa', 'Farsi'], ['none', 'Not set']].map(([v, l]) => `<option value="${v}" ${st.audience.lang === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
            <label class="field"><span>Deposited</span><select class="in" name="deposited"><option value="">Any</option><option value="yes" ${st.audience.deposited === true ? 'selected' : ''}>Has deposited</option><option value="no" ${st.audience.deposited === false ? 'selected' : ''}>Never deposited</option></select></label></div>
          <div class="banner" id="count">Counting recipients…</div>
          <label class="field"><span>Send at (your local time; leave empty to send when you launch)</span><input class="in" type="datetime-local" name="scheduledAt" value="${localInput(st.scheduledAt)}"></label>
          <div class="actions"><button class="btn" type="button" data-save>Save draft</button>${id ? '<button class="btn" type="button" data-test>Send test to me</button><button class="btn primary" type="button" data-launch>Launch…</button>' : ''}</div>
          ${id ? '' : '<p class="small muted">Save the draft first; then you can send yourself a test and launch it.</p>'}
        </form></div>
        <div class="card" style="position:sticky;top:76px"><h2>Preview</h2><p class="sub">Roughly how it looks in Telegram. Links in buttons are tracked when players tap them.</p><div id="pv" style="margin-top:12px"></div></div></div>`;
      const f = $('#cf');
      const drawBtns = () => {
        $('#btns').innerHTML = st.buttons.map((b, i) => `<div class="btn-row" data-i="${i}"><input class="in" data-k="text" maxlength="40" placeholder="Button text" value="${esc(b.text)}">
          <input class="in" data-k="url" placeholder="https://… link" value="${esc(b.url ?? '')}" ${b.app ? 'disabled' : ''}>
          <label class="check small"><input type="checkbox" data-k="app" ${b.app ? 'checked' : ''}> Opens the app</label><button type="button" class="btn sm ghost" data-del aria-label="Remove button">✕</button></div>`).join('');
        $('#addb').disabled = st.buttons.length >= 6;
      };
      const read = () => {
        const d = Object.fromEntries(new FormData(f));
        const audience = readAudience($('#aud').closest('form'));
        if (d.lang) audience.lang = d.lang;
        if (d.deposited) audience.deposited = d.deposited === 'yes';
        return { name: d.name, text: d.text, mediaType: d.mediaType || null, mediaUrl: d.mediaUrl || null, buttons: st.buttons.map(b => (b.app ? { text: b.text, app: true } : { text: b.text, url: b.url })),
          audience, scheduledAt: d.scheduledAt ? new Date(d.scheduledAt).toISOString() : null };
      };
      let ct;
      const refresh = () => {
        const v = read();
        $('#pv').innerHTML = preview(v);
        $('#len').textContent = `${v.text.length} / ${v.mediaType ? 1024 : 4096} characters${v.mediaType && v.text.length > 1024 ? ' — too long for a caption' : ''}`;
        clearTimeout(ct);
        ct = setTimeout(async () => {
          try { const r = await api('/campaigns/preview', { audience: v.audience }); $('#count').innerHTML = `<b>${num(r.users)}</b> player${r.users === 1 ? '' : 's'} would get this right now. The list is fixed when you launch.`; }
          catch (e) { $('#count').textContent = e.message; }
        }, 350);
      };
      drawBtns(); refresh();
      f.addEventListener('input', e => {
        const row = e.target.closest('.btn-row');
        if (row) { const b = st.buttons[row.dataset.i], k = e.target.dataset.k; if (k === 'app') { b.app = e.target.checked; if (b.app) delete b.url; drawBtns(); } else b[k] = e.target.value; }
        refresh();
      });
      f.addEventListener('change', refresh);
      $('#btns').onclick = e => { const del = e.target.closest('[data-del]'); if (del) { st.buttons.splice(del.closest('.btn-row').dataset.i, 1); drawBtns(); refresh(); } };
      $('#addb').onclick = () => { st.buttons.push({ text: '', url: '' }); drawBtns(); };
      f.onsubmit = e => e.preventDefault();
      const save = async () => { const r = await api(id ? `/campaigns/${id}` : '/campaigns', read()); return r; };
      $('[data-save]', f).onclick = e => busy(e.currentTarget, async () => {
        const r = await save(); toast('Draft saved');
        if (!id) location.hash = `#/campaigns/${r.id}/edit`;
      });
      $('[data-test]', f)?.addEventListener('click', e => busy(e.currentTarget, async () => { await save(); await api(`/campaigns/${id}/test`, {}); toast('Test sent to your Telegram'); }));
      $('[data-launch]', f)?.addEventListener('click', async e => {
        const btn = e.currentTarget, v = read();
        const r = await api('/campaigns/preview', { audience: v.audience }).catch(err => { toast(err.message, 'bad'); return null; });
        if (!r) return;
        const later = v.scheduledAt && new Date(v.scheduledAt) > new Date();
        const ok = await confirmDialog({ title: later ? 'Schedule this campaign?' : 'Send this campaign now?', confirm: later ? 'Schedule' : `Send to ${num(r.users)}`, type: later ? null : 'SEND',
          html: `${later ? `It will go out on <b>${esc(dt(v.scheduledAt))}</b> to the players who match then (about ${num(r.users)} now).` : `This sends the message to <b>${num(r.users)}</b> players. It cannot be unsent; you can stop the rest while it is going out.`}` });
        if (!ok) return;
        await busy(btn, async () => {
          await save();
          const out = await api(`/campaigns/${id}/launch`, {});
          toast(out.status === 'scheduled' ? 'Scheduled' : out.recipients ? `Sending to ${num(out.recipients)} players` : 'No players matched, nothing was sent');
          location.hash = `#/campaigns/${id}`;
        });
      });
    }, `<div class="card">${skeleton(8, 22)}</div>`);
  },
};

// ---------- report ----------
export const campaignView = {
  title: 'Campaign', perm: 'campaigns.view', crumbs: () => '<a href="#/campaigns">Campaigns</a><span>/</span>',
  render(el, [id]) {
    let live = null;
    const load = quiet => section(el, async box => {
      const c = await api(`/campaigns/${id}`), n = c.counts;
      $('#crumbs h1').textContent = c.name;
      box.innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-head"><div><h2>${esc(c.name)} ${pill(c.status)}</h2>
          <p>Created ${esc(dt(c.createdAt))}${c.startedAt ? ` · started ${esc(dt(c.startedAt))}` : ''}${c.finishedAt ? ` · finished ${esc(dt(c.finishedAt))}` : ''}${c.status === 'scheduled' ? ` · goes out ${esc(dt(c.scheduledAt))}` : ''}</p></div>
          <div class="actions">${can('campaigns.send') && ['draft', 'scheduled'].includes(c.status) ? `<a class="btn" href="#/campaigns/${id}/edit">Edit</a>` : ''}
          ${can('campaigns.send') && ['draft', 'scheduled', 'sending'].includes(c.status) ? `<button class="btn danger" data-cancel>${c.status === 'sending' ? 'Stop sending' : 'Cancel'}</button>` : ''}</div></div>
          ${n.total ? `${progress(c)}<p class="sub" style="margin-top:8px">${c.status === 'sending' ? 'Sending now. This page updates by itself; a background job continues if you close it.' : ''}</p>` : ''}</div>
        <div class="grid g4" style="margin-bottom:14px">${[['Recipients', n.total], ['Delivered', n.sent], ['Blocked the bot', n.blocked], ['Failed', n.failed], ['Waiting', n.pending], ['Not sent (stopped)', n.cancelled],
          ['Players who clicked', c.clickers, n.sent ? `${pct((c.clickers / n.sent) * 100)} of delivered` : ''], ['Delivery rate', null, n.total ? pct((n.sent / n.total) * 100) : '—']]
          .map(([l, v, s]) => `<div class="card kpi"><span class="label">${l}</span><span class="value">${v == null ? s : num(v)}</span>${v != null && s ? `<small class="muted">${s}</small>` : ''}</div>`).join('')}</div>
        <div class="grid g2"><div class="card"><h2>Buttons</h2>${c.clicks.length ? table([{ label: 'Button', render: b => esc(b.text) },
            { label: 'Clicks', right: true, render: b => (b.tracked ? num(b.clicks) : '<small class="muted">opens the app, not tracked</small>') }], c.clicks) : empty('No buttons')}
          ${c.errors.length ? `<h2 style="margin-top:16px">Why some were not delivered</h2>${table([{ label: 'Telegram said', render: x => esc(x.error) }, { label: 'Players', right: true, render: x => num(x.count) }], c.errors)}` : ''}</div>
          <div class="card"><h2>Message</h2><div style="margin-top:12px">${preview(c)}</div>
          <p class="sub" style="margin-top:12px">Audience: <span class="mono small">${esc(JSON.stringify(c.audience))}</span></p></div></div>`;
      $('[data-cancel]', box)?.addEventListener('click', async e => {
        const ok = await confirmDialog({ title: c.status === 'sending' ? 'Stop sending?' : 'Cancel this campaign?', danger: true, confirm: c.status === 'sending' ? 'Stop' : 'Cancel campaign',
          html: c.status === 'sending' ? 'Players who already got it keep it. Nobody else will get it.' : 'It will not be sent.' });
        if (ok) await busy(e.currentTarget, async () => { await api(`/campaigns/${id}/cancel`, {}); toast('Stopped'); load(); });
      });
      if (c.status === 'sending' && !live) live = pump(() => load(true));
      if (c.status !== 'sending' && live) { live(); live = null; }
    }, quiet ? el.innerHTML : `<div class="card">${skeleton(8, 22)}</div>`);
    load();
    return () => live?.();
  },
};
