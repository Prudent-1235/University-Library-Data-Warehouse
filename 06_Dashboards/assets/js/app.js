/* =====================================================================
   Library Analytics - dashboard logic
   Data: window.DW (data/dw_data.js, written by build_dashboard.py)
   Facts (one array per row, keys are indexes into the dimension lists):
     L  book loans      [day, dept, userType, book, studentKey, loanDays(-1 = open), returned, overdue]
     G  digital usage   [day, dept, userType, resource, studentKey, downloads]
     R  room bookings   [day, slot, room, dept, userType, purpose, hours]
   day = days since 1 Jan 2024.
   Every card declares which OLAP filters it follows (CARDS.reacts); the
   same table drives the little filter icons on each card and the
   "what moves together" matrix on the OLAP guide page.
   ===================================================================== */
(() => {
'use strict';
const D = window.DW;
if (!D) { document.body.innerHTML = '<div class="p-5"><h3>No data</h3><p>Run <code>python 06_Dashboards\\build_dashboard.py</code> first.</p></div>'; return; }

/* ------------------------------------------------------------------ constants */
const C = { books: '#4f6bed', digital: '#f08a3e', rooms: '#13a98a', c4: '#e3a008', text: '#1f2937', muted: '#6b7280', grid: '#eef0f5', axis: '#d5dae5', primary: '#4f6bed' };
const SVC = [
  { k: 'L', name: 'Book loans', short: 'Books', color: C.books, icon: 'bi-book' },
  { k: 'G', name: 'Digital downloads', short: 'Digital', color: C.digital, icon: 'bi-cloud-arrow-down' },
  { k: 'R', name: 'Room bookings', short: 'Rooms', color: C.rooms, icon: 'bi-door-open' }];
const SV = Object.fromEntries(SVC.map(s => [s.k, s]));
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BASE = Date.UTC(2024, 0, 1), DAY = 864e5;
const GROUP_PURPOSES = new Set(['Group Project', 'Meeting', 'Presentation Practice', 'Tutoring']);
const COL = { L: [0, 1, 2], G: [0, 1, 2], R: [0, 3, 4] };          // [day, dept, userType] positions per fact
const UT_SHORT = ['Walk-in', 'Undergraduate', 'Graduate', 'Faculty', 'Staff'];
const RES_COLORS = { 'E-book': C.books, 'Journal': C.digital, 'Article': C.rooms, 'Database': C.c4 };

/* ------------------------------------------------------------------ date dimension (built once) */
let minD = Infinity, maxD = -Infinity;
for (const F of ['L', 'G', 'R']) for (const r of D[F]) { if (r[0] < minD) minD = r[0]; if (r[0] > maxD) maxD = r[0]; }
minD = Math.min(minD, 0);
const OFF = -minD, DI = [];
for (let d = minD; d <= maxD + 7; d++) {
  const t = new Date(BASE + d * DAY), y = t.getUTCFullYear(), m = t.getUTCMonth(), dow = (t.getUTCDay() + 6) % 7 + 1;
  DI[d + OFF] = { y, m, mi: (y - 2024) * 12 + m, q: Math.floor(m / 3) + 1, dow, wk: d - (dow - 1), iso: t.toISOString().slice(0, 10), dd: t.getUTCDate() };
}
const di = d => DI[d + OFF];
const monthStart = mi => (Date.UTC(2024 + Math.floor(mi / 12), mi % 12, 1) - BASE) / DAY;
const monthLabel = mi => `${MN[mi % 12]} ${2024 + Math.floor(mi / 12)}`;
const maxMi = di(maxD).mi;
const lastMi = F => D[F].reduce((a, r) => Math.max(a, di(r[0]).mi), 0);
const DEFAULT_TO = Math.min(lastMi('G'), lastMi('R'));               // last month that has all three services
const ASOF = D.L.reduce((a, r) => Math.max(a, r[0]), 0);              // latest loan date in the data

/* ------------------------------------------------------------------ helpers */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = v => (v == null || isNaN(v)) ? '-' : Math.round(v).toLocaleString('en-US');
const fmt1 = v => (v == null || isNaN(v)) ? '-' : (Math.round(v * 10) / 10).toLocaleString('en-US');
const compact = v => Math.abs(v) >= 1000 ? (v / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1) + 'k' : String(v);
const pct = (a, b) => b ? (a - b) / b * 100 : null;
const deptName = i => D.depts[i][1];
const deptCode = i => D.depts[i][0];

/* ------------------------------------------------------------------ state */
const S = { from: 0, to: DEFAULT_TO, gran: 'month', dept: -1, ut: new Set(D.utypes.map((_, i) => i)), svc: new Set(['L', 'G', 'R']),
            page: 'exec', trendMode: 'count', pivRows: 'dept', pivCols: 'svc' };
let USER = null;
const charts = {};

/* ------------------------------------------------------------------ the OLAP filter map: which card follows which filter, and why not */
const FILTERS = [
  { k: 'time', name: 'Time', icon: 'bi-calendar3', op: 'SLICE' },
  { k: 'gran', name: 'Detail level', icon: 'bi-layers', op: 'DRILL / ROLL' },
  { k: 'dept', name: 'Department', icon: 'bi-building', op: 'DICE' },
  { k: 'ut', name: 'User type', icon: 'bi-people', op: 'DICE' },
  { k: 'svc', name: 'Service', icon: 'bi-grid', op: 'SLICE' }];
const NO_AXIS = 'Shows totals for the whole period, it has no time axis';
const CARDS = {
  kpi:      { page: 'exec', title: 'Key figures', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 1 } },
  trend:    { page: 'exec', title: 'Monthly usage: books vs digital vs rooms', q: 'Q1', reacts: { time: 1, gran: 1, dept: 1, ut: 1, svc: 1 } },
  resmix:   { page: 'exec', title: 'Digital downloads by resource type', q: 'Q4', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Digital resources only' } },
  rank:     { page: 'exec', title: 'Which departments use the library most?', q: 'Q2', reacts: { time: 1, gran: NO_AXIS, dept: 'Ranks every department; your choice is highlighted, not filtered out', ut: 1, svc: 1 } },
  yoy:      { page: 'exec', title: 'Are digital resources replacing books?', q: 'Q14', reacts: { time: 'Compares each month of 2025 with the same month of 2024, so it needs both years', gran: 'Always month by month (same month, two years)', dept: 1, ut: 1, svc: 1 } },
  dkpi:     { page: 'dept', title: 'Department key figures', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 1 } },
  dtrend:   { page: 'dept', title: 'Books / digital / rooms over time', q: 'Q1', reacts: { time: 1, gran: 1, dept: 1, ut: 1, svc: 1 } },
  pivot:    { page: 'dept', title: 'Pivot table', q: 'Q10', reacts: { time: 1, gran: 'Choose Quarter as the column dimension instead', dept: 1, ut: 1, svc: 1 } },
  ugpg:     { page: 'dept', title: 'Undergraduate vs graduate students', q: 'Q15', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 'It compares the user types itself', svc: 1 } },
  duration: { page: 'dept', title: 'Average loan duration by book category', q: 'Q5', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Book loans only' } },
  topbooks: { page: 'dept', title: 'Top 10 borrowed books', q: 'Q4', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Book loans only' } },
  topjour:  { page: 'dept', title: 'Top 10 downloaded journals', q: 'Q4', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Digital journals only' } },
  heat:     { page: 'ops', title: 'Busiest times for study rooms', q: 'Q3', reacts: { time: 1, gran: 'Always weekday × time slot', dept: 1, ut: 1, svc: 'Room bookings only' } },
  daypart:  { page: 'ops', title: 'Bookings by time of day', q: 'Q3', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Room bookings only' } },
  roomtime: { page: 'ops', title: 'Room bookings over time', q: 'Q7', reacts: { time: 1, gran: 1, dept: 1, ut: 1, svc: 'Room bookings only' } },
  rooms:    { page: 'ops', title: 'Which study rooms are most popular, and why?', q: 'Q16', reacts: { time: 1, gran: NO_AXIS, dept: 1, ut: 1, svc: 'Room bookings only' } },
  overdue:  { page: 'ops', title: 'Books kept over 21 days', reacts: { time: 'Lists loans that are still open on the latest data date', gran: NO_AXIS, dept: 1, ut: 1, svc: 'Book loans only' } },
  anom:     { page: 'ops', title: 'Unusual days: was a day normal?', q: 'Q13', reacts: { time: 1, gran: 'One row per unusual day', dept: 'Computed in SQL for the whole library (Q13)', ut: 'Computed in SQL for the whole library (Q13)', svc: 'Book loans only' } }};

/* ------------------------------------------------------------------ filtering (the cube) */
function rows(F, ign = {}, period = null) {
  const [cd, cdep, cut] = COL[F], [f, t] = period || [S.from, S.to], out = [];
  for (const r of D[F]) {
    if (!ign.time) { const mi = di(r[cd]).mi; if (mi < f || mi > t) continue; }
    if (!ign.dept && S.dept >= 0 && r[cdep] !== S.dept) continue;
    if (!ign.ut && !S.ut.has(r[cut])) continue;
    out.push(r);
  }
  return out;
}
const measure = (F, rs) => F === 'G' ? rs.reduce((a, r) => a + r[5], 0) : rs.length;   // downloads are summed, loans and bookings counted
const svcOn = k => S.svc.has(k);
const prevPeriod = () => { const n = S.to - S.from + 1; return S.from - n >= 0 ? [S.from - n, S.from - 1] : null; };

/* time buckets for the selected detail level (drill-down / roll-up) */
function buckets() {
  const start = monthStart(S.from), end = monthStart(S.to + 1) - 1, keys = [], idx = new Map();
  const key = d => { const x = di(d); return S.gran === 'year' ? x.y : S.gran === 'quarter' ? x.y * 4 + x.q : S.gran === 'month' ? x.mi : S.gran === 'week' ? x.wk : d; };
  const label = d => { const x = di(d); return S.gran === 'year' ? String(x.y) : S.gran === 'quarter' ? `${x.y} Q${x.q}` : S.gran === 'month' ? `${MN[x.m]} ${String(x.y).slice(2)}` :
                        S.gran === 'week' ? (() => { const w = di(x.wk); return `${w.dd} ${MN[w.m]} ${String(w.y).slice(2)}`; })() : x.iso; };
  const labels = [];
  for (let d = start; d <= end; d++) { const k = key(d); if (!idx.has(k)) { idx.set(k, keys.length); keys.push(k); labels.push(label(d)); } }
  return { labels, at: d => idx.get(key(d)) };
}
const GRAN_NAME = { year: 'year', quarter: 'quarter', month: 'month', week: 'week', day: 'day' };

/* ------------------------------------------------------------------ chart helpers */
function base(extra = {}) {
  return Object.assign({
    animationDuration: 400,
    textStyle: { fontFamily: 'Segoe UI, system-ui, -apple-system, Roboto, sans-serif', color: C.text },
    grid: { left: 10, right: 24, top: 36, bottom: 6, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, borderColor: '#e6e9f2', textStyle: { color: C.text, fontSize: 12 }, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(79,107,237,.06)' } } },
    legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 14, textStyle: { color: C.muted, fontSize: 12 } }
  }, extra);
}
const catAxis = (data, extra = {}) => Object.assign({ type: 'category', data, axisLine: { lineStyle: { color: C.axis } }, axisTick: { show: false },
  axisLabel: { color: C.muted, fontSize: 11, hideOverlap: true } }, extra);
const valAxis = (extra = {}) => Object.assign({ type: 'value', splitLine: { lineStyle: { color: C.grid } }, axisLabel: { color: C.muted, fontSize: 11, formatter: compact } }, extra);
const zoomIf = n => n > 40 ? { dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 4, borderColor: 'transparent', backgroundColor: '#f4f6fb', fillerColor: 'rgba(79,107,237,.15)', handleSize: 14, showDetail: false }] } : {};

function draw(id, option) {
  const el = document.getElementById(id); if (!el) return;
  if (charts[id]) charts[id].dispose();
  const ch = echarts.init(el, null, { renderer: 'canvas' });
  ch.setOption(option);
  charts[id] = ch;
  if (!el._ro) { el._ro = new ResizeObserver(() => charts[id] && charts[id].resize()); el._ro.observe(el); }
}
function disposeAll() { for (const k in charts) { charts[k].dispose(); delete charts[k]; } }

/* ------------------------------------------------------------------ card building blocks */
function reactsIcons(id) {
  const r = CARDS[id].reacts;
  const yes = FILTERS.filter(f => r[f.k] === 1).map(f => f.name), no = FILTERS.filter(f => r[f.k] !== 1).map(f => `${f.name}: ${r[f.k]}`);
  const tip = `Follows: ${yes.join(', ') || 'none'}` + (no.length ? ` | Ignores: ${no.join(' · ')}` : '');
  return `<div class="reacts" data-bs-toggle="tooltip" data-bs-placement="left" data-bs-title="${esc(tip)}">` +
         FILTERS.map(f => `<i class="bi ${f.icon} ${r[f.k] === 1 ? 'y' : ''}"></i>`).join('') + '</div>';
}
function card(id, { sub = '', body = '', foot = '', tools = '', title = null } = {}) {
  const c = CARDS[id];
  return `<div class="vcard" id="card-${id}">
    <div class="vcard-h"><div class="t"><h3>${c.q ? `<span class="qtag">${c.q}</span>` : ''}${esc(title || c.title)}</h3>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${tools}${reactsIcons(id)}</div>
    <div class="vcard-b">${body}</div>
    ${foot ? `<div class="vcard-f"><i class="bi bi-lightbulb-fill"></i><div>${foot}</div></div>` : ''}</div>`;
}
const chartDiv = (id, cls = '') => `<div id="${id}" class="chart ${cls}"></div>`;
const empty = msg => `<div class="empty"><div><i class="bi bi-funnel fs-3 d-block mb-2"></i>${msg}</div></div>`;
function kpi(icon, color, label, value, delta, off = false) {
  return `<div class="kpi ${off ? 'off' : ''}"><div class="ic" style="background:${color}1f;color:${color}"><i class="bi ${icon}"></i></div>
    <div><div class="lbl">${label}</div><div class="val">${value}</div><div class="delta">${delta}</div></div></div>`;
}
function deltaText(cur, prev, label, lowerIsBetter = false) {
  if (cur == null) return '<span class="text-secondary">no data for this selection</span>';
  const p = pct(cur, prev);
  if (p == null || !isFinite(p)) return `<span class="text-secondary">no earlier ${label}</span>`;
  const good = lowerIsBetter ? p <= 0 : p >= 0;
  return `<span class="${good ? 'up' : 'down'}"><i class="bi bi-caret-${p >= 0 ? 'up' : 'down'}-fill"></i>${Math.abs(p).toFixed(0)}%</span> vs ${label}`;
}

/* ================================================================== EXECUTIVE */
function pageExec() {
  const P = $('#page-exec'), prev = prevPeriod();
  const cur = { L: rows('L'), G: rows('G'), R: rows('R') };
  const old = prev ? { L: rows('L', {}, prev), G: rows('G', {}, prev), R: rows('R', {}, prev) } : null;
  const plabel = 'previous period';
  const active = (set, src) => { for (const F of ['L', 'G', 'R']) if (svcOn(F)) for (const r of src[F]) { const s = F === 'R' ? null : r[4]; if (s > 0) set.add(s); } return set.size; };
  const avgDays = rs => { const v = rs.filter(r => r[6] === 1 && r[5] >= 0); return v.length ? v.reduce((a, r) => a + r[5], 0) / v.length : null; };
  const odPct = rs => rs.length ? rs.filter(r => r[7] === 1).length / rs.length * 100 : null;
  const k = {
    L: measure('L', cur.L), G: measure('G', cur.G), R: measure('R', cur.R), act: active(new Set(), cur), days: avgDays(cur.L), od: odPct(cur.L) };
  const o = old ? { L: measure('L', old.L), G: measure('G', old.G), R: measure('R', old.R), act: active(new Set(), old), days: avgDays(old.L), od: odPct(old.L) } : {};
  const dl = (a, b, low) => old ? deltaText(a, b, plabel, low) : '<span class="text-secondary">no earlier period</span>';
  const kpis = [
    kpi('bi-book', C.books, 'Book loans', fmt(k.L), dl(k.L, o.L), !svcOn('L')),
    kpi('bi-cloud-arrow-down', C.digital, 'Digital downloads', fmt(k.G), dl(k.G, o.G), !svcOn('G')),
    kpi('bi-door-open', C.rooms, 'Room bookings', fmt(k.R), dl(k.R, o.R), !svcOn('R')),
    kpi('bi-people', '#7a5af8', 'Active students', fmt(k.act), dl(k.act, o.act)),
    kpi('bi-hourglass-split', C.c4, 'Average loan', k.days == null ? '-' : fmt1(k.days) + ' days', dl(k.days, o.days, true), !svcOn('L')),
    kpi('bi-exclamation-triangle', '#d64550', 'Kept over 21 days', k.od == null ? '-' : fmt1(k.od) + '%', dl(k.od, o.od, true), !svcOn('L'))];

  const isHead = USER.role === 'dept_head';
  P.innerHTML = `
    <div class="page-intro"><span>Key figures for the Library Director: how much each service is used, by whom, and how it changes.</span>${lockNote()}</div>
    <div class="row g-3 mb-3">${kpis.map(h => `<div class="col-6 col-md-4">${h}</div>`).join('')}</div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-8">${card('trend', { sub: `Total use per ${GRAN_NAME[S.gran]}. Index = each service starts at 100, so growth is comparable.`, body: chartDiv('ch-trend', 'lg'), foot: '<span id="ins-trend"></span>',
        tools: `<div class="seg-mini me-1" id="trendMode"><button data-m="count" class="${S.trendMode === 'count' ? 'on' : ''}">Counts</button><button data-m="index" class="${S.trendMode === 'index' ? 'on' : ''}">Index</button></div>` })}</div>
      <div class="col-12 col-md-6 col-xl-4">${card('resmix', { sub: 'Share of all downloads', body: svcOn('G') ? chartDiv('ch-resmix', 'lg') : empty('Digital is switched off in the Service filter.'), foot: '<span id="ins-resmix"></span>' })}</div>
      <div class="col-12 col-md-6 col-xl-6">${card('rank', { sub: 'Average share of loans, downloads and bookings (%), so big and small services count equally', body: isHead ? empty('Hidden for department heads: it would show other departments.') : chartDiv('ch-rank', 'lg'), foot: isHead ? '' : '<span id="ins-rank"></span>' })}</div>
      <div class="col-12 col-xl-6">${card('yoy', { sub: 'Change in 2025 vs the same month of 2024 (%). Bars above zero = more use than a year before.', body: chartDiv('ch-yoy', 'lg'), foot: '<span id="ins-yoy"></span>' })}</div>
    </div>`;

  /* trend: the drill-down / roll-up chart */
  const B = buckets(), series = [];
  let totals = new Array(B.labels.length).fill(0);
  for (const s of SVC) {
    if (!svcOn(s.k)) continue;
    const v = new Array(B.labels.length).fill(0);
    for (const r of cur[s.k]) { const i = B.at(r[0]); if (i != null) v[i] += s.k === 'G' ? r[5] : 1; }
    totals = totals.map((t, i) => t + v[i]);
    const first = v.find(x => x > 0) || 1;
    series.push({ name: s.name, type: 'line', data: S.trendMode === 'index' ? v.map(x => Math.round(x / first * 100)) : v, smooth: .25, showSymbol: B.labels.length <= 30,
                  symbolSize: 5, lineStyle: { width: 2 }, itemStyle: { color: s.color }, emphasis: { focus: 'series' } });
  }
  const zoom = zoomIf(B.labels.length);
  draw('ch-trend', base({ ...zoom, grid: { left: 10, right: 24, top: 36, bottom: zoom.dataZoom ? 30 : 6, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, valueFormatter: v => fmt(v) }, xAxis: catAxis(B.labels, { boundaryGap: false }), yAxis: valAxis(), series }));
  if (totals.length) {
    const mx = totals.indexOf(Math.max(...totals)), mn = totals.indexOf(Math.min(...totals));
    $('#ins-trend').innerHTML = `Busiest ${GRAN_NAME[S.gran]}: <b>${esc(B.labels[mx])}</b> (${fmt(totals[mx])} uses). Quietest: <b>${esc(B.labels[mn])}</b> (${fmt(totals[mn])}). Use dips in June–August and December follow the academic calendar.`;
  }

  /* resource mix */
  if (svcOn('G')) {
    const by = {};
    for (const r of cur.G) { const t = D.res[r[3]][1]; by[t] = (by[t] || 0) + r[5]; }
    const data = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([n, v]) => ({ name: n, value: v, itemStyle: { color: RES_COLORS[n] || C.c4 } }));
    const tot = data.reduce((a, x) => a + x.value, 0);
    const narrow = $('#ch-resmix').clientWidth < 440, share = Object.fromEntries(data.map(x => [x.name, tot ? Math.round(x.value / tot * 100) : 0]));
    draw('ch-resmix', base({ tooltip: { trigger: 'item', confine: true, valueFormatter: v => fmt(v) },
      legend: { bottom: 0, left: 'center', icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: C.muted }, formatter: n => narrow ? `${n} ${share[n]}%` : n },
      series: [{ type: 'pie', radius: ['44%', '66%'], center: ['50%', '46%'], itemStyle: { borderColor: '#fff', borderWidth: 2 }, avoidLabelOverlap: true, minAngle: 4,
        label: { show: !narrow, formatter: p => `${p.name}\n${p.percent.toFixed(0)}%`, color: C.text, fontSize: 12, alignTo: 'edge', edgeDistance: 6, minMargin: 4, lineHeight: 15 },
        labelLine: { length: 10, length2: 0, maxSurfaceAngle: 80 }, data }] }));
    $('#ins-resmix').innerHTML = tot ? `<b>${esc(data[0].name)}</b> make up ${(data[0].value / tot * 100).toFixed(0)}% of ${fmt(tot)} downloads.` : 'No downloads for this selection.';
  }

  /* department ranking (ignores the department filter on purpose: it highlights) */
  if (!isHead) {
    const tot = {}, per = D.depts.map(() => ({ L: 0, G: 0, R: 0 }));
    for (const F of ['L', 'G', 'R']) { if (!svcOn(F)) continue; const rs = rows(F, { dept: true }); tot[F] = measure(F, rs); for (const r of rs) per[r[COL[F][1]]][F] += F === 'G' ? r[5] : 1; }
    const on = ['L', 'G', 'R'].filter(svcOn);
    const list = D.depts.map((d, i) => ({ i, name: d[1], share: on.length ? on.reduce((a, F) => a + (tot[F] ? per[i][F] / tot[F] : 0), 0) / on.length * 100 : 0 }))
      .filter(x => deptCode(x.i) !== 'UNK').sort((a, b) => a.share - b.share);
    draw('ch-rank', base({ legend: { show: false }, grid: { left: 12, right: 40, top: 8, bottom: 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: v => v + '%' },
      xAxis: valAxis({ axisLabel: { color: C.muted, fontSize: 11, formatter: '{value}%' } }), yAxis: catAxis(list.map(x => x.name), { axisLabel: { color: C.text, fontSize: 12, width: 175, overflow: 'truncate' } }),
      series: [{ type: 'bar', barMaxWidth: 20, data: list.map(x => ({ value: +x.share.toFixed(1), itemStyle: { color: S.dept < 0 || S.dept === x.i ? C.primary : '#c9d1f7', borderRadius: [0, 4, 4, 0] } })),
        label: { show: true, position: 'right', color: C.muted, fontSize: 11, formatter: '{c}%' } }] }));
    const top = list[list.length - 1], low = list[0];
    $('#ins-rank').innerHTML = `<b>${esc(top.name)}</b> leads with ${top.share.toFixed(1)}% average share; <b>${esc(low.name)}</b> is lowest at ${low.share.toFixed(1)}%.` + (S.dept >= 0 ? ` Your selection, ${esc(deptName(S.dept))}, is highlighted.` : '');
  }

  /* year over year (ignores the time filter on purpose) */
  const months = []; for (let m = 0; m < 12; m++) if (monthStart(12 + m + 1) - 1 <= maxD && lastMi('G') >= 12 + m) months.push(m);
  const ys = [];
  const yoyStats = [];
  for (const s of SVC) {
    if (!svcOn(s.k)) continue;
    const a = new Array(24).fill(0);
    for (const r of rows(s.k, { time: true })) { const mi = di(r[0]).mi; if (mi < 24) a[mi] += s.k === 'G' ? r[5] : 1; }
    const vals = months.map(m => { const p = pct(a[12 + m], a[m]); return p == null ? null : +p.toFixed(1); });
    yoyStats.push({ s, up: vals.filter(v => v > 0).length, n: vals.filter(v => v != null).length });
    ys.push({ name: s.name, type: 'bar', barMaxWidth: 14, barGap: '15%', itemStyle: { color: s.color }, data: vals.map(v => ({ value: v, itemStyle: { color: s.color, borderRadius: v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } })) });
  }
  draw('ch-yoy', base({ tooltip: { trigger: 'axis', confine: true, valueFormatter: v => v == null ? '-' : (v > 0 ? '+' : '') + v + '%' }, xAxis: catAxis(months.map(m => MN[m])),
    yAxis: valAxis({ axisLabel: { color: C.muted, fontSize: 11, formatter: '{value}%' } }), series: ys }));
  $('#ins-yoy').innerHTML = yoyStats.map(x => `<b>${x.s.short}</b>: higher than a year before in ${x.up} of ${x.n} months`).join(' · ') || 'Select at least one service.';
}

