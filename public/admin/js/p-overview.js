import { $, api, chart, COLORS, dt, empty, esc, gameName, hbars, kpi, legend, num, onResize, pct, section, skeleton, usd } from './ui.js';
import { rangeQuery } from './main.js';

const card = (id, title, sub, body = '<div class="chart"></div>') => `<div class="card" id="${id}"><div class="card-head"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><div class="lg"></div></div><div class="body">${body}</div></div>`;
export const trackingNote = at => (at ? `<div class="banner">Screen views and other events are recorded from <b>${esc(dt(at))}</b>. Before that, activity means rounds played only, so earlier days may look less active than they were.</div>` : '');

export default {
  title: 'Overview', perm: 'analytics.view', range: true,
  render(el) {
    const q = new URLSearchParams(rangeQuery()).toString();
    el.innerHTML = `<div id="note"></div><div class="grid g4" id="kpis">${Array.from({ length: 8 }, () => `<div class="card">${skeleton(3, 16)}</div>`).join('')}</div>
      <div class="section"><h2>Trends</h2><span class="muted small">${esc(rangeQuery().from)} to ${esc(rangeQuery().to)}</span></div>
      <div class="grid g2">
        ${card('growth', 'User growth', 'New registrations per day')}
        ${card('activity', 'Active users', 'Daily, 7-day and 30-day active players')}
        ${card('games', 'Popular games', 'Rounds played in this period', '')}
        ${card('money', 'Real money (USD)', 'Dollars only. Coin-era rounds are not money and are left out.', '')}
      </div>`;
    section($('#kpis'), async box => {
      const o = await api('/overview');
      box.innerHTML = o.kpis.map(kpi).join('');
      $('#note').innerHTML = trackingNote(o.trackingStarted) + (o.held ? `<div class="banner warn"><b>${usd(o.held)}</b> is held for withdrawals waiting for approval.</div>` : '');
    }, Array.from({ length: 8 }, () => `<div class="card">${skeleton(3, 16)}</div>`).join(''));
    section($('#growth .body'), async b => {
      const { data } = await api(`/analytics/growth?${q}`);
      const total = data.at(-1)?.total ?? 0, added = data.reduce((x, d) => x + d.new, 0);
      $('#growth .lg').innerHTML = `<span class="muted small">${num(added)} new · ${num(total)} total</span>`;
      const draw = () => { b.innerHTML = '<div class="chart"></div>'; chart(b.firstChild, { x: data.map(d => d.d), series: [{ name: 'New users', values: data.map(d => d.new), color: COLORS[0] }], type: 'bar' }); };
      draw(); onResize(draw);
    });
    section($('#activity .body'), async b => {
      const { data } = await api(`/analytics/activity?${q}`);
      const s = [['Daily', 'dau', COLORS[0]], ['7-day', 'wau', COLORS[1]], ['30-day', 'mau', COLORS[2]]].map(([name, k, color]) => ({ name, color, values: data.series.map(d => d[k]) }));
      $('#activity .lg').innerHTML = legend(s);
      const draw = () => { b.innerHTML = '<div class="chart"></div>'; chart(b.firstChild, { x: data.series.map(d => d.d), series: s }); };
      draw(); onResize(draw);
    });
    section($('#games .body'), async b => {
      const g = await api(`/games?${q}`);
      b.innerHTML = hbars(g.games.map((x, i) => ({ label: gameName(x.id), value: x.rounds, note: x.players ? `${num(x.players)} players` : '', color: COLORS[i % COLORS.length] })))
        + `<p class="sub" style="margin-top:12px">${num(g.activePlayers)} active players in this period. <a href="#/games">Game details →</a></p>`;
    });
    section($('#money .body'), async b => {
      const { data } = await api(`/analytics/money?${q}`);
      const t = data.totals;
      b.innerHTML = `<dl class="dl">
        <dt>Deposits</dt><dd>${usd(t.deposits)}</dd><dt>Withdrawals paid</dt><dd>${usd(t.withdrawn)}</dd>
        <dt>Bets (wagered)</dt><dd>${usd(t.wagered)}</dd><dt>Paid out to players</dt><dd>${usd(t.paid)}</dd>
        <dt><b>Gross gaming revenue</b></dt><dd><b class="${t.ggr >= 0 ? 'pos' : 'neg'}">${usd(t.ggr)}</b></dd>
        <dt>Bonus given</dt><dd>${usd(t.bonusGranted)}</dd><dt>Bonus turned into cash</dt><dd>${usd(t.bonusConverted)}</dd>
        <dt>Cash added or removed by admins</dt><dd>${usd(t.adminCash)}</dd></dl>
        <p class="sub" style="margin-top:12px">Held by players now: ${usd(data.now.cash)} cash, ${usd(data.now.bonus)} bonus. House edge on bets: ${t.wagered ? pct((t.ggr / t.wagered) * 100) : '—'}. <a href="#/analytics?tab=money">Money details →</a></p>`;
    });
  },
};
export { card, empty };
