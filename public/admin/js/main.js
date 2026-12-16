// Shell: sign-in, navigation, routing, date range, search, notifications.
import { $, $$, api, can, clearResize, ctx, esc, initial, num, toast, usd } from './ui.js';
import overview from './p-overview.js';
import { usersPage, profilePage } from './p-users.js';
import { gamesPage, gamePage } from './p-games.js';
import analytics from './p-analytics.js';
import reports from './p-reports.js';
import { campaignsPage, campaignEdit, campaignView } from './p-campaigns.js';
import { coinsPage, transactionsPage } from './p-coins.js';
import { auditPage, settingsPage } from './p-admin.js';

const ICONS = {
  overview: '<path d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 4v4h6V4z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2 .7 3.2 2.4 3.5 5"/>',
  games: '<rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7.5 10.5v4M5.5 12.5h4"/><circle cx="15.5" cy="11.5" r=".8"/><circle cx="17.5" cy="13.8" r=".8"/>',
  analytics: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  reports: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 17v-3M13 17v-5M16 17v-2"/>',
  campaigns: '<path d="M3 11v2a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M16 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
  coins: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.7 0-2.8.8-2.8 2s1.2 1.7 2.8 2 2.8.8 2.8 2-1.1 2-2.8 2c-1.3 0-2.4-.5-3-1.3M12 6.5V8M12 16v1.5"/>',
  transactions: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  audit: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const NAV = [
  ['overview', 'Overview', 'analytics.view'], ['users', 'Users', 'users.view'], ['games', 'Games', 'analytics.view'], ['analytics', 'Analytics', 'analytics.view'], ['reports', 'Reports', 'analytics.view'],
  ['sep'], ['campaigns', 'Campaigns', 'campaigns.view'], ['coins', 'Balances', 'transactions.view'], ['transactions', 'Transactions', 'transactions.view'],
  ['sep'], ['audit', 'Audit Logs', 'audit.view'], ['settings', 'Settings', 'settings.view'],
];
// route -> page. A page: { title, perm, range, render(el, params, query) -> optional cleanup }
const ROUTES = [
  [/^(overview)?$/, overview], [/^users$/, usersPage], [/^users\/(-?\d+)$/, profilePage], [/^games$/, gamesPage], [/^games\/(\w+)$/, gamePage],
  [/^analytics$/, analytics], [/^reports$/, reports], [/^campaigns$/, campaignsPage], [/^campaigns\/new$/, campaignEdit], [/^campaigns\/(\d+)\/edit$/, campaignEdit],
  [/^campaigns\/(\d+)$/, campaignView], [/^coins$/, coinsPage], [/^transactions$/, transactionsPage], [/^audit$/, auditPage], [/^settings$/, settingsPage],
];

// ---------- date range (Games and Analytics) ----------
const ymd = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const range = JSON.parse(localStorage.getItem('pg_admin_range') || 'null') ?? { preset: null, from: null, to: null };
export function rangeQuery() {
  const tz = ctx.settings.timezone, days = range.preset ?? ctx.settings.defaultRangeDays;
  if (range.preset === 'custom' && range.from && range.to) return { from: range.from, to: range.to };
  const to = ymd(new Date(), tz), from = ymd(new Date(Date.now() - (days - 1) * 864e5), tz);
  return { from, to };
}
function drawRange() {
  const el = $('#range'), cur = range.preset ?? ctx.settings.defaultRangeDays, q = rangeQuery();
  el.innerHTML = `${[7, 30, 90].map(d => `<button type="button" data-days="${d}" class="${cur === d ? 'on' : ''}">${d}d</button>`).join('')}
    <button type="button" data-days="custom" class="${cur === 'custom' ? 'on' : ''}">Custom</button>
    ${cur === 'custom' ? `<input type="date" data-from value="${q.from}" aria-label="From"><input type="date" data-to value="${q.to}" aria-label="To">` : ''}`;
}
$('#range').addEventListener('click', e => {
  const b = e.target.closest('[data-days]');
  if (!b) return;
  range.preset = b.dataset.days === 'custom' ? 'custom' : Number(b.dataset.days);
  if (range.preset === 'custom') Object.assign(range, rangeQuery(), { preset: 'custom' });
  saveRange();
});
$('#range').addEventListener('change', e => {
  if (e.target.matches('[data-from]')) range.from = e.target.value;
  if (e.target.matches('[data-to]')) range.to = e.target.value;
  if (range.from && range.to) saveRange();
});
function saveRange() { localStorage.setItem('pg_admin_range', JSON.stringify(range)); drawRange(); route(); }

// ---------- routing ----------
let cleanup = null;
export function route() {
  if (!ctx.admin) return; // not signed in yet (the sign-in page is showing)
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  if (path.startsWith('login=')) return;
  const hit = ROUTES.map(([re, p]) => [re.exec(path), p]).find(([m]) => m);
  cleanup?.(); cleanup = null; clearResize();
  const el = $('#page');
  $('#shell').classList.remove('open'); $('#scrim').hidden = true;
  if (!hit) { el.innerHTML = '<div class="empty"><b>Page not found</b><a href="#/overview">Go to the overview</a></div>'; return; }
  const [m, page] = hit;
  const top = path.split('/')[0] || 'overview';
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === top));
  $('#range').hidden = !page.range;
  if (page.range) drawRange();
  const title = typeof page.title === 'function' ? page.title(m) : page.title;
  $('#crumbs').innerHTML = (page.crumbs?.(m) ?? '') + `<h1>${esc(title)}</h1>`;
  document.title = `${title} · Plus Games Admin`;
  if (page.perm && !can(page.perm)) { el.innerHTML = '<div class="empty"><b>No access</b>Your role does not include this page. An owner can change it in Settings.</div>'; return; }
  el.innerHTML = '';
  cleanup = page.render(el, m.slice(1), new URLSearchParams(query)) || null;
  el.focus({ preventScroll: true });
}
addEventListener('hashchange', route);