/* ================================================================== DEPARTMENT */
function pageDept() {
  const P = $('#page-dept'), isHead = USER.role === 'dept_head';
  const subject = S.dept >= 0 ? deptName(S.dept) : 'All departments';
  const cur = { L: rows('L'), G: rows('G'), R: rows('R') };
  /* comparison: average department (same filters, every real department) - heads compare with their own previous period */
  let cmp = null, cmpLabel = '';
  if (S.dept >= 0 && !isHead) {
    const n = D.depts.filter(d => d[0] !== 'UNK').length;
    cmp = {}; for (const F of ['L', 'G', 'R']) cmp[F] = measure(F, rows(F, { dept: true }).filter(r => deptCode(r[COL[F][1]]) !== 'UNK')) / n;
    const lr = rows('L', { dept: true }).filter(r => r[6] === 1 && r[5] >= 0); cmp.days = lr.length ? lr.reduce((a, r) => a + r[5], 0) / lr.length : null;
    cmpLabel = 'average department';
  } else if (prevPeriod()) {
    const pp = prevPeriod(); cmp = {}; for (const F of ['L', 'G', 'R']) cmp[F] = measure(F, rows(F, {}, pp));
    const lr = rows('L', {}, pp).filter(r => r[6] === 1 && r[5] >= 0); cmp.days = lr.length ? lr.reduce((a, r) => a + r[5], 0) / lr.length : null;
    cmpLabel = 'previous period';
  }
  const ret = cur.L.filter(r => r[6] === 1 && r[5] >= 0), days = ret.length ? ret.reduce((a, r) => a + r[5], 0) / ret.length : null;
  const dl = (a, b, low) => cmp ? deltaText(a, b, cmpLabel, low) : '<span class="text-secondary">no earlier period</span>';
  const kp = [
    kpi('bi-book', C.books, 'Book loans', fmt(measure('L', cur.L)), dl(measure('L', cur.L), cmp && cmp.L), !svcOn('L')),
    kpi('bi-cloud-arrow-down', C.digital, 'Digital downloads', fmt(measure('G', cur.G)), dl(measure('G', cur.G), cmp && cmp.G), !svcOn('G')),
    kpi('bi-door-open', C.rooms, 'Room bookings', fmt(measure('R', cur.R)), dl(measure('R', cur.R), cmp && cmp.R), !svcOn('R')),
    kpi('bi-hourglass-split', C.c4, 'Average loan (Q5)', days == null ? '-' : fmt1(days) + ' days', dl(days, cmp && cmp.days, true), !svcOn('L'))];

  const rowOpts = isHead ? [['ut', 'User type'], ['year', 'Year']] : [['dept', 'Department'], ['ut', 'User type'], ['year', 'Year']];
  if (isHead && S.pivRows === 'dept') S.pivRows = 'ut';
  const colOpts = [['svc', 'Service'], ['res', 'Resource type (digital)'], ['quarter', 'Quarter']];

  P.innerHTML = `
    <div class="page-intro"><span>Library use for <b>${esc(subject)}</b>${!isHead && S.dept < 0 ? ' (pick a department in the filter bar to focus on one)' : ''}.</span>${lockNote()}</div>
    <div class="row g-3 mb-3">${kp.map(h => `<div class="col-6 col-xl-3">${h}</div>`).join('')}</div>
    <div class="row g-3 mb-3">${SVC.map(s => `<div class="col-12 col-lg-4">${card('dtrend', { title: `${s.name} per ${GRAN_NAME[S.gran]}`, sub: esc(subject),
        body: svcOn(s.k) ? chartDiv('ch-d' + s.k, 'sm') : empty(`${s.short} is switched off in the Service filter.`) })}</div>`).join('')}</div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-7">${card('pivot', { sub: 'Rotate the cube: pick what goes in the rows and in the columns. Darker cell = more use.',
        body: `<div class="pivot-ctl"><span class="op op-pivot">PIVOT</span> Rows <select id="pivRows" class="form-select form-select-sm">${rowOpts.map(([v, n]) => `<option value="${v}" ${S.pivRows === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
               Columns <select id="pivCols" class="form-select form-select-sm">${colOpts.map(([v, n]) => `<option value="${v}" ${S.pivCols === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div><div class="tbl-wrap" id="pivotTbl"></div>`,
        foot: '<span id="ins-pivot"></span>' })}</div>
      <div class="col-12 col-xl-5">${card('ugpg', { sub: 'Average per active student (so the bigger group does not win by size)', body: chartDiv('ch-ugpg', 'lg'), foot: '<span id="ins-ugpg"></span>' })}</div>
    </div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-md-6 col-xl-4">${card('duration', { sub: 'Returned books only, days', body: chartDiv('ch-dur'), foot: '<span id="ins-dur"></span>' })}</div>
      <div class="col-12 col-md-6 col-xl-4">${card('topbooks', { sub: 'Most borrowed ISBNs', body: '<div class="tbl-wrap" id="tblBooks"></div>' })}</div>
      <div class="col-12 col-xl-4">${card('topjour', { sub: 'Bulk downloads excluded', body: '<div class="tbl-wrap" id="tblJour"></div>' })}</div>
    </div>`;

  /* small multiples: one chart per service, each with its own scale (never two scales on one chart) */
  const B = buckets();
  for (const s of SVC) {
    if (!svcOn(s.k)) continue;
    const v = new Array(B.labels.length).fill(0);
    for (const r of cur[s.k]) { const i = B.at(r[0]); if (i != null) v[i] += s.k === 'G' ? r[5] : 1; }
    const z = zoomIf(B.labels.length);
    draw('ch-d' + s.k, base({ ...z, legend: { show: false }, grid: { left: 6, right: 12, top: 12, bottom: z.dataZoom ? 28 : 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: v => fmt(v) },
      xAxis: catAxis(B.labels, { boundaryGap: false }), yAxis: valAxis(), series: [{ name: s.name, type: 'line', data: v, smooth: .25, showSymbol: false, lineStyle: { width: 2, color: s.color }, itemStyle: { color: s.color },
        areaStyle: { color: s.color, opacity: .08 } }] }));
  }

  /* pivot */
  renderPivot();
  $('#pivRows').onchange = e => { S.pivRows = e.target.value; renderPivot(); };
  $('#pivCols').onchange = e => { S.pivCols = e.target.value; renderPivot(); };

  /* undergraduate vs graduate (ignores the user-type filter on purpose) */
  const lv = [1, 2], names = ['Undergraduate', 'Graduate'], metrics = [];
  for (const s of SVC) {
    if (!svcOn(s.k)) continue;
    const rs = rows(s.k, { ut: true }), [, , cut] = COL[s.k];
    const vals = lv.map(u => {
      const sub = rs.filter(r => r[cut] === u);
      const people = s.k === 'R' ? null : new Set(sub.map(r => r[4]).filter(x => x > 0)).size;
      return { total: measure(s.k, sub), people };
    });
    metrics.push({ s, vals });
  }
  const studentsByLevel = lv.map(u => { const set = new Set(); for (const m of metrics) if (m.s.k !== 'R') for (const r of rows(m.s.k, { ut: true })) if (r[2] === u && r[4] > 0) set.add(r[4]); return set.size || 1; });
  const cats = metrics.map(m => m.s.short);
  draw('ch-ugpg', base({ tooltip: { trigger: 'axis', confine: true, valueFormatter: v => fmt1(v) }, xAxis: catAxis(cats), yAxis: valAxis(),
    series: lv.map((u, j) => ({ name: names[j], type: 'bar', barMaxWidth: 34, itemStyle: { color: j ? '#7a5af8' : C.primary, borderRadius: [4, 4, 0, 0] },
      label: { show: true, position: 'top', color: C.muted, fontSize: 11, formatter: p => fmt1(p.value) },
      data: metrics.map(m => +(m.vals[j].total / studentsByLevel[j]).toFixed(1)) })) }));
  if (metrics.length) {
    const g = metrics.find(m => m.s.k === 'G') || metrics[0];
    const a = g.vals[0].total / studentsByLevel[0], b = g.vals[1].total / studentsByLevel[1];
    $('#ins-ugpg').innerHTML = `${g.s.short}: a graduate averages <b>${fmt1(b)}</b>, an undergraduate <b>${fmt1(a)}</b> per active student${Math.abs(a - b) / Math.max(a, b, 1) < .1 ? ', almost the same' : ''}.`;
  }

  /* loan duration by category */
  const byCat = {};
  for (const r of ret) { const c = D.books[r[3]][1]; (byCat[c] = byCat[c] || []).push(r[5]); }
  const dc = Object.entries(byCat).filter(([c]) => c !== 'Unknown').map(([c, a]) => [c, a.reduce((x, y) => x + y, 0) / a.length]).sort((a, b) => a[1] - b[1]);
  {
    draw('ch-dur', base({ legend: { show: false }, grid: { left: 6, right: 40, top: 8, bottom: 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: v => v + ' days' },
      xAxis: valAxis(), yAxis: catAxis(dc.map(x => x[0]), { axisLabel: { color: C.text, fontSize: 12, width: 130, overflow: 'truncate' } }),
      series: [{ type: 'bar', barMaxWidth: 18, itemStyle: { color: C.books, borderRadius: [0, 4, 4, 0] }, label: { show: true, position: 'right', color: C.muted, fontSize: 11 }, data: dc.map(x => +x[1].toFixed(1)) }] }));
    if (dc.length) $('#ins-dur').innerHTML = `<b>${esc(dc[dc.length - 1][0])}</b> are kept longest (${fmt1(dc[dc.length - 1][1])} days); <b>${esc(dc[0][0])}</b> shortest (${fmt1(dc[0][1])}).`;
  }

  /* top 10 tables */
  const cnt = {}; for (const r of cur.L) if (D.books[r[3]][0] !== '0000000000000') cnt[r[3]] = (cnt[r[3]] || 0) + 1;
  const tb = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 10);
  $('#tblBooks').innerHTML = tb.length ? `<table class="tbl fit"><colgroup><col style="width:34px"><col><col style="width:72px"></colgroup><thead><tr><th>#</th><th>Book (ISBN) · category</th><th class="n">Loans</th></tr></thead><tbody>${tb.map(([b, n], i) =>
    `<tr><td>${i + 1}</td><td class="wrap"><div class="ell">${esc(D.books[b][0])}</div><div class="ell tiny text-secondary">${esc(D.books[b][1])}</div></td><td class="n">${fmt(n)}</td></tr>`).join('')}</tbody></table>` : empty('No loans for this selection.');
  const jc = {}; for (const r of cur.G) if (D.res[r[3]][1] === 'Journal') jc[r[3]] = (jc[r[3]] || 0) + r[5];
  const tj = Object.entries(jc).sort((a, b) => b[1] - a[1]).slice(0, 10);
  $('#tblJour').innerHTML = tj.length ? `<table class="tbl fit"><colgroup><col style="width:34px"><col><col style="width:92px"></colgroup><thead><tr><th>#</th><th>Journal</th><th class="n">Downloads</th></tr></thead><tbody>${tj.map(([j, n], i) =>
    `<tr><td>${i + 1}</td><td class="wrap"><div class="clamp2" title="${esc(D.res[j][0])}">${esc(D.res[j][0])}</div></td><td class="n">${fmt(n)}</td></tr>`).join('')}</tbody></table>` : empty('No journal downloads for this selection.');
}

function renderPivot() {
  const isHead = USER.role === 'dept_head';
  const rowsBy = S.pivRows, colsBy = S.pivCols;
  const ign = { dept: rowsBy === 'dept' && !isHead };          // rows = department: show every department, highlight the chosen one
  let cols, cellOf;
  if (colsBy === 'svc') { cols = SVC.filter(s => svcOn(s.k)).map(s => s.short); }
  else if (colsBy === 'res') { cols = ['E-book', 'Journal', 'Article', 'Database']; }
  else { cols = ['Q1', 'Q2', 'Q3', 'Q4']; }
  const rowKey = (F, r) => rowsBy === 'dept' ? deptName(r[COL[F][1]]) : rowsBy === 'ut' ? UT_SHORT[r[COL[F][2]]] : String(di(r[0]).y);
  const grid = new Map(), add = (rk, ck, v) => { if (!grid.has(rk)) grid.set(rk, {}); const g = grid.get(rk); g[ck] = (g[ck] || 0) + v; };
  for (const s of SVC) {
    if (!svcOn(s.k)) continue;
    if (colsBy === 'res' && s.k !== 'G') continue;
    for (const r of rows(s.k, ign)) {
      const v = s.k === 'G' ? r[5] : 1;
      const ck = colsBy === 'svc' ? s.short : colsBy === 'res' ? D.res[r[3]][1] : 'Q' + di(r[0]).q;
      add(rowKey(s.k, r), ck, v);
    }
  }
  let rk = [...grid.keys()];
  if (rowsBy === 'dept') rk.sort((a, b) => (a.startsWith('Unknown') ? 1 : 0) - (b.startsWith('Unknown') ? 1 : 0) || a.localeCompare(b));
  else if (rowsBy === 'ut') rk.sort((a, b) => UT_SHORT.indexOf(a) - UT_SHORT.indexOf(b)); else rk.sort();
  let mx = 0; for (const k of rk) for (const c of cols) mx = Math.max(mx, grid.get(k)[c] || 0);
  const colTot = cols.map(c => rk.reduce((a, k) => a + (grid.get(k)[c] || 0), 0));
  const hl = rowsBy === 'dept' && S.dept >= 0 ? deptName(S.dept) : null;
  const shade = v => v ? `background: rgba(79,107,237,${(.06 + .5 * v / (mx || 1)).toFixed(3)})` : '';
  $('#pivotTbl').innerHTML = rk.length ? `<table class="tbl"><thead><tr><th>${esc({ dept: 'Department', ut: 'User type', year: 'Year' }[rowsBy])}</th>${cols.map(c => `<th class="n">${esc(c)}</th>`).join('')}<th class="n">Total</th></tr></thead>
    <tbody>${rk.map(k => { const g = grid.get(k), t = cols.reduce((a, c) => a + (g[c] || 0), 0);
      return `<tr class="${k === hl ? 'hl' : ''}"><td class="wrap">${esc(k)}</td>${cols.map(c => `<td class="n" style="${shade(g[c] || 0)}">${fmt(g[c] || 0)}</td>`).join('')}<td class="n"><b>${fmt(t)}</b></td></tr>`; }).join('')}</tbody>
    <tfoot><tr><td>Total</td>${colTot.map(v => `<td class="n">${fmt(v)}</td>`).join('')}<td class="n">${fmt(colTot.reduce((a, b) => a + b, 0))}</td></tr></tfoot></table>` : empty('Nothing for this selection.');
  const best = cols.length ? cols[colTot.indexOf(Math.max(...colTot))] : null;
  $('#ins-pivot').innerHTML = best ? `Same numbers, rotated: rows = <b>${esc({ dept: 'department', ut: 'user type', year: 'year' }[rowsBy])}</b>, columns = <b>${esc({ svc: 'service', res: 'resource type', quarter: 'quarter' }[colsBy])}</b>. Largest column: <b>${esc(best)}</b>.` +
    (colsBy === 'res' ? ' Resource types exist for digital downloads only.' : '') : '';
}

/* ================================================================== OPERATIONAL */
function pageOps() {
  const P = $('#page-ops');
  const R = rows('R'), L = rows('L', { time: true });
  P.innerHTML = `
    <div class="page-intro"><span>Day-to-day running: when rooms are busy, which rooms are wanted and why, and which loans need follow-up.</span>${lockNote()}</div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-7">${card('heat', { sub: 'Bookings by weekday and time slot. Darker = busier.', body: chartDiv('ch-heat', 'lg'), foot: '<span id="ins-heat"></span>' })}</div>
      <div class="col-12 col-xl-5">${card('daypart', { sub: 'Morning, afternoon and evening, including bookings with only a part of day', body: chartDiv('ch-daypart', 'lg'), foot: '<span id="ins-daypart"></span>' })}</div>
      <div class="col-12">${card('roomtime', { sub: `Room bookings per ${GRAN_NAME[S.gran]}: change "Detail level" to roll up (Day > Week > Month) or drill down.`, body: chartDiv('ch-roomtime'), foot: '<span id="ins-roomtime"></span>' })}</div>
      <div class="col-12 col-xl-6">${card('rooms', { sub: 'Bookings per room, split by what the room is used for', body: chartDiv('ch-rooms', 'lg'), foot: '<span id="ins-rooms"></span>' })}</div>
      <div class="col-12 col-xl-6">${card('overdue', { sub: `Still not returned on ${di(ASOF).iso}. Student IDs are masked.`, body: '<div class="tbl-wrap" id="tblOverdue"></div>', foot: '<span id="ins-overdue"></span>' })}</div>
      <div class="col-12">${card('anom', { sub: 'Book loans on each weekday compared with a normal day for that time of year. Days far outside the normal range are marked and listed.',
        body: `<div class="row g-3"><div class="col-12 col-lg-8">${chartDiv('ch-anom', 'lg')}</div>
               <div class="col-12 col-lg-4"><div class="how-box"><b><i class="bi bi-question-circle me-1"></i>How to read it</b><ol>
                 <li><b>Blue line</b>: book loans on each weekday (weekends left out, they are always quiet).</li>
                 <li><b>Shaded band</b>: the normal range. "Normal" = the average of the 20 weekdays before that day (about one month), plus or minus 2.5 times their usual spread.</li>
                 <li><b>Red dot</b> = far below normal (unusual drop); <b>green dot</b> = far above normal (unusual peak).</li>
                 <li>The table explains each marked day and its likely reason. Several red days in a row would point to a real problem, such as a closure or the loan system being down.</li></ol></div></div></div>
               <div class="tbl-wrap mt-3" id="tblAnom"></div>`, foot: '<span id="ins-anom"></span>' })}</div>
    </div>`;

  /* heat map */
  const slots = D.slots.map((s, i) => ({ i, label: s[0], h: s[1], part: s[2] })).filter(s => s.h != null).sort((a, b) => a.h - b.h);
  const sIdx = new Map(slots.map((s, j) => [s.i, j]));
  const cells = slots.map(() => new Array(7).fill(0));
  for (const r of R) { const j = sIdx.get(r[1]); if (j != null) cells[j][di(r[0]).dow - 1]++; }
  let mx = 0, mxAt = null, mn = Infinity, mnAt = null;
  const data = [];
  cells.forEach((row, j) => row.forEach((v, x) => { data.push([x, j, v]); if (v > mx) { mx = v; mxAt = [x, j]; } if (v < mn) { mn = v; mnAt = [x, j]; } }));
  draw('ch-heat', base({ legend: { show: false }, tooltip: { trigger: 'item', confine: true, formatter: p => `${DOW[p.value[0]]} ${esc(slots[p.value[1]].label)}<br><b>${fmt(p.value[2])}</b> bookings` },
    grid: { left: 6, right: 10, top: 8, bottom: 44, containLabel: true }, xAxis: catAxis(DOW, { splitArea: { show: false } }), yAxis: catAxis(slots.map(s => s.label), { inverse: true }),
    visualMap: { min: 0, max: mx || 1, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 140, itemWidth: 10, text: ['busy', 'quiet'], textStyle: { color: C.muted, fontSize: 11 },
      inRange: { color: ['#f1f3fe', '#b6c2fa', '#6f86f1', '#3a4fbf', '#24327a'] } },
    series: [{ type: 'heatmap', data: data.map(d => ({ value: d, label: { color: d[2] > mx * .55 ? '#fff' : C.text } })), label: { show: true, fontSize: 11 },
      itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 4 }, emphasis: { itemStyle: { borderColor: '#1f2937', borderWidth: 1 } } }] }));
  if (mxAt) $('#ins-heat').innerHTML = `Peak: <b>${DOW[mxAt[0]]} ${esc(slots[mxAt[1]].label)}</b> (${fmt(mx)} bookings). Quietest: <b>${DOW[mnAt[0]]} ${esc(slots[mnAt[1]].label)}</b> (${fmt(mn)}). Weekends and evenings have spare capacity.`;

  /* day part */
  const parts = ['Morning', 'Afternoon', 'Evening'], pc = [0, 0, 0];
  for (const r of R) { const k = parts.indexOf(D.slots[r[1]][2]); if (k >= 0) pc[k]++; }
  const ptot = pc.reduce((a, b) => a + b, 0);
  draw('ch-daypart', base({ legend: { show: false }, tooltip: { trigger: 'axis', confine: true, valueFormatter: v => fmt(v) }, xAxis: catAxis(parts), yAxis: valAxis(),
    series: [{ type: 'bar', barMaxWidth: 56, data: pc, itemStyle: { color: C.rooms, borderRadius: [6, 6, 0, 0] }, label: { show: true, position: 'top', color: C.muted, formatter: p => fmt(p.value) } }] }));
  if (ptot) { const k = pc.indexOf(Math.max(...pc)); $('#ins-daypart').innerHTML = `<b>${parts[k]}</b> takes ${(pc[k] / ptot * 100).toFixed(0)}% of bookings: the shift that needs the most staff.`; }

  /* bookings over time: roll-up / drill-down */
  const B = buckets(), v = new Array(B.labels.length).fill(0);
  for (const r of R) { const i = B.at(r[0]); if (i != null) v[i]++; }
  const z = zoomIf(B.labels.length);
  draw('ch-roomtime', base({ ...z, legend: { show: false }, grid: { left: 6, right: 16, top: 16, bottom: z.dataZoom ? 30 : 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: x => fmt(x) },
    xAxis: catAxis(B.labels), yAxis: valAxis(), series: [{ name: 'Room bookings', type: 'bar', barMaxWidth: 26, data: v, itemStyle: { color: C.rooms, borderRadius: [4, 4, 0, 0] } }] }));
  if (v.length) { const t = v.reduce((a, b) => a + b, 0); $('#ins-roomtime').innerHTML = `${fmt(t)} bookings in ${v.length} ${GRAN_NAME[S.gran]}${v.length > 1 ? 's' : ''}: the total stays the same at every detail level, only the split changes. Peak ${GRAN_NAME[S.gran]}: <b>${esc(B.labels[v.indexOf(Math.max(...v))])}</b>.`; }

  /* popular rooms and why */
  const rm = D.rooms.map((code, i) => ({ code, g: 0, s: 0, purp: {} }));
  for (const r of R) { const p = D.purposes[r[5]], x = rm[r[2]]; if (GROUP_PURPOSES.has(p)) x.g++; else x.s++; x.purp[p] = (x.purp[p] || 0) + 1; }
  const rl = rm.filter(x => x.g + x.s > 0).sort((a, b) => (a.g + a.s) - (b.g + b.s));
  draw('ch-rooms', base({ grid: { left: 6, right: 16, top: 32, bottom: 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: x => fmt(x) },
    xAxis: valAxis(), yAxis: catAxis(rl.map(x => x.code)),
    series: [{ name: 'Group work', type: 'bar', stack: 'r', barMaxWidth: 18, data: rl.map(x => x.g), itemStyle: { color: C.primary } },
             { name: 'Individual study / exams', type: 'bar', stack: 'r', barMaxWidth: 18, data: rl.map(x => x.s), itemStyle: { color: C.rooms, borderRadius: [0, 4, 4, 0] } }] }));
  if (rl.length) { const top = rl[rl.length - 1], main = Object.entries(top.purp).sort((a, b) => b[1] - a[1])[0];
    $('#ins-rooms').innerHTML = `<b>${esc(top.code)}</b> is the most booked (${fmt(top.g + top.s)}); mostly for <b>${esc(main[0])}</b>. Rooms used only for individual study suit quiet-study promotion.`; }

  /* overdue list (ignores time) */
  const od = L.filter(r => r[6] === 0 && r[7] === 1).map(r => ({ r, days: ASOF - r[0] })).sort((a, b) => b.days - a.days);
  const top = od.slice(0, 60);
  $('#tblOverdue').innerHTML = top.length ? `<table class="tbl fit"><colgroup><col><col><col style="width:62px"><col style="width:104px"></colgroup><thead><tr><th>Student · dept</th><th>Book · borrowed</th><th class="n">Days</th><th>Action</th></tr></thead><tbody>${top.map(({ r, days }) =>
    `<tr><td class="wrap"><div class="ell">${esc((D.students[r[4]] || ['-'])[0])}</div><div class="ell tiny text-secondary">${esc(deptName(r[1]))}</div></td>
     <td class="wrap"><div class="ell">${esc(D.books[r[3]][0])}</div><div class="ell tiny text-secondary">${di(r[0]).iso}</div></td><td class="n">${fmt(days)}</td>
     <td>${days > 60 ? '<span class="pill red"><i class="bi bi-exclamation-octagon"></i>Escalate</span>' : '<span class="pill amber"><i class="bi bi-envelope"></i>Remind</span>'}</td></tr>`).join('')}</tbody></table>` : empty('No overdue loans for this selection.');
  $('#ins-overdue').innerHTML = od.length ? `<b>${fmt(od.length)}</b> loans are past 21 days; ${fmt(od.filter(x => x.days > 60).length)} of them over 60 days (escalate).${od.length > 60 ? ' Showing the 60 oldest.' : ''}` : '';

  /* unusual days: same method as SQL Q13 (library-wide weekday loans vs the previous 20 weekdays, |z| > 2.5) */
  const A = anomalySeries();
  const inRange = A.days.filter(x => x.mi >= S.from && x.mi <= S.to);
  const marks = inRange.filter(x => x.flag);
  const za = zoomIf(inRange.length);
  draw('ch-anom', base({ ...za, grid: { left: 10, right: 20, top: 36, bottom: za.dataZoom ? 30 : 6, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, formatter: ps => { const x = inRange[ps[0].dataIndex];
      return `<b>${x.iso}</b> (${DOW[x.dow - 1]})<br>Loans: <b>${x.n}</b><br>Normal: ${x.exp == null ? '-' : fmt1(x.exp)} (range ${x.lo == null ? '-' : fmt1(Math.max(0, x.lo))} to ${x.hi == null ? '-' : fmt1(x.hi)})` +
             (x.flag ? `<br><b style="color:${x.flag === 'drop' ? '#d64550' : '#12925f'}">${x.flag === 'drop' ? 'Unusual drop' : 'Unusual peak'}</b>: ${esc(reasonFor(x))}` : ''); } },
    xAxis: catAxis(inRange.map(x => x.iso.slice(2)), { boundaryGap: false }), yAxis: valAxis(),
    series: [
      { name: 'Normal range', type: 'line', stack: 'band', data: inRange.map(x => x.lo == null ? null : Math.max(0, x.lo)), lineStyle: { opacity: 0 }, symbol: 'none', silent: true, tooltip: { show: false } },
      { name: 'Normal range', type: 'line', stack: 'band', data: inRange.map(x => x.hi == null ? null : x.hi - Math.max(0, x.lo)), lineStyle: { opacity: 0 }, symbol: 'none',
        itemStyle: { color: 'rgba(79,107,237,.30)' }, areaStyle: { color: 'rgba(79,107,237,.12)' }, silent: true },
      { name: 'Normal (average)', type: 'line', data: inRange.map(x => x.exp == null ? null : +x.exp.toFixed(1)), symbol: 'none', itemStyle: { color: '#8fa0ff' }, lineStyle: { width: 1, type: 'dashed', color: '#8fa0ff' } },
      { name: 'Book loans', type: 'line', data: inRange.map(x => x.n), symbol: 'none', lineStyle: { width: 1.5, color: '#3a4fbf' }, itemStyle: { color: '#3a4fbf' },
        markPoint: { symbol: 'circle', symbolSize: 11, label: { show: false }, data: marks.map(x => ({ coord: [inRange.indexOf(x), x.n], itemStyle: { color: x.flag === 'drop' ? '#d64550' : '#12925f', borderColor: '#fff', borderWidth: 2 } })) } }],
    legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: C.muted, fontSize: 12 }, data: ['Book loans', 'Normal (average)', 'Normal range'] } }));
  $('#tblAnom').innerHTML = marks.length ? `<table class="tbl fit"><colgroup><col style="width:120px"><col style="width:100px"><col style="width:70px"><col style="width:80px"><col style="width:90px"><col style="width:140px"><col></colgroup>
    <thead><tr><th>Date</th><th>Day</th><th class="n">Loans</th><th class="n">Normal</th><th class="n">Difference</th><th>Finding</th><th>Likely reason</th></tr></thead><tbody>${marks.slice().reverse().map(x =>
    `<tr><td>${x.iso}</td><td>${DOW[x.dow - 1]}</td><td class="n">${x.n}</td><td class="n">${fmt1(x.exp)}</td><td class="n ${x.n < x.exp ? 'neg' : 'pos'}">${x.n < x.exp ? '' : '+'}${fmt1(x.n - x.exp)}</td>
     <td>${x.flag === 'drop' ? '<span class="pill red"><i class="bi bi-arrow-down"></i>Unusual drop</span>' : '<span class="pill green"><i class="bi bi-arrow-up"></i>Unusual peak</span>'}</td><td class="wrap">${esc(reasonFor(x))}</td></tr>`).join('')}</tbody></table>`
    : empty('No unusual days in this period: every weekday stayed inside its normal range.');
  const drops = marks.filter(x => x.flag === 'drop').length;
  const ex = marks.slice().sort((a, b) => Math.abs(b.n - b.exp) - Math.abs(a.n - a.exp))[0];
  $('#ins-anom').innerHTML = marks.length ? `<b>${marks.length}</b> unusual weekdays in this period (${drops} drops, ${marks.length - drops} peaks). Biggest: on <b>${ex.iso}</b> there were ${ex.n} loans while a normal day had about ${fmt1(ex.exp)}. Likely reason: ${esc(reasonFor(ex).toLowerCase())}.` +
    '' : 'No unusual weekdays in the selected period.';
}

