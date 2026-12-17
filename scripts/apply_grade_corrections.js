'use strict';
/**
 * Applies HR-CONFIRMED grades and qualifications to the Employee Master without re-importing (appraisal scores and everything else stay).
 * usage: node scripts/apply_grade_corrections.js [file] [--apply]
 *   file    default docs/reports/approval_corrections.csv  (empcode, current_grade, confirmed_grade, confirmed_qualification, confirmed_by, ...)
 *   --apply without it, only a preview is shown and nothing changes
 * Rules: rows with nothing confirmed are ignored; a qualification is only filled where it is blank today; confirmed_by must be an active user with an HR role; current_grade must
 * still match the database; the new grade must exist in Grade Master. Any invalid row stops the whole run. A backup is taken, every
 * change is written to the audit log, and the active Model Creation modules are recalculated. The source CSV files are not edited,
 * so a later "import_crt_data.js --replace" would bring the old grades back unless the source file is corrected too.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const file = path.resolve(ROOT, process.argv.slice(2).find((a) => !a.startsWith('--')) || 'docs/reports/approval_corrections.csv');
const db = new DatabaseSync(path.join(ROOT, 'data', 'appraisal.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
const run = (s, p = []) => db.prepare(s).run(...p);
const query = (s, p = []) => db.prepare(s).all(...p);
const one = (s, p = []) => db.prepare(s).get(...p);

function parse(text) {
  const out = []; let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur.replace(/\r$/, '')); out.push(row); row = []; cur = ''; } else cur += c;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out.filter((r) => r.some((x) => x.trim()));
}
const [head, ...body] = parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const col = (n) => { const i = head.map((h) => h.trim()).indexOf(n); if (i < 0) throw new Error('Missing column ' + n); return i; };
const idx = Object.fromEntries(['empcode', 'current_grade', 'confirmed_grade', 'confirmed_by'].map((n) => [n, col(n)]));
const qi = head.map((h) => h.trim()).indexOf('confirmed_qualification');
const scale = query('SELECT grade_value v FROM grades WHERE is_active = 1').map((g) => Number(g.v));
const approvers = query("SELECT id, full_name, role_name FROM users WHERE status = 1 AND upper(role_name) LIKE '%HR%'");

const changes = [], errors = []; let blank = 0;
const seen = new Set();
body.forEach((r, i) => {
  const get = (k) => String(r[idx[k]] ?? '').trim();
  const code = get('empcode'), wanted = get('confirmed_grade'), qual = qi < 0 ? '' : String(r[qi] ?? '').trim(), by = get('confirmed_by'), line = i + 2;
  if (!wanted && !qual) { blank++; return; }
  const bad = (m) => errors.push(`row ${line} (${code}): ${m}`);
  if (seen.has(code)) return bad('employee listed twice'); seen.add(code);
  const m = one('SELECT grade, Qualification FROM src_employee_master WHERE empcode = ?', [code]);
  if (!m) return bad('not in Employee Master');
  const g = Number(wanted);
  if (wanted && (!Number.isFinite(g) || !scale.some((x) => Math.abs(x - g) < 1e-9))) return bad(`grade "${wanted}" is not in Grade Master (add it there first if it is a real grade)`);
  if (wanted && Number(get('current_grade')) !== Number(m.grade)) return bad(`current_grade ${get('current_grade')} does not match the database (${m.grade})`);
  if (qual && String(m.Qualification ?? '').trim() && String(m.Qualification).trim() !== qual) return bad(`qualification is already "${m.Qualification}" - this tool only fills blanks`);
  if (qual.length > 60) return bad('qualification is too long');
  const user = approvers.find((u) => u.full_name.toLowerCase() === by.toLowerCase());
  if (!user) return bad(`confirmed_by "${by}" must be an active HR user: ${approvers.map((u) => u.full_name).join(', ') || 'none'}`);
  if (wanted && Number(m.grade) !== g) changes.push({ code, column: 'grade', label: 'grade', from: m.grade, to: g.toFixed(1), user });
  if (qual && !String(m.Qualification ?? '').trim()) changes.push({ code, column: 'Qualification', label: 'qualification', from: 'blank', to: qual, user });
});

console.log(`${changes.length} change(s), ${blank} row(s) with nothing confirmed, ${errors.length} error(s).`);
changes.forEach((c) => console.log(`  ${c.code} ${c.label}: ${c.from} -> ${c.to} (confirmed by ${c.user.full_name})`));
if (errors.length) { console.error(errors.join('\n') + '\nNothing was changed.'); process.exit(1); }
if (!changes.length) process.exit(0);
if (!APPLY) { console.log('Preview only. Add --apply to make these changes.'); process.exit(0); }

const backup = path.join(ROOT, 'data', 'backups', `before_master_correction_${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
fs.mkdirSync(path.dirname(backup), { recursive: true });
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
db.exec('BEGIN');
try {
  changes.forEach((c) => {
    run(`UPDATE src_employee_master SET "${c.column}" = ? WHERE empcode = ?`, [c.to, c.code]); // column is one of the two fixed names above
    run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Update', 'Employee master correction', ?)", [c.user.id, `${c.code}: ${c.label} ${c.from} -> ${c.to}, confirmed by ${c.user.full_name} (${c.user.role_name}); applied from ${path.basename(file)}; backup ${path.basename(backup)}`]);
  });
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); console.error('Failed, nothing changed: ' + e.message); process.exit(1); }

const writeJson = () => {};
const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = require('../modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('../salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
sim.syncLegacyReadModel();
console.log('Applied. Backup: ' + backup);
for (const fy of salaryCalc.financialYears().slice(0, 1)) {
  for (const m of salaryCalc.allModules().filter((x) => x.is_active)) {
    try { const r = salaryCalc.calculate(fy, m.id); console.log(`  ${m.name} FY ${fy}: ${r.calculated} of ${r.eligible} calculated, ${r.errors} error(s), ${r.formulaPending} formula pending`); } catch (e) { console.log(`  ${m.name}: ${e.message}`); }
  }
}