// ---------- shell ----------
function drawShell() {
  $('#nav').innerHTML = NAV.filter(([id, , p]) => id === 'sep' || can(p)).map(([id, label]) => (id === 'sep' ? '<div class="sep"></div>'
    : `<a href="#/${id}" data-r="${id}" title="${esc(label)}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg><span>${esc(label)}</span></a>`)).join('');
  const a = ctx.admin;
  $('#me').innerHTML = `<span class="av">${initial(a.name || a.username || 'A')}</span><span>${esc(a.name || a.username || a.id)}</span><small>${esc(a.role)}</small>`;
  $('#mePop').innerHTML = `<div class="note"><b>${esc(a.name || 'Admin')}</b><br><span class="mono">${esc(a.id)}</span> · ${esc(a.role)}</div>
    <div class="note small">Times shown in ${esc(ctx.settings.timezone)}</div><button type="button" class="row-btn" data-logout>Sign out</button>`;
  if (localStorage.getItem('pg_admin_mini') === '1') $('#shell').classList.add('mini');
}
$('#collapse').onclick = () => { const m = $('#shell').classList.toggle('mini'); localStorage.setItem('pg_admin_mini', m ? '1' : '0'); setTimeout(() => dispatchEvent(new Event('resize')), 220); };
$('#menu').onclick = () => { $('#shell').classList.add('open'); $('#scrim').hidden = false; };
$('#scrim').onclick = () => { $('#shell').classList.remove('open'); $('#scrim').hidden = true; };
const toggle = (btn, pop) => { $(btn).onclick = e => { e.stopPropagation(); const show = $(pop).hidden; $$('.pop').forEach(p => (p.hidden = true)); $(pop).hidden = !show; if (show && pop === '#notes') loadNotes(); }; };
toggle('#me', '#mePop'); toggle('#bell', '#notes');
document.addEventListener('click', e => { if (!e.target.closest('.pop')) $$('.pop').forEach(p => (p.hidden = true)); if (!e.target.closest('.search')) $('#searchResults').hidden = true; });
$('#mePop').addEventListener('click', async e => {
  if (!e.target.closest('[data-logout]')) return;
  await api('/logout', {}).catch(() => {});
  location.hash = ''; location.reload();
});
async function loadNotes() {
  const el = $('#notes');
  try {
    const { items } = await api('/notifications');
    $('#bellDot').hidden = !items.some(i => i.kind === 'warn');
    if (el.hidden) return;
    el.innerHTML = items.map(i => `<a class="note" ${i.href ? `href="${esc(i.href)}"` : ''}><b class="${i.kind === 'warn' ? 'warn' : ''}">${i.kind === 'warn' ? 'Needs attention' : 'Info'}</b><br>${esc(i.text)}</a>`).join('')
      || '<div class="note">Nothing needs your attention.</div>';
  } catch { if (!el.hidden) el.innerHTML = '<div class="note">Could not load notifications.</div>'; }
}

