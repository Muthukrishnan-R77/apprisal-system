/**
 * Salary Simulation - Calculation Results (replaces the old Salary Simulation page).
 *
 * NO second calculation engine: every salary figure comes from the existing engine (sim.js simulate -> computeModule -> calc.js computeStructure),
 * driven by (a) the module saved in Model Creation (mc_modules) and (b) that module's own saved matrix (mc_matrices).
 * This file only: selects the module/matrix, runs the engine for all eligible employees, stores the results per (financial year, module),
 * detects outdated results, and serves summaries / exports. Totals are always summed from the stored employee rows.
 *
 * Tables: sc_runs (one row per financial year + module), sc_results (one row per employee of that run).
 * A run is replaced (never duplicated) on recalculation. Results are never approvals: Final Model Selection stays a separate process.
 */
const crypto = require('crypto');
const XLSX = require('xlsx');
const calc = require('./calc');
const money = require('./money');

module.exports = function createSalaryCalc({ db, run, query, one, writeJson, sim, modelCreation }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sc_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fy TEXT NOT NULL, module_id INTEGER NOT NULL, module_name TEXT, module_label TEXT, increment_type TEXT, basis TEXT,
      module_json TEXT, matrix_version TEXT, matrix_hash TEXT, module_hash TEXT, calc_hash TEXT, data_hash TEXT, matrix_status TEXT,
      calculated_at TEXT DEFAULT CURRENT_TIMESTAMP, eligible_n INTEGER, ok_n INTEGER, partial_n INTEGER, error_n INTEGER, excluded_n INTEGER, config_json TEXT,
      UNIQUE(fy, module_id)
    );
    CREATE TABLE IF NOT EXISTS sc_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, empcode TEXT NOT NULL, name TEXT, dept TEXT, grade TEXT, score REAL,
      status TEXT NOT NULL, reason TEXT,
      cur_basic REAL, cur_gross REAL, cur_ctc1 REAL, cur_ctc2 REAL, cur_ctc3 REAL,
      new_basic REAL, new_gross REAL, new_ctc1 REAL, new_ctc2 REAL, new_ctc3 REAL,
      inc1 REAL, inc2 REAL, inc3 REAL, pct1 REAL, pct2 REAL, pct3 REAL, detail_json TEXT,
      UNIQUE(run_id, empcode), FOREIGN KEY(run_id) REFERENCES sc_runs(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sc_results_run ON sc_results(run_id);
    CREATE TABLE IF NOT EXISTS appraisal_model_selection (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fy TEXT NOT NULL, module_id INTEGER NOT NULL, module_name TEXT, matrix_version TEXT,
      selected_by_id INTEGER, selected_by TEXT, selected_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // additive migration: the employee validation status (one of the six statuses of sim.STATUS) is stored with each result row
  if (!query('PRAGMA table_info(sc_results)').some((x) => x.name === 'category')) db.exec('ALTER TABLE sc_results ADD COLUMN category TEXT');
  // additive migration: employees excluded from the run because their master data needs correction (code, name, reason)
  if (!query('PRAGMA table_info(sc_runs)').some((x) => x.name === 'excluded_json')) db.exec('ALTER TABLE sc_runs ADD COLUMN excluded_json TEXT');
  /** 139 = evaluated + excluded (data correction) + inactive: every employee is accounted for exactly once */
  const reconcile = (evaluated, excludedData, inactive) => { const master = one('SELECT COUNT(DISTINCT empcode) n FROM src_employee_master').n; const total = evaluated + excludedData + inactive; return { employeesInMaster: master, evaluated, excludedDataCorrection: excludedData, excludedInactive: inactive, accountedFor: total, balanced: total >= master }; };

  class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
  const r2 = money.round2; // decimal-safe (see money.js)
  const nz = (v) => (v === undefined || v === null || Number.isNaN(v) ? null : v);
  const inr = (v) => (v === null || v === undefined ? '—' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TYPE_LABEL = { PERCENT: 'Percentage', FIXED: 'Fixed Amount' };
  const BASIS_LABEL = (k) => (sim.COMPONENTS[k] ? sim.COMPONENTS[k].label + ' (' + String(sim.COMPONENTS[k].unit).toLowerCase() + ')' : k);

  // ------------------------------------------------------------------ modules (Model Creation) and their matrices
  /** a module is identified everywhere by its permanent database id and its saved name */
  function allModules() {
    return modelCreation.listModules().map((m) => ({ ...m, label: `${m.name} – ${TYPE_LABEL[m.increment_type] || m.increment_type}` }));
  }
  function moduleInfo(id) {
    const m = allModules().find((x) => x.id === Number(id));
    if (!m) throw new HttpError(404, 'Module not found. Create it in Model Creation first.');
    const st = modelCreation.matrixState(m.id);
    let issue = null;
    if (!m.is_active) issue = 'This module is inactive in Model Creation.';
    else if (!st.matrix) issue = 'No matrix has been generated for this module. Generate and save its matrix in Model Creation first.';
    else if (st.stale) issue = `The saved matrix is ${st.matrix.unit} but the module is now ${m.increment_type}. Regenerate the matrix in Model Creation.`;
    else if (st.outOfSync) issue = 'The module’s Increment Value changed after its matrix was generated. Regenerate the matrix in Model Creation.';
    else if (m.increment_value === null || m.increment_value === undefined) issue = `The module has no Increment Value (${m.increment_type === 'FIXED' ? '₹' : '%'}) - it is the matrix starting value.`;
    // the matrix must have been generated from the CURRENT performance ranges and grade master; an old copy is never used silently
    let configIssues = [];
    if (st.matrix && !st.stale) {
      const chk = sim.withScaleCheck({ grades: st.matrix.grades, ranges: st.matrix.rows.map((r) => ({ label: r.label, min_score: r.minScore, max_score: r.maxScore })), matrix: true, config: st.params }, `The matrix of module "${m.name}"`, { allGrades: true });
      configIssues = chk.configIssues;
      const stale = configIssues.filter((x) => /differ/.test(x));
      if (!issue && stale.length) issue = stale.join(' ') + ' Regenerate the matrix in Model Creation.';
    }
    // the engine module: percentage cells are used exactly as saved (MATRIX); a FIXED module takes its rupee amount from the employee's matrix cell
    const engine = { id: m.id, name: m.name, increment_type: m.increment_type, increment_value: m.increment_value, basis: m.salary_basis, percent_mode: 'MATRIX', fixed_from_matrix: m.increment_type === 'FIXED', is_active: 1 };
    let matrixHash = null, matrixVersion = null;
    if (st.matrix) {
      matrixHash = sha(JSON.stringify({ unit: st.matrix.unit, p: st.params, g: st.matrix.grades, r: st.matrix.rows.map((r) => [r.label, r.minScore, r.maxScore, r.cells]) }));
      matrixVersion = `MC${m.id}-${matrixHash.slice(0, 8)}`;
    }
    const moduleHash = sha(JSON.stringify([m.increment_type, m.increment_value, m.salary_basis, m.percent_source]));
    return { module: m, state: st, ready: !issue, issue, configIssues, engine, matrixHash, matrixVersion, moduleHash };
  }
  function buildCtx(info, fy) {
    const m = info.state.matrix, p = info.state.params, cells = new Map();
    m.rows.forEach((r) => r.cells.forEach((v, i) => { if (v !== null) cells.set(r.label + '|' + Number(m.grades[i]).toFixed(1), v); }));
    return sim.withScaleCheck({
      config: { starting_grade: p.starting_grade, starting_increment: p.starting_increment, horizontal_decrement: p.horizontal_decrement, vertical_decrement: p.vertical_decrement, active_range_label: m.rows[0] ? m.rows[0].label : null },
      grades: m.grades, ranges: m.rows.map((r) => ({ label: r.label, min_score: r.minScore, max_score: r.maxScore })),
      matrix: { id: info.module.id, version: info.matrixVersion, financialYear: fy, status: 'Saved in Model Creation', params: p, cells },
    }, `The matrix of module "${info.module.name}"`, { allGrades: true });
  }
  const financialYears = () => query('SELECT DISTINCT "Increment_Date" v FROM src_salary_history ORDER BY v DESC').map((x) => x.v).filter(Boolean);
  const calcHash = () => sha(JSON.stringify([
    query("SELECT key, value FROM sim_settings WHERE key NOT IN ('formula_approver_roles','wizard_separate_approver','allow_test_approval') AND key NOT LIKE 'migrated_%' ORDER BY key"),
    query('SELECT component, method, status, prospective_ok FROM formula_approvals WHERE superseded = 0 ORDER BY component'),
  ]));
  const dataHash = (fy) => sha(JSON.stringify([query('SELECT * FROM src_salary_history WHERE "Increment_Date" = ? ORDER BY id', [fy]).map(({ batch_id, source_row, row_hash, ...r }) => r), query('SELECT empcode, NAME, grade, Dept, Dept_category, cost_type FROM src_employee_master ORDER BY empcode')]));

  // ------------------------------------------------------------------ configuration / formulas (read from the same settings and descriptions the engine uses)
  function configFor(info, fy, ctx) {
    const r = sim.simulate({ fy, codes: [], modulesOverride: [info.engine], ctxOverride: ctx }); // no rows: only the engine's own formula state and settings
    const s = r.settings, fm = Object.fromEntries(r.formulas.map((f) => [f.component, f]));
    const rate = (c) => { const k = fm[c] && fm[c].rate; return k ? (s[k] !== undefined ? s[k] : k) : null; };
    const f = (c, key) => ({ component: c, label: (fm[c] && fm[c].label) || c, method: fm[c] ? fm[c].method : null, status: fm[c] ? fm[c].status : null, text: calc.describeFormula(key || c, fm[c] ? fm[c].method : null, rate(c)) });
    const m = info.module, basisKey = m.salary_basis, bl = BASIS_LABEL(basisKey).replace(/ \(.*\)$/, '');
    const roundTxt = { NONE: 'not rounded', RUPEE: 'rounded to the nearest rupee', TEN: 'rounded to the nearest ₹10' }[s.rounding] || s.rounding;
    const formulas = [
      { component: 'BasicDA', label: 'Basic + DA', method: 'Confirmed definition', status: 'Confirmed definition', text: 'Basic + DA = Proposed Basic + DA (DA is not changed by the increment)' },
      { component: 'Basic', label: 'Proposed Basic', method: basisKey === 'BASIC' ? 'Salary basis' : s.basic_method, status: basisKey === 'BASIC' ? 'Confirmed definition' : (fm.BASIC || {}).status, text: basisKey === 'BASIC' ? 'Proposed Basic = Current Basic + Increment Amount (the selected salary basis is Basic)' : calc.describeFormula('BASIC', s.basic_method) },
      { ...f('GROSS'), label: 'Gross Salary', text: (basisKey === 'GROSS' ? 'Proposed Gross = Current Gross + Increment Amount (the selected salary basis is Gross). ' : calc.describeFormula('GROSS', s.gross_method) + '. ') + 'Confirmed definition of the imported records: Gross = Basic + DA + HRA + Education + Medical + Conveyance + Washing + Special + PDA.' },
      { ...f('PF'), label: 'PF' }, { ...f('ESI'), label: 'ESI' }, { ...f('BONUS'), label: 'Bonus' },
      { ...f('CTC'), label: 'Monthly CTC', text: s.ctc_method === 'COMPONENTS' ? 'Monthly CTC = Gross + PF + ESI + Bonus (confirmed definition)' : calc.describeFormula('CTC', s.ctc_method) },
      { ...f('CTC1'), label: 'Annual CTC1', method: s.ctc1_method, status: 'Confirmed definition', text: 'Proposed Annual CTC1 = Proposed Monthly CTC × 12, rounded to the nearest rupee (confirmed definition)' }, { ...f('CTC2'), label: 'Annual CTC2' }, { ...f('CTC3'), label: 'Annual CTC3' },
    ];
    const sp = info.state.params, isPct = m.increment_type === 'PERCENT';
    const startTxt = !sp ? '—' : (isPct
      ? `${sp.starting_increment}% (the module Increment Value), reduced by ${sp.horizontal_decrement}% (Grade Difference) per grade column and ${sp.vertical_decrement}% (Score Difference) per score range`
      : `${inr(sp.starting_increment)} (module Increment Value), reduced by ${inr(sp.horizontal_decrement)} (Grade Difference) per grade column and ${inr(sp.vertical_decrement)} (Score Difference) per score range`);
    const incText = m.increment_type === 'PERCENT'
      ? `Increment Amount = ${bl} × Matrix Percentage ÷ 100 (${roundTxt}); the Matrix Percentage is the employee's cell in the saved matrix, which starts at ${sp ? sp.starting_increment + '%' : '—'}. Proposed ${bl} = Current ${bl} + Increment Amount`
      : `Increment Amount = Fixed Amount (₹) from the module's matrix cell for the employee's score range and grade (${roundTxt}); Proposed ${bl} = Current ${bl} + Increment Amount`;
    return {
      financialYear: fy, modelName: m.name, moduleName: m.label, incrementType: TYPE_LABEL[m.increment_type], incrementValue: m.increment_value, salaryBasis: BASIS_LABEL(basisKey), percentSource: m.percent_source,
      matrixSource: 'Model Creation – saved module matrix', matrixStart: startTxt, matrixVersion: info.matrixVersion, matrixGeneratedAt: info.state.generatedAt,
      matrixStatus: info.state.matrix ? `Saved${info.state.editedCount ? ' · ' + info.state.editedCount + ' manually edited cell(s)' : ''} · ${info.ready ? 'in sync with module' : 'needs attention'}` : 'No matrix',
      gradeDifference: sp ? (isPct ? sp.horizontal_decrement + '%' : inr(sp.horizontal_decrement)) : '—', scoreDifference: sp ? (isPct ? sp.vertical_decrement + '%' : inr(sp.vertical_decrement)) : '—', highestGrade: sp ? sp.starting_grade : '—',
      incrementFormula: incText, rounding: s.rounding, formulas,
    };
  }

  // ------------------------------------------------------------------ calculation (engine output -> stored result row)
  function toResult(e, info, cfg, fy, s) {
    const x = e.modules[0] || {};
    const base = { empcode: String(e.code), name: e.name ?? null, dept: e.department ?? null, grade: e.grade ?? null, score: e.score ?? null };
    // a row that cannot be calculated still shows what is stored: current salary and employee rank
    const stored = e.comp || {};
    const fail = (reason, status = 'ERROR') => ({ ...base, status, reason, cur_basic: nz(stored.Basic), cur_gross: nz(stored.Gross), cur_ctc1: nz(stored.CTC1), cur_ctc2: nz(stored.CTC2), cur_ctc3: nz(stored.CTC3),
      detail: { fy, module: { id: info.module.id, name: info.module.name, label: info.module.label }, employee: { code: e.code, name: e.name, department: e.department, grade: e.grade, score: e.score, rank: e.rank }, error: reason, current: e.comp || null } });
    const val = x.validation || sim.classifyEmployee(e, info.engine, null, e.hasSalary ? x : undefined, fy);
    base.category = val.statusLabel;
    if (!e.hasSalary || x.status !== 'OK') { const f = fail(val.reason || x.note || 'Increment could not be calculated'); f.detail.validation = val; return f; }
    if (val.status !== 'SUCCESS' && val.status !== 'MISSING_CTC_FORMULA') { const f = fail(val.reason); f.detail.validation = val; return f; } // e.g. an inconsistent or incomplete salary record: never shown as calculated
    const d = x.detail, v = d.values, diffs = d.diffs, cur = e.comp, m = info.module, sel = x.matrixSel || null;
    const basisLabel = BASIS_LABEL(m.salary_basis).replace(/ \(.*\)$/, '');
    const rows = {
      basic: nz(x.basic), gross: nz(x.gross), ctc1: nz(x.ctc1), ctc2: nz(x.ctc2), ctc3: nz(x.ctc3),
    };
    const pendingKeys = [['Basic', rows.basic], ['Gross', rows.gross], ['CTC1', rows.ctc1], ['CTC2', rows.ctc2], ['CTC3', rows.ctc3]].filter(([, val]) => val === null).map(([k]) => k);
    const reason = val.status === 'MISSING_CTC_FORMULA' ? val.reason : (pendingKeys.length ? 'Formula Pending – ' + pendingKeys.map((k) => `${k}: ${d.pending[k] || calc.PENDING}`).join('; ') : null);
    const raw = m.increment_type === 'PERCENT' && x.pct !== null && x.pct !== undefined ? (x.currentBasisValue * x.pct) / 100 : null;
    const fmtMat = sel ? (m.increment_type === 'PERCENT' ? sel.value + '%' : inr(sel.value)) : '—';
    const steps = [
      sel ? `Matrix: appraisal score ${e.score ?? 'not required'} → score range “${sel.range}”; grade ${Number(e.grade).toFixed(1)} is the “Grade ${Number(e.grade).toFixed(1)}” column; the saved matrix value is ${fmtMat}.` : 'Matrix selection not available.',
      m.increment_type === 'PERCENT'
        ? `Increment Amount = ${basisLabel} ${inr(x.currentBasisValue)} × ${x.pct}% ÷ 100 = ${inr(raw === null ? null : r2(raw))}${Math.abs((raw ?? 0) - x.increment) > 0.005 ? ' → rounded (' + cfg.rounding + ') ' + inr(x.increment) : ''}.`
        : `Increment Amount = fixed amount from the matrix = ${inr(x.increment)}${sel && Math.abs(sel.value - x.increment) > 0.005 ? ' (rounded ' + cfg.rounding + ' from ' + inr(sel.value) + ')' : ''}.`,
      `Proposed ${basisLabel} = ${inr(x.currentBasisValue)} + ${inr(x.increment)} = ${inr(x.proposedBasisValue)}.`,
    ];
    const comp = [['Basic', 'Proposed Basic'], ['BasicDA', 'Proposed Basic + DA'], ['Gross', 'Proposed Gross'], ['PF', 'Proposed PF'], ['ESI', 'Proposed ESI'], ['Bonus', 'Proposed Bonus'], ['CTC', 'Proposed Monthly CTC'], ['CTC1', 'Proposed Annual CTC1'], ['CTC2', 'Proposed Annual CTC2'], ['CTC3', 'Proposed Annual CTC3']];
    const ftext = Object.fromEntries(cfg.formulas.map((f) => [f.component === 'GROSS' ? 'Gross' : f.component === 'BONUS' ? 'Bonus' : f.component, f.text]));
    if (m.salary_basis !== 'BASIC') steps.push(`Note: the salary basis is ${basisLabel}. The configured Basic and Gross revision rules (DELTA) add the increment to Basic and Gross, and PF follows Basic, so the proposed monthly CTC can rise by more than the increment.`);
    comp.forEach(([k, label]) => steps.push(v[k] !== null && v[k] !== undefined ? `${label} = ${inr(v[k])}  ⟵  ${ftext[k] || ''}` : `${label}: Formula Pending – ${d.pending[k] || calc.PENDING}`));
    const dg = (k) => diffs[k] || { amount: null, pct: null };
    ['CTC1', 'CTC2', 'CTC3'].forEach((k) => { const df = dg(k); if (df.amount !== null) steps.push(`${k} increment = Proposed ${k} ${inr(v[k])} − Current ${k} ${inr(cur[k])} = ${inr(df.amount)} (${df.pct === null ? '—' : df.pct + '%'})`); });
    const status = val.status === 'SUCCESS' && !pendingKeys.length ? 'CALCULATED' : 'FORMULA_PENDING';
    return {
      ...base, status, reason,
      cur_basic: nz(cur.Basic), cur_gross: nz(cur.Gross), cur_ctc1: nz(cur.CTC1), cur_ctc2: nz(cur.CTC2), cur_ctc3: nz(cur.CTC3),
      new_basic: rows.basic, new_gross: rows.gross, new_ctc1: rows.ctc1, new_ctc2: rows.ctc2, new_ctc3: rows.ctc3,
      inc1: nz(dg('CTC1').amount), inc2: nz(dg('CTC2').amount), inc3: nz(dg('CTC3').amount), pct1: nz(dg('CTC1').pct), pct2: nz(dg('CTC2').pct), pct3: nz(dg('CTC3').pct),
      detail: {
        fy, module: { id: m.id, name: m.name, label: m.label, type: m.increment_type, typeLabel: TYPE_LABEL[m.increment_type], basis: m.salary_basis, basisLabel, source: m.percent_source },
        employee: { code: e.code, name: e.name, department: e.department, grade: e.grade, score: e.score, rank: e.rank },
        matrix: sel ? { range: sel.range, gradeColumn: 'Grade ' + Number(e.grade).toFixed(1), value: sel.value, unit: m.increment_type === 'PERCENT' ? '%' : '₹', version: info.matrixVersion, score: sel.score } : null,
        current: cur, proposed: v, pending: d.pending, componentStatus: Object.fromEntries(Object.entries(d.status || {}).map(([k, st]) => [k, st.label])),
        increment: { type: m.increment_type, matrixValue: sel ? sel.value : null, percentage: x.pct ?? null, currentBasis: x.currentBasisValue, amount: x.increment, proposedBasis: x.proposedBasisValue, effectivePct: d.incrementPctEff },
        diffs: { CTC1: dg('CTC1'), CTC2: dg('CTC2'), CTC3: dg('CTC3') }, steps, unapproved: d.unapproved || {}, warnings: d.warnings || {}, validation: val,
      },
    };
  }

  function calculate(fy, moduleId) {
    if (!fy || !financialYears().includes(fy)) throw new HttpError(400, 'Choose a financial year that has salary records.');
    const info = moduleInfo(moduleId);
    if (!info.ready) throw new HttpError(409, info.issue);
    const ctx = buildCtx(info, fy);
    const cfg = configFor(info, fy, ctx);
    const r = sim.simulate({ fy, all: true, modulesOverride: [info.engine], ctxOverride: ctx });
    const eligible = r.rows.filter((e) => String(e.active || '').trim().toUpperCase() !== 'N');
    const excluded = r.rows.length - eligible.length; // inactive (Active = N)
    const excludedData = r.excluded || []; // master data needs correction - not calculated, not counted
    const results = eligible.map((e) => toResult(e, info, cfg, fy, r.settings));
    const cnt = (s) => results.filter((x) => x.status === s).length;
    db.exec('BEGIN');
    try {
      const old = one('SELECT id FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, info.module.id]);
      if (old) { run('DELETE FROM sc_results WHERE run_id = ?', [old.id]); run('DELETE FROM sc_runs WHERE id = ?', [old.id]); }
      const runId = Number(run(`INSERT INTO sc_runs (fy, module_id, module_name, module_label, increment_type, basis, module_json, matrix_version, matrix_hash, module_hash, calc_hash, data_hash, matrix_status, eligible_n, ok_n, partial_n, error_n, excluded_n, config_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [fy, info.module.id, info.module.name, info.module.label, info.module.increment_type, info.module.salary_basis, JSON.stringify(info.module), info.matrixVersion, info.matrixHash, info.moduleHash, calcHash(), dataHash(fy), cfg.matrixStatus,
        results.length, cnt('CALCULATED'), cnt('FORMULA_PENDING'), cnt('ERROR'), excluded, JSON.stringify(cfg)]).lastInsertRowid);
      results.forEach((x) => run(`INSERT INTO sc_results (run_id, empcode, name, dept, grade, score, status, category, reason, cur_basic, cur_gross, cur_ctc1, cur_ctc2, cur_ctc3, new_basic, new_gross, new_ctc1, new_ctc2, new_ctc3, inc1, inc2, inc3, pct1, pct2, pct3, detail_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [runId, x.empcode, x.name, x.dept, x.grade === null ? null : String(x.grade), x.score, x.status, x.category ?? null, x.reason ?? null, x.cur_basic ?? null, x.cur_gross ?? null, x.cur_ctc1 ?? null, x.cur_ctc2 ?? null, x.cur_ctc3 ?? null,
        x.new_basic ?? null, x.new_gross ?? null, x.new_ctc1 ?? null, x.new_ctc2 ?? null, x.new_ctc3 ?? null, x.inc1 ?? null, x.inc2 ?? null, x.inc3 ?? null, x.pct1 ?? null, x.pct2 ?? null, x.pct3 ?? null, JSON.stringify(x.detail)]));
      run('UPDATE sc_runs SET excluded_n = ?, excluded_json = ? WHERE id = ?', [excluded + excludedData.length, JSON.stringify(excludedData), runId]);
      db.exec('COMMIT');
      return { runId, eligible: results.length, calculated: cnt('CALCULATED'), formulaPending: cnt('FORMULA_PENDING'), errors: cnt('ERROR'), excluded: excluded + excludedData.length, excludedInactive: excluded, excludedEmployees: excludedData, reconciliation: reconcile(results.length, excludedData.length, excluded), breakdown: breakdownOf(results), configIssues: ctx.configIssues || [] };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // ------------------------------------------------------------------ reading saved results
  function runStatus(runRow, info, fy) {
    if (!runRow) return { status: 'NONE', reasons: [] };
    const reasons = [];
    if (runRow.matrix_hash !== info.matrixHash) reasons.push('The module’s matrix changed after this calculation.');
    if (runRow.module_hash !== info.moduleHash) reasons.push('The module configuration (type, value, salary basis or percent source) changed.');
    if (runRow.calc_hash !== calcHash()) reasons.push('The salary formulas / calculation settings changed.');
    if (runRow.data_hash !== dataHash(fy)) reasons.push('The salary or employee data for this financial year changed.');
    return { status: reasons.length ? 'OUTDATED' : 'CURRENT', reasons };
  }
  const sum = (a) => money.sum(a); // whole paise: totals equal the sum of the employee rows
  function summarize(rows) {
    const o = { employees: rows.length, calculated: rows.filter((r) => r.status === 'CALCULATED').length, formulaPending: rows.filter((r) => r.status === 'FORMULA_PENDING').length, errors: rows.filter((r) => r.status === 'ERROR').length };
    [1, 2, 3].forEach((k) => {
      const u = rows.filter((r) => r['new_ctc' + k] !== null && r['cur_ctc' + k] !== null);
      const cur = r2(sum(u.map((r) => r['cur_ctc' + k]))), prop = r2(sum(u.map((r) => r['new_ctc' + k]))), inc = r2(sum(u.map((r) => r['inc' + k])));
      // a total over no calculated employees is unavailable, never zero
      o['ctc' + k] = u.length ? { employees: u.length, current: cur, proposed: prop, increment: inc, pct: cur ? r2((inc / cur) * 100) : null } : { employees: 0, current: null, proposed: null, increment: null, pct: null };
    });
    const ub = rows.filter((r) => r.new_basic !== null && r.cur_basic !== null), ug = rows.filter((r) => r.new_gross !== null && r.cur_gross !== null);
    const total = (u, key) => (u.length ? r2(sum(u.map((r) => r[key]))) : null);
    o.basic = { current: total(ub, 'cur_basic'), proposed: total(ub, 'new_basic') };
    o.gross = { current: total(ug, 'cur_gross'), proposed: total(ug, 'new_gross') };
    return o;
  }
  const groupBy = (rows, key) => {
    const m = new Map();
    rows.forEach((r) => { const k = r[key] === null || r[key] === undefined || r[key] === '' ? '(not specified)' : String(r[key]); if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([name, rs]) => ({ name, ...summarize(rs) }));
  };
  const S = sim.STATUS;
  const category = (r) => {
    if (r.category) return r.category;
    if (r.status === 'CALCULATED') return S.SUCCESS;
    const t = String(r.reason || '');
    if (/No salary record|not in (the )?Employee Master|inconsistent|Employee code/i.test(t)) return S.INVALID_EMPLOYEE;
    if (/blank in the salary record|Missing in the/i.test(t)) return S.MISSING_SALARY_COMPONENTS;
    if (/grade/i.test(t)) return S.MISSING_GRADE_CONFIG;
    if (/score|performance range/i.test(t)) return S.INVALID_SCORE;
    return S.MISSING_CTC_FORMULA;
  };
  /** every one of the six statuses is listed (0 included), so the counts always add up to the employees evaluated */
  const breakdownOf = (rows) => rows.reduce((o, r) => { const c = category(r); o[c] = (o[c] || 0) + 1; return o; }, Object.fromEntries(Object.values(S).map((l) => [l, 0])));
  // rank and the matched performance range are read from the saved calculation snapshot (nothing is recalculated)
  const publicRow = ({ detail_json, run_id, ...r }) => { let d = null; try { d = JSON.parse(detail_json); } catch { /* no snapshot */ } return { ...r, category: category(r), rank: d && d.employee ? d.employee.rank ?? null : null, range: d && d.matrix ? d.matrix.range ?? null : null }; };
  function filtersOf(u) { const g = (k) => u.searchParams.get(k) || ''; return { dept: g('dept'), grade: g('grade'), location: g('location'), q: g('q').toLowerCase().trim(), page: Math.max(1, Number(g('page')) || 1), pageSize: Math.min(200, Math.max(5, Number(g('pageSize')) || 25)) }; }
  function filtered(runId, f) {
    return query('SELECT * FROM sc_results WHERE run_id = ? ORDER BY CAST(empcode AS INTEGER), empcode', [runId]).filter((r) =>
      (!f.dept || r.dept === f.dept) && (!f.grade || String(r.grade) === String(f.grade)) && (!f.q || String(r.empcode).toLowerCase().includes(f.q) || String(r.name || '').toLowerCase().includes(f.q)));
  }

  function meta() {
    const mods = allModules().map((m) => { const i = moduleInfo(m.id); return { id: m.id, label: m.label, name: m.name, type: m.increment_type, typeLabel: TYPE_LABEL[m.increment_type], value: m.increment_value, basis: m.salary_basis, basisLabel: BASIS_LABEL(m.salary_basis), source: m.percent_source, active: !!m.is_active, hasMatrix: !!i.state.matrix, matrixVersion: i.matrixVersion, ready: i.ready, issue: i.issue }; });
    return {
      financialYears: financialYears(), modules: mods,
      departments: query('SELECT DISTINCT Dept v FROM src_employee_master WHERE Dept IS NOT NULL ORDER BY v').map((x) => x.v),
      grades: query('SELECT DISTINCT grade v FROM src_employee_master WHERE grade IS NOT NULL ORDER BY CAST(grade AS REAL)').map((x) => x.v),
      locations: [], locationAvailable: false, // the imported Employee Master has no location column - the filter is shown disabled instead of inventing values
    };
  }
  function results(fy, moduleId, f) {
    if (!fy) throw new HttpError(400, 'Choose a financial year.');
    const info = moduleInfo(moduleId);
    const runRow = one('SELECT * FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, info.module.id]);
    const st = runStatus(runRow, info, fy);
    const ctx = info.state.matrix ? buildCtx(info, fy) : null;
    const base = { fy, module: { id: info.module.id, label: info.module.label, name: info.module.name, type: info.module.increment_type, value: info.module.increment_value, basis: info.module.salary_basis }, ready: info.ready, issue: info.issue, configIssues: info.configIssues || [], status: st.status, outdatedReasons: st.reasons, statuses: Object.values(S), dataStatus: sim.empData.dataStatus(fy) };
    base.config = ctx ? configFor(info, fy, ctx) : null;
    if (!runRow) return { ...base, run: null, excludedEmployees: [] };
    const excludedEmployees = (() => { try { return JSON.parse(runRow.excluded_json || '[]'); } catch { return []; } })();
    const all = query('SELECT * FROM sc_results WHERE run_id = ?', [runRow.id]);
    const rows = filtered(runRow.id, f);
    const total = rows.length, pages = Math.max(1, Math.ceil(total / f.pageSize)), page = Math.min(f.page, pages);
    return {
      ...base,
      run: { id: runRow.id, calculatedAt: runRow.calculated_at, matrixVersion: runRow.matrix_version, matrixStatus: runRow.matrix_status, eligible: runRow.eligible_n, calculated: runRow.ok_n, formulaPending: runRow.partial_n, errors: runRow.error_n, excluded: runRow.excluded_n },
      companySummary: summarize(all), filteredSummary: summarize(rows),
      departments: groupBy(rows, 'dept'), grades: groupBy(rows, 'grade'),
      breakdown: breakdownOf(all), rows: rows.slice((page - 1) * f.pageSize, page * f.pageSize).map(publicRow), pagination: { page, pages, total, pageSize: f.pageSize },
      problems: all.filter((r) => r.status !== 'CALCULATED').map((r) => ({ empcode: r.empcode, name: r.name, status: r.status, category: category(r), reason: r.reason })),
      excludedEmployees, reconciliation: reconcile(all.length, excludedEmployees.length, Math.max(0, (runRow.excluded_n || 0) - excludedEmployees.length)),
    };
  }
  function detail(fy, moduleId, emp) {
    const runRow = one('SELECT * FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, Number(moduleId)]);
    if (!runRow) throw new HttpError(404, 'No saved calculation for this financial year and module. Click Calculate All Employees.');
    const r = one('SELECT * FROM sc_results WHERE run_id = ? AND empcode = ?', [runRow.id, String(emp)]);
    if (!r) throw new HttpError(404, 'Employee not found in this calculation.');
    return { ...publicRow(r), detail: JSON.parse(r.detail_json), calculatedAt: runRow.calculated_at, matrixVersion: runRow.matrix_version };
  }

  // ------------------------------------------------------------------ calculation validation report (read-only: saved results + the stored inputs behind them)
  const REPORT_STATUS = { CALCULATED: 'Calculated', ERROR: 'Error', FORMULA_PENDING: 'Formula Pending', NOT_CALCULATED: 'Not Calculated', OUTDATED: 'Outdated' };
  /** every missing or unusable input of one saved result row, named by field - the engine stops at the first one, this lists them all */
  function inputProblems(r, grades) {
    const out = [];
    const g = r.grade === null || String(r.grade).trim() === '' ? null : Number(r.grade);
    const span = grades.length ? `${Math.min(...grades).toFixed(1)} to ${Math.max(...grades).toFixed(1)}` : 'none';
    if (g === null) out.push('Grade is missing in Employee Master');
    else if (grades.length && !grades.some((x) => Math.abs(Number(x) - g) < 1e-9)) out.push(`Grade ${r.grade} (Employee Master) is not in this module's matrix (grades ${span})`);
    if (r.score === null) out.push('Appraisal score is missing');
    [['cur_basic', 'Basic'], ['cur_gross', 'Gross'], ['cur_ctc1', 'CTC1'], ['cur_ctc2', 'CTC2'], ['cur_ctc3', 'CTC3']].forEach(([k, n]) => { if (r[k] === null) out.push(n + ' is blank in the salary record'); });
    return out;
  }
  function validationReport(f) {
    const fy = f.fy || financialYears()[0] || '';
    const modules = [], rows = [];
    for (const m of allModules().filter((x) => x.is_active && (!f.module || x.id === Number(f.module)))) {
      const info = moduleInfo(m.id);
      const runRow = one('SELECT * FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, m.id]);
      const st = runStatus(runRow, info, fy);
      const summary = { id: m.id, name: m.name, label: m.label, runId: runRow ? runRow.id : null, status: st.status, ready: info.ready, issue: info.issue, outdatedReasons: st.reasons, calculatedAt: runRow ? runRow.calculated_at : null, eligible: runRow ? runRow.eligible_n : 0, calculated: runRow ? runRow.ok_n : 0, formulaPending: runRow ? runRow.partial_n : 0, errors: runRow ? runRow.error_n : 0 };
      summary.confirmable = st.status === 'CURRENT' && summary.errors === 0 && summary.formulaPending === 0 && summary.calculated > 0;
      modules.push(summary);
      if (!runRow) continue;
      const grades = info.state.matrix ? info.state.matrix.grades.map(Number) : [];
      query('SELECT * FROM sc_results WHERE run_id = ? ORDER BY CAST(empcode AS INTEGER), empcode', [runRow.id]).forEach((r) => {
        let d = {}; try { d = JSON.parse(r.detail_json) || {}; } catch { /* no detail stored */ }
        const status = st.status === 'OUTDATED' ? 'OUTDATED' : r.status;
        const val = d.validation || null;
        const problems = r.status === 'CALCULATED' ? [] : (val && val.issues.length ? val.issues.map((i) => `[${i.label}] ${i.message}`) : inputProblems(r, grades));
        if (r.status !== 'CALCULATED' && r.reason && !problems.length) problems.push(r.reason);
        if (st.status === 'OUTDATED') problems.unshift('Saved result is outdated: ' + st.reasons.join(' '));
        rows.push({ empcode: r.empcode, name: r.name, dept: r.dept, grade: r.grade, score: r.score, moduleId: m.id, module: m.name, currentBasic: r.cur_basic, proposedBasic: r.new_basic, currentCtc: nz(d.current && d.current.CTC), proposedCtc: nz(d.proposed && d.proposed.CTC), currentCtc1: r.cur_ctc1, proposedCtc1: r.new_ctc1, status, statusLabel: REPORT_STATUS[status] || status, category: category(r), error: problems.join('; ') });
      });
    }
    const departments = [...new Set(rows.map((r) => r.dept).filter(Boolean))].sort();
    const shown = rows.filter((r) => (!f.dept || r.dept === f.dept) && (!f.status || (f.status === 'PROBLEMS' ? r.status !== 'CALCULATED' : r.status === f.status)));
    return { fy, modules, departments, total: shown.length, rows: shown };
  }
  function validationXlsx(f) {
    const r = validationReport(f), wb = XLSX.utils.book_new();
    const head = ['Employee Code', 'Employee Name', 'Department', 'Grade', 'Appraisal Score', 'Module', 'Current Basic', 'Proposed Basic', 'Current Monthly CTC', 'Proposed Monthly CTC', 'Current Annual CTC1', 'Proposed Annual CTC1', 'Calculation Status', 'Validation Status', 'Error Description'];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...r.rows.map((x) => [x.empcode, x.name, x.dept, x.grade, x.score, x.module, x.currentBasic, x.proposedBasic, x.currentCtc, x.proposedCtc, x.currentCtc1, x.proposedCtc1, x.statusLabel, x.category, x.error])]), 'Validation');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  // ------------------------------------------------------------------ templates for missing data (codes and names come from the stored records; every value HR must supply is left blank)
  const csvLine = (a) => a.map((v) => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',');
  function missingTemplate(type, fy) {
    if (!fy) throw new HttpError(400, 'Choose a financial year.');
    // only employees whose data is GENUINELY absent are listed (same rule as the data status): data that already exists is never asked for again
    const st = sim.empData.dataStatus(fy);
    const byNum = (a, b) => (Number(a.code) - Number(b.code)) || String(a.code).localeCompare(String(b.code));
    let lines;
    if (type === 'master') {
      const list = st.missing.filter((x) => x.source === sim.empData.SOURCE.master).sort(byNum);
      lines = [['empcode', 'NAME', 'grade', 'DOP', 'Qualification', 'Dept', 'Dept_category', 'cost_type'], ...list.map((r) => [r.code, r.name, '', '', '', '', '', ''])];
    } else if (type === 'score') lines = [['EmpCode', 'Increment_Date', 'Appraisal_Score'], ...st.missing.filter((x) => x.field === 'Appraisal Score').sort(byNum).map((r) => [r.code, fy, ''])];
    else throw new HttpError(400, 'Unknown template type.');
    return lines.map(csvLine).join('\r\n') + '\r\n';
  }

  // ------------------------------------------------------------------ exports (current filters applied; header carries calculation date, module, FY and matrix version)
  const EMP_HEAD = ['S.No.', 'Employee Code', 'Employee Name', 'Department', 'Grade', 'Appraisal Score', 'Current Basic', 'Current Gross', 'Current CTC1', 'Current CTC2', 'Current CTC3', 'Proposed Basic', 'Proposed Gross', 'Proposed CTC1', 'Proposed CTC2', 'Proposed CTC3', 'CTC1 Increment Amount', 'CTC2 Increment Amount', 'CTC3 Increment Amount', 'CTC1 Increment %', 'CTC2 Increment %', 'CTC3 Increment %', 'Status', 'Note'];
  const empLine = (r, i) => [i + 1, r.empcode, r.name, r.dept, r.grade, r.score, r.cur_basic, r.cur_gross, r.cur_ctc1, r.cur_ctc2, r.cur_ctc3, r.new_basic, r.new_gross, r.new_ctc1, r.new_ctc2, r.new_ctc3, r.inc1, r.inc2, r.inc3, r.pct1, r.pct2, r.pct3, category(r), r.reason];
  // optional salary views (any combination of Basic / CTC1 / CTC2 / CTC3, e.g. view=basic,ctc3) chosen on Simulate Model: the employee
  // export then carries only those views' columns, in that fixed order; the same saved fields and totals, nothing recalculated.
  // No view = the full export above (unchanged).
  const VIEWS = {
    basic: { label: 'Basic', cols: [['Current Basic', 'cur_basic', 'amt'], ['Proposed Basic', 'new_basic', 'amt']], tot: (s) => [s.basic.current, s.basic.proposed] },
    ...Object.fromEntries([1, 2, 3].map((n) => ['ctc' + n, { label: 'CTC' + n,
      cols: [[`Current CTC${n}`, 'cur_ctc' + n, 'amt'], [`CTC${n} Increment Amount`, 'inc' + n, 'amt'], [`CTC${n} Increment %`, 'pct' + n, 'pct'], [`Proposed CTC${n}`, 'new_ctc' + n, 'amt']],
      tot: (s) => [s['ctc' + n].current, s['ctc' + n].increment, s['ctc' + n].pct, s['ctc' + n].proposed] }])),
  };
  const parseViews = (view) => { const want = String(view || '').toLowerCase().split(',').map((x) => x.trim()); return Object.keys(VIEWS).filter((k) => want.includes(k)); };
  function empTable(view) {
    const keys = parseViews(view);
    const v = keys.length ? { label: keys.map((k) => VIEWS[k].label).join(' + '), cols: keys.flatMap((k) => VIEWS[k].cols), tot: (s) => keys.flatMap((k) => VIEWS[k].tot(s)) } : null;
    if (!v) return { view: null, head: EMP_HEAD, line: empLine, sum: sumCols, fmt: (i) => (i >= 19 ? 'pct' : i >= 6 ? 'amt' : '') };
    return { view: v, head: [...EMP_HEAD.slice(0, 6), ...v.cols.map((c) => c[0]), 'Status', 'Note'],
      line: (r, i) => [i + 1, r.empcode, r.name, r.dept, r.grade, r.score, ...v.cols.map((c) => r[c[1]]), category(r), r.reason],
      sum: (s) => ['Total', '', '', '', '', '', ...v.tot(s), '', ''], fmt: (i) => (i >= 6 && i < 6 + v.cols.length ? v.cols[i - 6][2] : '') };
  }
  const withView = (head, et) => (et.view ? [...head.slice(0, -1), ['Salary view', et.view.label], head[head.length - 1]] : head);
  // several increment models side by side (modules=3,2,4): each model's OWN saved results, joined by employee code; for every model
  // and every selected salary value (view=basic,ctc1,...) the current and proposed amounts, then each model's status. Read only.
  const VAL_LABEL = { basic: 'Basic', ctc1: 'CTC1', ctc2: 'CTC2', ctc3: 'CTC3' };
  function multiTable(fy, ids, f, view) {
    const keys = parseViews(view).length ? parseViews(view) : Object.keys(VAL_LABEL);
    const sets = ids.map((id) => { const d = exportData(fy, id, f); return { d, name: d.runRow.module_name, by: new Map(d.rows.map((r) => [String(r.empcode), r])) }; });
    const codes = []; const seen = new Set();
    sets.forEach((x) => x.d.rows.forEach((r) => { const c = String(r.empcode); if (!seen.has(c)) { seen.add(c); codes.push(c); } }));
    const pick = (c) => { for (const x of sets) { const r = x.by.get(c); if (r) return r; } return {}; };
    const fld = (k, cur) => (k === 'basic' ? (cur ? 'cur_basic' : 'new_basic') : (cur ? 'cur_' : 'new_') + k);
    const valCols = sets.flatMap((x) => keys.flatMap((k) => [[`${x.name} Current ${VAL_LABEL[k]}`, x, fld(k, true)], [`${x.name} Proposed ${VAL_LABEL[k]}`, x, fld(k, false)]]));
    const head = ['S.No.', 'Employee Code', 'Employee Name', 'Department', 'Grade', 'Appraisal Score', ...valCols.map((c) => c[0]), ...sets.map((x) => x.name + ' Status')];
    const lines = codes.map((c, i) => { const b = pick(c); return [i + 1, b.empcode, b.name, b.dept, b.grade, b.score, ...valCols.map(([, x, k]) => { const r = x.by.get(c); return r ? r[k] : null; }), ...sets.map((x) => { const r = x.by.get(c); return r ? category(r) : 'Not in this calculation'; })]; });
    const total = ['Total', '', '', '', '', '', ...sets.flatMap((x) => keys.flatMap((k) => { const t = k === 'basic' ? x.d.sum.basic : x.d.sum[k]; return [t.current, t.proposed]; })), ...sets.map(() => '')];
    const meta = [['TVS Sensing Solutions – Salary Simulation: Increment Model Comparison'], ['Financial year', fy], ['Models compared', sets.map((x) => x.name).join(', ')],
      ['Calculation dates', sets.map((x) => `${x.name}: ${x.d.runRow.calculated_at} (matrix ${x.d.runRow.matrix_version})`).join('; ')],
      ['Result status', sets.map((x) => `${x.name}: ${x.d.head.find((h) => h[0] === 'Result status')[1]}`).join('; ')],
      ['Filters', x0(sets).filters], ['Salary values', keys.map((k) => VAL_LABEL[k]).join(' + ')], []];
    return { meta, head, lines, total, fmt: (i) => (i >= 6 && i < 6 + valCols.length ? 'amt' : ''), names: sets.map((x) => x.name) };
  }
  const x0 = (sets) => ({ filters: sets[0].d.head.find((h) => h[0] === 'Filters')[1] });
  function exportData(fy, moduleId, f) {
    const info = moduleInfo(moduleId);
    const runRow = one('SELECT * FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, info.module.id]);
    if (!runRow) throw new HttpError(404, 'No saved calculation to export. Click Calculate All Employees first.');
    const rows = filtered(runRow.id, f), st = runStatus(runRow, info, fy);
    const head = [['TVS Sensing Solutions – Salary Simulation: Calculation Results'], ['Calculation date', runRow.calculated_at], ['Financial year', fy], ['Module', `${runRow.module_label} (${runRow.module_name})`], ['Matrix version', runRow.matrix_version], ['Result status', st.status === 'OUTDATED' ? 'OUTDATED – ' + st.reasons.join(' ') : (st.status === 'CURRENT' ? 'Current' : st.status)], ['Filters', [f.dept && 'Department ' + f.dept, f.grade && 'Grade ' + f.grade, f.q && 'Search "' + f.q + '"'].filter(Boolean).join(', ') || 'None'], []];
    return { head, rows, sum: summarize(rows), depts: groupBy(rows, 'dept'), grades: groupBy(rows, 'grade'), runRow };
  }
  const sumCols = (s) => ['Total', '', '', '', '', '', s.basic.current, s.gross.current, s.ctc1.current, s.ctc2.current, s.ctc3.current, s.basic.proposed, s.gross.proposed, s.ctc1.proposed, s.ctc2.proposed, s.ctc3.proposed, s.ctc1.increment, s.ctc2.increment, s.ctc3.increment, s.ctc1.pct, s.ctc2.pct, s.ctc3.pct, '', ''];
  const grpHead = ['Group', 'Employees', 'Current CTC1', 'Proposed CTC1', 'CTC1 Increment', 'CTC1 %', 'Current CTC2', 'Proposed CTC2', 'CTC2 Increment', 'CTC2 %', 'Current CTC3', 'Proposed CTC3', 'CTC3 Increment', 'CTC3 %'];
  const grpLine = (g) => [g.name, g.employees, g.ctc1.current, g.ctc1.proposed, g.ctc1.increment, g.ctc1.pct, g.ctc2.current, g.ctc2.proposed, g.ctc2.increment, g.ctc2.pct, g.ctc3.current, g.ctc3.proposed, g.ctc3.increment, g.ctc3.pct];
  function companyRows(s) { return [['CTC', 'Current Annual', 'Proposed Annual', 'Total Increment Amount', 'Overall Increment %', 'Employees included'], ...[1, 2, 3].map((k) => ['CTC' + k, s['ctc' + k].current, s['ctc' + k].proposed, s['ctc' + k].increment, s['ctc' + k].pct, s['ctc' + k].employees])]; }
  function xlsx(fy, moduleId, f, scope, view, ids) {
    if (scope === 'employee' && ids && ids.length) {
      const m = multiTable(fy, ids, f, view), wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...m.meta, m.head, ...m.lines, m.total]), 'Model comparison');
      return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    }
    const d = exportData(fy, moduleId, f), wb = XLSX.utils.book_new();
    if (scope === 'employee') {
      const et = empTable(view);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...withView(d.head, et), et.head, ...d.rows.map(et.line), et.sum(d.sum)]), 'Employee-wise');
    } else {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...d.head, ['Employees', d.sum.employees], ['Calculated', d.sum.calculated], ['Formula Pending', d.sum.formulaPending], ['Errors', d.sum.errors], [], ...companyRows(d.sum)]), 'Company Summary');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...d.head, grpHead, ...d.depts.map(grpLine)]), 'Department-wise');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...d.head, grpHead, ...d.grades.map(grpLine)]), 'Grade-wise');
    }
    // employees excluded from this run (master data needs correction): listed, never included in any figure above
    const rr = one('SELECT excluded_json FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, moduleInfo(moduleId).module.id]);
    const ex = (() => { try { return JSON.parse((rr && rr.excluded_json) || '[]'); } catch { return []; } })();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Excluded Employees – Data Correction Required'], ['Not included in any calculation, CTC1/CTC2/CTC3 figure or total. Re-included automatically once the master data is valid.'], [], ['Employee Code', 'Employee Name', 'Department', 'Grade (as stored)', 'Appraisal Score (as stored)', 'Exclusion Reason'], ...ex.map((e) => [e.code, e.name, e.department, e.grade, e.score, e.reason])]), 'Excluded Employees');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }
  function pdfHtml(fy, moduleId, f, scope, view, ids) {
    if (scope === 'employee' && ids && ids.length) {
      const m = multiTable(fy, ids, f, view);
      const td = (v, i) => `<td${typeof v === 'number' ? ' class="n"' : ''}>${typeof v === 'number' && m.fmt(i) === 'amt' ? inr(v) : esc(v ?? '')}</td>`;
      return `<!doctype html><html><head><meta charset="utf-8"><title>Salary Simulation – Increment Model Comparison</title><style>
      body{font-family:Segoe UI,Arial,sans-serif;color:#1F3A52;margin:18px}h2{color:#1F4E79;margin:0 0 4px}table{border-collapse:collapse;width:100%;font-size:9px}th{background:#EAF3FA;border:1px solid #9DB8CC;padding:3px;text-align:left}td{border:1px solid #C9DCEA;padding:2px 3px}td.n{text-align:right}.meta{font-size:12px;margin-bottom:10px}.meta b{display:inline-block;min-width:130px}
      @media print{@page{size:landscape;margin:8mm}body{margin:0}}</style></head><body>
      <h2>${esc(m.meta[0][0])}</h2><div class="meta">${m.meta.slice(1, -1).map(([k, v]) => `<div><b>${esc(k)}</b>${esc(v)}</div>`).join('')}</div>
      <table><thead><tr>${m.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${[...m.lines, m.total].map((l) => `<tr>${l.map(td).join('')}</tr>`).join('')}</tbody></table>
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`;
    }
    const d = exportData(fy, moduleId, f), et = empTable(scope === 'employee' ? view : null);
    if (et.view) d.head = withView(d.head, et);
    const cell = (v, i) => { const t = et.fmt(i); return `<td${typeof v === 'number' ? ' class="n"' : ''}>${typeof v === 'number' ? (t === 'pct' ? v + '%' : (t === 'amt' ? inr(v) : v)) : esc(v ?? '')}</td>`; };
    const tbl = (head, lines, fmt) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${lines.map((l) => `<tr>${l.map((v, i) => fmt(v, i)).join('')}</tr>`).join('')}</tbody></table>`;
    const gfmt = (v, i) => `<td${typeof v === 'number' ? ' class="n"' : ''}>${typeof v === 'number' ? (i === 1 ? v : ([5, 9, 13].includes(i) ? v + '%' : inr(v))) : esc(v ?? '')}</td>`;
    const body = scope === 'employee'
      ? tbl(et.head, [...d.rows.map(et.line), et.sum(d.sum)], cell)
      : `<h3>Company summary</h3>${tbl(companyRows(d.sum)[0], companyRows(d.sum).slice(1), (v, i) => `<td${typeof v === 'number' ? ' class="n"' : ''}>${typeof v === 'number' ? (i === 4 ? v + '%' : i === 5 ? v : inr(v)) : esc(v ?? '')}</td>`)}<p>Employees ${d.sum.employees} · Calculated ${d.sum.calculated} · Formula Pending ${d.sum.formulaPending} · Errors ${d.sum.errors}</p><h3>Department-wise</h3>${tbl(grpHead, d.depts.map(grpLine), gfmt)}<h3>Grade-wise</h3>${tbl(grpHead, d.grades.map(grpLine), gfmt)}`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>Salary Simulation – ${scope === 'employee' ? 'Employee-wise' : 'Company-level'} Results</title><style>
      body{font-family:Segoe UI,Arial,sans-serif;color:#1F3A52;margin:18px}h2{color:#1F4E79;margin:0 0 4px}h3{color:#1F4E79}table{border-collapse:collapse;width:100%;font-size:10px;margin-bottom:12px}th{background:#EAF3FA;border:1px solid #9DB8CC;padding:4px;text-align:left}td{border:1px solid #C9DCEA;padding:3px 4px}td.n{text-align:right}.meta{font-size:12px;margin-bottom:10px}.meta b{display:inline-block;min-width:120px}
      @media print{@page{size:landscape;margin:10mm}body{margin:0}}</style></head><body>
      <h2>TVS Sensing Solutions – Salary Simulation: Calculation Results (${scope === 'employee' ? 'Employee-wise' : 'Company-level'})</h2>
      <div class="meta">${d.head.slice(1, et.view ? 8 : 7).map(([k, v]) => `<div><b>${esc(k)}</b>${esc(v)}</div>`).join('')}</div>${body}
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`;
  }

  // ------------------------------------------------------------------ Appraisal workflow: model selected for simulation (history kept; the latest row is current)
  function selection(fy) {
    if (!fy) throw new HttpError(400, 'Choose a financial year.');
    const rows = query('SELECT * FROM appraisal_model_selection WHERE fy = ? ORDER BY id DESC', [fy]);
    const cur = rows[0] || null;
    let current = null;
    if (cur) {
      const m = allModules().find((x) => x.id === Number(cur.module_id));
      let now = null; try { now = m ? moduleInfo(m.id) : null; } catch { now = null; }
      current = { ...cur, exists: !!m, name: m ? m.name : cur.module_name, label: m ? m.label : cur.module_name, ready: !!(now && now.ready), issue: now ? now.issue : 'This module no longer exists in Model Creation.',
        matrixVersionNow: now ? now.matrixVersion : null, matrixChanged: !!(now && cur.matrix_version && now.matrixVersion !== cur.matrix_version) };
    }
    return { fy, current, history: rows.slice(0, 20) };
  }
  function selectModel(fy, moduleId, userId) {
    if (!fy || !financialYears().includes(fy)) throw new HttpError(400, 'Choose a financial year that has salary records.');
    const info = moduleInfo(moduleId);
    if (!info.ready) throw new HttpError(409, `${info.module.name} cannot be selected yet: ${info.issue}`);
    const user = userId ? one('SELECT id, full_name FROM users WHERE id = ? AND status = 1', [Number(userId)]) : null;
    const by = user ? user.full_name : 'Not recorded';
    run('INSERT INTO appraisal_model_selection (fy, module_id, module_name, matrix_version, selected_by_id, selected_by) VALUES (?,?,?,?,?,?)', [fy, info.module.id, info.module.name, info.matrixVersion, user ? user.id : null, by]);
    run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Update', 'Appraisal model selection', ?)", [user ? user.id : null, `FY ${fy}: ${info.module.name} (matrix ${info.matrixVersion}) selected for simulation by ${by}`]);
    return selection(fy);
  }

  // ------------------------------------------------------------------ HTTP
  const readBody = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) reject(new Error('Body too large')); }); req.on('end', () => resolve(b)); req.on('error', reject); });
  async function handle(req, res, u) {
    try {
      const p = u.pathname, g = (k) => u.searchParams.get(k) || '';
      if (req.method === 'GET') {
        if (p === '/api/salary-calc/missing-template') {
          const csv = missingTemplate(g('type'), g('fy'));
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${g('type') === 'score' ? 'appraisal_scores_to_fill' : 'employee_grades_to_fill'}.csv"` });
          return res.end(csv);
        }
        if (p === '/api/salary-calc/meta') return writeJson(res, 200, meta());
        if (p === '/api/salary-calc/selection') return writeJson(res, 200, selection(g('fy')));
        if (p === '/api/salary-calc/data-status') return writeJson(res, 200, sim.empData.dataStatus(g('fy') || financialYears()[0]));
        if (p === '/api/salary-calc/validation') {
          const f = { fy: g('fy'), module: g('module'), dept: g('dept'), status: g('status') };
          if (g('format') !== 'xlsx') return writeJson(res, 200, validationReport(f));
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="TVS_Calculation_Validation.xlsx"' });
          return res.end(validationXlsx(f));
        }
        if (p === '/api/salary-calc/results') return writeJson(res, 200, results(g('fy'), g('module'), filtersOf(u)));
        if (p === '/api/salary-calc/preview') return writeJson(res, 200, preview(g('fy'), g('module'), g('codes').split(',')));
        if (p === '/api/salary-calc/detail') return writeJson(res, 200, detail(g('fy'), g('module'), g('emp')));
        if (p === '/api/salary-calc/export') {
          const scope = g('scope') === 'company' ? 'company' : 'employee', f = filtersOf(u);
          const view = scope === 'employee' ? parseViews(g('view')).join(',') : '';
          const ids = scope === 'employee' ? [...new Set(g('modules').split(',').map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))] : [];
          if (g('format') === 'pdf') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(pdfHtml(g('fy'), g('module'), f, scope, view, ids)); }
          const buf = xlsx(g('fy'), g('module'), f, scope, view, ids);
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="TVS_Salary_Calc_${scope}_${g('fy')}_M${ids.length ? ids.join('-') : g('module')}${view ? '_' + view.toUpperCase().replace(/,/g, '-') : ''}.xlsx"` });
          return res.end(buf);
        }
        return writeJson(res, 404, { error: 'Unknown salary-calculation endpoint' });
      }
      if (req.method === 'POST' && p === '/api/salary-calc/selection') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return writeJson(res, 200, { success: true, ...selectModel(String(body.fy || ''), body.module_id, body.userId) });
      }
      if (req.method === 'POST' && p === '/api/salary-calc/calculate') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return writeJson(res, 200, { success: true, ...calculate(String(body.fy || ''), body.module_id) });
      }
      return writeJson(res, 405, { error: 'Method not allowed' });
    } catch (e) {
      if (e instanceof HttpError) return writeJson(res, e.code, { error: e.message });
      return writeJson(res, 500, { error: e.message });
    }
  }
  // ---- read helpers for Financial Comparison (no recalculation: only saved results are read)
  /** What the existing engine gives for the chosen employees with the CURRENT data (e.g. right after a score upload) -
   *  the same simulate() + toResult() path as calculate(), but nothing is saved. Saved results are refreshed only by calculate(). */
  function preview(fy, moduleId, codes) {
    if (!fy || !financialYears().includes(fy)) throw new HttpError(400, 'Choose a financial year that has salary records.');
    const want = [...new Set((codes || []).map((c) => String(c).trim()).filter(Boolean))];
    if (!want.length) throw new HttpError(400, 'No employees given.');
    const info = moduleInfo(moduleId);
    if (!info.ready) throw new HttpError(409, info.issue);
    const ctx = buildCtx(info, fy), cfg = configFor(info, fy, ctx);
    const r = sim.simulate({ fy, all: true, codes: want, modulesOverride: [info.engine], ctxOverride: ctx });
    const rows = r.rows.map((e) => {
      const x = toResult(e, info, cfg, fy, r.settings), d = x.detail || {}, mx = d.matrix || null, inc = d.increment || {};
      return { empcode: x.empcode, name: x.name, dept: x.dept, grade: x.grade, score: x.score, range: mx ? mx.range : null, matrixValue: mx ? mx.value : null, matrixUnit: mx ? mx.unit : null,
        increment: inc.amount ?? null, status: x.status, category: x.category ?? null, reason: x.reason ?? null,
        cur_basic: x.cur_basic ?? null, cur_gross: x.cur_gross ?? null, cur_ctc1: x.cur_ctc1 ?? null, cur_ctc2: x.cur_ctc2 ?? null, cur_ctc3: x.cur_ctc3 ?? null,
        new_basic: x.new_basic ?? null, new_gross: x.new_gross ?? null, new_ctc1: x.new_ctc1 ?? null, new_ctc2: x.new_ctc2 ?? null, new_ctc3: x.new_ctc3 ?? null };
    });
    const found = new Set(rows.map((x) => String(x.empcode)));
    const excluded = (r.excluded || []).filter((x) => want.includes(String(x.code)));
    const st = statusOf(fy, info.module.id);
    return { fy, module: { id: info.module.id, name: info.module.name, label: info.module.label, type: info.module.increment_type, typeLabel: TYPE_LABEL[info.module.increment_type] },
      rows, excluded, notFound: want.filter((c) => !found.has(c) && !excluded.some((x) => String(x.code) === c)), savedResults: { status: st.status, reasons: st.reasons, calculatedAt: st.runRow ? st.runRow.calculated_at : null } };
  }
  function statusOf(fy, moduleId) {
    const info = moduleInfo(moduleId);
    const runRow = one('SELECT * FROM sc_runs WHERE fy = ? AND module_id = ?', [fy, info.module.id]);
    const st = runStatus(runRow, info, fy);
    return { info, runRow, status: st.status, reasons: st.reasons };
  }
  const rowsOf = (runId) => query('SELECT * FROM sc_results WHERE run_id = ? ORDER BY CAST(empcode AS INTEGER), empcode', [runId]).map(publicRow);
  function engineOverride(fy, moduleId) { const info = moduleInfo(moduleId); if (!info.ready) throw new HttpError(409, info.issue); return { modulesOverride: [info.engine], ctxOverride: buildCtx(info, fy) }; }
  return { handle, missingTemplate, calculate, preview, selection, selectModel, category, breakdownOf, validationReport, results, statusOf, rowsOf, summarize, groupBy, engineOverride, allModules, financialYears, TYPE_LABEL, BASIS_LABEL };
};
