'use strict';
/**
 * Guided Salary Simulation wizard (server side).
 * A thin orchestration layer over the EXISTING engine: sim.js (simulation, formula approval, model approval, orders) and
 * matrix.js (approved appraisal matrix, role model). It adds only: saved wizard drafts, run log, audited manual
 * adjustments, a submit/approve workflow with comments, and an order-generation record.
 * Nothing is hardcoded: rules, formulas, matrix and salaries are read from the existing tables.
 * Identity = X-User-Id (same trust model as the matrix and HR formula approval); roles are checked HERE, not in the browser.
 */
const crypto = require('crypto');
const XLSX = require('xlsx');
const calc = require('./calc');

module.exports = function createWizard({ db, run, query, one, writeJson, sim, matrixApi }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sim_wizard_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, fy TEXT, version INTEGER DEFAULT 1, status TEXT DEFAULT 'DRAFT', step INTEGER DEFAULT 1,
      model_id INTEGER, selection_json TEXT, rules_json TEXT, created_by TEXT, created_by_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      effective_date TEXT, submit_comment TEXT, submitted_by TEXT, submitted_by_id INTEGER, submitted_at TEXT, submitted_hash TEXT,
      decision_comment TEXT, decided_by TEXT, decided_at TEXT, approval_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS sim_wizard_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id INTEGER, run_no INTEGER, config_hash TEXT, summary_json TEXT, created_by TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sim_wizard_adjust (
      id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id INTEGER, module_id INTEGER, empcode TEXT, original_increment REAL, adjusted_increment REAL, reason TEXT,
      user_id INTEGER, user_name TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP, active INTEGER DEFAULT 1, removed_by TEXT, removed_at TEXT, removed_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS sim_wizard_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id INTEGER, at TEXT DEFAULT CURRENT_TIMESTAMP, user_name TEXT, user_role TEXT, event TEXT, detail TEXT
    );
    CREATE TABLE IF NOT EXISTS sim_order_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, approval_id INTEGER, draft_id INTEGER, event TEXT, user_name TEXT, user_role TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP, employees INTEGER, note TEXT
    );
  `);
  for (const [col, ddl] of [['comments', 'TEXT'], ['approver_user_id', 'INTEGER'], ['wizard_draft_id', 'INTEGER']]) {
    if (!query('PRAGMA table_info(sim_approvals)').some((c) => c.name === col)) db.exec(`ALTER TABLE sim_approvals ADD COLUMN ${col} ${ddl}`);
  }
  run("INSERT OR IGNORE INTO sim_settings (key, value, approved) VALUES ('wizard_separate_approver', '0', 0)");

  class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
  const bad = (m, extra) => new HttpError(400, m, extra);
  const readBody = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 4e6) reject(new Error('Body too large')); }); req.on('end', () => resolve(b)); req.on('error', reject); });
  const userOf = (req, body) => { const id = Number(req.headers['x-user-id'] || (body && body.userId) || 0); return id ? one('SELECT id, full_name, role_name FROM users WHERE id = ? AND status = 1', [id]) || null : null; };
  const canEdit = (u) => !!u && matrixApi.canEdit(u);
  const isApprover = (u) => !!u && (sim.authorisedApprovers().users.some((x) => x.id === u.id) || /administrator/i.test(u.role_name || ''));
  const need = (u, kind) => {
    if (!u) throw new HttpError(401, 'Identify yourself: choose the user you are acting as (the server records every action against a named user).');
    if (kind === 'edit' && !canEdit(u)) throw new HttpError(403, `Your role (${u.role_name || 'none'}) can view the simulation but cannot create, run, adjust or submit it. Authorised: HR Manager, Administrator.`);
    if (kind === 'approve' && !isApprover(u)) throw new HttpError(403, `Your role (${u.role_name || 'none'}) cannot approve or reject a model. Authorised: ${sim.authorisedApprovers().users.map((x) => x.role_name).concat('Administrator').filter((v, i, a) => a.indexOf(v) === i).join(', ')}.`);
  };
  const ev = (draftId, u, event, detail) => run('INSERT INTO sim_wizard_events (draft_id, user_name, user_role, event, detail) VALUES (?,?,?,?,?)', [draftId, u ? u.full_name : null, u ? u.role_name : null, event, detail || null]);
  const audit = (u, action, entity, text) => run('INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?,?,?,?)', [u ? u.id : 1, action, entity, text]);
  const jparse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
  const round2 = (v) => Math.round(v * 100) / 100;

  // ------------------------------------------------------------------ drafts
  const draftOf = (id) => { const d = one('SELECT * FROM sim_wizard_drafts WHERE id = ?', [Number(id)]); if (!d) throw new HttpError(404, 'Simulation draft not found'); return { ...d, selection: jparse(d.selection_json, { codes: [] }), rules: jparse(d.rules_json, null) }; };
  const draftView = (d) => { const { selection_json, rules_json, ...rest } = d; return rest; };
  const editable = (d) => ['DRAFT', 'REJECTED'].includes(d.status);
  const rulesSnapshot = () => query('SELECT id, name, increment_type, increment_value, basis, percent_mode, is_active FROM sim_modules ORDER BY id');
  function saveDraft(body, u) {
    need(u, 'edit');
    const fy = String(body.fy || '').trim();
    if (!fy) throw bad('Select a financial year.');
    const codes = Array.isArray(body.selection && body.selection.codes) ? body.selection.codes.map(String) : [];
    const selection = { mode: body.selection && body.selection.mode === 'SELECTED' ? 'SELECTED' : 'ALL', codes, filters: (body.selection && body.selection.filters) || {} };
    const modelId = body.modelId ? Number(body.modelId) : null;
    if (modelId && !one('SELECT 1 x FROM sim_modules WHERE id = ?', [modelId])) throw bad('Unknown increment model.');
    const step = Math.max(1, Math.min(9, Number(body.step) || 1));
    if (body.id) {
      const d = draftOf(body.id);
      if (!editable(d)) throw new HttpError(409, `This simulation is ${d.status.replace('_', ' ').toLowerCase()} and can no longer be edited. Create a new version instead.`);
      run('UPDATE sim_wizard_drafts SET name = ?, fy = ?, step = ?, model_id = ?, selection_json = ?, rules_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [String(body.name || d.name).slice(0, 120), fy, step, modelId, JSON.stringify(selection), JSON.stringify(rulesSnapshot()), d.id]);
      ev(d.id, u, 'SAVED', `Step ${step}; ${codes.length} employees; model ${modelId || 'not chosen'}`);
      return { id: d.id };
    }
    const n = one('SELECT COUNT(*) n FROM sim_wizard_drafts').n + 1;
    const id = Number(run('INSERT INTO sim_wizard_drafts (name, fy, step, model_id, selection_json, rules_json, created_by, created_by_id) VALUES (?,?,?,?,?,?,?,?)', [String(body.name || `Simulation ${n} - FY ${fy}`).slice(0, 120), fy, step, modelId, JSON.stringify(selection), JSON.stringify(rulesSnapshot()), u.full_name, u.id]).lastInsertRowid);
    ev(id, u, 'CREATED', `FY ${fy}; ${codes.length} employees`);
    return { id };
  }
  /** copy of an existing simulation as a new version (the original keeps its run log, adjustments and approval) */
  function newVersion(body, u) {
    need(u, 'edit');
    const d = draftOf(body.id);
    const ver = one('SELECT MAX(version) v FROM sim_wizard_drafts WHERE fy = ? AND name = ?', [d.fy, d.name]).v + 1;
    const id = Number(run('INSERT INTO sim_wizard_drafts (name, fy, version, step, model_id, selection_json, rules_json, created_by, created_by_id) VALUES (?,?,?,?,?,?,?,?,?)', [d.name, d.fy, ver, 5, d.model_id, d.selection_json, JSON.stringify(rulesSnapshot()), u.full_name, u.id]).lastInsertRowid);
    ev(id, u, 'NEW_VERSION', `Version ${ver} created from simulation #${d.id}`);
    return { id };
  }

  // ------------------------------------------------------------------ employees (step 1)
  function employeesFor(fy) {
    if (!fy) throw bad('Select a financial year.');
    const r = sim.simulate({ fy, all: true });
    const cs = sim.currentSalary(fy);
    const missing = new Map(cs.employees.map((e) => [String(e.empcode), e.missing]));
    const rows = r.rows.map((e) => {
      const m = missing.get(String(e.code)) || (e.hasSalary ? [] : ['No salary record for ' + fy]);
      const mm = e.hasSalary ? m : [`No salary record for ${fy}`, ...m.filter((x) => !/^No salary record/.test(x))];
      return { code: e.code, name: e.name, department: e.department, deptCategory: e.deptCategory, costType: e.costType, grade: e.grade, rating: e.score, hasSalary: e.hasSalary, inMaster: e.inMaster, isTest: e.isTest, basic: e.hasSalary ? e.current.basic : null, gross: e.hasSalary ? e.current.gross : null, ctc1: e.hasSalary ? e.comp.CTC1 : null, issues: mm, complete: mm.length === 0 };
    });
    return { fy, financialYears: r.lists.financialYears, departments: r.lists.departments, grades: r.lists.grades, costTypes: r.lists.costTypes, deptCategories: [...new Set(rows.map((x) => x.deptCategory).filter(Boolean))].sort(), employees: rows, totals: { all: rows.length, withSalary: rows.filter((x) => x.hasSalary).length, incomplete: rows.filter((x) => !x.complete).length, noSalary: rows.filter((x) => !x.hasSalary).length }, designationAvailable: false };
  }

  // ------------------------------------------------------------------ rules (step 3)
  function describeModule(m) {
    const per = m.increment_type === 'PERCENT';
    const val = m.increment_value;
    return {
      id: m.id, name: m.name, type: m.increment_type, basis: m.basis, percentMode: m.percent_mode, value: val, active: !!m.is_active,
      kind: per ? 'Percentage-based increment' : 'Fixed-amount increment',
      method: per
        ? (m.percent_mode === 'MATRIX_START' ? `Percentage from the approved Appraisal Matrix (grade x appraisal score), with this model's own starting increment of ${val === null || val === undefined ? 'not set' : val + ' %'} (the whole matrix is shifted by the difference from the matrix starting increment)` : 'Percentage read directly from the approved Appraisal Matrix (grade x appraisal score)')
        : `Fixed amount of ${val === null || val === undefined ? 'not set' : '₹' + val} added to ${m.basis === 'BASIC' ? 'Basic' : m.basis} for every employee`,
      editableField: per ? (m.percent_mode === 'MATRIX_START' ? 'Starting increment (%)' : null) : 'Fixed amount (₹)',
      gradeWise: per ? 'Grade-wise and appraisal-score-wise through the approved matrix (edit it in Dynamic Appraisal Matrix)' : 'Not supported - one amount for all employees',
    };
  }
  function saveRule(body, u) {
    need(u, 'edit');
    const m = one('SELECT * FROM sim_modules WHERE id = ?', [Number(body.moduleId)]);
    if (!m) throw bad('Unknown increment model.');
    const d = describeModule(m);
    if (!d.editableField) throw bad(`${m.name} takes its percentages from the approved Appraisal Matrix; change them in Dynamic Appraisal Matrix.`);
    const raw = body.value;
    if (raw === '' || raw === null || raw === undefined || !Number.isFinite(Number(raw))) throw bad('Enter a number - the value is never assumed.');
    const v = Number(raw);
    if (v < 0 || (m.increment_type === 'PERCENT' && v > 30)) throw bad(m.increment_type === 'PERCENT' ? 'A starting percentage must be between 0 and 30.' : 'An amount cannot be negative.');
    if (m.increment_type === 'FIXED' && Math.round(v * 100) !== v * 100) throw bad('An amount can have at most two decimals.');
    if (Number(m.increment_value) === v) return { unchanged: true, module: describeModule(m) };
    run('UPDATE sim_modules SET increment_value = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [v, m.id]);
    audit(u, 'Update', 'Increment model rule', `${u.full_name} changed ${m.name} ${d.editableField} from ${m.increment_value} to ${v} (Salary Simulation wizard)`);
    if (body.draftId) ev(Number(body.draftId), u, 'RULE_CHANGED', `${m.name}: ${m.increment_value} -> ${v}`);
    return { module: describeModule(one('SELECT * FROM sim_modules WHERE id = ?', [m.id])) };
  }

  // ------------------------------------------------------------------ formula validation (step 4)
  const CONFIRMED_RULES = [
    ['Basic + DA = Basic plus DA', /^Basic \+ DA = Basic \+ DA/],
    ['Gross = Basic + DA + HRA + Education + Medical + Conveyance + Washing + Special Allowance + PDA', /^Gross =/],
    ['Monthly CTC = Gross + PF + ESI + Bonus', /^CTC = Gross/],
    ['Annual CTC1 = Monthly CTC x 12, rounded to the nearest rupee', /^CTC1 = Monthly CTC/],
  ];
  function validation(d) {
    const mod = one('SELECT * FROM sim_modules WHERE id = ?', [d.model_id]);
    const history = query('SELECT * FROM src_salary_history');
    const ver = calc.verifyFormulas(history).results;
    const checks = CONFIRMED_RULES.map(([label, re]) => {
      if (/^Annual CTC1/.test(label)) {
        // the imported CTC1 is stored to the paisa; the rule rounds to the rupee, so the test is "within half a rupee of Monthly CTC x 12"
        const pairs = history.filter((r) => calc.num(r.CTC) !== null && calc.num(r.CTC1) !== null);
        const within = pairs.filter((r) => Math.abs(calc.num(r.CTC) * 12 - calc.num(r.CTC1)) <= 0.5);
        const exact = pairs.filter((r) => Math.round(calc.num(r.CTC) * 12) === calc.num(r.CTC1));
        const status = !pairs.length ? 'Not tested' : (within.length === pairs.length ? 'Passed' : 'Failed');
        const worst = pairs.reduce((m, r) => Math.max(m, Math.abs(calc.num(r.CTC) * 12 - calc.num(r.CTC1))), 0);
        return { kind: 'Relationship in the salary records', label, status, detail: pairs.length ? `Holds for ${within.length} of ${pairs.length} historical records to within ₹0.50 (largest difference ₹${worst.toFixed(2)}).` + (exact.length < pairs.length ? ' The imported CTC1 is stored to the paisa (not rounded); revised CTC1 is rounded to the rupee.' : '') : 'No records available to test', blocking: status === 'Failed' };
      }
      const t = ver.find((x) => re.test(x.formula));
      const status = !t || t.tested === 0 ? 'Not tested' : (t.matched === t.tested ? 'Passed' : 'Failed');
      return { kind: 'Relationship in the salary records', label, status, detail: t ? `Holds for ${t.matched} of ${t.tested} historical salary records` + (t.mismatches.length ? '; e.g. ' + t.mismatches.join(' | ') : '') : 'No records available to test', blocking: status === 'Failed' };
    });
    const required = mod ? sim.requiredFormulas(mod) : [];
    const plain = {
      BASIC: 'How the revised Basic is obtained from the increment', GROSS: 'How the revised Gross is obtained from the increment', PF: 'Provident Fund', ESI: 'ESI', BONUS: 'Bonus', CTC: 'Monthly CTC', CTC2: 'Annual CTC2', CTC3: 'Annual CTC3',
    };
    const formulas = Object.keys(sim.FORMULA).map((c) => {
      const f = sim.formulaState_(c);
      const needed = required.includes(c) || c === 'CTC';
      let status; let detail;
      if (f.stage === 'VERIFIED' || f.stage === 'CONFIRMED') { status = 'Passed'; detail = f.stage === 'CONFIRMED' ? 'Confirmed definition' : `Approved by ${f.decidedBy || 'HR'}; reproduces ${f.verification.matched} of ${f.verification.tested} historical records`; }
      else if (f.stage === 'APPROVED' || f.stage === 'APPROVED_PROSPECTIVE') { status = 'Passed'; detail = `Approved by ${f.decidedBy || 'HR'} (${String(f.decidedAt || '').slice(0, 10)})` + (f.stage === 'APPROVED_PROSPECTIVE' ? ' for prospective use - it does not reproduce all historical records' : '; no historical values exist to verify it against'); }
      else if (f.stage === 'APPROVED_NOT_VERIFIED' || f.stage === 'REJECTED') { status = 'Failed'; detail = f.stageLabel; }
      else { status = 'Pending Approval'; detail = f.stageLabel + (f.decisionNeeded ? ' - ' + f.decisionNeeded : ''); }
      return { component: c, label: plain[c] || f.label, method: f.method, rate: f.rate, description: f.description, status, detail, needed, blocking: needed && status !== 'Passed', approvedBy: f.decidedBy, approvedAt: f.decidedAt };
    });
    const eligible = mod ? null : null;
    void eligible;
    const blockers = [];
    if (!mod) blockers.push('Choose an increment model first.');
    else if (mod.increment_type === 'FIXED' && (mod.increment_value === null || mod.increment_value === undefined)) blockers.push(`${mod.name}: the fixed amount is not set.`);
    else if (mod.percent_mode === 'MATRIX_START' && (mod.increment_value === null || mod.increment_value === undefined)) blockers.push(`${mod.name}: the starting increment is not set.`);
    checks.filter((c) => c.blocking).forEach((c) => blockers.push('Failed: ' + c.label));
    formulas.filter((f) => f.blocking).forEach((f) => blockers.push(`${f.label}: ${f.status} (${f.detail})`));
    const matrix = matrixApi.activeFor(d.fy);
    if (!matrix) blockers.push('No approved Appraisal Matrix exists for this financial year.');
    const codes = d.selection.codes || [];
    if (!codes.length) blockers.push('No employees are selected.');
    return { modelId: d.model_id, model: mod ? mod.name : null, checks, formulas, matrix: matrix ? { version: matrix.version, financialYear: matrix.financialYear, status: matrix.status } : null, canRun: blockers.length === 0, blockers, summary: { passed: [...checks, ...formulas.filter((f) => f.needed)].filter((x) => x.status === 'Passed').length, failed: [...checks, ...formulas.filter((f) => f.needed)].filter((x) => x.status === 'Failed').length, pending: formulas.filter((f) => f.needed && x2(f)).length } };
  }
  const x2 = (f) => f.status === 'Pending Approval';

  // ------------------------------------------------------------------ hashing, run, results
  function adjustMap(draftId) {
    const m = {};
    query('SELECT * FROM sim_wizard_adjust WHERE draft_id = ? AND active = 1', [draftId]).forEach((a) => { (m[a.module_id] = m[a.module_id] || {})[a.empcode] = a.adjusted_increment; });
    return m;
  }
  function configHash(d, withAdjust) {
    const matrix = matrixApi.activeFor(d.fy);
    const formulas = Object.keys(sim.FORMULA).map((c) => { const f = sim.formulaState_(c); return [c, f.method, f.rate, f.status]; });
    const payload = { fy: d.fy, codes: [...(d.selection.codes || [])].map(String).sort(), model: d.model_id, rules: rulesSnapshot().map((m) => [m.id, m.increment_type, m.increment_value, m.basis, m.percent_mode, m.is_active]), matrix: matrix ? matrix.id : null, formulas, rounding: (sim.getSettings().rounding || {}).value, adjust: withAdjust ? query('SELECT id FROM sim_wizard_adjust WHERE draft_id = ? AND active = 1 ORDER BY id', [d.id]).map((x) => x.id) : null };
    return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex');
  }
  const simFor = (d) => sim.simulate({ fy: d.fy, all: true, codes: d.selection.codes || [], adjust: adjustMap(d.id) });
  function runSimulation(body, u) {
    need(u, 'edit');
    const d = draftOf(body.draftId);
    if (!editable(d)) throw new HttpError(409, 'This simulation is already submitted or approved. Create a new version to run it again.');
    const v = validation(d);
    if (!v.canRun) throw new HttpError(409, 'Formula validation has not passed - the simulation cannot be run.', { blockers: v.blockers });
    const hash = configHash(d, false);
    const prev = one('SELECT * FROM sim_wizard_runs WHERE draft_id = ? AND config_hash = ? ORDER BY id DESC LIMIT 1', [d.id, hash]);
    if (prev && !body.newVersion) throw new HttpError(409, `This exact configuration was already simulated (run ${prev.run_no} on ${prev.created_at}). Nothing has changed since. Tick "Create a new run" to record another run deliberately.`, { duplicate: true, runNo: prev.run_no });
    const r = simFor({ ...d, id: d.id });
    const idx = r.modules.findIndex((m) => m.id === d.model_id);
    if (idx < 0) throw bad('The selected model is not active.');
    const runNo = (one('SELECT MAX(run_no) n FROM sim_wizard_runs WHERE draft_id = ?', [d.id]).n || 0) + 1;
    const t = r.totals.modules[idx];
    const summary = { employees: r.rows.length, calculated: t.computedEmployees, modules: r.modules.length, ctc1Current: t.ctc1CoveredCurrent ?? null, ctc1Revised: t.ctc1CoveredProposed ?? null, matrix: r.matrix };
    run('INSERT INTO sim_wizard_runs (draft_id, run_no, config_hash, summary_json, created_by) VALUES (?,?,?,?,?)', [d.id, runNo, hash, JSON.stringify(summary), u.full_name]);
    run('UPDATE sim_wizard_drafts SET step = MAX(step, 6), updated_at = CURRENT_TIMESTAMP WHERE id = ?', [d.id]);
    ev(d.id, u, 'RUN', `Run ${runNo}: ${r.rows.length} employees, ${t.computedEmployees} calculated, model ${d.model_id}`);
    audit(u, 'Create', 'Salary simulation', `${u.full_name} ran salary simulation #${d.id} run ${runNo} for FY ${d.fy} (${r.rows.length} employees)`);
    return { runNo, summary };
  }
  const lastRun = (d) => one('SELECT * FROM sim_wizard_runs WHERE draft_id = ? ORDER BY id DESC LIMIT 1', [d.id]);
  function rowOut(e, i, mod) {
    const x = e.modules[i] || {};
    const ok = x.status === 'OK';
    const basisCur = x.currentBasisValue;
    return {
      code: e.code, name: e.name, department: e.department, grade: e.grade, rating: e.score, hasSalary: e.hasSalary,
      curBasic: e.hasSalary ? e.current.basic : null, curGross: e.hasSalary ? e.current.gross : null, curCtc1: e.hasSalary ? e.comp.CTC1 : null,
      newBasic: ok ? x.basic ?? null : null, newGross: ok ? x.gross ?? null : null, newCtc1: ok ? x.ctc1 ?? null : null,
      increment: ok ? x.increment : null, incrementPct: ok && basisCur ? Math.round((x.increment / basisCur) * 1000000) / 10000 : null,
      status: !e.hasSalary ? 'No salary record' : (ok ? (x.pendingNote ? 'Partly calculated' : 'Calculated') : (x.status === 'NOT_CONFIGURED' ? 'Not configured' : 'Pending')), note: !e.hasSalary ? e.validation : (ok ? (x.pendingNote || '') : x.note), adjusted: !!x.adjusted, originalIncrement: x.originalIncrement ?? null, modName: mod.name,
    };
  }
  function results(d) {
    const r = simFor(d);
    const i = r.modules.findIndex((m) => m.id === d.model_id);
    if (i < 0) throw bad('Choose an increment model first.');
    const lr = lastRun(d);
    const cur = configHash(d, false);
    const t = r.totals.modules[i];
    return {
      draft: draftView(d), model: describeModule(r.modules[i]), rows: r.rows.map((e) => rowOut(e, i, r.modules[i])), totals: { current: r.totals.current, module: t }, matrix: r.matrix,
      run: lr ? { runNo: lr.run_no, at: lr.created_at, by: lr.created_by, stale: lr.config_hash !== cur } : null, ranks: { departments: r.lists.departments, grades: r.lists.grades, ratings: [...new Set(r.rows.map((e) => e.score).filter((v) => v !== null))].sort((a, b) => a - b) },
      adjustments: query('SELECT * FROM sim_wizard_adjust WHERE draft_id = ? AND module_id = ? ORDER BY id DESC', [d.id, d.model_id]),
    };
  }
  function employeeDetail(d, code) {
    const r = simFor(d);
    const i = r.modules.findIndex((m) => m.id === d.model_id);
    const e = r.rows.find((x) => String(x.code) === String(code));
    if (!e || i < 0) throw new HttpError(404, 'Employee is not part of this simulation.');
    const x = e.modules[i];
    const labels = [['Basic', 'Basic'], ['DA', 'DA'], ['BasicDA', 'Basic + DA'], ['HRA', 'HRA'], ['Edn', 'Education'], ['Medi', 'Medical'], ['Conv', 'Conveyance'], ['Wash', 'Washing'], ['Spl', 'Special allowance'], ['PDA', 'PDA'], ['Gross', 'Gross'], ['PF', 'PF'], ['ESI', 'ESI'], ['Bonus', 'Bonus'], ['CTC', 'Monthly CTC'], ['CTC1', 'Annual CTC1'], ['CTC2', 'Annual CTC2'], ['CTC3', 'Annual CTC3']];
    const rv = x && x.detail ? x.detail.values : {};
    const pend = x && x.detail ? x.detail.pending : {};
    return {
      employee: { code: e.code, name: e.name, department: e.department, grade: e.grade, rating: e.score, validation: e.validation }, model: x ? { name: x.name, status: x.status, note: x.note, pct: x.pct ?? null, increment: x.increment ?? null, adjusted: !!x.adjusted, originalIncrement: x.originalIncrement ?? null, matrixVersion: r.matrix ? r.matrix.version : null } : null,
      components: labels.map(([k, l]) => ({ key: k, label: l, previous: e.comp ? e.comp[k] ?? null : null, revised: x && x.status === 'OK' ? (rv[k] ?? null) : null, pending: pend[k] || null })),
      adjustments: query('SELECT * FROM sim_wizard_adjust WHERE draft_id = ? AND module_id = ? AND empcode = ? ORDER BY id DESC', [d.id, d.model_id, String(code)]),
    };
  }
  function adjust(body, u) {
    need(u, 'edit');
    const d = draftOf(body.draftId);
    if (!editable(d)) throw new HttpError(409, 'A submitted or approved simulation cannot be adjusted.');
    const reason = String(body.reason || '').trim();
    if (reason.length < 5) throw bad('A reason (at least 5 characters) is mandatory for a manual adjustment.');
    const amt = body.amount;
    if (amt === '' || amt === null || amt === undefined || !Number.isFinite(Number(amt)) || Number(amt) < 0) throw bad('Enter the revised increment amount (zero or more).');
    if (Math.round(Number(amt) * 100) !== Number(amt) * 100) throw bad('At most two decimals.');
    const r0 = sim.simulate({ fy: d.fy, all: true, codes: [String(body.code)], adjust: {} });
    const i = r0.modules.findIndex((m) => m.id === d.model_id);
    const ex = (r0.excluded || []).find((e) => String(e.code) === String(body.code));
    if (ex) throw bad(`Employee ${body.code} is excluded until the master data is corrected: ${ex.reason}`);
    const x = r0.rows[0] && r0.rows[0].modules[i];
    if (!x || x.status !== 'OK') throw bad('This employee has no calculated increment to adjust.');
    const orig = x.increment;
    const prev = one('SELECT * FROM sim_wizard_adjust WHERE draft_id = ? AND module_id = ? AND empcode = ? AND active = 1', [d.id, d.model_id, String(body.code)]);
    if (prev) run("UPDATE sim_wizard_adjust SET active = 0, removed_by = ?, removed_at = CURRENT_TIMESTAMP, removed_reason = 'Replaced by a newer adjustment' WHERE id = ?", [u.full_name, prev.id]);
    run('INSERT INTO sim_wizard_adjust (draft_id, module_id, empcode, original_increment, adjusted_increment, reason, user_id, user_name) VALUES (?,?,?,?,?,?,?,?)', [d.id, d.model_id, String(body.code), orig, Number(amt), reason, u.id, u.full_name]);
    ev(d.id, u, 'ADJUSTED', `${body.code}: increment ${orig} -> ${Number(amt)} (${reason})`);
    audit(u, 'Update', 'Salary simulation adjustment', `${u.full_name} adjusted increment of ${body.code} from ${orig} to ${Number(amt)} in simulation #${d.id}: ${reason}`);
    return {};
  }
  function removeAdjustment(body, u) {
    need(u, 'edit');
    const a = one('SELECT * FROM sim_wizard_adjust WHERE id = ? AND active = 1', [Number(body.id)]);
    if (!a) throw bad('Adjustment not found or already removed.');
    const d = draftOf(a.draft_id);
    if (!editable(d)) throw new HttpError(409, 'A submitted or approved simulation cannot be adjusted.');
    const reason = String(body.reason || '').trim();
    if (reason.length < 5) throw bad('A reason is mandatory to remove an adjustment.');
    run('UPDATE sim_wizard_adjust SET active = 0, removed_by = ?, removed_at = CURRENT_TIMESTAMP, removed_reason = ? WHERE id = ?', [u.full_name, reason, a.id]);
    ev(d.id, u, 'ADJUSTMENT_REMOVED', `${a.empcode}: ${reason}`);
    audit(u, 'Delete', 'Salary simulation adjustment', `${u.full_name} removed the adjustment for ${a.empcode} in simulation #${d.id}: ${reason}`);
    return {};
  }

  // ------------------------------------------------------------------ comparison (step 7)
  function compare(d) {
    const r = simFor(d);
    const cur1 = (e) => (e.hasSalary ? e.comp.CTC1 : null);
    const models = r.modules.map((m, i) => {
      const t = r.totals.modules[i];
      const pairs = r.rows.filter((e) => e.hasSalary && e.modules[i].status === 'OK' && e.modules[i].ctc1 != null && cur1(e) != null);
      const cur = pairs.reduce((a, e) => a + cur1(e), 0), rev = pairs.reduce((a, e) => a + e.modules[i].ctc1, 0);
      return { id: m.id, name: m.name, kind: describeModule(m).kind, selected: m.id === d.model_id, employeesCovered: pairs.length, employeesTotal: r.rows.length, calculated: t.computedEmployees, currentCtc1: round2(cur), revisedCtc1: round2(rev), increment: round2(rev - cur), ctc1Pct: cur ? Math.round(((rev - cur) / cur) * 10000) / 100 : null, avgIncrementPct: t.incrementPct, basicIncrementMonthly: t.incrementMonthly, complete: pairs.length === r.rows.length, adjustedEmployees: r.rows.filter((e) => e.modules[i].adjusted).length };
    });
    const depts = [...new Set(r.rows.map((e) => e.department || 'Not provided'))].sort();
    const department = depts.map((dp) => ({ department: dp, employees: r.rows.filter((e) => (e.department || 'Not provided') === dp).length, models: r.modules.map((m, i) => { const ps = r.rows.filter((e) => (e.department || 'Not provided') === dp && e.hasSalary && e.modules[i].status === 'OK' && e.modules[i].ctc1 != null && cur1(e) != null); const c = ps.reduce((a, e) => a + cur1(e), 0), v = ps.reduce((a, e) => a + e.modules[i].ctc1, 0); return { id: m.id, covered: ps.length, current: round2(c), revised: round2(v), increment: round2(v - c) }; }) }));
    const employees = r.rows.map((e) => ({ code: e.code, name: e.name, department: e.department, grade: e.grade, currentCtc1: cur1(e), models: r.modules.map((m, i) => { const x = e.modules[i]; return { id: m.id, ok: x.status === 'OK' && x.ctc1 != null, revised: x.ctc1 ?? null, increment: x.status === 'OK' ? x.increment : null, pct: x.status === 'OK' ? x.pct ?? null : null, note: x.status === 'OK' ? (x.pendingNote || '') : x.note }; }) }));
    return { draft: draftView(d), models, department, employees, matrix: r.matrix, note: 'Every figure comes from the same simulation engine as the results screen, for the employees in this simulation. Pending values are never shown as zero.' };
  }

  // ------------------------------------------------------------------ approval workflow (step 8)
  function impact(d) {
    const c = compare(d);
    const m = c.models.find((x) => x.selected);
    return { model: m, eligibility: (() => { const el = sim.approvalEligibility(d.fy); const e = el.modules.find((x) => x.moduleId === d.model_id); return e ? { eligible: e.eligible, blockers: e.blockers, calcStatus: e.calcStatus } : null; })() };
  }
  function submit(body, u) {
    need(u, 'edit');
    const d = draftOf(body.draftId);
    if (!editable(d)) throw new HttpError(409, `This simulation is already ${d.status.toLowerCase()}.`);
    const lr = lastRun(d);
    if (!lr) throw bad('Run the simulation first (step 5).');
    if (lr.config_hash !== configHash(d, false)) throw new HttpError(409, 'The configuration changed after the last run (rules, formulas, matrix or employees). Run the simulation again before submitting.');
    const eff = String(body.effectiveDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff)) throw bad('An effective date is required - it is not assumed.');
    const comment = String(body.comment || '').trim();
    if (comment.length < 3) throw bad('Add a comment explaining why this model is preferred.');
    const im = impact(d);
    if (!im.eligibility || !im.eligibility.eligible) throw new HttpError(409, 'This model cannot be submitted for approval yet.', { blockers: im.eligibility ? im.eligibility.blockers : ['Model not found'] });
    run("UPDATE sim_wizard_drafts SET status = 'SUBMITTED', step = 8, effective_date = ?, submit_comment = ?, submitted_by = ?, submitted_by_id = ?, submitted_at = CURRENT_TIMESTAMP, submitted_hash = ?, decision_comment = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [eff, comment, u.full_name, u.id, configHash(d, true), d.id]);
    ev(d.id, u, 'SUBMITTED', `Model ${d.model_id}, effective ${eff}: ${comment}`);
    audit(u, 'Submit', 'Salary simulation', `${u.full_name} submitted simulation #${d.id} (${im.model.name}, FY ${d.fy}) for approval, effective ${eff}`);
    return {};
  }
  function decide(body, u, approve) {
    need(u, 'approve');
    const d = draftOf(body.draftId);
    if (d.status !== 'SUBMITTED') throw new HttpError(409, 'Only a submitted simulation can be approved or rejected.');
    const comment = String(body.comment || '').trim();
    if (!approve && comment.length < 3) throw bad('A reason is required to reject.');
    if (approve) {
      if (body.confirm !== true) throw bad('Tick the confirmation that you approve this model and its financial impact.');
      if (((sim.getSettings().wizard_separate_approver || {}).value) === '1' && d.submitted_by_id === u.id) throw new HttpError(403, 'The person who submitted the simulation cannot approve it (separate-approver rule is on).');
      if (d.submitted_hash !== configHash(d, true)) throw new HttpError(409, 'The configuration, formulas, matrix or adjustments changed after submission. It must be re-run and re-submitted.');
      const res = sim.approveModel({ fy: d.fy, moduleId: d.model_id, effectiveDate: d.effective_date, approvedBy: u.full_name, basicOnly: false }, { codes: d.selection.codes, adjust: adjustMap(d.id) });
      run('UPDATE sim_approvals SET comments = ?, approver_user_id = ?, wizard_draft_id = ? WHERE id = ?', [comment || null, u.id, d.id, res.approvalId]);
      run("UPDATE sim_wizard_drafts SET status = 'APPROVED', step = 9, decision_comment = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP, approval_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [comment || null, u.full_name, res.approvalId, d.id]);
      ev(d.id, u, 'APPROVED', `Approval #${res.approvalId} (${res.status})${comment ? ': ' + comment : ''}`);
      return { approvalId: res.approvalId, status: res.status };
    }
    run("UPDATE sim_wizard_drafts SET status = 'REJECTED', decision_comment = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [comment, u.full_name, d.id]);
    ev(d.id, u, 'REJECTED', comment);
    audit(u, 'Reject', 'Salary simulation', `${u.full_name} rejected simulation #${d.id}: ${comment}`);
    return {};
  }

  // ------------------------------------------------------------------ orders (step 9)
  function approvalOf(d) {
    if (!d.approval_id) return null;
    const a = one('SELECT * FROM sim_approvals WHERE id = ?', [d.approval_id]);
    return a || null;
  }
  function ordersState(d) {
    const a = approvalOf(d);
    const log = a ? query('SELECT * FROM sim_order_log WHERE approval_id = ? ORDER BY id DESC', [a.id]) : [];
    const lines = a ? query('SELECT * FROM sim_approval_lines WHERE approval_id = ? ORDER BY empcode', [a.id]) : [];
    const live = !!a && ['APPROVED', 'TEST APPROVED'].includes(a.status);
    return { draft: draftView(d), approval: a ? { id: a.id, status: a.status, fy: a.fy, module: a.module_name, approvedBy: a.approved_by, approvedAt: a.approved_at, effectiveDate: a.effective_date, comments: a.comments, isTest: !!a.is_test, provisional: !!a.provisional } : null, live, generated: log.some((l) => ['GENERATED', 'REGENERATED'].includes(l.event)), log, lines, reason: !a ? 'No approval exists yet - orders can only be generated after the model is approved.' : (live ? null : `This approval is ${a.status} (a later approval replaced it); orders must be generated from the current approval.`) };
  }
  function generateOrders(body, u) {
    need(u, 'edit');
    const d = draftOf(body.draftId);
    const s = ordersState(d);
    if (!s.approval) throw new HttpError(409, s.reason);
    if (!s.live) throw new HttpError(409, s.reason);
    const first = !s.generated;
    if (!first) {
      if (!isApprover(u)) throw new HttpError(403, 'Orders were already generated. Only an authorised approver can regenerate them, with a reason.');
      if (String(body.reason || '').trim().length < 5) throw bad('A reason is mandatory to regenerate orders.');
    }
    run('INSERT INTO sim_order_log (approval_id, draft_id, event, user_name, user_role, employees, note) VALUES (?,?,?,?,?,?,?)', [s.approval.id, d.id, first ? 'GENERATED' : 'REGENERATED', u.full_name, u.role_name, s.lines.length, first ? null : String(body.reason).trim()]);
    ev(d.id, u, first ? 'ORDERS_GENERATED' : 'ORDERS_REGENERATED', `${s.lines.length} orders from approval #${s.approval.id}`);
    audit(u, 'Create', 'Increment orders', `${u.full_name} ${first ? 'generated' : 'regenerated'} ${s.lines.length} increment orders from approval #${s.approval.id} (simulation #${d.id})`);
    return { employees: s.lines.length, first };
  }
  function ordersXlsx(d) {
    const s = ordersState(d);
    if (!s.generated) throw new HttpError(403, 'Generate the orders first.');
    const a = s.approval;
    const rows = [['Emp Code', 'Employee Name', 'Grade', 'Financial Year', 'Effective Date', 'Approved Model', 'Previous Basic', 'Revised Basic', 'Previous Gross', 'Revised Gross', 'Previous Monthly CTC', 'Revised Monthly CTC', 'Increment Amount (Basic)', 'Increment %', 'Approved By', 'Approved On', 'Comments']];
    s.lines.forEach((l) => rows.push([l.empcode, l.emp_name, l.grade ?? 'Not provided', a.fy, a.effectiveDate, a.module, l.prev_basic, l.approved_basic, l.prev_gross, l.approved_gross ?? 'Not approved', l.prev_ctc, l.approved_ctc ?? 'Not approved', l.increment_amount, l.increment_pct, a.approvedBy, String(a.approvedAt).slice(0, 10), a.comments || '']));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Increment Orders');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  // ------------------------------------------------------------------ state
  function stateFor(u) {
    const users = query('SELECT id, full_name, role_name FROM users WHERE status = 1 ORDER BY id').map((x) => ({ id: x.id, name: x.full_name, role: x.role_name, canEdit: canEdit(x), canApprove: isApprover(x) }));
    const fys = sim.simulate({}).lists.financialYears;
    return {
      me: u ? { id: u.id, name: u.full_name, role: u.role_name } : null, permissions: { edit: canEdit(u), approve: isApprover(u) }, users, financialYears: fys,
      modules: query('SELECT * FROM sim_modules ORDER BY id').map(describeModule), separateApprover: ((sim.getSettings().wizard_separate_approver || {}).value) === '1',
      drafts: query('SELECT id, name, fy, version, status, step, model_id, created_by, updated_at FROM sim_wizard_drafts ORDER BY id DESC LIMIT 100'),
    };
  }

  async function handle(req, res, urlObj) {
    try {
      const p = urlObj.pathname, g = (k) => urlObj.searchParams.get(k) || '';
      if (req.method === 'GET') {
        const u = userOf(req);
        if (p === '/api/wizard/state') return writeJson(res, 200, stateFor(u));
        if (p === '/api/wizard/employees') return writeJson(res, 200, employeesFor(g('fy')));
        if (p === '/api/wizard/draft') { const d = draftOf(g('id')); return writeJson(res, 200, { draft: draftView(d), selection: d.selection, events: query('SELECT * FROM sim_wizard_events WHERE draft_id = ? ORDER BY id DESC LIMIT 200', [d.id]), runs: query('SELECT id, run_no, created_by, created_at, summary_json FROM sim_wizard_runs WHERE draft_id = ? ORDER BY id DESC', [d.id]).map((r) => ({ ...r, summary: jparse(r.summary_json, null) })), run: (() => { const lr = lastRun(d); return lr ? { runNo: lr.run_no, stale: lr.config_hash !== configHash(d, false) } : null; })() }); }
        if (p === '/api/wizard/validate') return writeJson(res, 200, validation(draftOf(g('draft'))));
        if (p === '/api/wizard/results') return writeJson(res, 200, results(draftOf(g('draft'))));
        if (p === '/api/wizard/employee') return writeJson(res, 200, employeeDetail(draftOf(g('draft')), g('code')));
        if (p === '/api/wizard/compare') return writeJson(res, 200, compare(draftOf(g('draft'))));
        if (p === '/api/wizard/impact') { const d = draftOf(g('draft')); return writeJson(res, 200, { ...impact(d), draft: draftView(d), runStale: (() => { const lr = lastRun(d); return !lr || lr.config_hash !== configHash(d, false); })(), pendingApproval: d.status === 'SUBMITTED' ? { changedSinceSubmission: d.submitted_hash !== configHash(d, true) } : null, approvers: sim.authorisedApprovers().users }); }
        if (p === '/api/wizard/orders') return writeJson(res, 200, ordersState(draftOf(g('draft'))));
        if (p === '/api/wizard/orders.xlsx') { const buf = ordersXlsx(draftOf(g('draft'))); res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="increment-orders.xlsx"' }); return res.end(buf); }
        if (p === '/api/wizard/orders/print') {
          const d = draftOf(g('draft')); const s = ordersState(d);
          if (!s.generated) throw new HttpError(403, 'Generate the orders first.');
          const full = sim.ordersFor(s.approval.id);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(sim.letterPage({ ...full.approval }, full.lines, 'Increment Orders - FY ' + s.approval.fy));
        }
        return writeJson(res, 404, { error: 'Unknown wizard endpoint' });
      }
      if (req.method !== 'POST') return writeJson(res, 405, { error: 'Method not allowed' });
      const body = JSON.parse((await readBody(req)) || '{}');
      const u = userOf(req, body);
      let out;
      if (p === '/api/wizard/draft') out = saveDraft(body, u);
      else if (p === '/api/wizard/new-version') out = newVersion(body, u);
      else if (p === '/api/wizard/rule') out = saveRule(body, u);
      else if (p === '/api/wizard/run') out = runSimulation(body, u);
      else if (p === '/api/wizard/adjust') out = adjust(body, u);
      else if (p === '/api/wizard/adjust/remove') out = removeAdjustment(body, u);
      else if (p === '/api/wizard/submit') out = submit(body, u);
      else if (p === '/api/wizard/approve') out = decide(body, u, true);
      else if (p === '/api/wizard/reject') out = decide(body, u, false);
      else if (p === '/api/wizard/orders/generate') out = generateOrders(body, u);
      else return writeJson(res, 404, { error: 'Unknown wizard endpoint' });
      return writeJson(res, 200, { success: true, ...out });
    } catch (e) {
      if (e instanceof HttpError) return writeJson(res, e.code, { error: e.message, ...(e.extra || {}) });
      return writeJson(res, 400, { error: e.message });
    }
  }
  return { handle };
};
