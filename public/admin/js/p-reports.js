// Reports: the key numbers by day and by week, deposits and withdrawals by payment method, and how players use the bot.
import { $, api, busy, can, chart, COLORS, date, dt, empty, esc, hbars, legend, num, onResize, pct, rowLinks, section, skeleton, table, toast, usd, who } from './ui.js';
import { rangeQuery } from './main.js';

const TABS = { summary: 'Key numbers', payments: 'Deposits & withdrawals', players: 'Players' };
const arrow = c => (c == null ? '<span class="delta muted">no comparison</span>'
  : `<span class="delta ${c > 0 ? 'pos' : c < 0 ? 'neg' : 'muted'}">${c > 0 ? '▲' : c < 0 ? '▼' : '•'} ${pct(Math.abs(c), 0)}</span>`);
const tile = (label, value, all, c, note = '') => `<div class="card kpi"><span class="label">${esc(label)}</span><span class="value">${value}</span>
  <div class="foot"><span>${arrow(c)}<small class="muted small" style="display:block">vs the same number of days before</small></span></div>
  <small class="muted small">All time: ${all}${note ? ` · ${esc(note)}` : ''}</small></div>`;
const days = v => (v == null ? '—' : v < 1 ? `${Math.round(v * 24)} h` : `${v.toFixed(1)} days`);
const STATUS = { paid: 'ok', sent: 'ok', pending: 'warn', sending: 'warn', failed: 'bad', unknown: 'bad', rejected: 'bad', underpaid: 'bad' };
const badge = s => `<span class="pill ${STATUS[s] ?? ''}">${esc(s)}</span>`;

