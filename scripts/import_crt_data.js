'use strict';
/**
 * Replaces the business data (Employee Master, Salary History, Promotion History and everything calculated from them)
 * with the CRT CSV files. Configuration, users, formulas, matrices, modules and audit logs are kept.
 *
 * Safe by construction: all work happens on a copy of the database; the live file is replaced only after every check passes.
 * Safe to re-run: if the same three files are already imported nothing changes.
 *
 * usage: node scripts/import_crt_data.js [--source company-data/crt_populated] [--base <db to start from if data/appraisal.db is missing>] [--replace]
 *   --replace  required when the database already holds salary records or approvals (they would be removed)
 *   --test-dataset  labels the Employee Master as the app's TEST dataset: TEST approvals become possible and increment orders
 *              are watermarked "TESTING ONLY". For synthetic data only. Needs --replace when salary data is already loaded.
 * Stop the application before running it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > -1 ? process.argv[i + 1] : dflt; };
const SOURCE = path.resolve(ROOT, arg('source', 'company-data/crt_populated'));
const TARGET = path.join(ROOT, 'data', 'appraisal.db');
const WORK = path.join(ROOT, 'data', 'appraisal.import-work.db');
const BASE = arg('base', null);
const REPLACE = process.argv.includes('--replace');
const TEST = process.argv.includes('--test-dataset');
const FILES = { master: 'DATE_OR_PROBATION.csv', salary: 'Sheet1_emp_ctc.csv', promo: 'PROMOTION.csv', unPromo: 'UNMATCHED_PROMOTION_REVIEW.csv', unSalary: 'UNMATCHED_SALARY_HISTORY_REVIEW.csv' };
// business data only; children before parents
const PURGE = ['sim_order_log', 'sim_approval_lines', 'sim_approvals', 'sim_wizard_adjust', 'sim_wizard_events', 'sim_wizard_runs', 'sim_wizard_drafts', 'fc_confirmations', 'sc_results', 'sc_runs',
  'salary_simulation', 'appraisal_history', 'promotion_history', 'salary_history', 'employees', 'import_issues', 'import_batches', 'src_promotion_history', 'src_salary_history', 'src_employee_master'];

const OPTIONAL = ['unSalary']; // only some packages carry an unmatched-salary review file
const text = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, OPTIONAL.includes(k) && !fs.existsSync(path.join(SOURCE, f)) ? '' : fs.readFileSync(path.join(SOURCE, f), 'utf8').replace(/^﻿/, '')]));
const lines = (t) => t.split(/\r?\n/).filter((l) => l.trim()).slice(1);
const expected = { master: lines(text.master).length, salary: lines(text.salary).length, promo: lines(text.promo).length };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const sqlPath = (p) => p.replace(/'/g, "''");

const from = fs.existsSync(TARGET) ? TARGET : (BASE ? path.resolve(BASE) : null);
if (!from || !fs.existsSync(from)) { console.error('No data/appraisal.db. Give --base <existing database> to start from.'); process.exit(2); }

const count = (db, t) => (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) ? db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n : 0);

const src = new DatabaseSync(from, { readOnly: true });
if (from === TARGET) {
  const have = count(src, 'import_batches') ? src.prepare('SELECT file_hash FROM import_batches').all().map((r) => r.file_hash) : [];
  const labelledTest = count(src, 'import_batches') && !!src.prepare("SELECT 1 FROM import_batches WHERE file_name LIKE 'TEST%'").get();
  if (labelledTest === TEST && ['master', 'salary', 'promo'].every((k) => have.includes(sha(text[k]))) && count(src, 'src_employee_master') === expected.master && count(src, 'src_promotion_history') === expected.promo && count(src, 'src_salary_history') === expected.salary) {
    console.log('These files are already imported. Nothing changed.'); src.close(); process.exit(0);
  }
  if (!REPLACE && (count(src, 'src_salary_history') || count(src, 'sim_approvals'))) {
    console.error('The database holds salary records or approvals. Re-run with --replace to remove them (a backup is taken first).'); src.close(); process.exit(3);
  }
}
const backup = path.join(ROOT, 'data', 'backups', `before_crt_import_${stamp}.db`);
fs.mkdirSync(path.dirname(backup), { recursive: true });
for (const f of [WORK, WORK + '-journal']) fs.rmSync(f, { force: true });
src.exec(`VACUUM INTO '${sqlPath(backup)}'`);
src.exec(`VACUUM INTO '${sqlPath(WORK)}'`);
src.close();

const db = new DatabaseSync(WORK);
db.exec('PRAGMA foreign_keys = ON;');
const run = (s, p = []) => db.prepare(s).run(...p);
const query = (s, p = []) => db.prepare(s).all(...p);
const one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = () => {};

try {
  const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
  const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });

  const removed = {};
  db.exec('BEGIN');
  for (const t of PURGE) { removed[t] = count(db, t); if (removed[t]) db.exec(`DELETE FROM ${t}`); }
  db.exec('COMMIT');

  const master = sim.importMasterCsv(text.master, (TEST ? 'TEST_' : '') + FILES.master);
  const salary = sim.importSalaryCsv(text.salary, FILES.salary);
  const promo = sim.importPromotionCsv(text.promo, FILES.promo);
  sim.syncLegacyReadModel();

  // validation report entries (listed by the application's import report; nothing here becomes employee history)
  const issue = (sheet, row, code, type, detail) => run('INSERT INTO import_issues (batch_id, sheet, source_row, empcode, issue_type, detail) VALUES (?,?,?,?,?,?)', [promo.batchId, sheet, row, code, type, detail]);
  const codes = new Set(query('SELECT empcode FROM src_employee_master').map((r) => r.empcode));
  const excluded = {};
  for (const [key, label] of [['unPromo', 'Unmatched promotion record (not imported)'], ['unSalary', 'Unmatched salary record (not imported)']]) {
    const rows = lines(text[key]);
    excluded[key] = rows.length;
    rows.forEach((l, i) => {
      const c = l.split(',').map((x) => x.trim());
      if (codes.has(c[0])) throw new Error(`${FILES[key]} row ${i + 2}: code ${c[0]} IS in the Employee Master - review the files`);
      issue(FILES[key], i + 2, c[0], label, `${c[1]}: employee code is not in the Employee Master`);
    });
  }
  const seen = new Map();
  const duplicates = [];
  lines(text.promo).forEach((l, i) => {
    const k = l.split(',').map((x) => x.trim()).join(',');
    if (seen.has(k)) { duplicates.push({ row: i + 2, firstRow: seen.get(k), record: k }); issue(FILES.promo, i + 2, k.split(',')[0], 'Duplicate promotion record in source file', `same as row ${seen.get(k)} (${k}); imported as supplied`); } else seen.set(k, i + 2);
  });

  // checks: any failure leaves the live database untouched
  const got = {
    master: count(db, 'src_employee_master'), salary: count(db, 'src_salary_history'), promo: count(db, 'src_promotion_history'), employees: count(db, 'employees'),
    unmatchedPromo: one('SELECT COUNT(*) n FROM src_promotion_history WHERE empcode NOT IN (SELECT empcode FROM src_employee_master)').n,
    unmatchedSalary: one('SELECT COUNT(*) n FROM src_salary_history WHERE "EmpCode" NOT IN (SELECT empcode FROM src_employee_master)').n,
    duplicateSalary: one('SELECT COUNT(*) n FROM (SELECT 1 FROM src_salary_history GROUP BY "EmpCode", "Increment_Date" HAVING COUNT(*) > 1)').n,
  };
  const must = { master: expected.master, salary: expected.salary, promo: expected.promo, employees: expected.master, unmatchedPromo: 0, unmatchedSalary: 0, duplicateSalary: 0 };
  for (const k of Object.keys(must)) if (got[k] !== must[k]) throw new Error(`Check failed: ${k} = ${got[k]}, expected ${must[k]}. Rejected rows: ${JSON.stringify([...master.rejected, ...promo.rejected].slice(0, 5))}`);
  const integrity = query('PRAGMA integrity_check')[0].integrity_check;
  if (integrity !== 'ok' || query('PRAGMA foreign_key_check').length) throw new Error('Database integrity check failed');

  run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Delete', 'Business data replaced (CRT CSV import)', ?)",
    [`Removed ${Object.entries(removed).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', ')}; imported Employee Master ${got.master}, Promotion History ${got.promo}, Salary History ${got.salary}; backup ${path.basename(backup)}`]);

  const report = { importedAt: new Date().toISOString(), source: SOURCE, startedFrom: from, backup, removed, imported: got, excluded, duplicatePromotionRows: duplicates,
    issues: query('SELECT issue_type, COUNT(*) n FROM import_issues GROUP BY issue_type ORDER BY n DESC'),
    issueRows: query('SELECT sheet, source_row, empcode, issue_type, detail FROM import_issues ORDER BY id'),
    salaryBatch: salary.csv };
  db.close();
  fs.renameSync(WORK, TARGET); // fails (and changes nothing) if the application still has the file open
  const dir = path.join(ROOT, 'docs', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'crt_import_report.json'), JSON.stringify(report, null, 2));
  const csv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  fs.writeFileSync(path.join(dir, 'crt_import_validation.csv'), ['file,row,empcode,issue,detail', ...report.issueRows.map((r) => [r.sheet, r.source_row, r.empcode, r.issue_type, r.detail].map(csv).join(','))].join('\r\n') + '\r\n');
  console.log(JSON.stringify({ backup, removed, imported: got, excluded, duplicates, issues: report.issues }, null, 2));
} catch (e) {
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(WORK, { force: true });
  console.error('IMPORT FAILED - the live database was not changed.\n' + e.message);
  process.exit(1);
}
