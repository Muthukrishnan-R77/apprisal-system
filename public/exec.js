/**
 * Executive Dashboard: title/filter bar, five KPI cards, four SVG charts and employee drill-down popups.
 * Data comes only from /api/exec/* (see exec.js on the server). Nothing is hardcoded here.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const VIEWS = { executive: { dept: 'cost', ctc: 'total', grade: 'cost' }, headcount: { dept: 'head', ctc: 'total', grade: 'count' }, growth: { dept: 'cost', ctc: 'yoy', grade: 'cost' } };
  const fresh = () => ({ fy: '', dept: '', basis: 'CTC1', view: 'executive', gradeDept: null, modes: { ...VIEWS.executive, ev: 'recent' } });
  const ST = { ...fresh(), data: null, cache: new Map(), ready: false, modal: null, seq: 0 };
  const C = { blue: '#1D6FD1', blueDark: '#17509C', blueLight: '#93C3F5', purple: '#7B52D3', grid: '#E4EDF6' };

  const full = (v) => (v === null || v === undefined ? 'Not Available' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(v));
  const short = (v) => {
    if (v === null || v === undefined) return 'No Data';
    const a = Math.abs(v);
    return a >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `₹${(v / 1e5).toFixed(1)} L` : full(v);
  };
  const crore = (v) => `₹${(v / 1e7).toFixed(v >= 1e8 || v === 0 ? 0 : 1)} Cr`;
  const nice = (max) => { if (max <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(max))); const f = max / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
  const ticks = (max, n = 4) => Array.from({ length: n + 1 }, (_, i) => (max / n) * i);
  const isCtc = () => /^CTC/.test(ST.basis);
  const component = () => (isCtc() ? 'CTC' : ST.data.basisLabel);

  async function getJson(url) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(/Unknown (simulation|executive)/.test(j.error || '') || r.status === 404 ? 'The server is running older code. Stop it (Ctrl+C), run "node server.js" again, then reload.' : (j.error || `HTTP ${r.status}`));
    return j;
  }
  const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined)).toString();
  async function summary() {
    const k = query({ fy: ST.fy, dept: ST.dept, basis: ST.basis });
    if (!ST.cache.has(k)) ST.cache.set(k, await getJson('/api/exec/summary?' + k));
    return ST.cache.get(k);
  }

  window.loadExecDashboard = async function loadExecDashboard() {
    if (!ST.ready) { bind(); ST.ready = true; }
    ST.cache.clear(); // a fresh visit re-reads the database; filter changes below reuse the cache
    await refresh();
  };

  async function refresh() {
    const my = ++ST.seq;
    $('exLoad').hidden = !!ST.data; $('exErr').innerHTML = '';
    try {
      const d = await summary();
      if (my !== ST.seq) return;
      ST.data = d;
      fillSelects(d);
      renderAll();
    } catch (e) {
      $('exErr').innerHTML = `<div class="exec-alert err"><strong>Could not load the dashboard:</strong> ${esc(e.message)}</div>`;
    } finally { if (my === ST.seq) $('exLoad').hidden = true; }
  }

  const options = (list, all) => (all ? `<option value="">${all}</option>` : '') + list.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
  function fillSelects(d) {
    $('exFy').innerHTML = options([...d.financialYears].reverse(), 'All Years'); $('exFy').value = ST.fy;
    $('exDept').innerHTML = options(d.departments, 'All Departments'); $('exDept').value = ST.dept;
    $('exBasis').value = ST.basis; $('exView').value = ST.view;
    // grade card department: the page filter if set, else the user's pick, else the department with the highest cost
    const list = d.gradeByDept.depts;
    const top = [...list].sort((a, b) => deptTotal(b) - deptTotal(a))[0] || '';
    if (!list.length) ST.gradeDept = null; // a year without salary data: choose again when data returns
    else if (ST.gradeDept === null || (ST.gradeDept && !list.includes(ST.gradeDept))) ST.gradeDept = ST.dept || top;
    $('exGradeDept').innerHTML = options(list, 'All Departments'); $('exGradeDept').value = ST.gradeDept || '';
  }
  const deptTotal = (dp) => ST.data.gradeByDept.cells.filter((c) => c.dept === dp).reduce((a, c) => a + (c.cost || 0), 0);

  function syncSegments() {
    document.querySelectorAll('#dashboard .ex-seg').forEach((s) => s.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === ST.modes[s.dataset.chart])));
  }
  function renderAll() { syncSegments(); renderKpis(); charts(); renderBell(); }
  function charts() { fit(); chartDept(); chartCtc(); chartGrade(); chartEvents(); }

  // ---------------------------------------------------------------- KPI cards
  const svg = (body) => `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICON = {
    people: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M16.5 14.2c2.6.3 4.5 2.5 4.5 5.3"/>'),
    rupee: svg('<path d="M7 5h11M7 9.5h11M7 5h3.5a4.5 4.5 0 0 1 0 9H7l8 6"/>'),
    payroll: svg('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>'),
    promoted: svg('<circle cx="10" cy="8" r="3.4"/><path d="M4 20c0-3.4 2.7-6 6-6 1.3 0 2.5.4 3.5 1.1"/><path d="M18 20v-7M15 16l3-3 3 3"/>'),
    trend: svg('<polyline points="3 17 9 11 13 15 21 6"/><polyline points="15 6 21 6 21 12"/>'),
  };
  function renderKpis() {
    const d = ST.data, k = d.kpis, year = k.costFy ? 'FY ' + k.costFy : 'No salary data';
    const nd = 'No Data';
    const card = (key, iconKey, tone, label, value, sub, tipText) => `<button type="button" class="ex-kpi ${tone}" data-kpi="${key}" data-tip="${esc(tipText + '\nClick to see the employees')}"><span class="ex-ico">${ICON[iconKey]}</span><span class="ex-kv"><small>${label}</small><strong>${value}</strong>${sub ? `<em>${sub}</em>` : ''}</span></button>`;
    const activeSub = !k.costFy ? 'No salary data' : (k.active < k.employees ? `${k.active} active of ${k.employees} · ${esc(year)}` : esc(year));
    $('exKpis').innerHTML = [
      card('people', 'people', 'blue', 'Active Employees', !k.costFy && !k.employees ? nd : k.active, activeSub, 'Active employees (excluding inactive employees) for ' + year + '.'),
      card('ctc1', 'rupee', 'green', 'Annual CTC1', k.ctc1 === null ? nd : short(k.ctc1), `${esc(year)} · Actual annual CTC1`, `${full(k.ctc1)}\nSum of annual CTC1 for ${year}.`),
      card('ctc2', 'rupee', 'orange', 'Annual CTC2', k.ctc2 === null ? nd : short(k.ctc2), `${esc(year)} · Actual annual CTC2`, `${full(k.ctc2)}\nSum of annual CTC2 for ${year}.`),
    ].join('');
  }

  // ---------------------------------------------------------------- chart helpers
  const width = (id) => Math.max(240, $(id).clientWidth || 520);
  const empty = (id, msg) => { $(id).innerHTML = `<div class="exec-empty">${esc(msg)}</div>`; };
  const tip = (s) => ` data-tip="${esc(s)}"`;
  const text = (x, y, s, cls, anchor = 'middle', extra = '') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}" ${extra}>${esc(s)}</text>`;
  /** vertical bar with a rounded top, square at the baseline */
  const vbar = (x, y, w, h, fill) => { if (h <= 0) return ''; const r = Math.min(4, w / 2, h); return `<path fill="${fill}" d="M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z"/>`; };
  const hbar = (x, y, w, h, fill) => { if (w <= 0) return ''; const r = Math.min(4, h / 2, w); return `<path fill="${fill}" d="M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z"/>`; };
  const yGrid = (W, pad, y, list, fmt) => list.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="${C.grid}"/>${text(pad.l - 8, y(t) + 4, fmt(t), 'ax', 'end')}`).join('');
  // chart height follows the window so both chart rows fit on a desktop screen
  let H = 320;
  const fit = () => { H = Math.round(Math.max(250, Math.min(330, (window.innerHeight - 420) / 2))); $('dashboard').style.setProperty('--ex-h', H + 2 + 'px'); };

  // ---------------------------------------------------------------- 1. department-wise cost (horizontal bars)
  function chartDept() {
    const d = ST.data, hasCost = !!d.kpis.costFy, mode = hasCost ? ST.modes.dept : 'head';
    $('exT1').textContent = mode === 'cost' ? `Department-wise ${isCtc() ? 'Cost' : d.basisLabel} (Annual)` : 'Department-wise Headcount';
    $('exN1').textContent = d.deptCost.length ? `FY ${d.kpis.costFy || '—'} · ${mode === 'cost' ? 'annual ' + d.basisLabel + ' · share of total · employees' : 'employees · share of total'} · click a bar for details` : '';
    const val = (r) => (mode === 'cost' ? r.cost : r.employees);
    const rows = [...d.deptCost].sort((a, b) => (val(b) || 0) - (val(a) || 0));
    const total = rows.reduce((a, r) => a + (val(r) || 0), 0);
    if (!rows.length || !total) return empty('exC1', 'No data available for this selection');
    const W = width('exC1'), step = Math.min(40, H / rows.length), h = step * rows.length, left = 104, right = mode === 'cost' ? (W < 520 ? 150 : 196) : 112;
    const max = Math.max(...rows.map((r) => val(r) || 0)), scale = (v) => ((W - left - right) * v) / max;
    const body = rows.map((r, i) => {
      const v = val(r), y = i * step, bh = Math.min(18, step - 7), by = y + (step - bh) / 2, w = v ? Math.max(2, scale(v)) : 0;
      const share = v === null ? '' : ((v / total) * 100).toFixed(1) + '%';
      const label = v === null ? 'No Data' : mode === 'cost' ? `${short(v)} · ${share} · ${r.employees} emp` : `${v} · ${share}`;
      return `<g class="hit" data-dept="${esc(r.dept)}"${tip(`${r.dept}\nEmployees: ${r.employees}\nAnnual ${d.basisLabel}: ${full(r.cost)}\nShare: ${share || 'n/a'}`)}><rect class="bg" x="0" y="${y}" width="${W}" height="${step}"/>${text(left - 10, y + step / 2 + 4, r.dept, 'cat', 'end')}${hbar(left, by, w, bh, C.blue)}${text(left + w + 8, y + step / 2 + 4, label, 'vl', 'start')}</g>`;
    }).join('');
    $('exC1').innerHTML = `<svg width="${W}" height="${h}" role="img" aria-label="${esc($('exT1').textContent)}">${body}<line x1="${left}" x2="${left}" y1="0" y2="${h}" stroke="#BFD3E8"/></svg>`;
  }

  // ---------------------------------------------------------------- 2. total CTC trend (line) + growth panel
  function chartCtc() {
    const d = ST.data, yoy = ST.modes.ctc === 'yoy', rows = d.ctcByYear;
    $('exT2').textContent = yoy ? `${component()} Growth by Financial Year` : `Total ${component()} Trend by Financial Year`;
    $('exN2').textContent = rows.length ? `Annual ${d.basisLabel} · ${rows.length} financial year(s) present in Salary History · click a point for details` : '';
    growthPanel(rows);
    const val = (r) => (yoy ? r.growth : r.ctc);
    const vals = rows.map(val).filter((v) => v !== null);
    if (!vals.length) return empty('exC2', yoy ? 'Growth needs two comparable financial years' : 'No salary history available');
    const W = width('exC2'), pad = { l: yoy ? 48 : 62, r: 14, t: 30, b: 34 };
    const lo = yoy ? Math.min(0, ...vals) : 0, span = nice((Math.max(...vals, yoy ? 0.001 : 1) - lo) * 1.12);
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / span);
    const slot = (W - pad.l - pad.r) / rows.length, x = (i) => pad.l + slot * (i + 0.5);
    const grid = yGrid(W, pad, y, ticks(span).map((t) => lo + t), (t) => (yoy ? t.toFixed(1) + '%' : crore(t)));
    const pts = rows.map((r, i) => ({ i, v: val(r) })).filter((p) => p.v !== null);
    const line = `<path d="${pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i)},${y(p.v)}`).join(' ')}" fill="none" stroke="${C.purple}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
    const dots = rows.map((r, i) => {
      const v = val(r), sel = ST.fy === r.fy, py = v === null ? y(lo) : y(v);
      const t = `FY ${r.fy}\nEmployees: ${r.employees}\nTotal annual ${d.basisLabel}: ${full(r.ctc)}\nGrowth: ${r.growth === null ? 'n/a' + (r.growthNote ? ' (' + r.growthNote + ')' : '') : r.growth.toFixed(2) + '%'}`;
      return `<g class="hit" data-year="${esc(r.fy)}"${tip(t)}><rect class="bg" x="${pad.l + slot * i}" y="0" width="${slot}" height="${H}"/>${v === null ? '' : `<circle cx="${x(i)}" cy="${py}" r="${sel ? 8 : 6}" fill="${C.purple}" stroke="#FFFFFF" stroke-width="2.5"/>`}${text(x(i), py - 14, v === null ? 'n/a' : yoy ? v.toFixed(2) + '%' : short(v), 'vl big')}${text(x(i), H - pad.b + 20, r.fy, sel ? 'cat on' : 'cat')}</g>`;
    }).join('');
    $('exC2').innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc($('exT2').textContent)}">${grid}${dots}<g style="pointer-events:none">${line}${pts.map((p) => `<circle cx="${x(p.i)}" cy="${y(p.v)}" r="5" fill="${C.purple}" stroke="#FFFFFF" stroke-width="2"/>`).join('')}</g></svg>`;
  }
  function growthPanel(rows) {
    const last = rows[rows.length - 1], prev = rows[rows.length - 2];
    let h = `<h5>${esc(component())} Growth</h5>`;
    if (!last || !prev || last.growth === null) h += `<p class="ex-na">${!prev ? 'Needs two financial years of salary data.' : esc(last.growthNote || 'Not comparable.')}</p>`;
    else {
      const diff = last.ctc - prev.ctc;
      h += `<strong class="${diff < 0 ? 'down' : 'up'}">${diff < 0 ? '▼' : '▲'} ${Math.abs(last.growth).toFixed(2)}%</strong><span>${esc(last.fy)} vs ${esc(prev.fy)}</span>
        <dl><dt>Change</dt><dd>${diff < 0 ? '−' : '+'}${short(Math.abs(diff))}</dd><dt>${esc(prev.fy)}</dt><dd>${short(prev.ctc)}</dd><dt>${esc(last.fy)}</dt><dd>${short(last.ctc)}</dd></dl>`;
    }
    $('exGrowth').innerHTML = h;
  }

  // ---------------------------------------------------------------- 3. grade-wise cost of the selected department (vertical bars)
  function chartGrade() {
    const d = ST.data, g = d.gradeByDept, count = ST.modes.grade === 'count', dept = ST.gradeDept || '';
    $('exT3').textContent = `Grade-wise ${count ? 'Employee Count' : isCtc() ? 'Cost' : d.basisLabel} – ${dept || 'All Departments'}`;
    const cells = g.cells.filter((c) => !dept || c.dept === dept);
    const rows = g.grades.map((gr) => { const mine = cells.filter((c) => c.grade === gr); return mine.length ? { grade: gr, employees: mine.reduce((a, c) => a + c.employees, 0), cost: mine.some((c) => c.cost !== null) ? mine.reduce((a, c) => a + (c.cost || 0), 0) : null } : null; }).filter(Boolean);
    $('exN3').textContent = rows.length ? `FY ${d.kpis.costFy} · grade from Employee Master · ${rows.reduce((a, r) => a + r.employees, 0)} employee(s) · click a bar for details` : '';
    const val = (r) => (count ? r.employees : r.cost);
    if (!rows.length || !rows.some((r) => val(r))) return empty('exC3', 'No data available for this selection');
    const W = width('exC3'), pad = { l: count ? 40 : 66, r: 8, t: 22, b: 48 };
    const max = nice(Math.max(...rows.map((r) => val(r) || 0)) * 1.08), y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
    const slot = (W - pad.l - pad.r) / rows.length, bw = Math.min(54, slot * 0.64), tight = slot < 62;
    const axis = (t) => (count ? (Number.isInteger(t) ? String(t) : '') : t >= 1e7 ? `₹${+(t / 1e7).toFixed(2)} Cr` : `₹${+(t / 1e5).toFixed(1)} L`);
    const label = (v) => (count ? String(v) : v >= 1e7 ? `${tight ? '' : '₹'}${(v / 1e7).toFixed(2)}Cr` : `${tight ? '' : '₹'}${(v / 1e5).toFixed(1)}L`);
    const bars = rows.map((r, i) => {
      const v = val(r), x = pad.l + slot * i + (slot - bw) / 2, top = y(v || 0);
      return `<g class="hit" data-grade="${esc(r.grade)}"${tip(`Grade ${r.grade} · ${dept || 'All departments'}\nEmployees: ${r.employees}\nAnnual ${d.basisLabel}: ${full(r.cost)}`)}><rect class="bg" x="${pad.l + slot * i}" y="${pad.t - 16}" width="${slot}" height="${H - pad.t - pad.b + 32}"/>${vbar(x, top, bw, y(0) - top, C.blue)}${text(x + bw / 2, top - 6, v === null ? 'n/a' : label(v), tight ? 'vl sm' : 'vl')}${text(x + bw / 2, H - pad.b + 18, r.grade === 'Unassigned' ? 'N/A' : r.grade, 'cat')}</g>`;
    }).join('');
    $('exC3').innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc($('exT3').textContent)}">${yGrid(W, pad, y, ticks(max), axis)}${bars}${text(pad.l + (W - pad.l - pad.r) / 2, H - 8, 'Grade', 'ax')}</svg>`;
  }

  // ---------------------------------------------------------------- 4. year-wise promotions and increment-only (grouped bars)
  function chartEvents() {
    const d = ST.data, all = ST.modes.ev === 'all', every = d.events;
    if (!every.length) { $('exN4').textContent = ''; return empty('exC4', 'No promotion or increment records for this selection'); }
    const W0 = width('exC4'), room = Math.max(4, Math.floor((W0 - 44) / 82));
    let end = every.length;
    if (!all && ST.fy) { const i = every.findIndex((r) => r.fy === ST.fy); if (i >= 0) end = Math.min(every.length, Math.max(i + 1, room)); }
    const rows = all ? every : every.slice(Math.max(0, end - room), end);
    const W = Math.max(W0, 44 + rows.length * 62), pad = { l: 36, r: 8, t: 22, b: 36 };
    const max = nice(Math.max(...rows.map((r) => Math.max(r.promoted, r.incrementOnly)), 1) * 1.08), y = (v) => pad.t + (H - 14 - pad.t - pad.b) * (1 - v / max);
    const slot = (W - pad.l - pad.r) / rows.length, bw = Math.min(26, slot * 0.34);
    const bars = rows.map((r, i) => {
      const mid = pad.l + slot * (i + 0.5), sel = ST.fy === r.fy;
      const one = (v, x, fill, type, name) => `<g class="hit" data-ev="${esc(r.fy)}" data-type="${type}"${tip(`FY ${r.fy}\n${name}: ${v}\nClick to view employees`)}><rect class="bg" x="${x - 1}" y="${pad.t - 16}" width="${bw + 2}" height="${y(0) - pad.t + 16}"/>${vbar(x, y(v), bw, y(0) - y(v), fill)}${text(x + bw / 2, y(v) - 6, v, 'vl')}</g>`;
      return one(r.promoted, mid - bw - 1, C.blueDark, 'promotion', 'Employees Promoted') + one(r.incrementOnly, mid + 1, C.blueLight, 'increment', 'Increment Only') + text(mid, y(0) + 20, r.fy, sel ? 'cat on' : 'cat');
    }).join('');
    $('exC4').innerHTML = `<svg width="${W}" height="${H - 14}" role="img" aria-label="Year-wise promotions and increments">${yGrid(W, pad, y, ticks(max), (t) => (Number.isInteger(t) ? String(t) : ''))}${bars}<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="#BFD3E8"/></svg>`;
    if (all) $('exC4').scrollLeft = $('exC4').scrollWidth;
    $('exN4').textContent = `${all ? 'All ' + every.length : 'Showing ' + rows.length + ' of ' + every.length} year(s) with records · employees counted once per year · click a bar for details`;
  }

  // ---------------------------------------------------------------- employee popups
  const NA = '<span class="na" title="Not present in the imported data">Not Available</span>';
  const money = (v) => (v === null || v === undefined ? NA : full(v));
  async function openModal(m) {
    ST.modal = { q: '', rows: [], err: null, ...m };
    $('exModal').hidden = false;
    $('exModal').innerHTML = '<div class="exec-card"><p>Loading employee details…</p></div>';
    try {
      const url = m.kind === 'events'
        ? '/api/exec/events?' + query({ fy: m.fy, type: m.type, dept: m.dept, basis: ST.basis })
        : '/api/exec/employees?' + query({ fy: m.fy, dept: m.dept, grade: m.grade, basis: m.basis || ST.basis, incremented: m.incremented ? '1' : '', activeOnly: m.activeOnly ? '1' : '' });
      const r = await getJson(url);
      if (!ST.modal) return;
      Object.assign(ST.modal, { rows: r.rows, result: r, url });
    } catch (e) { if (ST.modal) ST.modal.err = e.message; }
    drawModal();
  }
  function drawModal() {
    const m = ST.modal; if (!m) return;
    const r = m.result || {}, events = m.kind === 'events';
    const count = !m.result ? '' : events ? `${r.employees} employee(s) · ${r.total} record(s)` : `${r.total} employee(s) · annual ${r.basisLabel} ${full(r.value)} · payroll ${full(r.payroll)}`;
    $('exModal').innerHTML = `<div class="exec-card" role="dialog" aria-modal="true" aria-label="${esc(m.title)}">
      <div class="exec-card-h"><div><h4>${esc(m.title)}</h4><span class="ex-sub">${esc(count)}</span></div><button type="button" class="exec-x" id="mxClose" aria-label="Close">×</button></div>
      <div class="exec-tools"><input id="mxQ" type="search" placeholder="Search employee code / name" value="${esc(m.q)}" /><span class="spacer"></span><button class="go" id="mxXlsx" type="button">Export Excel</button></div>
      ${m.err ? `<div class="exec-alert err">${esc(m.err)}</div>` : ''}
      <div class="exec-tbl-wrap" id="mxTable"></div></div>`;
    $('mxClose').addEventListener('click', closeModal);
    $('mxQ').addEventListener('input', (e) => { m.q = e.target.value; modalTable(); });
    $('mxXlsx').addEventListener('click', () => { if (m.url) window.location.href = m.url.replace('/employees?', '/employees.xlsx?').replace('/events?', '/events.xlsx?'); });
    modalTable(); $('mxClose').focus();
  }
  function modalTable() {
    const m = ST.modal, q = m.q.toLowerCase().trim(), events = m.kind === 'events';
    const rows = m.rows.filter((r) => !q || r.code.toString().toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q));
    const label = m.result ? m.result.basisLabel : '';
    const head = events ? ['Emp Code', 'Employee Name', 'Department', 'Type', 'Grade', 'Increment %', `Previous ${label}`, `Revised ${label}`, 'Financial Year']
      : ['Emp Code', 'Employee Name', 'Department', 'Grade', `Annual ${label}`, 'Monthly Basic', 'Monthly Gross', 'Annual Payroll', 'Increment %'];
    const num = (v) => `<td class="r">${money(v)}</td>`, pc = (v) => `<td class="r">${v === null ? NA : Number(v).toFixed(2) + '%'}</td>`;
    const body = rows.map((r) => `<tr><td>${esc(r.code)}</td><td>${r.name ? esc(r.name) : NA}</td><td>${esc(r.dept)}</td>${events
      ? `<td><span class="exec-tag ${r.type === 'Promotion' ? 'p' : 'i'}">${r.type === 'Promotion' ? 'Promotion' : 'Increment only'}</span></td><td>${r.type === 'Promotion' ? `${esc(r.prevGrade)} → ${esc(r.grade)}` : (r.grade ? esc(r.grade) : NA)}</td>${pc(r.incrPct)}${num(r.prevCtc)}${num(r.revCtc)}<td>${esc(r.period)}</td>`
      : `<td>${esc(r.grade)}</td>${num(r.value)}${num(r.basic)}${num(r.gross)}${num(r.payroll)}${pc(r.incrPct)}`}</tr>`).join('');
    $('mxTable').innerHTML = `<table class="exec-tbl"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${head.length}" class="ex-none">No matching employees</td></tr>`}</tbody></table>`;
  }
  function closeModal() { ST.modal = null; $('exModal').hidden = true; $('exModal').innerHTML = ''; }

  const inDept = (d) => (d ? ' – ' + d : '');
  function kpiClick(key) {
    const k = ST.data.kpis, base = { fy: k.costFy, dept: ST.dept };
    if (key === 'people') return openModal({ kind: 'employees', ...base, activeOnly: true, title: `Active Employees – FY ${k.costFy}${inDept(ST.dept)}` });
    if (key === 'ctc1') return openModal({ kind: 'employees', ...base, basis: 'CTC1', title: `Annual CTC1 – FY ${k.costFy}${inDept(ST.dept)}` });
    if (key === 'ctc2') return openModal({ kind: 'employees', ...base, basis: 'CTC2', title: `Annual CTC2 – FY ${k.costFy}${inDept(ST.dept)}` });
    return null;
  }
  function chartClick(t) {
    const costFy = ST.data.kpis.costFy;
    if (t.dataset.dept) {
      ST.gradeDept = t.dataset.dept; $('exGradeDept').value = ST.gradeDept; chartGrade(); // the grade card follows the clicked department
      return openModal({ kind: 'employees', fy: costFy, dept: t.dataset.dept, title: `${t.dataset.dept} – employees, FY ${costFy}` });
    }
    if (t.dataset.grade) return openModal({ kind: 'employees', fy: costFy, dept: ST.gradeDept, grade: t.dataset.grade, title: `Grade ${t.dataset.grade}${inDept(ST.gradeDept)} – FY ${costFy}` });
    if (t.dataset.year) return openModal({ kind: 'employees', fy: t.dataset.year, dept: ST.dept, title: `Employees – FY ${t.dataset.year}${inDept(ST.dept)}` });
    if (t.dataset.ev) return openModal({ kind: 'events', fy: t.dataset.ev, type: t.dataset.type, dept: ST.dept, title: `${t.dataset.type === 'promotion' ? 'Employees Promoted' : 'Increment Only'} – FY ${t.dataset.ev}${inDept(ST.dept)}` });
    return null;
  }

  // ---------------------------------------------------------------- notifications (real data notes)
  function renderBell() {
    const n = ST.data.notes || [];
    $('exBellN').hidden = !n.length; $('exBellN').textContent = n.length;
    $('exBellList').innerHTML = n.length ? n.map((x) => `<div>${esc(x)}</div>`).join('') : '<div>No notifications.</div>';
  }

  // ---------------------------------------------------------------- events
  function bind() {
    $('exFy').addEventListener('change', (e) => { ST.fy = e.target.value; refresh(); });
    $('exDept').addEventListener('change', (e) => { ST.dept = e.target.value; ST.gradeDept = e.target.value || null; refresh(); });
    $('exBasis').addEventListener('change', (e) => { ST.basis = e.target.value; refresh(); });
    $('exView').addEventListener('change', (e) => { ST.view = e.target.value; Object.assign(ST.modes, VIEWS[ST.view]); if (ST.data) { syncSegments(); charts(); } });
    $('exGradeDept').addEventListener('change', (e) => { ST.gradeDept = e.target.value; chartGrade(); });
    $('exReset').addEventListener('click', () => { Object.assign(ST, fresh()); refresh(); });
    $('exRefresh').addEventListener('click', () => { ST.cache.clear(); $('exLoad').hidden = false; refresh(); });
    $('exBell').addEventListener('click', (e) => { e.stopPropagation(); $('exBellList').hidden = !$('exBellList').hidden; });
    document.addEventListener('click', (e) => { if (!e.target.closest('.exec-bell-wrap')) $('exBellList').hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ST.modal) closeModal(); });
    $('exModal').addEventListener('click', (e) => { if (e.target === $('exModal')) closeModal(); });
    const dash = $('dashboard'), tipEl = $('exTip');
    dash.addEventListener('click', (e) => {
      if (!ST.data || e.target.closest('#exModal')) return;
      const seg = e.target.closest('.ex-seg button'), kpi = e.target.closest('[data-kpi]'), hit = e.target.closest('.hit');
      if (seg) { ST.modes[seg.parentElement.dataset.chart] = seg.dataset.v; syncSegments(); ({ dept: chartDept, ctc: chartCtc, grade: chartGrade, ev: chartEvents })[seg.parentElement.dataset.chart](); }
      else if (kpi) kpiClick(kpi.dataset.kpi);
      else if (hit) chartClick(hit);
    });
    dash.addEventListener('mousemove', (e) => {
      const t = e.target.closest('[data-tip]');
      if (!t || ST.modal) { tipEl.hidden = true; return; }
      tipEl.innerHTML = esc(t.getAttribute('data-tip')).replace(/\n/g, '<br>');
      tipEl.hidden = false;
      const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      tipEl.style.left = Math.min(window.innerWidth - w - 8, e.clientX + 14) + 'px';
      tipEl.style.top = Math.min(window.innerHeight - h - 8, e.clientY + 14) + 'px';
    });
    dash.addEventListener('mouseleave', () => { tipEl.hidden = true; });
    let rt; const redraw = () => { clearTimeout(rt); rt = setTimeout(() => { if (ST.data && dash.classList.contains('active')) charts(); }, 280); };
    window.addEventListener('resize', redraw);
    $('sidebarToggle')?.addEventListener('click', redraw);
  }
})();
