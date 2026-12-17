/**
 * Promotion History & Career Progression dashboard. Every number comes from /api/promo/* (see promo.js on the server).
 * No sample data lives here; department names, grades and years are read from the database.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const S = { f: { from: '', to: '', dept: '', grade: '', status: '', q: '' }, limit: 10, selected: [], manual: false, detail: null, view: 'line', meta: null, pickPage: 1, regPage: 1, regPageSize: 25, sort: 'code', dir: 'asc', ready: false, seq: 0, sum: null, prog: null, picker: null };
  const PAL = ['#2F80ED', '#E5484D', '#8B6CF0', '#F2994A', '#0FA3B1', '#D6409F', '#6B7A00', '#5E5CE6', '#B5651D', '#2D9CDB', '#9B51E0', '#C0392B'];
  const GREEN = '#1B9E5A';
  const colorOf = (code) => PAL[Math.max(0, S.selected.indexOf(code)) % PAL.length];
  const STATUS_COLOR = { PROMOTED: '#27AE60', NOT_PROMOTED: '#2F80ED', NO_HISTORY: '#F2994A', INCOMPLETE: '#E0A800' };

  async function get(url) {
    const r = await fetch(url); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(/Unknown (simulation|promotion|executive)/.test(j.error || '') || r.status === 404 && !j.error ? 'The server is running older code. Stop it (Ctrl+C), run "node server.js" again, then reload.' : (j.error || 'HTTP ' + r.status));
    return j;
  }
  const qs = (extra = {}) => { const p = new URLSearchParams(); const all = { ...S.f, ...extra }; Object.entries(all).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined) p.set(k, v); }); return p.toString(); };

  window.loadPromoDashboard = async function loadPromoDashboard() {
    if (!S.ready) { bind(); S.ready = true; }
    await refresh(true);
  };

  // ------------------------------------------------------------------ data flow
  async function refresh(full) {
    const my = ++S.seq;
    $('prLoad').hidden = false; $('prErr').innerHTML = '';
    try {
      const sum = await get('/api/promo/summary?' + qs());
      if (my !== S.seq) return;
      S.sum = sum;
      if (!S.meta || full) { S.meta = sum.meta; }
      fillFilters(sum);
      renderKpis(sum);
      renderDefs(sum);
      const depts = await get('/api/promo/departments?' + qs());
      if (my !== S.seq) return;
      renderDepts(depts);
      if (S.view === 'table') await renderRegister(); else await lineView(my);
    } catch (e) {
      $('prErr').innerHTML = `<div class="exec-alert err"><strong>Could not load promotion data:</strong> ${esc(e.message)}</div>`;
    } finally { if (my === S.seq) $('prLoad').hidden = true; }
  }

  async function lineView(my) {
    await renderPicker();
    if (!S.manual || !S.selected.length) {
      const reg = await get('/api/promo/register?' + qs({ page: 1, pageSize: S.limit, sort: 'code', dir: 'asc' }));
      S.selected = reg.rows.map((r) => r.code);
    }
    S.selected = S.selected.slice(0, S.limit);
    if (!S.selected.length) { S.prog = null; drawChart(); renderLegend(); renderDetail(null); return; }
    const prog = await get('/api/promo/progression?' + qs({ codes: S.selected.join(','), limit: S.limit, trim: 1 }));
    if (my !== undefined && my !== S.seq) return;
    S.prog = prog;
    drawChart(); renderLegend();
    if (!S.detail || !S.selected.includes(S.detail)) S.detail = S.selected[0];
    await loadDetail(S.detail);
  }

  async function loadDetail(code) {
    S.detail = code;
    try { const d = await get('/api/promo/employee/' + encodeURIComponent(code)); renderDetail(d); } catch (e) { $('prDetail').innerHTML = `<div class="exec-alert err">${esc(e.message)}</div>`; }
    renderLegend();
  }

  // ------------------------------------------------------------------ filters
  function fillFilters(sum) {
    const m = sum.meta, set = (id, html, val) => { const el = $(id); el.innerHTML = html; el.value = val; };
    // continuous list of financial years: from the earliest data (or period start) to the latest (or period end)
    const nums = [...m.financialYears, sum.period.from, sum.period.to].map((y) => parseInt(y, 10));
    const years = []; for (let n = Math.min(...nums); n <= Math.max(...nums); n++) years.push(`${n}-${String(n + 1).slice(-2)}`);
    set('prFrom', years.map((y) => `<option>${esc(y)}</option>`).join(''), sum.period.from);
    set('prTo', years.map((y) => `<option>${esc(y)}</option>`).join(''), sum.period.to);
    set('prDept', '<option value="">All departments</option>' + m.departments.map((d) => `<option>${esc(d)}</option>`).join(''), S.f.dept);
    set('prGrade', '<option value="">All grades</option>' + m.grades.map((g) => `<option>${esc(g)}</option>`).join(''), S.f.grade);
    set('prStatus', '<option value="">All statuses</option>' + Object.entries(sum.statusLabels).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join(''), S.f.status);
    $('prLimit').value = String(S.limit);
    if (document.activeElement !== $('prQ')) $('prQ').value = S.f.q;
  }
  function renderKpis(sum) {
    const k = sum.kpi, p = sum.period;
    const card = (label, val, sub, color, status) => `<button type="button" class="pr-kpi ${S.f.status === status && status ? 'on' : ''}" style="--kc:${color}" data-status="${status || ''}" data-tip="${esc(sum.definitions[{ PROMOTED: 'promoted', NOT_PROMOTED: 'notPromoted', NO_HISTORY: 'noHistory', INCOMPLETE: 'incomplete' }[status]] || 'Employees not flagged inactive in the latest salary record.')}"><small>${label}</small><strong>${val}</strong><em>${sub}</em></button>`;
    $('prKpis').innerHTML = [
      card('Total active employees', k.activeEmployees, `${sum.totals.employeesInScope} in the current selection`, '#2F80ED', ''),
      card(`Promoted ${p.from} to ${p.to}`, k.promotedInPeriod, 'verified grade promotions', '#27AE60', 'PROMOTED'),
      card('Not promoted in period', k.notPromoted, 'complete history, no promotion', '#5C7A92', 'NOT_PROMOTED'),
      card('No promotion history', k.noHistory, 'no dated record (not "never promoted")', '#F2994A', 'NO_HISTORY'),
      card('Incomplete history', k.incomplete, 'cannot prove the period', '#E0A800', 'INCOMPLETE'),
      card('Promotion events', k.promotionEvents, `${k.promotionEventsAllTime} in all recorded years`, '#8B6CF0', ''),
    ].join('');
    $('prKpis').querySelectorAll('.pr-kpi').forEach((b) => b.addEventListener('click', () => { if (!b.dataset.status) return; S.f.status = S.f.status === b.dataset.status ? '' : b.dataset.status; S.manual = false; S.pickPage = 1; S.regPage = 1; refresh(); }));
  }
  function renderDefs(sum) {
    const dq = sum.dataQuality, notes = [];
    if (dq.masterGradeDiffers) notes.push(`${dq.masterGradeDiffers} employee(s) have an Employee Master grade that differs from their latest promotion-history grade (the history grade is used as the current grade).`);
    if (dq.notInMaster) notes.push(`${dq.notInMaster} employee code(s) appear in history but not in the Employee Master.`);
    if (dq.gradeDecreases) notes.push(`${dq.gradeDecreases} grade decrease(s) recorded - not counted as promotions.`);
    if (dq.conflictingDuplicates) notes.push(`${dq.conflictingDuplicates} conflicting duplicate record(s).`);
    $('prDefs').innerHTML = `<strong>Method:</strong> a promotion is a higher grade than the previous recorded year of the same employee. Salary increments, designation changes and transfers are never counted. Promotion effective dates and designations are not part of the imported data, so only the financial year is shown. ${notes.length ? '<br/><strong>Data notes:</strong> ' + notes.map(esc).join(' ') : ''}`;
  }
  function renderDepts(d) {
    $('prDepts').innerHTML = d.departments.length ? `<table class="exec-tbl"><thead><tr><th>Department</th><th>Employees</th><th>Promoted</th><th>Not promoted</th><th>No history</th><th>Incomplete</th></tr></thead><tbody>${d.departments.map((r) => `<tr class="${S.f.dept === r.dept ? 'sel' : ''}" data-dept="${esc(r.dept)}"><td>${esc(r.dept)}</td><td class="r">${r.employees}</td><td class="r">${r.promoted}</td><td class="r">${r.notPromoted}</td><td class="r">${r.noHistory}</td><td class="r">${r.incomplete}</td></tr>`).join('')}<tr><td><strong>Total</strong></td><td class="r"><strong>${d.totalEmployees}</strong></td><td class="r"><strong>${d.departments.reduce((a, r) => a + r.promoted, 0)}</strong></td><td class="r"><strong>${d.departments.reduce((a, r) => a + r.notPromoted, 0)}</strong></td><td class="r"><strong>${d.departments.reduce((a, r) => a + r.noHistory, 0)}</strong></td><td class="r"><strong>${d.departments.reduce((a, r) => a + r.incomplete, 0)}</strong></td></tr></tbody></table>` : '<div class="exec-empty">No employees match the filters.</div>';
    $('prDepts').querySelectorAll('tr[data-dept]').forEach((tr) => tr.addEventListener('click', () => { S.f.dept = S.f.dept === tr.dataset.dept ? '' : tr.dataset.dept; S.manual = false; S.pickPage = 1; S.regPage = 1; refresh(); }));
  }

  // ------------------------------------------------------------------ employee picker (server-side paging)
  async function renderPicker() {
    const r = await get('/api/promo/register?' + qs({ page: S.pickPage, pageSize: 12, sort: 'code', dir: 'asc' }));
    S.picker = r; S.pickPage = r.page;
    $('prPickInfo').textContent = `${r.total} matching · ${r.totalInDepartment} in ${S.f.dept || 'all departments'} · ${r.totalAll} in total`;
    $('prPicker').innerHTML = r.rows.length ? r.rows.map((x) => `<div class="pr-pick" data-code="${esc(x.code)}"><input type="checkbox" ${S.selected.includes(x.code) ? 'checked' : ''} data-code="${esc(x.code)}" /><span class="nm"><strong>${esc(x.code)}</strong> ${x.name ? esc(x.name) : '<em>(no name)</em>'} · ${esc(x.dept)}</span><span>G${esc(x.currentGrade ?? '—')}</span><span class="pr-badge ${x.status}">${esc({ PROMOTED: 'Promoted', NOT_PROMOTED: 'Not promoted', NO_HISTORY: 'No history', INCOMPLETE: 'Incomplete' }[x.status])}</span></div>`).join('') : '<div class="exec-empty" style="height:80px">No employees match the filters.</div>';
    $('prPickPager').innerHTML = `<button type="button" id="prPickPrev" ${r.page <= 1 ? 'disabled' : ''}>‹ Prev</button> Page ${r.page} of ${r.pages} <button type="button" id="prPickNext" ${r.page >= r.pages ? 'disabled' : ''}>Next ›</button>`;
    $('prPickPrev').onclick = () => { S.pickPage--; renderPicker(); }; $('prPickNext').onclick = () => { S.pickPage++; renderPicker(); };
    $('prPicker').querySelectorAll('.pr-pick').forEach((row) => row.addEventListener('click', (e) => { const code = row.dataset.code; if (e.target.tagName !== 'INPUT') { loadDetail(code); return; } toggleSelect(code, e.target.checked); }));
  }
  function toggleSelect(code, on) {
    if (!S.manual) { S.manual = true; }
    if (on && !S.selected.includes(code)) { if (S.selected.length >= S.limit) { $('prChartNote').textContent = `The chart shows at most ${S.limit} employees (change "Chart limit" to compare more).`; renderPicker(); return; } S.selected.push(code); }
    if (!on) S.selected = S.selected.filter((c) => c !== code);
    reloadChart();
  }
  async function reloadChart() {
    if (!S.selected.length) { S.prog = null; drawChart(); renderLegend(); return; }
    S.prog = await get('/api/promo/progression?' + qs({ codes: S.selected.join(','), limit: S.limit, trim: 1 }));
    drawChart(); renderLegend();
    if (!S.detail || !S.selected.includes(S.detail)) loadDetail(S.selected[0]);
  }

  // ------------------------------------------------------------------ legend + chart
  function renderLegend() {
    const prog = S.prog; const el = $('prLegend');
    const total = S.picker ? S.picker.total : 0;
    $('prCounts').textContent = `${prog ? prog.shown : 0} shown in chart (limit ${S.limit}) · ${total} match the filters · ${S.sum ? S.sum.totals.employeesInDepartment : 0} in ${S.f.dept || 'all departments'}`;
    if (!prog || !prog.employees.length) { el.innerHTML = '<span class="exec-note">No employee selected for the chart.</span>'; return; }
    el.innerHTML = prog.employees.map((e) => `<span class="pr-chip ${S.detail === e.code ? 'sel' : ''}" style="--cc:${colorOf(e.code)}" data-code="${esc(e.code)}"><i style="background:${colorOf(e.code)}"></i>${esc(e.code)} ${esc(e.name || '')}<b data-rm="${esc(e.code)}" title="Remove from chart">×</b></span>`).join('');
    el.querySelectorAll('.pr-chip').forEach((c) => c.addEventListener('click', (ev) => { const rm = ev.target.getAttribute('data-rm'); if (rm) { S.manual = true; S.selected = S.selected.filter((x) => x !== rm); reloadChart(); renderPicker(); return; } loadDetail(c.dataset.code); drawChart(); }));
  }
  function drawChart() {
    const host = $('prChart'), prog = S.prog;
    if (!prog || !prog.employees.length) { host.innerHTML = '<div class="exec-empty">No employees match the filters, or none is selected for comparison.</div>'; $('prChartNote').textContent = ''; return; }
    const W = Math.max(320, host.clientWidth || 640), H = 400, pad = { l: 52, r: 18, t: 22, b: 40 };
    const years = prog.financialYears;
    const grades = prog.employees.flatMap((e) => e.years.map((y) => (y.grade === null ? null : Number(y.grade)))).filter((g) => g !== null);
    const scale = prog.gradeScale.map(Number);
    const lo = Math.min(scale.length ? scale[0] : 1, ...grades), hi = Math.max(scale.length ? scale[scale.length - 1] : 2.9, ...grades);
    const step = hi - lo > 3.5 ? 0.5 : 0.1;
    const ticks = []; for (let g = Math.ceil(lo / step) * step; g <= hi + 1e-9; g += step) ticks.push(Math.round(g * 10) / 10);
    const x = (i) => pad.l + (years.length === 1 ? (W - pad.l - pad.r) / 2 : ((W - pad.l - pad.r - 30) * i) / (years.length - 1)) + 15;
    const y = (g) => pad.t + (H - pad.t - pad.b) * (1 - (g - lo) / (hi - lo || 1));
    const base = H - pad.b;
    const n = prog.employees.length;
    const grid = ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="#E6EEF5"/><text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" class="ax">${t.toFixed(1)}</text>`).join('')
      + years.map((fy, i) => `<text x="${x(i)}" y="${H - pad.b + 20}" text-anchor="middle" class="ax">${esc(fy)}</text>`).join('')
      + `<text transform="translate(12,${(pad.t + base) / 2}) rotate(-90)" text-anchor="middle" class="ax">Employee grade</text>`;
    const series = prog.employees.map((e, si) => {
      const col = colorOf(e.code), dy = (si - (n - 1) / 2) * Math.min(2.2, 14 / n), sel = S.detail === e.code;
      let path = '', run = [];
      const flush = () => { if (run.length > 1) path += 'M' + run.map((p) => p.join(',')).join(' L'); run = []; };
      e.years.forEach((yr, i) => { if (yr.grade === null) { flush(); return; } run.push([x(i), y(Number(yr.grade)) + dy]); }); flush();
      const tipBase = `${e.code} ${e.name || ''} · ${e.dept}`;
      const pts = e.years.map((yr, i) => {
        const cx = x(i);
        if (yr.grade === null) return `<g class="pt" data-code="${esc(e.code)}" data-tip="${esc(tipBase + '\nFY ' + yr.fy + '\nNo grade recorded\n' + (yr.reason || ''))}"><text x="${cx}" y="${base - 6 - si * 9}" text-anchor="middle" style="fill:#9DB4C7;font-size: 16px;font-weight:700">×</text></g>`;
        const cy = y(Number(yr.grade)) + dy;
        const tip = `${tipBase}\nFY ${yr.fy}: grade ${yr.grade}\n` + (yr.state === 'CARRIED' ? 'Carried forward from FY ' + yr.carriedFrom + ' (no record this year)' : yr.promoted ? `PROMOTION ${yr.previousGrade} → ${yr.newGrade}\nVerified from promotion history\nEffective: FY ${yr.fy} (exact date not recorded)` : yr.decrease ? 'Grade decrease recorded (not a promotion)' : (yr.previousGrade ? 'Recorded - grade unchanged' : 'First recorded grade'));
        if (yr.promoted) return `<g class="pt" data-code="${esc(e.code)}" data-tip="${esc(tip)}"><circle cx="${cx}" cy="${cy}" r="9.5" fill="${GREEN}" stroke="#FFFFFF" stroke-width="2"/><text x="${cx}" y="${cy + 4}" text-anchor="middle" style="fill:#FFFFFF;font-size: 14.5px;font-weight:800">P</text></g>`;
        return `<g class="pt" data-code="${esc(e.code)}" data-tip="${esc(tip)}"><circle cx="${cx}" cy="${cy}" r="${sel ? 5.5 : 4.5}" fill="${yr.state === 'CARRIED' ? '#FFFFFF' : col}" stroke="${col}" stroke-width="2" ${yr.state === 'CARRIED' ? 'opacity="0.8"' : ''}/></g>`;
      }).join('');
      return `<g><path d="${path}" fill="none" stroke="${col}" stroke-width="${sel ? 3.4 : 2.2}" stroke-linejoin="round" opacity="${S.detail && !sel ? 0.75 : 1}"/><path class="ln" data-code="${esc(e.code)}" d="${path}" fill="none" stroke="transparent" stroke-width="14" data-tip="${esc(tipBase + '\nClick to open the full promotion history')}"/>${pts}</g>`;
    }).join('');
    host.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Grade progression">${grid}${series}</svg>`;
    host.querySelectorAll('[data-code]').forEach((el) => el.addEventListener('click', () => { loadDetail(el.getAttribute('data-code')); drawChart(); }));
    $('prChartNote').textContent = `Showing ${prog.shown} of ${S.picker ? S.picker.total : prog.shown} matching employees${prog.notShownDueToLimit ? ` (${prog.notShownDueToLimit} selected employee(s) not drawn because of the limit)` : ''}. Hollow points = carried forward, × = no recorded grade, green P = verified promotion.${prog.trimmedBefore ? ` Years before ${prog.trimmedBefore} are hidden because none of the shown employees has a recorded grade then (the period filter still starts at ${prog.period.from}).` : ''}`;
  }

  // ------------------------------------------------------------------ employee detail
  function renderDetail(d) {
    const el = $('prDetail');
    if (!d) { el.innerHTML = '<div class="exec-empty">Select an employee to see the complete promotion history.</div>'; return; }
    const NA = '<span style="color:#9A6A00;font-style:italic">Not available</span>';
    el.innerHTML = `<h4>${esc(d.name || d.code)} <small style="font-weight:500;color:#5C7A92">(${esc(d.code)})</small></h4>
      <span class="pr-badge ${d.status}">${esc(d.statusLabel)}</span> <small style="color:#5C7A92">for ${esc(d.statusPeriod.from)} to ${esc(d.statusPeriod.to)}</small>
      <dl class="pr-facts">
        <dt>Department</dt><dd>${esc(d.dept)}</dd>
        <dt>Date of joining (DOP)</dt><dd>${d.dateOfJoining ? esc(d.dateOfJoining) : NA}</dd>
        <dt>Current designation</dt><dd>${NA}</dd>
        <dt>Current grade</dt><dd>${esc(d.currentGrade ?? '—')} <small style="font-weight:400;color:#5C7A92">(Employee Master - used by every module; latest in promotion history: ${esc(d.latestPromotionGrade ?? '—')})</small></dd>
        <dt>Previous grade</dt><dd>${d.previousGrade ? esc(d.previousGrade) : NA}</dd>
        <dt>Total promotion events</dt><dd>${d.totalPromotionEvents}</dd>
        <dt>Last promotion</dt><dd>${d.lastPromotion ? 'FY ' + esc(d.lastPromotion.fy) + ' (' + esc(d.lastPromotion.previousGrade) + ' → ' + esc(d.lastPromotion.newGrade) + ')<br/><small style="font-weight:400;color:#5C7A92">exact date not recorded</small>' : 'None recorded'}</dd>
      </dl>
      ${d.incompleteReasons.length ? d.incompleteReasons.map((r) => `<div class="pr-flag">${esc(r)}</div>`).join('') : ''}
      ${d.dataQuality.map((r) => `<div class="pr-flag">${esc(r)}</div>`).join('')}
      <h5>Promotion timeline</h5>
      ${d.records.length ? `<ul class="pr-timeline">${d.records.map((r) => `<li class="${r.change === 'promotion' ? 'promo' : ''}"><strong>FY ${esc(r.fy)}</strong> · grade ${esc(r.grade)} ${r.change === 'promotion' ? '<span class="pr-badge PROMOTED">P</span> promoted from ' + esc(r.previousGrade) : '<small style="display:inline">(' + esc(r.change) + ')</small>'}<small>${r.change === 'promotion' ? 'Effective: FY ' + esc(r.fy) + ' (exact date not recorded) · designation: not available' : r.change === 'grade decrease' ? 'Grade decrease - not counted as a promotion' : ''}</small></li>`).join('')}</ul>` : '<div class="exec-note">No dated grade records exist for this employee.</div>'}
      <h5>Grade by financial year</h5>
      <table class="exec-tbl"><thead><tr><th>FY</th><th>Grade</th><th>Basis</th></tr></thead><tbody>${d.yearly.map((y) => `<tr><td>${esc(y.fy)}</td><td>${y.grade ? esc(y.grade) : '—'}${y.promoted ? ' <span class="pr-badge PROMOTED">P</span>' : ''}</td><td>${y.state === 'RECORDED' ? 'recorded' : y.state === 'CARRIED' ? 'carried forward from ' + esc(y.carriedFrom) : '<span class="na">missing - ' + esc(y.reason) + '</span>'}</td></tr>`).join('')}</tbody></table>`;
  }

  // ------------------------------------------------------------------ table view (server-side pagination + sorting)
  const COLS = [['code', 'Code'], ['name', 'Name'], ['dept', 'Department'], ['', 'Master grade'], ['grade', 'Current grade'], ['status', 'Status'], ['', 'In period'], ['events', 'Total events'], ['lastPromotion', 'Last promotion'], ['records', 'Records'], ['', 'Active'], ['', '']];
  async function renderRegister() {
    const r = await get('/api/promo/register?' + qs({ page: S.regPage, pageSize: S.regPageSize, sort: S.sort, dir: S.dir }));
    S.regPage = r.page;
    $('prRegInfo').textContent = `${r.total} matching · ${r.totalInDepartment} in ${S.f.dept || 'all departments'} · ${r.totalAll} in total`;
    const head = COLS.map(([k, l]) => (k ? `<th class="pr-sort" data-sort="${k}">${l}${S.sort === k ? (S.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>` : `<th>${l}</th>`)).join('');
    $('prRegister').innerHTML = `<table class="exec-tbl"><thead><tr>${head}</tr></thead><tbody>${r.rows.map((x) => `<tr class="${S.detail === x.code ? 'sel' : ''}" data-code="${esc(x.code)}"><td>${esc(x.code)}</td><td>${x.name ? esc(x.name) : '<span class="na">no name</span>'}</td><td>${esc(x.dept)}${x.inMaster ? '' : ' <span class="na">(not in master)</span>'}</td><td>${esc(x.masterGrade ?? '—')}</td><td>${esc(x.currentGrade ?? '—')}${x.masterGradeDiffers ? ' <span class="na" title="Differs from the Employee Master grade">!</span>' : ''}</td><td><span class="pr-badge ${x.status}" title="${esc(x.reasons.join('; '))}">${esc(x.statusLabel)}</span></td><td class="r">${x.promotionsInPeriod}</td><td class="r">${x.totalPromotions}</td><td>${x.lastPromotionFy ? esc(x.lastPromotionFy) : '—'}</td><td class="r">${x.records}</td><td>${x.active ? 'Yes' : 'No'}</td><td><button type="button" class="pr-btn" data-chart="${esc(x.code)}">Show in chart</button></td></tr>`).join('') || '<tr><td colspan="12" style="text-align:center;padding:16px">No employees match the filters.</td></tr>'}</tbody></table>`;
    $('prRegPager').innerHTML = `Rows per page <select id="prPs">${[25, 50, 100, 200].map((n) => `<option ${n === S.regPageSize ? 'selected' : ''}>${n}</option>`).join('')}</select> <button type="button" id="prRegPrev" ${r.page <= 1 ? 'disabled' : ''}>‹ Prev</button> Page ${r.page} of ${r.pages} <button type="button" id="prRegNext" ${r.page >= r.pages ? 'disabled' : ''}>Next ›</button>`;
    $('prPs').onchange = (e) => { S.regPageSize = Number(e.target.value); S.regPage = 1; renderRegister(); };
    $('prRegPrev').onclick = () => { S.regPage--; renderRegister(); }; $('prRegNext').onclick = () => { S.regPage++; renderRegister(); };
    $('prRegister').querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => { if (S.sort === th.dataset.sort) S.dir = S.dir === 'asc' ? 'desc' : 'asc'; else { S.sort = th.dataset.sort; S.dir = 'asc'; } renderRegister(); }));
    $('prRegister').querySelectorAll('tbody tr[data-code]').forEach((tr) => tr.addEventListener('click', (e) => { if (e.target.closest('[data-chart]')) return; S.detail = tr.dataset.code; setView('line', tr.dataset.code, true); }));
    $('prRegister').querySelectorAll('[data-chart]').forEach((b) => b.addEventListener('click', () => { const c = b.dataset.chart; S.manual = true; if (!S.selected.includes(c)) S.selected = [c, ...S.selected].slice(0, S.limit); setView('line', c, false); }));
  }

  // ------------------------------------------------------------------ view switch + bindings
  async function setView(v, code, solo) {
    S.view = v;
    $('prLineView').hidden = v !== 'line'; $('prTableView').hidden = v !== 'table';
    $('prViewSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    if (code) { if (solo) { S.manual = true; S.selected = [code]; } S.detail = code; }
    if (v === 'table') await renderRegister(); else { await lineView(); }
  }
  function onFilter(fn) { return (e) => { fn(e.target.value); S.manual = false; S.pickPage = 1; S.regPage = 1; refresh(); }; }
  function bind() {
    $('prFrom').addEventListener('change', onFilter((v) => { S.f.from = v; }));
    $('prTo').addEventListener('change', onFilter((v) => { S.f.to = v; }));
    $('prDept').addEventListener('change', onFilter((v) => { S.f.dept = v; }));
    $('prGrade').addEventListener('change', onFilter((v) => { S.f.grade = v; }));
    $('prStatus').addEventListener('change', onFilter((v) => { S.f.status = v; }));
    $('prLimit').addEventListener('change', (e) => { S.limit = Number(e.target.value); S.manual = false; refresh(); });
    let t; $('prQ').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { S.f.q = e.target.value.trim(); S.manual = false; S.pickPage = 1; S.regPage = 1; refresh(); }, 300); });
    $('prReset').addEventListener('click', () => { S.f = { from: '', to: '', dept: '', grade: '', status: '', q: '' }; S.manual = false; S.pickPage = 1; S.regPage = 1; refresh(); });
    $('prViewSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setView(b.dataset.v); });
    $('prSelPage').addEventListener('click', () => { if (!S.picker) return; S.manual = true; S.picker.rows.forEach((r) => { if (!S.selected.includes(r.code) && S.selected.length < S.limit) S.selected.push(r.code); }); reloadChart(); renderPicker(); });
    $('prClear').addEventListener('click', () => { S.manual = true; S.selected = []; S.detail = null; reloadChart(); renderPicker(); renderDetail(null); });
    $('prAuto').addEventListener('click', () => { S.manual = false; refresh(); });
    $('prCsv').addEventListener('click', () => { window.location.href = '/api/promo/export?format=csv&' + qs(); });
    $('prXlsx').addEventListener('click', () => { window.location.href = '/api/promo/export?format=xlsx&' + qs(); });
    const dash = $('promotion-history'), tipEl = $('prTip');
    dash.addEventListener('mousemove', (e) => {
      const t2 = e.target.closest('[data-tip]');
      if (!t2) { tipEl.hidden = true; return; }
      tipEl.innerHTML = esc(t2.getAttribute('data-tip')).replace(/\n/g, '<br>'); tipEl.hidden = false;
      const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      tipEl.style.left = Math.min(window.innerWidth - w - 8, e.clientX + 14) + 'px'; tipEl.style.top = Math.min(window.innerHeight - h - 8, e.clientY + 14) + 'px';
    });
    dash.addEventListener('mouseleave', () => { tipEl.hidden = true; });
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (S.prog && $('promotion-history').classList.contains('active') && S.view === 'line') drawChart(); }, 200); });
  }

  window.loadPromotionHistory = window.loadPromoDashboard;
})();
