'use strict';
/**
 * Employee-level reconciliation: for every employee, the grade and appraisal score as stored in the master data and as
 * used by each module (Employee Master screen, Salary Calculation, Promotion module, legacy read model), the salary record,
 * current CTC1/2/3 checks, the calculated CTC1/2/3 and the validation status.
 *
 * Runs on a COPY of the database (the live file is only read). Writes:
 *   data/reports/employee_reconciliation_<FY>.csv
 *
 *   node scripts/employee_reconciliation.js [FY] [moduleId]
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.join(__dirname, '..');
const LIVE = process.env.APPRAISAL_DB_PATH ? path.resolve(process.env.APPRAISAL_DB_PATH) : path.join(ROOT, 'data', 'appraisal.db');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvs-recon-'));
const COPY = path.join(tmp, 'recon.db');
fs.copyFileSync(LIVE, COPY);
process.env.APPRAISAL_IMPORTS_DIR = path.join(tmp, 'imports');

const db = new DatabaseSync(COPY);
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = () => {};
const money = require('../money');
const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = require('../modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('../salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
const promo = require('../promo')({ db, query, one, run, writeJson });

const FY = process.argv[2] || salaryCalc.financialYears()[0];
const MOD = Number(process.argv[3]) || (one('SELECT id FROM mc_modules ORDER BY id LIMIT 1') || {}).id;
if (!MOD) { console.error('No Model Creation module exists - create one before reconciling calculations.'); process.exit(2); }

const calc = salaryCalc.calculate(FY, MOD);
const results = new Map(); for (let page = 1; ; page++) { const r = salaryCalc.results(FY, MOD, { dept: '', grade: '', location: '', q: '', page, pageSize: 200 }); r.rows.forEach((x) => results.set(String(x.empcode), x)); if (page >= r.pagination.pages) break; }
const people = sim.empData.load(FY);
const screen = new Map(sim.employeeMasterPage({}).rows.map((r) => [String(r.empcode), r]));
const promoBy = promo.build().byCode;
const legacy = new Map(query('SELECT employee_code c, appraisal_grade g, appraisal_score s FROM employees').map((r) => [String(r.c), r]));
const salaryCount = new Map(query('SELECT "EmpCode" c, COUNT(*) n, GROUP_CONCAT("Increment_Date", \' / \') fys FROM src_salary_history GROUP BY 1').map((r) => [String(r.c), r]));
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const same = (a, b) => (a === null && b === null) || (a !== null && b !== null && Math.abs(Number(a) - Number(b)) < 1e-9);

const HEAD = ['Employee Code', 'Employee Name', 'Department', 'Grade (Employee Master, source)', 'Grade valid?', 'Grade used by Salary Calculation', 'Grade on Employee Master screen', 'Grade used by Promotion module', 'Grade in legacy read model',
  'Latest grade in Promotion History (history only)', 'Appraisal Score (stored, source)', 'Score used by Salary Calculation', 'Score on Employee Master screen', 'Employee Rank (not a score)', 'Salary records (FYs)',
  `Current CTC1 ${FY}`, 'Current CTC1 = monthly CTC x 12?', `Current CTC2 ${FY}`, `Current CTC3 ${FY}`, 'Proposed CTC1', 'Proposed CTC2', 'Proposed CTC3', 'Validation Status', 'Reason', 'Grade/score consistent across modules'];
const lines = [HEAD];
const tally = { employees: 0, consistent: 0, gradeFromMaster: 0, scoreFromData: 0, ctc1Ok: 0, statuses: {} };
for (const [code, p] of [...people].sort((a, b) => Number(a[0]) - Number(b[0]) || a[0].localeCompare(b[0]))) {
  const r = results.get(code) || {}, sc = screen.get(code) || {}, pr = promoBy.get(code) || {}, lg = legacy.get(code) || {}, sal = p.salary || {}, cnt = salaryCount.get(code) || {};
  const masterG = num(p.grade), calcG = num(r.grade), screenG = num(sc.grade), promoG = pr.masterGrade ?? null, promoCur = pr.currentGrade ?? null, legacyG = num(lg.g);
  const storedS = p.score, calcS = num(r.score), screenS = num(sc.appraisalScore);
  const ex = p.exclusion ? p.exclusion.reason : null;
  // an excluded employee is not calculated: consistency is checked on the sources (master, screen, promotion, legacy) only
  const consistent = same(masterG, screenG) && same(masterG, promoCur) && same(masterG, legacyG) && same(storedS, screenS) && (ex ? !results.has(code) : same(masterG, calcG) && same(storedS, calcS));
  const ctc1Ok = p.salary ? money.roundRupee(Number(sal.CTC) * 12) === Number(sal.CTC1) : null;
  tally.employees++; if (consistent) tally.consistent++; if (masterG !== null) tally.gradeFromMaster++; if (storedS !== null) tally.scoreFromData++; if (ctc1Ok) tally.ctc1Ok++;
  const stName = ex ? 'Excluded - Data Correction Required' : r.category || 'Not evaluated';
  tally.statuses[stName] = (tally.statuses[stName] || 0) + 1;
  lines.push([code, p.name, p.department, p.grade, p.gradeCheck.valid ? 'Yes' : 'No - ' + p.gradeCheck.message, r.grade, sc.grade, promoCur === null ? '' : promoCur.toFixed(1), lg.g,
    pr.latestPromotionGrade === null || pr.latestPromotionGrade === undefined ? '' : Number(pr.latestPromotionGrade).toFixed(1), storedS, r.score, sc.appraisalScore, p.rank, `${cnt.n || 0} (${cnt.fys || ''})`,
    sal.CTC1, ctc1Ok === null ? '' : ctc1Ok ? 'Yes' : 'No', sal.CTC2, sal.CTC3, r.new_ctc1, r.new_ctc2, r.new_ctc3, stName, ex || r.reason, consistent ? 'Yes' : 'NO']);
}
const csv = lines.map((l) => l.map((v) => { const t = v === null || v === undefined ? '' : String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',')).join('\r\n') + '\r\n';
const outDir = path.join(ROOT, 'data', 'reports'); fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `employee_reconciliation_${FY}.csv`);
fs.writeFileSync(out, '﻿' + csv);
const st = sim.empData.dataStatus(FY);
console.log(`Financial year ${FY}, module #${MOD}: ${tally.employees} employees reconciled`);
console.log(`  grade read from Employee Master: ${tally.gradeFromMaster}; appraisal score read from stored data: ${tally.scoreFromData}`);
console.log(`  grade and score identical in Salary Calculation, Employee Master screen, Promotion module and legacy read model: ${tally.consistent}/${tally.employees}`);
console.log(`  current CTC1 = monthly CTC x 12 (to the rupee): ${tally.ctc1Ok}/${tally.employees}`);
console.log(`  genuinely missing data (upload needed): ${st.missing.length}; present but invalid (correct at source): ${st.invalid.length}`);
console.log('  validation status (evaluated employees):', JSON.stringify(calc.breakdown));
console.log(`  Excluded Employees - Data Correction Required: ${calc.excludedEmployees.length}`);
calc.excludedEmployees.forEach((x) => console.log(`    ${x.code}  ${x.name}  ${x.reason}`));
const rc = calc.reconciliation;
console.log(`  reconciliation: ${rc.employeesInMaster} in Employee Master = ${rc.evaluated} evaluated + ${rc.excludedDataCorrection} excluded (data correction) + ${rc.excludedInactive} other -> ${rc.accountedFor === rc.employeesInMaster ? 'BALANCED' : 'NOT BALANCED (' + rc.accountedFor + ')'}`);
console.log('  all statuses (incl. excluded):', JSON.stringify(tally.statuses));
console.log('  report:', out);
db.close(); fs.rmSync(tmp, { recursive: true, force: true });