/* daily weekday loans for the whole library, with the normal level of the previous 20 weekdays */
let _anom = null;
function anomalySeries() {
  if (_anom) return _anom;
  const end = (Date.UTC(2025, 10, 30) - BASE) / DAY, cnt = new Map();
  for (const r of D.L) if (r[0] <= end) cnt.set(r[0], (cnt.get(r[0]) || 0) + 1);
  const days = [];
  for (let d = 0; d <= end; d++) { const x = di(d); if (x.dow <= 5) days.push({ d, iso: x.iso, dow: x.dow, mi: x.mi, m: x.m, dd: x.dd, n: cnt.get(d) || 0 }); }
  days.forEach((x, i) => {
    const w = days.slice(Math.max(0, i - 20), i).map(y => y.n);
    if (!w.length) return;
    const mean = w.reduce((a, b) => a + b, 0) / w.length, sd = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / w.length);
    x.exp = mean; x.lo = mean - 2.5 * sd; x.hi = mean + 2.5 * sd;
    if (x.d >= 31 && sd > 0 && Math.abs((x.n - mean) / sd) > 2.5) x.flag = x.n < mean ? 'drop' : 'peak';
  });
  return (_anom = { days });
}
/* a plain-language guess for why a day was unusual (calendar based) */
function reasonFor(x) {
  const md = (x.m + 1) * 100 + x.dd;
  if (x.flag === 'peak') {
    if (md >= 901 && md <= 915) return 'Start of semester 1: students return and borrow course books';
    if (md >= 106 && md <= 120) return 'Start of semester 2: new course books';
    if ((md >= 415 && md <= 531) || (md >= 1115 && md <= 1215)) return 'Exam period: more studying';
    return 'Unusually busy: maybe an assignment deadline or an event';
  }
  if (md >= 1215 || md <= 105) return 'Holiday break: the library is quiet or closed';
  if (md >= 601 && md <= 831) return 'Summer break / end of semester';
  if (x.n <= 2) return 'Almost no loans: check for a closure or the loan system being down';
  return 'Unusually quiet: maybe a public holiday or a closure';
}

