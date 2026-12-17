'use strict';
/**
 * Employee Master qualification: retrieve a missing qualification from the existing source data, or report it for HR.
 *
 * For every Employee Master row whose Qualification is blank, every source (CSV / XLSX import files and SQLite
 * databases, including backups and older copies given with --from) is searched for the SAME employee:
 *   - the employee code must match AND the employee name must match (case-insensitive), so a value is never taken from
 *     a different person who happens to share a code in another dataset;
 *   - placeholder values that mean "not available" (blank, NA, N/A, NIL, NONE, NULL, -) are NOT qualifications;
 *   - a value is filled only if all genuine values found agree; conflicting values are reported, never chosen.
 * Nothing is invented and no default is assigned. A valid existing qualification is never overwritten (only blank rows
 * are updated, and the UPDATE itself re-checks that the row is still blank).
 *
 *   node scripts/qualification_fill.js [--from <folder|file>]...            dry run: report only
 *   node scripts/qualification_fill.js [--from <folder|file>]... --apply    backup, then fill what was found (one transaction, audited)
 *   add --only to search just the --from sources (not data/imports, data/backups, company-data)
 *
 * Writes data/reports/qualification_report.csv (one row per employee with a blank qualification).
 */
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..');
const DB = process.env.APPRAISAL_DB_PATH ? path.resolve(process.env.APPRAISAL_DB_PATH) : path.join(ROOT, 'data', 'appraisal.db');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const extra = args.flatMap((a, i) => (a === '--from' && args[i + 1] ? [path.resolve(args[i + 1])] : []));
const SOURCES = args.includes('--only') ? extra : [path.join(ROOT, 'data', 'imports'), path.join(ROOT, 'data', 'backups'), path.join(ROOT, 'company-data'), ...extra]; // --only: search just the --from sources
const PLACEHOLDER = /^(|na|n\/a|n\.a\.?|nil|none|null|-+|not available)$/i;
const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z]/g, '');
const blank = (v) => v === null || v === undefined || String(v).trim() === '';

const db = new DatabaseSync(DB);
const query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const employeedata = require('../employeedata')({ query });
const excluded = employeedata.excludedMap(null);
const targets = query("SELECT id, empcode, NAME, Dept, Qualification FROM src_employee_master WHERE Qualification IS NULL OR TRIM(Qualification) = '' ORDER BY CAST(empcode AS INTEGER), empcode");
const want = new Map(targets.map((t) => [String(t.empcode), t]));

// ------------------------------------------------------------------ collect every occurrence of these employees in the sources
const files = [];
const walk = (p) => {
  if (!fs.existsSync(p)) return;
  const st = fs.statSync(p);
  if (st.isDirectory()) { fs.readdirSync(p).forEach((n) => { if (n !== 'node_modules') walk(path.join(p, n)); }); return; }
  if (/\.(csv|xlsx|xls|db)$/i.test(p) && path.resolve(p) !== path.resolve(DB)) files.push(p);
};
SOURCES.forEach(walk);
const hits = new Map(); // code -> [{ value, file, genuine }]
function scanRows(rows, where) {
  for (let hi = 0; hi < Math.min(5, rows.length); hi++) {
    const head = rows[hi].map(norm);
    const qc = head.findIndex((h) => /qualif|education|degree/.test(h));
    const cc = head.findIndex((h) => ['empcode', 'employeecode', 'code', 'empno', 'employeeid', 'empid'].includes(h));
    const nc = head.findIndex((h) => ['name', 'empname', 'employeename'].includes(h));
    if (qc < 0 || cc < 0 || nc < 0) continue; // without a name column the person cannot be confirmed
    for (const r of rows.slice(hi + 1)) {
      const code = String(r[cc] ?? '').trim(), t = want.get(code);
      if (!t || String(r[nc] ?? '').trim().toLowerCase() !== String(t.NAME ?? '').trim().toLowerCase()) continue;
      const value = String(r[qc] ?? '').trim();
      if (!hits.has(code)) hits.set(code, []);
      hits.get(code).push({ value, file: where, genuine: !PLACEHOLDER.test(value) });
    }
    return;
  }
}
const skipped = [];
for (const f of files) {
  try {
    if (/\.db$/i.test(f)) {
      const d = new DatabaseSync(f, { readOnly: true });
      for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
        const cols = d.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name);
        if (!cols.some((c) => /qualif|education|degree/i.test(c))) continue;
        scanRows([cols, ...d.prepare(`SELECT * FROM "${name}"`).all().map((r) => cols.map((c) => r[c]))], `${f} [${name}]`);
      }
      d.close();
    } else {
      const wb = XLSX.read(fs.readFileSync(f), { type: 'buffer', raw: true });
      wb.SheetNames.forEach((n) => scanRows(XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }), /\.csv$/i.test(f) ? f : `${f} [${n}]`));
    }
  } catch (e) { skipped.push(`${f}: ${e.message.slice(0, 100)}`); }
}

