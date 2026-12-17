/**
 * Module Comparison - Executive Financial Analysis (separate page).
 * Reads ONLY saved Salary Simulation results through /api/fin-compare/data (all modules, one financial year, optional Department / Grade filter).
 * Nothing is recalculated here. Confirming a module records it through /api/fin-compare/confirm; Final Model Selection then approves it.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v) => (v === null || v === undefined ? '—' : (v < 0 ? '−₹' : '₹') + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Math.abs(v)));
  const sinr = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + inr(v));
  const spc = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Number(v)).toFixed(2) + '%');
  const pct1 = (v) => Number(v).toFixed(1) + '%';
  const short = (v) => (v >= 1e7 ? '₹' + (v / 1e7).toFixed(2) + ' Cr' : v >= 1e5 ? '₹' + (v / 1e5).toFixed(2) + ' L' : inr(v));
  const dt = (s) => String(s || '').replace('T', ' ').slice(0, 16);
  const TYPE = (m) => (m.type === 'FIXED' ? 'VALUE' : 'PERCENT');
  const incVal = (m) => (m.value === null || m.value === undefined || m.value === '' ? 'not set' : (m.type === 'FIXED' ? inr(m.value) : Number(m.value) + '%'));
  const code = (m) => String(m.name || m.label); // saved module name (never a list position)
  const optLabel = (m) => `${code(m)} – ${TYPE(m)} (${incVal(m)})`;
  const STATUS = { CURRENT: 'Current', OUTDATED: 'Outdated', NOT_CALCULATED: 'Not Calculated', NOT_READY: 'Not Calculated' };
  const COLORS = ['#123B63', '#0872C5', '#5BB6EA', '#2E9E5B', '#F0A860', '#8E6FD1', '#B3261E', '#6C7F90'];
  const XC = { meta: null, fy: '', dept: '', grade: '', loc: '', basis: 1, data: null, sel: null, gradeMod: null, ready: false };
  const savedUser = () => { try { return Number(localStorage.getItem('tvs.fc.user')) || null; } catch { return null; } };
  let actingId = savedUser();

  async function api(path, body, uid) {
    const opt = { headers: {} };
    if (uid) opt.headers['X-User-Id'] = String(uid);
    if (body !== undefined) { opt.method = 'POST'; opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(path, opt); const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.data = j; throw e; }
    return j;
  }
  const go = (page) => { if (typeof navigateTo === 'function') navigateTo(page); };
  const filtered = () => !!(XC.dept || XC.grade || XC.loc);

  window.loadModuleComparison = async function loadModuleComparison() {
    if (!XC.ready) { XC.ready = true; bind(); }
    try { await loadMeta(); await load(); } catch (e) { $('xcNotice').innerHTML = `<div class="xc-banner err"><strong>Could not load the comparison:</strong> ${esc(e.message)}</div>`; }
  };

  // ------------------------------------------------------------------ filters
  async function loadMeta() {
    const m = await api('/api/salary-calc/meta'); XC.meta = m;
    if (!XC.fy || !m.financialYears.includes(XC.fy)) XC.fy = m.financialYears[0] || '';
    $('xcFy').innerHTML = m.financialYears.map((f) => `<option ${f === XC.fy ? 'selected' : ''}>${esc(f)}</option>`).join('') || '<option value="">No salary records</option>';
    const opts = (list, all, cur) => `<option value="">${all}</option>` + list.map((v) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(v)}</option>`).join('');
    $('xcDept').innerHTML = opts(m.departments, 'All Departments', XC.dept); $('xcGrade').innerHTML = opts(m.grades, 'All Grades', XC.grade);
    $('xcLocWrap').hidden = !m.locationAvailable; if (m.locationAvailable) $('xcLoc').innerHTML = opts(m.locations, 'All Locations', XC.loc);
    $('xcBasis').value = String(XC.basis);
  }
  async function load() {
    $('xcFyChip').textContent = XC.fy || '—';
    if (!XC.fy) { XC.data = null; ['xcNotice', 'xcCards', 'xcTable', 'xcCharts', 'xcFinal'].forEach((id) => { $(id).innerHTML = ''; }); $('xcNotice').innerHTML = '<div class="xc-banner warn">No financial year with salary records was found.</div>'; return; }
    const q = new URLSearchParams({ fy: XC.fy, basis: XC.basis, dept: XC.dept, grade: XC.grade });
    XC.data = await api('/api/fin-compare/data?' + q);
    render();
    if (window.mountCalcReport) window.mountCalcReport('module-comparison', XC.fy);
  }
  const U = () => XC.data.modules.filter((m) => m.usable);
  const V = () => XC.data.modules.filter((m) => m.usable && m.complete); // valid for cost comparison: fully calculated
  const sk = (m, k) => m.summary['ctc' + (k || XC.basis)];
  const naText = (m) => (m.status === 'OUTDATED' ? 'Outdated' : m.status === 'CURRENT' ? 'No data for filter' : 'Not Calculated');
  const cost = (m) => sk(m).increment;

  function render() { renderNotice(); renderCards(); renderTable(); renderCharts(); renderFinal(); }

  // ------------------------------------------------------------------ limitations / status
  function renderNotice() {
    const d = XC.data, M = d.modules, st = d.status;
    const bad = M.filter((m) => !m.usable);
    let h = '';
    if (!M.length) h = '<div class="xc-banner warn">No active increment module exists. Create modules in <strong>Model Creation</strong> and calculate them in <strong>Salary Simulation</strong>.</div>';
    else if (!st.current) h = `<div class="xc-banner err"><strong>No module has current saved results for ${esc(d.fy)}${filtered() ? ' and the selected filters' : ''}</strong>, so there is nothing to compare. Calculate the modules in Salary Simulation.</div>`;
    else if (bad.length || st.populationMismatch) h = `<div class="xc-banner warn"><strong>Comparison is incomplete:</strong> ${st.current} of ${st.total} module(s) have current results. Excluded: ${bad.map((m) => `${esc(optLabel(m))} <em>(${naText(m)})</em>`).join(', ') || 'none'}.${st.populationMismatch ? ` The modules were calculated on different employee populations (${st.populations.join(' vs ')} eligible employees) - recalculate so they match.` : ''}</div>`;
    if (filtered()) h += `<div class="xc-banner">Filtered view: ${[XC.dept && 'Department ' + esc(XC.dept), XC.grade && 'Grade ' + esc(XC.grade)].filter(Boolean).join(' · ')}. All cards, tables and charts use the same filtered employees. Confirming a module applies to all employees, so clear the filters to confirm.</div>`;
    $('xcNotice').innerHTML = h;
  }

  // ------------------------------------------------------------------ 5. executive cards
  function renderCards() {
    const d = XC.data, M = d.modules, u = U(), v = V(), k = d.basis;
    const lo = v.length ? v.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : null, hi = v.length ? v.reduce((a, b) => (cost(b) > cost(a) ? b : a)) : null;
    const modCard = (title, m, cls, note) => `<div class="xc-card ${cls}"><span class="xc-ct">${title}</span>${m ? `<b class="xc-cv">${esc(inr(cost(m)))}</b><div class="xc-cm"><strong>${esc(optLabel(m))}</strong> · ${esc(m.name)}</div><small>Total increment cost (CTC${k})${note ? ' · ' + esc(note) : ''}</small>` : `<b class="xc-cv xc-dash">—</b><small>${esc(note)}</small>`}</div>`;
    const why = !u.length ? 'No module has current results' : 'No fully calculated module';
    $('xcCards').innerHTML = `<div class="xc-card"><span class="xc-ct">Total Eligible Employees</span><b class="xc-cv">${u.length ? u[0].run.eligible : '—'}</b><small>${u.length ? 'FY ' + esc(d.fy) + (filtered() ? ' · filtered' : '') : 'Not available - no calculated module'}</small></div>
      ${modCard('Lowest Cost Module', lo, 'low', v.length === 1 ? 'only one comparable module' : '') || ''}${modCard('Highest Cost Module', hi, 'high', v.length === 1 ? 'only one comparable module' : '') || ''}
      <div class="xc-card"><span class="xc-ct">Modules Calculated</span><b class="xc-cv">${d.status.current} <i>of ${d.status.total}</i></b><small>${d.status.outdated ? d.status.outdated + ' outdated · ' : ''}${d.status.notCalculated ? d.status.notCalculated + ' not calculated' : 'current saved results'}</small></div>`;
    if (!lo) { $('xcCards').children[1].querySelector('small').textContent = why; $('xcCards').children[2].querySelector('small').textContent = why; }
  }

  // ------------------------------------------------------------------ 6. comparison table
  function renderTable() {
    const d = XC.data, M = d.modules, k = d.basis; if (!M.length) { $('xcTable').innerHTML = ''; return; }
    const v = V(), lo = v.length > 1 ? v.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : null;
    const na = (m) => `<td class="na">${naText(m)}</td>`;
    const fav = (m, n, f) => { const list = U().filter((x) => sk(x, n).employees); if (list.length < 2 || !sk(m, n).employees) return ''; const best = list.reduce((a, b) => (sk(b, n)[f] < sk(a, n)[f] ? b : a)); return best === m ? ' fav' : ''; };
    const money = (n, f, fmt, favourable) => (m) => { if (!m.usable) return na(m); const x = sk(m, n); if (!x.employees) return '<td class="na">Formula Pending</td>'; return `<td class="${favourable ? fav(m, n, f).trim() : ''}">${esc(fmt(x[f]))}${x.employees < m.run.eligible ? `<br/><small>${x.employees} of ${m.run.eligible} employees</small>` : ''}</td>`; };
    const grp = (title) => `<tr class="xc-grp"><th colspan="${M.length + 1}">${title}</th></tr>`;
    const row = (label, fn, cls) => `<tr class="${cls || ''}"><td class="l">${esc(label)}</td>${M.map(fn).join('')}</tr>`;
    const body = [
      grp('Module Configuration'),
      row('Increment Type', (m) => `<td>${TYPE(m)}</td>`), row('Configured Increment Value', (m) => `<td>${esc(incVal(m))}</td>`), row('Eligible Employees', (m) => (m.usable ? `<td>${m.run.eligible}</td>` : na(m))),
      ...[1, 2, 3].flatMap((n) => [grp(`CTC${n} Analysis`), row(`Current Annual CTC${n}`, money(n, 'current', inr)), row(`Proposed Annual CTC${n}`, money(n, 'proposed', inr)), row(`Total Increment Amount – CTC${n}`, money(n, 'increment', sinr, true))]),
      grp('Overall Financial Impact'),
      row(`Total Increment Cost (CTC${k})`, (m) => (m.usable ? `<td>${esc(inr(cost(m)))}${lo === m ? '<br/><span class="xc-lowtag">▼ Lowest cost</span>' : ''}</td>` : na(m)), 'xc-key'),
      row(`Overall Increment Percentage (CTC${k})`, (m) => (m.usable ? `<td>${esc(spc(sk(m).pct))}</td>` : na(m)), 'xc-key'),
    ].join('');
    const head = M.map((m) => `<th><span class="xc-mh">${esc(optLabel(m))}</span><small>${esc(m.name)}</small><span class="xc-st ${m.status}">${STATUS[m.status]}</span>${m.usable ? '' : `<button type="button" class="secondary-btn xc-open" data-id="${m.id}">${m.status === 'OUTDATED' ? 'Recalculate' : 'Calculate'} in Salary Simulation →</button>`}</th>`).join('');
    $('xcTable').innerHTML = `<div class="xc-panel"><div class="xc-ph"><h4>Module-wise Financial Comparison</h4><span>Saved results · FY ${esc(d.fy)} · totals are sums of the employee-level results${filtered() ? ' (filtered)' : ''} · CTC1, CTC2 and CTC3 are alternative measures and are never added together</span></div><div class="xc-scroll"><table class="xc-tbl"><thead><tr><th class="l">Financial Metric</th>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
    $('xcTable').querySelectorAll('.xc-open').forEach((b) => b.addEventListener('click', () => { if (typeof openSalarySimulationFor === 'function') openSalarySimulationFor(XC.fy, b.dataset.id); }));
  }

  // ------------------------------------------------------------------ 7. charts
  function renderCharts() {
    const d = XC.data, u = U(), k = d.basis;
    if (!u.length) { $('xcCharts').innerHTML = '<div class="xc-panel"><div class="sim-empty">No module has current saved results, so there is nothing to chart. Charts never show uncalculated modules.</div></div>'; return; }
    const v = V(), lo = v.length > 1 ? v.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : null, hi = v.length > 1 ? v.reduce((a, b) => (cost(b) > cost(a) ? b : a)) : null;
    const colorOf = (m) => (m === lo ? '#2E9E5B' : m === hi ? '#B3261E' : '#123B63');
    // chart 1: total increment cost by module, exact value above each bar
    const W1 = 760, H1 = 270, L1 = 20, B1 = 56, T1 = 30, slot1 = (W1 - L1 * 2) / u.length, bw1 = Math.min(90, slot1 * 0.55), mx1 = Math.max(1, ...u.map(cost));
    const bars1 = u.map((m, i) => { const h = ((H1 - B1 - T1) * Math.max(0, cost(m))) / mx1, x = L1 + i * slot1 + (slot1 - bw1) / 2, y = H1 - B1 - h; return `<rect x="${x}" y="${y}" width="${bw1}" height="${h}" rx="3" fill="${colorOf(m)}"><title>${esc(optLabel(m))}: ${esc(inr(cost(m)))}</title></rect><text x="${x + bw1 / 2}" y="${y - 7}" text-anchor="middle" font-size="13" font-weight="700" fill="#123B63">${esc(inr(cost(m)))}</text><text x="${x + bw1 / 2}" y="${H1 - 34}" text-anchor="middle" font-size="13" font-weight="700" fill="#123B63">${esc(code(m))}</text><text x="${x + bw1 / 2}" y="${H1 - 18}" text-anchor="middle" font-size="11" fill="#5B7A96">${esc(TYPE(m))} (${esc(incVal(m))})</text>${m === lo ? `<text x="${x + bw1 / 2}" y="${H1 - 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#2E9E5B">▼ Lowest cost</text>` : m === hi ? `<text x="${x + bw1 / 2}" y="${H1 - 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#B3261E">▲ Highest cost</text>` : ''}`; }).join('');
    const c1 = `<div class="xc-chart"><h5>Total Increment Cost by Module (CTC${k})</h5><svg viewBox="0 0 ${W1} ${H1}" role="img"><line x1="${L1}" y1="${H1 - B1}" x2="${W1 - L1}" y2="${H1 - B1}" stroke="#C9DCEA"/>${bars1}</svg></div>`;
    // chart 2: current vs proposed CTC1 / CTC2 / CTC3
    const mini = (n) => { const W = 360, H = 230, L = 8, B = 46, T = 22, slot = (W - L * 2) / u.length, bw = Math.min(30, slot * 0.36), mx = Math.max(1, ...u.flatMap((m) => [sk(m, n).current, sk(m, n).proposed]));
      const bars = u.map((m, i) => { const y = sk(m, n), x0 = L + i * slot + (slot - bw * 2 - 3) / 2, hc = ((H - B - T) * y.current) / mx, hp = ((H - B - T) * y.proposed) / mx; return `<rect x="${x0}" y="${H - B - hc}" width="${bw}" height="${hc}" fill="#9DB8CC"><title>${esc(code(m))} current: ${esc(inr(y.current))}</title></rect><rect x="${x0 + bw + 3}" y="${H - B - hp}" width="${bw}" height="${hp}" fill="#123B63"><title>${esc(code(m))} proposed: ${esc(inr(y.proposed))}</title></rect><text x="${x0 + bw + 1}" y="${H - B - Math.max(hc, hp) - 5}" text-anchor="middle" font-size="10.5" fill="#123B63">${esc(short(y.proposed))}</text><text x="${x0 + bw + 1}" y="${H - 28}" text-anchor="middle" font-size="12" font-weight="700" fill="#123B63">${esc(code(m))}</text>`; }).join('');
      return `<div class="xc-chart"><h5>Annual CTC${n}: Current vs Proposed</h5><svg viewBox="0 0 ${W} ${H}" role="img"><line x1="${L}" y1="${H - B}" x2="${W - L}" y2="${H - B}" stroke="#C9DCEA"/>${bars}<g transform="translate(${L},${H - 12})"><rect width="10" height="10" fill="#9DB8CC"/><text x="14" y="9" font-size="11" fill="#173B5E">Current</text><rect x="72" width="10" height="10" fill="#123B63"/><text x="86" y="9" font-size="11" fill="#173B5E">Proposed</text></g></svg></div>`; };
    // chart 3: department-wise horizontal bars (one bar per module)
    const depts = d.departments, mx3 = Math.max(1, ...depts.flatMap((g) => u.map((m) => (g.perModule[m.id] ? g.perModule[m.id].increment : 0))));
    const c3 = `<div class="xc-chart"><h5>Department-wise Increment Cost (CTC${k})</h5><div class="xc-legend">${u.map((m, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(code(m))}</span>`).join('')}</div>${depts.length ? depts.map((g) => `<div class="xc-dgrp"><b>${esc(g.name)}</b>${u.map((m, i) => { const x = g.perModule[m.id], val = x ? x.increment : 0; return `<div class="xc-hrow"><div class="xc-hbar"><i style="width:${Math.max(0.5, (Math.max(0, val) / mx3) * 100)}%;background:${COLORS[i % COLORS.length]}"></i></div><span>${esc(inr(val))}</span></div>`; }).join('')}</div>`).join('') : '<div class="sim-empty">No departments in the filtered data.</div>'}</div>`;
    // chart 4: grade-wise doughnut for the chosen module, with percentage contribution
    if (!XC.gradeMod || !u.some((m) => m.id === XC.gradeMod)) XC.gradeMod = (hi || lo || u[0]).id; // default to the module with the largest cost so the chart is informative
    const gm = u.find((m) => m.id === XC.gradeMod), slices = d.grades.map((g, i) => ({ name: g.name, v: Math.max(0, (g.perModule[gm.id] || { increment: 0 }).increment), color: COLORS[i % COLORS.length] })), tot = slices.reduce((a, s) => a + s.v, 0);
    let off = 0; const R = 70, C = 2 * Math.PI * R;
    const ring = tot > 0 ? slices.filter((s) => s.v > 0).map((s) => { const len = (s.v / tot) * C, seg = `<circle r="${R}" cx="90" cy="90" fill="none" stroke="${s.color}" stroke-width="30" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 90 90)"><title>Grade ${esc(s.name)}: ${esc(inr(s.v))} (${pct1((s.v / tot) * 100)})</title></circle>`; off += len; return seg; }).join('') : `<circle r="${R}" cx="90" cy="90" fill="none" stroke="#E3EDF6" stroke-width="30"/>`;
    const c4 = `<div class="xc-chart"><div class="xc-c4h"><h5>Grade-wise Increment Cost (CTC${k})</h5><select id="xcGradeMod" aria-label="Module for the grade chart">${u.map((m) => `<option value="${m.id}" ${m.id === gm.id ? 'selected' : ''}>${esc(optLabel(m))}</option>`).join('')}</select></div>
      <div class="xc-donut"><svg viewBox="0 0 180 180" role="img">${ring}<text x="90" y="86" text-anchor="middle" font-size="11" fill="#5B7A96">Total</text><text x="90" y="104" text-anchor="middle" font-size="13" font-weight="700" fill="#123B63">${esc(short(tot))}</text></svg>
      <table class="xc-mini"><thead><tr><th>Grade</th><th>Increment</th><th>Share</th></tr></thead><tbody>${slices.map((s) => `<tr><td><i style="background:${s.color}"></i>${esc(s.name)}</td><td>${esc(inr(s.v))}</td><td>${tot > 0 ? pct1((s.v / tot) * 100) : '—'}</td></tr>`).join('')}</tbody></table></div>${tot > 0 ? '' : '<div class="xc-hint">This module has no increment cost for the selected filters.</div>'}</div>`;
    $('xcCharts').innerHTML = `<div class="xc-panel">${c1}</div><div class="xc-panel"><div class="xc-charts3">${[1, 2, 3].map(mini).join('')}</div></div><div class="xc-twocol">${c3}${c4}</div>`;
    $('xcGradeMod').addEventListener('change', (e) => { XC.gradeMod = Number(e.target.value); renderCharts(); });
  }

  // ------------------------------------------------------------------ 8. final increment module selection
  // the final model is selected and confirmed only in Final Model Selection; this page shows it for reference
  function renderFinal() {
    const d = XC.data;
    if (!d.modules.length) { $('xcFinal').innerHTML = ''; return; }
    $('xcFinal').innerHTML = window.tvsFinalStrip ? window.tvsFinalStrip(d.confirmation.active, d.fy) : '';
  }
  function closeModal() { $('xcModal').hidden = true; $('xcModalBack').hidden = true; }

  // ------------------------------------------------------------------ events
  function bind() {
    const reload = () => { load().catch((e) => { $('xcNotice').innerHTML = `<div class="xc-banner err">${esc(e.message)}</div>`; }); };
    $('xcFy').addEventListener('change', (e) => { XC.fy = e.target.value; XC.sel = null; reload(); });
    $('xcDept').addEventListener('change', (e) => { XC.dept = e.target.value; reload(); });
    $('xcGrade').addEventListener('change', (e) => { XC.grade = e.target.value; reload(); });
    $('xcLoc').addEventListener('change', (e) => { XC.loc = e.target.value; reload(); });
    $('xcBasis').addEventListener('change', (e) => { XC.basis = Number(e.target.value); reload(); });
    $('xcRefresh').addEventListener('click', async () => { try { await loadMeta(); await load(); } catch (e) { $('xcNotice').innerHTML = `<div class="xc-banner err">${esc(e.message)}</div>`; } });
    $('xcReset').addEventListener('click', () => { XC.dept = ''; XC.grade = ''; XC.loc = ''; $('xcDept').value = ''; $('xcGrade').value = ''; reload(); });
    $('xcModalBack').addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }
})();