/* ================================================================== HEALTH + AUDIT (admin only) */
const TBL_NAME = { fact_book_loan: 'Book loans (fact_book_loan)', fact_digital_usage: 'Digital usage (fact_digital_usage)', fact_room_booking: 'Room bookings (fact_room_booking)',
                   library_usage_fact: 'Summary fact (library_usage_fact)', dim_student: 'Students (dim_student)' };
const TBL_SHORT = { fact_book_loan: 'Book loan rows', fact_digital_usage: 'Digital usage rows', fact_room_booking: 'Room booking rows', library_usage_fact: 'Summary fact rows' };
let _alerts = null;
/* who caused a data-changing statement: the ETL (inside a batch's time window), a restore, or a person */
function stmtKind(c) {
  const H = D.health || {}, t = c[0].slice(0, 19);
  if (c[1] === 'etl_service' || (H.batches || []).some(b => b[7] && t >= b[3] && t <= b[7])) return 'etl';
  const restores = (H.audit || []).filter(r => r[2] === 'RESTORE').map(r => r[0]);
  if (restores.some(r => t <= r && (Date.parse(r.replace(' ', 'T')) - Date.parse(t.replace(' ', 'T'))) < 120000)) return 'restore';
  if (/^\s*(DELETE|DROP|TRUNCATE)/i.test(c[2]) && /fact_|dim_/i.test(c[2])) return 'manual';
  return 'admin';
}
function healthAlerts() {
  if (_alerts) return _alerts;
  const H = D.health || {}, out = [];
  const add = (lvl, icon, title, text) => out.push({ lvl, icon, title, text });
  if (!H.ok) { add('warning', 'bi-plug', 'Health data not available', 'The admin part of the export failed' + (H.error ? `: ${H.error}` : '') + '. Run build_dashboard.py again with XAMPP running.'); return (_alerts = { list: out, worst: 'warning' }); }
  const hist = H.history || [], cur = hist[hist.length - 1], prev = hist.length > 1 ? hist[hist.length - 2] : null;
  const fullSince = prev ? (H.batches || []).some(b => b[0] > prev.last_batch && b[1] === 'FULL') : false;
  const lastRestore = (H.audit || []).filter(r => r[2] === 'RESTORE').map(r => r[0]).sort().pop() || '';
  const restored = !!prev && lastRestore > prev.t;
  if (!prev) add('info', 'bi-flag', 'Baseline refresh', 'This is the first refresh being compared. From the next refresh on, any drop in rows is reported here.');
  if (prev) {
    for (const t of ['fact_book_loan', 'fact_digital_usage', 'fact_room_booking', 'dim_student']) {
      const dlt = cur.counts[t] - prev.counts[t];
      if (dlt < 0) {
        const depts = t === 'fact_book_loan' ? Object.keys(cur.by_dept).filter(k => cur.by_dept[k] < (prev.by_dept[k] || 0)).map(k => `${D.depts.find(d => d[0] === k)?.[1] || k} ${fmt(cur.by_dept[k] - prev.by_dept[k])}`) : [];
        if (fullSince) add('info', 'bi-arrow-repeat', `${TBL_NAME[t]}: ${fmt(dlt)} rows after a full ETL reload`, `A FULL load rebuilt the table since the last refresh (${prev.t}). Expected if the incremental delta has not been loaded again.`);
        else add('critical', 'bi-exclamation-octagon-fill', `Possible data loss: ${TBL_NAME[t]} ${fmt(dlt)} rows`,
                 `Rows disappeared since the last refresh (${prev.t}) without any ETL load.` + (depts.length ? ` Affected: ${depts.join(', ')}.` : '') + ' Check "Data-changing statements" below and restore from backup.');
      } else if (dlt > 0 && restored) add('success', 'bi-check-circle-fill', `Recovered: ${TBL_NAME[t]} +${fmt(dlt)} rows`, `A restore from backup ran since the last refresh (${prev.t}); the rows are back.`);
    }
  }
  for (const c of H.checks || []) if (!c.ok) add('critical', 'bi-x-octagon-fill', `Check failed: ${c.name}`, `${c.what}: detail ${fmt(c.detail)} vs summary ${fmt(c.summary)}. The tables no longer agree, which happens when rows are deleted outside the ETL.`);
  if (H.logging && (!H.logging.general_log || !H.logging.init_connect))
    add('warning', 'bi-eye-slash', 'Auditing is switched off', `${!H.logging.general_log ? 'The query log is off, so manual deletes cannot be detected. ' : ''}${!H.logging.init_connect ? 'Login auditing is off. ' : ''}This happens after XAMPP restarts: run 07_Security_Documentation\\security_setup.sql again.`);
  const lb = (H.batches || [])[0];
  if (lb && lb[2] === 'FAILED') add('warning', 'bi-exclamation-triangle-fill', `Last ETL batch ${lb[0]} FAILED`, `Started ${lb[3]}. It was rolled back, so the warehouse kept its previous state. See etl_batch.message.`);
  const manual = prev ? (H.changes || []).filter(c => c[0].slice(0, 19) > prev.t && stmtKind(c) === 'manual') : [];
  if (manual.length && lastRestore > manual[0][0]) add('info', 'bi-bandaid', `Manual delete at ${manual[0][0]} was repaired by a restore`, `"${manual[0][2].slice(0, 90)}" by ${manual[0][1]}; restored at ${lastRestore}. Keep this event for the incident report.`);
  else if (manual.length) add('critical', 'bi-person-exclamation', `${manual.length} manual delete/drop statement${manual.length > 1 ? 's' : ''} on warehouse tables`, `Latest: "${manual[0][2].slice(0, 90)}" by ${manual[0][1]} at ${manual[0][0]}.`);
  const bk = H.backups || [];
  if (!bk.length) add('warning', 'bi-hdd', 'No backup found', 'Run: python 07_Security_Documentation\\backup_restore.py full');
  else { const last = bk[bk.length - 1], age = (Date.parse(D.generated.replace(' ', 'T')) - Date.parse(last.created)) / 864e5;
    if (age > 7) add('warning', 'bi-hdd', `Last backup is ${Math.floor(age)} days old`, `${last.name}. Take a full backup.`); }
  if (!out.some(a => a.lvl === 'critical' || a.lvl === 'warning')) add('success', 'bi-shield-check', 'All checks passed', `Row counts are stable, detail and summary facts agree, no manual deletes since the last refresh.`);
  const order = ['critical', 'warning', 'info', 'success'];
  out.sort((a, b) => order.indexOf(a.lvl) - order.indexOf(b.lvl));
  return (_alerts = { list: out, worst: out[0].lvl });
}
const alertHtml = a => `<div class="alert-item lvl-${a.lvl}"><i class="bi ${a.icon}"></i><div><b>${esc(a.title)}</b><div>${esc(a.text)}</div></div></div>`;

