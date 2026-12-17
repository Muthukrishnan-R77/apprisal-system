/**
 * Employee Master, Promotion History, Appraisal History and Financial Comparison pages.
 * Every value comes from /api/sim/* (imported source tables). Nothing is defaulted or invented:
 * blank = "not provided", missing promotions = "unavailable".
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NA = '<span class="c-pend">not provided</span>';
  const dash = '<span class="c-pend">—</span>';
  const inr = (v) => (v === null || v === undefined ? dash : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const inrS = (v) => { if (v === null || v === undefined) return '—'; const a = Math.abs(v); return a >= 1e7 ? '₹' + (v / 1e7).toFixed(2) + ' Cr' : a >= 1e5 ? '₹' + (v / 1e5).toFixed(2) + ' L' : inr(v); };
  async function get(u) { const r = await fetch(u); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error === 'Unknown simulation endpoint' ? 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.' : (j.error || 'HTTP ' + r.status)); return j; }
  const err = (id, e) => { $(id).innerHTML = `<div class="sim-alert err">${esc(e.message)}</div>`; };
  const debounce = (fn, ms = 250) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };
  const bound = {};
  const once = (key, fn) => { if (!bound[key]) { bound[key] = true; fn(); } };
  const fill = (sel, vals, all) => { const cur = sel.value; sel.innerHTML = `<option value="">${all}</option>` + vals.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join(''); if (cur) sel.value = cur; };

  // ------------------------------------------------------------ Employee Master
  const NAV = '<span class="c-pend">Not Available</span>';
  async function loadEmployeesReal() {
    once('em', () => { ['emDept', 'emGrade', 'emCost', 'emDataset', 'emStatus', 'emSalary'].forEach((id) => $(id).addEventListener('change', loadEmployeesReal)); $('emQ').addEventListener('input', debounce(loadEmployeesReal)); });
    try {
      const p = new URLSearchParams();
      if ($('emQ').value.trim()) p.set('q', $('emQ').value.trim());
      if ($('emDept').value) p.set('dept', $('emDept').value);
      if ($('emGrade').value) p.set('grade', $('emGrade').value);
      if ($('emCost').value) p.set('cost', $('emCost').value);
      if ($('emDataset').value) p.set('dataset', $('emDataset').value);
      if ($('emStatus').value) p.set('status', $('emStatus').value);
      if ($('emSalary').checked) p.set('salaryOnly', '1');
      const d = await get('/api/sim/employee-master?' + p);
      fill($('emDept'), d.lists.departments, 'All Departments'); fill($('emGrade'), d.lists.grades, 'All Grades'); fill($('emCost'), d.lists.costTypes, 'All Cost Types');
      $('emKpis').innerHTML = [['Employee Records', d.total, d.companyCount + ' company + ' + d.testCount + ' test'], ['Shown', d.shown, 'after filters'], ['With Salary Record', d.withSalary, 'imported salary history'], ['Datasets', d.datasets.length, d.datasets.map(esc).join(' · ') || '—']]
        .map(([t, v, s]) => '<div class="kpi"><span class="kpi-t">' + t + '</span><strong>' + v + '</strong><small>' + s + '</small></div>').join('');
      if (!d.rows.length) { $('emTable').innerHTML = '<div class="sim-empty">No employees match the filters.</div>'; $('emNote').textContent = ''; return; }
      const v = (x) => (x === null || x === undefined || x === '' ? NAV : esc(x));
      const vt = (x, r) => (x === null || x === undefined || x === '' ? NAV : esc(x) + (r.dataset === 'Test dataset' ? ' <small>(test)</small>' : ''));
      const m = (r, k) => (r.salary && r.salary[k] !== null && r.salary[k] !== undefined ? inr(r.salary[k]) : NAV);
      $('emTable').innerHTML = '<table class="sim-grid"><thead><tr><th>Employee Code</th><th>Employee Name</th><th>Department</th><th>Designation</th><th>Date of Joining</th><th>Date of Probation</th><th>Grade</th><th>Cost Type</th><th>Employment Status</th><th>Basic Pay</th><th>Gross Salary</th><th>Monthly CTC</th><th>CTC1</th><th>CTC2</th><th>CTC3</th><th>Appraisal Score</th><th>Dept_category</th><th>Qualification</th><th>Dataset</th><th>Salary record (FY)</th><th>Salary history</th><th>rank (unconfirmed)</th><th>Notes</th></tr></thead><tbody>' +
        d.rows.map((r) => '<tr class="' + (r.flags.length ? 'warnrow' : '') + '"><td>' + esc(r.empcode) + '</td><td class="l">' + v(r.NAME) + '</td><td class="l">' + vt(r.Dept, r) + '</td><td class="l">' + NAV + '</td><td class="l">' + NAV + '</td><td class="l">' + v(r.DOP) + '</td><td>' + v(r.grade) + (r.dataset === 'Test dataset' ? ' <small>(test)</small>' : '') + '</td><td class="l">' + vt(r.cost_type, r) + '</td><td class="l">' + v(r.status) + '</td><td>' + m(r, 'Basic') + '</td><td>' + m(r, 'Gross') + '</td><td>' + m(r, 'CTC') + '</td><td>' + m(r, 'CTC1') + '</td><td>' + m(r, 'CTC2') + '</td><td>' + m(r, 'CTC3') + '</td><td class="l">' + (r.appraisalScore === null || r.appraisalScore === undefined ? '<span class="c-pend">Appraisal Score Pending</span>' : esc(r.appraisalScore)) + '</td><td class="l">' + vt(r.Dept_category, r) + '</td><td class="l">' + vt(r.Qualification, r) + '</td><td class="l">' + esc(r.dataset) + '</td><td class="l">' + (r.salary ? esc(r.salary.fy) : NAV) + '</td><td class="l">' + (r.salaryRecords ? '<button type="button" class="secondary-btn" data-history="' + esc(r.empcode) + '">View ' + r.salaryRecords + ' record' + (r.salaryRecords > 1 ? 's' : '') + '</button>' : NAV) + '</td><td>' + (r.salary && r.salary.rank !== null ? esc(r.salary.rank) : NAV) + '</td><td class="l vstat ' + (r.flags.length ? 'bad' : 'ok') + '">' + (r.flags.length ? esc(r.flags.join('; ')) : 'Complete') + '</td></tr>').join('') + '</tbody></table>';
      $('emTable').querySelectorAll('[data-history]').forEach((b) => b.addEventListener('click', () => openSalaryHistory(b.dataset.history)));
      $('emNote').textContent = 'Source: Employee Master as imported (original columns empcode, NAME, grade, DOP, Qualification, Dept, Dept_category, cost_type). “Not Available” = the company data has no such value - nothing is assumed. Designation and Date of Joining are not in the company data. Pay columns show the latest financial year on record. Appraisal Score stays pending until real scores are imported (rank is not used as a score). Employment status comes from the Active flag of the latest imported salary record.';
    } catch (e) { err('emTable', e); }
  }

  async function openSalaryHistory(code) {
    navigateTo('salary-history');
    await window.loadSalaryHistoryPage();
    $('shEmp').value = code;
    $('shEmp').dispatchEvent(new Event('change'));
  }

  // ------------------------------------------------------------ Promotion History
  async function loadPromotionReal() {
    once('ph', () => { $('phScope').addEventListener('change', loadPromotionReal); $('phFy').addEventListener('change', loadPromotionReal); $('phQ').addEventListener('input', debounce(loadPromotionReal)); });
    try {
      const p = new URLSearchParams({ scope: $('phScope').value });
      if ($('phFy').value) p.set('fy', $('phFy').value);
      if ($('phQ').value.trim()) p.set('q', $('phQ').value.trim());
      const d = await get('/api/sim/promotion-history?' + p);
      { const cur = $('phFy').value; $('phFy').innerHTML = '<option value="">All financial years</option>' + d.financialYears.map((f) => `<option>${esc(f)}</option>`).join(''); $('phFy').value = cur; }
      if (!d.rows.length) { $('phTable').innerHTML = '<div class="sim-empty">No records match.</div>'; return; }
      $('phTable').innerHTML = `<table class="sim-grid"><thead><tr><th>empcode</th><th>Employee name</th><th>increment_date</th><th>grade</th><th>Employee Master</th></tr></thead><tbody>${d.rows.map((r) => r.unavailable
        ? `<tr class="warnrow"><td>${esc(r.empcode)}</td><td class="l">${esc(r.name)}</td><td colspan="2" class="l c-pend">No promotion history available</td><td class="l vstat ${r.inMaster ? 'ok' : 'bad'}">${r.inMaster ? 'Matched' : 'Not in Employee Master'}</td></tr>`
        : `<tr><td>${esc(r.empcode)}</td><td class="l">${r.name ? esc(r.name) : NA}</td><td class="l">${esc(String(r.increment_date).trim())}${r.is_present ? ' <small>(Present)</small>' : ''}</td><td>${esc(r.grade)}</td><td class="l vstat ${r.inMaster ? 'ok' : 'bad'}">${r.inMaster ? 'Matched' : 'Not in Employee Master'}</td></tr>`).join('')}</tbody></table>`;
      $('phNote').textContent = d.scope === 'salary'
        ? `Showing the ${d.salaryEmployees.length} employees in the salary dataset. ${d.employeesWithoutPromotion.length} of them have no imported promotion record (${d.employeesWithoutPromotion.join(', ') || 'none'}). ${d.totalPromotionRecords} promotion records exist in total - switch “Show” to view them all.`
        : `All ${d.totalPromotionRecords} imported promotion records, shown as supplied (increment_date and grade only; “Present” preserved). Records are not interpreted as promotions.`;
    } catch (e) { err('phTable', e); }
  }

  // ------------------------------------------------------------ Appraisal History
  async function loadAppraisalReal() {
    once('ah', () => { $('ahFy').addEventListener('change', loadAppraisalReal); $('ahQ').addEventListener('input', debounce(loadAppraisalReal)); });
    try {
      const p = new URLSearchParams();
      if ($('ahFy').value) p.set('fy', $('ahFy').value);
      if ($('ahQ').value.trim()) p.set('q', $('ahQ').value.trim());
      const d = await get('/api/sim/appraisal-history?' + p);
      const cur = $('ahFy').value;
      $('ahFy').innerHTML = '<option value="">All financial years</option>' + d.financialYears.map((f) => `<option>${esc(f)}</option>`).join(''); $('ahFy').value = cur;
      $('ahBanner').innerHTML = '<div class="sim-alert warn"><strong>Employee rank is not an appraisal score.</strong> Appraisal scores are a separate, company-supplied field and show “Not Available” until imported. Grades come from the Employee Master.</div>';
      if (!d.rows.length) { $('ahTable').innerHTML = '<div class="sim-empty">No records match.</div>'; return; }
      $('ahTable').innerHTML = `<table class="sim-grid"><thead><tr><th>EmpCode</th><th>Name</th><th>Financial year</th><th>Employee Rank</th><th>Appraisal Score</th><th>Grade (Employee Master)</th><th>Matrix performance range</th><th>Checks</th></tr></thead><tbody>${d.rows.map((r) => { const flags = []; if (r.appraisalScore === null || r.appraisalScore === undefined) flags.push('Appraisal score not available'); else if (!r.range) flags.push('Score is outside every configured range'); if (r.grade === null) flags.push('No grade'); else if (!r.gradeInScale) flags.push('Grade not in configured scale'); if (r.gradeIsTest) flags.push('Grade is a TEST value'); return `<tr class="${flags.length ? 'warnrow' : ''}"><td>${esc(r.empcode)}</td><td class="l">${esc(r.name)}</td><td class="l">${esc(r.fy)}</td><td>${r.rank === null ? dash : esc(r.rank)}</td><td>${r.appraisalScore === null || r.appraisalScore === undefined ? 'Not Available' : esc(r.appraisalScore)}</td><td>${r.grade === null ? NA : esc(r.grade)}</td><td class="l">${r.range ? esc(r.range) : dash}</td><td class="l vstat ${flags.length ? 'bad' : 'ok'}">${flags.length ? esc(flags.join('; ')) : 'Consistent'}</td></tr>`; }).join('')}</tbody></table>`;
      $('ahNote').textContent = 'No performance tier, rating, comments or sign-off status is shown because none exists in the imported data.';
    } catch (e) { err('ahTable', e); }
  }

  // ------------------------------------------------------------ Financial Comparison
  async function loadComparisonReal() {
    try {
      const d = await get('/api/sim/comparison');
      $('fcFy').textContent = d.fy || '—';
      const notes = [];
      if (!d.readiness.ready) notes.push(`<strong>${d.readiness.total - d.readiness.readyCount} of ${d.readiness.total} employees are incomplete</strong> (test grade or missing master fields). Final model selection is blocked until the data is complete.`);
      if (d.settings.gross_method === 'NOT_CONFIGURED' || d.settings.ctc_method === 'NOT_CONFIGURED') notes.push('Gross and CTC recalculation rules are <strong>pending HR approval</strong> - proposed Gross/CTC are not shown.');
      $('fcBanner').innerHTML = notes.length ? `<div class="sim-alert warn">${notes.map((n) => `<div>${n}</div>`).join('')}</div>` : '';
      $('financialComparisonCards').innerHTML = d.modules.map((m, i) => {
        const val = !m.configured ? 'Module value not set' : (m.basic.n ? inrS(m.basic.total) : 'Pending');
        return `<div class="model-card"><div class="model-card-header"><h4>${esc(m.name)}</h4></div><div class="model-card-desc">${m.type === 'PERCENT' ? 'Percentage' : 'Fixed amount'} on ${esc(m.basis)}${m.type === 'PERCENT' ? ' · percentage from the appraisal matrix' : ''}</div><div class="model-card-stats"><div class="stat-box"><div class="lbl">Employees calculated</div><div class="val">${m.computedEmployees}/${m.totalEmployees}</div></div><div class="stat-box"><div class="lbl">Total Basic</div><div class="val">${val}</div></div><div class="stat-box"><div class="lbl">Increment</div><div class="val">${m.incrementPct === null ? '—' : m.incrementPct.toFixed(2) + '%'}</div></div></div></div>`;
      }).join('');
      const T = d.modules;
      const row = (label, cur, fn) => `<tr><td class="l">${label}</td><td>${cur}</td>${T.map((t) => `<td>${fn(t)}</td>`).join('')}</tr>`;
      const tot = (t, k) => (t[k].n ? inr(t[k].total) : `<span class="c-rule">${t.configured ? 'Pending' : 'Not set'}</span>`);
      $('comparisonTable').innerHTML = `<table class="sim-fin-table"><thead><tr><th class="l">Particulars</th><th>Current</th>${T.map((t, i) => `<th class="m${i + 1}">${esc(t.name)}</th>`).join('')}</tr></thead><tbody>
        ${row('Employees', d.employees.length, (t) => `${t.computedEmployees} calculated`)}
        ${row('Total Basic Pay (monthly)', inr(d.baseline.basic.total), (t) => tot(t, 'basic'))}
        ${row('Total Gross Salary (monthly)', inr(d.baseline.gross.total), (t) => tot(t, 'gross'))}
        ${row('Total CTC (monthly)', inr(d.baseline.ctc.total), (t) => tot(t, 'ctc'))}
        ${row('Total Increment Amount (monthly)', '—', (t) => (t.incrementMonthly === null ? '<span class="c-rule">Pending</span>' : inr(t.incrementMonthly)))}
        ${row('Overall Increment %', '—', (t) => (t.incrementPct === null ? '<span class="c-rule">Pending</span>' : t.incrementPct.toFixed(2) + '%'))}
        ${row('Additional Annual Budget', '—', (t) => (t.additionalAnnual === null ? '<span class="c-rule">Pending</span>' : inr(t.additionalAnnual)))}
      </tbody></table>`;
      $('fcNote').textContent = `Employees: ${d.employees.map((e) => e.code + ' ' + e.name).join(', ')}. Totals cover only the employees a module could calculate.`;
    } catch (e) { err('comparisonTable', e); }
  }

  window.loadEmployees = loadEmployeesReal;
  window.loadPromotionHistory = loadPromotionReal;
  window.loadAppraisalHistory = loadAppraisalReal;
  window.loadComparison = loadComparisonReal;
})();
