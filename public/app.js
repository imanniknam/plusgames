import { $, COIN, DEMO_COIN, S, ago, api, dollars, esc, fmt, haptic, initData, isDemo, setBalance, tg, toast } from './core.js';
import mines from './games/mines.js';
import * as fx from './fx.js';
import { GEM, I } from './icons.js';
import { LANG, LANGS, guessLang, ltr, setLang, t } from './i18n.js';
import { renderAdmin, renderWithdraw, resetWithdraw, withdrawBack } from './withdraw.js';

// names and texts are English keys; t() shows them in the player's language
const ALL_GAMES = {
  mines: { mount: mines, icon: GEM, name: 'Mines', title: 'Mines', sub: 'Find safe tiles. Avoid the mines.', tag: 'Risk & Strategy',
    help: 'Mines — 3×3 board, 2 bombs. Each safe tile raises the multiplier; cash out any time.' },
  penalty: { load: () => import('./games/penalty.js'), icon: '⚽', name: 'Penalty', title: 'Penalty', sub: 'Pick a corner. Beat the keeper.', tag: 'Football',
    help: 'Penalty — up to 5 shots; the keeper saves 1 corner in 5. Each goal raises the multiplier; cash out any time.' },
  hilo: { load: () => import('./games/hilo.js'), icon: '🃏', name: 'Higher or Lower', title: 'Higher or Lower', sub: 'Will the next card be higher or lower?', tag: 'Cards',
    help: 'Higher or Lower — guess the next card; a same rank wins both ways. Each right guess multiplies; cash out any time.' },
  crash: { load: () => import('./games/crash.js'), icon: '🚀', name: 'Crash', title: 'Crash', sub: 'Cash out before it blows!', tag: 'High Multiplier',
    help: 'Crash — the multiplier climbs from 1.00x. Cash out before it crashes, or set auto cash-out.' },
  roulette: { load: () => import('./games/roulette.js'), icon: '🎡', name: 'Roulette', title: 'European Roulette', sub: 'Place your bet and spin the wheel.', tag: 'Classic & Elegant',
    help: 'Roulette — red/black or odd/even pay 2x, a single number pays 36x. Zero loses outside bets.' },
  poop: { load: () => import('./games/poop.js'), icon: '💩', name: 'Poop', title: 'Poop', sub: 'The luckiest little poop!', tag: 'Fun & Crazy',
    help: 'Poop — pick 💩 or 😂, 50/50 per stage, up to 5 stages (30.40x).' },
};
// Switched-off games are only downloaded if the server turns them back on.
// The games the server has switched on (config.games); the rest stay hidden. Filled in by loadState().
const GAMES = {};
const isGame = k => typeof k === 'string' && Object.hasOwn(GAMES, k);
const RLABEL = { red: '🔴 Red', black: '⚫ Black', odd: 'Odd', even: 'Even' };
const KIND = { deposit: [I.cash, 'Deposit'], bonus_grant: [I.gift, 'Bonus received'], bonus_convert: [I.spark, 'Bonus turned into cash'], bonus_forfeit: [I.gift, 'Bonus ended'],
  withdraw: [I.cash, 'Withdrawal'], withdraw_return: [I.cash, 'Withdrawal returned'],
  admin_grant: [I.gift, 'Added by Plus Games'], admin_deduct: [I.cash, 'Adjusted by Plus Games'] };

let screen = null, mounted = null, activeGame = null, histFilter = '', openSheet = '', fairOpen = false;
let depAmount = null, depMethod = null, cryptoOrder = null; // deposit: the amount picked, the crypto network opened, and the order whose wallet is on screen
const UNIT = { trc20: 'USDT', bep20: 'USDT', trx: 'TRX' };
const usd = n => ltr(`$${fmt(n)}`);

// the server works out the level (/profile: level, xp, from, to); this only turns it into a progress bar
const level = p => ({ lv: p.level, xp: p.xp, hi: p.to, pct: Math.min(100, ((p.xp - p.from) / (p.to - p.from)) * 100) });

async function loadState() {
  const s = await api('/state');
  S.user = { ...s.user, balance: S.user?.balance ?? null }; S.config = s.config;
  for (const id of Object.keys(GAMES)) delete GAMES[id];
  for (const id of Object.keys(ALL_GAMES)) if (s.config.games[id]) GAMES[id] = ALL_GAMES[id];
  activeGame = s.game;
  if (s.user.lang && s.user.lang !== LANG) setLang(s.user.lang);
  showMode();
  setBalance(s.user.balance);
  return s;
}

