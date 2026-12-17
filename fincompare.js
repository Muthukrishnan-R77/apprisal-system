/**
 * Financial Comparison (module-wise) and Final Module Confirmation.
 *
 * Reads ONLY the saved Salary Simulation results (sc_runs / sc_results, see salarycalc.js) - nothing is recalculated here.
 * A module is included in a comparison only when its saved results are CURRENT (matrix, module configuration, formulas and data unchanged).
 * Every figure is summed from the stored employee rows by the same summariser Salary Simulation uses, so totals reconcile with the employee-level results.
 *
 * Confirmation (fc_confirmations): who confirmed which module for which financial year and calculation version, with remarks. History is kept;
 * a change supersedes the previous row. The confirmed module is handed to the EXISTING Final Model Selection approval (sim.approveModel) - no increment
 * order is created by confirming.
 */
module.exports = function createFinCompare({ db, run, query, one, writeJson, sim, salaryCalc }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fc_confirmations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fy TEXT NOT NULL, module_id INTEGER NOT NULL, module_name TEXT, module_label TEXT, increment_type TEXT, increment_value REAL, basis TEXT, percent_source TEXT,
      run_id INTEGER, matrix_version TEXT, calculated_at TEXT, cost_basis TEXT, confirmed_by_id INTEGER, confirmed_by TEXT, confirmed_role TEXT, confirmed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      remarks TEXT, status TEXT NOT NULL DEFAULT 'CONFIRMED', superseded_by INTEGER, superseded_at TEXT, change_reason TEXT, approval_id INTEGER, snapshot_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fc_conf_fy ON fc_confirmations(fy, status);
  `);
  class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
  const r2 = (v) => Math.round(v * 100) / 100;
  const CONFIRM_ROLES = () => { let v = 'HR Manager,Administrator'; try { const s = one("SELECT value FROM sim_settings WHERE key = 'module_confirm_roles'"); if (s && s.value) v = s.value; } catch { /* default */ } return v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean); };
  const userOf = (req, body) => { const id = Number(req.headers['x-user-id'] || (body && body.userId) || 0); return id ? one('SELECT id, full_name, role_name FROM users WHERE id = ? AND status = 1', [id]) || null : null; };
  const canConfirm = (u) => !!u && CONFIRM_ROLES().some((t) => String(u.role_name || '').toLowerCase().includes(t));
  const usersList = () => query('SELECT id, full_name, role_name FROM users WHERE status = 1 ORDER BY id').map((u) => ({ id: u.id, name: u.full_name, role: u.role_name, canConfirm: canConfirm(u) }));

  // ------------------------------------------------------------------ the comparison
  /** f (optional): { dept, grade } - the figures are then summed over the matching employee rows of each module's saved results (display only; confirmation always uses the whole run) */
  function build(fy, basis, f = {}) {
    const k = [1, 2, 3].includes(Number(basis)) ? Number(basis) : 1;
    const mods = salaryCalc.allModules().filter((m) => m.is_active).map((m) => {
      const st = salaryCalc.statusOf(fy, m.id);
      const base = { id: m.id, label: m.label, name: m.name, type: m.increment_type, typeLabel: salaryCalc.TYPE_LABEL[m.increment_type], value: m.increment_value, basis: m.salary_basis, basisLabel: salaryCalc.BASIS_LABEL(m.salary_basis), source: m.percent_source, ready: st.info.ready, issue: st.info.issue };
      if (!st.runRow) return { ...base, status: st.info.ready ? 'NOT_CALCULATED' : 'NOT_READY', reasons: st.info.ready ? [] : [st.info.issue], usable: false, run: null };
      const run = { id: st.runRow.id, calculatedAt: st.runRow.calculated_at, matrixVersion: st.runRow.matrix_version, eligible: st.runRow.eligible_n, calculated: st.runRow.ok_n, formulaPending: st.runRow.partial_n, errors: st.runRow.error_n, excluded: st.runRow.excluded_n };
      if (st.status !== 'CURRENT') return { ...base, status: st.status, reasons: st.reasons, usable: false, run };
      let rows = salaryCalc.rowsOf(st.runRow.id);
      const filtered = !!(f.dept || f.grade);
      if (f.dept) rows = rows.filter((r) => r.dept === f.dept);
      if (f.grade) rows = rows.filter((r) => String(r.grade) === String(f.grade));
      const view = filtered ? { ...run, eligible: rows.length, calculated: rows.filter((r) => r.status === 'CALCULATED').length, formulaPending: rows.filter((r) => r.status === 'FORMULA_PENDING').length, errors: rows.filter((r) => r.status === 'ERROR').length } : run;
      const sum = salaryCalc.summarize(rows);
      const complete = view.errors === 0 && view.formulaPending === 0 && sum['ctc' + k].employees === view.eligible;
      return { ...base, status: 'CURRENT', reasons: [], usable: view.calculated + view.formulaPending > 0, complete, run: view, summary: sum, departments: salaryCalc.groupBy(rows, 'dept'), grades: salaryCalc.groupBy(rows, 'grade') };
    });
    const used = mods.filter((m) => m.usable), valid = used.filter((m) => m.complete);
    const inc = (m) => m.summary['ctc' + k].increment;
    const lowest = valid.length ? valid.reduce((a, b) => (inc(b) < inc(a) ? b : a)) : null;
    used.forEach((m) => { m.diff = lowest ? { amount: r2(inc(m) - inc(lowest)), pct: inc(lowest) ? r2(((inc(m) - inc(lowest)) / inc(lowest)) * 100) : null, vsLowest: m.id === lowest.id ? 'LOWEST' : 'HIGHER' } : null; });
    const sizes = [...new Set(used.map((m) => m.run.eligible))];
    // department / grade tables: same names across modules
    const merge = (key) => {
      const names = [...new Set(used.flatMap((m) => m[key].map((g) => g.name)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      return names.map((name) => {
        const per = Object.fromEntries(used.map((m) => { const g = m[key].find((x) => x.name === name); return [m.id, g ? { employees: g.employees, current: g['ctc' + k].current, proposed: g['ctc' + k].proposed, increment: g['ctc' + k].increment } : null]; }));
        const first = used.map((m) => per[m.id]).find(Boolean);
        return { name, employees: first ? first.employees : 0, current: first ? first.current : 0, perModule: per };
      });
    };
    return {
      fy, basis: k, financialYears: salaryCalc.financialYears(), modules: mods,
      status: { total: mods.length, current: used.length, notCalculated: mods.filter((m) => m.status === 'NOT_CALCULATED' || m.status === 'NOT_READY').length, outdated: mods.filter((m) => m.status === 'OUTDATED').length, valid: valid.length, populationMismatch: sizes.length > 1, populations: sizes },
      lowestId: lowest ? lowest.id : null, departments: used.length ? merge('departments') : [], grades: used.length ? merge('grades') : [],
    };
  }

  // ------------------------------------------------------------------ confirmations
  const confRow = (c) => c && ({ ...c, snapshot: c.snapshot_json ? JSON.parse(c.snapshot_json) : null, snapshot_json: undefined });
  function confirmations(fy) {
    const rows = query('SELECT * FROM fc_confirmations WHERE fy = ? ORDER BY id DESC', [fy]).map(confRow);
    const active = rows.find((c) => c.status === 'CONFIRMED') || null;
    if (active) {
      try { const st = salaryCalc.statusOf(fy, active.module_id); active.currentStatus = st.status; active.runChanged = !st.runRow || st.runRow.id !== active.run_id || st.status !== 'CURRENT'; } catch { active.currentStatus = 'MISSING'; active.runChanged = true; }
    }
    if (active && active.approval_id) active.approval = one('SELECT id, effective_date, approved_by, approved_at, status, (SELECT COUNT(*) FROM sim_approval_lines l WHERE l.approval_id = sim_approvals.id) AS orders FROM sim_approvals WHERE id = ?', [active.approval_id]) || null;
    return { fy, active, history: rows, users: usersList(), roles: CONFIRM_ROLES() };
  }
  function confirm(body, user) {
    const fy = String(body.fy || ''), k = [1, 2, 3].includes(Number(body.basis)) ? Number(body.basis) : 1, remarks = String(body.remarks || '').trim();
    if (!user) throw new HttpError(401, 'Choose the confirming user - confirmations are recorded against a named user.');
    if (!canConfirm(user)) throw new HttpError(403, `Your role (${user.role_name || 'none'}) cannot confirm the final module. Authorised roles: ${CONFIRM_ROLES().join(', ')}.`);
    if (!fy) throw new HttpError(400, 'Choose a financial year.');
    if (!remarks) throw new HttpError(400, 'Enter remarks / justification before confirming.');
    const data = build(fy, k), m = data.modules.find((x) => x.id === Number(body.module_id));
    if (!m) throw new HttpError(404, 'Module not found or inactive.');
    if (m.status !== 'CURRENT') throw new HttpError(409, `${m.label} cannot be confirmed: its results are ${m.status === 'NOT_CALCULATED' || m.status === 'NOT_READY' ? 'not calculated' : 'outdated'}. Calculate it in Salary Simulation first.`);
    if (!m.complete) throw new HttpError(409, `${m.label} cannot be confirmed: its calculation is incomplete (${m.run.errors} error(s), ${m.run.formulaPending} formula pending). Resolve them in Salary Simulation first.`);
    const active = one("SELECT * FROM fc_confirmations WHERE fy = ? AND status = 'CONFIRMED' ORDER BY id DESC LIMIT 1", [fy]);
    if (active && active.module_id === m.id && active.run_id === m.run.id) throw new HttpError(409, `${m.label} is already confirmed for ${fy} (confirmation #${active.id}, ${String(active.confirmed_at).slice(0, 16)}). Nothing was changed.`);
    if (active) {
      if (body.change !== true) throw new HttpError(409, `${active.module_label} is already confirmed for ${fy}. Changing the confirmation supersedes it (it stays in the history). Tick "Change the existing confirmation" to continue.`, { needsChange: true, active: { id: active.id, module_label: active.module_label } });
      if (active.approval_id) { // orders already exist: never replaced silently - an authorised user must explicitly withdraw them
        const n = (one('SELECT COUNT(*) AS n FROM sim_approval_lines WHERE approval_id = ?', [active.approval_id]) || {}).n || 0;
        if (body.withdraw_orders !== true) throw new HttpError(409, `${active.module_label} is already approved (approval #${active.approval_id}, ${n} increment order(s)). Changing the final model withdraws that approval and its orders (kept in the history, not deleted). Confirm the withdrawal to continue.`, { needsWithdraw: true, approvalId: active.approval_id, orders: n });
      }
    }
    const lowest = data.modules.find((x) => x.id === data.lowestId);
    const snapshot = { basis: 'CTC' + k, lowestModule: lowest ? lowest.label : null, modules: data.modules.map((x) => ({ id: x.id, label: x.label, name: x.name, type: x.type, value: x.value, status: x.status, calculatedAt: x.run ? x.run.calculatedAt : null, eligible: x.run ? x.run.eligible : null, ctc1: x.summary ? x.summary.ctc1 : null, ctc2: x.summary ? x.summary.ctc2 : null, ctc3: x.summary ? x.summary.ctc3 : null, diff: x.diff || null })) };
    db.exec('BEGIN');
    try {
      const id = Number(run(`INSERT INTO fc_confirmations (fy, module_id, module_name, module_label, increment_type, increment_value, basis, percent_source, run_id, matrix_version, calculated_at, cost_basis, confirmed_by_id, confirmed_by, confirmed_role, remarks, change_reason, snapshot_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [fy, m.id, m.name, m.label, m.type, m.value, m.basis, m.source, m.run.id, m.run.matrixVersion, m.run.calculatedAt, 'CTC' + k, user.id, user.full_name, user.role_name, remarks, active ? remarks : null, JSON.stringify(snapshot)]).lastInsertRowid);
      if (active) run("UPDATE fc_confirmations SET status = 'SUPERSEDED', superseded_by = ?, superseded_at = CURRENT_TIMESTAMP WHERE id = ?", [id, active.id]);
      if (active && active.approval_id) {
        run("UPDATE sim_approvals SET status = 'WITHDRAWN' WHERE id = ? AND status IN ('APPROVED','TEST APPROVED')", [active.approval_id]);
        try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Withdraw', 'Increment model', ?)", [user.id, `${user.full_name} (${user.role_name}) withdrew approval #${active.approval_id} and its increment orders (${active.module_label}, FY ${fy}) because the final model was changed to ${m.label} - ${remarks}`]); } catch { /* audit table optional */ }
      }
      try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Confirm', 'Final module', ?)", [user.id, `${user.full_name} (${user.role_name}) ${active ? 'changed the confirmed module to' : 'confirmed'} ${m.label} (${m.name}) for FY ${fy}, calculation ${m.run.matrixVersion}, expenditure basis CTC${k} - ${remarks}`]); } catch { /* audit table optional */ }
      db.exec('COMMIT');
      return { id };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // ------------------------------------------------------------------ hand-over to the existing Final Model Selection approval
  function activeFor(confId) {
    const c = one("SELECT * FROM fc_confirmations WHERE id = ? AND status = 'CONFIRMED'", [Number(confId)]);
    if (!c) throw new HttpError(404, 'No active confirmation with that id.');
    const st = salaryCalc.statusOf(c.fy, c.module_id);
    if (!st.runRow || st.runRow.id !== c.run_id || st.status !== 'CURRENT') throw new HttpError(409, 'The Salary Simulation results behind this confirmation changed (recalculated or outdated). Re-confirm the module in Financial Comparison first.');
    return c;
  }
  function eligibility(confId) {
    const c = activeFor(confId), ov = salaryCalc.engineOverride(c.fy, c.module_id);
    const el = sim.approvalEligibility(c.fy, ov), mod = el.modules[0];
    return { confirmation: confRow(c), fy: el.fy, isTestData: el.isTestData, allowTestApproval: el.allowTestApproval, module: mod, employees: el.employees.length };
  }
  function approve(body) {
    const c = activeFor(body.confirmation_id);
    if (c.approval_id) throw new HttpError(409, `This confirmation was already approved in Final Model Selection (approval #${c.approval_id}).`);
    const ov = salaryCalc.engineOverride(c.fy, c.module_id);
    let r, user;
    try { user = sim.approverNamed(body.approvedBy); r = sim.approveModel({ moduleId: c.module_id, fy: c.fy, effectiveDate: body.effectiveDate, approvedBy: user.full_name, basicOnly: !!body.basicOnly }, { ov }); } catch (e) { throw new HttpError(409, e.message); }
    sim.recordApprover(r.approvalId, user);
    run('UPDATE fc_confirmations SET approval_id = ? WHERE id = ?', [r.approvalId, c.id]);
    return { ...r, confirmationId: c.id };
  }

  const readBody = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e6) reject(new Error('Body too large')); }); req.on('end', () => resolve(b)); req.on('error', reject); });
  async function handle(req, res, u) {
    try {
      const p = u.pathname, g = (n) => u.searchParams.get(n) || '';
      if (req.method === 'GET') {
        if (p === '/api/fin-compare/data') { const fy = g('fy') || salaryCalc.financialYears()[0] || ''; return writeJson(res, 200, { ...build(fy, g('basis'), { dept: g('dept'), grade: g('grade') }), filters: { dept: g('dept'), grade: g('grade') }, confirmation: confirmations(fy) }); }
        if (p === '/api/fin-compare/confirmations') return writeJson(res, 200, confirmations(g('fy')));
        if (p === '/api/fin-compare/eligibility') return writeJson(res, 200, eligibility(g('confirmation')));
        return writeJson(res, 404, { error: 'Unknown financial-comparison endpoint' });
      }
      if (req.method !== 'POST') return writeJson(res, 405, { error: 'Method not allowed' });
      const body = JSON.parse((await readBody(req)) || '{}');
      if (p === '/api/fin-compare/confirm') { const out = confirm(body, userOf(req, body)); return writeJson(res, 200, { success: true, ...out, confirmation: confirmations(String(body.fy)) }); }
      if (p === '/api/fin-compare/approve') return writeJson(res, 200, { success: true, ...approve(body) });
      return writeJson(res, 404, { error: 'Unknown financial-comparison endpoint' });
    } catch (e) {
      if (e instanceof HttpError) return writeJson(res, e.code, { error: e.message, ...(e.extra || {}) });
      return writeJson(res, 500, { error: e.message });
    }
  }
  return { handle };
};
