// Shared dashboard helpers: API calls, formatting, states, tables, dialogs and charts.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const ctx = { admin: null, settings: null, games: [], allGames: [] };
export const can = p => !!ctx.admin?.perms.includes(p);

// ---------- API ----------
export class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
export async function api(path, body, { method } = {}) {
  const m = method ?? (body === undefined ? 'GET' : 'POST');
  let r;
  try {
    r = await fetch(`/admin-api${path}`, {
      method: m, credentials: 'same-origin',
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(ctx.admin && m !== 'GET' && { 'x-csrf': ctx.admin.csrf }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new ApiError('Connection lost. Check your network.', 0); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/me' && path !== '/login') { dispatchEvent(new Event('signed-out')); }
  if (!r.ok) throw new ApiError(j.error || `Request failed (${r.status})`, r.status);
  return j;
}
export const qs = o => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };
export const newKey = () => `k${Date.now().toString(36)}${crypto.getRandomValues(new Uint32Array(2)).join('')}`.slice(0, 40);

// ---------- formatting ----------
const nf = new Intl.NumberFormat('en-US');
export const num = v => (v == null ? '—' : nf.format(Math.round(v * 100) / 100));
export const usd = v => (v == null ? '—' : `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const usdShort = v => (v == null ? '—' : Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);
export const pct = (v, d = 1) => (v == null ? '—' : `${v.toFixed(d)}%`);
export const signed = (v, fmt = num) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`);
const tzOpt = () => ({ timeZone: ctx.settings?.timezone });
export const dt = v => (v ? new Date(v).toLocaleString('en-US', { ...tzOpt(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
export const date = v => (v ? new Date(v).toLocaleDateString('en-US', { ...tzOpt(), month: 'short', day: 'numeric', year: 'numeric' }) : '—');
export const shortDay = s => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export function ago(v) {
  if (!v) return 'never';
  const s = (Date.now() - new Date(v)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return date(v);
}
export const GAME_NAMES = { mines: 'Mines', penalty: 'Penalty', hilo: 'Higher or Lower', crash: 'Crash', roulette: 'Roulette', poop: 'Poop' };
export const gameName = id => GAME_NAMES[id] ?? id ?? '—';
export const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
export const initial = s => esc((s || '?').trim()[0]?.toUpperCase() ?? '?');
export const who = u => `<div class="who"><span class="av">${initial(u.name || u.username)}</span><div><b>${esc(u.name || 'No name')}</b><small>${u.username ? `@${esc(u.username)} · ` : ''}<span class="mono">${esc(u.id)}</span></small></div></div>`;

// ---------- states ----------
export const skeleton = (rows = 3, h = 14) => `<div class="grid" style="gap:10px">${Array.from({ length: rows }, (_, i) => `<div class="sk" style="height:${h}px;width:${90 - i * 12}%"></div>`).join('')}</div>`;
export const empty = (title, text = '') => `<div class="empty"><b>${esc(title)}</b>${esc(text)}</div>`;
export const errorBox = e => `<div class="err"><b>Could not load this</b>${esc(e.message)}<br><button type="button" class="btn sm" data-retry>Try again</button></div>`;
// fills `el` with what `load` renders; shows a skeleton first and an error with a retry button on failure
export async function section(el, load, sk = skeleton()) {
  if (!el) return;
  el.innerHTML = sk;
  try { await load(el); } catch (e) {
    if (e.status === 401) return;
    el.innerHTML = errorBox(e);
    el.querySelector('[data-retry]').onclick = () => section(el, load, sk);
  }
}

// ---------- toasts + dialogs ----------
export function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`; t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 6000 : 3500);
}
// A confirmation dialog. `type` = text the admin must type to confirm (for risky actions).
export function confirmDialog({ title, html, confirm = 'Confirm', danger = false, type = null }) {
  const d = $('#dialog');
  d.innerHTML = `<form method="dialog"><div class="d-body"><h3>${esc(title)}</h3><div class="d-text">${html}</div>
    ${type ? `<label class="field" style="margin-top:12px"><span>Type <b class="mono">${esc(type)}</b> to confirm</span><input class="in" name="t" autocomplete="off"></label>` : ''}</div>
    <div class="d-foot"><button type="button" class="btn ghost" value="no" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" value="yes" data-yes ${type ? 'disabled' : ''}>${esc(confirm)}</button></div></form>`;
  const yes = $('[data-yes]', d), inp = $('input[name=t]', d);
  if (inp) inp.oninput = () => { yes.disabled = inp.value.trim() !== type; };
  return new Promise(res => {
    $('[data-no]', d).onclick = () => d.close('no');
    d.onclose = () => res(d.returnValue === 'yes');
    d.returnValue = '';
    d.showModal();
    (inp ?? yes).focus();
  });
}
// runs a button's action once at a time, with its label swapped for a spinner state
export async function busy(btn, fn) {
  if (btn.disabled) return;
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = 'Working…';
  try { return await fn(); } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; btn.innerHTML = old; }
}

// ---------- tables ----------
// cols: [{ key, label, right, sort, render(row) }]
export function table(cols, rows, { sort, dir, link } = {}) {
  if (!rows.length) return empty('Nothing here yet', '');
  return `<div class="table-wrap"><table><thead><tr>${cols.map(c => `<th class="${c.right ? 'r' : ''}" scope="col">${c.sort
    ? `<button type="button" data-sort="${c.sort}">${esc(c.label)}${sort === c.sort ? `<span class="arr">${dir === 'asc' ? '↑' : '↓'}</span>` : ''}</button>` : esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr${link ? ` class="link" data-href="${esc(link(r))}"` : ''}>${cols.map(c => `<td class="${c.right ? 'r' : ''}">${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export function pager(total, page, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  return `<div class="pager"><span>${num(total)} result${total === 1 ? '' : 's'} · page ${page} of ${pages}</span><span class="actions">
    <button type="button" class="btn sm" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
    <button type="button" class="btn sm" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next</button></span></div>`;
}
export function rowLinks(root) { $$('tr.link', root).forEach(tr => { tr.onclick = e => { if (!e.target.closest('a,button')) location.hash = tr.dataset.href; }; }); }

// ---------- KPI ----------
export function kpi(k) {
  const v = k.money ? usd(k.value) : k.percent ? pct(k.value) : num(k.value);
  const c = k.change;
  const delta = c == null ? `<span class="delta muted">no comparison</span>`
    : `<span class="delta ${c > 0 ? 'pos' : c < 0 ? 'neg' : 'muted'}">${c > 0 ? '▲' : c < 0 ? '▼' : '•'} ${k.points ? `${Math.abs(c).toFixed(1)} pts` : pct(Math.abs(c))}</span>`;
  return `<div class="card kpi"><span class="label">${esc(k.label)}</span><span class="value">${v}</span>
    <div class="foot"><span>${delta}<small class="muted small" style="display:block">${esc(k.vs)}</small></span>${k.spark ? sparkline(k.spark) : ''}</div></div>`;
}
export function sparkline(values, color = 'var(--accent2)') {
  const max = Math.max(1, ...values), w = 90, h = 26, step = w / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" style="stroke:${color};stroke-width:1.6"/></svg>`;
}

// ---------- charts (SVG, no library) ----------
const niceMax = v => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
// line or bar chart. opts: { x: [labels], series: [{ name, values, color }], type: 'line'|'bar'|'stack', fmt, xfmt }
export function chart(el, { x, series, type = 'line', fmt = num, xfmt = shortDay, area = false }) {
  if (!x.length || series.every(s => s.values.every(v => !v))) { el.innerHTML = empty('No data in this period', 'Try a longer date range.'); return; }
  const W = Math.max(280, el.clientWidth || 600), H = el.clientHeight || 240, L = 44, R = 10, T = 10, B = 24;
  const iw = W - L - R, ih = H - T - B;
  const totals = x.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const max = niceMax(type === 'stack' ? Math.max(...totals) : Math.max(...series.flatMap(s => s.values)));
  const X = i => L + (x.length === 1 ? iw / 2 : (i / (x.length - 1)) * iw);
  const Y = v => T + ih - (v / max) * ih;
  const ticks = [0, .25, .5, .75, 1].map(f => max * f);
  const every = Math.ceil(x.length / Math.max(2, Math.floor(iw / 70)));
  let marks = '';
  if (type === 'line') {
    marks = series.map(s => {
      const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v || 0).toFixed(1)}`).join('');
      const fill = area ? `<path d="${d}L${X(x.length - 1)},${Y(0)}L${X(0)},${Y(0)}Z" style="fill:${s.color};opacity:.08;stroke:none"/>` : '';
      return `${fill}<path d="${d}" style="stroke:${s.color};stroke-width:2"/>`;
    }).join('');
  } else {
    const slot = iw / x.length, bw = Math.max(2, Math.min(28, slot * (type === 'stack' ? 0.62 : 0.7) / (type === 'stack' ? 1 : series.length)));
    marks = x.map((_, i) => {
      let base = 0;
      return series.map((s, k) => {
        const v = s.values[i] || 0;
        const cx = L + slot * i + slot / 2;
        if (type === 'stack') { const y0 = Y(base), y1 = Y(base + v); base += v; return v ? `<rect x="${cx - bw / 2}" y="${y1}" width="${bw}" height="${Math.max(0, y0 - y1)}" rx="2" style="fill:${s.color};stroke:none"/>` : ''; }
        const bx = cx - (bw * series.length) / 2 + k * bw;
        return v ? `<rect x="${bx}" y="${Y(v)}" width="${bw - 1}" height="${Math.max(0, Y(0) - Y(v))}" rx="2" style="fill:${s.color};stroke:none"/>` : '';
      }).join('');
    }).join('');
  }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map(s => s.name).join(', '))} chart">
    <g class="grid">${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map(t => `<text x="${L - 8}" y="${Y(t) + 3.5}" text-anchor="end">${esc(fmt === usd ? usdShort(t) : num(t))}</text>`).join('')}
      ${x.map((l, i) => (i % every === 0 || i === x.length - 1 ? `<text x="${type === 'line' ? X(i) : L + (iw / x.length) * (i + .5)}" y="${H - 6}" text-anchor="middle">${esc(xfmt(l))}</text>` : '')).join('')}</g>
    ${marks}<line class="guide" x1="0" x2="0" y1="${T}" y2="${T + ih}" visibility="hidden"/></svg><div class="tip" hidden></div>`;
  const svg = el.querySelector('svg'), tip = el.querySelector('.tip'), guide = el.querySelector('.guide');
  const at = ev => {
    const r = svg.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * W;
    return type === 'line' ? Math.max(0, Math.min(x.length - 1, Math.round(((px - L) / iw) * (x.length - 1)))) : Math.max(0, Math.min(x.length - 1, Math.floor(((px - L) / iw) * x.length)));
  };
  svg.onmousemove = ev => {
    const i = at(ev), gx = type === 'line' ? X(i) : L + (iw / x.length) * (i + .5);
    guide.setAttribute('x1', gx); guide.setAttribute('x2', gx); guide.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${esc(xfmt(x[i]))}</b>${series.map(s => `<div><i style="background:${s.color}"></i>${esc(s.name)}: <b style="display:inline">${esc(fmt(s.values[i] || 0))}</b></div>`).join('')}`;
    tip.hidden = false;
    const left = (gx / W) * el.clientWidth;
    tip.style.left = `${Math.min(left + 12, el.clientWidth - tip.offsetWidth - 4)}px`; tip.style.top = '6px';
  };
  svg.onmouseleave = () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); };
}
export const legend = series => `<div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
export function hbars(items, fmt = num, color = 'var(--accent)') {
  if (!items.length || items.every(i => !i.value)) return empty('No data in this period');
  const max = Math.max(1, ...items.map(i => i.value || 0));
  return `<div class="hbars">${items.map(i => `<div class="hbar"><span>${esc(i.label)}</span><span class="track"><i style="width:${((i.value || 0) / max) * 100}%;background:${i.color ?? color}"></i></span><span class="v">${esc(fmt(i.value))}${i.note ? ` <small class="muted">${esc(i.note)}</small>` : ''}</span></div>`).join('')}</div>`;
}
// redraw charts when the window size changes
const redraws = new Set();
export const onResize = fn => { redraws.add(fn); return fn; };
export const clearResize = () => redraws.clear();
let rt;
addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => redraws.forEach(f => f()), 150); });