// ------------------------------------------------------------------ decide per employee
const plan = targets.map((t) => {
  const code = String(t.empcode), list = hits.get(code) || [];
  const genuine = [...new Set(list.filter((x) => x.genuine).map((x) => x.value))];
  const placeholders = [...new Set(list.filter((x) => !x.genuine).map((x) => (x.value === '' ? '(blank)' : x.value)))];
  const ex = excluded.get(code) || null;
  let action, reason, value = null, source = '';
  if (genuine.length === 1) {
    action = 'FILL'; value = genuine[0];
    source = list.find((x) => x.value === value).file;
    reason = `Qualification "${value}" found for the same employee (code and name match) in ${list.filter((x) => x.value === value).length} source record(s)`;
  } else if (genuine.length > 1) {
    action = 'HR INPUT REQUIRED'; reason = `Conflicting qualifications in the source data (${genuine.join(' / ')}) - HR must confirm the correct one`;
  } else {
    action = 'HR INPUT REQUIRED';
    reason = list.length
      ? `No qualification recorded anywhere: the ${list.length} source record(s) for this employee hold only ${placeholders.join(' / ')} (not available)`
      : 'No qualification recorded: the employee was not found with a qualification column in any source';
    source = list.length ? `${new Set(list.map((x) => x.file.replace(/ \[.*\]$/, ''))).size} file(s), e.g. ${list[0].file}` : '';
  }
  return { id: t.id, code, name: t.NAME, dept: t.Dept, current: t.Qualification, inApproval: ex ? `No - excluded (${ex})` : 'Yes', action, value, source, reason };
});

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const outDir = process.env.APPRAISAL_REPORTS_DIR ? path.resolve(process.env.APPRAISAL_REPORTS_DIR) : path.join(ROOT, 'data', 'reports'); fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'qualification_report.csv');
const head = ['Employee Code', 'Employee Name', 'Department', 'Current Qualification', 'In approval population', 'Action', 'Qualification found', 'Source checked', 'Reason'];
fs.writeFileSync(out, '﻿' + [head, ...plan.map((p) => [p.code, p.name, p.dept, p.current ?? '(blank)', p.inApproval, p.action, p.value ?? '', p.source, p.reason])].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');

const fill = plan.filter((p) => p.action === 'FILL');
console.log(`Employee Master rows with a blank qualification: ${targets.length} (in the approval population: ${plan.filter((p) => p.inApproval === 'Yes').length}, excluded for data correction: ${plan.filter((p) => p.inApproval !== 'Yes').length})`);
console.log(`Source files searched: ${files.length}${skipped.length ? ` (${skipped.length} unreadable, skipped)` : ''}`);
console.log(`Genuine qualification found (can be filled automatically): ${fill.length}`);
console.log(`Still requiring HR input: ${plan.length - fill.length}`);
console.log(`Report: ${out}`);

if (!APPLY) { console.log(fill.length ? 'Dry run - nothing changed. Re-run with --apply to fill.' : 'Nothing to fill.'); db.close(); process.exit(0); }
if (!fill.length) { console.log('--apply: nothing to fill, the database was not changed.'); db.close(); process.exit(0); }

const backup = path.join(path.dirname(DB) === path.join(ROOT, 'data') ? path.join(ROOT, 'data', 'backups') : path.dirname(DB), `before_qualification_fill_${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
console.log('Backup:', backup);
db.exec('BEGIN IMMEDIATE');
try {
  let n = 0;
  for (const p of fill) n += Number(db.prepare("UPDATE src_employee_master SET Qualification = ? WHERE id = ? AND (Qualification IS NULL OR TRIM(Qualification) = '')").run(p.value, p.id).changes);
  db.prepare("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (NULL, 'Update', 'Employee Master', ?)")
    .run(`Qualification filled from existing source data for ${n} employee(s): ${fill.map((p) => `${p.code}=${p.value}`).join(', ')}. Backup: ${path.basename(backup)}`);
  db.exec('COMMIT');
  console.log(`Filled ${n} qualification(s).`);
} catch (e) { db.exec('ROLLBACK'); console.error('Rolled back: ' + e.message); process.exit(1); }
db.close();