export default {
  title: 'Reports', perm: 'analytics.view', range: true,
  render(el, _m, query) {
    const tab = TABS[query.get('tab')] ? query.get('tab') : 'summary';
    const visible = Object.entries(TABS).filter(([k]) => k !== 'payments' || can('transactions.view'));
    el.innerHTML = `<div class="tabs" role="tablist">${visible.map(([k, v]) => `<a role="tab" href="#/reports?tab=${k}" class="${k === tab ? 'on' : ''}">${v}</a>`).join('')}</div><div id="rp"></div>`;
    const R = rangeQuery(), q = new URLSearchParams(R).toString(), box = $('#rp');

    ({
      // ---------- the six key numbers ----------
      summary: () => section(box, async b => {
        const d = await api(`/reports/summary?${q}`);
        const c = d.range, a = d.allTime, ch = d.change;
        let by = 'day';
        b.innerHTML = `<div class="grid g3" style="margin-bottom:14px">
            ${tile('Joined the bot', num(c.joined), num(a.joined), ch.joined)}
            ${tile('Played at least one round', `${num(c.played)} <small class="muted small">${num(c.playedReal)} with real money</small>`, num(a.played), ch.played)}
            ${tile('Made at least one deposit', num(c.depositors), num(a.depositors), ch.depositors)}
            ${tile('Made at least one withdrawal', num(c.withdrawers), num(a.withdrawers), ch.withdrawers)}
            ${tile('Total deposits', usd(c.deposits), usd(a.deposits), ch.deposits, `${num(c.depositCount)} deposits`)}
            ${tile('Total withdrawals', usd(c.withdrawals), usd(a.withdrawals), ch.withdrawals, `${num(c.withdrawalCount)} paid out`)}
          </div>
          <div class="card" style="margin-bottom:14px"><div class="card-head"><div><h2>Deposits and withdrawals per day</h2>
            <p>Deposits minus withdrawals in this period: <b class="${c.net >= 0 ? 'pos' : 'neg'}">${usd(c.net)}</b></p></div><div class="lg"></div></div><div class="chart" id="r1"></div></div>
          <div class="card" style="margin-bottom:14px"><div class="card-head"><div><h2>Players per day</h2><p>Joined, played and deposited</p></div><div class="lg2"></div></div><div class="chart" id="r2"></div></div>
          <div class="card"><div class="card-head"><div><h2 id="tt">Day by day</h2><p>A player who played on several days counts once per day; in the week view, once per week. Weeks run Saturday to Friday.</p></div>
            <div class="actions"><div class="seg"><button type="button" class="on" data-by="day">Daily</button><button type="button" data-by="week">Weekly</button></div>
            <a class="btn sm" id="csv" href="#">Download CSV</a>
            <button type="button" class="btn sm" id="send" title="Sends last week's report (Saturday to Friday) to the owners and admins in Telegram">Send weekly report now</button></div></div>
            <div id="tbl" class="nowrap"></div>
            <p class="sub" style="margin-top:10px">The weekly report is also sent automatically to the owners and admins in Telegram every Saturday at 09:00 in the dashboard timezone.</p></div>`;
        const asc = [...d.daily].reverse();
        const s1 = [{ name: 'Deposits', color: COLORS[1], values: asc.map(x => x.deposits) }, { name: 'Withdrawals', color: COLORS[3], values: asc.map(x => x.withdrawals) }];
        const s2 = [{ name: 'Joined', color: COLORS[0], values: asc.map(x => x.joined) }, { name: 'Played', color: COLORS[2], values: asc.map(x => x.played) },
          { name: 'Deposited', color: COLORS[1], values: asc.map(x => x.depositors) }];
        $('.lg', b).innerHTML = legend(s1); $('.lg2', b).innerHTML = legend(s2);
        const draw = () => {
          chart($('#r1'), { x: asc.map(x => x.d), series: s1, type: 'bar', fmt: usd });
          chart($('#r2'), { x: asc.map(x => x.d), series: s2 });
        };
        draw(); onResize(draw);
        const cols = first => [
          { label: first === 'week' ? 'Week starting' : 'Date', render: r => esc(first === 'week' ? `${r.week}` : r.d) },
          { label: 'Joined', right: true, render: r => num(r.joined) },
          { label: 'Played', right: true, render: r => `${num(r.played)}${r.playedReal ? ` <small class="muted">(${num(r.playedReal)} real)</small>` : ''}` },
          { label: 'Depositors', right: true, render: r => num(r.depositors) },
          { label: 'Deposits', right: true, render: r => `${usd(r.deposits)}${r.depositCount ? ` <small class="muted">×${r.depositCount}</small>` : ''}` },
          { label: 'Withdrawers', right: true, render: r => num(r.withdrawers) },
          { label: 'Withdrawals', right: true, render: r => `${usd(r.withdrawals)}${r.withdrawalCount ? ` <small class="muted">×${r.withdrawalCount}</small>` : ''}` },
          { label: 'Net', right: true, render: r => `<span class="${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : 'muted'}">${usd(r.net)}</span>` },
          ...(first === 'week' ? [] : [{ label: 'First deposits', right: true, render: r => num(r.firstDeposits) }]),
        ];
        const drawTable = () => {
          $('#tt').textContent = by === 'week' ? 'Week by week' : 'Day by day';
          $('#tbl').innerHTML = table(cols(by), by === 'week' ? d.weekly : d.daily);
          $('#csv').href = `/admin-api/reports/summary.csv?${q}&by=${by}`;
          b.querySelectorAll('[data-by]').forEach(x => x.classList.toggle('on', x.dataset.by === by));
        };
        drawTable();
        b.querySelector('.seg').onclick = e => { const x = e.target.closest('[data-by]'); if (x) { by = x.dataset.by; drawTable(); } };
        $('#send').onclick = e => busy(e.currentTarget, async () => {
          const r = await api('/reports/weekly/send', {});
          toast(r.sent ? `Report for the week of ${r.week} sent to ${r.sent} of ${r.to} admins` : 'No admin could be reached in Telegram', r.sent ? 'ok' : 'bad');
        });
      }, skeleton(8, 22)),

      // ---------- per payment method ----------
      payments: () => section(box, async b => {
        const d = await api(`/reports/payments?${q}`);
        const dep = d.deposits, wd = d.withdrawals;
        const sum = (xs, k) => xs.reduce((s, x) => s + (x[k] ?? 0), 0);
        b.innerHTML = `<div class="grid g4" style="margin-bottom:14px">
            <div class="card kpi"><span class="label">Deposited</span><span class="value">${usd(sum(dep, 'total'))}</span><small class="muted">${num(sum(dep, 'paid'))} paid of ${num(sum(dep, 'orders'))} orders</small></div>
            <div class="card kpi"><span class="label">Withdrawn</span><span class="value">${usd(sum(wd, 'total'))}</span><small class="muted">${num(sum(wd, 'sent'))} paid out · ${usd(sum(wd, 'fees'))} fees</small></div>
            <div class="card kpi"><span class="label">Withdrawals waiting</span><span class="value">${usd(sum(wd, 'openTotal'))}</span><small class="muted">${num(sum(wd, 'open'))} requests not finished</small></div>
            <div class="card kpi"><span class="label">Withdrawals refused or cancelled</span><span class="value">${num(sum(wd, 'refused'))}</span></div></div>
          <div class="grid g2" style="margin-bottom:14px">
            <div class="card"><h2>Deposits by payment method</h2><p class="sub">Deposit orders opened in this period</p>
              ${dep.length ? `<div style="margin:12px 0">${hbars(dep.map((x, i) => ({ label: x.label, value: x.total, note: `${num(x.paid)} paid`, color: COLORS[i] })), usd)}</div>` + table([
                { label: 'Method', render: r => esc(r.label) },
                { label: 'Orders', right: true, render: r => num(r.orders) },
                { label: 'Paid', right: true, render: r => `${num(r.paid)} <small class="muted">${pct(r.paidRate, 0)}</small>` },
                { label: 'Players', right: true, render: r => num(r.users) },
                { label: 'Total', right: true, render: r => usd(r.total) },
                { label: 'Average', right: true, render: r => usd(r.average) },
                { label: 'Largest', right: true, render: r => usd(r.biggest) },
                { label: 'Time to pay', right: true, render: r => (r.medianMinutes == null ? '—' : `${Math.round(r.medianMinutes)} min`) },
              ], dep) : empty('No deposit orders in this period')}</div>
            <div class="card"><h2>Withdrawals by payment method</h2><p class="sub">Withdrawal requests made in this period</p>
              ${wd.length ? `<div style="margin:12px 0">${hbars(wd.map((x, i) => ({ label: x.label, value: x.total, note: `${num(x.sent)} paid out`, color: COLORS[(i + 3) % COLORS.length] })), usd)}</div>` + table([
                { label: 'Method', render: r => esc(r.label) },
                { label: 'Requests', right: true, render: r => num(r.requests) },
                { label: 'Paid out', right: true, render: r => num(r.sent) },
                { label: 'Players', right: true, render: r => num(r.users) },
                { label: 'Total', right: true, render: r => usd(r.total) },
                { label: 'Fees', right: true, render: r => usd(r.fees) },
                { label: 'Average', right: true, render: r => usd(r.average) },
                { label: 'Waiting', right: true, render: r => (r.open ? `${num(r.open)} · ${usd(r.openTotal)}` : '0') },
                { label: 'Time to pay', right: true, render: r => (r.medianHours == null ? '—' : r.medianHours < 1 ? `${Math.round(r.medianHours * 60)} min` : `${r.medianHours.toFixed(1)} h`) },
              ], wd) : empty('No withdrawals in this period')}</div></div>
          <div class="grid g2">
            <div class="card"><h2>Latest deposit orders</h2>${table([
              { label: 'Player', render: r => who(r.user) }, { label: 'Method', render: r => esc(r.network) },
              { label: 'Amount', right: true, render: r => usd(r.amount) }, { label: 'Status', render: r => badge(r.status) }, { label: 'When', render: r => esc(dt(r.at)) },
            ], d.recentDeposits, { link: r => `#/users/${r.user.id}` })}</div>
            <div class="card"><h2>Latest withdrawals</h2>${table([
              { label: 'Player', render: r => who(r.user) }, { label: 'Method', render: r => esc(r.network) },
              { label: 'Amount', right: true, render: r => `${usd(r.amount)}${r.fee ? ` <small class="muted">fee ${usd(r.fee)}</small>` : ''}` },
              { label: 'Status', render: r => badge(r.status) }, { label: 'When', render: r => esc(dt(r.at)) },
            ], d.recentWithdrawals, { link: r => `#/users/${r.user.id}` })}</div></div>`;
        rowLinks(b);
      }, skeleton(8, 22)),

      // ---------- player behaviour ----------
      players: () => section(box, async b => {
        const sort = query.get('sort') || 'rounds';
        const d = await api(`/reports/players?${q}&sort=${encodeURIComponent(sort)}`);
        const L = d.lifetime;
        b.innerHTML = `<div class="grid g4" style="margin-bottom:14px">
            <div class="card kpi"><span class="label">Players who played</span><span class="value">${num(d.players)}</span><small class="muted">${num(d.rounds)} rounds in this period</small></div>
            <div class="card kpi"><span class="label">Rounds per player (average)</span><span class="value">${d.avgRounds == null ? '—' : d.avgRounds.toFixed(1)}</span><small class="muted">Median ${d.medianRounds == null ? '—' : num(d.medianRounds)}${d.avgRealRounds ? ` · real-money players ${d.avgRealRounds.toFixed(1)}` : ''}</small></div>
            <div class="card kpi"><span class="label">Days played per player</span><span class="value">${d.avgDays == null ? '—' : d.avgDays.toFixed(1)}</span><small class="muted">Average, in this period</small></div>
            <div class="card kpi"><span class="label">Time active in the bot</span><span class="value">${days(L.avgDays)}</span><small class="muted">Average first-to-last activity · median ${days(L.medianDays)}</small></div></div>
          <div class="grid g2" style="margin-bottom:14px">
            <div class="card"><h2>How many rounds players play</h2><p class="sub">Players who played in this period, by their number of rounds</p><div style="margin-top:12px">${hbars(d.buckets.map((x, i) => ({ ...x, color: COLORS[i] })))}</div></div>
            <div class="card"><h2>How long players stay</h2><p class="sub">Everyone who has ever been active, all time</p><dl class="dl" style="margin-top:12px">
              <dt>Players ever active</dt><dd>${num(L.users)}</dd>
              <dt>Active on one day only (left within 24 h)</dt><dd>${num(L.oneDay)} <small class="muted">${L.users ? pct((L.oneDay / L.users) * 100, 0) : ''}</small></dd>
              <dt>Active in the last 7 days</dt><dd>${num(L.activeWeek)}</dd>
              <dt>Average time active</dt><dd>${days(L.avgDays)}</dd><dt>Median time active</dt><dd>${days(L.medianDays)}</dd></dl></div></div>
          <div class="card"><div class="card-head"><div><h2>Players in this period</h2><p>Top 50. "Time active" is from their first to their last activity in the bot, all time.</p></div>
            <label class="field" style="min-width:180px"><span>Sort by</span><select class="in" id="ps">
              ${[['rounds', 'Most rounds'], ['days', 'Most days played'], ['deposited', 'Most deposited'], ['lifetime', 'Longest time active'], ['last', 'Most recently active']]
                .map(([k, v]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
            ${table([
              { label: 'Player', render: r => who(r) },
              { label: 'Rounds', right: true, render: r => `${num(r.rounds)}${r.realRounds ? ` <small class="muted">(${num(r.realRounds)} real)</small>` : ''}` },
              { label: 'Days played', right: true, render: r => num(r.days) },
              { label: 'Joined', render: r => esc(date(r.joined)) },
              { label: 'Last active', render: r => esc(dt(r.last)) },
              { label: 'Time active', right: true, render: r => days(r.lifetimeDays) },
              { label: 'Deposited', right: true, render: r => usd(r.deposited) },
              { label: 'Withdrawn', right: true, render: r => usd(r.withdrawn) },
            ], d.top, { link: r => `#/users/${r.id}` })}</div>`;
        rowLinks(b);
        $('#ps').onchange = e => { location.hash = `#/reports?tab=players&sort=${e.target.value}`; };
      }, skeleton(8, 22)),
    })[tab]();
  },
};
