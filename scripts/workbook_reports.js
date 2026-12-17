'use strict';
/**
 * Read-only reports for the company workbook: Employee Code Reconciliation and Data Validation (Excel).
 * usage: node scripts/workbook_reports.js "<workbook.xlsx>" [output folder]
 * Nothing is imported and no database is touched. Row numbers are real Excel row numbers.
 */
const path = require('path'); const fs = require('fs'); const XLSX = require('xlsx');
const src = process.argv[2];
if (!src) { console.error('Give the workbook path'); process.exit(1); }
const outDir = process.argv[3] || path.join(__dirname, '..', 'docs', 'reports');
const wb = XLSX.readFile(src, { raw: true });
const blank = (v) => v === null || v === undefined || String(v).trim() === '' || String(v).trim().toUpperCase() === 'NULL';
const text = (v) => (blank(v) ? '' : String(v).trim()); // employee codes stay text (leading zeros preserved)

/** rows with their real Excel row number; the header row is the one containing `key` */
function sheet(name, key) {
  const ws = wb.Sheets[name]; if (!ws) throw new Error('Worksheet not found: ' + name);
  const first = XLSX.utils.decode_range(ws['!ref']).s.r; // the used range may not start on row 1
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
  const hi = grid.findIndex((r) => r.some((v) => String(v).trim() === key));
  if (hi < 0) throw new Error(`Header "${key}" not found in ${name}`);
  const header = grid[hi].map((v) => String(v ?? '').trim());
  const rows = [];
  grid.slice(hi + 1).forEach((r, i) => { if (r.some((v) => v !== null && v !== '')) rows.push({ excelRow: first + hi + 2 + i, v: Object.fromEntries(header.map((h, k) => [h, r[k]])) }); });
  return { name, headerRow: first + hi + 1, header, rows };
}
const sal = sheet('Sheet1', 'EmpCode'), mas = sheet('DATE OR PROBATION', 'empcode'), pro = sheet('PROMOTION', 'empcode');

const masterCodes = new Set(mas.rows.map((r) => text(r.v.empcode)));
const salaryCodes = new Set(sal.rows.map((r) => text(r.v.EmpCode)));
const promoCodes = new Set(pro.rows.map((r) => text(r.v.empcode)));
const count = (rows, col) => rows.reduce((m, r) => { const k = text(r.v[col]); m[k] = (m[k] || 0) + 1; return m; }, {});
const salCount = count(sal.rows, 'EmpCode'), proCount = count(pro.rows, 'empcode');

const recon = [...new Set([...masterCodes, ...salaryCodes, ...promoCodes])].sort().map((c) => ({
  'Employee Code': c, 'In Employee Master': masterCodes.has(c) ? 'Yes' : 'No', 'Salary History Rows': salCount[c] || 0, 'Promotion Rows': proCount[c] || 0,
  Status: !masterCodes.has(c) ? 'UNMATCHED - not in Employee Master' : (!salCount[c] ? 'Missing Salary History' : 'Matched'),
  'Required Action': !masterCodes.has(c) ? 'HR to supply the employee record or confirm the correct code. Records are kept and are not assigned to anyone else.' : (!salCount[c] ? 'Supply salary history for this employee' : ''),
}));

