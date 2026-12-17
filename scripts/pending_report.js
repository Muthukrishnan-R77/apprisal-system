'use strict';
/**
 * Employee-wise report of everyone not calculated in the saved Model Creation runs, plus one correction sheet for HR
 * (grades not usable by the modules and blank Qualification, which blocks approval).
 * Read-only: the database and source files are not changed.
 * usage: node scripts/pending_report.js [--fy 2025-26]
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..');
const db = new DatabaseSync(path.join(ROOT, 'data', 'appraisal.db'), { readOnly: true });
const q = (s, p = []) => db.prepare(s).all(...p);
const arg = process.argv.indexOf('--fy');
const fy = arg > -1 ? process.argv[arg + 1] : q('SELECT MAX("Increment_Date") f FROM src_salary_history')[0].f;
const sourceFile = path.join(ROOT, 'company-data', 'crt_populated', 'DATE_OR_PROBATION.csv');
const sourceGrade = new Map(fs.readFileSync(sourceFile, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim()).slice(1).map((l) => { const c = l.split(',').map((x) => x.trim()); return [c[0], c[2]]; }));

const failed = new Map();
q('SELECT r.empcode, r.reason, r.status, s.module_name FROM sc_results r JOIN sc_runs s ON s.id = r.run_id WHERE s.fy = ? AND r.status <> \'CALCULATED\' ORDER BY s.module_name', [fy])
  .forEach((r) => { if (!failed.has(r.empcode)) failed.set(r.empcode, []); failed.get(r.empcode).push(r); });

const errorType = (reason) => (/grade/i.test(reason) ? 'Grade not in module matrix' : /score/i.test(reason) ? 'Appraisal score' : /blank|salary record/i.test(reason) ? 'Salary input' : 'Formula');
const rows = [...failed].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([code, list]) => {
  const m = q('SELECT NAME, grade, Dept, Qualification FROM src_employee_master WHERE empcode = ?', [code])[0] || {};
  const s = q('SELECT * FROM src_salary_history WHERE "EmpCode" = ? AND "Increment_Date" = ? ORDER BY id LIMIT 1', [code, fy])[0] || {};
  const promo = q('SELECT increment_date d, grade g, is_present p FROM src_promotion_history WHERE empcode = ? ORDER BY source_row', [code]);
  const present = promo.filter((x) => x.p).map((x) => x.g).pop() ?? '';
  const dated = promo.filter((x) => !x.p).sort((a, b) => String(a.d).localeCompare(String(b.d))).pop();
  return {
    'Employee Code': code, 'Employee Name': m.NAME ?? '', Department: m.Dept ?? '', 'Current Grade': m.grade ?? '', 'Grade in source CSV': sourceGrade.get(code) ?? '',
    'Basic Pay': s.Basic ?? '', DA: s.DA ?? '', 'Gross Salary': s.Gross ?? '', CTC: s.CTC ?? '', 'Appraisal Score': s.appraisal_score ?? '',
    'Failed Modules': list.map((x) => x.module_name).join(' / '), 'Error Type': [...new Set(list.map((x) => errorType(x.reason)))].join(' / '), 'Error Description': [...new Set(list.map((x) => x.reason))].join('; '),
    'Promotion "Present" grade': present, 'Latest dated promotion grade': dated ? `${dated.g} (FY ${dated.d})` : '', 'Qualification': m.Qualification ?? 'blank (also blocks approval)',
  };
});

const dir = path.join(ROOT, 'docs', 'reports');
fs.mkdirSync(dir, { recursive: true });
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Not calculated');
XLSX.writeFile(wb, path.join(dir, 'pending_employees.xlsx'));

// correction sheet: HR fills the confirmed_* columns and confirmed_by; nothing is pre-filled
const cell = (v) => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const sheet = path.join(dir, 'approval_corrections.csv');
const blankQual = new Set(q("SELECT empcode FROM src_employee_master WHERE Qualification IS NULL OR TRIM(Qualification) = ''").map((r) => r.empcode));
const blocking = [...new Set([...failed.keys(), ...blankQual])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const lines = blocking.map((code) => {
  const m = q('SELECT NAME, grade, Dept, Qualification FROM src_employee_master WHERE empcode = ?', [code])[0] || {};
  const present = q('SELECT grade g FROM src_promotion_history WHERE empcode = ? AND is_present = 1', [code]).map((x) => x.g).pop();
  const need = [failed.has(code) ? 'grade' : '', blankQual.has(code) ? 'qualification' : ''].filter(Boolean).join(' + ');
  return [code, m.NAME, m.Dept, need, m.grade, '', m.Qualification ?? '', '', '', failed.has(code) && Number(present) ? 'Promotion History "Present" shows ' + present : ''].map(cell).join(',');
});
if (fs.existsSync(sheet)) console.log('Kept the existing approval_corrections.csv (it may contain HR entries).');
else fs.writeFileSync(sheet, '\uFEFF' + ['empcode,name,department,needs,current_grade,confirmed_grade,current_qualification,confirmed_qualification,confirmed_by,note', ...lines].join('\r\n') + '\r\n');
console.log(`${blocking.length} employee(s) block approval (${failed.size} grade/calculation, ${blankQual.size} blank qualification). Sheet: docs/reports/approval_corrections.csv`);
console.log(`FY ${fy}: ${rows.length} employee(s) not calculated. Report: docs/reports/pending_employees.xlsx`);
rows.forEach((r) => console.log([r['Employee Code'], r['Employee Name'], r.Department, r['Current Grade'], r['Grade in source CSV'], r['Basic Pay'], r.DA, r['Gross Salary'], r.CTC, r['Failed Modules'], r['Promotion "Present" grade'], r['Latest dated promotion grade']].join(' | ')));