// ---------- free demo mode ----------
// The header pill shows the mode and switches it. Demo = free coins; deposits and withdrawals are hidden (the server refuses them too).
function showMode() {
  const demo = isDemo(), b = $('#mode');
  document.body.classList.toggle('demo', demo);
  b.hidden = false;
  b.textContent = t(demo ? 'Demo' : 'Real');
  b.setAttribute('aria-label', t(demo ? 'Playing with free demo coins. Tap to play with real money.' : 'Playing with real money. Tap to play with free demo coins.'));
  $('#plus').setAttribute('aria-label', t(demo ? 'Demo coins' : 'Deposit'));
}
let switching = false;
async function switchMode(mode) {
  if (switching || !S.user || S.user.mode === mode) return;
  switching = true; haptic('impactOccurred', 'medium');
  try {
    await api('/mode', { mode });
    S.user.balance = null; // a different wallet: show the new amount at once instead of counting from the old one
    await loadState();
    toast(mode === 'demo' ? t('Demo mode: you are playing with free coins') : t('Real money mode'));
    go(isGame(screen) ? screen : screen === 'deposit' || screen === 'withdraw' ? 'wallet' : screen);
  } catch (e) {
    toast(e.message); haptic('notificationOccurred', 'error');
    // a round is open: take them to it (reloading it first), unless they are already looking at it
    if (e.data?.activeGame && screen !== e.data.activeGame) dispatchEvent(new CustomEvent('active-game', { detail: e.data.activeGame }));
  } finally { switching = false; }
}
$('#mode').onclick = () => S.user && switchMode(isDemo() ? 'real' : 'demo');
async function refillCoins() {
  try {
    const r = await api('/demo/refill', {});
    S.user.coins = r.coins; setBalance(r.balance); haptic('notificationOccurred', 'success');
    toast(t('{n} free coins added', { n: fmt(r.coins) }));
    if (screen === 'wallet') RENDER.wallet();
  } catch (e) { toast(e.message); }
}
// Home: in demo, a reminder that this is play money; in real mode before any deposit, the way to try for free.
function demoCard() {
  if (isDemo()) return `<div class="panel demo-card"><div><b>${DEMO_COIN} ${t('Demo mode')}</b><small>${t('You are playing with free coins. They are only for practice: they cannot be deposited, withdrawn or turned into money.')}</small></div>
      <button type="button" class="btn2" data-act="real">${t('Play for real')}</button></div>`;
  if (S.user.deposited) return '';
  return `<div class="panel demo-card"><div><b>${DEMO_COIN} ${t('Try it for free')}</b><small>${t('Play every game with {n} free demo coins. No deposit needed.', { n: fmt(S.config.demoStart) })}</small></div>
      <button type="button" class="btn2" data-act="demo">${t('Play free')}</button></div>`;
}

// ---------- routing ----------
// inside Telegram the native header always has a back/close control, so ours only shows in a plain browser
const nativeBack = !!tg?.initData || (!!tg?.BackButton && tg.isVersionAtLeast?.('6.1'));
function go(to) {
  mounted?.destroy(); mounted = null;
  screen = to;
  const root = $('#screen'), inGame = isGame(to), sub = inGame || to === 'top' || to === 'invites' || to === 'deposit' || to === 'withdraw' || to === 'admin';
  root.innerHTML = '';
  // inside Telegram the header already has a native back arrow; a second one only crowds the screen
  $('#back').hidden = !sub || nativeBack;
  if (tg?.BackButton) sub ? tg.BackButton.show() : tg.BackButton.hide();
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === (inGame ? 'home' : to === 'top' || to === 'invites' || to === 'admin' ? 'profile' : to === 'deposit' || to === 'withdraw' ? 'wallet' : to)));
  document.body.classList.toggle('in-game', inGame); // game screens fit the viewport exactly: no page scroll
  scrollTo(0, 0);
  // screen views for the admin dashboard; never blocks or fails the screen
  const seen = inGame ? { type: 'game_opened', game: to } : { wallet: { type: 'wallet_viewed' }, deposit: { type: 'deposit_opened' }, withdraw: { type: 'withdraw_opened' } }[to];
  if (seen) api('/track', seen).catch(() => {});
  if (!inGame) {
    RENDER[to]();
    fx.enter([...root.children].filter(el => !el.matches('.cards')));
    return fx.enter(root.querySelectorAll('.card'), { y: 40, scale: 0.85, rotation: -2, duration: 0.6, stagger: 0.08, ease: 'back.out(1.6)', delay: 0.12 });
  }
  const m = GAMES[to];
  root.innerHTML = `<div class="ghead c-${to}"><h2>${t(m.title)}</h2><p>${t(m.sub)}</p>${to === 'mines' ? `<span class="ghead-art">${GEM}</span>` : ''}
    <button type="button" class="help" data-help aria-label="${t('How to play')}">${I.help}</button></div><section class="game"></section>`;
  const opts = {
    initial: activeGame?.game === to ? activeGame : null,
    refresh: () => { activeGame = null; },
    resync: async () => { const s = await loadState(); return s.game?.game === to ? s.game : null; },
  };
  if (m.mount) mounted = m.mount($('.game', root), opts);
  else m.load().then(mod => { if (screen === to) mounted = mod.default($('.game', root), opts); }).catch(e => toast(e.message));
  fx.enter(root.querySelector('.ghead'), { x: -24, y: 0 });
}
// Show the screen at once and refresh the state behind it (one round trip can take a second on a slow network).
// Home and wallet show state-derived bits (resume badge, bonus progress), so they re-render when that changes.
const stateKey = () => `${activeGame?.id}|${S.user?.balance}|${S.user?.bonusInfo?.wagered}|${S.user?.deposited}`;
function nav(to) {
  go(to);
  const before = stateKey();
  loadState().then(() => { if (screen === to && (to === 'home' || to === 'wallet') && stateKey() !== before) RENDER[to](); }).catch(() => {});
}
const back = () => {
  haptic('impactOccurred', 'light');
  if (screen === 'deposit' && depAmount) { // inside the checkout: one step back (payment page -> methods -> amounts); an open crypto order stays valid
    if (depMethod || cryptoOrder) depMethod = cryptoOrder = null; else depAmount = null;
    return RENDER.deposit();
  }
  if (screen === 'withdraw' && withdrawBack()) return;
  depAmount = depMethod = cryptoOrder = null;
  nav(screen === 'top' || screen === 'invites' || screen === 'admin' ? 'profile' : screen === 'deposit' || screen === 'withdraw' ? 'wallet' : 'home');
};
$('#back').onclick = back;
tg?.BackButton?.onClick(back);
addEventListener('active-game', e => isGame(e.detail) && setTimeout(() => loadState().catch(() => {}).finally(() => go(e.detail)), 900));
$('#nav').onclick = e => {
  const b = e.target.closest('[data-nav]');
  if (!b || !S.user) return;
  haptic('selectionChanged');
  nav(b.dataset.nav);
};
$('#plus').onclick = () => S.user && go('wallet');

