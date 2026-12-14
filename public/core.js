// Shared client plumbing. The client never decides outcomes or balances; it renders server answers.
import * as fx from './fx.js';
import { I } from './icons.js';
import { LANG, t } from './i18n.js';
export const tg = window.Telegram?.WebApp;
export const $ = (sel, root = document) => root.querySelector(sel);
// Signed launch data. Normally from the SDK; if the SDK failed to load, Telegram still passes it in the URL hash.
// Either way the server verifies its HMAC, so reading it raw is safe.
export const initData = tg?.initData || new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || '';
const devUser = new URLSearchParams(location.search).get('dev'); // local testing only; ignored by the deployed server

export const S = { user: null, config: null, bet: 1, serverOffset: 0 };

export const haptic = (t, k) => { try { tg?.HapticFeedback?.[t]?.(k); } catch {} };
export const rid = () => crypto.randomUUID?.() ?? `r${Date.now()}${Math.random().toString(36).slice(2)}`;
export const COIN = I.coin;
export const fmt = n => n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
// Free demo mode: the player bets free demo coins instead of dollars (no deposits, no withdrawals).
export const isDemo = () => S.user?.mode === 'demo';
export const DEMO_COIN = '🪙';
// an amount in what the player is betting with right now: $1, $0.50, $1,250.75, or 25 🪙 in demo mode
export const dollars = n => (isDemo() ? `${fmt(n)} ${DEMO_COIN}` : `$${fmt(n)}`);
// the button a game shows when the balance is too low: Deposit, or (demo) get free coins in the wallet
export const topupLabel = () => (isDemo() ? `${t('Get free coins')} <small>${t('Not enough coins')}</small>` : `${t('Deposit')} <small>${t('Not enough balance')}</small>`);
// the highest bet allowed right now: capped while a bonus is active (the server checks it too)
export const maxBet = () => S.user?.bonusInfo?.maxBet ?? Infinity;

// The bet: any whole dollar amount from S.config.bet.min to .max (lower while a bonus is active).
// The +/- buttons jump between the quick steps in S.config.bets; the player can also type any amount.
export const betMax = () => Math.min(S.config.bet.max, maxBet());
export const clampBet = v => Math.max(S.config.bet.min, Math.min(betMax(), Math.round(v)));
export function stepBet(dir) {
  const p = S.config.bets;
  const next = dir > 0 ? p.find(b => b > S.bet) : [...p].reverse().find(b => b < S.bet);
  return clampBet(next ?? S.bet);
}
export function betControl(locked) {
  return `<span class="lbl">${I.stack}<span>${t('Bet')}</span></span>
    <button type="button" class="step-btn" data-step="-1" aria-label="${t('Lower bet')}" ${locked || S.bet <= S.config.bet.min ? 'disabled' : ''}>${I.minus}</button>
    <label class="bet-in" dir="ltr"><span aria-hidden="true">${isDemo() ? DEMO_COIN : '$'}</span><input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" data-bet-in value="${S.bet}" style="width:${String(S.bet).length + 0.3}ch"
      aria-label="${t('Bet amount')}" title="${t('Type a bet from {a} to {b}', { a: dollars(S.config.bet.min), b: dollars(betMax()) })}" ${locked ? 'disabled' : ''}></label>
    <button type="button" class="step-btn" data-step="1" aria-label="${t('Raise bet')}" ${locked || S.bet >= betMax() ? 'disabled' : ''}>${I.plus}</button>`;
}
// A typed bet counts when the player leaves the box or presses Enter; it is rounded to whole dollars and kept in range.
export function bindBetInput(root, onSet) {
  root.addEventListener('focusin', e => { if (e.target.matches('[data-bet-in]')) e.target.select(); });
  root.addEventListener('input', e => { if (e.target.matches('[data-bet-in]')) e.target.style.width = `${Math.max(1, e.target.value.length) + 0.3}ch`; });
  root.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-bet-in]')) e.target.blur(); });
  root.addEventListener('change', e => {
    if (!e.target.matches('[data-bet-in]')) return;
    const v = parseInt(e.target.value.replace(/\D/g, ''), 10);
    const next = Number.isFinite(v) ? clampBet(v) : S.bet;
    e.target.value = next;
    if (Number.isFinite(v) && v !== next) toast(t('Bets are from {a} to {b}', { a: dollars(S.config.bet.min), b: dollars(betMax()) }));
    onSet(next);
  });
}
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const serverNow = () => Date.now() + S.serverOffset;
export const syncClock = t => { if (t) S.serverOffset = t - Date.now(); };

export async function api(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (initData) headers.authorization = 'tma ' + initData;
  if (devUser) headers['x-dev-user'] = devUser;
  let r;
  try {
    r = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw Object.assign(new Error('Connection lost — check your network'), { offline: true }); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), { status: r.status, data: j });
  syncClock(j.serverNow);
  return j;
}

let toastT;
export function toast(msg) {
  const el = $('#toast'); el.textContent = t(msg); el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (el.hidden = true), 2600);
}

// The balance ticks to its new value; `delay` lets a win count up as the flying coins land.
export function setBalance(b, delay = 0) {
  const el = $('#balance'), prev = S.user.balance;
  S.user.balance = b;
  if (prev == null || b === prev) { el.textContent = fmt(b); return; }
  fx.countTo(el, prev, b, fmt, { delay });
  setTimeout(() => {
    el.className = b > prev ? 'up' : 'down';
    setTimeout(() => (el.className = ''), 900);
  }, delay * 1000);
}