// global search: users by name, @username or id
let st, picked = -1;
$('#search').addEventListener('input', e => {
  clearTimeout(st);
  const q = e.target.value.trim();
  if (!q || !can('users.view')) { $('#searchResults').hidden = true; return; }
  st = setTimeout(async () => {
    try {
      const { items } = await api(`/search?q=${encodeURIComponent(q)}`);
      picked = -1;
      $('#searchResults').innerHTML = items.map(u => `<a href="#/users/${u.id}"><span>${esc(u.name || 'No name')} ${u.username ? `<small class="muted">@${esc(u.username)}</small>` : ''}</span><small class="muted num">${usd(u.balance)}</small></a>`).join('')
        || `<div class="empty small" style="padding:12px">No users match “${esc(q)}”</div>`;
      $('#searchResults').hidden = false;
    } catch {}
  }, 200);
});
$('#search').addEventListener('keydown', e => {
  const links = $$('#searchResults a');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); picked = (picked + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length; links.forEach((a, i) => a.classList.toggle('on', i === picked)); }
  if (e.key === 'Enter' && links.length) { location.hash = (links[picked] ?? links[0]).getAttribute('href'); $('#searchResults').hidden = true; e.target.value = ''; }
  if (e.key === 'Escape') $('#searchResults').hidden = true;
});
$('#searchResults').addEventListener('click', () => { $('#searchResults').hidden = true; $('#search').value = ''; });

// ---------- boot ----------
function showSignin(msg) {
  $('#boot').hidden = true; $('#shell').hidden = true; $('#signin').hidden = false;
  $('#signinMsg').hidden = !msg; $('#signinMsg').textContent = msg ?? '';
  $('#pwForm [name=username]').focus();
}
$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target), btn = $('#pwBtn');
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    await api('/login-password', { username: f.get('username'), password: f.get('password'), remember: f.get('remember') === 'on' });
    location.hash = '#/overview'; location.reload();
  } catch (err) {
    showSignin(err.message);
    e.target.password.value = ''; e.target.password.focus();
  } finally { btn.disabled = false; btn.textContent = 'Sign in'; }
});
addEventListener('signed-out', () => showSignin('Your session has ended.'));
(async function boot() {
  const m = /^#login=([\w-]+)/.exec(location.hash);
  if (m) {
    history.replaceState(null, '', location.pathname + '#/overview'); // the token leaves the address bar at once
    try { await api('/login', { token: m[1] }); } catch (e) { return showSignin(e.message); }
  }
  try {
    const me = await api('/me');
    Object.assign(ctx, me);
  } catch (e) { return showSignin(e.status === 401 ? null : e.message); }
  $('#boot').hidden = true; $('#shell').hidden = false;
  drawShell(); route(); loadNotes();
  setInterval(loadNotes, 60000);
  if (num) void 0;
})().catch(e => toast(e.message, 'bad'));