// ---------- shared bits ----------
// The active bonus: how much of its wagering is done, and how long it has left.
function bonusCard() {
  const b = S.user.bonusInfo;
  if (!b || isDemo()) return '';
  const pct = Math.min(100, (b.wagered / b.required) * 100), days = Math.max(0, Math.ceil((b.expiresAt - Date.now()) / 864e5));
  return `<div class="panel bonus-card">
      <div class="bonus-top"><span>${I.gift}<b>${t('Bonus {n}', { n: usd(S.user.bonus) })}</b></span><small>${t('{d} days left', { d: fmt(days) })}</small></div>
      <div class="xpbar"><i style="width:${pct}%"></i></div>
      <small>${t('Wagered {a} of {b}', { a: usd(b.wagered), b: usd(b.required) })}</small>
      <p class="muted">${t('Bets of up to {m} while the bonus is active. When the wagering is done, your bonus becomes cash (up to {c}).', { m: usd(b.maxBet), c: usd(b.maxConvert) })}</p>
    </div>`;
}
// Before the first deposit: the welcome offer, with its main terms right on the card.
function firstBonusPromo() {
  if (S.user.deposited || isDemo()) return '';
  const F = S.config.firstBonus;
  return `<div class="promo daily">
      <div><small>${t('Welcome offer')}</small><b>${t('{p}% bonus on your<br>first deposit', { p: fmt(F.pct) })}</b>
        <small class="terms">${t('Up to {m}. Deposit at least {d}. Bet {w}x the bonus within {n} days to turn it into cash.', { m: usd(F.max), d: usd(F.minDeposit), w: fmt(F.wagerX), n: fmt(F.days) })}</small>
        <button type="button" class="claim" data-act="deposit">${t('Deposit now')}</button></div>
      <span class="promo-art">${I.gift}</span>
    </div>`;
}
// avatar ringed by level progress, with the level number on a gold badge; filled in once /profile answers
const avatar = () => `<span class="ava" data-ava><span class="avatar">${esc((S.user.name || 'P')[0].toUpperCase())}</span><span class="lv-badge" data-lvn>…</span></span>`;
function showLevel(L) {
  document.querySelectorAll('[data-ava]').forEach(el => {
    el.style.setProperty('--xp', L.pct + '%');
    el.querySelector('[data-lvn]').textContent = fmt(L.lv);
    el.setAttribute('aria-label', t('Level {n}', { n: fmt(L.lv) }));
  });
}
const signed = n => ltr(`${n >= 0 ? '+' : '−'}${fmt(Math.abs(n))}`);
const signedUsd = n => ltr(`${n >= 0 ? '+' : '−'}$${fmt(Math.abs(n))}`);
const signedAmt = n => ltr(`${n >= 0 ? '+' : '−'}${dollars(Math.abs(n))}`); // dollars, or coins in demo mode

// ---- crypto deposit: the server opens a gateway transaction and hands back the wallet to pay into; we only watch its status ----
const safeImg = s => (/^(https:\/\/|data:image\/)/.test(s ?? '') ? s : /^[A-Za-z0-9+/=]{200,}$/.test(s ?? '') ? `data:image/png;base64,${s}` : null);
async function payCrypto(net) { // the payment page is already open ("preparing"); this fetches the wallet and swaps it in
  const amount = depAmount;
  try {
    const o = await api('/crypto/order', { amount, network: net });
    if (screen !== 'deposit' || depAmount !== amount || depMethod !== net) return; // the player went back meanwhile; the order is reused next time
    cryptoOrder = o;
    RENDER.deposit(); watchOrder(o.id);
  } catch (e) {
    toast(e.message);
    if (screen === 'deposit' && depMethod === net) { depMethod = null; RENDER.deposit(); }
  }
}
function showOrderStatus(o) {
  const el = $('[data-pay-status]');
  if (el) el.textContent = t(o.status === 'expired' ? 'This payment expired. Start a new one.' : 'Waiting for your payment…');
}
let polling = 0;
async function checkOrder(id, manual) {
  try {
    const o = await api(`/crypto/order/${id}`);
    if (cryptoOrder?.id !== id) return;
    cryptoOrder = o;
    if (o.status === 'paid') {
      cryptoOrder = depAmount = depMethod = null; setBalance(o.balance); haptic('notificationOccurred', 'success');
      toast(t('{n} deposited', { n: usd(o.usd) })); return nav('wallet');
    }
    showOrderStatus(o);
    if (manual) toast('Not received yet. It can take a few minutes.');
  } catch (e) { if (manual) toast(e.message); }
}
function watchOrder(id) {
  const run = ++polling; // a new order (or leaving the screen) ends the previous loop
  (async function loop() {
    for (let i = 0; i < 360; i++) { // every 5 seconds for up to 30 minutes
      await new Promise(r => setTimeout(r, 5000));
      if (run !== polling || screen !== 'deposit' || cryptoOrder?.id !== id || cryptoOrder.status !== 'pending') return;
      if (!document.hidden) await checkOrder(id);
    }
  })();
}
const copyText = txt => navigator.clipboard?.writeText(txt).then(() => toast('Copied')).catch(() => toast('Press and hold the address to copy'));
function invite() {
  if (!S.config.bot) return toast('Invites are not available yet');
  const link = `https://t.me/${S.config.bot}?start=ref_${S.user.id}`;
  const F = S.config.firstBonus;
  const text = t('🎮 Play {games} with me! Your first deposit gets a {p}% bonus, up to {m}.', { games: Object.values(GAMES).map(m => t(m.name)).join(LANG === 'fa' ? '، ' : ', '), p: fmt(F.pct), m: `$${fmt(F.max)}` });
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
  if (tg?.openTelegramLink) tg.openTelegramLink(share);
  else navigator.clipboard?.writeText(link).then(() => toast('Invite link copied'));
}
// pick a language: saved on the server so the bot speaks it too
async function chooseLang(l) {
  haptic('selectionChanged');
  setLang(l);
  try { localStorage.setItem('pg_lang', l); } catch {}
  if (S.user) { S.user.lang = l; api('/lang', { lang: l }).catch(() => {}); }
  if (screen && !isGame(screen)) RENDER[screen]?.();
}
const langButtons = () => Object.entries(LANGS).map(([k, v]) => `<button type="button" class="lang-btn ${LANG === k ? 'on' : ''}" data-lang="${k}">${v}</button>`).join('');