function renderAdminSignals() {
  if (USER.role !== 'admin') { $('#alertBanner').innerHTML = ''; return; }
  const A = healthAlerts(), bad = A.list.filter(a => a.lvl === 'critical' || a.lvl === 'warning');
  $('#bellBadge').textContent = bad.length; $('#bellBadge').classList.toggle('d-none', !bad.length);
  $('#sbAlertDot').classList.toggle('d-none', !A.list.some(a => a.lvl === 'critical'));
  $('#bellMenu').innerHTML = `<div class="px-2 pb-2 fw-semibold">Alerts <span class="text-secondary small">(refreshed ${esc(D.generated)})</span></div>` + A.list.map(alertHtml).join('') +
    `<a href="#" class="btn btn-sm btn-outline-primary w-100 mt-2" data-goto="audit">Open Audit &amp; health</a>`;
  $('#bellMenu [data-goto]').onclick = e => { e.preventDefault(); go('audit'); };
  const top = A.list[0];
  $('#alertBanner').innerHTML = (S.page !== 'audit' && (top.lvl === 'critical' || top.lvl === 'warning')) ?
    `<div class="banner lvl-${top.lvl}"><i class="bi ${top.icon}"></i><div><b>${esc(top.title)}</b><div class="small">${esc(top.text)}</div></div><button class="btn btn-sm btn-light" id="bannerGo">Audit &amp; health</button></div>` : '';
  const bg = $('#bannerGo'); if (bg) bg.onclick = () => go('audit');
}