const issues = [];
const add = (s, r, code, column, error, fix, status = 'Warning') => issues.push({ 'Row Number': r ?? '', 'Employee Code': code, Worksheet: s, 'Column Name': column, 'Error Description': error, 'Recommended Correction': fix, 'Validation Status': status });
const REQUIRED = ['Basic', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'];
const AMOUNTS = ['Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', ...REQUIRED.slice(1)];
const seenSal = new Map();
sal.rows.forEach(({ excelRow: n, v }) => {
  const code = text(v.EmpCode), fy = text(v.Increment_Date);
  if (!code) add(sal.name, n, code, 'EmpCode', 'Employee code is blank', 'Enter the employee code', 'Error');
  else if (!masterCodes.has(code)) add(sal.name, n, code, 'EmpCode', 'Salary record has no matching Employee Master record', 'Add the employee to the master or correct the code');
  if (!fy) add(sal.name, n, code, 'Increment_Date', 'Financial year is missing', 'Enter the financial year', 'Error');
  else if (!/^\d{4}-\d{2}$/.test(fy)) add(sal.name, n, code, 'Increment_Date', `Financial year label "${fy}" is not in the YYYY-YY form`, 'Confirm the year (kept as supplied)');
  const k = code + '|' + fy; if (seenSal.has(k)) add(sal.name, n, code, 'Increment_Date', `Duplicate of Excel row ${seenSal.get(k)}`, 'Confirm which record is correct', 'Error'); else seenSal.set(k, n);
  REQUIRED.forEach((c) => { if (blank(v[c])) add(sal.name, n, code, c, `Mandatory salary value is missing (it is NOT treated as zero)`, 'Supply the value'); });
  AMOUNTS.forEach((c) => { if (!blank(v[c]) && !(Number.isFinite(Number(v[c])) && Number(v[c]) >= 0)) add(sal.name, n, code, c, `Invalid salary amount "${v[c]}"`, 'Enter a number of 0 or more', 'Error'); });
  if (blank(v.rank)) add(sal.name, n, code, 'rank', 'Employee rank is blank', 'Supply the rank if known (rank is not an appraisal score)', 'Information');
});
[...new Set(sal.rows.map((r) => text(r.v.EmpCode)))].forEach((code) => {
  const years = [...new Set(sal.rows.filter((r) => text(r.v.EmpCode) === code).map((r) => Number(text(r.v.Increment_Date).slice(0, 4))))].sort((a, b) => a - b);
  for (let y = years[0]; y < years[years.length - 1]; y++) if (!years.includes(y)) add(sal.name, null, code, 'Increment_Date', `No salary record for financial year ${y}-${String(y + 1).slice(2)}`, 'Confirm whether a record is missing');
});
const seenMas = new Map();
mas.rows.forEach(({ excelRow: n, v }) => {
  const code = text(v.empcode);
  if (!code) add(mas.name, n, code, 'empcode', 'Employee code is blank', 'Enter the employee code', 'Error');
  if (seenMas.has(code)) add(mas.name, n, code, 'empcode', `Duplicate employee code (also Excel row ${seenMas.get(code)})`, 'Employee codes must be unique', 'Error'); else seenMas.set(code, n);
  if (!text(v.NAME)) add(mas.name, n, code, 'NAME', 'Employee name is blank', 'Enter the name', 'Error');
  const g = Number(v.grade);
  if (blank(v.grade) || !Number.isFinite(g)) add(mas.name, n, code, 'grade', 'Grade is missing or not a number', 'Enter the grade', 'Error');
  else if (g < 1 || g > 3) add(mas.name, n, code, 'grade', `Grade ${v.grade} is outside the 1.0 - 3.0 matrix grade scale`, 'HR to confirm the meaning of this grade');
  if (!blank(v.DOP)) {
    const d = Number(v.DOP), iso = Number.isFinite(d) ? new Date(Math.round((d - 25569) * 86400000)).toISOString().slice(0, 10) : null;
    if (!iso) add(mas.name, n, code, 'DOP', `DOP "${v.DOP}" is not a date`, 'Enter a valid date');
    else if (iso.startsWith('9999')) add(mas.name, n, code, 'DOP', 'Special value 9999-09-09: stored as unknown, not as a joining date', 'Supply the real date of joining');
  } else add(mas.name, n, code, 'DOP', 'DOP is blank', 'Supply the date of joining');
  ['Qualification', 'Dept', 'Dept_category', 'cost_type'].forEach((c) => { if (!text(v[c])) add(mas.name, n, code, c, 'Optional value is blank (record is kept)', 'Supply if known', 'Information'); });
  if (!salCount[code]) add(mas.name, n, code, '(salary history)', 'Employee has no salary history', 'Supply salary history');
});
const seenPro = new Map();
pro.rows.forEach(({ excelRow: n, v }) => {
  const code = text(v.empcode), d = text(v.increment_date);
  if (!masterCodes.has(code)) add(pro.name, n, code, 'empcode', 'Promotion record has no matching Employee Master record', 'Add the employee or correct the code');
  if (/^present$/i.test(d)) add(pro.name, n, code, 'increment_date', '"Present" is a special status, not a date or financial year', 'None - stored as a status', 'Information');
  else if (!/^\d{4}-\d{2}$/.test(d)) add(pro.name, n, code, 'increment_date', `Unrecognised value "${d}"`, 'Use YYYY-YY or Present');
  if (blank(v.grade) || !Number.isFinite(Number(v.grade))) add(pro.name, n, code, 'grade', 'Grade is missing or not a number', 'Enter the grade', 'Error');
  const k = `${code}|${d}`; if (seenPro.has(k)) add(pro.name, n, code, 'increment_date', `Same employee and year as Excel row ${seenPro.get(k)}`, 'Confirm whether this is a duplicate (both rows are kept)'); else seenPro.set(k, n);
});

fs.mkdirSync(outDir, { recursive: true });
const book = (file, sheets) => { const b = XLSX.utils.book_new(); sheets.forEach(([name, data]) => XLSX.utils.book_append_sheet(b, XLSX.utils.json_to_sheet(data.length ? data : [{ Result: 'No records' }]), name)); XLSX.writeFile(b, path.join(outDir, file)); };
const summary = [
  ['Employee Master rows', mas.rows.length], ['Employee Master unique codes', masterCodes.size], ['Salary history rows', sal.rows.length], ['Salary history employee codes', salaryCodes.size],
  ['Promotion rows', pro.rows.length], ['Promotion employee codes', promoCodes.size], ['Salary codes not in master', [...salaryCodes].filter((c) => !masterCodes.has(c)).length],
  ['Promotion codes not in master', [...promoCodes].filter((c) => !masterCodes.has(c)).length], ['Master employees without salary history', [...masterCodes].filter((c) => !salCount[c]).length],
  ['Blank rank values', sal.rows.filter((r) => blank(r.v.rank)).length], ['Special DOP 9999 values', issues.filter((i) => /9999/.test(i['Error Description'])).length],
  ['"Present" promotion rows', pro.rows.filter((r) => /^present$/i.test(text(r.v.increment_date))).length], ['Salary sheet header row', sal.headerRow], ['Salary sheet columns', sal.header.filter(Boolean).length],
].map(([Measure, Value]) => ({ Measure, Value }));
book('Employee_Code_Reconciliation.xlsx', [['Summary', summary], ['All codes', recon], ['Unmatched', recon.filter((r) => r['In Employee Master'] === 'No')]]);
book('Data_Validation_Report.xlsx', [['Summary', summary], ['Issues', issues]]);
console.log(summary.map((s) => `${s.Measure}: ${s.Value}`).join('\n'));
console.log('Issues:', issues.length, JSON.stringify(issues.reduce((m, i) => ((m[i['Validation Status']] = (m[i['Validation Status']] || 0) + 1), m), {})));
console.log('Reports written to', outDir);
