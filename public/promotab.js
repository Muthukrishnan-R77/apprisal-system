/**
 * Promotion History: DEPARTMENT -> EMPLOYEE LIST -> EMPLOYEE PROMOTION JOURNEY. One view at a time.
 * A promotion = a grade increase over the employee's previous financial-year record. Financial years are shown as supplied.
 * Data: /api/promo/analytics (once per visit), /api/promo/journey/:code (when an employee is opened), exports from the server.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NA = '<span class="c-pend">Not Available</span>';
  const v = (x) => (x === null || x === undefined || x === '' ? NA : esc(x));
  const date = (iso) => { if (!iso) return '<span class="c-pend">Date Not Available</span>'; const d = new Date(iso + 'T00:00:00Z'); return esc(d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })); };
  const STATUSES = ['Promoted', 'No Grade Increase Recorded', 'No Promotion History', 'Data Requires Verification'];
  const TONE = { Promoted: 'ok', 'No Grade Increase Recorded': 'warn', 'No Promotion History': 'bad' };
  const blank = () => ({ dept: '', year: '', grade: '', code: '', name: '', promoGrade: '' });
  const blankDept = () => ({ q: '', grade: '', status: '', sort: 'code', dir: 'asc', page: 1, year: '' });
  const S = { osort: { k: 'total', dir: 'desc' }, a: null, byCode: new Map(), level: 'overview', dept: '', emp: '', g: blank(), d: blankDept(), year: '', bound: false, loading: null };
  const PAGE = 10;

  async function get(u) {
    const r = await fetch(u); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown promotion endpoint' ? 'The server is running older code. Stop it (Ctrl+C), start it again, then reload.' : (j.error || 'HTTP ' + r.status));
    return j;
  }
  const stat = (label, n, note, kind) => `<div class="fms-stat ${kind || ''}"><span>${label}</span><b>${n}</b><small>${note}</small></div>`;
  const table = (head, rows, empty) => (rows.length ? `<table class="mc-tbl fms-tbl"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : `<p class="fms-def">${empty}</p>`);
  const empLink = (code, label) => `<button type="button" class="ph-link" data-emp="${esc(code)}" title="Open the promotion journey">${esc(label ?? code)}</button>`;
  const statusCell = (e) => `<span class="fms-tag ${TONE[e.status]}">${esc(e.status)}</span>` + (e.verify ? `<br><span class="fms-tag warn" title="${esc(e.warnings.join('; '))}">⚠ Data Requires Verification</span>` : '');
  const opts = (vals, all, cur) => `<option value="">${all}</option>` + vals.map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const hit = (x, t) => !t || String(x || '').toLowerCase().includes(t.toLowerCase());
  const ups = (ev) => ev.filter((x) => x.change === 'Grade increase');
  const unique = (ev) => new Set(ev.map((x) => x.code)).size;
  const eventsFor = (list, year) => { const codes = new Set(list.map((e) => e.code)); return S.a.events.filter((x) => codes.has(x.code) && (!year || x.year === year)); };
  const latestYear = (ev) => ev.filter((x) => !x.isDate).reduce((m, x) => (x.year > m ? x.year : m), '');

  /** two bars per financial year: promotion records and unique employees with a grade increase; only years that have records */
  function yearChart(events, selected) {
    const items = S.a.years.map((y) => { const l = events.filter((e) => e.year === y); return { year: y, records: l.length, up: unique(ups(l)) }; }).filter((x) => x.records);
    if (!items.length) return '<p class="fms-def">No financial-year promotion records.</p>';
    const max = Math.max(...items.map((x) => x.records));
    return `<div class="ph-key"><span><i></i>Promotion records</span><span><i class="alt"></i>Employees with a grade increase</span></div><div class="ph-chart ph-two">${items.map((x) => `<button type="button" class="ph-bar ${x.year === selected ? 'sel' : ''}" data-year="${esc(x.year)}" aria-label="Financial year ${esc(x.year)}: ${x.records} records, ${x.up} employees with a grade increase"><span class="ph-n">${x.records} · ${x.up}</span><span class="ph-col"><i style="height:${(x.records / max) * 100}%"></i><i class="alt" style="height:${(x.up / max) * 100}%"></i></span><span class="ph-y">${esc(x.year)}</span></button>`).join('')}</div>`;
  }
  function yearList(events, year, exportKey) {
    if (!year) return '';
    const l = events.filter((e) => e.year === year);
    return `<div class="ph-open"><div class="ph-actions"><span class="fms-def"><strong>Financial Year ${esc(year)}</strong> – ${l.length} record(s), ${unique(ups(l))} employee(s) with a grade increase</span><button type="button" class="mc-btn" data-export="${exportKey}" data-format="csv">Export CSV</button><button type="button" class="mc-btn mc-primary" data-export="${exportKey}" data-format="xlsx">Export Excel</button></div><div class="fms-wrap ph-short">${table(['Employee Code', 'Employee Name', 'Department', 'Previous Grade', 'Grade Recorded', 'Movement'], l.map((e) => `<tr><td>${empLink(e.code)}</td><td>${empLink(e.code, e.name || '—')}</td><td>${v(e.dept)}</td><td class="n">${e.previousGrade === null ? '<span class="c-pend">Previous Grade Not Available</span>' : esc(e.previousGrade)}</td><td class="n">${v(e.newGrade)}</td><td>${esc(e.change)}${e.change === 'Grade decrease' ? ' ⚠ review' : ''}</td></tr>`), 'No records.')}</div></div>`;
  }
  function showLatest(id) { const c = $(id).querySelector('.ph-chart'); if (c) c.scrollLeft = c.scrollWidth; }

  // ---------------------------------------------------------------- grade-wise promotion distribution (donut + table)
  // One count per promotion event (a grade increase), grouped by the grade the employee was promoted to. The events come from the server's
  // validated history: duplicate, invalid and unmatched records are already excluded there.
  const PALETTE = ['#0B6FC2', '#2E9E5B', '#F08C1A', '#7B4FC9', '#17B3C9', '#D6457A', '#8A9BB0', '#C9A227', '#3F51B5', '#E4572E', '#5AA469', '#6C757D', '#00897B', '#A0522D'];
  function gradeDistribution(promos) {
    const m = new Map();
    promos.forEach((x) => { const g = x.newGrade === null || x.newGrade === undefined || x.newGrade === '' ? 'Not Available' : String(x.newGrade); m.set(g, (m.get(g) || 0) + 1); });
    const total = promos.length;
    const rows = [...m].map(([g, n]) => ({ g, n, pct: total ? (n / total) * 100 : 0 })).sort((a, b) => b.n - a.n || a.g.localeCompare(b.g, undefined, { numeric: true }));
    rows.forEach((r, i) => { r.color = PALETTE[i % PALETTE.length]; });
    return { total, rows };
  }
  function donutSvg(dist, selected) {
    const C = 110, R = 100, r = 62, pt = (rad, a) => [C + rad * Math.cos(a), C + rad * Math.sin(a)], f = (n) => n.toFixed(2);
    let a0 = -Math.PI / 2;
    const parts = dist.rows.map((x) => {
      const sweep = (x.n / dist.total) * Math.PI * 2, a1 = a0 + sweep, dim = selected && selected !== x.g ? ' dim' : '', on = selected === x.g ? ' on' : '';
      const attrs = `class="ph-seg${dim}${on}" data-pgrade="${esc(x.g)}" tabindex="0" role="button" aria-pressed="${selected === x.g}" aria-label="Grade ${esc(x.g)}: ${x.n} promotion events, ${x.pct.toFixed(1)}%. Click to filter the employee records."`;
      let shape;
      if (dist.rows.length === 1) shape = `<circle cx="${C}" cy="${C}" r="${(R + r) / 2}" fill="none" stroke="${x.color}" stroke-width="${R - r}" ${attrs}><title>Grade ${esc(x.g)}: ${x.n} (${x.pct.toFixed(1)}%)</title></circle>`;
      else {
        const [x0, y0] = pt(R, a0), [x1, y1] = pt(R, a1), [x2, y2] = pt(r, a1), [x3, y3] = pt(r, a0), large = sweep > Math.PI ? 1 : 0;
        shape = `<path d="M${f(x0)} ${f(y0)}A${R} ${R} 0 ${large} 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${r} ${r} 0 ${large} 0 ${f(x3)} ${f(y3)}Z" fill="${x.color}" ${attrs}><title>Grade ${esc(x.g)}: ${x.n} (${x.pct.toFixed(1)}%)</title></path>`;
      }
      let label = '';
      if (x.pct >= 5) { const [lx, ly] = dist.rows.length === 1 ? pt((R + r) / 2, -Math.PI / 2) : pt((R + r) / 2, a0 + sweep / 2); label = `<text class="ph-seg-t" x="${f(lx)}" y="${f(ly)}">${x.pct.toFixed(1)}%</text>`; }
      a0 = a1;
      return shape + label;
    });
    return `<svg class="ph-donut" viewBox="0 0 220 220" role="group" aria-label="Promotion events by grade">${parts.join('')}<text class="ph-dn-n" x="${C}" y="${C - 2}">${dist.total}</text><text class="ph-dn-l" x="${C}" y="${C + 18}">Promotion</text><text class="ph-dn-l" x="${C}" y="${C + 32}">Events</text></svg>`;
  }
  function gradeCard(promos) {
    const dist = gradeDistribution(promos);
    if (S.g.promoGrade && !dist.rows.some((x) => x.g === S.g.promoGrade)) S.g.promoGrade = ''; // the filters changed and that grade no longer has events
    const sel = S.g.promoGrade;
    $('phGradeReset').hidden = !sel;
    if (!dist.total) { $('phGradeDist').innerHTML = '<p class="fms-def">No promotion events for the current filters.</p>'; return; }
    const rows = dist.rows.map((x) => `<tr class="${sel === x.g ? 'sel' : ''}${sel && sel !== x.g ? ' dim' : ''}" data-pgrade="${esc(x.g)}" tabindex="0" role="button" aria-pressed="${sel === x.g}"><td><i class="ph-sw" style="background:${x.color}"></i>${esc(x.g)}</td><td class="n">${x.n}</td><td class="n">${x.pct.toFixed(1)}%</td></tr>`).join('');
    $('phGradeDist').innerHTML = `<div class="ph-gd-body"><div class="ph-gd-chart">${donutSvg(dist, sel)}</div><div class="ph-gd-tbl"><table class="mc-tbl"><thead><tr><th>Grade</th><th>Promotion Events</th><th>Share (%)</th></tr></thead><tbody>${rows}</tbody></table></div></div><p class="fms-def ph-gd-hint">Grade promoted to · click a segment or row to list those employees below.</p>`;
  }
  /** the trend chart doubles as a Financial Year filter (same filter as the dropdown) */
  function pickYear(y) { S.g.year = S.g.year === y ? '' : y; S.year = S.g.year; $('gfYear').value = S.g.year; overview(); }
  function pickGrade(g) {
    S.g.promoGrade = g && S.g.promoGrade !== g ? g : '';
    overview();
    if (S.g.promoGrade) { const m = $('phMatches'); if (m && !m.hidden) m.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  }

  // ---------------------------------------------------------------- dashboard widgets: KPI cards, trend, insights, department table
  const IC = {
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.2 2.7-5 6-5s6 1.8 6 5"/><circle cx="17" cy="9" r="2.4"/><path d="M17 14c2.4 0 4.5 1.4 4.5 4"/>',
    trend: '<path d="M3 17l6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
    userx: '<circle cx="10" cy="8" r="3.4"/><path d="M3 20c0-3.4 3.2-5.5 7-5.5"/><path d="M15 14l6 6M21 14l-6 6"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4M12 13v4M8 21h8M10 17h4"/>',
    down: '<path d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z"/><path d="M12 8v5M12 16v.5"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  };
  const icon = (k) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IC[k]}</svg>`;
  const pctOf = (n, d) => (d ? (n / d) * 100 : 0);
  const kpi = (tone, ic, label, big, sub, bar) => `<div class="ph-kpi ${tone}"><span class="ph-kpi-ic">${icon(ic)}</span><div class="ph-kpi-tx"><small>${label}</small><b>${big}</b>${bar !== undefined ? `<span class="ph-kbar" role="img" aria-label="${bar.toFixed(0)}%"><i style="width:${Math.min(100, bar)}%"></i></span>` : ''}${sub ? `<em>${sub}</em>` : ''}</div></div>`;

  /** promotion events per financial year for the last 5 financial years (the filters apply; the Financial Year filter only highlights) */
  function trendChart(events) {
    const years = S.a.years.slice(-5);
    if (!years.length) return '<p class="fms-def">No financial-year promotion records.</p>';
    const data = years.map((y) => ({ y, n: events.filter((e) => e.year === y).length }));
    const mx = Math.max(1, ...data.map((d) => d.n)), step = mx <= 5 ? 1 : mx <= 10 ? 2 : mx <= 25 ? 5 : mx <= 50 ? 10 : mx <= 100 ? 20 : 50, top = Math.ceil(mx / step) * step;
    const W = 360, H = 200, L = 38, Rm = 30, T = 30, B = 40, pw = W - L - Rm, ph = H - T - B;
    const px = (i) => L + (data.length === 1 ? pw / 2 : (i / (data.length - 1)) * pw), py = (n) => T + ph - (n / top) * ph;
    const sel = S.g.year && years.includes(S.g.year) ? S.g.year : years[years.length - 1];
    let g = ''; for (let t = 0; t <= top; t += step) g += `<line class="ph-gl" x1="${L}" x2="${W - Rm}" y1="${py(t)}" y2="${py(t)}"/><text class="ph-yt" x="${L - 6}" y="${py(t) + 3}">${t}</text>`;
    const pts = data.map((d, i) => `${px(i).toFixed(1)},${py(d.n).toFixed(1)}`);
    const labels = data.map((d, i) => { const on = d.y === sel, x = px(i), y = py(d.n); return `<g class="ph-tp ${on ? 'on' : ''}" data-tyear="${esc(d.y)}" tabindex="0" role="button" aria-label="FY ${esc(d.y)}: ${d.n} promotion events. Click to filter by this financial year."><title>FY ${esc(d.y)}: ${d.n} promotion events</title><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${on ? 6 : 4.5}"/>${on ? `<rect class="bd" x="${(x - 17).toFixed(1)}" y="${(y - 28).toFixed(1)}" width="34" height="19" rx="5"/><text class="bt" x="${x.toFixed(1)}" y="${(y - 15).toFixed(1)}">${d.n}</text>` : `<text class="lb" x="${x.toFixed(1)}" y="${(y - 11).toFixed(1)}">${d.n}</text>`}</g>`; }).join('');
    const xt = data.map((d, i) => `<text class="ph-xt" x="${px(i).toFixed(1)}" y="${H - 20}">FY ${esc(d.y)}</text>`).join('');
    return `<svg class="ph-trend" viewBox="0 0 ${W} ${H}" role="group" aria-label="Promotion events in the last five financial years"><defs><linearGradient id="phTf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2F80ED" stop-opacity="0.25"/><stop offset="1" stop-color="#2F80ED" stop-opacity="0.02"/></linearGradient></defs>${g}<text class="ph-at" transform="rotate(-90 9 ${T + ph / 2})" x="9" y="${T + ph / 2}">Promotion Events</text><polygon fill="url(#phTf)" points="${px(0).toFixed(1)},${py(0)} ${pts.join(' ')} ${px(data.length - 1).toFixed(1)},${py(0)}"/><polyline class="ph-tl" points="${pts.join(' ')}"/>${xt}${labels}</svg>`;
  }

  function insightCards(rows, dist) {
    const card = (tone, ic, title, big, sub) => `<div class="ph-ins ${tone}"><span class="ph-ins-ic">${icon(ic)}</span><div><b>${title}</b><span>${big}</span>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
    const pool = rows.filter((r) => r.total > 0);
    if (!pool.length) return '<p class="fms-def">No department matches the filters.</p>';
    const hi = pool.reduce((m, r) => (r.pct > m.pct || (r.pct === m.pct && r.promoted > m.promoted) ? r : m));
    const lo = pool.reduce((m, r) => (r.pct < m.pct || (r.pct === m.pct && r.total > m.total) ? r : m));
    const top = dist.rows[0];
    const d = (r) => `${r.promoted} of ${r.total} employees promoted`;
    return card('ok', 'trophy', 'Highest Promotion %', `${esc(hi.dept)} – ${hi.pct.toFixed(1)}%`, d(hi))
      + card('bad', 'down', 'Lowest Promotion %', `${esc(lo.dept)} – ${lo.pct.toFixed(1)}%`, d(lo))
      + (top ? card('warn', 'star', 'Most Frequent Grade', `Grade ${esc(top.g)} – ${top.n} Events (${top.pct.toFixed(1)}%)`, 'grade promoted to') : card('warn', 'star', 'Most Frequent Grade', 'No promotion events', ''));
  }

  const DEPT_COLS = [['dept', 'Department'], ['total', 'Total Employees'], ['promoted', 'Employees Promoted'], ['notPromoted', 'Employees Not Promoted'], ['pct', 'Promotion %'], ['contrib', 'Contribution to Total Promotions']];
  function deptTable(rows, totalEvents) {
    const k = S.osort.k, dir = S.osort.dir === 'asc' ? 1 : -1;
    const sorted = rows.slice().sort((a, b) => (k === 'dept' ? a.dept.localeCompare(b.dept) : a[k] - b[k]) * dir || a.dept.localeCompare(b.dept));
    const sum = (f) => rows.reduce((a, r) => a + f(r), 0), T = { total: sum((r) => r.total), promoted: sum((r) => r.promoted), events: sum((r) => r.events) };
    const bar = (p) => `<span class="ph-pbar"><i style="width:${Math.min(100, p)}%"></i></span><b>${p.toFixed(1)}%</b>`;
    const head = DEPT_COLS.map(([key, l]) => `<th class="${key === 'dept' ? 'l' : 'n'}" aria-sort="${S.osort.k === key ? (S.osort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="ph-sorth" data-osort="${key}">${l}<span aria-hidden="true">${S.osort.k === key ? (S.osort.dir === 'asc' ? ' ▲' : ' ▼') : ' ⇅'}</span></button></th>`).join('');
    const body = sorted.map((r, i) => `<tr><td class="n">${i + 1}</td><td class="l"><b class="ph-dt" style="--c:${PALETTE[i % PALETTE.length]}">${esc(r.dept.slice(0, 1))}</b>${esc(r.dept)}</td><td class="n">${r.total}</td><td class="n">${r.promoted}</td><td class="n">${r.notPromoted}</td><td class="n ph-pc">${bar(r.pct)}</td><td class="n">${r.contrib.toFixed(1)}%<small>${r.events} event(s)</small></td><td class="n"><button type="button" class="mc-btn ph-vbtn" data-dept="${esc(r.dept)}">View Employees</button></td></tr>`).join('');
    const tp = pctOf(T.promoted, T.total);
    return rows.length ? `<table class="ph-dtbl"><thead><tr><th class="n">S.No</th>${head}<th class="n">Action</th></tr></thead><tbody>${body}</tbody><tfoot><tr><td></td><td class="l"><b>Total</b></td><td class="n"><b>${T.total}</b></td><td class="n"><b>${T.promoted}</b></td><td class="n"><b>${T.total - T.promoted}</b></td><td class="n ph-pc">${bar(tp)}</td><td class="n"><b>${totalEvents ? '100.0%' : '0.0%'}</b><small>${T.events} event(s)</small></td><td></td></tr></tfoot></table>` : '<p class="fms-def">No department matches the filters.</p>';
  }

  // ---------------------------------------------------------------- 1. all departments
  const people = () => S.a.employees.filter((e) => (!S.g.dept || e.dept === S.g.dept) && (!S.g.grade || e.grade === S.g.grade) && hit(e.code, S.g.code) && hit(e.name, S.g.name));
  function overview() {
    const list = people(), fy = S.g.year, ev = eventsFor(list, fy);
    const withHist = fy ? unique(ev) : list.filter((e) => e.records).length;
    const records = fy ? ev.length : list.reduce((a, e) => a + e.sourceRecords, 0);
    const note = fy ? 'in FY ' + esc(fy) : '';
    $('gfCount').textContent = S.g.dept || S.g.year || S.g.grade || S.g.code || S.g.name || S.g.promoGrade ? `Filtered: ${list.length} of ${S.a.employees.length} employees${fy ? ' · FY ' + fy : ''}` : '';
    const promos = ups(ev);
    $('phKpis').innerHTML = `<div class="ph-kpis">${kpi('blue', 'users', 'Total Employees', list.length, 'in Employee Master', pctOf(list.length, S.a.employees.length))}${kpi('green', 'trend', 'With Promotion History', withHist, `<span class="ph-pill">${pctOf(withHist, list.length).toFixed(1)}% of employees</span>${note ? ' ' + note : ''}`)}${kpi('red', 'userx', 'Without Promotion History', list.length - withHist, `<span class="ph-pill">${pctOf(list.length - withHist, list.length).toFixed(1)}% of employees</span>${note ? ' ' + note : ''}`)}${kpi('purple', 'doc', 'Total Promotion Records', records, fy ? note : `<span class="ph-pill">${ev.length} dated | ${records - ev.length} “Present”/duplicate</span>`)}${kpi('orange', 'cal', 'Total Promotion Events', promos.length, 'grade increases' + (fy ? ' ' + note : ''))}${kpi('teal', 'cal', 'Latest Promotion Financial Year', latestYear(promos) || '—', 'latest grade increase')}</div>`;

    const rows = [...new Set(list.map((e) => e.dept))].map((dept) => { const p = list.filter((e) => e.dept === dept), d = ups(ev.filter((x) => x.dept === dept)), n = unique(d); return { dept, total: p.length, promoted: n, notPromoted: p.length - n, events: d.length, pct: pctOf(n, p.length), contrib: pctOf(d.length, promos.length) }; });
    $('phDeptCount').textContent = `Total Departments: ${rows.length}`;
    $('phDeptTable').innerHTML = deptTable(rows, promos.length);
    $('phTrend').innerHTML = trendChart(ups(eventsFor(list)));
    $('phInsights').innerHTML = insightCards(rows, gradeDistribution(promos));
    gradeCard(ups(ev));
    const searching = S.g.code || S.g.name || S.g.grade || S.g.promoGrade;
    let shown = list;
    if (S.g.promoGrade) { const codes = new Set(ups(ev).filter((x) => String(x.newGrade ?? 'Not Available') === S.g.promoGrade).map((x) => x.code)); shown = list.filter((e) => codes.has(e.code)); }
    $('phGradeNote').hidden = !S.g.promoGrade;
    if (S.g.promoGrade) $('phGradeNote').innerHTML = `Employees promoted to grade <strong>${esc(S.g.promoGrade)}</strong>: ${shown.length} <button type="button" class="mc-btn" data-pgrade-clear>Clear grade filter</button>`;
    $('phMatches').hidden = !searching;
    if (searching) $('phMatchTable').innerHTML = table(['Employee Code', 'Employee Name', 'Department', 'Current Grade', 'Total Promotions', 'Promotion Status', 'Journey'], shown.map((e) => `<tr><td>${empLink(e.code)}</td><td>${empLink(e.code, e.name || '—')}</td><td>${v(e.dept)}</td><td class="n">${v(e.grade)}</td><td class="n">${e.increases}</td><td>${statusCell(e)}</td><td><button type="button" class="mc-btn mc-primary" data-emp="${esc(e.code)}">View Journey</button></td></tr>`), 'No employee matches.');

    if (fy) S.year = fy;
  }

  // ---------------------------------------------------------------- 2. one department
  const members = () => S.a.employees.filter((e) => e.dept === S.dept);
  function deptList() {
    const all = members(), f = S.d;
    const rows = all.filter((e) => (!f.grade || e.grade === f.grade) && (!f.status || (f.status === 'Data Requires Verification' ? e.verify : e.status === f.status)) && (!f.q || hit(e.code, f.q) || hit(e.name, f.q)));
    rows.sort((a, b) => String(a[f.sort] ?? '').localeCompare(String(b[f.sort] ?? ''), undefined, { numeric: true }) * (f.dir === 'asc' ? 1 : -1) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    const pages = Math.max(1, Math.ceil(rows.length / PAGE)); f.page = Math.min(Math.max(1, f.page), pages);
    $('dpCount').textContent = `${rows.length} of ${all.length} employee(s)`;
    const cols = [['code', 'Employee Code'], ['name', 'Employee Name'], ['', 'Department'], ['doj', 'Date of Joining'], ['grade', 'Current Grade'], ['increases', 'Total Promotions'], ['latestYear', 'Latest Promotion Financial Year'], ['latestGrade', 'Latest Recorded Grade'], ['status', 'Promotion Status'], ['', 'View Journey']];
    $('dpTable').innerHTML = table(cols.map(([k, l]) => (k ? `<button type="button" class="ph-sort" data-sort="${k}">${l}${f.sort === k ? (f.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>` : l)),
      rows.slice((f.page - 1) * PAGE, f.page * PAGE).map((e) => `<tr><td>${empLink(e.code)}</td><td>${empLink(e.code, e.name || '—')}</td><td>${v(e.dept)}</td><td>${date(e.doj)}</td><td class="n">${v(e.grade)}</td><td class="n"><strong>${e.increases}</strong><br><small>${e.records} record(s)</small></td><td>${e.latestYear ? esc(e.latestYear) : '<span class="c-pend">Date Not Available</span>'}</td><td class="n">${v(e.latestGrade)}</td><td>${statusCell(e)}</td><td><button type="button" class="mc-btn mc-primary" data-emp="${esc(e.code)}">View Journey</button></td></tr>`), 'No employee matches the filters.');
    $('dpPager').innerHTML = `<button type="button" class="mc-btn" data-page="${f.page - 1}" ${f.page <= 1 ? 'disabled' : ''}>‹ Prev</button><span>Page ${f.page} of ${pages}</span><button type="button" class="mc-btn" data-page="${f.page + 1}" ${f.page >= pages ? 'disabled' : ''}>Next ›</button>`;
  }
  function deptYears() {
    const ev = eventsFor(members());
    $('dpYearGraph').innerHTML = yearChart(ev, S.d.year);
    $('dpYearBox').innerHTML = yearList(ev, S.d.year, 'deptYear');
  }
  function department() {
    const all = members(), ev = eventsFor(all), promoted = all.filter((e) => e.increases).length, none = all.filter((e) => !e.records).length;
    $('dpTitle').textContent = S.dept;
    $('dpSummary').innerHTML = `<div class="fms-stats">${stat('Total Employees', all.length, 'in this department')}${stat('Employees Promoted', promoted, 'at least one grade increase', 'ok')}${stat('Employees Not Promoted', all.length - promoted, `${all.length - promoted - none} with records, no increase · ${none} with no history`)}${stat('Total Promotion Events', ups(ev).length, `from ${ev.length} financial-year record(s)`)}</div>`;
    $('dpGrade').innerHTML = opts([...new Set(all.map((e) => e.grade).filter(Boolean))].sort(), 'All grades', S.d.grade);
    $('dpStatus').innerHTML = opts(STATUSES, 'All statuses', S.d.status);
    $('dpQ').value = S.d.q;
    deptList(); deptYears();
    const grades = [...new Set(all.map((e) => e.grade || 'Not Available'))].sort().map((g) => ({ g, n: all.filter((e) => (e.grade || 'Not Available') === g).length }));
    const max = Math.max(1, ...grades.map((x) => x.n));
    $('dpGrades').innerHTML = grades.map((x) => `<div class="ph-dept"><b>Grade ${esc(x.g)}</b><span class="ph-hbar"><i style="width:${(x.n / max) * 85}%"></i><span>${x.n}</span></span></div>`).join('');
    requestAnimationFrame(() => showLatest('dpYearGraph'));
  }

  // ---------------------------------------------------------------- 3. one employee
  document.addEventListener('journey:loaded', (event) => {
    const d = event.detail;
    if (S.level !== 'employee') return;
    S.emp = d.employee.code; S.dept = d.employee.department || S.dept; crumbs(d.employee.name);
    $('emCount').textContent = `${d.events.length} record(s), oldest first`;
    $('emTableHist').innerHTML = table(['Serial Number', 'Financial Year / Promotion Date', 'Previous Grade', 'Grade Recorded', 'Movement', 'Promotion Remarks'], d.events.map((e, i) => `<tr><td class="n">${i + 1}</td><td>${esc(e.year)}</td><td class="n">${e.previousGrade === null ? '<span class="c-pend">Previous Grade Not Available</span>' : esc(e.previousGrade)}</td><td class="n">${v(e.grade)}</td><td><span class="fms-tag ${e.change === 'Grade increase' ? 'ok' : e.change === 'Grade decrease' ? 'bad' : 'warn'}">${esc(e.change)}</span></td><td class="wrap">${esc([e.change === 'Grade decrease' ? 'Flagged for review' : '', ...e.flags].filter(Boolean).join('; ') || '—')}</td></tr>`), 'No promotion history available for this employee.');
  });

  // ---------------------------------------------------------------- navigation
  function crumbs(empName) {
    const part = (label, go) => (go ? `<button type="button" data-go="${go}">${esc(label)}</button>` : `<b>${esc(label)}</b>`);
    const list = [part('Promotion History', S.level === 'overview' ? '' : 'overview')];
    if (S.level !== 'overview' && S.dept) list.push(part(S.dept, S.level === 'employee' ? 'department' : ''));
    if (S.level === 'employee') list.push(part(empName || S.emp, ''));
    $('phCrumbs').innerHTML = list.join('<span aria-hidden="true">›</span>');
    $('phCrumbs').hidden = S.level === 'overview';
  }
  function show(level) {
    S.level = level;
    $('phL1').hidden = level !== 'overview'; $('phL2').hidden = level !== 'department'; $('phL3').hidden = level !== 'employee';
    crumbs((S.byCode.get(S.emp) || {}).name);
    if (level === 'overview') overview(); else if (level === 'department') department();
  }
  const top = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  function openDept(dept) { if (dept !== S.dept) S.d = blankDept(); S.dept = dept; show('department'); top(); }
  function openEmployee(code) {
    const e = S.byCode.get(code); if (!e) return;
    if (e.dept !== S.dept) { S.dept = e.dept; S.d = blankDept(); }
    S.emp = code; $('emTableHist').innerHTML = ''; $('emCount').textContent = ''; show('employee'); window.openPromotionJourney(code); top();
  }

  function exportAs(what, format) {
    const go = (path, p) => { window.location.href = path + '?' + new URLSearchParams({ ...p, format }); };
    const g = { dept: S.g.dept, grade: S.g.grade, code: S.g.code, name: S.g.name };
    if (what === 'all') return go('/api/promo/details', { ...g, year: S.g.year, type: '' });
    if (what === 'year') return go('/api/promo/details', { ...g, year: S.year, type: 'Dated record' });
    if (what === 'deptList') return go('/api/promo/employee-list', { dept: S.dept, grade: S.d.grade, status: S.d.status, q: S.d.q });
    if (what === 'deptRecords') return go('/api/promo/details', { dept: S.dept, grade: S.d.grade, q: S.d.q, type: 'Dated record' });
    if (what === 'deptYear') return go('/api/promo/details', { dept: S.dept, year: S.d.year, type: 'Dated record' });
    return go('/api/promo/details', { emp: S.emp, type: 'Dated record', sort: 'year' });
  }

  function fillFilters() {
    const e = S.a.employees;
    $('gfDept').innerHTML = opts([...new Set(e.map((x) => x.dept))].sort(), 'All departments', S.g.dept);
    $('gfYear').innerHTML = opts([...S.a.years].reverse(), 'All financial years', S.g.year);
    $('gfGrade').innerHTML = opts([...new Set(e.map((x) => x.grade).filter(Boolean))].sort(), 'All grades', S.g.grade);
    $('gfCode').value = S.g.code; $('gfName').value = S.g.name;
  }
  function bind() {
    S.bound = true;
    let t; const typed = (fn) => { clearTimeout(t); t = setTimeout(fn, 220); };
    [['gfDept', 'dept'], ['gfYear', 'year'], ['gfGrade', 'grade']].forEach(([id, k]) => $(id).addEventListener('change', (e) => { S.g[k] = e.target.value; if (k === 'year') S.year = e.target.value; overview(); }));
    [['gfCode', 'code'], ['gfName', 'name']].forEach(([id, k]) => $(id).addEventListener('input', (e) => typed(() => { S.g[k] = e.target.value.trim(); overview(); })));
    $('gfReset').addEventListener('click', () => { S.g = blank(); S.year = ''; fillFilters(); overview(); });
    $('dpQ').addEventListener('input', (e) => typed(() => { S.d.q = e.target.value.trim(); S.d.page = 1; deptList(); }));
    [['dpGrade', 'grade'], ['dpStatus', 'status']].forEach(([id, k]) => $(id).addEventListener('change', (e) => { S.d[k] = e.target.value; S.d.page = 1; deptList(); }));
    $('phTab').addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const k = e.target.closest && e.target.closest('[data-pgrade]'), t = e.target.closest && e.target.closest('[data-tyear]'); if (k) { e.preventDefault(); pickGrade(k.dataset.pgrade); } else if (t) { e.preventDefault(); pickYear(t.dataset.tyear); } });
    $('phTab').addEventListener('click', (e) => {
      const el = (sel) => e.target.closest(sel);
      let x;
      if ((x = el('[data-osort]'))) { const k = x.dataset.osort; S.osort = S.osort.k === k ? { k, dir: S.osort.dir === 'asc' ? 'desc' : 'asc' } : { k, dir: k === 'dept' ? 'asc' : 'desc' }; overview(); }
      else if ((x = el('[data-tyear]'))) pickYear(x.dataset.tyear);
      else if ((x = el('[data-pgrade-clear]'))) pickGrade('');
      else if ((x = el('[data-pgrade]'))) pickGrade(x.dataset.pgrade);
      else if ((x = el('[data-export]'))) exportAs(x.dataset.export, x.dataset.format);
      else if ((x = el('[data-go]'))) { show(x.dataset.go); top(); }
      else if ((x = el('[data-emp]'))) openEmployee(x.dataset.emp);
      else if ((x = el('[data-dept]'))) openDept(x.dataset.dept);
      else if ((x = el('[data-year]'))) {
        if (S.level === 'department') { S.d.year = x.dataset.year; const at = $('dpYearGraph').querySelector('.ph-chart').scrollLeft; deptYears(); $('dpYearGraph').querySelector('.ph-chart').scrollLeft = at; }
        else { S.year = x.dataset.year; if (S.g.year) { S.g.year = S.year; $('gfYear').value = S.year; } overview(); }
      } else if ((x = el('[data-sort]'))) { const k = x.dataset.sort; if (S.d.sort === k) S.d.dir = S.d.dir === 'asc' ? 'desc' : 'asc'; else { S.d.sort = k; S.d.dir = 'asc'; } S.d.page = 1; deptList(); }
      else if ((x = el('[data-page]')) && !x.disabled) { S.d.page = Number(x.dataset.page); deptList(); }
    });
  }

  function load() {
    if (!$('phTab')) return null;
    if (!S.bound) bind();
    if (S.loading) return S.loading; // never request the same data twice at once
    $('phLoad').hidden = false; $('phError').innerHTML = '';
    S.loading = (async () => {
      try {
        S.a = await get('/api/promo/analytics');
        S.byCode = new Map(S.a.employees.map((e) => [e.code, e]));
        fillFilters(); show(S.level);
      } catch (e) { $('phError').innerHTML = `<div class="sim-alert err">Could not load promotion data: ${esc(e.message)}</div>`; }
      finally { $('phLoad').hidden = true; S.loading = null; }
    })();
    return S.loading;
  }

  window.loadPromoDashboard = window.loadPromotionHistory = function () { return load(); };
})();