function pageAudit() {
  const P = $('#page-audit'), H = D.health || {}, A = healthAlerts();
  if (!H.ok) { P.innerHTML = `<div class="vcard"><div class="vcard-b">${A.list.map(alertHtml).join('')}</div></div>`; return; }
  const hist = H.history || [], prev = hist.length > 1 ? hist[hist.length - 2] : null;
  const sty = { critical: ['#fdecee', '#8e1d27', 'bi-exclamation-octagon-fill', 'Problem detected'], warning: ['#fff4de', '#7a4f00', 'bi-exclamation-triangle-fill', 'Needs attention'],
                info: ['#eef1fe', '#2f43a8', 'bi-info-circle-fill', 'Healthy (with notes)'], success: ['#e3f6ee', '#0c6a46', 'bi-shield-fill-check', 'Healthy'] }[A.worst];
  const countCard = t => { const v = H.counts[t], p = prev ? prev.counts[t] : null, d = p == null ? null : v - p;
    return `<div class="kpi"><div class="ic" style="background:#eef1fe;color:#3a4fbf"><i class="bi bi-table"></i></div><div><div class="lbl" title="${esc(t)}">${esc(TBL_SHORT[t])}</div><div class="val">${fmt(v)}</div>
      <div class="delta">${d == null ? 'first refresh' : d === 0 ? 'unchanged since last refresh' : `<span class="${d < 0 ? 'down' : 'up'}">${d > 0 ? '+' : ''}${fmt(d)}</span> since last refresh`}</div></div></div>`; };
  const actions = [...new Set((H.audit || []).map(r => r[2]))].sort();
  P.innerHTML = `
    <div class="page-intro"><span>For the administrator: is the data complete, who did what, and are backups in place? Data as of <b>${esc(D.generated)}</b>.
      Run <code>python 06_Dashboards\\build_dashboard.py</code> to refresh (Live Server reloads the page by itself).</span></div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-4"><div class="status-card" style="background:${sty[0]};color:${sty[1]}"><i class="bi ${sty[2]} big"></i><div><h3>${sty[3]}</h3>
        <div class="small">${A.list.filter(a => a.lvl === 'critical').length} critical · ${A.list.filter(a => a.lvl === 'warning').length} warnings · ${hist.length} refreshes recorded</div></div></div></div>
      ${['fact_book_loan', 'fact_digital_usage', 'fact_room_booking', 'library_usage_fact'].map(t => `<div class="col-6 col-xl-2">${countCard(t)}</div>`).join('')}
    </div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-6"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-bell me-1"></i>Alerts</h3><div class="sub">Comparing this refresh with the previous one (${prev ? esc(prev.t) : 'none yet'})</div></div></div>
        <div class="vcard-b">${A.list.map(alertHtml).join('')}</div></div></div>
      <div class="col-12 col-xl-6"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-check2-square me-1"></i>Reconciliation checks</h3><div class="sub">The same totals counted two ways must agree. A delete outside the ETL breaks them.</div></div></div>
        <div class="vcard-b"><div class="tbl-wrap"><table class="tbl fit"><colgroup><col><col style="width:90px"><col style="width:90px"><col style="width:84px"></colgroup>
          <thead><tr><th>Check</th><th class="n">Detail</th><th class="n">Summary</th><th>Result</th></tr></thead><tbody>${H.checks.map(c =>
          `<tr><td class="wrap"><div class="ell">${esc(c.name)}</div><div class="ell tiny text-secondary">${esc(c.what)}</div></td><td class="n">${fmt(c.detail)}</td><td class="n">${fmt(c.summary)}</td>
           <td>${c.ok ? '<span class="pill green"><i class="bi bi-check"></i>Pass</span>' : '<span class="pill red"><i class="bi bi-x"></i>Fail</span>'}</td></tr>`).join('')}</tbody></table></div></div></div></div>
    </div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-7"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-graph-down me-1"></i>Book loans at each refresh</h3><div class="sub">A drop between two refreshes without an ETL load = data loss; the jump back = recovery</div></div></div>
        <div class="vcard-b">${chartDiv('ch-hist')}</div></div></div>
      <div class="col-12 col-xl-5"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-buildings me-1"></i>Loans per department</h3><div class="sub">Now vs the previous refresh</div></div></div>
        <div class="vcard-b"><div class="tbl-wrap"><table class="tbl fit"><colgroup><col><col style="width:90px"><col style="width:90px"><col style="width:90px"></colgroup>
          <thead><tr><th>Department</th><th class="n">Previous</th><th class="n">Now</th><th class="n">Change</th></tr></thead><tbody>${D.depts.map(d => { const n = H.by_dept[d[0]] || 0, p = prev ? (prev.by_dept[d[0]] || 0) : null, ch = p == null ? null : n - p;
            return `<tr class="${ch < 0 ? 'hl' : ''}"><td class="wrap"><div class="ell">${esc(d[1])}</div></td><td class="n">${p == null ? '-' : fmt(p)}</td><td class="n">${fmt(n)}</td><td class="n ${ch < 0 ? 'neg' : ch > 0 ? 'pos' : ''}">${ch == null ? '-' : (ch > 0 ? '+' : '') + fmt(ch)}</td></tr>`; }).join('')}</tbody></table></div></div></div></div>
    </div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xl-6"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-arrow-left-right me-1"></i>ETL batches</h3><div class="sub">library_staging.etl_batch, newest first</div></div></div>
        <div class="vcard-b"><div class="tbl-wrap"><table class="tbl fit"><colgroup><col style="width:52px"><col style="width:100px"><col style="width:92px"><col><col style="width:78px"><col style="width:70px"></colgroup>
          <thead><tr><th>#</th><th>Type</th><th>Status</th><th>Started</th><th class="n">Loaded</th><th class="n">Rejected</th></tr></thead><tbody>${(H.batches || []).map(b =>
          `<tr><td>${b[0]}</td><td>${esc(b[1])}</td><td>${b[2] === 'SUCCESS' ? '<span class="pill green">SUCCESS</span>' : b[2] === 'FAILED' ? '<span class="pill red">FAILED</span>' : `<span class="pill amber">${esc(b[2])}</span>`}</td>
           <td class="wrap"><div class="ell">${esc(b[3])}</div></td><td class="n">${fmt(b[5])}</td><td class="n">${fmt(b[6])}</td></tr>`).join('')}</tbody></table></div></div></div></div>
      <div class="col-12 col-xl-6"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-hdd-stack me-1"></i>Backups</h3><div class="sub">LibraryDW\\backups (from backup_chain.json)</div></div></div>
        <div class="vcard-b">${(H.backups || []).length ? `<div class="tbl-wrap"><table class="tbl fit"><colgroup><col><col style="width:110px"><col style="width:80px"><col style="width:80px"></colgroup>
          <thead><tr><th>Backup</th><th>Type</th><th class="n">Loans</th><th class="n">Size</th></tr></thead><tbody>${H.backups.slice().reverse().map(b =>
          `<tr><td class="wrap"><div class="ell mono">${esc(b.name)}</div></td><td><span class="pill ${b.type === 'full' ? 'blue' : 'grey'}">${esc(b.type)}</span></td><td class="n">${fmt(b.loans)}</td><td class="n">${(b.bytes / 1e6).toFixed(2)} MB</td></tr>`).join('')}</tbody></table></div>`
          : empty('No backup yet. Run: python 07_Security_Documentation\\backup_restore.py full')}</div></div></div>
    </div>
    <div class="row g-3 mb-3">
      <div class="col-12"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-journal-text me-1"></i>Audit log</h3><div class="sub">library_dw.audit_log: logins, ETL loads, ID reveals, access changes, restores (newest first, last 400)</div></div></div>
        <div class="vcard-b"><div class="d-flex flex-wrap gap-2 align-items-center mb-2"><div class="chips" id="audAct"><button class="chip on" data-a="">All</button>${actions.map(a => `<button class="chip" data-a="${esc(a)}">${esc(a)}</button>`).join('')}</div>
          <input id="audQ" class="form-control form-control-sm ms-auto" style="max-width:240px" placeholder="Search user or detail…"></div><div class="tbl-wrap" id="audTbl"></div></div></div></div>
      <div class="col-12"><div class="vcard"><div class="vcard-h"><div class="t"><h3><i class="bi bi-pencil-square me-1"></i>Data-changing statements</h3><div class="sub">DELETE, UPDATE, DROP, TRUNCATE, ALTER, GRANT on warehouse tables, from the server's query log (any account, root included)</div></div></div>
        <div class="vcard-b"><div class="tbl-wrap"><table class="tbl fit"><colgroup><col style="width:170px"><col style="width:110px"><col><col style="width:130px"></colgroup>
          <thead><tr><th>Time</th><th>User</th><th>Statement</th><th>Type</th></tr></thead><tbody>${(H.changes || []).map(c => { const k = stmtKind(c);
            return `<tr class="${k === 'manual' ? 'hl' : ''}"><td>${esc(c[0].slice(0, 19))}</td><td>${esc(c[1])}</td><td class="wrap"><div class="clamp2 mono" title="${esc(c[2])}">${esc(c[2])}</div></td>
              <td>${{ manual: '<span class="pill red"><i class="bi bi-exclamation-triangle"></i>Manual delete</span>', etl: '<span class="pill grey">ETL (expected)</span>',
                     restore: '<span class="pill green">Restore</span>', admin: '<span class="pill amber">Admin change</span>' }[k]}</td></tr>`; }).join('')}</tbody></table></div></div></div></div>
    </div>`;
  /* refresh history chart */
  draw('ch-hist', base({ legend: { show: false }, grid: { left: 10, right: 24, top: 20, bottom: 6, containLabel: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: v => fmt(v) },
    xAxis: catAxis(hist.map(h => h.t.slice(5, 16))), yAxis: valAxis({ scale: true }),
    series: [{ name: 'Book loans', type: 'line', data: hist.map(h => h.counts.fact_book_loan), symbolSize: 8, lineStyle: { width: 2, color: C.books }, itemStyle: { color: C.books },
      markPoint: { symbolSize: 12, symbol: 'circle', label: { show: false }, data: hist.map((h, i) => i && h.counts.fact_book_loan < hist[i - 1].counts.fact_book_loan ? { coord: [i, h.counts.fact_book_loan], itemStyle: { color: '#d64550' } } : null).filter(Boolean) } }] }));
  /* audit table with filter + search */
  let act = '';
  const renderAud = () => {
    const q = ($('#audQ').value || '').toLowerCase();
    const rs = (H.audit || []).filter(r => (!act || r[2] === act) && (!q || (r[1] + ' ' + r[4] + ' ' + r[3]).toLowerCase().includes(q)));
    const pillFor = a => ({ LOGIN: 'grey', ETL_LOAD: 'blue', REVEAL_ID: 'amber', RESTORE: 'green', DELETE: 'red', UPDATE: 'amber', INSERT: 'blue' }[a] || 'grey');
    $('#audTbl').innerHTML = rs.length ? `<table class="tbl fit"><colgroup><col style="width:170px"><col style="width:190px"><col style="width:120px"><col style="width:170px"><col></colgroup>
      <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Object</th><th>Detail</th></tr></thead><tbody>${rs.map(r =>
      `<tr><td>${esc(r[0])}</td><td class="wrap"><div class="ell">${esc(r[1])}</div></td><td><span class="pill ${pillFor(r[2])}">${esc(r[2])}</span></td><td class="wrap"><div class="ell">${esc(r[3])}</div></td><td class="wrap"><div class="ell" title="${esc(r[4])}">${esc(r[4])}</div></td></tr>`).join('')}</tbody></table>` : empty('No audit events match.');
  };
  $('#audAct').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; act = b.dataset.a; document.querySelectorAll('#audAct .chip').forEach(c => c.classList.toggle('on', c === b)); renderAud(); };
  $('#audQ').oninput = renderAud;
  renderAud();
}

