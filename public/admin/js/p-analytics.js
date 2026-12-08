import { $, $$, api, chart, COLORS, ctx, empty, esc, gameName, hbars, legend, num, onResize, pct, section, skeleton, usd } from './ui.js';
import { rangeQuery } from './main.js';
import { trackingNote } from './p-overview.js';

const TABS = { activity: 'Activity', retention: 'Retention', funnel: 'Funnel', money: 'Money' };

export default {
  title: 'Analytics', perm: 'analytics.view', range: true,
  render(el, _m, query) {
    const tab = TABS[query.get('tab')] ? query.get('tab') : 'activity';
    const game = query.get('game') || '';
    el.innerHTML = `<div id="note"></div><div class="tabs" role="tablist">${Object.entries(TABS).map(([k, v]) => `<a role="tab" href="#/analytics?tab=${k}" class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</div><div id="an"></div>`;
    const R = rangeQuery(), q = new URLSearchParams(R).toString();
    const box = $('#an');
    const note = at => { $('#note').innerHTML = trackingNote(at); };
    ({
      activity: () => section(box, async b => {
        const r = await api(`/analytics/activity?${q}`); note(r.trackingStarted);
        const d = r.data;
        const s = [['Daily active', 'dau'], ['7-day active', 'wau'], ['30-day active', 'mau']].map(([name, k], i) => ({ name, color: COLORS[i], values: d.series.map(x => x[k]) }));
        const last = d.series.at(-1) ?? {};
        b.innerHTML = `<div class="grid g4" style="margin-bottom:14px">
            <div class="card kpi"><span class="label">Active on ${esc(R.to)}</span><span class="value">${num(last.dau)}</span></div>
            <div class="card kpi"><span class="label">7 days to ${esc(R.to)}</span><span class="value">${num(last.wau)}</span></div>
            <div class="card kpi"><span class="label">30 days to ${esc(R.to)}</span><span class="value">${num(last.mau)}</span></div>
            <div class="card kpi"><span class="label">Stickiness (daily ÷ 30-day)</span><span class="value">${last.mau ? pct((last.dau / last.mau) * 100) : '—'}</span></div></div>
          <div class="grid g2"><div class="card span2"><div class="card-head"><div><h2>Active users</h2><p>A player counts as active on a day when they played a round or opened the app.</p></div>${legend(s)}</div><div class="chart" id="c1"></div></div>
          <div class="card"><h2>Where players are now</h2><p class="sub">By their last activity, all time</p><div style="margin-top:12px">${hbars(d.split.map((x, i) => ({ ...x, color: COLORS[i] })))}</div></div>
          <div class="card"><h2>New users per day</h2><div class="chart sm" id="c2"></div></div></div>`;
        const g = await api(`/analytics/growth?${q}`);
        const draw = () => {
          chart($('#c1'), { x: d.series.map(x => x.d), series: s });
          chart($('#c2'), { x: g.data.map(x => x.d), series: [{ name: 'New users', color: COLORS[3], values: g.data.map(x => x.new) }], type: 'bar' });
        };
        draw(); onResize(draw);
      }, skeleton(6, 22)),

      retention: () => section(box, async b => {
        const r = await api(`/analytics/retention?${q}`); note(r.trackingStarted);
        const d = r.data;
        const cell = v => (v == null ? '<td class="muted">not yet</td>' : `<td style="background:rgba(139,92,246,${(0.08 + (v / 100) * 0.8).toFixed(2)})">${pct(v)}</td>`);
        b.innerHTML = `<div class="grid g3" style="margin-bottom:14px">${d.days.map(x => `<div class="card kpi"><span class="label">Day ${x.day} retention</span>
            <span class="value">${pct(x.rate)}</span><small class="muted">${x.eligible ? `${num(x.returned)} of ${num(x.eligible)} players came back on day ${x.day}` : `No one joined at least ${x.day} day${x.day > 1 ? 's' : ''} before today yet`}</small></div>`).join('')}</div>
          <div class="card"><h2>Weekly cohorts</h2><p class="sub">${num(d.cohort)} players joined between ${esc(R.from)} and ${esc(R.to)}. Each row is the week they joined; each column is the share active in a later week. Weeks still in progress show "not yet".</p>
            ${d.cohorts.length ? `<div class="table-wrap"><table class="cohort"><thead><tr><th>Week joined</th><th class="r">Players</th>${[1, 2, 3, 4].map(k => `<th>Week ${k}</th>`).join('')}</tr></thead>
            <tbody>${d.cohorts.map(c => `<tr><td>${esc(c.week)}</td><td class="r">${num(c.size)}</td>${c.weeks.map(cell).join('')}</tr>`).join('')}</tbody></table></div>` : empty('No one joined in this period')}</div>`;
      }, skeleton(6, 22)),

      funnel: () => section(box, async b => {
        const r = await api(`/analytics/funnel?${q}${game ? `&game=${game}` : ''}`); note(r.trackingStarted);
        const d = r.data, top = Math.max(1, d.stages[0]?.users ?? 0);
        b.innerHTML = `<div class="card"><div class="card-head"><div><h2>From joining to depositing</h2><p>Players who joined between ${esc(R.from)} and ${esc(R.to)}. Each step counts only players who reached the step before it.</p></div>
            <label class="field" style="min-width:180px"><span>Game</span><select class="in" id="fg"><option value="">All games</option>${ctx.allGames.map(g => `<option value="${g}" ${g === game ? 'selected' : ''}>${esc(gameName(g))}</option>`).join('')}</select></label></div>
          <div class="funnel">${d.stages.map(s => `<div class="fstep"><div class="lbl"><b>${esc(s.label)}</b>${s.time ? `<small>${esc(s.time)}</small>` : ''}</div>
            <div><div class="bar" style="width:${Math.max(0.5, (s.users / top) * 100)}%">${num(s.users)}</div></div>
            <div class="stat"><b>${s.conversion == null ? '—' : pct(s.conversion)}</b><small>${s.dropOff ? `${pct(s.dropOff)} dropped here` : 'of the step before'}</small></div></div>`).join('')}</div>
          <p class="sub" style="margin-top:12px">${num(d.botStarted)} of these players pressed Start in the bot (tracked since event tracking began).</p></div>`;
        $('#fg').onchange = e => { location.hash = `#/analytics?tab=funnel${e.target.value ? `&game=${e.target.value}` : ''}`; };
      }, skeleton(6, 22)),

      money: () => section(box, async b => {
        const r = await api(`/analytics/money?${q}`); note(null);
        const d = r.data, t = d.totals, x = d.series.map(s => s.d);
        b.innerHTML = `<div class="grid g4" style="margin-bottom:14px">${[['Deposits', t.deposits], ['Withdrawals paid', t.withdrawn], ['Gross gaming revenue', t.ggr, 'Bets minus winnings paid'], ['Bets placed', t.wagered],
            ['Bonus given', t.bonusGranted], ['Bonus turned into cash', t.bonusConverted], ['Cash added/removed by admins', t.adminCash], ['Held by players now', d.now.cash + d.now.bonus, `${usd(d.now.cash)} cash · ${usd(d.now.bonus)} bonus`]]
            .map(([l, v, s]) => `<div class="card kpi"><span class="label">${l}</span><span class="value ${l.startsWith('Gross') ? (v >= 0 ? 'pos' : 'neg') : ''}">${usd(v)}</span>${s ? `<small class="muted">${esc(s)}</small>` : ''}</div>`).join('')}</div>
          <div class="grid g2"><div class="card"><div class="card-head"><div><h2>Deposits and withdrawals</h2></div><div class="lg" id="l1"></div></div><div class="chart" id="m1"></div></div>
          <div class="card"><div class="card-head"><div><h2>Bets and winnings</h2><p>Revenue is the gap between them</p></div><div class="lg" id="l2"></div></div><div class="chart" id="m2"></div></div></div>
          <p class="sub" style="margin-top:12px">Dollars only. Rounds from the old coin version are not counted. Withdrawals count on the day they were paid out; ${usd(d.now.held)} is held right now for requests not paid yet.</p>`;
        const s1 = [{ name: 'Deposits', color: COLORS[1], values: d.series.map(s => s.deposits) }, { name: 'Withdrawals', color: COLORS[3], values: d.series.map(s => s.withdrawn) }];
        const s2 = [{ name: 'Bets', color: COLORS[0], values: d.series.map(s => s.wagered) }, { name: 'Paid to players', color: COLORS[2], values: d.series.map(s => s.paid) }];
        $('#l1').innerHTML = legend(s1); $('#l2').innerHTML = legend(s2);
        const draw = () => { chart($('#m1'), { x, series: s1, type: 'bar', fmt: usd }); chart($('#m2'), { x, series: s2, fmt: usd }); };
        draw(); onResize(draw);
      }, skeleton(6, 22)),
    })[tab]();
  },
};