function gameRow(g) {
  const m = ALL_GAMES[g.game];
  const x = g.multiplier.toFixed(2) + 'x';
  const detail = g.game === 'mines' ? `${fmt(g.safe)} 💎 · ${x}`
    : g.game === 'penalty' ? `${t('{n}/5 goals', { n: fmt(g.goals) })}${g.won ? ` · ${x}` : ''}`
    : g.game === 'hilo' ? `${t('{n} right', { n: fmt(g.correct) })}${g.won ? ` · ${x}` : ''}`
    : g.game === 'poop' ? `${g.stage}/5 stages${g.won ? ` · ${x}` : ''}`
    : g.game === 'crash' ? `crashed ${g.crash.toFixed(2)}x${g.won ? ` · out ${x}` : ''}`
    : `${g.type === 'number' ? '#' + g.pick : RLABEL[g.type]} · landed ${g.number}`;
  return `<li class="row panel"><span class="gi c-${g.game}">${m.icon}</span>
    <div class="mid"><b>${t(m.name)}</b><small>${detail} · ${t('bet {n}', { n: ltr(dollars(g.bet)) })}</small></div>
    <div class="end"><span class="${g.won ? 'pos' : 'neg'}">${t(g.won ? 'Win' : 'Lose')} ${signed(g.net)}</span><small>${ago(g.createdAt)}</small></div></li>`;
}
const listError = e => { const l = $('[data-list]'); if (l) l.innerHTML = `<li class="empty">${esc(t(e.message))}</li>`; };