/* ================================================================== OLAP GUIDE */
function pageOlap() {
  const ops = [
    { op: 'op-slice', tag: 'SLICE', t: 'Slice: fix one dimension', p: 'Keep one value of one dimension, for example only 2024-Q1, and look at everything else for that slice.',
      how: 'Choose a quarter or year in <b>Time</b>, or switch services on and off in <b>Service</b>.', sql: "WHERE quarter_label = '2024-Q1'" },
    { op: 'op-dice', tag: 'DICE', t: 'Dice: fix several dimensions', p: 'Restrict several dimensions at once to cut a smaller sub-cube, for example Engineering × students × March.',
      how: 'Combine <b>Department</b>, <b>User type</b> chips and a <b>Time</b> range.', sql: "WHERE dept_code = 'ENG' AND user_type IN (...) AND month_name = 'March'" },
    { op: 'op-drill', tag: 'DRILL-DOWN', t: 'Drill-down: more detail', p: 'Go down the date hierarchy, Year > Quarter > Month > Week > Day. The total stays the same; it is split more finely.',
      how: 'In <b>Detail level</b>, click from Year towards Day. Watch "Room bookings over time".', sql: 'GROUP BY year -> quarter -> month -> full_date' },
    { op: 'op-drill', tag: 'ROLL-UP', t: 'Roll-up: less detail', p: 'Summarise upwards: daily room bookings into weeks, then months. Weeks cross month edges, so the date dimension stores each week\'s Monday.',
      how: 'In <b>Detail level</b>, click from Day towards Year.', sql: 'GROUP BY week_start_date / month_label' },
    { op: 'op-pivot', tag: 'PIVOT', t: 'Pivot: rotate the cube', p: 'Turn one dimension into columns: resource types across, departments down. The numbers do not change, only the layout.',
      how: 'Department page > <b>Pivot table</b>: choose Rows and Columns.', sql: "SUM(IF(resource_type = 'Journal', downloads, 0)) AS journals" }];
  const cardIds = Object.keys(CARDS);
  const pageName = { exec: 'Executive', dept: 'Department', ops: 'Operational' };
  $('#page-olap').innerHTML = `
    <div class="page-intro"><span>How the filters map to the five OLAP operations, and which charts move together when you use them.</span></div>
    <div class="row g-3 mb-3">${ops.map(o => `<div class="col-12 col-md-6 col-xl">${`<div class="op-card"><span class="op ${o.op}">${o.tag}</span><h4>${o.t}</h4><p>${o.p}</p><p class="mb-2"><i class="bi bi-hand-index-thumb me-1"></i>${o.how}</p><code>${esc(o.sql)}</code></div>`}</div>`).join('')}</div>
    <div class="row g-3 mb-3">
      <div class="col-12 col-xxl-8"><div class="vcard"><div class="vcard-h"><div class="t"><h3>What moves together</h3><div class="sub">Each chart and which filters it follows. Hover a grey mark to see why that filter is ignored there.</div></div></div>
        <div class="vcard-b"><div class="tbl-wrap" style="max-height:none"><table class="tbl matrix fit"><colgroup><col><col style="width:14%">${FILTERS.map(() => '<col style="width:9.5%">').join('')}</colgroup><thead><tr><th>Chart</th><th>Page</th>${FILTERS.map(f => `<th class="mth"><i class="bi ${f.icon}"></i><span>${f.name}</span></th>`).join('')}</tr></thead><tbody>
        ${cardIds.map(id => { const c = CARDS[id]; return `<tr><td class="wrap">${c.q ? `<span class="qtag">${c.q}</span>` : ''}${esc(c.title)}</td><td>${pageName[c.page]}</td>${FILTERS.map(f => c.reacts[f.k] === 1 ? '<td><i class="bi bi-check-circle-fill yes"></i></td>' :
          `<td><i class="bi bi-dash-circle no" data-bs-toggle="tooltip" data-bs-title="${esc(c.reacts[f.k])}"></i></td>`).join('')}</tr>`; }).join('')}</tbody></table></div></div></div></div>
      <div class="col-12 col-xxl-4"><div class="vcard"><div class="vcard-h"><div class="t"><h3>The rules, in short</h3></div></div><div class="vcard-b" style="font-size:14px">
        <p><span class="op op-slice">TIME</span> sets the period for every card that measures activity. Two cards ignore it on purpose: the year-over-year chart needs both full years, and the overdue list shows loans open <i>today</i>.</p>
        <p><span class="op op-drill">DETAIL LEVEL</span> only changes charts that have a time axis. Totals never change, only how finely they are split.</p>
        <p><span class="op op-dice">DEPARTMENT</span> dices everything except the department ranking, which keeps all departments and highlights yours. Department heads are locked to their own department, like the database views.</p>
        <p><span class="op op-dice">USER TYPE</span> dices everything except "Undergraduate vs graduate", which compares those groups itself.</p>
        <p><span class="op op-slice">SERVICE</span> shows or hides a service in the cards that mix services. Single-service cards (rooms, top books) are not affected.</p>
        <p class="mb-0"><span class="op op-pivot">PIVOT</span> lives in the Department page: same numbers, rows and columns swapped.</p></div></div></div>
    </div>`;
}

/* ================================================================== shell: filters, navigation, login */
function lockNote() { return USER && USER.role === 'dept_head' ? `<span class="lock-note"><i class="bi bi-lock-fill me-1"></i>Access limited to ${esc(deptName(S.dept))}</span>` : ''; }

