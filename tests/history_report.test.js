'use strict';
/**
 * Employee History & Approval Report: proposed appraisal year and upward-only proposed grade.
 * Runs on a THROWAWAY COPY of data/appraisal.db - the live file is never modified.
 *   node --test tests/history_report.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const XLSX = require('xlsx');
const scale = require('../scale');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvs-history-'));
const DB_FILE = path.join(tmp, 'copy.db');
fs.copyFileSync(path.join(__dirname, '..', 'data', 'appraisal.db'), DB_FILE);
process.env.APPRAISAL_IMPORTS_DIR = path.join(tmp, 'imports');
const db = new DatabaseSync(DB_FILE);
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = (res, code, body) => res.done(code, body);
const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = require('../modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('../salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
const promoApi = require('../promo')({ db, query, one, run, writeJson });
const history = require('../history')({ query, one, writeJson, sim, promoApi, salaryCalc });
test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const FY = '2025-26', NEXT = '2026-27';
const GRADES = sim.empData.gradeScale();
// independent reading of the source table: latest dated record with a configured grade, else the "Present" snapshot
const latestHistory = (code) => {
  const rows = query('SELECT increment_date d, grade g, is_present p FROM src_promotion_history WHERE TRIM(empcode) = ?', [code]).filter((r) => r.g !== null && GRADES.includes(Number(r.g)));
  const dated = rows.filter((r) => !r.p).sort((a, b) => a.d.localeCompare(b.d));
  const r = dated.at(-1) || rows.find((x) => x.p);
  return r ? Number(r.g) : null;
};
const inTx = (fn) => { db.exec('BEGIN'); try { fn(); } finally { db.exec('ROLLBACK'); } };
const proposedOf = (code) => history.build(FY).employees.find((e) => e.code === code).proposed.grade;
const addPromo = (code, d, g) => run("INSERT INTO src_promotion_history (empcode, increment_date, grade, is_present, row_hash) VALUES (?, ?, ?, 0, ?)", [code, d, g, 'test-' + code + d + g]);
const get = (p) => new Promise((resolve) => history.handle({ method: 'GET' }, { writeHead() {}, end: resolve, done: (c, b) => resolve(b) }, new URL(p, 'http://x')));

test('minimum grade = MAX(master, latest valid history); eligible employees move one configured grade up from it', () => {
  const pg = (m, h, el) => scale.proposedGrade(m, h, GRADES, el);
  assert.equal(pg('2.4', '2.5', false).proposed, '2.5');
  assert.equal(pg('1.8', '2.1', false).proposed, '2.1');
  assert.equal(pg('2.5', '2.4', false).proposed, '2.5', 'a higher master grade is kept');
  assert.equal(pg('2.1', '2.1', false).proposed, '2.1');
  assert.equal(pg('2.1', null, false).proposed, '2.1', 'no history');
  assert.equal(pg('2.1', '9.9', false).proposed, '2.1', 'a historical grade outside the grade master is ignored');
  for (const [cur, next] of [['1.8', '1.9'], ['1.9', '2.0'], ['2.1', '2.2'], ['2.4', '2.5'], ['2.5', '2.6']]) assert.equal(pg(cur, null, true).proposed, next);
  assert.equal(pg('1.8', '2.1', true).proposed, '2.2', 'the step up starts from the minimum grade');
  const top = scale.fmtGrade(Math.max(...GRADES));
  assert.equal(pg(top, null, true).proposed, top, 'highest grade is kept');
  for (const bad of [null, '', '9.9', 'x']) assert.equal(pg(bad, '2.1', true).proposed, bad, 'an invalid master grade is never replaced');
});

test('report: proposal is for the next year, history years are unchanged, no grade is below the current grade', () => {
  const tables = ['src_employee_master', 'src_promotion_history', 'src_salary_history', 'sc_results', 'sim_approvals', 'sim_approval_lines'];
  const snap = () => JSON.stringify(tables.map((t) => query(`SELECT * FROM ${t} ORDER BY id`)));
  const before = snap();
  const d = history.build(FY);
  assert.equal(d.fy, FY); assert.equal(d.proposedFy, NEXT);
  assert.equal(d.histFys[0], FY); assert.equal(d.histFys.length, 10); assert.ok(!d.histFys.includes(NEXT));
  const seen = new Set(), master = new Map(query('SELECT empcode, grade FROM src_employee_master').map((m) => [String(m.empcode).trim(), m.grade]));
  const withProposal = d.employees.filter((e) => e.proposed);
  assert.ok(withProposal.length > 0);
  withProposal.forEach((e) => {
    assert.equal(e.grade, master.get(e.code));
    assert.ok(Number(e.proposed.grade) >= Number(e.grade), `${e.code}: ${e.proposed.grade} < ${e.grade}`);
    const h = latestHistory(e.code);
    assert.equal(Number(e.proposed.grade), Math.max(Number(e.grade), h ?? 0), `${e.code}: master ${e.grade}, history ${h}, proposed ${e.proposed.grade}`);
    seen.add(String(e.grade));
  });
  assert.equal(d.employees.length, query('SELECT COUNT(*) n FROM src_employee_master')[0].n, 'every employee is in the report');
  ['1.8', '2.1', '2.4', '2.5'].forEach((g) => assert.ok(seen.has(g), 'grade ' + g + ' is covered'));
  assert.equal(snap(), before, 'the report writes nothing');
});

test('employees 6003 and 6011: the higher promotion-history grade is the minimum', () => {
  assert.equal(proposedOf('6003'), '2.5');
  assert.equal(proposedOf('6011'), '2.1');
});

test('promotion records: latest date wins, invalid grades and later years are ignored, a higher master grade is kept', () => {
  inTx(() => { addPromo('6011', '2025-26', '2.3'); addPromo('6011', '2012-13', '2.6'); assert.equal(proposedOf('6011'), '2.3', 'latest by financial year, not by highest grade or insertion order'); });
  inTx(() => { addPromo('6011', '2025-26', '9.9'); assert.equal(proposedOf('6011'), '2.1', 'invalid grade ignored'); });
  inTx(() => { addPromo('6011', '2027-28', '2.6'); assert.equal(proposedOf('6011'), '2.1', 'a record after the selected year is ignored'); });
  inTx(() => { run("UPDATE src_employee_master SET grade = '2.6' WHERE empcode = '6011'"); assert.equal(proposedOf('6011'), '2.6'); });
  inTx(() => { run("DELETE FROM src_promotion_history WHERE empcode = '6011'"); assert.equal(proposedOf('6011'), '1.8', 'no history: master grade'); });
});

test('a lower grade in a saved result never lowers the proposed grade', () => {
  inTx(() => { run("UPDATE sc_results SET grade = '1.2' WHERE empcode = '6003'"); assert.equal(proposedOf('6003'), '2.5'); });
});

test('Excel and PDF show the proposed year', async () => {
  const wb = XLSX.read(await get(`/api/history/export.xlsx?fy=${FY}`));
  const years = new Set(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]).map((r) => r['Financial Year']));
  assert.ok(years.has(`${NEXT} (Proposed)`)); assert.ok(years.has(FY)); assert.ok(!years.has(`${FY} (Proposed)`));
  const html = await get(`/api/history/report.pdf?fy=${FY}`);
  assert.ok(html.includes(`Proposed (${NEXT} appraisal`)); assert.ok(!html.includes(`Proposed (${FY}`));
});