// Bet chips 10 / 50 / 100, shared by every game.
export function betChips(disabled) {
  return `<div class="betbox panel" role="radiogroup" aria-label="Bet amount"><label>Bet amount<b>${COIN}${S.bet}</b></label>${S.config.bets.map(v =>
    `<button type="button" class="chip" role="radio" aria-checked="${v === S.bet}" data-bet="${v}" ${disabled ? 'disabled' : ''}>${v}</button>`).join('')}</div>`;
}
export function bindChips(root, onChange) {
  root.addEventListener('click', e => {
    const v = Number(e.target.closest?.('[data-bet]')?.dataset.bet);
    if (v && !e.target.disabled) { S.bet = v; haptic('selectionChanged'); onChange(); }
  });
}

// Busy-guard: one request at a time per screen; on conflict resync from the server.
export function makeAct(render, resync) {
  const st = { busy: false };
  st.run = async fn => {
    if (st.busy) return;
    st.busy = true; render();
    try { await fn(); }
    catch (e) {
      toast(e.message); haptic('notificationOccurred', 'error');
      if (e.data?.activeGame) dispatchEvent(new CustomEvent('active-game', { detail: e.data.activeGame })); // take them to the unfinished round
      else if (e.status === 409 || e.status === 401) await resync?.(e).catch(() => {});
    } finally { st.busy = false; render(); }
  };
  return st;
}

// ---------- provably fair: recompute the outcome from the revealed seed, in the browser ----------
export async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const VERIFY = {
  async mines(g) {
    const ranked = await Promise.all([...Array(9).keys()].map(async c => [c, await sha256(`${g.seed}:${c}`)]));
    const m = ranked.sort((a, b) => (a[1] < b[1] ? -1 : 1)).slice(0, g.mines.length).map(([c]) => c).sort((a, b) => a - b);
    return [m.join() === [...g.mines].sort((a, b) => a - b).join(), `bombs on tiles ${m.map(x => x + 1).join(', ')}`];
  },
  async poop(g) {
    const ans = await Promise.all(g.answers.map(async (_, i) => parseInt((await sha256(`${g.seed}:${i}`))[0], 16) & 1));
    return [ans.join() === g.answers.join(), `answers ${ans.map(a => (a ? '😂' : '💩')).join(' ')}`];
  },
  async roulette(g) {
    const LIMIT = Math.floor(2 ** 32 / 37) * 37;
    for (let i = 0; ; i++) {
      const v = parseInt((await sha256(`${g.seed}:${i}`)).slice(0, 8), 16);
      if (v < LIMIT) return [v % 37 === g.number, `winning number ${v % 37}`];
    }
  },
  async penalty(g) {
    const LIMIT = Math.floor(2 ** 32 / 5) * 5, dives = [];
    for (let i = 0; i < 5; i++) for (let j = 0; ; j++) {
      const v = parseInt((await sha256(`${g.seed}:${i}:${j}`)).slice(0, 8), 16);
      if (v < LIMIT) { dives.push(v % 5); break; }
    }
    return [dives.join() === g.keepers.join(), `keeper dives ${dives.map(d => d + 1).join(' ')}`];
  },
  async hilo(g) {
    const LIMIT = Math.floor(2 ** 32 / 52) * 52, ranks = [];
    for (let i = 0; i < g.cards.length; i++) for (let j = 0; ; j++) {
      const v = parseInt((await sha256(`${g.seed}:${i}:${j}`)).slice(0, 8), 16);
      if (v < LIMIT) { ranks.push(2 + ((v % 52) % 13)); break; }
    }
    return [ranks.join() === g.cards.map(c => c.rank).join(), `${ranks.length} cards match`];
  },
  async crash(g) {
    const r = parseInt((await sha256(g.seed)).slice(0, 13), 16) / 2 ** 52;
    const c = Math.min(100000, Math.max(100, Math.floor(95 / (1 - r)))) / 100;
    return [c === g.crash, `crash point ${c.toFixed(2)}x`];
  },
};
export async function verify(g) {
  const hashOk = (await sha256(g.seed)) === g.seedHash;
  const [ok, what] = await VERIFY[g.game](g);
  return hashOk && ok ? t('✅ Verified: seed matches its hash, {what}', { what }) : t('❌ Mismatch!');
}

export function fairBox(g) {
  const over = g && g.status !== 'active';
  return `<details class="fair panel"><summary>🔒 ${t('Provably fair')}</summary>
    <p>${t('The outcome is fixed by a secret seed before you play. You see its SHA-256 now; the seed is revealed after the round so you can check nothing changed.')}</p>
    <p class="mono" dir="ltr">Hash: ${g?.seedHash ?? '—'}</p>
    ${over ? `<p class="mono" dir="ltr">Seed: ${g.seed}</p><button type="button" class="ghost" data-verify>${t('Verify last round')}</button><p data-verify-out></p>` : ''}
  </details>`;
}
export function bindFair(root, getGame) {
  root.addEventListener('click', async e => {
    if (!e.target.matches('[data-verify]')) return;
    $('[data-verify-out]', root).textContent = await verify(getGame());
  });
}

export const ago = at => {
  const s = (Date.now() - new Date(at)) / 1000;
  return s < 60 ? t('just now') : s < 3600 ? t('{n}m ago', { n: Math.floor(s / 60) }) : s < 86400 ? t('{n}h ago', { n: Math.floor(s / 3600) })
    : new Date(at).toLocaleDateString(LANG === 'fa' ? 'fa-IR' : undefined);
};