function buildFilters() {
  const mOpts = Array.from({ length: maxMi + 1 }, (_, i) => `<option value="${i}">${monthLabel(i)}${i === maxMi && i > DEFAULT_TO ? ' (partial)' : ''}</option>`).join('');
  $('#fFrom').innerHTML = mOpts; $('#fTo').innerHTML = mOpts;
  const q = ['<option value="">Quick period…</option>', '<option value="all">Whole period</option>'];
  for (let y = 2024; y <= 2024 + Math.floor(DEFAULT_TO / 12); y++) {
    q.push(`<option value="y${y}">Year ${y}</option>`);
    for (let k = 1; k <= 4; k++) if ((y - 2024) * 12 + (k - 1) * 3 <= DEFAULT_TO) q.push(`<option value="q${y}-${k}">${y}-Q${k}</option>`);
  }
  $('#fQuick').innerHTML = q.join('');
  $('#fDept').innerHTML = '<option value="-1">All departments</option>' + D.depts.map((d, i) => d[0] === 'UNK' ? '' : `<option value="${i}">${esc(d[1])}</option>`).join('') +
    `<option value="0">Unknown / walk-in</option>`;
  $('#fUser').innerHTML = D.utypes.map((u, i) => `<button class="chip" data-i="${i}"><span class="dot"></span>${UT_SHORT[i] || esc(u)}</button>`).join('');
  $('#fSvc').innerHTML = SVC.map(s => `<button class="chip" data-k="${s.k}"><span class="dot" data-c="${s.color}"></span>${s.short}</button>`).join('');

  $('#fFrom').onchange = e => { S.from = +e.target.value; if (S.from > S.to) S.to = S.from; update(); };
  $('#fTo').onchange = e => { S.to = +e.target.value; if (S.to < S.from) S.from = S.to; update(); };
  $('#fQuick').onchange = e => { const v = e.target.value;
    if (v === 'all') { S.from = 0; S.to = DEFAULT_TO; } else if (v[0] === 'y') { const y = +v.slice(1); S.from = (y - 2024) * 12; S.to = Math.min(S.from + 11, DEFAULT_TO); }
    else if (v[0] === 'q') { const [y, k] = v.slice(1).split('-').map(Number); S.from = (y - 2024) * 12 + (k - 1) * 3; S.to = S.from + 2; }
    update(); };
  $('#fGran').onclick = e => { const b = e.target.closest('button'); if (b) { S.gran = b.dataset.g; update(); } };
  $('#fDept').onchange = e => { S.dept = +e.target.value; update(); };
  $('#fUser').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; const i = +b.dataset.i;
    if (S.ut.has(i)) { if (S.ut.size > 1) S.ut.delete(i); } else S.ut.add(i); update(); };
  $('#fSvc').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; const k = b.dataset.k;
    if (S.svc.has(k)) { if (S.svc.size > 1) S.svc.delete(k); } else S.svc.add(k); update(); };
  const reset = e => { if (e) e.preventDefault(); S.from = 0; S.to = DEFAULT_TO; S.gran = 'month'; S.ut = new Set(D.utypes.map((_, i) => i)); S.svc = new Set(['L', 'G', 'R']);
    if (USER.role !== 'dept_head') S.dept = -1; update(); };
  $('#resetBtn').onclick = reset; $('#resetMenu').onclick = reset;
}

function syncFilters() {
  $('#fFrom').value = S.from; $('#fTo').value = S.to; $('#fDept').value = S.dept;
  const quick = S.from === 0 && S.to === DEFAULT_TO ? 'all' : (S.to - S.from === 2 && S.from % 3 === 0) ? `q${2024 + Math.floor(S.from / 12)}-${(S.from % 12) / 3 + 1}` :
                (S.from % 12 === 0 && (S.to - S.from === 11 || S.to === DEFAULT_TO) && Math.floor(S.from / 12) === Math.floor(S.to / 12)) ? `y${2024 + S.from / 12}` : '';
  $('#fQuick').value = quick;
  document.querySelectorAll('#fGran button').forEach(b => b.classList.toggle('on', b.dataset.g === S.gran));
  document.querySelectorAll('#fUser .chip').forEach(b => b.classList.toggle('on', S.ut.has(+b.dataset.i)));
  document.querySelectorAll('#fSvc .chip').forEach(b => { const on = S.svc.has(b.dataset.k); b.classList.toggle('on', on); b.querySelector('.dot').style.background = on ? b.querySelector('.dot').dataset.c : ''; });
  const locked = USER.role === 'dept_head';
  $('#fDept').disabled = locked; $('#deptLock').classList.toggle('d-none', !locked);
  /* the active OLAP view, in words */
  const period = quick && quick !== 'all' ? $('#fQuick').selectedOptions[0].textContent : `${monthLabel(S.from)} – ${monthLabel(S.to)}`;
  const parts = [`<span class="op op-slice">SLICE</span><span class="av">Time = ${esc(period)}</span>`,
                 `<span class="op op-drill">${['year', 'quarter'].includes(S.gran) ? 'ROLL-UP' : 'DRILL'}</span><span class="av">time charts by ${S.gran}</span>`];
  const dice = [];
  if (S.dept >= 0) dice.push(`Department = ${deptName(S.dept)}`);
  if (S.ut.size < D.utypes.length) dice.push(`User type = ${[...S.ut].sort().map(i => UT_SHORT[i]).join(', ')}`);
  if (dice.length) parts.push(`<span class="op op-dice">DICE</span><span class="av">${esc(dice.join(' × '))}</span>`);
  if (S.svc.size < 3) parts.push(`<span class="op op-slice">SLICE</span><span class="av">Service = ${esc([...S.svc].map(k => SV[k].short).join(', '))}</span>`);
  $('#activeView').innerHTML = '<span class="me-1">Active view:</span>' + parts.join(' ');
  $('#periodBadge span').textContent = `${monthLabel(S.from)} – ${monthLabel(S.to)}`;
}

const PAGES = { exec: ['Executive dashboard', pageExec], dept: ['Department dashboard', pageDept], ops: ['Operational dashboard', pageOps], olap: ['OLAP guide', pageOlap], audit: ['Audit & health', pageAudit] };
let tips = [];
function update() {
  syncFilters();
  disposeAll();
  tips.forEach(t => t.dispose()); tips = [];
  Object.keys(PAGES).forEach(p => $('#page-' + p).classList.toggle('d-none', p !== S.page));
  document.querySelectorAll('.sb-link').forEach(a => a.classList.toggle('active', a.dataset.page === S.page));
  $('#pageTitle').textContent = PAGES[S.page][0]; $('#crumbPage').textContent = PAGES[S.page][0].replace(' dashboard', '');
  $('#filterBar').style.opacity = (S.page === 'olap' || S.page === 'audit') ? .6 : 1;
  PAGES[S.page][1]();
  renderAdminSignals();
  document.querySelectorAll('#page-' + S.page + ' [data-bs-toggle="tooltip"]').forEach(el => tips.push(new bootstrap.Tooltip(el, { container: 'body' })));
  const tm = $('#trendMode'); if (tm) tm.onclick = e => { const b = e.target.closest('button'); if (b) { S.trendMode = b.dataset.m; update(); } };
}

function go(page) { if (page === 'audit' && USER.role !== 'admin') page = 'exec'; S.page = page; document.body.classList.remove('sb-open'); update(); window.scrollTo({ top: 0 }); }

/* ------------------------------------------------------------------ login (SHA-256 of the password is compared with the stored hash) */
async function sha256(text) {
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256js(text);
}
function sha256js(ascii) {   /* fallback for browsers without crypto.subtle */
  const rr = (v, a) => (v >>> a) | (v << (32 - a)), K = [], H = [];
  let p = 2; for (let c = 0; c < 64; p++) { let ok = true; for (let d = 2; d * d <= p; d++) if (p % d === 0) { ok = false; break; } if (ok) { if (c < 8) H[c] = (Math.pow(p, .5) * 2 ** 32) | 0; K[c++] = (Math.pow(p, 1 / 3) * 2 ** 32) | 0; } }
  const bytes = [...new TextEncoder().encode(ascii)], l = bytes.length * 8; bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (l >>> (i * 8)) & 255);
  for (let j = 0; j < bytes.length; j += 64) {
    const w = []; for (let i = 0; i < 16; i++) w[i] = (bytes[j + 4 * i] << 24) | (bytes[j + 4 * i + 1] << 16) | (bytes[j + 4 * i + 2] << 8) | bytes[j + 4 * i + 3];
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      if (i >= 16) { const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0; }
      const t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => H[i] = (H[i] + v) | 0);
  }
  return H.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

function startApp(u) {
  const acc = D.users[u];
  USER = { u, ...acc };
  S.dept = acc.role === 'dept_head' ? D.depts.findIndex(d => d[0] === acc.dept) : -1;
  if (acc.role === 'dept_head') S.pivRows = 'ut';
  const initials = acc.name.replace(/\(.*\)/, '').split(/[\s-]+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const roleName = { admin: 'Administrator', analyst: 'Analyst (read-only)', dept_head: 'Department head' }[acc.role];
  $('#avatar').textContent = initials; $('#whoName').textContent = acc.name; $('#whoRole').textContent = roleName;
  $('#ddName').textContent = acc.name; $('#ddUser').textContent = `${u} · ${roleName}`;
  $('#accessBody').innerHTML = ({
    admin: () => '<p><b>All departments, all pages.</b></p><p class="mb-0">Database role: <code>role_admin</code>. Only this role can reveal a real student ID (audited, reason required); dashboards never show real IDs.</p>',
    analyst: () => '<p><b>All departments, read-only.</b></p><p class="mb-0">Database role: <code>role_analyst</code>. Student IDs are masked (STU-2024-***). The dashboard data is exported with this read-only account.</p>',
    dept_head: () => `<p><b>Only ${esc(deptName(S.dept))}.</b> The department filter is locked and the department ranking is hidden.</p><p class="mb-0">Database role: <code>role_dept_head</code>, reading the <code>v_dept_*</code> views that return only your department's rows.</p>`
  })[acc.role]();
  document.querySelectorAll('.admin-only').forEach(el => el.classList.toggle('d-none', acc.role !== 'admin'));
  $('#login').classList.add('d-none'); $('#app').classList.remove('d-none');
  $('#sbBuilt').textContent = D.generated || '-';
  try { sessionStorage.setItem('dwUser', u); } catch (e) { /* storage not available: ignore */ }
  update();
}

function init() {
  buildFilters();
  document.querySelectorAll('[data-bs-toggle="popover"]').forEach(el => new bootstrap.Popover(el, { container: 'body', placement: 'bottom' }));
  document.querySelectorAll('.sb-link').forEach(a => a.onclick = e => { e.preventDefault(); go(a.dataset.page); });
  document.querySelectorAll('[data-goto]').forEach(a => a.onclick = e => { e.preventDefault(); go(a.dataset.goto); });
  $('#sbToggle').onclick = () => { if (window.innerWidth >= 1200) document.body.classList.toggle('sb-mini'); else document.body.classList.toggle('sb-open'); setTimeout(() => Object.values(charts).forEach(c => c.resize()), 220); };
  $('#sbBackdrop').onclick = () => document.body.classList.remove('sb-open');
  $('#togglePw').onclick = () => { const p = $('#p'), show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('#togglePw i').className = show ? 'bi bi-eye-slash' : 'bi bi-eye'; };
  document.querySelectorAll('.demo-acc').forEach(b => b.onclick = () => { $('#u').value = b.dataset.u; $('#p').value = b.dataset.p; $('#loginErr').textContent = ''; });
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const u = $('#u').value.trim(), acc = D.users[u];
    if (!u || !$('#p').value) { $('#loginErr').textContent = 'Enter a username and a password.'; return; }
    if (acc && acc.h === await sha256($('#p').value)) startApp(u); else $('#loginErr').textContent = 'Wrong username or password.';
  };
  $('#signOut').onclick = e => { e.preventDefault(); try { sessionStorage.removeItem('dwUser'); } catch (x) { } location.reload(); };
  let saved = null; try { saved = sessionStorage.getItem('dwUser'); } catch (e) { }
  if (saved && D.users[saved]) startApp(saved);
}
init();
})();
