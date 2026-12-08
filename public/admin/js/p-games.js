import { $, ago, api, chart, COLORS, empty, esc, gameName, hbars, legend, num, onResize, pct, section, signed, skeleton, table, usd, who, rowLinks } from './ui.js';
import { rangeQuery } from './main.js';

const secs = v => (v == null ? '—' : v < 90 ? `${Math.round(v)}s` : `${(v / 60).toFixed(1)} min`);

export const gamesPage = {
  title: 'Games', perm: 'analytics.view', range: true,
  render(el) {
    const q = new URLSearchParams(rangeQuery()).toString();
    el.innerHTML = '<div class="card" id="gt"></div><div class="card" style="margin-top:14px"><div class="card-head"><div><h2>Rounds per day by game</h2><p>Stacked, in the selected period</p></div><div class="lg"></div></div><div class="body"></div></div>';
    section($('#gt'), async box => {
      const g = await api(`/games?${q}`);
      box.innerHTML = `<h2>All games</h2><p class="sub">${num(g.activePlayers)} players were active in this period. Reach is the share of them who played the game. Return to player (RTP) counts dollar rounds only.</p>`
        + table([
          { label: '#', render: x => x.rank },
          { label: 'Game', render: x => `<b>${esc(gameName(x.id))}</b>${x.enabled ? '' : ' <span class="pill">hidden in app</span>'}` },
          { label: 'Rounds', right: true, render: x => num(x.rounds) }, { label: 'Players', right: true, render: x => num(x.players) },
          { label: 'Rounds per player', right: true, render: x => (x.perPlayer == null ? '—' : x.perPlayer.toFixed(1)) },
          { label: 'Reach', right: true, render: x => pct(x.reach) }, { label: 'Played on 2+ days', right: true, render: x => num(x.returning) },
          { label: 'Avg round', right: true, render: x => secs(x.avgSeconds) }, { label: 'Win rate', right: true, render: x => pct(x.winRate) },
          { label: 'Wagered', right: true, render: x => usd(x.wagered) }, { label: 'RTP', right: true, render: x => pct(x.rtp) },
        ], g.games, { link: x => `#/games/${x.id}` });
      rowLinks(box);
      const card = el.lastElementChild, b = $('.body', card);
      const ids = g.games.filter(x => x.rounds).map(x => x.id);
      if (!ids.length) { b.innerHTML = empty('No rounds in this period'); return; }
      const s = ids.map((id, i) => ({ name: gameName(id), color: COLORS[i % COLORS.length], values: g.trend.map(t => t[id] ?? 0) }));
      $('.lg', card).innerHTML = legend(s);
      const draw = () => { b.innerHTML = '<div class="chart"></div>'; chart(b.firstChild, { x: g.trend.map(t => t.d), series: s, type: 'stack' }); };
      draw(); onResize(draw);
    }, skeleton(7, 20));
  },
};

export const gamePage = {
  title: m => gameName(m[1]), perm: 'analytics.view', range: true, crumbs: () => '<a href="#/games">Games</a><span>/</span>',
  render(el, [id]) {
    const q = new URLSearchParams(rangeQuery()).toString();
    section(el, async box => {
      const g = await api(`/games/${id}?${q}`);
      const rounds = g.series.reduce((a, x) => a + x.rounds, 0);
      box.innerHTML = `<div class="grid g4" style="margin-bottom:14px">
          <div class="card kpi"><span class="label">Rounds</span><span class="value">${num(rounds)}</span></div>
          <div class="card kpi"><span class="label">Busiest day</span><span class="value">${num(Math.max(0, ...g.series.map(x => x.players)))}</span><small class="muted">players in one day</small></div>
          <div class="card kpi"><span class="label">Average win</span><span class="value">${g.multiplier.avg == null ? '—' : `${g.multiplier.avg.toFixed(2)}x`}</span></div>
          <div class="card kpi"><span class="label">Best win</span><span class="value">${g.multiplier.best == null ? '—' : `${g.multiplier.best.toFixed(2)}x`}</span></div></div>
        <div class="grid g2">
          <div class="card"><div class="card-head"><div><h2>Rounds and players per day</h2></div><div class="lg"></div></div><div class="chart" id="gs"></div></div>
          <div class="card"><h2>Outcomes</h2><div style="margin-top:12px">${g.outcomes.length ? hbars(g.outcomes.map((o, i) => ({ ...o, color: COLORS[i] }))) : empty('No rounds in this period')}</div>
            ${g.bombs ? `<h2 style="margin-top:18px">Bombs chosen</h2><div style="margin-top:12px">${hbars(g.bombs)}</div>` : ''}</div>
          <div class="card"><h2>Top players</h2>${table([{ label: 'Player', render: p => who(p) }, { label: 'Rounds', right: true, render: p => num(p.rounds) },
            { label: 'Days', right: true, render: p => num(p.days) }, { label: 'Wagered', right: true, render: p => usd(p.wagered) },
            { label: 'Player result', right: true, render: p => `<span class="${p.net >= 0 ? 'pos' : 'neg'}">${signed(p.net, usd)}</span>` }], g.players, { link: p => `#/users/${p.id}` })}</div>
          <div class="card"><h2>Latest rounds</h2>${table([{ label: 'Player', render: r => `<a href="#/users/${r.user}">${esc(r.name || r.user)}</a>` },
            { label: 'Result', render: r => `<span class="pill ${r.status === 'cashed' ? 'ok' : r.status === 'busted' ? 'bad' : ''}">${r.status === 'cashed' ? `${r.mult.toFixed(2)}x` : r.status === 'busted' ? 'lost' : 'in play'}</span>${r.bombs ? ` <small class="muted">${r.bombs} bombs</small>` : ''}` },
            { label: 'Bet', right: true, render: r => (r.coinEra ? '<small class="muted">coins</small>' : usd(r.bet)) },
            { label: 'Paid', right: true, render: r => (r.coinEra ? '—' : usd(r.payout)) }, { label: 'When', render: r => esc(ago(r.at)) }], g.recent)}</div></div>`;
      rowLinks(box);
      const s = [{ name: 'Rounds', color: COLORS[0], values: g.series.map(x => x.rounds) }, { name: 'Players', color: COLORS[1], values: g.series.map(x => x.players) }];
      $('.lg', box).innerHTML = legend(s);
      const draw = () => chart($('#gs'), { x: g.series.map(x => x.d), series: s });
      draw(); onResize(draw);
    }, `<div class="card">${skeleton(6, 20)}</div>`);
  },
};
