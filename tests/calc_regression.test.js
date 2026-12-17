'use strict';
/**
 * Regression tests for the appraisal / salary-increment calculation.
 *
 * Runs on a THROWAWAY COPY of the live database (data/appraisal.db) - the real 139-employee dataset - so the live file
 * and its employee/salary records are never modified. Any formula setting used for the "success path" tests is written
 * ONLY into that copy and is marked TEST: it is not a company rule and nothing here creates an HR approval.
 *
 *   node --test tests/            (or: npm test)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), http = require('http');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const LIVE_DB = path.join(ROOT, 'data', 'appraisal.db');
const money = require('../money');
const scale = require('../scale');
const calc = require('../calc');

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const LIVE_HASH_BEFORE = sha(LIVE_DB);
const LIVE_IMPORTS = path.join(ROOT, 'data', 'imports');
const IMPORTS_BEFORE = fs.existsSync(LIVE_IMPORTS) ? fs.readdirSync(LIVE_IMPORTS).sort().join('|') : '';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvs-regression-'));
const DB_FILE = path.join(tmp, 'copy.db');
fs.copyFileSync(LIVE_DB, DB_FILE);
const SERVER_DB = path.join(tmp, 'server.db');
fs.copyFileSync(LIVE_DB, SERVER_DB);
process.env.APPRAISAL_IMPORTS_DIR = path.join(tmp, 'imports'); // test uploads are archived in the temp folder, never in the live data/imports

const db = new DatabaseSync(DB_FILE);
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = (res, code, body) => res.done(code, body);
const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = require('../modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('../salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
const promo = require('../promo')({ db, query, one, run, writeJson });
const execDash = require('../exec')({ query, one, writeJson });

const mcApi = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter(); req.method = method; req.headers = {};
  modelCreation.handle(req, { done: (code, out) => resolve({ code, ...out }) }, new URL(url, 'http://x'));
  if (method === 'POST') process.nextTick(() => { req.emit('data', JSON.stringify(body)); req.emit('end'); });
});
const NOFILTER = { dept: '', grade: '', location: '', q: '', page: 1, pageSize: 200 };
const allRows = (fy, id) => { const out = []; for (let page = 1; ; page++) { const r = salaryCalc.results(fy, id, { ...NOFILTER, page }); out.push(...r.rows); if (page >= r.pagination.pages) return out; } };
const SIX = Object.values(sim.STATUS);
const FY = '2025-26';
const snapshot = () => JSON.stringify([query('SELECT * FROM src_salary_history ORDER BY id'), query('SELECT * FROM src_employee_master ORDER BY id'), query('SELECT * FROM src_promotion_history ORDER BY id')]);
const SOURCE_BEFORE = snapshot();
const masterCount = one('SELECT COUNT(*) n FROM src_employee_master').n;
// employees whose Employee Master grade is not in the grade master: excluded (data correction required), never calculated
const BAD_GRADE_SQL = "SELECT empcode FROM src_employee_master WHERE grade IS NOT NULL AND TRIM(grade) <> '' AND CAST(grade AS REAL) NOT IN (SELECT ROUND(grade_value, 1) FROM grades WHERE is_active = 1) ORDER BY empcode";
const BAD_GRADE = query(BAD_GRADE_SQL).map((x) => String(x.empcode)).sort();
const EXCLUDED_N = BAD_GRADE.length;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// ------------------------------------------------------------------------------------------------ decimal arithmetic
test('money: half-up rounding is decimal-correct (no binary floating-point drift)', () => {
  assert.equal(money.round2(1.005), 1.01);
  assert.equal(money.round2(2.675), 2.68);
  assert.equal(money.round2(-1.005), -1.01);
  assert.equal(money.roundRupee(0.5), 1);
  assert.equal(money.roundRupee(2.5), 3);
  assert.equal(money.sum([0.1, 0.2]), 0.3);
  assert.equal(money.sum(Array(10).fill(0.1)), 1);
  assert.equal(money.add(100.1, 200.2, -0.3), 300);
});
test('money: configured increment rounding NONE / RUPEE / TEN (single rounding step)', () => {
  assert.equal(money.roundAmount(1234.565, 'NONE'), 1234.57);
  assert.equal(money.roundAmount(1234.5, 'RUPEE'), 1235);
  assert.equal(money.roundAmount(1234.994, 'TEN'), 1230);
  assert.equal(money.roundAmount(1235, 'TEN'), 1240);
  assert.equal(money.roundAmount(1234.996, 'TEN'), 1230, 'TEN rounds the value once, not first to the paisa');
});
test('money: invalid input never becomes NaN, Infinity or 0', () => {
  for (const v of [null, undefined, '', 'abc', NaN, Infinity, -Infinity, {}]) {
    assert.equal(money.toNumber(v), null, String(v));
    assert.equal(money.round2(v), null, String(v));
    assert.equal(money.pctOf(v, 12), null, String(v));
  }
  assert.equal(money.add(1, null), null, 'a component sum (CTC = Gross + PF + ESI + Bonus) with a missing part is unavailable, not partial');
  assert.equal(money.sum([1, null, 2]), 3, 'report totals add the calculated rows only (callers filter and report the employee count)');
  assert.equal(money.percentChange(0, 100), null, 'percentage of a zero base is unavailable, not Infinity');
});

// ------------------------------------------------------------------------------------------------ performance scores
const liveRanges = query('SELECT * FROM performance_ranges WHERE is_active = 1 ORDER BY sequence');
const cov = scale.validateRanges(liveRanges);
// a deliberately incomplete configuration (the 6 ranges a new database is seeded with) - used to prove gaps are detected
const GAPPED = [{ label: 'Above 95', min_score: 95, max_score: 100 }, { label: '93-94', min_score: 93, max_score: 94 }, { label: '91-92', min_score: 91, max_score: 92 }, { label: '86-90', min_score: 86, max_score: 90 }, { label: '80-85', min_score: 80, max_score: 85 }, { label: 'Below 45', min_score: 0, max_score: 44 }];
const gcov = scale.validateRanges(GAPPED);
test('score scale: gaps and overlaps are detected (seeded default configuration has a 45-79 gap)', () => {
  assert.deepEqual(gcov.errors, []);
  assert.equal(gcov.complete, false);
  assert.ok(gcov.gaps.some((g) => g.from === 45 && g.to === 79), gcov.summary);
  assert.ok(gcov.fractionalGaps.length >= 1, 'fractional gaps between integer ranges reported (e.g. 85 < s < 86)');
  const overlap = scale.validateRanges([...GAPPED, { label: 'X', min_score: 40, max_score: 50 }]);
  assert.ok(overlap.errors.length > 0, 'overlap detected');
});
test('score scale: the LIVE configuration has no overlaps and covers every whole-number score 0-100', () => {
  assert.deepEqual(cov.errors, [], 'no overlap / min>max errors');
  assert.deepEqual(cov.gaps, [], 'live gaps: ' + cov.summary);
  for (let sc = 0; sc <= 100; sc++) assert.ok(!scale.bandFor(sc, liveRanges, cov).error, 'score ' + sc + ' has no band');
});
test('score scale: one band lookup, every case gets a band or an explicit error - never a default band', () => {
  assert.equal(scale.bandFor(97, GAPPED, gcov).label, 'Above 95');
  assert.equal(scale.bandFor(80, GAPPED, gcov).label, '80-85');
  assert.equal(scale.bandFor(44, GAPPED, gcov).label, 'Below 45');
  for (const x of [45, 56, 79]) { const r = scale.bandFor(x, GAPPED, gcov); assert.equal(r.code, 'UNCOVERED', String(x)); assert.match(r.message, /outside every configured performance range/); }
  assert.equal(scale.bandFor(85.5, GAPPED, gcov).code, 'UNCOVERED');
  assert.equal(scale.bandFor(100.5, GAPPED, gcov).code, 'OUT_OF_SCALE');
  assert.equal(scale.bandFor(-1, GAPPED, gcov).code, 'OUT_OF_SCALE');
  assert.equal(scale.bandFor(null, GAPPED, gcov).code, 'MISSING');
  assert.equal(scale.bandFor('abc', GAPPED, gcov).code, 'NOT_NUMERIC');
  assert.equal(scale.bandFor(56, liveRanges, cov).label, '45-60', 'live: 56 is in the restored 45-60 range');
});
test('score import: preview validates against the configured ranges and writes nothing', () => {
  const code = one("SELECT EmpCode c FROM src_salary_history WHERE Increment_Date = ? AND appraisal_score = 56 LIMIT 1", [FY]).c; // stored 56: same value, so only validation is exercised
  const before = snapshot();
  const p = sim.importScoresCsv(`EmpCode,Increment_Date,Appraisal_Score\n${code},${FY},150\n${code},${FY},abc\n${code},${FY},56`, 't.csv');
  assert.equal(p.rejected.length, 2, JSON.stringify(p.rejected));
  assert.ok(p.rejected.some((r) => /outside|scale/i.test(r.reason)), 'score 150 rejected as outside the scale');
  assert.ok(p.rejected.some((r) => /not a number/i.test(r.reason)), 'non-numeric score rejected');
  assert.equal(p.warnings.length, 0, 'score 56 is inside a configured range: ' + JSON.stringify(p.warnings));
  assert.equal(snapshot(), before, 'preview wrote to the database');
});

// ------------------------------------------------------------------------------------------------ grades
const liveGrades = query('SELECT grade_value FROM grades WHERE is_active = 1 ORDER BY grade_value').map((g) => Number(g.grade_value));
test('grade validation: values outside the grade master give a clear error and are never mapped to a default grade', () => {
  for (const g of ['0.0', '3.0', '9.9']) { const r = scale.gradeCheck(g, liveGrades, 2.9); assert.equal(r.code, 'NOT_IN_SCALE', g); assert.match(r.message, new RegExp(`Grade ${g.replace('.', '\\.')} is not in the configured grade scale`)); }
  assert.equal(scale.gradeCheck('2.10', liveGrades, 2.9).value, 2.1, 'text grade "2.10" is the configured 2.1');
  assert.equal(scale.gradeCheck(null, liveGrades, 2.9).code, 'MISSING');
  assert.equal(scale.gradeCheck('x', liveGrades, 2.9).code, 'NOT_NUMERIC');
});

// ------------------------------------------------------------------------------------------------ salary records / CTC
const salaryRows = query('SELECT * FROM src_salary_history');
test('salary records: all 278 imported rows are complete and internally consistent (CTC = Gross+PF+ESI+Bonus, CTC1 = CTC x 12)', () => {
  assert.equal(salaryRows.length, 278);
  const bad = salaryRows.map((r) => ({ c: r.EmpCode, fy: r.Increment_Date, v: calc.validateSalaryRecord(sim.compOf(r)) })).filter((x) => x.v.missing.length || x.v.inconsistent.length);
  assert.deepEqual(bad.map((x) => `${x.c}/${x.fy}: ${[...x.v.missing, ...x.v.inconsistent].join('; ')}`), []);
});
test('monthly/annual: CTC1 is the annual figure (monthly CTC x 12 rounded to the rupee) for every row - it is never multiplied by 12 again', () => {
  const off = salaryRows.filter((r) => Math.abs(money.roundRupee(Number(r.CTC) * 12) - Number(r.CTC1)) > 1);
  assert.deepEqual(off.map((r) => r.EmpCode + '/' + r.Increment_Date), []);
});
test('validateSalaryRecord: blank components are reported missing (never treated as zero)', () => {
  const r = calc.validateSalaryRecord({ Basic: 10000, DA: null, Gross: '', PF: 1200, ESI: 0, Bonus: 0, CTC: 1, CTC1: 12, CTC2: 12, CTC3: 12 });
  assert.ok(r.missing.includes('DA') && r.missing.includes('Gross'), JSON.stringify(r));
});

// ------------------------------------------------------------------------------------------------ the 139 employees, live configuration
const liveModule = one('SELECT id FROM mc_modules ORDER BY id LIMIT 1');
test('all 139 employees are evaluated with the LIVE configuration; each gets exactly one of the six statuses; none skipped', { skip: !liveModule && 'no Model Creation module in the database' }, () => {
  const r = salaryCalc.calculate(FY, liveModule.id);
  assert.equal(r.eligible + r.excluded, masterCount, 'every employee is evaluated');
  assert.equal(masterCount, 139);
  const rows = allRows(FY, liveModule.id);
  assert.equal(rows.length, r.eligible);
  assert.equal(new Set(rows.map((x) => x.empcode)).size, rows.length, 'no duplicate employee rows');
  rows.forEach((x) => assert.ok(SIX.includes(x.category), `${x.empcode}: status "${x.category}" is not one of the six`));
  const total = Object.values(r.breakdown).reduce((a, b) => a + b, 0);
  assert.equal(total, r.eligible, 'status counts add up to employees evaluated');
  rows.filter((x) => x.category !== sim.STATUS.SUCCESS).forEach((x) => assert.ok(x.reason && x.reason.length > 10, `${x.empcode}: non-success row without a reason`));
  console.log('      live configuration breakdown:', JSON.stringify(r.breakdown));
});
test('live data: the 17 employees with grade 0.0 / 3.0 / 9.9 are EXCLUDED (data correction required) with the exact reason - not calculated, not counted as success, not given a default grade', { skip: !liveModule }, () => {
  assert.equal(EXCLUDED_N, 17);
  const r = salaryCalc.calculate(FY, liveModule.id);
  const exCodes = r.excludedEmployees.map((x) => String(x.code)).sort();
  assert.deepEqual(exCodes, BAD_GRADE, 'exactly the invalid-grade employees are excluded');
  r.excludedEmployees.forEach((x) => { assert.match(x.reason, /^Employee Grade: /, x.code + ' reason'); assert.ok(x.name, x.code + ' name shown'); });
  assert.equal(r.eligible, masterCount - EXCLUDED_N, 'eligible = 139 - 17');
  assert.equal(r.reconciliation.employeesInMaster, masterCount);
  assert.equal(r.reconciliation.evaluated + r.reconciliation.excludedDataCorrection + r.reconciliation.excludedInactive, masterCount, 'every employee is accounted for exactly once');
  // not evaluated: no result row, no status count, not in totals
  const stored = query('SELECT r.empcode FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ?', [liveModule.id, FY]).map((x) => String(x.empcode));
  assert.deepEqual(stored.filter((c) => exCodes.includes(c)), [], 'excluded employees have no saved result row');
  assert.equal(Object.values(r.breakdown).reduce((a, b) => a + b, 0), r.eligible, 'excluded employees are not counted under any status');
  assert.equal(r.breakdown[sim.STATUS.MISSING_GRADE_CONFIG] || 0, 0);
  const res = salaryCalc.results(FY, liveModule.id, NOFILTER);
  assert.deepEqual(res.excludedEmployees.map((x) => String(x.code)).sort(), exCodes, 'the saved run lists the excluded employees');
  const curSum = one('SELECT SUM(CAST(CTC1 AS REAL)) s FROM src_salary_history WHERE Increment_Date = ? AND EmpCode NOT IN (' + exCodes.map(() => '?').join(',') + ')', [FY, ...exCodes]).s;
  assert.equal(Math.round((res.companySummary || res.filteredSummary).ctc1.current), Math.round(curSum), 'current CTC1 total = eligible employees only');
  // original grades are untouched
  assert.deepEqual(query(BAD_GRADE_SQL).map((x) => String(x.empcode)).sort(), BAD_GRADE);
});
test('excluded employees are left out of promotion and executive-dashboard figures; their history stays viewable', () => {
  const d = promo.build();
  assert.equal(d.employees.length, masterCount - EXCLUDED_N);
  assert.deepEqual(d.excluded.map((x) => String(x.code)).sort(), BAD_GRADE);
  BAD_GRADE.forEach((c) => { assert.ok(d.byCode.get(c), c + ' history still viewable'); assert.ok(!d.employees.some((e) => e.code === c)); });
  const s = execDash.summary({ basis: 'CTC1', fy: FY, dept: '' });
  assert.equal(s.kpis.employeesInMaster, masterCount - EXCLUDED_N);
  assert.equal(s.kpis.excludedDataCorrection, EXCLUDED_N);
  const er = execDash.employeeRows({ basis: 'CTC1', fy: FY });
  assert.deepEqual(er.rows.filter((x) => BAD_GRADE.includes(String(x.code))), [], 'no excluded employee in department totals');
});
test('live data: a score outside every configured range is "Invalid Performance Score" - never moved into another band', { skip: !liveModule }, () => {
  const rows = allRows(FY, liveModule.id);
  rows.filter((x) => x.category === sim.STATUS.INVALID_SCORE).forEach((x) => {
    assert.equal(scale.bandFor(x.score, liveRanges, cov).error !== undefined, true, `${x.empcode} score ${x.score} has a band but was flagged`);
    assert.equal(x.new_basic ?? null, null, `${x.empcode} has a proposed salary`);
  });
  rows.filter((x) => x.category !== sim.STATUS.MISSING_GRADE_CONFIG && x.category !== sim.STATUS.INVALID_EMPLOYEE && x.category !== sim.STATUS.MISSING_SALARY_COMPONENTS).forEach((x) => {
    const b = scale.bandFor(x.score, liveRanges, cov);
    if (b.error) assert.equal(x.category, sim.STATUS.INVALID_SCORE, `${x.empcode} score ${x.score} is not banded but status is ${x.category}`);
  });
});
test('live data: when ESI / Bonus / CTC2 / CTC3 are not configured, no CTC is shown as calculated', { skip: !liveModule }, () => {
  const st = Object.fromEntries(query('SELECT key, value FROM sim_settings').map((x) => [x.key, x.value]));
  const rows = allRows(FY, liveModule.id);
  if (st.esi_method === 'NOT_CONFIGURED' || st.bonus_method === 'NOT_CONFIGURED') {
    assert.equal(rows.filter((x) => x.status === 'CALCULATED').length, 0);
    rows.filter((x) => x.category === sim.STATUS.MISSING_CTC_FORMULA).forEach((x) => { assert.equal(x.new_ctc1 ?? null, null); assert.match(x.reason, /not configured|HR/i); });
  }
});
// ------------------------------------------------------------------------------------------------ one employee-data source
test('common data layer: every grade is read from the Employee Master and every score from the stored appraisal score - nothing needs uploading', () => {
  const st = sim.empData.dataStatus(FY);
  assert.equal(st.inMaster, 139); assert.equal(st.gradesFromMaster, 139); assert.equal(st.scoresFromData, 139);
  assert.deepEqual(st.missing, [], 'genuinely missing data: ' + JSON.stringify(st.missing));
  assert.deepEqual(st.needsUpload, { grades: 0, scores: 0 });
  const badGrades = query('SELECT empcode FROM src_employee_master').map((m) => m.empcode).filter((c) => scale.gradeCheck(one('SELECT grade FROM src_employee_master WHERE empcode = ?', [c]).grade, liveGrades, null).error).sort();
  assert.deepEqual(st.invalid.filter((x) => x.field === 'Employee Grade').map((x) => x.code).sort(), badGrades, 'present-but-invalid grades are listed for correction');
  st.invalid.forEach((x) => { assert.equal(x.source, 'src_employee_master.grade'); assert.ok(x.issue.length > 10); });
});
test('missing-data templates list no employee when the data already exists (no duplicate data entry)', () => {
  assert.equal(salaryCalc.missingTemplate('master', FY).trim().split('\r\n').length, 1, 'grade template has only its header');
  assert.equal(salaryCalc.missingTemplate('score', FY).trim().split('\r\n').length, 1, 'score template has only its header');
});
test('the same grade and score are used by Salary Calculation, the Employee Master screen, the Promotion module and the legacy read model', { skip: !liveModule }, () => {
  salaryCalc.calculate(FY, liveModule.id);
  const calcRows = new Map(allRows(FY, liveModule.id).map((r) => [String(r.empcode), r]));
  const screen = new Map(sim.employeeMasterPage({}).rows.map((r) => [String(r.empcode), r]));
  const pr = promo.build().byCode;
  const legacy = new Map(query('SELECT employee_code c, appraisal_grade g FROM employees').map((r) => [String(r.c), r.g]));
  const diffs = [];
  for (const m of query('SELECT empcode, grade FROM src_employee_master')) {
    const c = String(m.empcode), g = Number(m.grade), stored = one('SELECT appraisal_score s FROM src_salary_history WHERE EmpCode = ? AND Increment_Date = ?', [c, FY]).s;
    const r = calcRows.get(c), sc = screen.get(c), p = pr.get(c);
    if (BAD_GRADE.includes(c)) { if (r) diffs.push(c + ' excluded but calculated'); if (Number(sc.grade) !== g) diffs.push(c + ' screen grade ' + sc.grade); if (p.currentGrade !== g) diffs.push(c + ' promotion grade ' + p.currentGrade); continue; }
    if (Number(r.grade) !== g) diffs.push(c + ' salary-calc grade ' + r.grade);
    if (Number(sc.grade) !== g) diffs.push(c + ' screen grade ' + sc.grade);
    if (p.currentGrade !== g) diffs.push(c + ' promotion grade ' + p.currentGrade);
    if (Number(legacy.get(c)) !== g) diffs.push(c + ' legacy grade ' + legacy.get(c));
    if (r.score !== stored) diffs.push(c + ' salary-calc score ' + r.score + ' vs stored ' + stored);
    if (sc.appraisalScore !== stored) diffs.push(c + ' screen score ' + sc.appraisalScore);
  }
  assert.deepEqual(diffs, []);
});
test('employee rank is never used as the appraisal score', { skip: !liveModule }, () => {
  const rows = query('SELECT EmpCode c, rank, appraisal_score s FROM src_salary_history WHERE Increment_Date = ? AND rank IS NOT NULL AND rank <> appraisal_score', [FY]);
  assert.ok(rows.length > 100, 'rank and score differ for most employees in the data');
  const calcRows = new Map(allRows(FY, liveModule.id).map((r) => [String(r.empcode), r]));
  const compared = rows.filter((x) => !BAD_GRADE.includes(String(x.c))); // excluded employees are not calculated
  assert.ok(compared.length > 90);
  compared.forEach((x) => assert.equal(calcRows.get(String(x.c)).score, x.s, x.c));
});
test('repeated calculation with unchanged inputs gives identical results', { skip: !liveModule }, () => {
  const pick = () => query("SELECT r.empcode, r.status, r.category, r.new_basic, r.new_gross, r.new_ctc1, r.new_ctc2, r.new_ctc3, r.inc1 FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.fy = ? AND u.module_id = ? ORDER BY r.empcode", [FY, liveModule.id]);
  salaryCalc.calculate(FY, liveModule.id); const a = JSON.stringify(pick());
  salaryCalc.calculate(FY, liveModule.id); const b = JSON.stringify(pick());
  assert.equal(a, b);
});
// the live configuration as restored from the original installation (approved formulas): verified employee by employee
const liveSet = Object.fromEntries(query('SELECT key, value FROM sim_settings').map((x) => [x.key, x.value]));
const liveApproved = ['esi_method', 'bonus_method', 'ctc2_method', 'ctc3_method'].every((k) => liveSet[k] && liveSet[k] !== 'NOT_CONFIGURED');
test('live approved formulas: every employee with a valid grade is calculated, and CTC1 / CTC2 / CTC3 follow the approved formulas to the paisa', { skip: (!liveModule || !liveApproved) && 'live formulas not configured' }, () => {
  const r = salaryCalc.calculate(FY, liveModule.id);
  assert.equal(r.breakdown[sim.STATUS.SUCCESS], masterCount - EXCLUDED_N, JSON.stringify(r.breakdown));
  assert.equal(r.eligible + r.excludedEmployees.length, masterCount);
  const rows = query('SELECT r.empcode, r.status, r.detail_json FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ? AND r.status = ?', [liveModule.id, FY, 'CALCULATED']);
  assert.equal(rows.length, r.breakdown[sim.STATUS.SUCCESS]);
  for (const { empcode, detail_json } of rows) {
    const d = JSON.parse(detail_json), c = d.current, p = d.proposed, inc = d.increment.amount;
    assert.equal(p.Basic, money.add(c.Basic, inc), empcode + ' Basic = current + increment (DELTA)');
    assert.equal(p.Gross, money.add(c.Gross, inc), empcode + ' Gross = current + Basic increment (DELTA)');
    assert.equal(p.PF, money.pctOf(money.add(p.Basic, c.DA), Number(liveSet.pf_rate)), empcode + ' PF');
    if (liveSet.esi_method === 'UNCHANGED') assert.equal(p.ESI, c.ESI, empcode + ' ESI held');
    if (liveSet.bonus_method === 'UNCHANGED') assert.equal(p.Bonus, c.Bonus, empcode + ' Bonus held');
    assert.equal(p.CTC, money.add(p.Gross, p.PF, p.ESI, p.Bonus), empcode + ' CTC');
    assert.equal(p.CTC1, money.roundRupee(p.CTC * 12), empcode + ' CTC1');
    if (liveSet.ctc2_method === 'CURRENT_GAP') assert.equal(p.CTC2, money.add(p.CTC1, c.CTC2, -c.CTC1), empcode + ' CTC2');
    if (liveSet.ctc3_method === 'CURRENT_GAP') assert.equal(p.CTC3, money.add(p.CTC1, c.CTC3, -c.CTC1), empcode + ' CTC3');
    assert.deepEqual(d.unapproved || {}, {}, empcode + ' all formulas HR-approved');
  }
});

test('no NaN / Infinity is stored in any result column', { skip: !liveModule }, () => {
  const cols = ['cur_basic', 'cur_gross', 'cur_ctc1', 'cur_ctc2', 'cur_ctc3', 'new_basic', 'new_gross', 'new_ctc1', 'new_ctc2', 'new_ctc3', 'inc1', 'inc2', 'inc3', 'pct1', 'pct2', 'pct3'];
  query('SELECT * FROM sc_results').forEach((r) => cols.forEach((c) => { if (r[c] !== null) assert.ok(isNum(r[c]), `${r.empcode}.${c} = ${r[c]}`); }));
  query('SELECT detail_json FROM sc_results').forEach((r) => assert.doesNotMatch(r.detail_json, /NaN|Infinity/));
});

test('final approval: the incremental annual CTC1 expenditure equals the employee-level increments of the saved run', { skip: !liveModule }, () => {
  const r = salaryCalc.calculate(FY, liveModule.id);
  const rows = query('SELECT r.* FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ? AND r.status = ?', [liveModule.id, FY, 'CALCULATED']);
  assert.equal(rows.length, r.eligible);
  const cur = money.sum(rows.map((x) => x.cur_ctc1)), inc = money.sum(rows.map((x) => x.inc1));
  assert.equal(inc, money.add(money.sum(rows.map((x) => x.new_ctc1)), -cur), 'increment = proposed - current');
  const s = salaryCalc.results(FY, liveModule.id, NOFILTER).companySummary;
  assert.equal(s.ctc1.increment, inc); assert.equal(s.ctc1.current, cur);
  // with ESI / Bonus held and PF a percentage of Basic + DA, the annual CTC1 increment is (monthly Basic increment) x 12 x (1 + PF%)
  const now = Object.fromEntries(query('SELECT key, value FROM sim_settings').map((x) => [x.key, x.value])); // settings in force in this copy (earlier TEST steps change them)
  if (now.esi_method === 'UNCHANGED' && now.bonus_method === 'UNCHANGED' && now.pf_method === 'PCT_OF_BASIC_DA') {
    rows.forEach((x) => { const d = JSON.parse(x.detail_json); assert.equal(x.inc1, money.roundRupee(money.add(d.proposed.Gross, d.proposed.PF, d.proposed.ESI, d.proposed.Bonus) * 12) - x.cur_ctc1, x.empcode); });
    const monthly = money.sum(rows.map((x) => JSON.parse(x.detail_json).increment.amount));
    assert.ok(Math.abs(inc - monthly * 12 * (1 + Number(now.pf_rate) / 100)) <= rows.length, 'expenditure = monthly increment x 12 x (1 + PF%)');
  }
  console.log(`      CTC1 incremental expenditure: ${inc} on current ${cur} (${(inc / cur * 100).toFixed(2)}%), ${rows.length} employees`);
});
// ------------------------------------------------------------------------------------------------ success path (TEST-ONLY formulas in the copy)
// The formula values below reproduce the imported data (verified 278/278 rows) and exist ONLY in this throwaway copy, so
// the arithmetic of the engine can be checked end to end. They are NOT company policy and are NOT HR-approved.
const TEST_SETTINGS = { pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12', esi_method: 'PCT_OF_GROSS', esi_rate: '0.75', bonus_method: 'PCT_OF_BASIC_DA', bonus_rate: '8.33', ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12', ctc2_method: 'CURRENT_GAP', ctc3_method: 'CURRENT_GAP', basic_method: 'DELTA', gross_method: 'GROSS_COMPONENTS', rounding: 'NONE' };
let flatId = null;
test('TEST setup: TEST-only formula settings and score-independent modules in the throwaway copy', async () => {
  for (const [k, v] of Object.entries(TEST_SETTINGS)) { if (!run('UPDATE sim_settings SET value = ? WHERE key = ?', [v, k]).changes) run('INSERT INTO sim_settings (key, value, approved) VALUES (?, ?, 0)', [k, v]); }
  const make = async (name, value) => {
    const m = await mcApi('POST', '/api/model-creation/modules/add', { name, increment_type: 'FIXED', increment_value: value, salary_basis: 'BASIC', highest_grade: 2.9, horizontal_decrement: 0, vertical_decrement: 0 });
    assert.ok(m.id, 'module not created: ' + JSON.stringify(m));
    const g = await mcApi('POST', '/api/model-creation/matrix/generate', { module_id: m.id, params: { starting_grade: 2.9, horizontal_decrement: 0, vertical_decrement: 0 } });
    assert.ok(g.success, 'matrix: ' + g.error); return m.id;
  };
  flatId = await make('TEST flat 1000', 1000);
});
const statusBreakdown = (rows) => rows.reduce((o, r) => { o[r.category] = (o[r.category] || 0) + 1; return o; }, {});
test('TEST config: every employee with a valid grade calculates; invalid grades are still reported (validation is not suppressed)', () => {
  const r = salaryCalc.calculate(FY, flatId);
  const rows = allRows(FY, flatId);
  console.log('      TEST configuration breakdown:', JSON.stringify(r.breakdown));
  assert.equal(r.excludedEmployees.length, EXCLUDED_N, 'the 17 bad grades are still reported (excluded with a reason, validation not suppressed)');
  assert.equal(r.breakdown[sim.STATUS.SUCCESS], masterCount - EXCLUDED_N, JSON.stringify(statusBreakdown(rows)));
  assert.equal(Object.values(r.breakdown).reduce((a, b) => a + b, 0) + r.excludedEmployees.length, masterCount);
});
test('TEST config: proposed components follow the configured formulas exactly (to the paisa) for every calculated employee', () => {
  const rows = query('SELECT r.empcode, r.detail_json FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ? AND r.status = ?', [flatId, FY, 'CALCULATED']);
  assert.ok(rows.length > 0);
  for (const { empcode, detail_json } of rows) {
    const d = JSON.parse(detail_json), c = d.current, p = d.proposed;
    assert.equal(d.increment.amount, 1000, empcode);
    assert.equal(p.Basic, money.add(c.Basic, 1000), empcode + ' Basic');
    assert.equal(p.Gross, money.add(c.Gross, 1000), empcode + ' Gross');
    assert.equal(p.PF, money.pctOf(money.add(p.Basic, c.DA), 12), empcode + ' PF = 12% of (Basic + DA)');
    assert.equal(p.ESI, money.pctOf(p.Gross, 0.75), empcode + ' ESI');
    assert.equal(p.Bonus, money.pctOf(money.add(p.Basic, c.DA), 8.33), empcode + ' Bonus');
    assert.equal(p.CTC, money.add(p.Gross, p.PF, p.ESI, p.Bonus), empcode + ' CTC = Gross + PF + ESI + Bonus (each added once)');
    assert.equal(p.CTC1, money.roundRupee(p.CTC * 12), empcode + ' CTC1 = monthly CTC x 12');
    assert.equal(p.CTC2, money.add(p.CTC1, c.CTC2, -c.CTC1), empcode + ' CTC2 = CTC1 + current gap');
    assert.equal(p.CTC3, money.add(p.CTC1, c.CTC3, -c.CTC1), empcode + ' CTC3 = CTC1 + current gap');
  }
});
test('TEST config: increment amounts and percentages per row are consistent; results are not marked as HR-approved', () => {
  allRows(FY, flatId).filter((x) => x.status === 'CALCULATED').forEach((x) => {
    assert.equal(x.inc1, money.add(x.new_ctc1, -x.cur_ctc1), x.empcode);
    assert.equal(x.inc2, money.add(x.new_ctc2, -x.cur_ctc2), x.empcode);
    assert.equal(x.pct1, money.percentChange(x.cur_ctc1, x.new_ctc1), x.empcode);
  });
  const anyDetail = JSON.parse(one("SELECT r.detail_json d FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND r.status = 'CALCULATED' LIMIT 1", [flatId]).d); // the TEST-config module (its methods differ from the approved ones)
  assert.ok(Object.keys(anyDetail.unapproved || {}).length > 0 || (anyDetail.validation.provisional || []).length > 0, 'unapproved formulas are flagged provisional');
});
test('TEST config: a zero increment reproduces the stored salary for all 278 records (no duplicated components, no wrong annualisation)', () => {
  // the authoritative engine (calc.computeStructure) with revised = current: every recomputed component must equal the imported one
  const worst = { CTC1: 0 }; let esiHalfPaisa = 0;
  for (const r of salaryRows) {
    const cur = sim.compOf(r);
    const st = calc.computeStructure({ cur, revised: { Basic: cur.Basic, Gross: cur.Gross, CTCLegacy: null, basicDeps: [], grossDeps: [] }, cfg: TEST_SETTINGS, ok: () => true });
    const v = st.values, id = r.EmpCode + '/' + r.Increment_Date;
    assert.equal(v.Basic, cur.Basic, id); assert.equal(v.Gross, cur.Gross, id);
    assert.equal(v.PF, cur.PF, id + ' PF');
    // the source data rounds exact half-paisa ESI products inconsistently (some down, some up): the engine uses decimal half-up,
    // so a 1-paisa difference is allowed ONLY when the raw product is exactly on a half paisa - reported to HR as a rounding question
    if (v.ESI !== cur.ESI) { const raw = money.toPaise(cur.Gross) * 0.75; assert.ok(Math.abs(v.ESI - cur.ESI) <= 0.011 && raw % 100 === 50, `${id} ESI ${cur.ESI} -> ${v.ESI}`); esiHalfPaisa++; }
    assert.ok(Math.abs(v.Bonus - cur.Bonus) <= 0.51, `${id} Bonus ${cur.Bonus} -> ${v.Bonus}`);
    assert.equal(v.CTC, money.add(v.Gross, v.PF, v.ESI, v.Bonus), id + ' CTC components added once');
    assert.ok(Math.abs(v.CTC - cur.CTC) <= 0.52, `${id} CTC ${cur.CTC} -> ${v.CTC}`);
    assert.ok(Math.abs(v.CTC1 - cur.CTC1) <= 7, `${id} CTC1 ${cur.CTC1} -> ${v.CTC1}`);
    assert.equal(money.add(v.CTC2, -v.CTC1), money.add(cur.CTC2, -cur.CTC1), id + ' CTC2 gap');
    assert.equal(money.add(v.CTC3, -v.CTC1), money.add(cur.CTC3, -cur.CTC1), id + ' CTC3 gap');
    worst.CTC1 = Math.max(worst.CTC1, Math.abs(v.CTC1 - cur.CTC1));
  }
  console.log(`      zero-increment identity over ${salaryRows.length} records: largest CTC1 difference Rs ${worst.CTC1}; ESI half-paisa rounding differences: ${esiHalfPaisa}`);
});
test('totals equal the sum of employee rows; exports carry the same figures', async () => {
  const res = salaryCalc.results(FY, flatId, NOFILTER);
  const rows = allRows(FY, flatId).filter((x) => x.status === 'CALCULATED');
  const s = res.filteredSummary;
  assert.equal(s.ctc1.current, money.sum(rows.map((x) => x.cur_ctc1)));
  assert.equal(s.ctc1.proposed, money.sum(rows.map((x) => x.new_ctc1)));
  assert.equal(s.basic.proposed, money.sum(rows.map((x) => x.new_basic)));
  assert.equal(s.ctc1.increment, money.add(s.ctc1.proposed, -s.ctc1.current));
  // the real export handler: every calculated employee's figures and the totals appear unchanged in the Excel file
  const XLSX = require('xlsx');
  let body = null;
  await salaryCalc.handle({ method: 'GET', headers: {} }, { writeHead() {}, end(b) { body = b; }, done(code, out) { throw new Error('export failed ' + code + ' ' + JSON.stringify(out)); } },
    new URL(`http://x/api/salary-calc/export?fy=${FY}&module=${flatId}&scope=employee&format=xlsx`));
  assert.ok(body && body.length > 1000, 'export produced a file');
  const wb = XLSX.read(body, { type: 'buffer' });
  const cells = wb.SheetNames.flatMap((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true }).flat());
  const missingFromExport = rows.filter((x) => !cells.includes(x.new_ctc1) || !cells.includes(x.new_basic)).map((x) => x.empcode);
  assert.deepEqual(missingFromExport, [], 'employee figures in the export match the screen');
  assert.ok(cells.includes(s.ctc1.proposed), `export contains total proposed CTC1 ${s.ctc1.proposed}`);
});
test('recalculation replaces the saved run: no duplicate runs or employee rows', () => {
  salaryCalc.calculate(FY, flatId); salaryCalc.calculate(FY, flatId);
  assert.equal(one('SELECT COUNT(*) n FROM sc_runs WHERE fy = ? AND module_id = ?', [FY, flatId]).n, 1);
  assert.equal(one('SELECT COUNT(*) n FROM (SELECT run_id, empcode FROM sc_results GROUP BY 1, 2 HAVING COUNT(*) > 1)').n, 0);
});
test('original salary, employee and promotion records are never modified by calculation', () => {
  assert.equal(snapshot(), SOURCE_BEFORE);
});
test('re-inclusion: correcting an excluded employee\'s grade includes them automatically, without duplicate records', { skip: !liveModule }, () => {
  const code = BAD_GRADE[0];
  const orig = one('SELECT id, grade FROM src_employee_master WHERE empcode = ?', [code]);
  const valid = one('SELECT grade_value g FROM grades WHERE is_active = 1 ORDER BY id LIMIT 1').g;
  const masterRows = one('SELECT COUNT(*) n FROM src_employee_master').n;
  try {
    run('UPDATE src_employee_master SET grade = ? WHERE id = ?', [Number(valid).toFixed(1), orig.id]); // a correction at the source (copy only)
    assert.equal(salaryCalc.results(FY, liveModule.id, NOFILTER).status, 'OUTDATED', 'saved results are flagged outdated after the correction');
    const r = salaryCalc.calculate(FY, liveModule.id);
    assert.equal(r.eligible, masterCount - EXCLUDED_N + 1, 're-included');
    assert.ok(!r.excludedEmployees.some((x) => String(x.code) === code));
    const rows = query('SELECT r.empcode FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ? AND r.empcode = ?', [liveModule.id, FY, code]);
    assert.equal(rows.length, 1, 'exactly one result row - no duplicate');
    assert.equal(one('SELECT COUNT(*) n FROM sc_runs WHERE fy = ? AND module_id = ?', [FY, liveModule.id]).n, 1, 'one run, not a duplicate');
    assert.equal(one('SELECT COUNT(*) n FROM src_employee_master').n, masterRows, 'no master row added');
    assert.ok(promo.build().employees.some((e) => e.code === code), 'promotion module re-includes it (cache refreshed on a grade change)');
  } finally {
    run('UPDATE src_employee_master SET grade = ? WHERE id = ?', [orig.grade, orig.id]);
  }
  const r2 = salaryCalc.calculate(FY, liveModule.id);
  assert.equal(r2.excludedEmployees.length, EXCLUDED_N, 'excluded again once the grade is invalid again');
  assert.equal(snapshot(), SOURCE_BEFORE, 'the copy is back to its original records');
});
test('database integrity: PRAGMA integrity_check is ok and no employee or history row was deleted', () => {
  assert.equal(one('PRAGMA integrity_check').integrity_check, 'ok');
  assert.equal(one('SELECT COUNT(*) n FROM src_employee_master').n, 139);
  assert.equal(snapshot(), SOURCE_BEFORE);
});

// ------------------------------------------------------------------------------------------------ final approval: mandatory information
const BLANK_QUAL = query("SELECT empcode FROM src_employee_master WHERE Qualification IS NULL OR TRIM(Qualification) = ''").map((x) => String(x.empcode));
test('final approval: mandatory-information check covers only the approval population (excluded employees do not block it)', { skip: !liveModule }, () => {
  const cs = sim.currentSalary(FY);
  assert.equal(cs.total, masterCount - EXCLUDED_N, 'approval population = 139 - excluded');
  assert.equal(cs.excludedCount, EXCLUDED_N);
  BAD_GRADE.forEach((c) => assert.ok(cs.employees.find((e) => String(e.empcode) === c).excluded, c + ' marked excluded'));
  const inPop = BLANK_QUAL.filter((c) => !BAD_GRADE.includes(c));
  const qualBlocked = cs.employees.filter((e) => !e.excluded && e.missing.some((m) => /qualification/i.test(m))).map((e) => String(e.empcode)).sort();
  assert.deepEqual(qualBlocked, inPop.sort(), 'exactly the employees in the population with a blank qualification are flagged');
  const el = sim.approvalEligibility(FY, salaryCalc.engineOverride(FY, liveModule.id)); // the same call Final Approval makes
  assert.equal(el.modules.length, 1);
  el.modules.forEach((m) => {
    const codes = m.missingInfo.map((x) => x.split(':')[0]);
    assert.deepEqual(codes.filter((c) => BAD_GRADE.includes(c)), [], m.name + ': no excluded employee blocks approval');
    if (inPop.length) { assert.equal(m.eligible, false, m.name + ': approval stays blocked while qualifications are missing (validation not bypassed)'); assert.ok(m.missingInfo.some((x) => /qualification/i.test(x))); }
  });
});
test('qualification fill: a genuine value for the same employee is filled; placeholders, other people and existing values are never used or overwritten', { skip: !liveModule }, () => {
  // three employees with a blank qualification are needed; if the data has fewer, blank some in this copy (restored below)
  const pool = BLANK_QUAL.filter((x) => !BAD_GRADE.includes(x)), blanked = [];
  if (pool.length < 3) query("SELECT empcode, Qualification q FROM src_employee_master WHERE Qualification IS NOT NULL AND TRIM(Qualification) <> '' ORDER BY id DESC LIMIT ?", [3 - pool.length])
    .forEach((x) => { blanked.push([x.empcode, x.q]); pool.push(String(x.empcode)); run('UPDATE src_employee_master SET Qualification = NULL WHERE empcode = ?', [x.empcode]); });
  const [a, b, c] = pool;
  const nameOf = (x) => one('SELECT NAME n FROM src_employee_master WHERE empcode = ?', [x]).n;
  const valid = one("SELECT empcode, Qualification q FROM src_employee_master WHERE Qualification IS NOT NULL AND TRIM(Qualification) <> '' LIMIT 1");
  const src = path.join(tmp, 'qual_src'); fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'hr_list.csv'), ['empcode,NAME,Qualification', `${a},${nameOf(a)},TEST-QUAL`, `${b},Someone Else,Diploma`, `${c},${nameOf(c)},NA`, `${valid.empcode},${nameOf(valid.empcode)},CHANGED`].join('\r\n'));
  const auditBefore = one('SELECT COUNT(*) n FROM audit_log').n;
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const { spawnSync } = require('child_process');
  const out = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'qualification_fill.js'), '--from', src, '--only', '--apply'], { env: { ...process.env, APPRAISAL_DB_PATH: DB_FILE, APPRAISAL_REPORTS_DIR: tmp }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  try {
    assert.equal(one('SELECT Qualification q FROM src_employee_master WHERE empcode = ?', [a]).q, 'TEST-QUAL', 'genuine value for the same code and name is filled');
    assert.equal(one('SELECT Qualification q FROM src_employee_master WHERE empcode = ?', [b]).q ?? null, null, 'a different person with the same code is not used');
    assert.equal(one('SELECT Qualification q FROM src_employee_master WHERE empcode = ?', [c]).q ?? null, null, '"NA" is not a qualification');
    assert.equal(one('SELECT Qualification q FROM src_employee_master WHERE empcode = ?', [valid.empcode]).q, valid.q, 'an existing qualification is not overwritten');
    assert.equal(one('SELECT COUNT(*) n FROM src_employee_master').n, masterCount, 'no employee added');
    assert.equal(one('SELECT COUNT(*) n FROM audit_log').n, auditBefore + 1, 'the fill is audited');
    assert.match(fs.readFileSync(path.join(tmp, 'qualification_report.csv'), 'utf8'), /HR INPUT REQUIRED/);
  } finally {
    run('UPDATE src_employee_master SET Qualification = NULL WHERE empcode = ?', [a]);
    blanked.forEach(([code, q]) => run('UPDATE src_employee_master SET Qualification = ? WHERE empcode = ?', [q, code]));
    run('DELETE FROM audit_log WHERE id > (SELECT MAX(id) FROM audit_log) - 1 AND entity_name = ? AND description LIKE ?', ['Employee Master', 'Qualification filled%']);
  }
  assert.equal(snapshot(), SOURCE_BEFORE, 'copy restored');
});

// ------------------------------------------------------------------------------------------------ HTTP API (server on its own DB copy)
const PORT = 3900 + Math.floor(Math.random() * 90);
let child = null, serverLog = '';
const get = (p, method = 'GET', body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const b = Buffer.concat(chunks); let json = null; try { json = JSON.parse(b.toString('utf8')); } catch { /* binary */ } resolve({ code: res.statusCode, json, bytes: b.length, type: res.headers['content-type'] }); });
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
test('API: server starts on a database copy', async () => {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env: { ...process.env, APPRAISAL_DB_PATH: SERVER_DB, PORT: String(PORT) } });
  child.stdout.on('data', (d) => { serverLog += d; }); child.stderr.on('data', (d) => { serverLog += d; });
  for (let i = 0; i < 50 && !/running at/.test(serverLog); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(serverLog, /running at/, serverLog);
  if (!cov.complete) assert.match(serverLog, /Performance ranges do not cover the score scale/, 'startup warns about the range gap');
  else assert.doesNotMatch(serverLog, /Performance ranges do not cover/, 'no warning when the ranges are complete');
});
test('API: dashboard has no invented eligibility rule and its score distribution counts every employee', async () => {
  const r = await get('/api/dashboard'); assert.equal(r.code, 200);
  assert.equal(r.json.summary.eligibleEmployees, null);
  assert.deepEqual(r.json.modelSummaries, []);
  assert.equal(r.json.rangeCoverage.complete, cov.complete);
  assert.equal(r.json.employeePerformance.reduce((a, p) => a + p.count, 0), masterCount, 'every employee appears once in the score distribution');
});
test('API: performance ranges reject invalid / overlapping input and report coverage', async () => {
  const g = await get('/api/performance-ranges'); assert.equal(g.code, 200); assert.equal(g.json.rangeCoverage.complete, cov.complete);
  assert.equal((await get('/api/performance-ranges', 'POST', { label: '', min_score: 50, max_score: 60 })).code, 400);
  assert.equal((await get('/api/performance-ranges', 'POST', { label: 'X', min_score: 'a', max_score: 60 })).code, 400);
  assert.equal((await get('/api/performance-ranges', 'POST', { label: 'X', min_score: 70, max_score: 60 })).code, 400);
  assert.equal((await get('/api/performance-ranges', 'POST', { label: 'X', min_score: 40, max_score: 60 })).code, 400, 'overlaps Below 45');
  assert.equal((await get('/api/performance-ranges', 'POST', { label: 'X', min_score: 50, max_score: 120 })).code, 400);
});
test('API: duplicate grade is rejected', async () => {
  assert.equal((await get('/api/grades', 'POST', { grade_value: 2.9 })).code, 409);
  assert.equal((await get('/api/grades', 'POST', { grade_value: 'abc' })).code, 400);
});
test('API: legacy engine endpoints are retired (410), not silently computing', async () => {
  for (const [p, m] of [['/api/simulate', 'POST'], ['/api/comparison', 'GET'], ['/api/increment-orders', 'GET'], ['/api/matrix-config', 'GET']]) assert.equal((await get(p, m, m === 'POST' ? {} : undefined)).code, 410, p);
});
test('API: salary calculation, validation report and exports respond', async () => {
  const meta = await get('/api/salary-calc/meta'); assert.equal(meta.code, 200);
  const mod = (meta.json.modules || [])[0];
  if (!mod) return;
  const c = await get('/api/salary-calc/calculate', 'POST', { fy: FY, module_id: mod.id }); assert.equal(c.code, 200, JSON.stringify(c.json));
  assert.equal(Object.values(c.json.breakdown).reduce((a, b) => a + b, 0), c.json.eligible);
  const v = await get(`/api/salary-calc/validation?fy=${FY}&module=${mod.id}`); assert.equal(v.code, 200);
  const x = await get(`/api/salary-calc/export?fy=${FY}&module=${mod.id}&scope=employee&format=xlsx`); assert.equal(x.code, 200); assert.ok(x.bytes > 1000);
  const p = await get(`/api/salary-calc/export?fy=${FY}&module=${mod.id}&scope=company&format=pdf`); assert.equal(p.code, 200);
  assert.doesNotMatch(serverLog, /Error|TypeError|ReferenceError/, serverLog);
});
test('API: stop server', async () => { if (child && child.exitCode === null) { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; } });

test('the live data/imports folder is unchanged (test uploads are archived in the temp folder)', () => {
  assert.equal(fs.existsSync(LIVE_IMPORTS) ? fs.readdirSync(LIVE_IMPORTS).sort().join('|') : '', IMPORTS_BEFORE);
});
test('the live database file is unchanged by the whole test run', () => {
  assert.equal(sha(LIVE_DB), LIVE_HASH_BEFORE);
});
