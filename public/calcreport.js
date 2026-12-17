/**
 * Calculation validation report (shown under the module selection). Reads /api/salary-calc/validation only - nothing is calculated here.
 */
(function () {
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v) => (v === null || v === undefined ? '—' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const state = {};
  window.mountCalcReport = async function (page, fy) {
    const host = document.querySelector('[data-calc-report="' + page + '"]');
    if (!host) return;
    const s = state[page] || (state[page] = { module: '', dept: '', status: 'PROBLEMS' });
    s.fy = fy || '';
    const query = () => new URLSearchParams({ fy: s.fy, module: s.module, dept: s.dept, status: s.status }).toString();
    try {
      const res = await fetch('/api/salary-calc/validation?' + query());
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'HTTP ' + res.status);
      const all = await (await fetch('/api/salary-calc/validation?' + new URLSearchParams({ fy: s.fy }))).json();
      const opt = (v, t, cur) => '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(t) + '</option>';
      host.innerHTML = '<div class="cr-panel"><h4>Calculation Validation Report</h4><p class="cr-sub">FY ' + esc(d.fy) + ' · saved Salary Simulation results. A module can be confirmed only when its results are current and every employee is calculated.</p>'
        + '<ul class="cr-mods">' + all.modules.map((m) => '<li class="' + (m.confirmable ? 'ok' : 'bad') + '"><b>' + esc(m.name) + '</b> ' + (m.status === 'NONE' ? 'not calculated' : (m.status === 'OUTDATED' ? 'outdated - recalculate' : m.calculated + ' of ' + m.eligible + ' calculated · ' + m.errors + ' error(s) · ' + m.formulaPending + ' formula pending')) + (m.issue ? ' · ' + esc(m.issue) : '') + '</li>').join('') + '</ul>'
        + '<div class="cr-filters"><label>Module<select data-f="module">' + opt('', 'All modules', s.module) + all.modules.map((m) => opt(m.id, m.name, s.module)).join('') + '</select></label>'
        + '<label>Department<select data-f="dept">' + opt('', 'All departments', s.dept) + all.departments.map((x) => opt(x, x, s.dept)).join('') + '</select></label>'
        + '<label>Status<select data-f="status">' + [['PROBLEMS', 'Not calculated successfully'], ['', 'All statuses'], ['ERROR', 'Error'], ['FORMULA_PENDING', 'Formula Pending'], ['OUTDATED', 'Outdated'], ['CALCULATED', 'Calculated']].map(([v, t]) => opt(v, t, s.status)).join('') + '</select></label>'
        + '<a class="secondary-btn" href="/api/salary-calc/validation?format=xlsx&' + esc(query()) + '">Export Excel</a><span class="cr-sub">' + d.total + ' row(s)</span></div>'
        + (d.rows.length ? '<div class="cr-scroll"><table class="cr-tbl"><thead><tr><th>Employee Code</th><th>Employee Name</th><th>Department</th><th>Module</th><th>Current Basic</th><th>Proposed Basic</th><th>Current Monthly CTC</th><th>Proposed Monthly CTC</th><th>Calculation Status</th><th>Error Description</th></tr></thead><tbody>'
          + d.rows.map((r) => '<tr><td>' + esc(r.empcode) + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.dept) + '</td><td>' + esc(r.module) + '</td><td class="n">' + inr(r.currentBasic) + '</td><td class="n">' + inr(r.proposedBasic) + '</td><td class="n">' + inr(r.currentCtc) + '</td><td class="n">' + inr(r.proposedCtc) + '</td><td>' + esc(r.statusLabel) + '</td><td class="e">' + esc(r.error || '—') + '</td></tr>').join('') + '</tbody></table></div>'
          : '<div class="sim-empty">No rows match these filters.</div>') + '</div>';
      host.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('change', () => { s[el.dataset.f] = el.value; window.mountCalcReport(page, s.fy); }));
    } catch (e) { host.innerHTML = '<div class="cr-panel">Could not load the validation report: ' + esc(e.message) + '</div>'; }
  };
})();
