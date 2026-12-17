/**
 * Financial Comparison page (module-wise) + Final Module Recommendation & Confirmation, and the "confirmed module" panel on Final Model Selection.
 * Every figure comes from /api/fin-compare/* which reads the saved Salary Simulation results. Nothing is calculated in the browser except display formatting.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v) => (v === null || v === undefined ? '—' : (v < 0 ? '−₹' : '₹') + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Math.abs(v)));
  const pc = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2) + '%');
  const dt = (s) => String(s || '').replace('T', ' ').slice(0, 16);
  const short = (v) => (v >= 1e7 ? '₹' + (v / 1e7).toFixed(2) + ' Cr' : v >= 1e5 ? '₹' + (v / 1e5).toFixed(2) + ' L' : inr(v));
  const incVal = (m) => (m.value === null || m.value === undefined || m.value === '' ? 'not set' : (m.type === 'FIXED' ? inr(m.value) : Number(m.value) + '%'));
  const STATUS = { CURRENT: 'Current', OUTDATED: 'Outdated', NOT_CALCULATED: 'Not Calculated', NOT_READY: 'Not Calculated' };
  const FC = { fy: '', basis: 1, data: null, sel: null, ready: false };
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

  window.loadComparison = async function loadComparison() {
    if (!$('fcStatus')) return;
    if (!FC.ready) { FC.ready = true; bind(); }
    await load();
  };
  async function load() {
    try {
      FC.data = await api(`/api/fin-compare/data?fy=${encodeURIComponent(FC.fy)}&basis=${FC.basis}`);
      FC.fy = FC.data.fy; render();
      if (window.mountCalcReport) window.mountCalcReport('financial-comparison', FC.fy);
    } catch (e) { $('fcStatus').innerHTML = `<div class="fc-banner err">Could not load the comparison: ${esc(e.message)}</div>`; }
  }
  const used = () => FC.data.modules.filter((m) => m.usable);
  const sumK = (m, k) => m.summary['ctc' + (k || FC.basis)];

  function render() {
    const d = FC.data, s = d.status;
    $('fcFy').textContent = d.fy || '—';
    $('fcFySel').innerHTML = d.financialYears.map((f) => `<option ${f === d.fy ? 'selected' : ''}>${esc(f)}</option>`).join('') || '<option value="">No salary records</option>';
    $('fcBasis').value = String(d.basis);
    if (!d.modules.length) { $('fcStatus').innerHTML = '<div class="fc-banner warn">No active increment module exists. Create modules in <strong>Model Creation</strong>, then calculate them in <strong>Salary Simulation</strong>.</div>'; ['fcCards', 'fcCharts', 'fcDept', 'fcGrade', 'fcTable', 'fcFinal'].forEach((id) => { $(id).innerHTML = ''; }); return; }
    const kind = s.current === s.total && !s.populationMismatch ? 'ok' : 'warn';
    $('fcStatus').innerHTML = `<div class="fc-banner ${kind}"><strong>Comparison status:</strong> ${s.current} of ${s.total} module(s) have current, saved results for ${esc(d.fy)}${s.notCalculated ? ` · ${s.notCalculated} not calculated` : ''}${s.outdated ? ` · ${s.outdated} outdated` : ''}. ${s.current < s.total ? 'Only current results are compared; the others are excluded, never treated as zero.' : 'All modules are compared on the same financial year.'}${s.populationMismatch ? ` <strong>Warning:</strong> the modules were calculated on different employee populations (${s.populations.join(' vs ')} eligible employees) - recalculate so they match.` : ''}</div>
      <table class="fc-stable"><thead><tr><th>Module</th><th>Increment</th><th>Status</th><th>Last calculation</th><th>Successfully calculated</th><th>Not calculated</th><th>Note</th></tr></thead><tbody>${d.modules.map((m) => `<tr><td><strong>${esc(m.label)}</strong> · ${esc(m.name)}</td><td>${esc(incVal(m))}</td><td><span class="fc-st ${m.status}">${STATUS[m.status] || m.status}</span></td><td>${m.run ? esc(dt(m.run.calculatedAt)) : '—'}</td><td>${m.run && m.status === 'CURRENT' ? `${m.run.calculated}${m.run.formulaPending ? ' (+' + m.run.formulaPending + ' formula pending)' : ''} of ${m.run.eligible}` : (m.run ? 'n/a (' + (STATUS[m.status] || '').toLowerCase() + ')' : 'Not Calculated')}</td><td>${m.run && m.status === 'CURRENT' ? m.run.errors : '—'}</td><td>${esc((m.reasons || []).join(' ') || (m.status === 'NOT_CALCULATED' ? 'Calculate this module in Salary Simulation.' : ''))}</td></tr>`).join('')}</tbody></table>`;
    renderCards(); renderCharts(); renderGroups(); renderTable(); renderFinal();
  }

  // ------------------------------------------------------------------ module cards
  function renderCards() {
    const d = FC.data, k = d.basis;
    $('fcCards').innerHTML = d.modules.map((m) => {
      const head = `<h4><span>${esc(m.label)} – ${esc(m.name)}</span>${d.lowestId === m.id ? '<span class="fc-st CURRENT">Lowest cost</span>' : `<span class="fc-st ${m.status}">${STATUS[m.status]}</span>`}</h4><div class="sub">${esc(m.typeLabel)} · ${esc(incVal(m))} · basis ${esc(m.basisLabel)}</div>`;
      if (!m.usable) return `<div class="fc-card na">${head}<div class="fc-big" style="background:#6C7F90"><span>Total annual expenditure</span><b>${m.status === 'OUTDATED' ? 'Outdated' : 'Not Calculated'}</b><small>${m.status === 'OUTDATED' ? 'Saved results no longer match the configuration - recalculate in Salary Simulation.' : 'No figures are shown until this module is calculated.'}</small></div>${m.run ? `<div class="sub">Last calculation ${esc(dt(m.run.calculatedAt))}</div>` : ''}</div>`;
      const x = sumK(m);
      return `<div class="fc-card ${d.lowestId === m.id ? 'low' : ''}">${head}
        <div class="fc-big"><span>Total incremental annual expenditure (CTC${k})</span><b>${esc(inr(x.increment))}</b><small>Overall increment ${esc(pc(x.pct))}${m.diff && m.diff.vsLowest === 'HIGHER' ? ' · ' + esc(inr(m.diff.amount)) + ' above the lowest-cost module' : ''}${m.complete ? '' : ' · incomplete'}</small></div>
        <div class="fc-kv"><span>Eligible employees</span><b>${m.run.eligible}</b><span>Successfully calculated</span><b>${m.run.calculated}${m.run.formulaPending ? ' (+' + m.run.formulaPending + ' formula pending)' : ''}</b><span>Not calculated</span><b>${m.run.errors}</b><span>Last calculation</span><b>${esc(dt(m.run.calculatedAt))}</b></div>
        <dl><dt></dt><dt style="text-align:right">Current</dt><dt style="text-align:right">Proposed</dt>${[1, 2, 3].map((n) => { const y = sumK(m, n); return `<dt>Annual CTC${n}</dt><dd>${esc(inr(y.current))}</dd><dd>${esc(inr(y.proposed))}</dd>`; }).join('')}</dl></div>`;
    }).join('');
  }

  // ------------------------------------------------------------------ charts and cost difference
  function groupedBars(k) {
    const U = used(); if (!U.length) return '';
    const W = 360, H = 230, L = 10, B = 34, T = 22, n = U.length, slot = (W - L * 2) / n;
    const vals = U.flatMap((m) => [sumK(m, k).current, sumK(m, k).proposed]), mx = Math.max(1, ...vals), sc = (v) => ((H - B - T) * v) / mx;
    const bars = U.map((m, i) => { const y = sumK(m, k), x0 = L + i * slot + slot * 0.12, bw = slot * 0.36;
      return `<rect x="${x0}" y="${H - B - sc(y.current)}" width="${bw}" height="${sc(y.current)}" fill="#9DB8CC"><title>${esc(m.label)} current CTC${k}: ${esc(inr(y.current))}</title></rect><rect x="${x0 + bw + 2}" y="${H - B - sc(y.proposed)}" width="${bw}" height="${sc(y.proposed)}" fill="#1F4E79"><title>${esc(m.label)} proposed CTC${k}: ${esc(inr(y.proposed))}</title></rect>
        <text x="${x0 + bw}" y="${H - B - sc(Math.max(y.current, y.proposed)) - 5}" font-size="9" text-anchor="middle" fill="#1F3A52">${esc(short(y.proposed))}</text><text x="${x0 + bw}" y="${H - 18}" font-size="11" text-anchor="middle" fill="#1F4E79" font-weight="700">${esc(m.name)}${m.complete ? '' : '*'}</text><text x="${x0 + bw}" y="${H - 6}" font-size="9" text-anchor="middle" fill="#4F6F86">${esc(incVal(m))}</text>`; }).join('');
    return `<div class="fc-chart"><h5>Annual CTC${k}: current vs proposed</h5><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Current versus proposed annual CTC${k} by module"><line x1="${L}" y1="${H - B}" x2="${W - L}" y2="${H - B}" stroke="#C9DCEA"/>${bars}</svg></div>`;
  }
  function renderCharts() {
    const d = FC.data, U = used(), k = d.basis;
    if (!U.length) { $('fcCharts').innerHTML = '<div class="fc-panel"><h4>Company-level financial comparison</h4><div class="sim-empty">No module has current saved results for this financial year, so there is nothing to compare. Calculate the modules in <strong>Salary Simulation</strong> first.</div></div>'; return; }
    const mxInc = Math.max(1, ...U.map((m) => sumK(m).increment));
    const hbars = U.map((m) => `<div class="fc-hbar"><b>${esc(m.name)} · ${esc(m.name)}</b><div><i class="${d.lowestId === m.id ? 'low' : ''}" style="width:${Math.max(1, (sumK(m).increment / mxInc) * 100)}%"></i></div><span><strong>${esc(inr(sumK(m).increment))}</strong></span></div>`).join('');
    const low = d.modules.find((m) => m.id === d.lowestId);
    const diffRows = U.map((m) => `<tr><td class="l"><strong>${esc(m.label)}</strong> · ${esc(m.name)}</td><td>${esc(inr(sumK(m).increment))}</td><td>${m.diff ? (m.diff.vsLowest === 'LOWEST' ? '<span class="fc-st CURRENT">Lowest-cost module</span>' : esc(inr(m.diff.amount))) : '<span class="na">n/a</span>'}</td><td>${m.diff && m.diff.vsLowest !== 'LOWEST' ? esc(pc(m.diff.pct)) : (m.diff ? '0.00%' : '—')}</td><td class="l">${m.complete ? 'Valid' : 'Incomplete - not eligible as the baseline'}</td></tr>`).join('');
    $('fcCharts').innerHTML = `<div class="fc-panel"><h4>Company-level financial comparison</h4><div class="fc-sub">Annual CTC1, CTC2 and CTC3 are alternative measures of the same payroll - they are shown side by side and never added together. * = incomplete (some employees not calculated).</div>
      <div class="fc-charts3">${[1, 2, 3].map(groupedBars).join('')}</div><div class="fc-sub" style="margin-top:6px"><span style="display:inline-block;width:10px;height:10px;background:#9DB8CC"></span> Current &nbsp; <span style="display:inline-block;width:10px;height:10px;background:#1F4E79"></span> Proposed</div></div>
      <div class="fc-twocol"><div class="fc-panel"><h4>Increment expenditure comparison (CTC${k})</h4><div class="fc-sub">Total incremental annual company expenditure = sum of the employee-level annual increments.</div>${hbars}</div>
      <div class="fc-panel"><h4>Cost difference vs lowest-cost valid module</h4><div class="fc-sub">${low ? 'Baseline: ' + esc(low.label) + ' · ' + esc(low.name) + ' (' + esc(inr(sumK(low).increment)) + ')' : 'No valid (fully calculated) module is available as a baseline.'}</div><div class="fc-scroll"><table class="fc-tbl"><thead><tr><th class="l">Module</th><th>Incremental expenditure</th><th>Additional vs lowest</th><th>% difference</th><th class="l">Validity</th></tr></thead><tbody>${diffRows}</tbody></table></div></div></div>`;
  }

  // ------------------------------------------------------------------ department / grade tables
  function groupTable(list, title, what) {
    const U = used(), k = FC.data.basis; if (!U.length || !list.length) { return ''; }
    const head1 = `<tr><th class="grp l" rowspan="2">${what}</th><th class="grp" rowspan="2">Employees</th><th class="grp" rowspan="2">Current annual payroll (CTC${k})</th>${U.map((m) => `<th class="grp" colspan="2">${esc(m.name)} · ${esc(m.name)}</th>`).join('')}</tr>`;
    const head2 = `<tr>${U.map(() => '<th>Proposed payroll</th><th>Incremental expenditure</th>').join('')}</tr>`;
    const body = list.map((g) => `<tr><td class="l">${esc(g.name)}</td><td>${g.employees}</td><td>${esc(inr(g.current))}</td>${U.map((m) => { const x = g.perModule[m.id]; return x ? `<td>${esc(inr(x.proposed))}</td><td>${esc(inr(x.increment))}</td>` : '<td class="na">—</td><td class="na">—</td>'; }).join('')}</tr>`).join('');
    const tot = `<tr class="tot"><td class="l">Total</td><td>${FC.data.modules.find((m) => m.usable).run.calculated + FC.data.modules.find((m) => m.usable).run.formulaPending}</td><td>${esc(inr(sumK(U[0]).current))}</td>${U.map((m) => `<td>${esc(inr(sumK(m).proposed))}</td><td>${esc(inr(sumK(m).increment))}</td>`).join('')}</tr>`;
    return `<div class="fc-panel"><h4>${title}</h4><div class="fc-sub">Annual CTC${k} basis · employees with a calculated CTC${k} only · totals reconcile with the company totals above.</div><div class="fc-scroll"><table class="fc-tbl"><thead>${head1}${head2}</thead><tbody>${body}${tot}</tbody></table></div></div>`;
  }
  function renderGroups() { $('fcDept').innerHTML = groupTable(FC.data.departments, 'Department-wise financial impact', 'Department'); $('fcGrade').innerHTML = groupTable(FC.data.grades, 'Grade-wise financial impact', 'Grade'); }

  // ------------------------------------------------------------------ detailed table
  function renderTable() {
    const d = FC.data, M = d.modules; if (!M.length) { $('fcTable').innerHTML = ''; return; }
    const na = (m) => `<td class="na">${m.status === 'OUTDATED' ? 'Outdated' : 'Not Calculated'}</td>`;
    const money = (m, k, f, fmt) => { if (!m.usable) return na(m); const x = sumK(m, k); if (x.employees === 0) return '<td class="na">Formula Pending</td>'; const part = x.employees < m.run.eligible ? `<br/><small title="Employees with a calculated CTC${k}">${x.employees} of ${m.run.eligible} employees</small>` : ''; return `<td>${esc(fmt(x[f]))}${part}</td>`; };
    const rows = [
      ['Configured increment value', (m) => `<td>${esc(incVal(m))}</td>`], ['Increment type', (m) => `<td>${esc(m.typeLabel)}</td>`], ['Salary basis', (m) => `<td>${esc(m.basisLabel)}</td>`],
      ['Eligible employees', (m) => (m.usable ? `<td>${m.run.eligible}</td>` : na(m))], ['Successfully calculated employees', (m) => (m.usable ? `<td>${m.run.calculated}${m.run.formulaPending ? ' (+' + m.run.formulaPending + ' formula pending)' : ''}</td>` : na(m))],
      ...[1, 2, 3].flatMap((k) => [[`Current annual CTC${k}`, (m) => money(m, k, 'current', inr)], [`Proposed annual CTC${k}`, (m) => money(m, k, 'proposed', inr)], [`CTC${k} increment amount`, (m) => money(m, k, 'increment', inr)], [`CTC${k} increment percentage`, (m) => money(m, k, 'pct', pc)]]),
    ];
    const body = rows.map(([label, fn]) => `<tr><td class="l">${esc(label)}</td>${M.map(fn).join('')}</tr>`).join('');
    const key = `<tr class="key"><td class="l">Total incremental annual company expenditure (CTC${d.basis})</td>${M.map((m) => (m.usable ? `<td>${esc(inr(sumK(m).increment))}</td>` : na(m))).join('')}</tr>`;
    $('fcTable').innerHTML = `<div class="fc-panel"><h4>Detailed comparison table</h4><div class="fc-sub">Financial Metric × module. Formula Pending / Not Calculated / Outdated are shown as such - never as zero.</div><div class="fc-scroll"><table class="fc-tbl"><thead><tr><th class="l">Financial Metric</th>${M.map((m) => `<th>${esc(m.label)}<br/><small>${esc(m.name)}</small></th>`).join('')}</tr></thead><tbody>${key}${body}</tbody></table></div></div>`;
  }

  // ------------------------------------------------------------------ final module recommendation & confirmation
  // the final model is selected and confirmed only in Final Model Selection; this page shows it for reference
  function renderFinal() {
    const d = FC.data, c = d.confirmation;
    $('fcFinal').innerHTML = (window.tvsFinalStrip ? window.tvsFinalStrip(c.active, d.fy) : '') + historyHtml(c);
  }
  function historyHtml(c) {
    if (!c.history.length) return '';
    return `<div class="fc-panel"><h4>Confirmation history</h4><div class="fc-sub">Every confirmation is kept. A change supersedes the previous one.</div><div class="fc-scroll"><table class="fc-tbl"><thead><tr><th>#</th><th class="l">Module</th><th>Value</th><th>Calculation</th><th>Basis</th><th class="l">Confirmed by</th><th>When</th><th class="l">Remarks</th><th>Status</th></tr></thead><tbody>${c.history.map((h) => `<tr><td>${h.id}</td><td class="l">${esc(h.module_label)} · ${esc(h.module_name)}</td><td>${esc(h.increment_type === 'FIXED' ? inr(h.increment_value) : h.increment_value + '%')}</td><td>${esc(h.matrix_version)}<br/><small>${esc(dt(h.calculated_at))}</small></td><td>${esc(h.cost_basis)}</td><td class="l">${esc(h.confirmed_by)} (${esc(h.confirmed_role)})</td><td>${esc(dt(h.confirmed_at))}</td><td class="l">${esc(h.remarks)}</td><td><span class="fc-st ${h.status === 'CONFIRMED' ? 'CURRENT' : 'NOT_CALCULATED'}">${esc(h.status)}${h.approval_id ? ' · approval #' + h.approval_id : ''}</span></td></tr>`).join('')}</tbody></table></div></div>`;
  }
  function closeModal() { $('fcModal').hidden = true; $('fcModalBack').hidden = true; }

  function bind() {
    $('fcFySel').addEventListener('change', (e) => { FC.fy = e.target.value; FC.sel = null; load(); });
    $('fcBasis').addEventListener('change', (e) => { FC.basis = Number(e.target.value); load(); });
    $('fcRefresh').addEventListener('click', load);
    $('fcToSim').addEventListener('click', () => go('salary-simulation'));
    $('fcModalBack').addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }

  // ------------------------------------------------------------------ Final Model Selection: the module confirmed in Financial Comparison
  // employee-wise current and proposed salary of the confirmed model, from its saved Salary Simulation results (display only)
  async function employeeSalaries(a) {
    const host = $('fcEmpTable'); if (!host) return;
    try {
      let rows = [], page = 1, pages = 1;
      do { const r = await api(`/api/salary-calc/results?fy=${encodeURIComponent(a.fy)}&module=${a.module_id}&page=${page}&pageSize=200`); rows = rows.concat(r.rows || []); pages = (r.pagination && r.pagination.pages) || 1; page++; } while (page <= pages && page < 20);
      const n = (v) => (v === null || v === undefined ? '—' : esc(inr(v)));
      host.innerHTML = `<div class="fc-sub" style="margin-top:10px"><strong>Employee-wise salary</strong> · ${rows.length} employee(s) · monthly Basic and Gross, annual CTC1. Proposed values come from the confirmed model's saved results.</div><div class="fc-scroll fms-tall"><table class="fc-tbl fc-salgrp"><thead><tr><th class="l">Code</th><th class="l">Name</th><th class="l">Department</th><th>Grade</th><th class="g-cur">Current Basic</th><th class="g-prop">Proposed Basic</th><th class="g-cur">Current Gross</th><th class="g-prop">Proposed Gross</th><th class="g-cur">Current CTC1</th><th class="g-prop">Proposed CTC1</th><th class="l">Status</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="l">${esc(r.empcode)}</td><td class="l">${esc(r.name)}</td><td class="l">${esc(r.dept)}</td><td>${esc(r.grade)}</td><td class="g-cur">${n(r.cur_basic)}</td><td class="g-prop">${n(r.new_basic)}</td><td class="g-cur">${n(r.cur_gross)}</td><td class="g-prop">${n(r.new_gross)}</td><td class="g-cur">${n(r.cur_ctc1)}</td><td class="g-prop">${n(r.new_ctc1)}</td><td class="l">${esc(r.category || r.status)}</td></tr>`).join('')}</tbody></table></div>`;
    } catch (e) { host.innerHTML = `<div class="fc-banner err">${esc(e.message)}</div>`; }
  }
  let fmsBound = false;
  async function renderFmsPanel() {
    const host = $('fcConfirmedPanel'); if (!host) return;
    // the page's own handler reloads the model list when the year changes; refresh this panel for the same year afterwards
    if (!fmsBound && $('fmFy')) { fmsBound = true; $('fmFy').addEventListener('change', () => setTimeout(renderFmsPanel, 900)); }
    try {
      const fySel = $('fmFy'); const fy = (fySel && fySel.value) || '';
      const c = await api('/api/fin-compare/confirmations?fy=' + encodeURIComponent(fy)), a = c.active;
      if (!a) { host.innerHTML = `<div class="fc-banner">Final Approval starts after the final model is confirmed above for ${esc(fy)}.</div>`; return; }
      let el = null, elErr = '';
      if (!a.approval_id) { try { el = await api('/api/fin-compare/eligibility?confirmation=' + a.id); } catch (e) { elErr = e.message; } }
      const snapM = a.snapshot && a.snapshot.modules ? a.snapshot.modules.find((x) => x.id === a.module_id) : null, k = a.cost_basis ? a.cost_basis.replace('CTC', 'ctc').toLowerCase() : 'ctc1';
      const m = el && el.module, t = m && m.totals;
      const live = t ? `<div><span>Calculation run</span><b>#${esc(a.run_id)} · module ID ${esc(a.module_id)} · FY ${esc(a.fy)}</b></div><div><span>Employees calculated</span><b>${esc(t.computed)} of ${esc(t.employees)}</b></div><div><span>Monthly Basic: current → revised</span><b>${esc(inr(m.currentBasicTotal))} → ${esc(inr(t.basic.total))}</b></div><div><span>Monthly increment</span><b>${esc(inr(t.incrementMonthly))} (${esc(pc(t.incrementPct))})</b></div>` : '';
      host.innerHTML = `<div class="mc-card fms-confirmed"><h4 class="mc-title">Final Approval <small>· ${esc(a.module_label)} · ${esc(a.module_name)} (confirmed final model, read-only)</small></h4>
        <dl><div><span>Financial year</span><b>${esc(a.fy)}</b></div><div><span>Module</span><b>${esc(a.module_label)} · ${esc(a.module_name)}</b></div><div><span>Increment</span><b>${esc(a.increment_type === 'FIXED' ? inr(a.increment_value) : a.increment_value + '%')} (${esc(a.increment_type === 'FIXED' ? 'Fixed Amount' : 'Percentage')})</b></div>
        <div><span>Calculation version</span><b>${esc(a.matrix_version)} · ${esc(dt(a.calculated_at))}</b></div>${snapM && snapM[k] ? `<div><span>Incremental annual expenditure (${esc(a.cost_basis)})</span><b>${esc(inr(snapM[k].increment))} (${esc(pc(snapM[k].pct))})</b></div>` : ''}<div><span>Confirmed by</span><b>${esc(a.confirmed_by)} (${esc(a.confirmed_role)}) · ${esc(dt(a.confirmed_at))}</b></div><div><span>Remarks</span><b>${esc(a.remarks)}</b></div>${live}${a.approval ? `<div><span>Effective date (saved)</span><b>${esc(a.approval.effective_date)}</b></div><div><span>Approved by</span><b>${esc(a.approval.approved_by)} · ${esc(dt(a.approval.approved_at))}</b></div>` : ''}</dl>
        ${a.runChanged ? '<div class="fc-banner warn"><strong>The Salary Simulation results changed after this confirmation.</strong> Revise the final model above before approving it.</div>' : ''}
        ${a.approval_id ? `<div class="fc-banner ok">Approved in this process as approval #${a.approval_id}. Increment orders are available in <em>Increment Order Generation</em>.</div>` : elErr ? `<div class="fc-banner err">${esc(elErr)}</div>` : m ? `<div class="fc-banner ${m.eligible || m.eligibleBasicOnly ? 'ok' : 'warn'}"><strong>Approval eligibility (existing rules):</strong> ${m.eligible ? 'Eligible.' : m.eligibleBasicOnly ? 'Eligible for a Basic-only TEST approval.' : 'Blocked - ' + esc(m.blockers.slice(0, 4).join('; ')) + (m.blockers.length > 4 ? ' (+' + (m.blockers.length - 4) + ' more)' : '')}</div>
          <div class="fc-sub">Enter the effective date and approver at the top of this page, then approve. This uses the existing approval process and creates the employee-wise increment orders.</div>
          <button type="button" class="mc-btn mc-primary" id="fcApprove" ${m.eligible ? '' : 'disabled'}>Approve confirmed module</button> ${m.eligibleBasicOnly && !m.eligible ? '<button type="button" class="mc-btn" id="fcApproveBasic">Approve Basic only (TEST)</button>' : ''} <span id="fcApproveMsg" class="sim-msg"></span>` : ''}
        <div id="fcEmpTable"></div><div style="margin-top:8px">${a.approval_id ? '<button type="button" class="mc-btn mc-primary" id="fcGoOrders">Open Increment Order Generation →</button>' : ''}</div></div>`;
      const wire = (id, p) => { const b = $(id); if (b) b.addEventListener('click', () => go(p)); };
      wire('fcGoOrders', 'increment-order-generation');
      employeeSalaries(a);
      const doApprove = async (basicOnly) => {
        const eff = $('fmEff').value, by = $('fmBy').value.trim(), msg = $('fcApproveMsg');
        if (!eff) { msg.textContent = 'Enter the effective date first.'; msg.className = 'sim-msg bad'; return; }
        if (!by) { msg.textContent = 'Enter the approver name first.'; msg.className = 'sim-msg bad'; return; }
        if (!window.confirm(`Approve ${a.module_label} · ${a.module_name} for FY ${a.fy}, effective ${eff}${basicOnly ? ' - BASIC ONLY (TEST)' : ''}?\n\nThis creates the employee-wise increment orders.`)) return;
        try { const r = await api('/api/fin-compare/approve', { confirmation_id: a.id, effectiveDate: eff, approvedBy: by, basicOnly }); if (typeof window.loadFinalModelSelection === 'function') await window.loadFinalModelSelection(); const m2 = $('fcApproveMsg'); if (m2) { m2.textContent = `${r.status}. ${r.employees} employee orders created.`; m2.className = 'sim-msg ok'; } } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; }
      };
      const ap = $('fcApprove'); if (ap) ap.addEventListener('click', () => doApprove(false));
      const apb = $('fcApproveBasic'); if (apb) apb.addEventListener('click', () => doApprove(true));
      if (window.fmSyncApproval) window.fmSyncApproval();
    } catch (e) { host.innerHTML = `<div class="fc-banner err">${esc(e.message)}</div>`; }
  }
  const origFms = window.loadFinalModelSelection;
  window.loadFinalModelSelection = async function () { if (origFms) await origFms.apply(this, arguments); await renderFmsPanel(); };
})();