// ---------- screens ----------
const RENDER = {
  home() {
    $('#screen').innerHTML = `
      <div class="hello panel">${avatar()}
        <b class="hello-name"><bdi>${esc(S.user.name || t('Player'))}</bdi></b>
        <div class="lvl" data-lvl><b>&nbsp;</b><small>&nbsp;</small></div></div>
      ${demoCard()}${firstBonusPromo()}${bonusCard()}
      <div class="quick">
        <button type="button" class="panel" data-act="top">${I.trophy}<span>${t('Leaderboard')}</span></button>
      </div>
      <div class="sec-title">${t('Featured Games')}</div>
      <div class="cards ${Object.keys(GAMES).length === 1 ? 'solo' : ''}">${Object.entries(GAMES).map(([id, m]) => `
        <button type="button" class="card c-${id}" data-go="${id}">
          ${activeGame?.game === id ? `<span class="badge">${t('Round in play')}</span>` : ''}
          <div class="art">${m.icon}</div><div class="txt"><b>${t(m.name)}</b><small>${t(m.tag)}</small></div>
          <span class="go">${I.play}${t(activeGame?.game === id ? 'Resume' : 'Play now')}</span>
        </button>`).join('')}</div>
      <details class="how-fair" ${fairOpen ? 'open' : ''}>
        <summary>${I.shield}<span>${t('Every round is provably fair.')} <u>${t('How is it fair?')}</u></span></summary>
        <div class="panel"><ol>
          <li>${t('The game picks a secret code (seed) for the round <b>before</b> you make any move. The mine places, keeper dives and cards all come from that code.')}</li>
          <li>${t('You are shown the code’s fingerprint (a SHA-256 hash) right away. It does not reveal the code, but changing even one letter of the code would change the fingerprint completely.')}</li>
          <li>${t('When the round ends, the code itself is shown. So the result could not have been changed after you started playing.')}</li>
        </ol><p>${t('To check it: after a round, open the shield button under the game and tap <b>Verify last round</b>. Your phone makes the fingerprint and the result again from the code and compares them.')}</p><p class="muted">${t('Fair means the result is not tampered with. It does not mean winning and losing are equal: the multipliers include the game’s share, which grows with every step.')}</p></div>
      </details>`;
    // home re-renders on its own every minute: remember whether the explanation is open
    $('.how-fair').ontoggle = e => { fairOpen = e.target.open; if (fairOpen) e.target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
    api('/profile').then(p => {
      const L = level(p), el = $('[data-lvl]');
      showLevel(L);
      if (el) el.innerHTML = `<b>${t('Level {n}', { n: fmt(L.lv) })}</b><small>${t('{x} to level {n}', { x: ltr(`${fmt(L.hi - L.xp)} XP`), n: fmt(L.lv + 1) })}</small>`;
    }).catch(() => {});
  },

  async wallet() {
    if (isDemo()) { // play money: no deposits, withdrawals or transactions; free refill once the coins run out
      const out = S.user.balance < S.config.bet.min; // in demo mode the balance is the coins
      $('#screen').innerHTML = `
        <div class="sec-title" style="margin-top:4px">${t('Demo coins')}</div>
        <div class="balance-card panel neon demo"><small>${t('Free demo coins')}</small>
          <div class="big"><span class="demo-coin">${DEMO_COIN}</span><span>${fmt(S.user.balance)}</span></div>
          ${out ? `<button type="button" class="play buy" data-act="refill">${t('Get {n} free coins', { n: fmt(S.config.demoStart) })}</button>` : ''}
          <button type="button" class="btn-green wide" data-act="real">${t('Play for real')}</button></div>
        <p class="note">${t('Demo coins are only for practice. They cannot be deposited, withdrawn or turned into money. When they run out, you can get {n} new ones for free.', { n: fmt(S.config.demoStart) })}</p>`;
      return;
    }
    $('#screen').innerHTML = `
      <div class="sec-title" style="margin-top:4px">${t('Wallet')}</div>
      <div class="balance-card panel neon"><small>${t('Your balance')}</small>
        <div class="big">${COIN}<span>${fmt(S.user.balance)}</span></div>
        <div class="split"><span><small>${t('Cash')}</small><b>${usd(S.user.cash)}</b></span><span><small>${t('Bonus')}</small><b>${usd(S.user.bonus)}</b></span></div>
        <button type="button" class="play buy" data-act="deposit">${I.cash}${t('Deposit')}</button>
        <button type="button" class="btn2 wide" data-act="withdraw">${t('Withdraw')}</button></div>
      ${firstBonusPromo()}${bonusCard()}
      <div class="sec-title">${t('Transactions')}</div>
      <ul class="list" data-list><li class="empty">${t('Loading…')}</li></ul>`;
    try {
      const { items } = await api('/wallet');
      $('[data-list]').innerHTML = items.map(x => {
        const [icon, label] = KIND[x.kind] ? [KIND[x.kind][0], t(KIND[x.kind][1])]
          : [ALL_GAMES[x.game]?.icon ?? '🎮', `${t(ALL_GAMES[x.game]?.name ?? 'Game')} · ${t(x.kind === 'win' ? 'win' : x.amount > 0 ? 'bet lowered' : 'bet')}`];
        const w = t(x.wallet === 'bonus' ? 'Bonus' : 'Cash');
        return `<li class="row panel"><span class="gi c-${x.game ?? 'poop'}">${icon}</span>
          <div class="mid"><b>${label}</b><small>${w} · ${ago(x.at)}</small></div>
          <div class="end"><span class="${x.amount >= 0 ? 'pos' : 'neg'}">${signedUsd(x.amount)}</span><small>${t('{w} {n}', { w, n: usd(x.balance) })}</small></div></li>`;
      }).join('') || `<li class="empty">${t('No transactions yet')}</li>`;
    } catch (e) { listError(e); }
  },

  async history() {
    $('#screen').innerHTML = `
      <div class="sec-title" style="margin-top:4px">${t('Game History')}</div>
      ${Object.keys(GAMES).length > 1 ? `<div class="filters">${['', ...Object.keys(GAMES)].map(f => `<button type="button" class="pill ${histFilter === f ? 'on' : ''}" data-filter="${f}">${f ? t(GAMES[f].name) : t('All')}</button>`).join('')}</div>` : ''}
      <ul class="list" data-list><li class="empty">${t('Loading…')}</li></ul>`;
    try {
      const { games } = await api('/history' + (histFilter ? `?game=${histFilter}` : ''));
      $('[data-list]').innerHTML = games.map(gameRow).join('') || `<li class="empty">${t('No rounds yet — go play!')}</li>`;
    } catch (e) { listError(e); }
  },

  async profile() {
    const sheet = {
      fair: `<p>${t("Every round's result is fixed by a secret seed <b>before</b> you play. You see its SHA-256 fingerprint up front; when the round ends the seed is revealed.")}</p><p>${t('Open "Provably fair" under any game and tap <b>Verify</b>: your phone recomputes the result from the seed.')}</p>`,
      help: `${Object.values(GAMES).map(m => `<p>${m.icon.length < 4 ? m.icon + ' ' : ''}${t(m.help)}</p>`).join('')}<p>${t('Bets are {bets}. You play with real US dollars: 21+ only. Play responsibly.', { bets: `$${fmt(S.config.bet.min)}–$${fmt(S.config.bet.max)}` })}</p>`,
      lang: `<div class="lang-row">${langButtons()}</div>`,
    };
    const item = (k, icon, label) => `<button type="button" class="panel" data-sheet="${k}" aria-expanded="${openSheet === k}"><span>${icon}</span>${label}<span class="chev">${I.chevron}</span></button>
      ${openSheet === k ? `<div class="panel sheet" style="padding:4px 14px">${sheet[k]}</div>` : ''}`;
    $('#screen').innerHTML = `
      <div class="sec-title" style="margin-top:4px">${t('Profile')}</div>
      <div class="player panel neon">${avatar()}
        <div class="info"><b><bdi>${esc(S.user.name || t('Player'))}</bdi></b><small><bdi dir="ltr">ID ${S.user.id}</bdi></small>
          <div data-xp><div class="xpbar"><i style="width:0"></i></div><small>&nbsp;</small></div></div></div>
      <div class="stats" data-stats>${['Rounds', 'Win rate', 'Net', 'Best'].map(l => `<div class="panel"><b>…</b><small>${t(l)}</small></div>`).join('')}</div>
      <div class="menu">
        <button type="button" class="panel" data-act="top"><span>${I.trophy}</span>${t('Leaderboard')}<span>${I.chevron}</span></button>
        <button type="button" class="panel" data-act="invites"><span>${I.users}</span>${t('Invite friends · {n} joined', { n: fmt(S.user.invited) })}<span>${I.chevron}</span></button>
        ${S.user.admin ? `<button type="button" class="panel" data-act="admin"><span>${I.cash}</span>${t('Withdrawal requests')}<span>${I.chevron}</span></button>` : ''}
        ${item('lang', I.globe, `${t('Language')} · ${LANGS[LANG]}`)}
        ${item('fair', I.shield, t('Provably fair'))}
        ${item('help', I.help, t('How to play'))}
      </div>`;
    try {
      const p = await api('/profile'), L = level(p);
      showLevel(L);
      $('[data-xp]').innerHTML = `<div class="xpbar"><i style="width:${L.pct}%"></i></div><small>${t('Level {n}', { n: fmt(L.lv) })} · <bdi dir="ltr">${fmt(L.xp)} / ${fmt(L.hi)} XP</bdi></small>`;
      $('[data-stats]').innerHTML = [
        [fmt(p.rounds), 'Rounds'], [p.rounds ? fmt(Math.round((p.wins / p.rounds) * 100)) + '%' : '—', 'Win rate'],
        [`<span class="${p.net >= 0 ? 'pos' : 'neg'}">${signedAmt(p.net)}</span>`, 'Net'], [p.best ? p.best.toFixed(2) + 'x' : '—', 'Best'],
      ].map(([v, l]) => `<div class="panel"><b>${v}</b><small>${t(l)}</small></div>`).join('');
    } catch {}
  },

  async invites() {
    const R = S.config.referral;
    $('#screen').innerHTML = `
      <div class="sec-title" style="margin-top:4px">${t('Invite friends')}</div>
      <div class="panel invite-card">
        <p>${t('You get a <b>{r}</b> bonus when a friend deposits at least {d} and plays it through within {x} days of joining. Your friend gets the usual first-deposit bonus.',
          { r: usd(R.reward), d: usd(R.minDeposit), x: fmt(R.windowDays) })}</p>
        <button type="button" class="play" data-act="invite">${I.users}${t('Share my link')}</button>
      </div>
      <div class="sec-title">${t('Your friends')}</div>
      <ul class="list" data-list><li class="empty">${t('Loading…')}</li></ul>`;
    try {
      const { items } = await api('/referrals');
      const label = f => f.status === 'active' ? `<span class="pos">${t('{n} bonus earned', { n: usd(R.reward) })}</span>` : f.status === 'expired' ? `<span class="muted">${t('Expired')}</span>`
        : `<span class="muted">${t(f.deposited ? 'Deposited · playing' : 'No deposit yet')}</span>`;
      $('[data-list]').innerHTML = items.map(f => `<li class="row panel"><span class="gi">${I.users}</span>
        <div class="mid"><b>${esc(f.name)}</b><small>${t('joined {t}', { t: ago(f.at) })}${f.rewarded ? '' : t(' · over the monthly limit')}</small></div>
        <div class="end">${label(f)}</div></li>`).join('') || `<li class="empty">${t('No friends yet: share your link!')}</li>`;
    } catch (e) { listError(e); }
  },

  withdraw: renderWithdraw,
  admin: renderAdmin,

  // Deposits in dollars, paid with crypto: amount -> network -> wallet to pay into
  deposit() {
    const F = S.config.firstBonus, D = S.config.deposit;
    // what the player will get: the deposit, plus the first-deposit bonus while it is still ahead of them
    const gets = a => !S.user.deposited && a >= F.minDeposit ? Math.min(F.max, (a * F.pct) / 100) : 0;
    const sumOf = a => `<div class="pay-sum"><b>${usd(a)}</b>${gets(a) ? ` · <span class="pos">${t('+{n} bonus', { n: usd(gets(a)) })}</span>` : ''}</div>`;
    if (depAmount && cryptoOrder) {
      const o = cryptoOrder, qr = safeImg(o.qr), unit = UNIT[o.network] ?? '';
      $('#screen').innerHTML = `
        <div class="sec-title" style="margin-top:4px">${t('Pay with {m}', { m: o.label })}</div>
        <div class="panel pay-box">
          ${sumOf(o.usd)}
          ${qr ? `<img class="pay-qr" src="${esc(qr)}" alt="QR" width="168" height="168">` : ''}
          ${o.amount ? `<p>${t('Send exactly {a} {u} on the {n} network.', { a: `<b class="amt">${esc(o.amount)}</b>`, u: unit, n: `<b>${esc(o.label)}</b>` })}</p>` : `<p>${t('Send ${a} on the {n} network.', { a: o.usd.toFixed(2), n: `<b>${esc(o.label)}</b>` })}</p>`}
          <small class="muted">${t('Wallet address')}</small>
          <div class="addr mono" data-copy="${esc(o.wallet)}">${esc(o.wallet)}</div>
          <button type="button" class="btn2 wide" data-act="copy" data-copy="${esc(o.wallet)}">${t('Copy address')}</button>
          <div class="pay-status"><i class="spin"></i><span data-pay-status>${t(o.status === 'expired' ? 'This payment expired. Start a new one.' : 'Waiting for your payment…')}</span></div>
          <button type="button" class="btn-green wide" data-act="check">${t('I have paid')}</button>
        </div>
        <p class="note center">${t('Your dollars are added automatically once the payment is confirmed. Send only on the network shown above.')}</p>`;
      return;
    }
    if (depAmount) {
      const net = S.config.crypto.find(n => n.id === depMethod);
      if (net) { // crypto page while the wallet is being prepared
        $('#screen').innerHTML = `
          <div class="sec-title" style="margin-top:4px">${t('Pay with {m}', { m: net.label })}</div>
          <div class="panel pay-box">${sumOf(depAmount)}<div class="pay-status"><i class="spin"></i><span>${t('Preparing your payment…')}</span></div></div>`;
        return;
      }
      $('#screen').innerHTML = `
        <div class="sec-title" style="margin-top:4px">${t('Choose how to pay')}</div>
        <div class="panel pay-box">${sumOf(depAmount)}</div>
        <div class="methods">
          ${S.config.crypto.map(n => `<button type="button" class="panel method" data-act="pay-crypto" data-net="${n.id}">${I.cash}<span>${esc(n.label)}</span><b>${usd(depAmount)}</b><span class="chev">${I.chevron}</span></button>`).join('')
            || `<p class="note center">${t('Deposits are not available right now.')}</p>`}
        </div>`;
      return;
    }
    $('#screen').innerHTML = `
      <div class="sec-title" style="margin-top:4px">${t('Deposit')}</div>
      ${S.user.deposited ? '' : `<p class="note">${t('Your first deposit gets a {p}% bonus, up to {m}.', { p: fmt(F.pct), m: usd(F.max) })}</p>`}
      <div class="packs">${D.presets.map(a => `
        <div class="pack panel ${gets(a) === F.max ? 'hot' : ''}">
          ${gets(a) === F.max ? `<span class="tag">${t('Full bonus')}</span>` : ''}
          <b>${usd(a)}</b>
          ${gets(a) ? `<span class="bonus">${t('+{n} bonus', { n: usd(gets(a)) })}</span>` : '<span class="bonus muted">&nbsp;</span>'}
          <button type="button" class="btn-green buy-btn" data-amount="${a}">${t('Deposit')}</button>
        </div>`).join('')}</div>
      <p class="note center">${t('From {a} to {b} per deposit. Real-money play is for 21+ only.', { a: usd(D.min), b: usd(D.max) })}</p>`;
  },

  async top() {
    $('#screen').innerHTML = `<div class="sec-title" style="margin-top:4px">${t('🏆 This week')} <small class="muted">${t('by profit · resets Saturday')}</small></div><ol class="list" data-list><li class="empty">${t('Loading…')}</li></ol>`;
    try {
      const { top } = await api('/leaderboard');
      $('[data-list]').innerHTML = top.map((p, i) => `<li class="row panel ${p.me ? 'me' : ''}"><span class="gi">${['🥇', '🥈', '🥉'][i] ?? fmt(i + 1)}</span>
        <div class="mid"><b>${esc(p.name)}${p.me ? t(' (you)') : ''}</b><small>${t('{n} rounds', { n: fmt(p.games) })}</small></div>
        <div class="end"><span class="${p.profit >= 0 ? 'pos' : 'neg'}">${signedUsd(p.profit)}</span></div></li>`).join('') || `<li class="empty">${t('No players yet')}</li>`;
    } catch (e) { listError(e); }
  },
};

$('#screen').addEventListener('click', e => {
  if (e.target.closest('[data-help]')) return dispatchEvent(new CustomEvent('game-help')); // the game opens its own sheet
  // a game's "Not enough balance" button goes straight to the Deposit screen
  if (e.target.closest('[data-topup]')) { haptic('impactOccurred', 'light'); depAmount = depMethod = cryptoOrder = null; return go(isDemo() ? 'wallet' : 'deposit'); }
  if (isGame(screen)) return; // game modules handle their own clicks
  const card = e.target.closest('[data-go]'), act = e.target.closest('[data-act]'), f = e.target.closest('[data-filter]'), sh = e.target.closest('[data-sheet]');
  const lang = e.target.closest('[data-lang]');
  if (lang) { openSheet = ''; return chooseLang(lang.dataset.lang); }
  if (card) { haptic('impactOccurred', 'light'); return go(card.dataset.go); }
  const amt = e.target.closest('[data-amount]');
  if (amt) { haptic('impactOccurred', 'light'); depAmount = Number(amt.dataset.amount); depMethod = cryptoOrder = null; return RENDER.deposit(); }
  const addr = e.target.closest('[data-copy]');
  if (addr && !addr.dataset.act) return copyText(addr.dataset.copy);
  if (f) { histFilter = f.dataset.filter; haptic('selectionChanged'); return RENDER.history(); }
  if (sh) { openSheet = openSheet === sh.dataset.sheet ? '' : sh.dataset.sheet; return RENDER.profile(); }
  if (!act || act.disabled) return;
  if (act.dataset.act === 'invite') return invite();
  if (act.dataset.act === 'invites') return go('invites');
  if (act.dataset.act === 'withdraw') { haptic('impactOccurred', 'light'); resetWithdraw(); return go('withdraw'); }
  if (act.dataset.act === 'admin') { resetWithdraw(); return go('admin'); }
  if (act.dataset.act === 'deposit') { haptic('impactOccurred', 'light'); depAmount = depMethod = cryptoOrder = null; return go('deposit'); }
  if (act.dataset.act === 'pay-crypto') { haptic('impactOccurred', 'light'); depMethod = act.dataset.net; RENDER.deposit(); return payCrypto(depMethod); }
  if (act.dataset.act === 'copy') return copyText(act.dataset.copy);
  if (act.dataset.act === 'check') return checkOrder(cryptoOrder.id, true);
  if (act.dataset.act === 'top') return go('top');
  if (act.dataset.act === 'demo') return switchMode('demo');
  if (act.dataset.act === 'real') return switchMode('real');
  if (act.dataset.act === 'refill') return refillCoins();
});

// ---------- boot ----------
function hideSplash() {
  const s = $('#splash');
  s.style.pointerEvents = 'none';
  s.classList.add('out'); setTimeout(() => (s.hidden = true), 700); // outro is CSS (style.css), same with or without GSAP
}
// Returning players skip the start button, but the entry screen still stays up long enough to be seen:
// at least 2.2 s from opening, even when everything has already loaded. Taps (start, language) close it at once.
const SPLASH_MIN_MS = 2200;
const hideSplashSoon = () => setTimeout(hideSplash, Math.max(0, SPLASH_MIN_MS - performance.now()));
const PLANE = '<svg class="plane" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.4 3.6 2.9 10.7c-1.2.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.6c.2.6.4.8.8.8.4 0 .6-.2.9-.5l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.7c.3-1.3-.5-1.9-1.3-1.5zM9.5 14.2l8.9-7.9-7.2 9-.3 3z" fill="currentColor"/></svg>';
const seen = () => { try { return localStorage.getItem('pg_seen') === '1'; } catch { return true; } };

(async function boot() {
  tg?.ready(); tg?.expand();
  try { tg?.setHeaderColor?.('#080812'); tg?.setBackgroundColor?.('#080812'); tg?.disableVerticalSwipes?.(); } catch {}
  // until the server says which language this player picked: the last one used here, else Telegram's app language
  let stored = null;
  try { stored = localStorage.getItem('pg_lang'); } catch {}
  setLang(stored ?? guessLang(tg?.initDataUnsafe?.user?.language_code ?? navigator.language));
  const params = new URLSearchParams(location.search);
  if (!initData && !params.get('dev')) {
    const cfg = await fetch('/config').then(r => r.json()).catch(() => ({}));
    if (cfg.bot) $('#botLink').href = `https://t.me/${cfg.bot}`;
    hideSplash(); $('#gate').hidden = false; return;
  }
  try {
    await loadState();
    // an unfinished round wins over the deep link: the player resumes it after a refresh/disconnect
    const want = activeGame?.game ?? params.get('game');
    go(isGame(want) ? want : 'home');
  } catch (e) {
    hideSplash();
    $('#screen').innerHTML = `<div class="empty" style="padding-top:80px">${esc(t(e.message))}<br><br><button type="button" class="cta inline" onclick="location.reload()">${t('Try again')}</button></div>`;
    return;
  }
  // Effects arrive once the first screen has settled: parsing GSAP is a ~100ms main-thread job on a mid-range phone,
  // and at 300ms it landed right on the splash outro and the first board render, which read as a stutter.
  (window.requestIdleCallback ?? (f => setTimeout(f, 1200)))(() => fx.init(), { timeout: 2500 });
  setInterval(() => { if (screen === 'home') RENDER.home(); }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.user && !isGame(screen)) loadState().then(() => RENDER[screen]?.()).catch(() => {});
  });
  // first visit, or no language chosen yet: the splash asks for the language, then doubles as a welcome screen
  if (!S.user.lang) {
    $('#splashAct').innerHTML = `<p class="lang-q">Choose your language<br>زبانت را انتخاب کن</p><div class="lang-row">${langButtons()}</div>`;
    $('#splashAct').onclick = e => {
      const b = e.target.closest('[data-lang]');
      if (!b) return;
      chooseLang(b.dataset.lang);
      try { localStorage.setItem('pg_seen', '1'); } catch {}
      // first visit ends in the games lobby; only an unfinished round goes straight back to its game
      haptic('impactOccurred', 'medium'); hideSplash(); go(activeGame && isGame(activeGame.game) ? activeGame.game : 'home');
    };
    return;
  }
  if (seen() || activeGame || !S.user) return hideSplashSoon();
  $('#splashAct').innerHTML = `<button type="button" class="sp-start" id="start">${PLANE}<span>${t('Start playing')}</span>${I.chevron}</button>`;
  $('#start').onclick = () => { try { localStorage.setItem('pg_seen', '1'); } catch {} haptic('impactOccurred', 'medium'); hideSplash(); };
})();
