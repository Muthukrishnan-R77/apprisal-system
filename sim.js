/**
 * Salary Simulation module - Book8.xlsx based.
 * Separate from the legacy simulation code. Uses source tables that mirror the
 * company workbook exactly (all 34 Sheet1 columns, all master/promotion columns).
 * No Gross/CTC formula is assumed: those are configurable and flagged for HR approval.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const calc = require('./calc');
const money = require('./money');
// where uploaded files are archived: beside the database in use, so a test or staging copy never writes into the live data/imports
const IMPORTS_DIR = process.env.APPRAISAL_IMPORTS_DIR ? path.resolve(process.env.APPRAISAL_IMPORTS_DIR)
  : process.env.APPRAISAL_DB_PATH ? path.join(path.dirname(path.resolve(process.env.APPRAISAL_DB_PATH)), 'imports') : path.join(__dirname, 'data', 'imports');
const scale = require('./scale'); // the ONE performance-scale / grade-scale validator (also used by imports, configuration and every page)

const SALARY_COLS = ['EmpCode', 'Increment_Date', 'Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'Incre_amt', 'Incre_Per', 'c1_Incre_amt', 'c1_Incre_per', 'c2_Incre_amt', 'c2_Incre_per', 'c3_Incre_amt', 'c3_Incre_per', 'EmpName', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers', 'DOP', 'Active', 'no_of_person', 'rank'];
const MASTER_COLS = ['empcode', 'NAME', 'grade', 'DOP', 'Qualification', 'Dept', 'Dept_category', 'cost_type'];
const PROMO_COLS = ['empcode', 'increment_date', 'grade'];
const NUMERIC_SALARY = ['Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'Incre_amt', 'Incre_Per', 'c1_Incre_amt', 'c1_Incre_per', 'c2_Incre_amt', 'c2_Incre_per', 'c3_Incre_amt', 'c3_Incre_per', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers', 'no_of_person', 'rank'];

// Components that can be a calculation basis. unit: salary period of the stored value.
const COMPONENTS = {
  BASIC: { col: 'Basic', label: 'Basic', unit: 'MONTHLY' },
  DA: { col: 'DA', label: 'DA', unit: 'MONTHLY' },
  BASIC_DA: { col: 'Basic + DA', label: 'Basic + DA', unit: 'MONTHLY' },
  HRA: { col: 'HRA', label: 'HRA', unit: 'MONTHLY' },
  GROSS: { col: 'Gross', label: 'Gross', unit: 'MONTHLY' },
  CTC: { col: 'CTC', label: 'CTC', unit: 'MONTHLY' },
  CTC1: { col: 'CTC1', label: 'CTC1', unit: 'ANNUAL' },
  CTC2: { col: 'CTC2', label: 'CTC2', unit: 'ANNUAL' },
  CTC3: { col: 'CTC3', label: 'CTC3', unit: 'ANNUAL' },
};

const RULES_FOR_HR = [
  { id: 'R1', rule: 'Appraisal score comes only from the separate Appraisal Score field (company-supplied). Employee rank is never used as a score.', status: 'Confirmed by company brief', detail: 'Blank appraisal score = no score-dependent matrix value. The performance ranges are the configured score scale.' },
  { id: 'R2', rule: 'Percentage modules: how the appraisal matrix percentage and the module value combine', status: 'Needs HR confirmation', detail: 'MATRIX = matrix percentage as configured. MATRIX_START = module value replaces the matrix starting increment (decrements stay from the matrix). The percentage is applied once.' },
  { id: 'R3', rule: 'CTC-based increment is applied to Basic', status: 'Selected by user – pending HR approval', detail: 'For CTC, CTC1, CTC2 or CTC3 basis, convert the increment to its monthly equivalent and add it to current Basic. Annual CTC-basis increments are divided by 12 before applying to Basic.' },
  { id: 'R4', rule: 'Proposed Gross recalculation', status: 'Confirmed by company data', detail: 'Proposed Gross = Proposed Basic + current DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA. Blank allowances are treated as zero; Basic and DA are required.' },
  { id: 'R5', rule: 'Proposed CTC recalculation (PF, ESI, Bonus effects)', status: 'Needs HR confirmation', detail: 'No formula supplied. Default NOT_CONFIGURED.' },
  { id: 'R6', rule: 'CTC1/CTC2/CTC3 are annual values, CTC and other components are monthly', status: 'Inferred from data - confirm', detail: 'CTC1 equals CTC x 12 (within a few rupees) in all 27 rows that have both.' },
  { id: 'R7', rule: 'Fixed-amount unit: monthly for monthly components, annual for CTC1/2/3', status: 'Needs HR confirmation', detail: 'Annual budget = monthly increment x 12.' },
  { id: 'R8', rule: 'Rounding of increment amounts', status: 'Needs HR confirmation', detail: 'Default NONE (2 decimals). Options: RUPEE, TEN.' },
  { id: 'R9', rule: 'Grade comes from Employee Master only', status: 'Per instruction', detail: 'Employees not in the master have no grade, so matrix percentage cannot be derived for them.' },
  { id: 'R10', rule: 'PF base and percentage', status: 'Needs HR confirmation', detail: '(Basic + DA) x 12% fits the company records (27/27) but not the dummy records (Basic x 12% fits 10/10). Base and rate are configurable.' },
  { id: 'R11', rule: 'ESI calculation method', status: 'Needs HR confirmation', detail: 'No single rule fits the imported records. Pending until configured and approved.' },
  { id: 'R12', rule: 'Bonus calculation method', status: 'Needs HR confirmation', detail: 'No single rule fits the imported records. Pending until configured and approved.' },
  { id: 'R13', rule: 'CTC2 and CTC3 formulas', status: 'Needs HR confirmation', detail: 'No constant relationship to CTC1 in the data. Never assumed equal to CTC1; pending until configured and approved.' },
];

module.exports = function createSim({ db, run, query, one, writeJson, matrixApi }) {
  // ------------------------------------------------------------------ schema
  const q = (c) => `"${c.replace(/"/g, '""')}"`;
  db.exec(`
    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT, stored_path TEXT, file_hash TEXT,
      imported_at TEXT DEFAULT CURRENT_TIMESTAMP, summary_json TEXT
    );
    CREATE TABLE IF NOT EXISTS import_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, sheet TEXT, source_row INTEGER,
      empcode TEXT, issue_type TEXT, detail TEXT
    );
    CREATE TABLE IF NOT EXISTS src_employee_master (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, source_row INTEGER, row_hash TEXT UNIQUE,
      ${MASTER_COLS.map((c) => q(c)).join(', ')}, dop_iso TEXT, dop_placeholder INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS src_salary_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, source_row INTEGER, row_hash TEXT UNIQUE,
      ${SALARY_COLS.map((c) => q(c)).join(', ')}
    );
    CREATE TABLE IF NOT EXISTS src_promotion_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, source_row INTEGER, row_hash TEXT UNIQUE,
      empcode TEXT, increment_date TEXT, grade TEXT, is_present INTEGER DEFAULT 0, empcode_raw TEXT
    );
    CREATE TABLE IF NOT EXISTS sim_modules (
      id INTEGER PRIMARY KEY, name TEXT, increment_type TEXT, increment_value REAL,
      basis TEXT DEFAULT 'BASIC', percent_mode TEXT DEFAULT 'MATRIX', is_active INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sim_settings (
      key TEXT PRIMARY KEY, value TEXT, approved INTEGER DEFAULT 0, note TEXT
    );
  `);
  const defaultModules = [
    [1, 'Module 1', 'PERCENT'], [2, 'Module 2', 'FIXED'], [3, 'Module 3', 'PERCENT'], [4, 'Module 4', 'FIXED'],
  ];
  for (const [id, name, type] of defaultModules) {
    run('INSERT OR IGNORE INTO sim_modules (id, name, increment_type, increment_value, basis, percent_mode) VALUES (?, ?, ?, NULL, ?, ?)', [id, name, type, 'BASIC', 'MATRIX']);
  }
  const defaultSettings = { increment_check_base: 'PREVIOUS_GROSS', basic_method: 'DELTA', gross_method: 'GROSS_COMPONENTS', ctc_method: 'COMPONENTS', rounding: 'NONE', pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12', esi_method: 'NOT_CONFIGURED', esi_rate: '', bonus_method: 'NOT_CONFIGURED', bonus_rate: '', ctc1_method: 'MONTHLY_X12', ctc2_method: 'NOT_CONFIGURED', ctc3_method: 'NOT_CONFIGURED' };
  for (const [k, v] of Object.entries(defaultSettings)) run('INSERT OR IGNORE INTO sim_settings (key, value, approved) VALUES (?, ?, 0)', [k, v]);
  // Gross component identity is confirmed by the company data; migrate only an unconfigured value.
  run("UPDATE sim_settings SET value = 'GROSS_COMPONENTS' WHERE key = 'gross_method' AND value = 'NOT_CONFIGURED'");
  // The user selected Option 1: non-Basic CTC-basis increments are mapped to Basic using DELTA.
  run("UPDATE sim_settings SET value = 'DELTA' WHERE key = 'basic_method' AND value = 'NOT_CONFIGURED'");

  // ------------------------------------------------------------------ helpers
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
  const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  const toNum = (v) => {
    if (blank(v)) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  };
  const compOf = (s) => ({ Basic: toNum(s.Basic), DA: toNum(s.DA), BasicDA: toNum(s['Basic + DA']), HRA: toNum(s.HRA), Edn: toNum(s.Edn), Medi: toNum(s.Medi), Conv: toNum(s.Conv), Wash: toNum(s.Wash), Spl: toNum(s.Spl), PDA: toNum(s.PDA), Gross: toNum(s.Gross), PF: toNum(s.PF), ESI: toNum(s.ESI), Bonus: toNum(s.Bonus), CTC: toNum(s.CTC), CTC1: toNum(s.CTC1), CTC2: toNum(s.CTC2), CTC3: toNum(s.CTC3) });
  const serialToIso = (n) => {
    const d = new Date(Math.round((n - 25569) * 86400 * 1000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  };
  const fyOk = (s) => /^\d{4}-\d{2}( \(\d+\))?$/.test(String(s).trim());
  const getSettings = () => Object.fromEntries(query('SELECT * FROM sim_settings').map((r) => [r.key, r]));
  const empData = require('./employeedata')({ query }); // the single employee-data source for every module
  const roundAmt = (v, mode) => money.roundAmount(v, mode); // decimal-safe: half-up on the decimal value, never NaN

  // ------------------------------------------------------------------ import
  // Workbook sheets are matched by role, ignoring case and extra spaces. "DATE OR PROBATION" and "DATE OF PROBATION" are the same sheet.
  const SHEET_ROLES = {
    salary: { label: 'Salary History', names: ['sheet1'], display: 'Sheet1' },
    master: { label: 'Employee Master', names: ['date or probation', 'date of probation'], display: 'DATE OF PROBATION' },
    promotion: { label: 'Promotion History', names: ['promotion'], display: 'PROMOTION' },
  };
  const normSheet = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  function locateSheets(wb) {
    const found = {};
    for (const n of wb.SheetNames) { const k = normSheet(n); for (const [role, def] of Object.entries(SHEET_ROLES)) if (!found[role] && def.names.includes(k)) found[role] = n; }
    const missing = Object.keys(SHEET_ROLES).filter((r) => !found[r]);
    if (missing.length) throw new Error(`Workbook must contain Sheet1 (Salary History), "DATE OF PROBATION" (Employee Master; "DATE OR PROBATION" is accepted too) and PROMOTION (Promotion History). Missing: ${missing.map((r) => SHEET_ROLES[r].display).join(', ')}. Found: ${wb.SheetNames.join(', ')}`);
    return found;
  }
  const cellText = (v) => String(v ?? '').trim();
  const sameText = (a, b) => cellText(a).toLowerCase() === cellText(b).toLowerCase();
  function sameValue(a, b) {
    if (blank(a) && blank(b)) return true;
    if (blank(a) !== blank(b)) return false;
    const na = toNum(a), nb = toNum(b);
    return na !== null && nb !== null ? Math.abs(na - nb) <= 1e-6 * Math.max(1, Math.abs(na)) : sameText(a, b);
  }

  /**
   * Imports the three-sheet workbook. dryRun = true runs exactly the same logic inside a transaction and rolls it back,
   * so the preview shown to the user is identical to what a confirmed import will do.
   * Rules: existing records are never overwritten; the same record again is a duplicate (skipped); a record whose key already exists
   * with different values is a conflict (existing kept, reported); rows without a key are failed (reported, not stored).
   */
  function importWorkbook(buf, fileName, opts = {}) {
    const dryRun = !!opts.dryRun;
    const wb = XLSX.read(buf, { type: 'buffer' });
    const found = locateSheets(wb);
    const grid = (role) => XLSX.utils.sheet_to_json(wb.Sheets[found[role]], { header: 1, defval: null, raw: true });
    const sheets = { salary: grid('salary'), master: grid('master'), promotion: grid('promotion') };
    // the grid starts at the sheet's used range, which need not be Excel row 1; audit row numbers must be real Excel rows
    const firstRow = (role) => XLSX.utils.decode_range(wb.Sheets[found[role]]['!ref'] || 'A1').s.r;
    const wantCols = { salary: SALARY_COLS, master: MASTER_COLS, promotion: PROMO_COLS };
    const hdrIdx = {}; const errs = [];
    for (const role of Object.keys(SHEET_ROLES)) {
      const g = sheets[role];
      const i = g.findIndex((r, k) => k < 20 && sameText(r[0], 'empcode'));
      if (i < 0) { errs.push(`${found[role]}: header row (starting with ${wantCols[role][0]}) not found`); continue; }
      hdrIdx[role] = i;
      wantCols[role].forEach((c, k) => { if (!sameText(g[i][k], c)) errs.push(`${found[role]}: column ${k + 1} should be "${c}" but is "${cellText(g[i][k])}"`); });
    }
    if (errs.length) throw new Error('Column headers differ from the approved mapping - import stopped. ' + errs.join('; '));

    const fileLabel = fileName || 'Book8.xlsx';
    const stored = IMPORTS_DIR;
    const storedPath = path.join(stored, `${Date.now()}_${fileLabel.replace(/[^\w.\-]/g, '_')}`);
    const counts = {};
    for (const r of Object.keys(SHEET_ROLES)) counts[r] = { read: 0, added: 0, skipped: 0, conflicts: 0, failed: 0 };
    counts.master.updated = 0;
    const updateMaster = new Set((opts.updateMaster || []).map(String)); // explicit, user-selected employee codes only
    const conflicts = [], failures = [], newMasterCodes = [];
    let batchId = null, result;
    db.exec('BEGIN');
    try {
      batchId = Number(run('INSERT INTO import_batches (file_name, stored_path, file_hash) VALUES (?, ?, ?)', [fileLabel, storedPath, sha(buf.toString('latin1'))]).lastInsertRowid);
      const issue = (sheet, row, code, type, detail) => run('INSERT INTO import_issues (batch_id, sheet, source_row, empcode, issue_type, detail) VALUES (?,?,?,?,?,?)', [batchId, sheet, row, code, type, detail]);
      const conflict = (role, sheet, row, code, detail) => { counts[role].conflicts++; conflicts.push({ role, module: SHEET_ROLES[role].label, row, empcode: code, detail }); issue(sheet, row, code, 'Workbook differs from stored record', detail + ' - existing record kept'); };
      const fail = (role, sheet, row, code, detail) => { counts[role].failed++; failures.push({ module: SHEET_ROLES[role].label, row, empcode: code, detail }); issue(sheet, row, code, 'Row rejected', detail); };
      const occ = {};
      const nth = (k) => (occ[k] = (occ[k] || 0) + 1);
      const hashOf = (tag, row) => sha(tag + JSON.stringify(row) + '#' + nth(tag + JSON.stringify(row)));

      // ---- Employee Master (DATE OF PROBATION): key = empcode
      const mSheet = found.master, mRows = sheets.master.slice(hdrIdx.master + 1);
      const masterSeen = new Set();
      mRows.forEach((r, i) => {
        if (r.every(blank)) return;
        counts.master.read++;
        const rowNo = firstRow('master') + hdrIdx.master + i + 2;
        const code = cellText(r[0]);
        if (!code) return fail('master', mSheet, rowNo, '', 'empcode is blank');
        const raw = MASTER_COLS.map((c, k) => (k === 0 ? code : (r[k] === undefined ? null : r[k])));
        const existing = query('SELECT * FROM src_employee_master WHERE empcode = ?', [code]);
        const dopRaw = raw[3], serial = toNum(dopRaw);
        let iso = null, placeholder = 0;
        if (serial !== null) { placeholder = serial > 2900000 ? 1 : 0; iso = placeholder ? null : serialToIso(serial); }
        else if (!blank(dopRaw)) { const p = parseMasterDop(dopRaw); if (p.error) issue(mSheet, rowNo, code, 'Invalid DOP', p.error); else { iso = p.iso; placeholder = p.placeholder ? 1 : 0; } }
        if (existing.length || masterSeen.has(code)) {
          const same = existing.some((e) => sameText(e.NAME, raw[1]) && sameValue(e.grade, raw[2]) && sameText(e.Qualification, raw[4]) && sameText(e.Dept, raw[5]) && sameText(e.Dept_category, raw[6]) && sameText(e.cost_type, raw[7]) && (e.dop_iso === iso || (blank(e.dop_iso) && blank(iso))));
          if (same && !masterSeen.has(code)) counts.master.skipped++;
          else if (masterSeen.has(code) && !existing.length) conflict('master', mSheet, rowNo, code, 'employee code appears more than once in this sheet');
          else if (same) counts.master.skipped++;
          else if (updateMaster.has(code) && existing.length) {
            // explicit update rule: only for codes the user ticked in the preview; the old values are written to the import log
            const old = existing[0], cols = MASTER_COLS.slice(1);
            const changed = cols.filter((c, k) => !sameValue(old[c], raw[k + 1])).map((c) => `${c}: ${old[c] ?? 'blank'} -> ${raw[cols.indexOf(c) + 1] ?? 'blank'}`);
            run('UPDATE src_employee_master SET NAME = ?, grade = ?, DOP = ?, Qualification = ?, Dept = ?, Dept_category = ?, cost_type = ?, dop_iso = ?, dop_placeholder = ? WHERE empcode = ?', [...raw.slice(1), iso, placeholder, code]);
            counts.master.updated++;
            issue(mSheet, rowNo, code, 'Employee Master updated from workbook (user-approved)', changed.join('; '));
          } else conflict('master', mSheet, rowNo, code, 'Employee Master already has this employee code with different details');
          return;
        }
        masterSeen.add(code);
        const res = run(`INSERT OR IGNORE INTO src_employee_master (batch_id, source_row, row_hash, ${MASTER_COLS.map(q).join(',')}, dop_iso, dop_placeholder) VALUES (?,?,?,${MASTER_COLS.map(() => '?').join(',')},?,?)`,
          [batchId, rowNo, hashOf('M', r), ...raw, iso, placeholder]);
        if (res.changes) { counts.master.added++; newMasterCodes.push(code); } else counts.master.skipped++;
        if (placeholder) issue(mSheet, rowNo, code, 'DOP placeholder', 'DOP is the placeholder 9/9/9999 (unknown); stored as-is');
        if (blank(r[1])) issue(mSheet, rowNo, code, 'Missing NAME', 'employee name is blank');
      });

      // ---- Salary History (Sheet1): key = EmpCode + Increment_Date (+ occurrence within the sheet)
      const sSheet = found.salary, sRows = sheets.salary.slice(hdrIdx.salary + 1);
      sRows.forEach((r, i) => {
        if (r.every(blank)) return;
        counts.salary.read++;
        const rowNo = firstRow('salary') + hdrIdx.salary + i + 2;
        const vals = SALARY_COLS.map((c, k) => (r[k] === undefined ? null : (c === 'EmpCode' ? cellText(r[k]) : r[k])));
        const code = vals[0], fy = vals[1];
        if (!code) return fail('salary', sSheet, rowNo, '', 'EmpCode is blank');
        if (blank(fy)) return fail('salary', sSheet, rowNo, code, 'Increment_Date (financial year) is blank');
        const k = code + '|' + cellText(fy), n = nth('S|' + k);
        const ex = query('SELECT * FROM src_salary_history WHERE "EmpCode" = ? AND "Increment_Date" = ? ORDER BY id', [code, cellText(fy)])[n - 1];
        if (ex) {
          const diffs = SALARY_COLS.filter((c, j) => !sameValue(ex[c], vals[j]));
          if (diffs.length) conflict('salary', sSheet, rowNo, code, `FY ${fy}: ${diffs.slice(0, 6).join(', ')}${diffs.length > 6 ? ' …' : ''} differ from the stored salary record`);
          else counts.salary.skipped++;
          return;
        }
        const res = run(`INSERT OR IGNORE INTO src_salary_history (batch_id, source_row, row_hash, ${SALARY_COLS.map(q).join(',')}) VALUES (?,?,?,${SALARY_COLS.map(() => '?').join(',')})`, [batchId, rowNo, sha('S|' + k + '|' + n + '|' + JSON.stringify(vals)), ...vals]);
        res.changes ? counts.salary.added++ : counts.salary.skipped++;
        if (!fyOk(fy)) issue(sSheet, rowNo, code, 'Invalid financial-year label', `Increment_Date "${fy}" kept as-is`);
        NUMERIC_SALARY.forEach((c) => { const v = r[SALARY_COLS.indexOf(c)]; if (!blank(v) && toNum(v) === null) issue(sSheet, rowNo, code, 'Invalid salary value', `${c} = "${v}"`); });
        if (blank(r[SALARY_COLS.indexOf('Basic')])) issue(sSheet, rowNo, code, 'Missing Basic', `FY ${fy}: Basic is blank (kept blank, not zero)`);
      });

      // ---- Promotion History: key = empcode + increment_date (+ occurrence)
      const pSheet = found.promotion, pRows = sheets.promotion.slice(hdrIdx.promotion + 1);
      pRows.forEach((r, i) => {
        if (r.every(blank)) return;
        counts.promotion.read++;
        const rowNo = firstRow('promotion') + hdrIdx.promotion + i + 2;
        const code = cellText(r[0]);
        if (!code) return fail('promotion', pSheet, rowNo, '', 'empcode is blank');
        const d = r[1] === null || r[1] === undefined ? null : String(r[1]);
        const grade = r[2] === undefined || r[2] === null ? null : String(r[2]);
        const k = code + '|' + cellText(d), n = nth('P|' + k);
        const ex = query('SELECT * FROM src_promotion_history WHERE empcode = ? AND trim(COALESCE(increment_date, \'\')) = ? ORDER BY id', [code, cellText(d)])[n - 1];
        if (ex) {
          if (sameValue(ex.grade, grade)) counts.promotion.skipped++;
          else conflict('promotion', pSheet, rowNo, code, `${cellText(d) || 'no date'}: grade ${grade ?? 'blank'} differs from stored grade ${ex.grade ?? 'blank'}`);
          return;
        }
        const res = run('INSERT OR IGNORE INTO src_promotion_history (batch_id, source_row, row_hash, empcode, increment_date, grade, is_present, empcode_raw) VALUES (?,?,?,?,?,?,?,?)',
          [batchId, rowNo, sha('P|' + k + '|' + n + '|' + grade), code, d, grade, d !== null && d.trim().toLowerCase() === 'present' ? 1 : 0, r[0] === undefined ? null : String(r[0])]);
        res.changes ? counts.promotion.added++ : counts.promotion.skipped++;
        if (d !== null && d.trim().toLowerCase() !== 'present' && !fyOk(d)) issue(pSheet, rowNo, code, 'Invalid financial-year label', `increment_date "${d}"`);
      });

      // ---- reconciliation (unmatched records are reported, never discarded and never turned into fake employees)
      const masterCodes = new Set(query('SELECT empcode FROM src_employee_master').map((x) => x.empcode));
      query('SELECT DISTINCT "EmpCode" AS c FROM src_salary_history').forEach((x) => { if (!masterCodes.has(x.c)) issue(found.salary, null, x.c, 'Unmatched salary employee', 'EmpCode not found in Employee Master (record kept)'); });
      query('SELECT DISTINCT empcode AS c FROM src_promotion_history').forEach((x) => { if (!masterCodes.has(x.c)) issue(found.promotion, null, x.c, 'Unmatched promotion employee', 'empcode not found in Employee Master (record kept)'); });
      query('SELECT empcode FROM src_employee_master GROUP BY empcode HAVING COUNT(*) > 1').forEach((x) => issue(found.master, null, x.empcode, 'Duplicate employee code', 'appears more than once in Employee Master'));
      run('UPDATE import_batches SET summary_json = ? WHERE id = ?', [JSON.stringify(counts), batchId]);
      const fileCodes = (rows, start) => [...new Set(rows.slice(start).filter((r) => !r.every(blank)).map((r) => cellText(r[0])).filter(Boolean))];
      const fileUnmatched = { salary: fileCodes(sheets.salary, hdrIdx.salary + 1).filter((c) => !masterCodes.has(c)), promotion: fileCodes(sheets.promotion, hdrIdx.promotion + 1).filter((c) => !masterCodes.has(c)) };
      result = { batchId, preview: dryRun, fileUnmatched, sheets: Object.fromEntries(Object.keys(SHEET_ROLES).map((r) => [r, { sheet: found[r], module: SHEET_ROLES[r].label }])), counts, conflicts, failures, reconciliation: reconciliation(), issuesByType: query('SELECT issue_type, COUNT(*) n FROM import_issues WHERE batch_id = ? GROUP BY issue_type ORDER BY n DESC', [batchId]) };
      if (dryRun) { db.exec('ROLLBACK'); result.batchId = null; } else db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
    if (!dryRun) {
      fs.mkdirSync(stored, { recursive: true });
      fs.writeFileSync(storedPath, buf);
      try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Import', 'Workbook', ?)", [`${fileLabel}: Employee Master +${counts.master.added} (updated ${counts.master.updated}), Salary History +${counts.salary.added}, Promotion History +${counts.promotion.added}; duplicates skipped ${counts.master.skipped + counts.salary.skipped + counts.promotion.skipped}, conflicts kept ${counts.master.conflicts + counts.salary.conflicts + counts.promotion.conflicts}, failed ${counts.master.failed + counts.salary.failed + counts.promotion.failed}`]); } catch { /* audit table optional */ }
    }
    return result;
  }

  function reconciliation() {
    const masterCodes = new Set(query('SELECT empcode FROM src_employee_master').map((x) => x.empcode));
    const salCodes = query('SELECT DISTINCT "EmpCode" AS c FROM src_salary_history').map((x) => x.c);
    const proCodes = query('SELECT DISTINCT empcode AS c FROM src_promotion_history').map((x) => x.c);
    const last = one('SELECT id FROM import_batches ORDER BY id DESC LIMIT 1');
    return {
      lastBatchId: last?.id || null,
      masterRecords: one('SELECT COUNT(*) n FROM src_employee_master').n,
      salaryRecords: one('SELECT COUNT(*) n FROM src_salary_history').n,
      promotionRecords: one('SELECT COUNT(*) n FROM src_promotion_history').n,
      salaryEmployees: salCodes.length,
      promotionEmployees: proCodes.length,
      salaryMatched: salCodes.filter((c) => masterCodes.has(c)).length,
      salaryUnmatched: salCodes.filter((c) => !masterCodes.has(c)),
      promotionMatched: proCodes.filter((c) => masterCodes.has(c)).length,
      promotionUnmatched: proCodes.filter((c) => !masterCodes.has(c)),
      masterWithoutSalary: [...masterCodes].filter((c) => !salCodes.includes(c)).length,
      masterDuplicates: query('SELECT empcode, COUNT(*) n FROM src_employee_master GROUP BY empcode HAVING COUNT(*) > 1').map((x) => ({ empcode: x.empcode, records: x.n })),
      issuesByType: query(`SELECT issue_type, COUNT(*) n FROM import_issues WHERE batch_id = (SELECT MAX(id) FROM import_batches) GROUP BY issue_type ORDER BY n DESC`),
      batches: query('SELECT id, file_name, imported_at, summary_json FROM import_batches ORDER BY id DESC LIMIT 10'),
    };
  }

  // ------------------------------------------------------------------ matrix
  /** the matrix used for a financial year = the active APPROVED version from the Dynamic Appraisal Matrix (versioned, approval-controlled). Falls back to the legacy parameter table only if the matrix module is unavailable. */
  function matrixContext(fy) {
    const useFy = fy || (query('SELECT DISTINCT "Increment_Date" v FROM src_salary_history ORDER BY v DESC LIMIT 1')[0] || {}).v || null;
    const m = matrixApi ? matrixApi.activeFor(useFy) : null;
    if (m) {
      return withScaleCheck({
        config: { starting_grade: m.params.starting_grade, starting_increment: m.params.starting_increment, horizontal_decrement: m.params.horizontal_decrement, vertical_decrement: m.params.vertical_decrement, active_range_label: m.ranges[0] ? m.ranges[0].label : null },
        grades: m.grades, ranges: m.ranges, matrix: m,
      }, 'The approved appraisal matrix');
    }
    const config = one('SELECT * FROM appraisal_matrix_config WHERE is_active = 1 ORDER BY id DESC LIMIT 1');
    const grades = [...new Set(query('SELECT grade_value FROM grades WHERE is_active = 1').map((g) => Number(g.grade_value)))].sort((a, b) => b - a);
    const ranges = query('SELECT * FROM performance_ranges WHERE is_active = 1 ORDER BY sequence ASC');
    return withScaleCheck({ config, grades, ranges }, 'The appraisal matrix');
  }
  /** configured performance ranges and grade master (the authoritative scale every matrix is generated from) */
  const configuredRanges = () => query('SELECT label, min_score, max_score FROM performance_ranges WHERE is_active = 1 ORDER BY sequence ASC, id ASC');
  const configuredGrades = () => [...new Set(query('SELECT grade_value FROM grades WHERE is_active = 1').map((g) => Number(g.grade_value)))];
  /**
   * Adds ctx.rangeCheck (coverage of the score ranges this matrix uses) and ctx.configIssues: a configuration problem is reported
   * for the matrix as a whole, never silently passed - an incomplete range set, or a matrix built from ranges / grades that no longer
   * match the configured scale (the matrix must then be regenerated and approved).
   */
  function withScaleCheck(ctx, what, opts = {}) {
    ctx.rangeCheck = scale.validateRanges(ctx.ranges);
    const issues = [];
    if (!ctx.rangeCheck.complete) issues.push(`${what} uses an incomplete performance range configuration: ${ctx.rangeCheck.summary}. Employees whose score falls there cannot be calculated until HR defines the range(s).`);
    const cfgR = configuredRanges(), cfgG = configuredGrades();
    if (ctx.matrix && !scale.sameRanges(ctx.ranges, cfgR)) issues.push(`${what} was built from score ranges that differ from the configured performance ranges (${cfgR.map((r) => r.label).join(', ') || 'none'}): generate and approve a new matrix version.`);
    // the approved matrix stores only the grades at or below its starting grade; a Model Creation matrix stores every grade (cells above the start are empty)
    if (ctx.matrix && !scale.sameGrades(ctx.grades, opts.allGrades ? cfgG : cfgG.filter((g) => !ctx.config || g <= Number(ctx.config.starting_grade) + 1e-9))) issues.push(`${what} was built from a grade list that differs from the configured grade master: generate and approve a new matrix version.`);
    ctx.configIssues = issues;
    return ctx;
  }


  function matrixPercent(ctx, grade, score, startOverride) {
    if (!ctx.config) return { error: 'No active appraisal matrix configuration' };
    // grade and score are matched by scale.js - the same rule as the score import, the configuration screen and every report
    const startIdx = ctx.grades.findIndex((x) => Math.abs(x - Number(ctx.config.starting_grade)) < 1e-9);
    if (startIdx < 0) return { error: `The matrix starting grade ${ctx.config.starting_grade} is not in the configured grade scale`, code: 'CONFIG' };
    const gc = scale.gradeCheck(grade, ctx.grades, ctx.config.starting_grade);
    if (gc.error) return { error: gc.message, code: 'GRADE_' + gc.code };
    const g = gc.value;
    const col = ctx.grades.findIndex((x) => Math.abs(x - g) < 1e-9) - startIdx;
    const band = scale.bandFor(score, ctx.ranges, ctx.rangeCheck);
    if (band.error) return { error: band.message, code: 'SCORE_' + band.code };
    const row = band.index;
    score = band.value;
    if (ctx.matrix) {
      // stored percentage of the approved matrix (edits included); a module-specific start % shifts the whole matrix by the difference
      const cell = ctx.matrix.cells.get(ctx.ranges[row].label + '|' + g.toFixed(1));
      if (cell === undefined) return { error: `The approved matrix has no percentage for grade ${g.toFixed(1)} at ${ctx.ranges[row].label}` };
      const shift = startOverride === null || startOverride === undefined ? 0 : startOverride - Number(ctx.matrix.params.starting_increment);
      return { pct: Math.max(0, Math.round((cell + shift) * 10000) / 10000), col, row, range: ctx.ranges[row].label, matrixVersion: ctx.matrix.version, score };
    }
    const start = startOverride === null || startOverride === undefined ? Number(ctx.config.starting_increment) : startOverride;
    const pct = start - col * Number(ctx.config.horizontal_decrement) - row * Number(ctx.config.vertical_decrement);
    return { pct: Math.max(0, Math.round(pct * 10000) / 10000), col, row, range: ctx.ranges[row].label, score };
  }

  /** when the matrix value does not change from one score range to another (Score Difference 0), the calculation does not depend on the appraisal score */
  function scoreIndependent(ctx, grade) {
    if (!ctx.matrix) return null;
    const g = toNum(grade);
    const keys = g === null ? [...ctx.matrix.cells.values()] : ctx.ranges.map((r) => ctx.matrix.cells.get(r.label + '|' + g.toFixed(1)));
    if (!keys.length || keys.some((v) => v === undefined || v !== keys[0])) return null; // without a grade this requires one single value in the whole matrix
    return { pct: keys[0], range: 'Same value in every score range (score not required)', row: null, col: null, score: null };
  }

  /**
   * ONE rule, used by the engine and by the validator: the appraisal score is not used when the module's matrix has the
   * same value in every score range for the employee's grade (MATRIX_START modules shift the matrix, so they always use it).
   */
  const scoreNotUsed = (mod, ctx, grade) => (mod && mod.percent_mode === 'MATRIX_START' ? null : scoreIndependent(ctx, grade));

  // ------------------------------------------------------------------ simulation
  function distinctValues() {
    const fys = query('SELECT DISTINCT "Increment_Date" AS v FROM src_salary_history ORDER BY v DESC').map((x) => x.v);
    return {
      financialYears: fys,
      departments: query('SELECT DISTINCT Dept v FROM src_employee_master WHERE Dept IS NOT NULL ORDER BY v').map((x) => x.v),
      grades: query('SELECT DISTINCT grade v FROM src_employee_master WHERE grade IS NOT NULL ORDER BY v').map((x) => x.v),
      costTypes: query('SELECT DISTINCT cost_type v FROM src_employee_master WHERE cost_type IS NOT NULL ORDER BY v').map((x) => x.v),
    };
  }

  function computeModule(mod, emp, ctx, settings, fstat, finfo) {
    const out = { moduleId: mod.id, name: mod.name, type: mod.increment_type, basis: mod.basis, status: 'OK', note: '' };
    const comp = COMPONENTS[mod.basis];
    if (!comp) return { ...out, status: 'PENDING', note: `Unknown basis ${mod.basis}` };
    if (mod.increment_type === 'PERCENT' && mod.percent_mode === 'MATRIX_START' && mod.increment_value === null) return { ...out, status: 'NOT_CONFIGURED', note: 'Module value not set' };
    if (mod.increment_type === 'FIXED' && (mod.increment_value === null || mod.increment_value === undefined)) return { ...out, status: 'NOT_CONFIGURED', note: 'Fixed amount not set' };
    const cur = emp.cur[mod.basis];
    if (cur === null || cur === undefined) return { ...out, status: 'PENDING', note: `${comp.label} is blank in the salary record` };
    if (mod.increment_type === 'FIXED' && !mod.fixed_from_matrix && toNum(mod.increment_value) === null) return { ...out, status: 'NOT_CONFIGURED', note: 'Fixed amount is not a number' };

    let pct = null;
    let inc;
    if (mod.increment_type === 'PERCENT') {
      const m = scoreNotUsed(mod, ctx, emp.grade) || matrixPercent(ctx, emp.grade, emp.score, mod.percent_mode === 'MATRIX_START' ? Number(mod.increment_value) : null);
      if (m.error) return { ...out, status: 'PENDING', note: m.error, code: m.code };
      pct = m.pct;
      out.matrixSel = { range: m.range, row: m.row, col: m.col, value: m.pct, score: m.score };
      if (toNum(pct) === null || pct < 0 || pct > 100) return { ...out, status: 'PENDING', note: `The matrix percentage ${m.pct} is not a valid percentage` };
      inc = roundAmt((cur * pct) / 100, settings.rounding.value);
    } else if (mod.fixed_from_matrix) {
      // Model Creation FIXED module: the rupee amount is the matrix cell for this employee's score range and grade (never a percentage)
      const m = scoreNotUsed(mod, ctx, emp.grade) || matrixPercent(ctx, emp.grade, emp.score, null);
      if (m.error) return { ...out, status: 'PENDING', note: m.error, code: m.code };
      out.matrixSel = { range: m.range, row: m.row, col: m.col, value: m.pct, score: m.score };
      inc = roundAmt(Number(m.pct), settings.rounding.value);
    } else {
      inc = roundAmt(Number(mod.increment_value), settings.rounding.value);
    }
    const adj = emp.adjust && emp.adjust[mod.id] ? emp.adjust[mod.id][emp.code] : undefined;
    if (adj !== undefined && adj !== null) {
      if (toNum(adj) === null) return { ...out, status: 'PENDING', note: `The manual increment "${adj}" is not a number` };
      out.adjusted = true; out.originalIncrement = inc; inc = money.round2(toNum(adj)); if (mod.increment_type === 'PERCENT' && cur) pct = money.roundHalfUp((inc / cur) * 100, 4);
    }
    if (toNum(inc) === null) return { ...out, status: 'PENDING', note: 'The increment amount could not be calculated (not a finite number)' };
    const proposedBasis = money.add(cur, inc);
    // salary period: CTC1/CTC2/CTC3 are ANNUAL, every other basis is MONTHLY - converted exactly once here
    const monthlyInc = comp.unit === 'ANNUAL' ? inc / 12 : inc;
    out.pct = pct; out.increment = inc; out.monthlyIncrement = money.round2(monthlyInc);
    out.annualIncrement = comp.unit === 'ANNUAL' ? inc : money.round2(inc * 12);
    out.currentBasisValue = cur; out.proposedBasisValue = proposedBasis;

    const target = (key, settingKey) => {
      if (mod.basis === key) return { v: proposedBasis };
      const method = settings[settingKey].value;
      const base = emp.cur[key];
      if (base === null || base === undefined) return { v: null, why: `${key} blank in salary record` };
      if (method === 'DELTA') return { v: money.round2(base + monthlyInc) };
      if (method === 'PROPORTIONAL') return { v: cur ? money.round2(base * (proposedBasis / cur)) : null, why: cur ? null : 'Current basis value is zero' };
      return { v: null, why: 'Rule pending HR approval' };
    };

    // Selected business rule: when the increment basis is any CTC measure, apply its
    // monthly-equivalent increment to Basic, then recalculate Gross from the confirmed
    // company formula (Basic + DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA).
    const ctcBasedBasis = ['CTC', 'CTC1', 'CTC2', 'CTC3'].includes(mod.basis);
    const ctcRevision = ctcBasedBasis ? calc.applyCtcIncrementToBasic(emp.comp, monthlyInc) : null;
    const b = ctcBasedBasis
      ? { v: ctcRevision.Basic, why: ctcRevision.reason }
      : target('BASIC', 'basic_method');
    const g = ctcBasedBasis
      ? { v: ctcRevision.Gross, why: ctcRevision.reason }
      : (mod.basis !== 'GROSS' && settings.gross_method.value === 'GROSS_COMPONENTS'
        ? (() => { const result = calc.grossFromComponents(emp.comp, b.v); return { v: result.value, why: result.reason }; })()
        : target('GROSS', 'gross_method'));
    const cLegacy = target('CTC', 'ctc_method');
    const cfg = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v.value]));
    const grossUsesConfirmedComponents = ctcBasedBasis || settings.gross_method.value === 'GROSS_COMPONENTS';
    const st = calc.computeStructure({
      cur: emp.comp,
      revised: {
        Basic: b.v ?? null,
        Gross: g.v ?? null,
        CTCLegacy: cLegacy.v ?? null,
        basicDeps: ctcBasedBasis ? ['BASIC'] : (mod.basis !== 'BASIC' ? ['BASIC'] : []),
        grossDeps: grossUsesConfirmedComponents ? [] : (mod.basis !== 'GROSS' ? ['GROSS'] : []),
      },
      cfg, ok: (c) => (grossUsesConfirmedComponents && c === 'GROSS') || !fstat || fOk(fstat[c]),
      info: (c) => (grossUsesConfirmedComponents && c === 'GROSS')
        ? { status: 'Confirmed definition', prospective: false }
        : ((finfo && finfo[c]) || { status: !fstat || fOk(fstat[c]) ? 'Approved' : 'Pending HR Approval', prospective: false }),
    });
    out.basic = st.values.Basic ?? null; out.gross = st.values.Gross ?? null; out.ctc = st.values.CTC ?? null;
    out.ctc1 = st.values.CTC1 ?? null; out.ctc2 = st.values.CTC2 ?? null; out.ctc3 = st.values.CTC3 ?? null;
    out.pendingNote = ['Basic', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'].filter((k) => st.pending[k]).map((k) => k + ': ' + st.pending[k]).join('; ');
    out.detail = {
      values: st.values, pending: st.pending, unapproved: st.unapproved, status: st.status, warnings: st.warnings, increment: inc, incrementPctEff: cur ? money.roundHalfUp((inc / cur) * 100, 4) : null,
      diffs: { Basic: calc.diff(st.values.Basic, emp.comp.Basic), Gross: calc.diff(st.values.Gross, emp.comp.Gross), CTC: calc.diff(st.values.CTC, emp.comp.CTC), CTC1: calc.diff(st.values.CTC1, emp.comp.CTC1), CTC2: calc.diff(st.values.CTC2, emp.comp.CTC2), CTC3: calc.diff(st.values.CTC3, emp.comp.CTC3) },
    };
    return out;
  }

  // ------------------------------------------------------------------ employee-level validation (one classification for every screen)
  // Every employee gets exactly ONE status (the most fundamental problem first) and the list of ALL problems found, each with its exact reason.
  // Nothing is skipped and no validation error is suppressed: a row is "Successfully Calculated" only when every component was calculated.
  const STATUS = {
    SUCCESS: 'Successfully Calculated', INVALID_EMPLOYEE: 'Invalid Employee Data', MISSING_SALARY_COMPONENTS: 'Missing Salary Components',
    MISSING_GRADE_CONFIG: 'Missing Grade Configuration', INVALID_SCORE: 'Invalid Performance Score', MISSING_CTC_FORMULA: 'Missing CTC Formula Configuration',
  };
  const STATUS_ORDER = ['INVALID_EMPLOYEE', 'MISSING_SALARY_COMPONENTS', 'MISSING_GRADE_CONFIG', 'INVALID_SCORE', 'MISSING_CTC_FORMULA'];
  const CODE_RE = /^[A-Za-z0-9_.-]+$/;
  const COMP_NAME = { Basic: 'Basic', Gross: 'Gross', PF: 'PF', ESI: 'ESI', Bonus: 'Bonus', CTC: 'Monthly CTC', CTC1: 'Annual CTC1', CTC2: 'Annual CTC2', CTC3: 'Annual CTC3' };
  /** does this module need the matrix (grade and, unless the matrix is the same for every score, the appraisal score)? */
  const usesMatrix = (mod) => mod && (mod.increment_type === 'PERCENT' || !!mod.fixed_from_matrix);
  /**
   * @param emp   simulate() row (before cleanup): code, inMaster, hasSalary, grade, score, comp, dupSalary
   * @param mod   engine module;  ctx: matrix context;  x: computeModule() output (or undefined when no salary record)
   * @returns {{status, statusLabel, issues:{type,label,message}[], provisional:string[]}}
   */
  function classifyEmployee(emp, mod, ctx, x, fy) {
    const issues = [];
    const add = (type, message) => issues.push({ type, label: STATUS[type], message });
    // 1. employee identity and record
    if (!emp.code || !String(emp.code).trim()) add('INVALID_EMPLOYEE', 'Employee code is blank');
    else if (!CODE_RE.test(String(emp.code).trim())) add('INVALID_EMPLOYEE', `Employee code "${emp.code}" contains invalid characters`);
    if (!emp.inMaster) add('INVALID_EMPLOYEE', `Employee code ${emp.code} is not in the Employee Master (no grade, department or cost type)`);
    if (!emp.hasSalary) add('INVALID_EMPLOYEE', `No salary record for financial year ${fy || '(none)'}`);
    if (emp.dupSalary) add('INVALID_EMPLOYEE', `${emp.dupSalary} salary records exist for financial year ${fy}; only one is allowed per employee and year`);
    // 2. salary components of the record (blank is never treated as zero)
    if (emp.hasSalary) {
      const basisCol = mod && COMPONENTS[mod.basis] ? COMPONENTS[mod.basis].col : null;
      const extra = basisCol && !calc.REQUIRED_COMPONENTS.includes(basisCol) ? [basisCol === 'Basic + DA' ? 'BasicDA' : basisCol] : [];
      const v = calc.validateSalaryRecord(emp.comp, extra);
      if (v.missing.length) add('MISSING_SALARY_COMPONENTS', `Missing in the ${fy} salary record: ${v.missing.map((k) => (k === 'BasicDA' ? 'Basic + DA' : k)).join(', ')}`);
      v.inconsistent.forEach((m) => add('INVALID_EMPLOYEE', 'Imported salary record is inconsistent: ' + m));
    }
    // 3 + 4. grade and appraisal score - only when the module takes its value from the matrix
    if (usesMatrix(mod) && emp.inMaster && ctx && ctx.config) {
      const gc = scale.gradeCheck(emp.grade, ctx.grades, ctx.config.starting_grade);
      if (gc.error) add('MISSING_GRADE_CONFIG', gc.message);
      const independent = !gc.error && scoreNotUsed(mod, ctx, emp.grade);
      const b = scale.bandFor(emp.score, ctx.ranges, ctx.rangeCheck);
      if (!independent) { if (b.error) add('INVALID_SCORE', b.message); }
      else if (b.error && (b.code === 'NOT_NUMERIC' || b.code === 'OUT_OF_SCALE')) add('INVALID_SCORE', b.message + ' (the score is not used by this module, but the stored value is invalid)');
    }
    // 5. module and formula configuration
    if (x && x.status === 'NOT_CONFIGURED') add('MISSING_CTC_FORMULA', `Module configuration incomplete: ${x.note}`);
    const provisional = [];
    if (x && x.status === 'OK' && x.detail) {
      const st = x.detail.status || {};
      const blocked = ['Basic', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'].filter((k) => st[k] && st[k].state !== 'CALCULATED');
      const roots = blocked.filter((k) => st[k].state !== 'DEPENDENCY' && st[k].state !== 'DATA_MISSING');
      const dataMissing = blocked.filter((k) => st[k].state === 'DATA_MISSING');
      if (dataMissing.length && !issues.some((i) => i.type === 'MISSING_SALARY_COMPONENTS')) add('MISSING_SALARY_COMPONENTS', dataMissing.map((k) => `${COMP_NAME[k]}: ${st[k].reason}`).join('; '));
      if (roots.length) {
        const deps = blocked.filter((k) => st[k].state === 'DEPENDENCY');
        add('MISSING_CTC_FORMULA', roots.map((k) => `${COMP_NAME[k]}: ${st[k].reason}`).join('; ') + (deps.length ? ` - therefore ${deps.map((k) => COMP_NAME[k]).join(', ')} cannot be calculated` : ''));
      }
      Object.entries(x.detail.unapproved || {}).forEach(([k, comps]) => { if (st[k] && st[k].state === 'CALCULATED') provisional.push(`${COMP_NAME[k] || k} (${[...new Set(comps)].join(', ')} not HR-approved)`); });
    }
    if (x && x.status !== 'OK' && x.status !== 'NOT_CONFIGURED' && !issues.length) { // never pass a failed row silently
      const c = String(x.code || '');
      add(c.startsWith('SCORE_') ? 'INVALID_SCORE' : c.startsWith('GRADE_') ? 'MISSING_GRADE_CONFIG' : 'INVALID_EMPLOYEE', x.note || 'The increment could not be calculated');
    }
    if (!x && emp.hasSalary && !issues.length) add('INVALID_EMPLOYEE', 'The employee was not evaluated by the engine');
    const first = STATUS_ORDER.find((t) => issues.some((i) => i.type === t));
    const status = first || 'SUCCESS';
    return { status, statusLabel: STATUS[status], issues, provisional, reason: issues.map((i) => i.message).join(' | ') || null };
  }

  function simulate(f = {}) {
    const settings = getSettings();
    const modules = f.modulesOverride || query('SELECT * FROM sim_modules WHERE is_active = 1 ORDER BY id'); // override: Salary Simulation - Calculation Results (Model Creation modules)
    const lists = distinctValues();
    const fy = f.fy || lists.financialYears[0] || null;
    const ctx = f.ctxOverride || matrixContext(fy);
    const ver = verSnapshot();
    const fsAll = Object.fromEntries(Object.keys(FORMULA).map((c) => [c, formulaState(c, ver)]));
    const fstat = Object.fromEntries(Object.entries(fsAll).map(([c, f]) => [c, f.status]));
    const finfo = Object.fromEntries(Object.entries(fsAll).map(([c, f]) => [c, { status: f.status, prospective: f.prospective }]));
    // every employee attribute (grade, score, department, salary record ...) comes from the common data layer (employeedata.js)
    const people = empData.load(fy);
    let rows = [];
    // employees whose master data needs correction are EXCLUDED from the calculation dataset (rule-based, see employeedata.js):
    // they are listed with the reason and are never part of any calculation, status count or total
    const excluded = [];
    for (const [code, p] of people) {
      if (!p.hasSalary && !f.all) continue;
      if (p.exclusion) { excluded.push({ code, name: p.name, department: p.department, grade: p.grade, score: p.score, reason: p.exclusion.reason }); continue; }
      const m = p.master, s = p.salary;
      const cur = {};
      for (const [k, c] of Object.entries(COMPONENTS)) cur[k] = s ? toNum(s[c.col]) : null;
      const emp = {
        code, name: p.name, inMaster: p.inMaster, isTest: p.isTest,
        grade: p.grade, dop: p.dop,
        department: p.department, deptCategory: p.deptCategory, costType: p.costType, qualification: p.qualification,
        score: p.score, rank: p.rank, active: p.active,
        hasSalary: p.hasSalary, cur, comp: s ? compOf(s) : null,
        current: s ? { basic: cur.BASIC, da: cur.DA, hra: cur.HRA, gross: cur.GROSS, ctc: cur.CTC, ctc1: cur.CTC1, ctc2: cur.CTC2, ctc3: cur.CTC3, ctcOthers: toNum(s.CTCOthers) } : null,
        salaryRow: s, dupSalary: p.dupSalary,
      };
      const flags = [];
      if (!m) flags.push('Not in Employee Master');
      if (m && String(m.batch_name || '').startsWith('TEST')) flags.push('Grade is an unconfirmed TEST value');
      if (m && (blank(m.Dept) || blank(m.cost_type) || blank(m.Qualification))) flags.push('Dept / qualification / cost type not provided');
      if (!s) flags.push(`No salary record for ${fy}`);
      else if (cur.BASIC === null) flags.push('Basic is blank');
      if (s && emp.score === null) flags.push('No appraisal score');
      emp.adjust = f.adjust || null;
      emp.validation = flags.length ? flags.join('; ') : 'Valid';
      emp.modules = s ? modules.map((mod) => computeModule(mod, emp, ctx, settings, fstat, finfo)) : modules.map((mod) => ({ moduleId: mod.id, name: mod.name, status: 'PENDING', note: 'No salary record' }));
      emp.modules.forEach((x, i) => { x.validation = classifyEmployee(emp, modules[i], ctx, s ? x : undefined, fy); });
      rows.push(emp);
    }
    // filters (applied to the population before totals)
    const qs = (f.q || '').toLowerCase().trim();
    const codeSet = Array.isArray(f.codes) ? new Set(f.codes.map(String)) : null;
    rows = rows.filter((r) => (!codeSet || codeSet.has(String(r.code))) && (!f.dept || r.department === f.dept) && (!f.grade || String(r.grade) === String(f.grade)) && (!f.cost || r.costType === f.cost)
      && (!qs || String(r.code).toLowerCase().includes(qs) || String(r.name || '').toLowerCase().includes(qs)));
    rows.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));

    // totals over the SAME rows shown in the table
    const sum = (arr) => money.sum(arr); // whole paise: a total always equals the sum of the rows shown
    const withSal = rows.filter((r) => r.hasSalary);
    const cov = (vals) => ({ total: money.sum(vals.filter((v) => v !== null && v !== undefined)), n: vals.filter((v) => v !== null && v !== undefined).length });
    const current = { basic: cov(withSal.map((r) => r.current.basic)), gross: cov(withSal.map((r) => r.current.gross)), ctc: cov(withSal.map((r) => r.current.ctc)), ctc1: cov(withSal.map((r) => r.comp.CTC1)), ctc2: cov(withSal.map((r) => r.comp.CTC2)), ctc3: cov(withSal.map((r) => r.comp.CTC3)) };
    const moduleTotals = modules.map((mod, i) => {
      const ms = withSal.map((r) => r.modules[i]);
      const ok = ms.filter((x) => x.status === 'OK');
      const incMonthly = sum(ok.map((x) => x.monthlyIncrement));
      const basisCur = sum(ok.map((x) => x.currentBasisValue));
      const configured = mod.increment_type === 'PERCENT' ? (mod.percent_mode === 'MATRIX' || (mod.increment_value !== null && mod.increment_value !== undefined)) : (mod.increment_value !== null && mod.increment_value !== undefined);
      const t = {
        moduleId: mod.id, name: mod.name, type: mod.increment_type, value: mod.increment_value, basis: mod.basis, percentMode: mod.percent_mode,
        configured, computedEmployees: ok.length, totalEmployees: ms.length,
        basic: cov(ms.map((x) => x.basic ?? null)), gross: cov(ms.map((x) => x.gross ?? null)), ctc: cov(ms.map((x) => x.ctc ?? null)), ctc1: cov(ms.map((x) => x.ctc1 ?? null)), ctc2: cov(ms.map((x) => x.ctc2 ?? null)), ctc3: cov(ms.map((x) => x.ctc3 ?? null)),
        incrementMonthly: ok.length ? incMonthly : null,
        incrementPct: ok.length && basisCur > 0 ? Math.round(((sum(ok.map((x) => x.currentBasisValue + x.increment)) - basisCur) / basisCur) * 10000) / 100 : null,
        additionalAnnual: ok.length ? sum(ok.map((x) => x.annualIncrement)) : null,
        // CTC increase vs current, only over rows where both are known
        ctcPct: null,
      };
      const both = ms.map((x, k) => [x.ctc ?? null, withSal[k].current.ctc]).filter(([a, b]) => a !== null && b !== null);
      if (both.length) { const a = sum(both.map((x) => x[0])), b = sum(both.map((x) => x[1])); t.ctcPct = b > 0 ? Math.round(((a - b) / b) * 10000) / 100 : null; t.ctcCoveredCurrent = Math.round(b * 100) / 100; t.ctcCoveredProposed = Math.round(a * 100) / 100; }
      for (const k of ['ctc1', 'ctc2', 'ctc3']) {
        const pairs = ms.map((x, q) => [x[k] ?? null, withSal[q].comp[k.toUpperCase()]]).filter(([a, b2]) => a !== null && b2 !== null && b2 !== undefined);
        if (pairs.length) { const a2 = sum(pairs.map((x) => x[0])), b2 = sum(pairs.map((x) => x[1])); t[k + 'Pct'] = b2 > 0 ? Math.round(((a2 - b2) / b2) * 10000) / 100 : null; t[k + 'CoveredCurrent'] = Math.round(b2 * 100) / 100; t[k + 'CoveredProposed'] = Math.round(a2 * 100) / 100; } else { t[k + 'Pct'] = null; }
      }
      t.provisional = ms.some((x) => x.status === 'OK' && x.detail && Object.keys(x.detail.unapproved).length > 0);
      return t;
    });
    rows.forEach((r) => { delete r.salaryRow; delete r.adjust; delete r.dupSalary; });
    const validationByModule = modules.map((mod, i) => {
      const counts = Object.fromEntries(Object.values(STATUS).map((l) => [l, 0]));
      rows.forEach((r) => { counts[r.modules[i].validation.statusLabel]++; });
      return { moduleId: mod.id, name: mod.name, employees: rows.length, counts };
    });
    return {
      fy, filters: { dept: f.dept || '', grade: f.grade || '', cost: f.cost || '', q: f.q || '', all: !!f.all },
      matrix: ctx.matrix ? { versionId: ctx.matrix.id, version: ctx.matrix.version, financialYear: ctx.matrix.financialYear, status: ctx.matrix.status } : null,
      lists, modules: modules.map((m) => ({ ...m })), settings: Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v.value])),
      kpi: { employees: rows.length, withSalary: withSal.length, inMaster: [...people.values()].filter((p) => p.inMaster).length, current, moduleTotals },
      totals: { current, modules: moduleTotals }, rows,
      validationSummary: {
        unmatched: rows.filter((r) => !r.inMaster).length, noSalary: rows.filter((r) => !r.hasSalary).length,
        pendingByModule: modules.map((mod, i) => ({ moduleId: mod.id, reasons: Object.entries(withSal.map((r) => r.modules[i]).filter((x) => x.status !== 'OK').reduce((a, x) => { const k = `${x.status}: ${x.note}`; a[k] = (a[k] || 0) + 1; return a; }, {})).map(([reason, n]) => ({ reason, n })) })),
      },
      rulesForHr: RULES_FOR_HR,
      formulas: Object.keys(FORMULA).map((c) => { const f = fsAll[c]; return { component: c, label: f.label, method: f.method, rate: f.rate, status: f.status, stage: f.stage, stageLabel: f.stageLabel, verification: f.verification, prospective: f.prospective, decisionNeeded: f.decisionNeeded }; }),
      componentStatus: componentStatus(modules, withSal),
      moduleChecks: modules.map((mod) => moduleCheck(mod, ctx)),
      validationByModule, configIssues: ctx.configIssues || [], rangeCoverage: ctx.rangeCheck ? { complete: ctx.rangeCheck.complete, summary: ctx.rangeCheck.summary, gaps: ctx.rangeCheck.gaps } : null,
      excluded: excluded.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true })),
    };
  }

  const STATUS_KEYS = [['Basic', 'Basic'], ['Gross', 'Gross'], ['PF', 'PF'], ['ESI', 'ESI'], ['Bonus', 'Bonus'], ['CTC', 'Monthly CTC'], ['CTC1', 'Annual CTC1'], ['CTC2', 'Annual CTC2'], ['CTC3', 'Annual CTC3']];
  /** per module and component: how many employees are calculated, otherwise the specific state, reason and dependency chain */
  function componentStatus(modules, withSal) {
    return modules.map((mod, i) => {
      const okRows = withSal.map((e) => e.modules[i]).filter((m) => m && m.status === 'OK' && m.detail && m.detail.status);
      return {
        moduleId: mod.id, name: mod.name, employees: withSal.length, calculable: okRows.length,
        components: STATUS_KEYS.map(([k, name]) => {
          const sts = okRows.map((m) => m.detail.status[k]).filter(Boolean);
          const bad = sts.find((x) => x.state !== 'CALCULATED');
          const first = bad || sts[0] || null;
          return { key: k, name, total: sts.length, calculated: sts.filter((x) => x.state === 'CALCULATED').length, state: first ? first.state : 'NOT_EVALUATED', label: first ? first.label : 'No employee could be evaluated', reason: bad ? bad.reason : null, chain: bad ? bad.chain || null : null, blockedBy: bad ? bad.blockedBy : [] };
        }),
      };
    });
  }
  /** an incomplete module configuration is reported, never silently passed */
  function moduleCheck(mod, ctx) {
    const issues = [];
    if (!COMPONENTS[mod.basis]) issues.push('Unknown salary basis "' + mod.basis + '"');
    if (!['PERCENT', 'FIXED'].includes(mod.increment_type)) issues.push('Increment type must be PERCENT or FIXED');
    if (mod.increment_type === 'FIXED' && (mod.increment_value === null || mod.increment_value === undefined)) issues.push('Fixed increment amount is not set');
    if (mod.increment_type === 'PERCENT') {
      if (mod.percent_mode === 'MATRIX_START' && (mod.increment_value === null || mod.increment_value === undefined)) issues.push('Matrix starting percentage is not set');
      if (!ctx.config || !ctx.grades.length || !ctx.ranges.length) issues.push('Appraisal matrix is incomplete (needs an active matrix configuration, grades and performance ranges)');
    }
    if (usesMatrix(mod)) (ctx.configIssues || []).forEach((m) => issues.push(m));
    return { moduleId: mod.id, name: mod.name, type: mod.increment_type, complete: !issues.length, issues };
  }

  // ------------------------------------------------------------------ export (new salary-structure layout)
  const mval = (m, k) => {
    if (!m || m.status === 'NOT_CONFIGURED') return 'Not configured';
    if (m.status !== 'OK') return 'Pending: ' + (m.note || '');
    const v = m.detail ? m.detail.values[k] : null;
    return v === null || v === undefined ? ((m.detail && m.detail.pending[k]) || calc.PENDING) : v;
  };
  const mdiff = (m, k) => (m && m.status === 'OK' && m.detail && m.detail.diffs[k] && m.detail.diffs[k].amount !== null ? m.detail.diffs[k].amount : (m && m.status === 'OK' ? calc.PENDING : 'Pending'));
  const mincPct = (m) => (m && m.status === 'OK' && m.detail ? (m.pct !== null && m.pct !== undefined ? m.pct : m.detail.incrementPctEff) : null);
  const basisNote = (m) => (!m || m.status !== 'OK' || !m.detail ? '' : (Object.keys(m.detail.unapproved).length ? 'Provisional - uses formula(s) not HR-approved: ' + [...new Set(Object.values(m.detail.unapproved).flat())].join(', ') : 'Formulas HR-approved / confirmed'));
  const CUR_COLS = [['Basic', 'Basic'], ['DA', 'DA'], ['BasicDA', 'Basic + DA'], ['HRA', 'HRA'], ['Edn', 'Education Allowance'], ['Medi', 'Medical Allowance'], ['Conv', 'Conveyance'], ['Wash', 'Washing Allowance'], ['Spl', 'Special Allowance'], ['PDA', 'PDA'], ['Gross', 'Gross Salary'], ['PF', 'PF'], ['ESI', 'ESI'], ['Bonus', 'Bonus'], ['CTC', 'Monthly CTC'], ['CTC1', 'Annual CTC1'], ['CTC2', 'Annual CTC2'], ['CTC3', 'Annual CTC3']];
  function impactRows(r) {
    const T = r.totals, C = T.current;
    const tv = (c) => (c && c.n ? c.total : calc.PENDING);
    return [
      ['Particulars', 'Current', ...r.modules.map((m) => m.name)],
      ['Total Basic (monthly)', tv(C.basic), ...T.modules.map((m) => tv(m.basic))],
      ['Total Gross (monthly)', tv(C.gross), ...T.modules.map((m) => tv(m.gross))],
      ['Total Monthly CTC', tv(C.ctc), ...T.modules.map((m) => tv(m.ctc))],
      ['Total Annual CTC1', tv(C.ctc1), ...T.modules.map((m) => tv(m.ctc1))],
      ['Total Annual CTC2', tv(C.ctc2), ...T.modules.map((m) => tv(m.ctc2))],
      ['Total Annual CTC3', tv(C.ctc3), ...T.modules.map((m) => tv(m.ctc3))],
      ['Increment Cost (monthly)', '—', ...T.modules.map((m) => m.incrementMonthly ?? 'Pending')],
      ['Increment Cost (annual)', '—', ...T.modules.map((m) => m.additionalAnnual ?? 'Pending')],
      ['Percentage Increase (Basic)', '—', ...T.modules.map((m) => m.incrementPct ?? 'Pending')],
      ['Percentage Increase (CTC1)', '—', ...T.modules.map((m) => m.ctc1Pct ?? calc.PENDING)],
    ];
  }
  function exportXlsx(f) {
    const r = simulate(f);
    const cur = (e, k) => (e.comp && e.comp[k] !== null && e.comp[k] !== undefined ? e.comp[k] : 'Not available');
    const h = ['Emp Code', 'Employee Name', 'Department', 'Grade', 'Validation', 'Current Basic', 'Current Gross', 'Current Monthly CTC', 'Current Annual CTC1', 'Current Annual CTC2', 'Current Annual CTC3'];
    r.modules.forEach((m) => { const n = m.name; h.push(`${n} Increment %`, `${n} Increment Amount`, `${n} Revised Basic`, `${n} Revised Gross`, `${n} Revised Monthly CTC`, `${n} Revised Annual CTC1`, `${n} Revised Annual CTC2`, `${n} Revised Annual CTC3`, `${n} Change in CTC1`, `${n} Change in CTC2`, `${n} Change in CTC3`, `${n} Formula basis`); });
    const data = [h];
    r.rows.forEach((e) => {
      const line = [e.code, e.name, e.department ?? 'Not Available', e.grade ?? 'Not Available', e.validation, cur(e, 'Basic'), cur(e, 'Gross'), cur(e, 'CTC'), cur(e, 'CTC1'), cur(e, 'CTC2'), cur(e, 'CTC3')];
      e.modules.forEach((m) => {
        const inc = m && m.status === 'OK' ? m.increment : (m && m.status === 'NOT_CONFIGURED' ? 'Not configured' : 'Pending');
        const ip = mincPct(m);
        line.push(ip === null ? 'Pending' : ip, inc, mval(m, 'Basic'), mval(m, 'Gross'), mval(m, 'CTC'), mval(m, 'CTC1'), mval(m, 'CTC2'), mval(m, 'CTC3'), mdiff(m, 'CTC1'), mdiff(m, 'CTC2'), mdiff(m, 'CTC3'), basisNote(m));
      });
      data.push(line);
    });
    const T = r.totals, tv = (c) => (c && c.n ? c.total : calc.PENDING);
    const tot = ['TOTAL', `${r.rows.filter((x) => x.hasSalary).length} employees`, '', '', '', tv(T.current.basic), tv(T.current.gross), tv(T.current.ctc), tv(T.current.ctc1), tv(T.current.ctc2), tv(T.current.ctc3)];
    T.modules.forEach((m) => tot.push('', m.incrementMonthly ?? 'Pending', tv(m.basic), tv(m.gross), tv(m.ctc), tv(m.ctc1), tv(m.ctc2), tv(m.ctc3), '', '', '', 'Totals cover only employees with a calculated value'));
    data.push(tot);
    const curSheet = [['Emp Code', 'Employee Name', 'Department', 'Grade', 'Financial Year', ...CUR_COLS.map((c) => c[1])]];
    r.rows.forEach((e) => curSheet.push([e.code, e.name, e.department ?? 'Not Available', e.grade ?? 'Not Available', r.fy, ...CUR_COLS.map((c) => cur(e, c[0]))]));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), 'Employee-wise Simulation');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(impactRows(r)), 'Increment Impact Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(curSheet), 'Current Salary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Component', 'Method', 'Status'], ...(r.formulas || []).map((x) => [x.label, x.method, x.status])]), 'Formula Status');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  const inr = (v) => (v === null || v === undefined ? '—' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function reportHtml(f) {
    const r = simulate(f);
    const cell = (m, k) => { const v = mval(m, k); return typeof v === 'number' ? inr(v) + (m.detail && m.detail.unapproved[k] ? '<sup>P</sup>' : '') : `<span class="pend" title="${esc(v)}">Pending</span>`; };
    const cu = (e, k) => (e.comp && e.comp[k] !== null && e.comp[k] !== undefined ? inr(e.comp[k]) : '<span class="pend">n/a</span>');
    const head2 = r.modules.map((m, i) => `<th colspan="7" class="m${i + 1}">${esc(m.name)} <small>(${m.increment_type === 'PERCENT' ? 'percentage' : 'fixed amount'})</small></th>`).join('');
    const head3 = r.modules.map((_, i) => ['Inc %', 'Inc Amt', 'Basic', 'Gross', 'CTC1', 'CTC2', 'CTC3'].map((x) => `<th class="m${i + 1}">${x}</th>`).join('')).join('');
    const body = r.rows.map((e) => `<tr><td>${esc(e.code)}</td><td>${esc(e.name)}</td><td>${esc(e.department ?? 'n/a')}</td><td>${esc(e.grade ?? 'n/a')}</td>${['Basic', 'Gross', 'CTC', 'CTC1', 'CTC2', 'CTC3'].map((k) => `<td>${cu(e, k)}</td>`).join('')}${e.modules.map((m) => { const ip = mincPct(m); return `<td>${ip === null ? '<span class="pend">—</span>' : Number(ip).toFixed(2) + '%'}</td><td>${m.status === 'OK' ? inr(m.increment) : '<span class="pend">—</span>'}</td>` + ['Basic', 'Gross', 'CTC1', 'CTC2', 'CTC3'].map((k) => `<td>${cell(m, k)}</td>`).join(''); }).join('')}</tr>`).join('');
    const imp = impactRows(r);
    const impHtml = imp.map((row, i) => `<tr>${row.map((c, j) => (i === 0 ? `<th${j > 1 ? ` class="m${j - 1}"` : ''}>${esc(c)}</th>` : `<td${j === 0 ? ' style="text-align:left"' : ''}>${typeof c === 'number' ? (/Percentage/.test(row[0]) ? Number(c).toFixed(2) + '%' : inr(c)) : `<span class="pend">${esc(c)}</span>`}</td>`)).join('')}</tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>TVS Salary Simulation ${esc(r.fy)}</title><style>
body{font-family:Segoe UI,Arial,sans-serif;color:#16415F;margin:24px;background:#fff}h1{font-size:20px;color:#0076BC;margin:0}small{color:#4F6F86}
table{border-collapse:collapse;width:100%;font-size:9px;margin:14px 0}th,td{border:1px solid #C9DCEA;padding:3px 5px;text-align:right}th{background:#E6F2FA}td:nth-child(1),td:nth-child(2),td:nth-child(3){text-align:left}
.m1{background:#D5F0EC}.m2{background:#FDE9D3}.m3{background:#E7DDF7}.m4{background:#FBDDE8}.pend{color:#9A6A00}.bar{display:flex;gap:12px;align-items:center;margin-bottom:8px}.bar img{height:34px}
@media print{.noprint{display:none}@page{size:A3 landscape}}</style></head><body>
<div class="bar"><img src="/tvs-logo.png" alt="TVS"><div><h1>Employee Salary Simulation</h1><small>TVS Sensing Solutions · Financial Year ${esc(r.fy)} · ${r.rows.length} employees · Generated ${new Date().toLocaleString('en-IN')}</small></div></div>
<button class="noprint" onclick="window.print()" style="padding:6px 14px;background:#0076BC;color:#fff;border:0;border-radius:6px">Print / Save as PDF</button>
<table><thead><tr><th rowspan="2">Emp Code</th><th rowspan="2">Name</th><th rowspan="2">Dept</th><th rowspan="2">Grade</th><th colspan="6">Current Salary (monthly Basic / Gross / CTC · annual CTC1-3)</th>${head2}</tr><tr><th>Basic</th><th>Gross</th><th>CTC</th><th>CTC1</th><th>CTC2</th><th>CTC3</th>${head3}</tr></thead><tbody>${body}</tbody></table>
<h3>Increment Impact Summary</h3><table><tbody>${impHtml}</tbody></table>
<small>Pending = Pending Formula Configuration (no value is invented). P = value uses a formula that is not yet HR-approved. CTC1-3 are annual; Basic, Gross and Monthly CTC are monthly.</small></body></html>`;
  }


  // ------------------------------------------------------------------ CSV import (salary history source: emp_ctc.csv)
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', inQ = false;
    const t = text.replace(/^﻿/, '');
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (inQ) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += ch; }
      else if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur.replace(/\r$/, '')); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }
  const csvTyped = (col, raw) => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null; // blank stays missing, never 0
    if (NUMERIC_SALARY.includes(col)) { const n = toNum(raw); return n === null ? String(raw) : n; }
    return String(raw);
  };
  // ------------------------------------------------------------------ appraisal scores: a separate, company-supplied source (never derived from rank or grade)
  if (!query('PRAGMA table_info(src_salary_history)').some((c) => c.name === 'appraisal_score')) db.exec('ALTER TABLE src_salary_history ADD COLUMN appraisal_score REAL');
  // ------------------------------------------------------------------ Performance Score Upload (one importer for every caller)
  // Accepted headers (case / spacing ignored): the original  EmpCode, Increment_Date, Appraisal_Score  and the upload template
  // Employee Code, Employee Name, Financial Year, Appraisal Score. Employees are matched on Employee Code + Financial Year only;
  // the name is informational (a different name is a warning, never a match). Rank is never read or written here.
  db.exec(`CREATE TABLE IF NOT EXISTS score_upload_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT, fy TEXT, file_name TEXT, file_type TEXT, mode TEXT NOT NULL DEFAULT 'NEW',
    total_n INTEGER NOT NULL DEFAULT 0, imported_n INTEGER NOT NULL DEFAULT 0, added_n INTEGER NOT NULL DEFAULT 0, updated_n INTEGER NOT NULL DEFAULT 0,
    unchanged_n INTEGER NOT NULL DEFAULT 0, rejected_n INTEGER NOT NULL DEFAULT 0, uploaded_by_id INTEGER, uploaded_by TEXT, reason TEXT,
    status TEXT NOT NULL, rejected_json TEXT, warnings_json TEXT, uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS score_upload_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER NOT NULL REFERENCES score_upload_batches(id), empcode TEXT NOT NULL, fy TEXT NOT NULL,
    old_score REAL, new_score REAL NOT NULL, action TEXT NOT NULL, salary_record_id INTEGER, changed_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE INDEX IF NOT EXISTS idx_score_changes_batch ON score_upload_changes(batch_id);`);
  const SCORE_HEAD = { code: ['empcode', 'employeecode', 'code'], fy: ['incrementdate', 'financialyear', 'fy'], score: ['appraisalscore', 'score'], name: ['empname', 'employeename', 'name'] };
  const SCORE_ISSUE = { MISSING: 'Missing score', INVALID: 'Invalid score', DUPLICATE: 'Duplicate record', UNKNOWN: 'Unknown employee', NO_SALARY: 'No salary record for the financial year', FY: 'Financial year mismatch', EXISTS: 'Score already stored', INCOMPLETE: 'Incomplete row' };
  const batchLabel = (id) => 'SU-' + String(id).padStart(6, '0');
  /** rows of the first sheet of an uploaded file: CSV text, or an Excel workbook (base64) */
  function scoreRowsOf(input) {
    if (input.xlsx) {
      const wb = XLSX.read(Buffer.from(String(input.xlsx), 'base64'), { type: 'buffer', raw: false });
      if (!wb.SheetNames.length) throw new Error('The workbook has no sheets');
      return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }).map((r) => r.map((c) => String(c ?? ''))).filter((r) => r.some((c) => c.trim() !== ''));
    }
    return parseCsv(String(input.csv ?? '').replace(/^﻿/, ''));
  }
  /** Preview unless opts.apply. A stored score is replaced only with opts.update (an authorised correction - see authoriseScoreCorrection).
   *  opts: { apply, update, fy (selected financial year), userId, uploadedBy, reason, fileType } */
  function importScores(rows, fileName, opts = {}) {
    if (!rows.length) throw new Error('The file is empty');
    const hdr = rows[0].map((h) => String(h).trim().toLowerCase().replace(/[^a-z]/g, ''));
    const col = Object.fromEntries(Object.entries(SCORE_HEAD).map(([k, names]) => [k, hdr.findIndex((h) => names.includes(h))]));
    if (col.code < 0 || col.fy < 0 || col.score < 0) throw new Error('The header must contain Employee Code, Financial Year and Appraisal Score (the download template has the exact columns; the original EmpCode, Increment_Date, Appraisal_Score header is also accepted)');
    // every score is validated by scale.js against the configured performance ranges - the same rule the calculation uses.
    // A score outside the performance scale is rejected. A score inside the scale that no range covers is a CONFIGURATION gap:
    // the score is stored unchanged (it is the company's value) and reported, and the calculation shows the exact reason until HR defines the range.
    const cov = scale.validateRanges(query('SELECT label, min_score, max_score FROM performance_ranges WHERE is_active = 1 ORDER BY sequence ASC, id ASC'));
    if (!cov.scale) throw new Error('No performance ranges are configured - HR must configure the performance score ranges before scores can be imported');
    const selFy = String(opts.fy || '').trim();
    const masters = new Map(query('SELECT empcode, NAME, Dept, grade FROM src_employee_master').map((m) => [String(m.empcode).trim(), m]));
    const salaryCodes = new Set(query('SELECT DISTINCT "EmpCode" c FROM src_salary_history').map((r) => String(r.c).trim()));
    const out = { preview: !opts.apply, fy: selFy || null, read: 0, valid: 0, unchanged: 0, duplicates: 0, rejected: [], warnings: [], items: [], scale: cov.scale, rangeCoverage: { complete: cov.complete, summary: cov.summary, gaps: cov.gaps } };
    const cand = [];
    rows.slice(1).forEach((r, i) => {
      if (r.every((x) => String(x).trim() === '')) return;
      out.read++;
      const row = i + 2, code = String(r[col.code] ?? '').trim(), fy = String(r[col.fy] ?? '').trim(), raw = String(r[col.score] ?? '').trim(), fileName_ = col.name >= 0 ? String(r[col.name] ?? '').trim() : '';
      const name = (masters.get(code) || {}).NAME ?? (fileName_ || null);
      const reject = (issue, reason) => out.rejected.push({ row, empcode: code, name, financialYear: fy, value: raw, issue, reason });
      if (!code || !fy) return reject(SCORE_ISSUE.INCOMPLETE, 'Employee Code and Financial Year are required');
      if (selFy && fy !== selFy) return reject(SCORE_ISSUE.FY, `Financial year ${fy} does not match the selected financial year ${selFy}`);
      if (raw === '') return reject(SCORE_ISSUE.MISSING, 'Appraisal score is blank');
      const v = Number(raw);
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(v)) return reject(SCORE_ISSUE.INVALID, `Appraisal score "${raw}" is not a number`);
      const band = scale.bandFor(v, null, cov);
      if (band.error && band.code !== 'UNCOVERED') return reject(SCORE_ISSUE.INVALID, band.message);
      if (!masters.has(code) && !salaryCodes.has(code)) return reject(SCORE_ISSUE.UNKNOWN, `Employee code ${code} is not in the Employee Master or the salary records (not assigned to anyone else)`);
      const recs = query('SELECT id, appraisal_score FROM src_salary_history WHERE "EmpCode" = ? AND "Increment_Date" = ?', [code, fy]);
      if (!recs.length) return reject(SCORE_ISSUE.NO_SALARY, `Employee ${code} has no salary record for financial year ${fy}`);
      if (band.error) out.warnings.push({ row, empcode: code, financialYear: fy, value: raw, reason: band.message });
      if (fileName_ && masters.has(code) && String(masters.get(code).NAME ?? '').trim().toLowerCase() !== fileName_.toLowerCase()) out.warnings.push({ row, empcode: code, financialYear: fy, value: raw, reason: `Name in the file "${fileName_}" differs from the Employee Master "${masters.get(code).NAME}" - matched on Employee Code` });
      cand.push({ row, code, name, fy, raw, v, recs });
      return null;
    });
    // duplicates (same employee + financial year more than once): identical repeats keep the first row; different scores are
    // ambiguous, so every row of that employee is rejected - the file must say which score is right.
    const byKey = new Map(); cand.forEach((c) => { const k = c.code + '|' + c.fy; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(c); });
    const updates = [];
    for (const list of byKey.values()) {
      const values = [...new Set(list.map((c) => c.v))];
      const keep = values.length === 1 ? [list[0]] : [];
      list.forEach((c) => {
        if (keep.includes(c)) return;
        out.duplicates++;
        out.rejected.push({ row: c.row, empcode: c.code, name: c.name, financialYear: c.fy, value: c.raw, issue: SCORE_ISSUE.DUPLICATE, reason: values.length === 1 ? `Repeated employee and financial year in this file (first occurrence on row ${list[0].row} is used)` : `Employee ${c.code} appears ${list.length} times for ${c.fy} with different scores (${values.join(' / ')}) - keep one row` });
      });
      keep.forEach((c) => {
        const stored = c.recs.find((x) => x.appraisal_score !== null && x.appraisal_score !== undefined);
        const old = stored ? Number(stored.appraisal_score) : null;
        if (c.recs.every((x) => x.appraisal_score !== null && Number(x.appraisal_score) === c.v)) { out.unchanged++; out.items.push({ row: c.row, empcode: c.code, name: c.name, financialYear: c.fy, score: c.v, oldScore: old, action: 'UNCHANGED' }); return; }
        if (old !== null && !opts.update) { out.rejected.push({ row: c.row, empcode: c.code, name: c.name, financialYear: c.fy, value: c.raw, issue: SCORE_ISSUE.EXISTS, reason: `A different score (${old}) is already stored; an authorised correction is required to replace it`, oldScore: old }); return; }
        out.valid++; out.items.push({ row: c.row, empcode: c.code, name: c.name, financialYear: c.fy, score: c.v, oldScore: old, action: old === null ? 'ADD' : 'UPDATE' });
        c.recs.forEach((x) => updates.push({ id: x.id, code: c.code, fy: c.fy, v: c.v, old: x.appraisal_score === null || x.appraisal_score === undefined ? null : Number(x.appraisal_score) }));
      });
    }
    out.rejected.sort((a, b) => a.row - b.row); out.items.sort((a, b) => a.row - b.row);
    // display only: the Employee Master department and grade of each previewed employee (blank when the code is unknown)
    [...out.items, ...out.rejected].forEach((x) => { const m = masters.get(String(x.empcode || '').trim()); x.dept = m ? m.Dept ?? null : null; x.grade = m ? m.grade ?? null : null; });
    const n = (issue) => out.rejected.filter((x) => x.issue === issue).length;
    out.counts = {
      total: out.read, valid: out.valid, toAdd: out.items.filter((x) => x.action === 'ADD').length, toUpdate: out.items.filter((x) => x.action === 'UPDATE').length, unchanged: out.unchanged,
      rejected: out.rejected.length, duplicate: n(SCORE_ISSUE.DUPLICATE), invalid: n(SCORE_ISSUE.INVALID), missing: n(SCORE_ISSUE.MISSING), unknown: n(SCORE_ISSUE.UNKNOWN),
      noSalary: n(SCORE_ISSUE.NO_SALARY), fyMismatch: n(SCORE_ISSUE.FY), alreadyStored: n(SCORE_ISSUE.EXISTS), incomplete: n(SCORE_ISSUE.INCOMPLETE),
    };
    if (!opts.apply) return out;
    // ---- confirmed: one transaction - scores, change log, upload history, audit
    const user = opts.userId ? one('SELECT id, full_name FROM users WHERE id = ? AND status = 1', [Number(opts.userId)]) : null;
    const by = user ? user.full_name : (String(opts.uploadedBy || '').trim() || 'Not recorded');
    const status = !out.valid ? (out.rejected.length ? 'Rejected – nothing imported' : 'No changes') : out.rejected.length ? 'Imported with rejections' : 'Imported';
    db.exec('BEGIN');
    try {
      const batchId = Number(run(`INSERT INTO score_upload_batches (fy, file_name, file_type, mode, total_n, imported_n, added_n, updated_n, unchanged_n, rejected_n, uploaded_by_id, uploaded_by, reason, status, rejected_json, warnings_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [selFy || [...new Set(cand.map((c) => c.fy))].join(', ') || null, fileName || 'scores.csv', opts.fileType || 'CSV', opts.update ? 'CORRECTION' : 'NEW', out.read, out.valid, out.counts.toAdd, out.counts.toUpdate, out.unchanged, out.rejected.length,
        user ? user.id : null, by, opts.update ? String(opts.reason || '').trim() || null : null, status, JSON.stringify(out.rejected), JSON.stringify(out.warnings)]).lastInsertRowid);
      const st = db.prepare('UPDATE src_salary_history SET appraisal_score = ? WHERE id = ?');
      const log = db.prepare('INSERT INTO score_upload_changes (batch_id, empcode, fy, old_score, new_score, action, salary_record_id) VALUES (?,?,?,?,?,?,?)');
      updates.forEach((x) => { st.run(x.v, x.id); log.run(batchId, x.code, x.fy, x.old, x.v, x.old === null ? 'ADD' : 'UPDATE', x.id); });
      run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Import', 'Appraisal scores', ?)", [user ? user.id : null,
        `${batchLabel(batchId)} ${fileName || 'scores.csv'}${selFy ? ' (FY ' + selFy + ')' : ''} by ${by}: ${out.counts.toAdd} score(s) added, ${out.counts.toUpdate} corrected, ${out.unchanged} unchanged, ${out.rejected.length} rejected${opts.update ? '. Correction reason: ' + String(opts.reason || '').trim() : ''}`]);
      db.exec('COMMIT');
      out.batchId = batchId; out.batch = batchLabel(batchId); out.status = status; out.uploadedBy = by;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return out;
  }
  /** the original CSV entry point (Salary Simulation's missing-score upload and the tests) */
  function importScoresCsv(text, fileName, opts = {}) {
    const rows = parseCsv(String(text).replace(/^﻿/, ''));
    if (!rows.length) throw new Error('CSV is empty');
    return importScores(rows, fileName, opts);
  }
  /** replacing a stored score is a correction: only an active user in an HR approver role, with a reason */
  function authoriseScoreCorrection(userId, reason) {
    const ap = authorisedApprovers();
    const u = ap.users.find((x) => x.id === Number(userId));
    if (!u) throw new Error(`Replacing a stored appraisal score is an authorised correction: choose a user in an approver role (${ap.roles.join(', ')})`);
    if (String(reason || '').trim().length < 5) throw new Error('A correction reason (at least 5 characters) is required');
    return u;
  }
  function scoreTemplate(fy, format) {
    if (!fy) throw new Error('Select a financial year');
    const recs = query('SELECT DISTINCT "EmpCode" c, "EmpName" n FROM src_salary_history WHERE "Increment_Date" = ?', [fy]);
    if (!recs.length) throw new Error(`No salary records for financial year ${fy}`);
    const masters = new Map(query('SELECT empcode, NAME FROM src_employee_master').map((m) => [String(m.empcode), m.NAME]));
    const seen = new Set();
    const rows = recs.filter((r) => !seen.has(String(r.c)) && seen.add(String(r.c))).map((r) => [String(r.c), masters.get(String(r.c)) ?? r.n ?? '', fy, ''])
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    const head = ['Employee Code', 'Employee Name', 'Financial Year', 'Appraisal Score'];
    if (format === 'xlsx') {
      const ws = XLSX.utils.aoa_to_sheet([head, ...rows]); ws['!cols'] = [{ wch: 14 }, { wch: 28 }, { wch: 14 }, { wch: 16 }];
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Appraisal Scores');
      return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    }
    const cell = (v) => (/[",\r\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    return '﻿' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }
  function scoreHistory(fy) {
    const rows = query(`SELECT id, fy, file_name, file_type, mode, total_n, imported_n, added_n, updated_n, unchanged_n, rejected_n, uploaded_by, reason, status, uploaded_at FROM score_upload_batches ${fy ? 'WHERE fy = ?' : ''} ORDER BY id DESC`, fy ? [fy] : []);
    return { rows: rows.map((r) => ({ ...r, batch: batchLabel(r.id) })), financialYears: distinctValues().financialYears };
  }
  function scoreBatch(id) {
    const b = one('SELECT * FROM score_upload_batches WHERE id = ?', [Number(id)]);
    if (!b) throw new Error('Upload batch not found');
    return { ...b, batch: batchLabel(b.id), rejected: JSON.parse(b.rejected_json || '[]'), warnings: JSON.parse(b.warnings_json || '[]'), rejected_json: undefined, warnings_json: undefined,
      changes: query('SELECT c.empcode, m.NAME name, c.fy, c.old_score, c.new_score, c.action, c.changed_at FROM score_upload_changes c LEFT JOIN src_employee_master m ON m.empcode = c.empcode WHERE c.batch_id = ? ORDER BY c.id', [b.id]) };
  }
  function importSalaryCsv(text, fileName) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('CSV is empty');
    const hdr = rows[0].map((h) => h.trim());
    const bad = SALARY_COLS.filter((c, i) => hdr[i] !== c);
    if (bad.length || hdr.length !== SALARY_COLS.length) throw new Error('CSV header differs from the approved 34-column mapping: ' + (bad.join(', ') || 'column count ' + hdr.length));
    const stored = IMPORTS_DIR;
    fs.mkdirSync(stored, { recursive: true });
    const storedPath = path.join(stored, Date.now() + '_' + (fileName || 'emp_ctc.csv').replace(/[^\w.\-]/g, '_'));
    fs.writeFileSync(storedPath, text);
    const batchId = Number(run('INSERT INTO import_batches (file_name, stored_path, file_hash) VALUES (?, ?, ?)', [fileName || 'emp_ctc.csv', storedPath, sha(text)]).lastInsertRowid);
    const issue = (row, code, type, detail) => run('INSERT INTO import_issues (batch_id, sheet, source_row, empcode, issue_type, detail) VALUES (?,?,?,?,?,?)', [batchId, 'emp_ctc.csv', row, code, type, detail]);
    const result = { read: 0, added: 0, identical: 0, differing: 0 };
    const occ = {};
    db.exec('BEGIN');
    try {
      rows.slice(1).forEach((r, i) => {
        result.read++;
        const vals = SALARY_COLS.map((c, j) => (c === 'EmpCode' ? String(r[j] ?? '').trim() : csvTyped(c, r[j])));
        const code = vals[0], fy = vals[1];
        const k = code + '|' + fy; occ[k] = (occ[k] || 0) + 1;
        const existing = query('SELECT * FROM src_salary_history WHERE "EmpCode" = ? AND "Increment_Date" = ? ORDER BY id', [code, fy])[occ[k] - 1];
        if (existing) {
          const diffs = SALARY_COLS.filter((c, j) => {
            const a = existing[c], b = vals[j];
            if (blank(a) && blank(b)) return false;
            if (blank(a) !== blank(b)) return true;
            const na = toNum(a), nb = toNum(b);
            return na !== null && nb !== null ? Math.abs(na - nb) > 1e-6 * Math.max(1, Math.abs(na)) : String(a).trim() !== String(b).trim();
          });
          if (diffs.length) { result.differing++; issue(i + 2, code, 'CSV differs from stored record', 'FY ' + fy + ': ' + diffs.join(', ') + ' (stored record kept)'); }
          else result.identical++;
          return;
        }
        run('INSERT INTO src_salary_history (batch_id, source_row, row_hash, ' + SALARY_COLS.map(q).join(',') + ') VALUES (?,?,?,' + SALARY_COLS.map(() => '?').join(',') + ')', [batchId, i + 2, sha('CSV|' + k + '|' + occ[k]), ...vals]);
        result.added++;
        if (!fyOk(fy)) issue(i + 2, code, 'Invalid financial-year label', 'Increment_Date "' + fy + '" kept as-is');
      });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    run('UPDATE import_batches SET summary_json = ? WHERE id = ?', [JSON.stringify({ salaryCsv: result }), batchId]);
    return { batchId, csv: result, validation: salaryValidation() };
  }

  // ------------------------------------------------------------------ Employee Master CSV import (preview -> confirm)
  // Same approved column mapping as the workbook "DATE OR PROBATION" sheet: empcode, NAME, grade, DOP, Qualification, Dept, Dept_category, cost_type.
  // Existing employee records are never overwritten; identical re-imports are skipped.
  const MASTER_MANDATORY = ['empcode', 'NAME'];
  function parseMasterDop(raw) {
    const s = String(raw ?? '').trim().replace(/^(\d{4}-\d{1,2}-\d{1,2})[ T]00:00(:00)?$/, '$1'); // a midnight time part carries no information
    if (!s) return { blankValue: true };
    let y, m, d, mt;
    if ((mt = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }          // DD-MM-YYYY (day first)
    else if ((mt = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }    // YYYY-MM-DD
    else if (/^\d{4,6}(\.\d+)?$/.test(s) && Number(s) > 1000 && Number(s) < 100000) { const iso = serialToIso(Number(s)); if (!iso) return { error: `DOP "${s}" is not a valid date serial` }; return { iso, serial: Math.floor(Number(s)) }; }
    else return { error: `DOP "${s}" is not a recognised date (use DD-MM-YYYY, YYYY-MM-DD or an Excel date number)` };
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return { error: `DOP "${s}" is not a real calendar date` };
    if (y === 9999) return { iso: null, serial: Math.round(dt.getTime() / 86400000) + 25569, placeholder: true };
    if (y < 1900 || y > 2100) return { error: `DOP "${s}" has an implausible year` };
    return { iso: dt.toISOString().slice(0, 10), serial: Math.round(dt.getTime() / 86400000) + 25569 };
  }
  function analyseMasterCsv(text, fileName) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('The CSV file is empty.');
    const hdr = rows[0].map((h) => h.trim());
    const missing = MASTER_COLS.filter((c) => !hdr.includes(c));
    const extra = hdr.filter((h) => !MASTER_COLS.includes(h));
    if (missing.length || extra.length) throw new Error('CSV header does not match the Employee Master mapping (' + MASTER_COLS.join(', ') + '). ' + (missing.length ? 'Missing: ' + missing.join(', ') + '. ' : '') + (extra.length ? 'Unexpected: ' + extra.join(', ') + '.' : ''));
    if (new Set(hdr).size !== hdr.length) throw new Error('CSV header has a repeated column name.');
    const idx = Object.fromEntries(MASTER_COLS.map((c) => [c, hdr.indexOf(c)]));
    const existing = new Map(query('SELECT * FROM src_employee_master ORDER BY id').map((m) => [String(m.empcode).trim(), m]));
    const canon = (col) => { const mp = new Map(); query(`SELECT DISTINCT ${q(col)} v FROM src_employee_master WHERE ${q(col)} IS NOT NULL`).forEach((r) => { const k = String(r.v).trim().toLowerCase(); if (k && !mp.has(k)) mp.set(k, String(r.v).trim()); }); return mp; };
    const canonMaps = { Dept: canon('Dept'), Dept_category: canon('Dept_category'), cost_type: canon('cost_type') };
    const gradeScale = (() => { try { return matrixContext().grades; } catch { return []; } })();
    const seen = new Map();
    const out = rows.slice(1).map((r, i) => {
      const line = i + 2;
      const v = {}; MASTER_COLS.forEach((c) => { const raw = r[idx[c]]; v[c] = raw === undefined ? '' : String(raw).trim(); });
      const errors = [], warnings = [];
      if (r.length > hdr.length && r.slice(hdr.length).some((x) => String(x).trim() !== '')) errors.push(`row has ${r.length} values but the header has ${hdr.length} columns`);
      MASTER_MANDATORY.forEach((c) => { if (!v[c]) errors.push(`${c} is required`); });
      if (v.empcode && !/^[A-Za-z0-9_.-]+$/.test(v.empcode)) errors.push(`empcode "${v.empcode}" contains invalid characters`);
      if (v.empcode) { if (seen.has(v.empcode)) errors.push(`duplicate empcode - also on row ${seen.get(v.empcode)} of this file`); else seen.set(v.empcode, line); }
      let g = null;
      if (v.grade) { g = toNum(v.grade); if (g === null) errors.push(`grade "${v.grade}" is not numeric`); else if (gradeScale.length) { const gc = scale.gradeCheck(g, gradeScale); if (gc.error) warnings.push(gc.message + ' - stored as supplied; matrix modules cannot calculate this employee until it is resolved'); } }
      else warnings.push('grade is blank - percentage modules will stay pending for this employee');
      const dop = parseMasterDop(v.DOP);
      if (dop.error) errors.push(dop.error); else if (dop.blankValue) warnings.push('DOP is blank'); else if (dop.placeholder) warnings.push('DOP is the placeholder 9999 (unknown date); stored as-is');
      ['Qualification', 'Dept', 'Dept_category', 'cost_type'].forEach((c) => { if (!v[c]) warnings.push(`${c} is blank (kept blank, not guessed)`); });
      ['Dept', 'Dept_category', 'cost_type'].forEach((c) => { const k = v[c].toLowerCase(); const cv = canonMaps[c].get(k); if (v[c] && cv && cv !== v[c]) { warnings.push(`${c} "${v[c]}" stored as existing value "${cv}" (same text, different capitalisation)`); v[c] = cv; } });
      const ex = v.empcode ? existing.get(v.empcode) : null;
      let status = errors.length ? 'invalid' : 'new';
      if (ex && !errors.length) {
        const same = String(ex.NAME ?? '').trim() === v.NAME && String(ex.grade ?? '').trim() === v.grade && String(ex.Qualification ?? '').trim() === v.Qualification && String(ex.Dept ?? '').trim() === v.Dept && String(ex.Dept_category ?? '').trim() === v.Dept_category && String(ex.cost_type ?? '').trim() === v.cost_type && ((dop.blankValue && blank(ex.DOP)) || (!dop.blankValue && !dop.error && ex.dop_iso === dop.iso));
        status = same ? 'identical' : 'conflict';
        if (!same) warnings.push('an Employee Master record with this code already exists with different values - the existing record is kept (never overwritten)');
      }
      return { line, ...v, dopIso: dop.iso ?? null, dopSerial: dop.serial ?? null, dopPlaceholder: !!dop.placeholder, status, errors, warnings };
    }).filter((r) => MASTER_COLS.some((c) => r[c]) || r.errors.length);
    const count = (s) => out.filter((r) => r.status === s).length;
    return {
      kind: 'EMPLOYEE_MASTER_CSV', fileName: fileName || 'employee_master.csv', total: out.length,
      counts: { new: count('new'), identical: count('identical'), conflict: count('conflict'), invalid: count('invalid') }, rows: out,
    };
  }
  function importMasterCsv(text, fileName) {
    const a = analyseMasterCsv(text, fileName);
    const todo = a.rows.filter((r) => r.status === 'new');
    const stored = IMPORTS_DIR;
    fs.mkdirSync(stored, { recursive: true });
    const storedPath = path.join(stored, Date.now() + '_' + (fileName || 'employee_master.csv').replace(/[^\w.\-]/g, '_'));
    fs.writeFileSync(storedPath, text);
    let batchId = null;
    db.exec('BEGIN');
    try {
      batchId = Number(run('INSERT INTO import_batches (file_name, stored_path, file_hash) VALUES (?, ?, ?)', [fileName || 'employee_master.csv', storedPath, sha(text)]).lastInsertRowid);
      todo.forEach((r) => {
        run(`INSERT INTO src_employee_master (batch_id, source_row, row_hash, ${MASTER_COLS.map(q).join(',')}, dop_iso, dop_placeholder) VALUES (?,?,?,${MASTER_COLS.map(() => '?').join(',')},?,?)`,
          [batchId, r.line, sha('MCSV|' + r.empcode + '|' + JSON.stringify(MASTER_COLS.map((c) => r[c]))), ...MASTER_COLS.map((c) => (c === 'DOP' ? (r.dopSerial ?? null) : (r[c] === '' ? null : r[c]))), r.dopIso, r.dopPlaceholder ? 1 : 0]);
      });
      const issue = (row, code, type, detail) => run('INSERT INTO import_issues (batch_id, sheet, source_row, empcode, issue_type, detail) VALUES (?,?,?,?,?,?)', [batchId, fileName || 'employee_master.csv', row, code, type, detail]);
      a.rows.forEach((r) => {
        r.errors.forEach((e) => issue(r.line, r.empcode, 'Master CSV row rejected', e));
        if (r.status === 'conflict') issue(r.line, r.empcode, 'Master CSV differs from stored record', 'existing record kept');
        if (r.status === 'new') r.warnings.forEach((w) => issue(r.line, r.empcode, 'Master CSV warning', w));
      });
      run('UPDATE import_batches SET summary_json = ? WHERE id = ?', [JSON.stringify({ masterCsv: { read: a.total, ...a.counts, added: todo.length } }), batchId]);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); try { fs.unlinkSync(storedPath); } catch { /* ignore */ } throw e; }
    try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Import', 'Employee Master CSV', ?)", [`${fileName || 'employee_master.csv'}: ${todo.length} new employee(s) added, ${a.counts.identical} identical skipped, ${a.counts.conflict} existing kept, ${a.counts.invalid} rejected`]); } catch { /* audit table optional */ }
    return { batchId, added: todo.map((r) => r.empcode), counts: { ...a.counts, read: a.total, added: todo.length }, rejected: a.rows.filter((r) => r.status === 'invalid').map((r) => ({ line: r.line, empcode: r.empcode, errors: r.errors })), reconciliation: reconciliation() };
  }

  // ------------------------------------------------------------------ Promotion History CSV import (preview -> confirm)
  // Columns: empcode, increment_date, grade. Key = empcode + increment_date. Stored records are never overwritten.
  function analysePromotionCsv(text, fileName) {
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('The CSV file is empty.');
    const hdr = rows[0].map((h) => h.trim());
    const missing = PROMO_COLS.filter((c) => !hdr.includes(c)), extra = hdr.filter((h) => !PROMO_COLS.includes(h));
    if (missing.length || extra.length || new Set(hdr).size !== hdr.length) throw new Error('CSV header does not match the Promotion History mapping (' + PROMO_COLS.join(', ') + '). ' + (missing.length ? 'Missing: ' + missing.join(', ') + '. ' : '') + (extra.length ? 'Unexpected: ' + extra.join(', ') + '.' : ''));
    const idx = Object.fromEntries(PROMO_COLS.map((c) => [c, hdr.indexOf(c)]));
    const masterCodes = new Set(query('SELECT empcode FROM src_employee_master').map((x) => String(x.empcode).trim()));
    const occ = {};
    const out = rows.slice(1).map((r, i) => {
      const v = {}; PROMO_COLS.forEach((c) => { v[c] = r[idx[c]] === undefined ? '' : String(r[idx[c]]).trim(); });
      const errors = [], warnings = [];
      if (!v.empcode) errors.push('empcode is required');
      if (!v.increment_date) errors.push('increment_date is required');
      else if (!fyOk(v.increment_date) && v.increment_date.toLowerCase() !== 'present') errors.push('increment_date "' + v.increment_date + '" is not a financial year like 2024-25 (or Present)');
      if (v.grade && toNum(v.grade) === null) errors.push('grade "' + v.grade + '" is not numeric'); else if (!v.grade) warnings.push('grade is blank');
      if (v.empcode && !masterCodes.has(v.empcode)) warnings.push('employee code is not in the Employee Master (record is kept and reported as unmatched)');
      let status = errors.length ? 'invalid' : 'new', n = 0;
      if (!errors.length) {
        const k = v.empcode + '|' + v.increment_date; n = occ[k] = (occ[k] || 0) + 1;
        const ex = query("SELECT * FROM src_promotion_history WHERE empcode = ? AND trim(COALESCE(increment_date, '')) = ? ORDER BY id", [v.empcode, v.increment_date])[n - 1];
        if (ex) { const same = sameValue(ex.grade, v.grade); status = same ? 'identical' : 'conflict'; if (!same) warnings.push('a record for this employee and year already exists with grade ' + (ex.grade ?? 'blank') + ' - the stored record is kept'); }
      }
      return { line: i + 2, ...v, status, occurrence: n, errors, warnings };
    }).filter((r) => PROMO_COLS.some((c) => r[c]) || r.errors.length);
    const count = (st) => out.filter((r) => r.status === st).length;
    return { kind: 'PROMOTION_CSV', fileName: fileName || 'promotion_history.csv', total: out.length, counts: { new: count('new'), identical: count('identical'), conflict: count('conflict'), invalid: count('invalid') }, rows: out };
  }
  function importPromotionCsv(text, fileName) {
    const a = analysePromotionCsv(text, fileName);
    const todo = a.rows.filter((r) => r.status === 'new');
    const stored = IMPORTS_DIR;
    fs.mkdirSync(stored, { recursive: true });
    const storedPath = path.join(stored, Date.now() + '_' + (fileName || 'promotion_history.csv').replace(/[^\w.\-]/g, '_'));
    fs.writeFileSync(storedPath, text);
    let batchId = null;
    db.exec('BEGIN');
    try {
      batchId = Number(run('INSERT INTO import_batches (file_name, stored_path, file_hash) VALUES (?, ?, ?)', [fileName || 'promotion_history.csv', storedPath, sha(text)]).lastInsertRowid);
      todo.forEach((r) => run('INSERT INTO src_promotion_history (batch_id, source_row, row_hash, empcode, increment_date, grade, is_present, empcode_raw) VALUES (?,?,?,?,?,?,?,?)',
        [batchId, r.line, sha('PCSV|' + r.empcode + '|' + r.increment_date + '|' + r.occurrence + '|' + r.grade), r.empcode, r.increment_date, r.grade === '' ? null : r.grade, r.increment_date.toLowerCase() === 'present' ? 1 : 0, r.empcode]));
      const issue = (row, code, type, detail) => run('INSERT INTO import_issues (batch_id, sheet, source_row, empcode, issue_type, detail) VALUES (?,?,?,?,?,?)', [batchId, fileName || 'promotion_history.csv', row, code, type, detail]);
      a.rows.forEach((r) => { r.errors.forEach((e) => issue(r.line, r.empcode, 'Promotion CSV row rejected', e)); if (r.status === 'conflict') issue(r.line, r.empcode, 'Promotion CSV differs from stored record', 'existing record kept'); if (r.status === 'new') r.warnings.forEach((w) => issue(r.line, r.empcode, 'Promotion CSV warning', w)); });
      run('UPDATE import_batches SET summary_json = ? WHERE id = ?', [JSON.stringify({ promotionCsv: { read: a.total, ...a.counts, added: todo.length } }), batchId]);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); try { fs.unlinkSync(storedPath); } catch { /* ignore */ } throw e; }
    try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Import', 'Promotion History CSV', ?)", [`${fileName || 'promotion_history.csv'}: ${todo.length} added, ${a.counts.identical} identical skipped, ${a.counts.conflict} existing kept, ${a.counts.invalid} rejected`]); } catch { /* audit table optional */ }
    return { batchId, counts: { ...a.counts, read: a.total, added: todo.length }, rejected: a.rows.filter((r) => r.status === 'invalid').map((r) => ({ line: r.line, empcode: r.empcode, errors: r.errors })), reconciliation: reconciliation() };
  }

  // ------------------------------------------------------------------ salary data validation report
  function salaryValidation() {
    const rows = query('SELECT * FROM src_salary_history ORDER BY "EmpCode", "Increment_Date", id');
    const masterCodes = new Set(query('SELECT empcode FROM src_employee_master').map((x) => x.empcode));
    const codes = [...new Set(rows.map((r) => r.EmpCode))];
    const missing = {};
    SALARY_COLS.forEach((c) => { const n = rows.filter((r) => blank(r[c])).length; if (n) missing[c] = n; });
    const byKey = {};
    rows.forEach((r) => { const k = r.EmpCode + '|' + r.Increment_Date; (byKey[k] = byKey[k] || []).push(r); });
    const dupKeys = Object.entries(byKey).filter(([, v]) => v.length > 1).map(([k, v]) => ({ key: k, count: v.length }));
    const sig = {};
    rows.forEach((r) => { const k = SALARY_COLS.map((c) => r[c]).join('~'); sig[k] = (sig[k] || 0) + 1; });
    const exactDup = Object.values(sig).filter((n) => n > 1).length;
    const issues = [];
    const add = (r, type, detail) => issues.push({ empcode: r.EmpCode, fy: r.Increment_Date, type, detail });
    rows.forEach((r) => {
      const n = (c) => toNum(r[c]);
      if (!fyOk(r.Increment_Date)) add(r, 'Non-standard financial-year label', 'Kept exactly as supplied (not merged or converted)');
      if (n('Basic') !== null && n('DA') !== null && n('Basic + DA') !== null && Math.abs(n('Basic') + n('DA') - n('Basic + DA')) > 0.01) add(r, 'Basic + DA mismatch', 'Basic + DA = ' + n('Basic + DA') + ' but Basic ' + n('Basic') + ' + DA ' + n('DA') + ' = ' + (n('Basic') + n('DA')));
      if (n('Basic') !== null && n('Gross') !== null) {
        const sum = ['Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA'].reduce((a, c) => a + (n(c) || 0), 0);
        if (Math.abs(sum - n('Gross')) > 0.5) add(r, 'Gross differs from component total', 'Gross ' + n('Gross') + ' vs components ' + sum + ' (blank components counted as 0 only for this check)');
      }
      if (n('CTC1') !== null && n('CTC') !== null && Math.abs(n('CTC1') - n('CTC') * 12) > 12) add(r, 'CTC1 differs from CTC x 12', 'CTC1 ' + n('CTC1') + ' vs ' + n('CTC') * 12);
      if (n('Gross') !== null && n('CTC') !== null && (n('PF') !== null || n('ESI') !== null || n('Bonus') !== null)) {
        const exp = n('Gross') + (n('PF') || 0) + (n('ESI') || 0) + (n('Bonus') || 0);
        if (Math.abs(exp - n('CTC')) > 0.05) add(r, 'CTC differs from Gross + PF + ESI + Bonus', 'CTC ' + n('CTC') + ' vs ' + exp + ' (tested relationship, not an approved rule)');
      }
      if (n('Basic') === null && n('Gross') !== null) add(r, 'Components missing', 'Only Gross / increment recorded; Basic, DA, HRA and others blank (kept blank)');
      if (blank(r.Active)) add(r, 'Active status blank', 'Not treated as inactive');
      if (blank(r.rank)) add(r, 'Rank blank', 'No employee rank recorded (rank is not an appraisal score)');
      if (blank(r.DOP)) add(r, 'DOP blank', '');
      if (n('Incre_amt') !== null && blank(r.Incre_Per)) add(r, 'Incre_Per blank', 'Increment amount present without percentage');
    });
    // Increment consistency. The base used to derive Incre_Per from Incre_amt is NOT assumed: every candidate base is
    // tested (fit table), and discrepancies are reported against the base selected in settings. Nothing is corrected.
    const BASES = {
      PREVIOUS_GROSS: (r, p) => (p ? toNum(p.Gross) : null), CURRENT_GROSS: (r) => toNum(r.Gross),
      PREVIOUS_BASIC: (r, p) => (p ? toNum(p.Basic) : null), CURRENT_BASIC: (r) => toNum(r.Basic),
      PREVIOUS_CTC: (r, p) => (p ? toNum(p.CTC) : null), CURRENT_CTC: (r) => toNum(r.CTC),
    };
    const selBase = (getSettings().increment_check_base || {}).value || 'PREVIOUS_GROSS';
    const fit = Object.keys(BASES).map((k) => ({ base: k, tested: 0, matched: 0 }));
    codes.forEach((c) => {
      const mine = rows.filter((r) => r.EmpCode === c).sort((x, y) => String(x.Increment_Date).localeCompare(String(y.Increment_Date)));
      mine.forEach((r, i) => {
        const prev = mine[i - 1];
        const amt = toNum(r.Incre_amt), per = toNum(r.Incre_Per);
        if (amt === null || per === null) return;
        fit.forEach((ft) => { const bv = BASES[ft.base](r, prev); if (bv === null || bv === 0) return; ft.tested++; if (Math.abs((amt / bv) * 100 - per) <= 0.01) ft.matched++; });
        if (selBase !== 'NONE') {
          const bv = BASES[selBase](r, prev);
          if (bv !== null && bv !== 0) { const exp = (amt / bv) * 100; if (Math.abs(exp - per) > 0.01) add(r, 'Incre_Per does not match Incre_amt', 'Incre_Per ' + per.toFixed(4) + '% vs Incre_amt ' + amt + ' / ' + selBase + ' ' + bv + ' = ' + exp.toFixed(4) + '% (check base: ' + selBase + ')'); }
        }
        if (selBase === 'PREVIOUS_GROSS' && prev) { const g = toNum(r.Gross), pg = toNum(prev.Gross); if (g !== null && pg !== null && Math.abs(pg + amt - g) > 0.5) add(r, 'Gross differs from previous Gross + Incre_amt', 'Gross ' + g + ' vs ' + pg + ' + ' + amt + ' = ' + (pg + amt) + ' (previous ' + prev.Increment_Date + ')'); }
      });
    });
    const dopByEmp = {};
    rows.forEach((r) => { if (!blank(r.DOP)) (dopByEmp[r.EmpCode] = dopByEmp[r.EmpCode] || new Set()).add(r.DOP); });
    Object.entries(dopByEmp).forEach(([c, set]) => { if (set.size > 1) issues.push({ empcode: c, fy: '', type: 'Inconsistent DOP', detail: [...set].join(' / ') }); });
    codes.forEach((c) => {
      const yrs = rows.filter((r) => r.EmpCode === c).map((r) => String(r.Increment_Date).match(/^(\d{4})-\d{2}/)).filter(Boolean).map((m) => Number(m[1]));
      if (!yrs.length) return;
      const have = new Set(yrs);
      for (let y = Math.min(...yrs); y <= Math.max(...yrs); y++) if (!have.has(y)) issues.push({ empcode: c, fy: y + '-' + String((y + 1) % 100).padStart(2, '0'), type: 'Financial year missing from history', detail: 'No salary record between the first and last recorded year' });
    });
    const fyMap = {};
    rows.forEach((r) => { fyMap[r.Increment_Date] = (fyMap[r.Increment_Date] || 0) + 1; });
    const empFy = codes.map((c) => ({ empcode: c, name: rows.find((r) => r.EmpCode === c)?.EmpName, records: rows.filter((r) => r.EmpCode === c).length }));
    return {
      totalRecords: rows.length, uniqueEmployees: codes.length, employees: empFy,
      financialYears: Object.keys(fyMap).sort().map((k) => ({ label: k, records: fyMap[k] })),
      missingValuesByColumn: missing, missingCells: Object.values(missing).reduce((a, b) => a + b, 0),
      duplicates: { sameEmployeeAndYear: dupKeys, exactDuplicateRows: exactDup },
      active: { Y: rows.filter((r) => String(r.Active).trim().toUpperCase() === 'Y').length, N: rows.filter((r) => String(r.Active).trim().toUpperCase() === 'N').length, blank: rows.filter((r) => blank(r.Active)).length },
      masterMatching: { matched: codes.filter((c) => masterCodes.has(c)), unmatched: codes.filter((c) => !masterCodes.has(c)), masterRecords: masterCodes.size },
      inconsistencies: issues, incrementCheckBase: selBase, incrementBaseFit: fit,
    };
  }

  function salaryHistory(f) {
    const masters = new Map(query('SELECT m.*, b.file_name AS batch_name FROM src_employee_master m LEFT JOIN import_batches b ON b.id = m.batch_id').map((m) => [m.empcode, m]));
    let rows = query('SELECT * FROM src_salary_history ORDER BY "EmpCode", "Increment_Date", id');
    const qs = (f.q || '').toLowerCase().trim();
    rows = rows.filter((r) => (!f.emp || r.EmpCode === f.emp) && (!f.fy || r.Increment_Date === f.fy) && (!qs || r.EmpCode.toLowerCase().includes(qs) || String(r.EmpName || '').toLowerCase().includes(qs)));
    rows.sort((a, b) => String(a.EmpCode).localeCompare(String(b.EmpCode), undefined, { numeric: true }) || String(a.Increment_Date).localeCompare(String(b.Increment_Date)));
    return rows.map((r) => ({ ...r, inMaster: masters.has(r.EmpCode), masterGrade: masters.get(r.EmpCode)?.grade ?? null, matchStatus: masters.has(r.EmpCode) ? 'Matched' : 'Not in Employee Master' }));
  }
  const shFilters = (u) => ({ emp: u.searchParams.get('emp') || '', fy: u.searchParams.get('fy') || '', q: u.searchParams.get('q') || '' });
  function salaryHistoryXlsx(f) {
    const rows = salaryHistory(f);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([SALARY_COLS, ...rows.map((r) => SALARY_COLS.map((c) => (blank(r[c]) ? '' : r[c])))]), 'Sheet1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }
  function salaryHistoryReport(f) {
    const rows = salaryHistory(f);
    const cols = ['EmpCode', 'Increment_Date', 'Basic', 'DA', 'Basic + DA', 'HRA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'Incre_amt', 'Incre_Per', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers', 'EmpName', 'Active', 'rank'];
    const show = (v) => (blank(v) ? '<span class="m">—</span>' : esc(v));
    return '<!doctype html><html><head><meta charset="utf-8"><title>Salary History</title><style>body{font-family:Segoe UI,Arial,sans-serif;color:#16415F;margin:24px}h1{font-size:19px;color:#0076BC;margin:0}table{border-collapse:collapse;width:100%;font-size:9.5px;margin-top:12px}th,td{border:1px solid #C9DCEA;padding:3px 5px;text-align:right}th{background:#E6F2FA}.m{color:#8AA3B6}.bar{display:flex;gap:12px;align-items:center}.bar img{height:34px}@media print{.np{display:none}}</style></head><body><div class="bar"><img src="/tvs-logo.png"><div><h1>Employee Salary History</h1><small>TVS Sensing Solutions · ' + rows.length + ' records · "—" = not recorded</small></div></div><button class="np" onclick="window.print()" style="margin-top:8px;padding:6px 14px;background:#0076BC;color:#fff;border:0;border-radius:6px">Print / Save as PDF</button><table><thead><tr>' + cols.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + cols.map((c) => '<td>' + show(r[c]) + '</td>').join('') + '</tr>').join('') + '</tbody></table></body></html>';
  }


  // ------------------------------------------------------------------ current salary + readiness (before any increment is calculated)
  const COMPONENT_COLS = ['Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers'];
  const ESSENTIAL = ['Basic', 'Gross', 'CTC'];
  function currentSalary(fy) {
    const ctx = matrixContext();
    const masters = new Map(query('SELECT m.*, b.file_name AS batch_name FROM src_employee_master m LEFT JOIN import_batches b ON b.id = m.batch_id').map((m) => [m.empcode, m]));
    const all = query('SELECT * FROM src_salary_history ORDER BY "EmpCode", "Increment_Date", id');
    const codes = [...new Set(all.map((r) => r.EmpCode))];
    const latestFy = distinctValues().financialYears[0] || null;
    const exMap = empData.excludedMap(fy || null); // excluded (data correction required): shown, but never part of the approval population
    const employees = codes.map((c) => {
      const mine = all.filter((r) => r.EmpCode === c);
      const rec = fy ? mine.find((r) => r.Increment_Date === fy) : mine[mine.length - 1];
      const m = masters.get(c) || null;
      const missing = [];
      if (!rec) missing.push('No salary record' + (fy ? ' for ' + fy : ''));
      if (!m) missing.push('Not in Employee Master (no grade, department, cost type)');
      if (m && String(m.batch_name || '').startsWith('TEST')) missing.push('Grade is an unconfirmed TEST value');
      if (m && (blank(m.Dept) || blank(m.cost_type) || blank(m.Qualification))) missing.push('Dept / qualification / cost type not provided (needs confirmation)');
      if (rec) {
        ESSENTIAL.forEach((k) => { if (toNum(rec[k]) === null) missing.push(k + ' is blank'); });
        if (toNum(rec.appraisal_score) === null) missing.push('Appraisal score is not available');
        if (m && toNum(rec.appraisal_score) !== null) { const mp = matrixPercent(ctx, m.grade, toNum(rec.appraisal_score), null); if (mp.error) missing.push(mp.error); }
      }
      return {
        empcode: c, name: rec?.EmpName ?? mine[0]?.EmpName ?? null, isTest: !!m && String(m.batch_name || '').startsWith('TEST'), recordFy: rec?.Increment_Date ?? null, isLatestRecord: !!rec && rec === mine[mine.length - 1],
        grade: m?.grade ?? null, record: rec || null,
        available: rec ? COMPONENT_COLS.filter((k) => toNum(rec[k]) !== null) : [],
        blank: rec ? COMPONENT_COLS.filter((k) => toNum(rec[k]) === null) : COMPONENT_COLS,
        recordsInHistory: mine.length, missing, ready: missing.length === 0, excluded: exMap.get(String(c)) || null,
      };
    });
    const pop = employees.filter((e) => !e.excluded);
    return { fy: fy || null, latestFinancialYear: latestFy, columns: SALARY_COLS, componentColumns: COMPONENT_COLS, essential: ESSENTIAL, employees, ready: pop.length > 0 && pop.every((e) => e.ready), readyCount: pop.filter((e) => e.ready).length, total: pop.length, excludedCount: employees.length - pop.length };
  }
  const readiness = () => {
    const r = currentSalary(null), ex = empData.excludedMap(null);
    const active = r.employees.filter((e) => !e.excluded);
    const blocking = active.filter((e) => !e.ready).map((e) => ({ empcode: e.empcode, name: e.name, missing: e.missing }));
    return { ready: active.length > 0 && blocking.length === 0, total: active.length, readyCount: active.length - blocking.length, blocking, excluded: [...ex].map(([empcode, reason]) => ({ empcode, reason })) };
  };


  // ------------------------------------------------------------------ legacy read-model (derived from the imported source tables)
  // The older pages (Dashboard, Reporting ...) read the tables employees / salary_history / appraisal_history /
  // promotion_history / salary_simulation. They used to hold seeded sample rows. They are now a DERIVED copy of src_* so
  // every page sees the same employees. Nothing is invented: blanks stay NULL, no promotions are created.
  function syncLegacyReadModel() {
    const seeded = one("SELECT COUNT(*) n FROM employees WHERE employee_code LIKE 'TVS-%'").n;
    const fyRows = query('SELECT id, year_name FROM financial_years');
    const fyId = (label) => fyRows.find((f) => f.year_name === label)?.id ?? null;
    const masters = new Map(query('SELECT * FROM src_employee_master').map((m) => [m.empcode, m]));
    const all = query('SELECT * FROM src_salary_history ORDER BY "EmpCode", "Increment_Date", id');
    const codes = [...new Set([...masters.keys(), ...all.map((r) => r.EmpCode)])]; // master employees without salary data are listed with blank pay, never zero
    db.exec('BEGIN');
    try {
      ['salary_simulation', 'appraisal_history', 'promotion_history', 'salary_history', 'employees'].forEach((t) => db.exec('DELETE FROM ' + t));
      codes.forEach((code) => {
        const mine = all.filter((r) => r.EmpCode === code);
        const last = mine[mine.length - 1];
        const m = masters.get(code) || null;
        const grade = m ? toNum(m.grade) : null;
        const id = Number(run('INSERT INTO employees (employee_code, employee_name, date_of_probation, current_basic_pay, current_gross_salary, current_ctc_1, current_ctc_2, current_ctc_3, financial_year_id, appraisal_score, appraisal_grade, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          [code, m ? m.NAME : last.EmpName, m ? m.dop_iso : null, toNum(last?.Basic), toNum(last?.Gross), toNum(last?.CTC1), toNum(last?.CTC2), toNum(last?.CTC3), last ? fyId(last.Increment_Date) : null, toNum(last?.appraisal_score), grade, String(last?.Active).toUpperCase() === 'N' ? 0 : 1]).lastInsertRowid);
        mine.forEach((r) => {
          run('INSERT INTO salary_history (employee_id, financial_year_id, basic_pay, gross_salary, ctc_1, ctc_2, ctc_3, increment_pct) VALUES (?,?,?,?,?,?,?,?)', [id, fyId(r.Increment_Date), toNum(r.Basic), toNum(r.Gross), toNum(r.CTC1), toNum(r.CTC2), toNum(r.CTC3), toNum(r.Incre_Per)]);
          if (toNum(r.appraisal_score) !== null) run('INSERT INTO appraisal_history (employee_id, financial_year_id, appraisal_score, appraisal_grade, comments) VALUES (?,?,?,?,?)', [id, fyId(r.Increment_Date), toNum(r.appraisal_score), grade, 'Imported appraisal score']);
        });
      });
      if (seeded) run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Delete', 'Seeded sample data', ?)", [`Removed ${seeded} seeded sample employees (TVS-10xx) and their seeded salary/appraisal/promotion/simulation rows from the legacy tables; backed up first. Tables now derived from imported data.`]);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { employees: codes.length, removedSeeded: seeded };
  }

  // ------------------------------------------------------------------ page data (single source: src_* tables)
  const latestBy = (rows) => { const m = new Map(); rows.forEach((r) => { m.set(r.EmpCode, r); }); return m; }; // rows ordered by FY ascending -> last wins
  const isTestMaster = (m) => String(m.batch_name || '').startsWith('TEST');
  function masterRows() { return query('SELECT m.*, b.file_name AS batch_name FROM src_employee_master m LEFT JOIN import_batches b ON b.id = m.batch_id ORDER BY m.id'); }
  const salaryAsc = () => query('SELECT * FROM src_salary_history ORDER BY "EmpCode", "Increment_Date", id');

  const empStatus = (s) => (!s || blank(s.Active) ? null : (String(s.Active).trim().toUpperCase() === 'Y' ? 'Active' : (String(s.Active).trim().toUpperCase() === 'N' ? 'Inactive' : null)));
  function employeeMasterPage(f) {
    const asc = salaryAsc();
    const latest = latestBy(asc);
    const records = {}; asc.forEach((r) => { records[r.EmpCode] = (records[r.EmpCode] || 0) + 1; });
    const promo = {}; query('SELECT empcode, COUNT(*) n FROM src_promotion_history GROUP BY empcode').forEach((r) => { promo[r.empcode] = r.n; });
    const ms = masterRows();
    const seen = new Set();
    let rows = ms.map((m) => {
      seen.add(m.empcode);
      const s = latest.get(m.empcode) || null;
      const flags = [];
      if (isTestMaster(m)) flags.push('Grade is a TEST value');
      if (blank(m.Dept) || blank(m.cost_type) || blank(m.Qualification)) flags.push('Dept / qualification / cost type not provided');
      return { empcode: m.empcode, NAME: m.NAME, grade: m.grade, DOP: m.dop_placeholder ? 'Unknown (9/9/9999)' : m.dop_iso, Qualification: m.Qualification, Dept: m.Dept, Dept_category: m.Dept_category, cost_type: m.cost_type,
        dataset: isTestMaster(m) ? 'Test dataset' : 'Company dataset', status: empStatus(s), inMaster: true, promotionRecords: promo[m.empcode] || 0, salaryRecords: records[m.empcode] || 0, appraisalScore: s ? toNum(s.appraisal_score) : null, flags,
        salary: s ? { fy: s.Increment_Date, Basic: toNum(s.Basic), Gross: toNum(s.Gross), CTC: toNum(s.CTC), CTC1: toNum(s.CTC1), CTC2: toNum(s.CTC2), CTC3: toNum(s.CTC3), rank: toNum(s.rank) } : null };
    });
    latest.forEach((s, code) => { if (!seen.has(code)) rows.push({ empcode: code, NAME: s.EmpName, grade: null, DOP: null, Qualification: null, Dept: null, Dept_category: null, cost_type: null, dataset: 'Salary data only', status: empStatus(s), inMaster: false, promotionRecords: promo[code] || 0, salaryRecords: records[code] || 0, appraisalScore: toNum(s.appraisal_score), flags: ['Not in Employee Master'], salary: { fy: s.Increment_Date, Basic: toNum(s.Basic), Gross: toNum(s.Gross), CTC: toNum(s.CTC), CTC1: toNum(s.CTC1), CTC2: toNum(s.CTC2), CTC3: toNum(s.CTC3), rank: toNum(s.rank) } }); });
    const qs = (f.q || '').toLowerCase().trim();
    rows = rows.filter((r) => (!f.dept || r.Dept === f.dept) && (!f.grade || String(r.grade) === f.grade) && (!f.cost || r.cost_type === f.cost) && (!f.dataset || r.dataset === f.dataset) && (!f.status || (r.status || 'Not Available') === f.status) && (!f.salaryOnly || r.salary)
      && (!qs || String(r.empcode).toLowerCase().includes(qs) || String(r.NAME || '').toLowerCase().includes(qs)));
    rows.sort((a, b) => String(a.empcode).localeCompare(String(b.empcode), undefined, { numeric: true }));
    return { total: ms.length + rows.filter((r) => !r.inMaster).length, masterTotal: ms.length, companyCount: ms.filter((m) => !isTestMaster(m)).length, testCount: ms.filter(isTestMaster).length, shown: rows.length, withSalary: rows.filter((r) => r.salary).length, datasets: [...new Set(rows.map((r) => r.dataset))], lists: distinctValues(), rows };
  }

  function promotionPage(f) {
    const masters = new Map(masterRows().map((m) => [m.empcode, m]));
    const salCodes = [...new Set(query('SELECT DISTINCT "EmpCode" c FROM src_salary_history').map((r) => r.c))];
    const scopeAll = f.scope === 'all';
    const qs = (f.q || '').toLowerCase().trim();
    const promoRows = query('SELECT * FROM src_promotion_history ORDER BY empcode, source_row');
    const nameOf = (c) => masters.get(c)?.NAME ?? query('SELECT "EmpName" n FROM src_salary_history WHERE "EmpCode" = ? LIMIT 1', [c])[0]?.n ?? null;
    let rows = [];
    const codes = scopeAll ? [...new Set([...salCodes, ...promoRows.map((p) => p.empcode)])] : salCodes;
    codes.forEach((c) => {
      const mine = promoRows.filter((p) => p.empcode === c);
      if (!mine.length) rows.push({ empcode: c, name: nameOf(c), unavailable: true, inMaster: masters.has(c) });
      else mine.forEach((p) => rows.push({ empcode: c, name: nameOf(c), increment_date: p.increment_date, grade: p.grade, is_present: !!p.is_present, inMaster: masters.has(c), source_row: p.source_row }));
    });
    rows = rows.filter((r) => (!f.emp || r.empcode === f.emp) && (!f.fy || r.unavailable || String(r.increment_date || '').trim() === f.fy) && (!qs || String(r.empcode).includes(qs) || String(r.name || '').toLowerCase().includes(qs)));
    rows.sort((a, b) => String(a.empcode).localeCompare(String(b.empcode), undefined, { numeric: true }) || (a.source_row || 0) - (b.source_row || 0));
    return { scope: scopeAll ? 'all' : 'salary', financialYears: [...new Set(promoRows.map((p) => String(p.increment_date || '').trim()).filter((x) => x && x.toLowerCase() !== 'present'))].sort().reverse(), salaryEmployees: salCodes, rows, totalPromotionRecords: promoRows.length, employeesWithoutPromotion: salCodes.filter((c) => !promoRows.some((p) => p.empcode === c)) };
  }

  function appraisalPage(f) {
    const masters = new Map(masterRows().map((m) => [m.empcode, m]));
    const ctx = matrixContext();
    let rows = salaryAsc().map((s) => {
      const m = masters.get(s.EmpCode) || null, score = toNum(s.appraisal_score);
      const band = score === null ? null : scale.bandFor(score, ctx.ranges, ctx.rangeCheck);
      const gc = m ? scale.gradeCheck(m.grade, ctx.grades) : null;
      return { empcode: s.EmpCode, name: m?.NAME ?? s.EmpName, fy: s.Increment_Date, rank: s.rank, appraisalScore: score, grade: m?.grade ?? null, gradeIsTest: !!m && isTestMaster(m), gradeInScale: !!gc && !gc.error, gradeMessage: gc && gc.error ? gc.message : null, range: band && !band.error ? band.label : null, rangeStatus: score === null ? 'Appraisal score not available' : (band.error ? band.message : 'In range') };
    });
    const qs = (f.q || '').toLowerCase().trim();
    rows = rows.filter((r) => (!f.fy || r.fy === f.fy) && (!qs || String(r.empcode).includes(qs) || String(r.name || '').toLowerCase().includes(qs)));
    return { rankMeaningConfirmed: false, rows, financialYears: distinctValues().financialYears, rangeCoverage: { complete: ctx.rangeCheck.complete, summary: ctx.rangeCheck.summary, gaps: ctx.rangeCheck.gaps }, configIssues: ctx.configIssues || [] };
  }

  function comparisonPage(fy) {
    const r = simulate({ fy: fy || '' });
    return { fy: r.fy, employees: r.rows.map((e) => ({ code: e.code, name: e.name })), baseline: { basic: r.totals.current.basic, gross: r.totals.current.gross, ctc: r.totals.current.ctc }, modules: r.totals.modules, settings: r.settings, rulesForHr: r.rulesForHr, readiness: readiness() };
  }

  function consistencyReport() {
    const lists = distinctValues(); const fy = lists.financialYears[0] || null;
    const sal = salaryAsc(); const codes = [...new Set(sal.map((r) => r.EmpCode))];
    const masters = new Map(masterRows().map((m) => [m.empcode, m]));
    const legacy = query('SELECT employee_code c, employee_name n, current_basic_pay b, current_gross_salary g FROM employees ORDER BY employee_code');
    const sim = simulate({ fy });
    const srcLatest = sal.filter((r) => r.Increment_Date === fy);
    const sum = (a) => Math.round(a.reduce((x, y) => x + y, 0) * 100) / 100;
    const checks = [];
    const add = (check, expected, actual, ok) => checks.push({ check, expected, actual, ok: ok === undefined ? JSON.stringify(expected) === JSON.stringify(actual) : ok });
    add('Salary records (src_salary_history)', 'imported', sal.length, true);
    add('Unique employees in salary history', codes.join(','), codes.join(','));
    add('Salary employees found in Employee Master', codes.join(','), codes.filter((c) => masters.has(c)).join(','));
    add('Names: salary history vs Employee Master', 'identical', codes.filter((c) => masters.has(c) && masters.get(c).NAME !== sal.find((r) => r.EmpCode === c).EmpName).length === 0 ? 'identical' : 'differ');
    add('Legacy read-model employees == Employee Master + salary employees', [...new Set([...masters.keys(), ...codes])].sort().join(','), legacy.map((l) => l.c).sort().join(','));
    add('No seeded sample employees (TVS-10xx) remain', 0, legacy.filter((l) => String(l.c).startsWith('TVS-')).length);
    const exSet = new Set(sim.excluded.map((e) => String(e.code)));
    const activeLatest = srcLatest.filter((r) => !exSet.has(String(r.EmpCode)));
    add('Simulation employees + excluded employees == salary employees (FY ' + fy + ')', srcLatest.length, sim.rows.length + sim.excluded.length);
    add('Simulation page employees == salary employees not excluded (FY ' + fy + ')', activeLatest.map((r) => r.EmpCode).join(','), sim.rows.map((r) => r.code).join(','));
    add('Simulation current Basic total == imported ' + fy + ' (excluded employees not counted)', sum(activeLatest.map((r) => toNum(r.Basic) || 0)), sim.totals.current.basic.total);
    add('Simulation current Gross total == imported ' + fy + ' (excluded employees not counted)', sum(activeLatest.map((r) => toNum(r.Gross) || 0)), sim.totals.current.gross.total);
    add('Simulation current CTC total == imported ' + fy + ' (excluded employees not counted)', sum(activeLatest.map((r) => toNum(r.CTC) || 0)), sim.totals.current.ctc.total);
    add('Legacy (Dashboard) Basic total == imported ' + fy, sum(srcLatest.map((r) => toNum(r.Basic) || 0)), sum(legacy.map((l) => l.b || 0)));
    const unresolved = [];
    codes.filter((c) => !masters.has(c)).forEach((c) => unresolved.push(`${c}: not in Employee Master`));
    codes.filter((c) => masters.has(c) && isTestMaster(masters.get(c))).forEach((c) => unresolved.push(`${c}: grade is a TEST value`));
    codes.filter((c) => masters.has(c) && (blank(masters.get(c).Dept) || blank(masters.get(c).cost_type) || blank(masters.get(c).Qualification))).forEach((c) => unresolved.push(`${c}: Dept / Dept_category / Qualification / cost_type not provided`));
    const promoSet = new Set(query('SELECT DISTINCT empcode c FROM src_promotion_history').map((r) => r.c));
    codes.filter((c) => !promoSet.has(c)).forEach((c) => unresolved.push(`${c}: no promotion records (shown as unavailable)`));
    if (query('SELECT 1 FROM src_salary_history WHERE appraisal_score IS NULL LIMIT 1').length) unresolved.push('Some salary records have no appraisal score; employee rank is not used in its place');
    return { fy, checks, allConsistent: checks.every((c) => c.ok), unresolved };
  }



  // ------------------------------------------------------------------ HR formula approval workflow (separate from Save & Recalculate)
  // A calculation method chosen in Module & Rule Settings is only a SELECTION. It becomes usable for production salary approval
  // only after an authorised HR approver explicitly approves it here. Changing the method withdraws its approval.
  // DELTA / PROPORTIONAL are never assumed to be the company's actual salary formulas.
  db.exec(`
    CREATE TABLE IF NOT EXISTS formula_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, component TEXT NOT NULL, method TEXT NOT NULL, description TEXT,
      status TEXT NOT NULL, decided_by TEXT, decided_by_user_id INTEGER, decided_role TEXT,
      decided_at TEXT DEFAULT CURRENT_TIMESTAMP, note TEXT, superseded INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS formula_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT CURRENT_TIMESTAMP, component TEXT, event TEXT,
      from_value TEXT, to_value TEXT, actor TEXT, note TEXT
    );
  `);
  if (!query('PRAGMA table_info(formula_approvals)').some((c) => c.name === 'prospective_ok')) db.exec('ALTER TABLE formula_approvals ADD COLUMN prospective_ok INTEGER DEFAULT 0');
  run("INSERT OR IGNORE INTO sim_settings (key, value, approved) VALUES ('formula_approver_roles', 'HR', 0)");
  const FORMULA = {
    BASIC: { key: 'basic_method', label: 'Proposed Basic' }, GROSS: { key: 'gross_method', label: 'Proposed Gross' },
    PF: { key: 'pf_method', rate: 'pf_rate', label: 'Proposed PF' }, ESI: { key: 'esi_method', rate: 'esi_rate', label: 'Proposed ESI' },
    BONUS: { key: 'bonus_method', rate: 'bonus_rate', label: 'Proposed Bonus' }, CTC: { key: 'ctc_method', label: 'Proposed CTC (monthly)' },
    CTC2: { key: 'ctc2_method', label: 'Proposed CTC2 (annual)' }, CTC3: { key: 'ctc3_method', label: 'Proposed CTC3 (annual)' },
  };
  const fOk = (status) => status === 'Approved' || status === 'Confirmed definition';
  const rateOf = (c) => (FORMULA[c].rate ? (((getSettings()[FORMULA[c].rate]) || {}).value || '') : null);
  const formulaDescription = (c, method) => calc.describeFormula(c, method, rateOf(c));
  // formulas the module's revised Basic / Gross / CTC actually rely on (a confirmed definition needs no approval)
  const requiredFormulas = (mod) => {
    const comps = ((getSettings().ctc_method) || {}).value === 'COMPONENTS' ? ['BASIC', 'GROSS', 'PF', 'ESI', 'BONUS', 'CTC2', 'CTC3'] : ['BASIC', 'GROSS', 'CTC', 'CTC2', 'CTC3'];
    return comps.filter((k) => mod.basis !== k);
  };
  /** how well each configured PF / ESI / Bonus formula reproduces the imported salary records */
  const verSnapshot = () => calc.verifyConfigured(query('SELECT * FROM src_salary_history'), Object.fromEntries(Object.entries(getSettings()).map(([k, v]) => [k, v.value])));
  const STAGE_LABEL = {
    NOT_CONFIGURED: 'Formula not configured - awaiting HR confirmation', AWAITING_APPROVAL: 'Configured, awaiting HR approval', REJECTED: 'Rejected by HR',
    APPROVED: 'Approved (no imported reference to verify against)', APPROVED_NOT_VERIFIED: 'Approved but not verified', APPROVED_PROSPECTIVE: 'Approved for prospective use (historical check failed)',
    VERIFIED: 'Approved and verified', CONFIRMED: 'Confirmed definition',
  };
  const DECISION = {
    PF: 'HR must confirm the PF base (Basic or Basic + DA) and percentage', ESI: 'HR must confirm the ESI rule (the imported data may not establish it)', BONUS: 'HR must confirm the Bonus rule (the imported data may not establish it)',
    CTC: 'HR must confirm the Monthly CTC rule (confirmed definition: Gross + PF + ESI + Bonus)', CTC2: 'HR must confirm how CTC2 relates to CTC1', CTC3: 'HR must confirm how CTC3 relates to CTC1', BASIC: 'HR must confirm how Basic is revised', GROSS: 'HR must confirm how Gross is revised',
  };
  function formulaState(c, ver) {
    const method = ((getSettings()[FORMULA[c].key]) || {}).value || 'NOT_CONFIGURED';
    const confirmed = (c === 'CTC' && method === 'COMPONENTS') || (c === 'GROSS' && method === 'GROSS_COMPONENTS');
    const last = method === 'NOT_CONFIGURED' || confirmed ? null : one('SELECT * FROM formula_approvals WHERE component = ? AND method = ? AND superseded = 0 ORDER BY id DESC LIMIT 1', [c, method]);
    const status = method === 'NOT_CONFIGURED' ? 'Not configured' : (confirmed ? 'Confirmed definition' : (!last ? 'Pending HR Approval' : (last.status === 'APPROVED' ? 'Approved' : 'Rejected')));
    const vv = (ver || verSnapshot())[c];
    const verification = vv ? { tested: vv.tested, matched: vv.matched, verified: vv.tested > 0 && vv.matched === vv.tested } : null;
    const prospective = !!(last && last.status === 'APPROVED' && last.prospective_ok);
    const stage = method === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : confirmed ? 'CONFIRMED' : !last ? 'AWAITING_APPROVAL' : last.status !== 'APPROVED' ? 'REJECTED'
      : !verification ? 'APPROVED' : verification.verified ? 'VERIFIED' : (prospective ? 'APPROVED_PROSPECTIVE' : 'APPROVED_NOT_VERIFIED');
    return { component: c, label: FORMULA[c].label, key: FORMULA[c].key, method, rate: rateOf(c), description: formulaDescription(c, method), status, stage, stageLabel: (method === 'UNCHANGED' && stage === 'APPROVED' ? 'Approved - holds the imported value (no future formula applied)' : STAGE_LABEL[stage]) + (verification ? ` (reproduces ${verification.matched} of ${verification.tested} imported records)` : ''), verification, prospective,
      decisionNeeded: stage === 'NOT_CONFIGURED' ? DECISION[c] : (stage === 'APPROVED_NOT_VERIFIED' ? `The approved formula does not reproduce the imported records - HR must either correct the rate/method or re-approve it for prospective use` : null),
      decidedBy: last ? last.decided_by : null, decidedRole: last ? last.decided_role : null, decidedAt: last ? last.decided_at : null, note: last ? last.note : null };
  }
  function authorisedApprovers() {
    const roles = String(((getSettings().formula_approver_roles) || {}).value || 'HR').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const users = query('SELECT id, full_name, role_name, department FROM users WHERE status = 1').filter((u) => roles.some((r) => String(u.role_name || '').toLowerCase().includes(r)));
    return { roles, users };
  }
  const fAudit = (component, event, from, to, actor, note) => run('INSERT INTO formula_audit (component, event, from_value, to_value, actor, note) VALUES (?,?,?,?,?,?)', [component, event, from ?? null, to ?? null, actor ?? null, note ?? null]);
  function formulasPage() {
    return {
      components: Object.keys(FORMULA).map((c) => formulaState(c)), approvers: authorisedApprovers(),
      audit: query('SELECT * FROM formula_audit ORDER BY id DESC LIMIT 300'),
      note: 'Selecting a method and clicking Save & Recalculate is NOT HR approval. None of these methods is assumed to be the company\'s salary formula until HR approves it. Confirmed definitions (Basic + DA, Gross, CTC = Gross + PF + ESI + Bonus, CTC1 = CTC × 12) need no approval.',
    };
  }
  /** apply one setting; a changed calculation method withdraws any earlier HR decision for that component. */
  function applySetting(k, v, actor) {
    const old = one('SELECT value FROM sim_settings WHERE key = ?', [k]);
    const oldV = old ? old.value : null;
    if (oldV === v) return false; // saving an unchanged value changes nothing (and never grants or removes approval)
    run('UPDATE sim_settings SET value = ?, approved = 0 WHERE key = ?', [v, k]);
    const comp = Object.keys(FORMULA).find((c) => FORMULA[c].key === k || FORMULA[c].rate === k);
    if (comp) {
      const withdrawn = run('UPDATE formula_approvals SET superseded = 1 WHERE component = ? AND superseded = 0', [comp]).changes;
      fAudit(comp, FORMULA[comp].rate === k ? 'RATE_CHANGED' : 'METHOD_CHANGED', oldV, v, actor, withdrawn ? 'Earlier HR decision withdrawn - the change needs HR approval' : 'The change needs HR approval');
    } else fAudit(k, 'SETTING_CHANGED', oldV, v, actor, null);
    run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Update', 'Calculation setting', ?)", [`${k}: ${oldV} -> ${v} by ${actor || 'unknown'}${comp ? ' (HR approval withdrawn; Pending HR Approval)' : ''}`]);
    return true;
  }
  function decideFormula(body) {
    const c = String(body.component || '').toUpperCase();
    const action = String(body.action || '').toUpperCase();
    if (!FORMULA[c]) throw new Error('Unknown component');
    if (!['APPROVE', 'REJECT'].includes(action)) throw new Error('Action must be APPROVE or REJECT');
    const st = formulaState(c);
    if (st.method === 'NOT_CONFIGURED') throw new Error('Nothing to decide: no calculation method is selected for ' + st.label);
    if (st.status === 'Confirmed definition') throw new Error(st.label + ' is a confirmed definition and needs no approval');
    if (FORMULA[c].rate && /PCT_/.test(st.method) && (st.rate === '' || st.rate === null)) throw new Error('Set the ' + st.label + ' percentage before approving the formula');
    const appr = authorisedApprovers().users.find((u) => String(u.id) === String(body.approverId));
    if (!appr) throw new Error('The approver must be an active user with an authorised HR role');
    if (action === 'APPROVE' && body.confirm !== true) throw new Error('Tick the confirmation that this is the company-approved calculation');
    if (action === 'REJECT' && !String(body.note || '').trim()) throw new Error('A reason is required to reject a formula');
    if (action === 'APPROVE' && st.status === 'Approved') throw new Error(st.label + ' formula is already approved');
    if (action === 'REJECT' && st.status === 'Rejected') throw new Error(st.label + ' formula is already rejected');
    const status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const note = String(body.note || '').trim() || null;
    db.exec('BEGIN');
    try {
      run('UPDATE formula_approvals SET superseded = 1 WHERE component = ? AND superseded = 0', [c]);
      const pro = action === 'APPROVE' && body.prospective === true ? 1 : 0;
      run('INSERT INTO formula_approvals (component, method, description, status, decided_by, decided_by_user_id, decided_role, note, prospective_ok) VALUES (?,?,?,?,?,?,?,?,?)', [c, st.method, st.description, status, appr.full_name, appr.id, appr.role_name, note, pro]);
      run('UPDATE sim_settings SET approved = ? WHERE key = ?', [status === 'APPROVED' ? 1 : 0, FORMULA[c].key]);
      fAudit(c, status, st.status, status === 'APPROVED' ? 'Approved' : 'Rejected', `${appr.full_name} (${appr.role_name})`, `${st.method}: ${st.description}${pro ? ' - PROSPECTIVE USE PERMITTED' + (st.verification ? ` (historical check: ${st.verification.matched}/${st.verification.tested})` : '') : ''}${note ? ' - ' + note : ''}`);
      run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, ?, 'Salary formula', ?)", [appr.id, action === 'APPROVE' ? 'Approve' : 'Reject', `${st.label} formula (${st.method}) ${status} by ${appr.full_name}, ${appr.role_name}${note ? ' - ' + note : ''}`]);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { success: true, component: formulaState(c) };
  }

  // ------------------------------------------------------------------ model approval + increment orders (real data only)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sim_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fy TEXT, module_id INTEGER, module_name TEXT, module_json TEXT, settings_json TEXT,
      effective_date TEXT, approved_by TEXT, approved_at TEXT DEFAULT CURRENT_TIMESTAMP, is_test INTEGER DEFAULT 0, provisional INTEGER DEFAULT 1,
      status TEXT DEFAULT 'APPROVED', superseded_by INTEGER
    );
    CREATE TABLE IF NOT EXISTS sim_approval_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, approval_id INTEGER, empcode TEXT, emp_name TEXT, grade TEXT,
      prev_basic REAL, prev_gross REAL, prev_ctc REAL, calc_basic REAL, calc_gross REAL, calc_ctc REAL,
      increment_amount REAL, increment_pct REAL, approved_basic REAL, approved_gross REAL, approved_ctc REAL,
      override_reason TEXT, modified_by TEXT, modified_at TEXT
    );
  `);
  run("INSERT OR IGNORE INTO sim_settings (key, value, approved) VALUES ('allow_test_approval', '0', 0)");

  // TEST approval mode: softens ONLY the "test grade / master fields not provided" checks, ONLY for TEST-dataset employees,
  // and only while the administrator option is on. Real (company) employees always keep the production validations.
  try { db.exec('ALTER TABLE sim_approvals ADD COLUMN basic_only INTEGER DEFAULT 0'); } catch (e) { /* column already exists */ }

  /** formulas of the imported data that fit EXACTLY (suggestions for HR only - never applied automatically) */
  function dataFits() {
    const res = calc.verifyFormulas(query('SELECT * FROM src_salary_history')).results.filter((x) => x.tested > 0 && x.matched === x.tested);
    const pick = (re) => res.filter((x) => re.test(x.formula)).map((x) => `${x.formula} (reproduces ${x.matched} of ${x.tested} imported records)`);
    return { PF: pick(/^PF =/), ESI: pick(/^ESI =/), BONUS: pick(/^Bonus =/), CTC2: pick(/^CTC2 =/), CTC3: pick(/^CTC3 =/) };
  }
  const SETTING_FIELDS = { PF: ['pf_method', 'pf_rate'], ESI: ['esi_method', 'esi_rate'], BONUS: ['bonus_method', 'bonus_rate'], CTC2: ['ctc2_method'], CTC3: ['ctc3_method'], BASIC: ['basic_method'], GROSS: ['gross_method'], CTC: ['ctc_method'] };
  const UI_NAME = { PF: 'PF method / PF %', ESI: 'ESI method / ESI %', BONUS: 'Bonus method / Bonus %', CTC2: 'CTC2 (annual)', CTC3: 'CTC3 (annual)', BASIC: 'Basic revision method', GROSS: 'Gross method', CTC: 'Monthly CTC method' };
  const HOLD_OPTION = { ESI: 'Unchanged (hold the imported ESI value - preserves history, applies no future formula)', BONUS: 'Unchanged (hold the imported Bonus value - preserves history, applies no future formula)' };
  function resolutionFor(c, st, fits, approvers) {
    const last = one("SELECT * FROM formula_audit WHERE component = ? AND event IN ('METHOD_CHANGED','RATE_CHANGED') ORDER BY id DESC LIMIT 1", [c]);
    const withdrawn = one('SELECT * FROM formula_approvals WHERE component = ? AND superseded = 1 ORDER BY id DESC LIMIT 1', [c]);
    let why;
    if (st.stage === 'NOT_CONFIGURED') why = 'No calculation method is selected for ' + st.label + '.';
    else if (st.stage === 'REJECTED') why = st.label + ' was rejected by HR.';
    else if (st.stage === 'APPROVED_NOT_VERIFIED') why = 'The approved formula does not reproduce the imported records (' + st.verification.matched + ' of ' + st.verification.tested + '), so it cannot be used for calculation.';
    else why = `${st.label} is selected as ${st.method}${st.rate ? ' ' + st.rate + '%' : ''} but no HR approval is recorded for this exact method and rate.` + (last ? ` The setting was last changed on ${last.at} by ${last.actor} (${last.from_value === null || last.from_value === '' ? 'blank' : last.from_value} → ${last.to_value === '' ? 'blank' : last.to_value}).` : '') + (withdrawn ? ` An earlier approval of ${withdrawn.method} (${withdrawn.decided_by}, ${withdrawn.decided_at}) was withdrawn automatically because the method or rate changed - a change always needs a new HR decision.` : '');
    const steps = [];
    if (st.stage === 'NOT_CONFIGURED' || st.stage === 'REJECTED' || st.stage === 'APPROVED_NOT_VERIFIED') steps.push(`Salary Simulation → Module & Rule Settings → "Salary structure formulas": set ${UI_NAME[c]} (fields ${(SETTING_FIELDS[c] || []).join(', ')}) to the rule HR has confirmed${HOLD_OPTION[c] ? ' - or choose "' + HOLD_OPTION[c] + '"' : ''}, then Save & Recalculate (saving is not approval).`);
    else steps.push(`If the selected method is right, no setting needs to change (${(SETTING_FIELDS[c] || []).join(', ')} = ${st.method}${st.rate ? ' / ' + st.rate : ''}).`);
    steps.push(`Salary Simulation → Module & Rule Settings → "HR formula approval": click "Approve Formula" on the row "${st.label}", choose an authorised HR approver (${approvers.map((u) => u.full_name + ' - ' + u.role_name).join('; ') || 'none exists - add an HR user first'}) and tick the confirmation.${st.stage === 'APPROVED_NOT_VERIFIED' ? ' Because the formula does not reproduce history, HR may also tick "Permit prospective use".' : ''}`);
    steps.push('Come back to Final Model Selection: all five employees are recalculated and the status refreshes automatically.');
    return { component: c, label: st.label, method: st.method, rate: st.rate, status: st.status, stage: st.stage, stageLabel: st.stageLabel, why, settingFields: SETTING_FIELDS[c] || [], steps, dataFits: fits[c] || [], note: fits[c] && fits[c].length ? 'Imported data fits the rule(s) listed - a suggestion only; nothing has been applied.' : null };
  }
  function approvalEligibility(fy, ov) { // ov (optional): { modulesOverride, ctxOverride } - lets Financial Comparison approve a Model Creation module through this same process
    const r = simulate({ fy: fy || '', ...(ov || {}) });
    const settings = getSettings();
    const allowTest = (settings.allow_test_approval || {}).value === '1';
    const inFy = new Set(r.rows.map((e) => e.code));
    const cs = currentSalary(r.fy);
    const scope = cs.employees.filter((e) => inFy.has(e.empcode));
    const testEmployees = scope.filter((e) => e.isTest).map((e) => e.empcode);
    const realEmployees = scope.filter((e) => !e.isTest).map((e) => e.empcode);
    const isTest = testEmployees.length > 0;
    const allTest = isTest && realEmployees.length === 0;
    const dataBlocks = [];
    scope.forEach((e) => e.missing.forEach((m) => {
      if (scale.MATRIX_ISSUE_RE.test(m)) return; // matrix-only: checked per percentage module below
      const soft = /TEST value|not provided \(needs confirmation\)/.test(m);
      if (soft && allowTest && e.isTest) return;
      dataBlocks.push(e.empcode + ': ' + m);
    }));
    const fs = Object.fromEntries(Object.keys(FORMULA).map((c) => [c, formulaState(c)]));
    const provisional = Object.values(fs).some((f) => !fOk(f.status));
    const fits = dataFits(), appr = authorisedApprovers().users;
    const blocking = [...new Set(r.modules.flatMap((mod) => requiredFormulas(mod)))].filter((k) => !fOk(fs[k].status));
    const formulaBlocks = blocking.map((k) => resolutionFor(k, fs[k], fits, appr));
    const modules = r.modules.map((mod, i) => {
      const tot = r.totals.modules[i];
      const base = [...dataBlocks];
      if (!tot.configured) base.push('Module value is not set');
      if (!r.rows.length) base.push(r.fy ? 'No employees with a salary record for ' + r.fy : 'Salary data is pending: no salary records have been imported');
      const calc = [], full = [];
      r.rows.forEach((e) => {
        const x = e.modules[i];
        if (x.status !== 'OK') calc.push(e.code + ': ' + x.note);
        else {
          if (x.basic === null || x.basic === undefined) calc.push(e.code + ': revised Basic cannot be calculated');
          if ([x.gross, x.ctc, x.ctc1, x.ctc2, x.ctc3].some((v) => v === null || v === undefined)) full.push(e.code + ': ' + (x.pendingNote || 'revised Gross / CTC cannot be calculated'));
        }
      });
      // Every derived component used by this model needs an HR-approved formula. Production: blocked. TEST: Basic only.
      const unapproved = requiredFormulas(mod).filter((k) => !fOk(fs[k].status));
      if (unapproved.length) full.push(isTest ? 'Formula not HR-approved (' + unapproved.map((k) => FORMULA[k].label + ': ' + fs[k].status).join(', ') + '): a TEST approval cannot use unapproved Gross/CTC - use Basic only (TEST)' : 'Production approval blocked - formula not HR-approved: ' + unapproved.map((k) => FORMULA[k].label + ' (' + fs[k].stageLabel + ')').join(', ') + '. See "How to resolve" above.');
      const blockers = [...new Set([...base, ...calc, ...full])];
      const basicOnlyBlockers = [...new Set([...base, ...calc])];
      if (!allowTest || !allTest) basicOnlyBlockers.unshift(!allowTest ? 'Basic-only approval is a TEST workflow: enable "Allow approval using TEST employee data"' : 'Basic-only approval is limited to TEST employees only (company employees are in scope)');
      const calcStatus = !tot.configured ? 'Module value not set' : `${tot.computedEmployees}/${tot.totalEmployees} employees calculated` + (tot.computedEmployees === tot.totalEmployees ? (blockers.some((b) => /Gross|CTC/.test(b)) ? '; revised Gross / CTC need HR-approved formulas (see How to resolve)' : (provisional ? '; Gross/CTC from provisional (unapproved) rules' : '')) : '');
      return {
        moduleId: mod.id, name: mod.name, type: mod.increment_type, value: mod.increment_value, basis: mod.basis, percentMode: mod.percent_mode,
        totals: { basic: tot.basic, gross: tot.gross, ctc: tot.ctc, computed: tot.computedEmployees, employees: tot.totalEmployees, incrementMonthly: tot.incrementMonthly, incrementPct: tot.incrementPct },
        currentBasicTotal: r.totals.current.basic.n ? r.totals.current.basic.total : null, calcStatus, missingInfo: [...new Set(base)],
        eligible: blockers.length === 0, blockers,
        eligibleBasicOnly: allowTest && allTest && basicOnlyBlockers.length === 0, basicOnlyBlockers,
      };
    });
    return { fy: r.fy, financialYears: r.lists.financialYears, employees: r.rows.map((e) => ({ code: e.code, name: e.name })), allowTestApproval: allowTest, isTestData: isTest, allTestScope: allTest, testEmployees, realEmployees, provisionalRules: provisional, formulas: Object.values(fs).map((f) => ({ component: f.component, label: f.label, method: f.method, status: f.status, stage: f.stage, stageLabel: f.stageLabel })), formulaBlocks, approvers: appr.map((u) => ({ id: u.id, name: u.full_name, role: u.role_name })), settings: r.settings, modules };
  }

  function approveModel(body, scope = {}) {
    const fy = body.fy || '';
    const eff = String(body.effectiveDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff)) throw new Error('An effective date (YYYY-MM-DD) is required - it is not assumed.');
    const day = new Date(eff + 'T00:00:00Z'); // 2026-02-30 and 2026-13-01 have the right shape but are not dates
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== eff || day.getUTCFullYear() < 1900 || day.getUTCFullYear() > 2100) throw new Error(`Effective date ${eff} is not a valid calendar date.`);
    const by = String(body.approvedBy || '').trim();
    if (!by) throw new Error('Approver name is required.');
    const basicOnly = !!body.basicOnly;
    const el = approvalEligibility(fy, scope.ov);
    const mod = el.modules.find((m) => m.moduleId === Number(body.moduleId));
    if (!mod) throw new Error('Unknown module');
    const why = (a) => a.slice(0, 6).join('; ') + (a.length > 6 ? ' (+' + (a.length - 6) + ' more)' : '');
    if (basicOnly) { if (!mod.eligibleBasicOnly) throw new Error('Basic-only TEST approval is not possible: ' + why(mod.basicOnlyBlockers)); }
    else if (!mod.eligible) throw new Error('Module cannot be approved: ' + why(mod.blockers));
    const status = el.isTestData ? 'TEST APPROVED' : 'APPROVED';
    const sim = simulate({ fy: el.fy, codes: scope.codes, adjust: scope.adjust, ...(scope.ov || {}) });
    const idx = sim.modules.findIndex((m) => m.id === mod.moduleId);
    const settings = getSettings();
    const formulaSnap = Object.keys(FORMULA).map((c) => { const f = formulaState(c); return { component: c, method: f.method, status: f.status, decidedBy: f.decidedBy, decidedAt: f.decidedAt }; });
    const provisional = basicOnly ? 0 : (requiredFormulas(sim.modules[idx]).some((k) => !fOk(formulaSnap.find((f) => f.component === k).status)) ? 1 : 0);
    if (!scope.codes && !scope.adjust) { // the same results approved again for the same date would only create a second set of identical orders
      const same = one("SELECT id FROM sim_approvals WHERE fy = ? AND module_id = ? AND module_name = ? AND effective_date = ? AND is_test = ? AND basic_only = ? AND module_json = ? AND status IN ('APPROVED','TEST APPROVED')",
        [el.fy, mod.moduleId, mod.name, eff, el.isTestData ? 1 : 0, basicOnly ? 1 : 0, JSON.stringify(sim.modules[idx])]);
      if (same) throw new Error(`${mod.name} is already approved for FY ${el.fy} effective ${eff} (approval #${same.id}). No duplicate approval or increment orders were created.`);
    }
    db.exec('BEGIN');
    try {
      const id = Number(run('INSERT INTO sim_approvals (fy, module_id, module_name, module_json, settings_json, effective_date, approved_by, is_test, provisional, status, basic_only) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [el.fy, mod.moduleId, mod.name, JSON.stringify(sim.modules[idx]), JSON.stringify({ ...sim.settings, formulas: formulaSnap, matrix: sim.matrix }), eff, by, el.isTestData ? 1 : 0, provisional, status, basicOnly ? 1 : 0]).lastInsertRowid);
      run("UPDATE sim_approvals SET status = 'SUPERSEDED', superseded_by = ? WHERE fy = ? AND is_test = ? AND status IN ('APPROVED','TEST APPROVED') AND id <> ?", [id, el.fy, el.isTestData ? 1 : 0, id]);
      sim.rows.forEach((e) => {
        const x = e.modules[idx];
        const basisPct = x.currentBasisValue ? Math.round((x.increment / x.currentBasisValue) * 1000000) / 10000 : null;
        run('INSERT INTO sim_approval_lines (approval_id, empcode, emp_name, grade, prev_basic, prev_gross, prev_ctc, calc_basic, calc_gross, calc_ctc, increment_amount, increment_pct, approved_basic, approved_gross, approved_ctc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [id, e.code, e.name, e.grade, e.current.basic, e.current.gross, e.current.ctc, x.basic, basicOnly ? null : x.gross, basicOnly ? null : x.ctc, x.increment, x.pct ?? basisPct, x.basic, basicOnly ? null : x.gross, basicOnly ? null : x.ctc]);
      });
      run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Approve', 'Increment model', ?)", [`${by} approved ${mod.name} for FY ${el.fy} effective ${eff} - status ${status}${basicOnly ? ' (Basic only; Gross/CTC not approved)' : ''}${provisional ? ' [Gross/CTC from provisional rules]' : ''}${el.isTestData ? ' - TESTING ONLY, not a company approval' : ''}`]);
      db.exec('COMMIT');
      return { approvalId: id, status, employees: sim.rows.length, isTest: !!el.isTestData, provisional: !!provisional, basicOnly };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  /** "Approved By" must be an active user whose role may approve (same rule as the approval wizard) */
  function approverNamed(name) {
    const wanted = String(name || '').trim().toLowerCase();
    if (!wanted) throw new Error('Approver name is required.');
    const allowed = [...authorisedApprovers().users, ...query("SELECT id, full_name, role_name, department FROM users WHERE status = 1 AND lower(role_name) LIKE '%administrator%'")];
    const user = allowed.find((u) => u.full_name.toLowerCase() === wanted);
    if (!user) throw new Error(`"${String(name).trim()}" is not an authorised approver. Authorised: ${allowed.map((u) => u.full_name + ' (' + u.role_name + ')').join(', ') || 'none - add an HR user first'}.`);
    return user;
  }
  const recordApprover = (approvalId, user) => run('UPDATE sim_approvals SET approver_user_id = ? WHERE id = ?', [user.id, approvalId]);

  function approvalsList() {
    const rows = query(`SELECT a.*,
      (SELECT COUNT(*) FROM sim_approval_lines l WHERE l.approval_id = a.id) AS employees,
      (SELECT SUM(prev_basic) FROM sim_approval_lines l WHERE l.approval_id = a.id) AS total_prev_basic,
      (SELECT SUM(approved_basic) FROM sim_approval_lines l WHERE l.approval_id = a.id) AS total_basic,
      (SELECT SUM(approved_gross) FROM sim_approval_lines l WHERE l.approval_id = a.id) AS total_gross,
      (SELECT SUM(approved_ctc) FROM sim_approval_lines l WHERE l.approval_id = a.id) AS total_ctc
      FROM sim_approvals a ORDER BY a.id DESC`);
    const masterCodes = new Set(query('SELECT empcode FROM src_employee_master').map((m) => String(m.empcode)));
    rows.forEach((a) => {
      const codes = query('SELECT empcode FROM sim_approval_lines WHERE approval_id = ?', [a.id]).map((l) => String(l.empcode));
      a.employeesStillInData = codes.filter((x) => masterCodes.has(x)).length;
      a.stale = codes.length > 0 && a.employeesStillInData === 0;
      a.total_increment = a.total_basic != null && a.total_prev_basic != null ? Math.round((a.total_basic - a.total_prev_basic) * 100) / 100 : null;
      a.increment_pct = a.total_prev_basic ? Math.round(((a.total_basic - a.total_prev_basic) / a.total_prev_basic) * 10000) / 100 : null;
    });
    return { approvals: rows, current: rows.find((a) => a.status === 'APPROVED' || a.status === 'TEST APPROVED') || null };
  }
  function ordersFor(approvalId) {
    const list = approvalsList();
    const a = approvalId ? list.approvals.find((x) => x.id === Number(approvalId)) : list.current;
    if (!a) return { approval: null, lines: [] };
    return { approval: { ...a, module: JSON.parse(a.module_json || '{}') }, lines: query('SELECT * FROM sim_approval_lines WHERE approval_id = ? ORDER BY empcode', [a.id]) };
  }

  // ---- TEST employee validation report + explicit TEST value entry (company records can never be edited here)
  const TEST_FIELDS = [['Dept', 'Department'], ['Dept_category', 'Department category'], ['Qualification', 'Qualification'], ['cost_type', 'Cost type']];
  function testValidation() {
    const ctx = matrixContext();
    const masters = new Map(masterRows().map((m) => [m.empcode, m]));
    const latest = latestBy(salaryAsc());
    const employees = [...latest.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((code) => {
      const m = masters.get(code) || null, s = latest.get(code);
      const test = !!m && isTestMaster(m);
      const gradeNum = m ? toNum(m.grade) : null;
      const missing = [];
      if (!m) missing.push('Not in Employee Master');
      else {
        TEST_FIELDS.forEach(([k, label]) => { if (blank(m[k])) missing.push(label); });
        { const gc = scale.gradeCheck(m.grade, ctx.grades); if (gc.error) missing.push(gc.code === 'MISSING' ? 'Grade' : 'Grade (' + gc.message + ')'); }
      }
      if (toNum(s.appraisal_score) === null) missing.push('Appraisal score not available');
      return { empcode: code, name: m ? m.NAME : s.EmpName, dataset: test ? 'Test dataset' : (m ? 'Company dataset' : 'Salary data only'), editable: test,
        values: m ? { Dept: m.Dept, Dept_category: m.Dept_category, Qualification: m.Qualification, cost_type: m.cost_type, grade: m.grade } : null,
        rank: s.rank, rankConfirmed: false, missing, complete: missing.length === 0 };
    });
    return { employees, grades: [...ctx.grades].sort((a, b) => a - b), note: 'rank is the employee rank; the appraisal score is a separate field.' };
  }
  function editTestEmployee(body) {
    const code = String(body.empcode || '').trim();
    const m = masterRows().find((x) => x.empcode === code);
    if (!m) throw new Error('Employee ' + code + ' is not in the Employee Master');
    if (!isTestMaster(m)) throw new Error('Only TEST employee records can be edited here. ' + code + ' is a company record and is protected.');
    const sets = [], vals = [], changed = [];
    TEST_FIELDS.forEach(([k, label]) => {
      if (body[k] === undefined || body[k] === null || String(body[k]).trim() === '') return;
      const v = String(body[k]).trim();
      if (v.length > 60) throw new Error(label + ' is too long');
      sets.push(`"${k}" = ?`); vals.push(v); changed.push(label + '=' + v);
    });
    if (body.grade !== undefined && body.grade !== null && String(body.grade).trim() !== '') {
      const gc = scale.gradeCheck(body.grade, matrixContext().grades);
      if (gc.error) throw new Error(gc.message);
      const g = gc.value;
      sets.push('"grade" = ?'); vals.push(g.toFixed(1)); changed.push('grade=' + g.toFixed(1));
    }
    if (!sets.length) throw new Error('No values supplied');
    run(`UPDATE src_employee_master SET ${sets.join(', ')} WHERE empcode = ? AND id = ?`, [...vals, code, m.id]);
    run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Update', 'TEST employee master', ?)", [`TEST values entered for ${code} ${m.NAME}: ${changed.join(', ')} (administrator-entered test data, not company information)`]);
    syncLegacyReadModel();
    return { success: true, empcode: code, changed };
  }

  const fmtInr = (v) => (v === null || v === undefined ? '—' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  function letterHtml(a, l) {
    const mark = a.is_test || a.provisional || a.basic_only ? '<div class="wm">' + (a.is_test ? 'TEST APPROVED - TESTING ONLY' : '') + (a.basic_only ? ' · Basic only - Gross/CTC not approved' : '') + (a.is_test && a.provisional ? ' · ' : '') + (a.provisional ? 'PROVISIONAL - Gross/CTC rules not HR-approved' : '') + '</div>' : '';
    const pct = l.increment_pct === null || l.increment_pct === undefined ? '—' : Number(l.increment_pct).toFixed(2) + '%';
    return `<div class="letter">${mark}<div class="bar"><img src="/tvs-logo.png" alt="TVS"><div><h1>TVS Sensing Solutions</h1><small>Increment Order</small></div></div>
      <p class="r">Date of issue: ${new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
      <p><b>${esc(l.emp_name)}</b><br/>Employee Code: ${esc(l.empcode)}${l.grade ? '<br/>Grade: ' + esc(l.grade) : ''}</p>
      <p>Your salary has been revised for the financial year <b>${esc(a.fy)}</b>, with effect from <b>${esc(a.effective_date)}</b>, as follows (monthly):</p>
      <table><thead><tr><th></th><th>Previous</th><th>Revised</th></tr></thead><tbody>
      <tr><td>Basic</td><td>${fmtInr(l.prev_basic)}</td><td>${fmtInr(l.approved_basic)}</td></tr>
      <tr><td>Gross</td><td>${fmtInr(l.prev_gross)}</td><td>${l.approved_gross === null || l.approved_gross === undefined ? 'Not Approved – TEST' : fmtInr(l.approved_gross)}</td></tr>
      <tr><td>CTC</td><td>${fmtInr(l.prev_ctc)}</td><td>${l.approved_ctc === null || l.approved_ctc === undefined ? 'Not Approved – TEST' : fmtInr(l.approved_ctc)}</td></tr></tbody></table>
      <p>Increment on the basis component: <b>${fmtInr(l.increment_amount)}</b> (${pct}). Approved model: ${esc(a.module_name)} · approved by ${esc(a.approved_by)} on ${esc(String(a.approved_at).slice(0, 10))}.</p>
      <div class="sig"><div>Employee signature</div><div>Authorised signatory</div></div></div>`;
  }
  const letterPage = (a, lines, title) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:Segoe UI,Arial,sans-serif;color:#16415F;margin:0;background:#fff}.letter{position:relative;max-width:760px;margin:0 auto;padding:36px 40px;page-break-after:always;min-height:900px}
    .bar{display:flex;gap:14px;align-items:center;border-bottom:3px solid #0076BC;padding-bottom:10px;margin-bottom:18px}.bar img{height:44px}h1{font-size:20px;margin:0;color:#0076BC}small{color:#4F6F86}.r{text-align:right}
    table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #C9DCEA;padding:8px 12px;text-align:right}th{background:#E6F2FA}td:first-child,th:first-child{text-align:left}
    .sig{display:flex;justify-content:space-between;margin-top:90px}.sig div{border-top:1px solid #4F6F86;padding-top:6px;width:42%;text-align:center;color:#4F6F86}
    .wm{position:absolute;top:14px;right:18px;background:#FFF6E0;border:1px solid #F3D68A;color:#7A5200;padding:4px 10px;border-radius:6px;font-size:11px;font-weight:700}
    .np{position:sticky;top:0;background:#fff;padding:8px 14px;border-bottom:1px solid #C9DCEA}.np button{padding:6px 14px;background:#0076BC;color:#fff;border:0;border-radius:6px;cursor:pointer}
    @media print{.np{display:none}.letter{min-height:auto}}</style></head><body><div class="np"><button onclick="window.print()">Print / Save as PDF</button></div>${lines.map((l) => letterHtml(a, l)).join('')}</body></html>`;

  // ------------------------------------------------------------------ http
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 25 * 1024 * 1024) { reject(new Error('Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
  const filtersOf = (u) => ({ fy: u.searchParams.get('fy') || '', dept: u.searchParams.get('dept') || '', grade: u.searchParams.get('grade') || '', cost: u.searchParams.get('cost') || '', q: u.searchParams.get('q') || '', all: u.searchParams.get('all') === '1' });

  async function handle(req, res, u) {
    const p = u.pathname;
    try {
      if (p === '/api/sim/meta') {
        return writeJson(res, 200, { ...distinctValues(), modules: query('SELECT * FROM sim_modules ORDER BY id'), settings: Object.fromEntries(Object.entries(getSettings()).map(([k, v]) => [k, v.value])), components: Object.entries(COMPONENTS).map(([k, c]) => ({ key: k, label: c.label, unit: c.unit })), rulesForHr: RULES_FOR_HR, reconciliation: reconciliation() });
      }
      if (p === '/api/sim/run') return writeJson(res, 200, simulate(filtersOf(u)));
      if (p === '/api/sim/employee-master') return writeJson(res, 200, employeeMasterPage({ q: u.searchParams.get('q') || '', dept: u.searchParams.get('dept') || '', grade: u.searchParams.get('grade') || '', cost: u.searchParams.get('cost') || '', dataset: u.searchParams.get('dataset') || '', status: u.searchParams.get('status') || '', salaryOnly: u.searchParams.get('salaryOnly') === '1' }));
      if (p === '/api/sim/promotion-history') return writeJson(res, 200, promotionPage({ q: u.searchParams.get('q') || '', emp: u.searchParams.get('emp') || '', fy: u.searchParams.get('fy') || '', scope: u.searchParams.get('scope') || 'salary' }));
      if (p === '/api/sim/appraisal-history') return writeJson(res, 200, appraisalPage({ q: u.searchParams.get('q') || '', fy: u.searchParams.get('fy') || '' }));
      if (p === '/api/sim/comparison') return writeJson(res, 200, comparisonPage(u.searchParams.get('fy') || ''));
      if (p === '/api/sim/consistency') return writeJson(res, 200, consistencyReport());
      if (p === '/api/sim/approval-eligibility') return writeJson(res, 200, approvalEligibility(u.searchParams.get('fy') || ''));
      if (p === '/api/sim/approvals') return writeJson(res, 200, approvalsList());
      if (p === '/api/sim/orders') return writeJson(res, 200, ordersFor(u.searchParams.get('approval')));
      if (p === '/api/sim/orders/letter' || p === '/api/sim/orders/print') {
        const o = ordersFor(u.searchParams.get('approval'));
        if (!o.approval) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('No approved model - no increment orders exist.'); }
        const only = u.searchParams.get('emp');
        const lines = only ? o.lines.filter((l) => l.empcode === only) : o.lines;
        if (!lines.length) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('No order for that employee.'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(letterPage(o.approval, lines, only ? 'Increment Order ' + only : 'Increment Orders'));
      }
      if (p === '/api/sim/approve' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const user = approverNamed(body.approvedBy);
        const result = approveModel({ ...body, approvedBy: user.full_name });
        recordApprover(result.approvalId, user);
        return writeJson(res, 200, result);
      }
      if (p === '/api/sim/test-validation') return writeJson(res, 200, testValidation());
      if (p === '/api/sim/test-employee' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        return writeJson(res, 200, editTestEmployee(body));
      }
      if (p === '/api/sim/formulas') return writeJson(res, 200, formulasPage());
      if (p === '/api/sim/formula-approval' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        return writeJson(res, 200, decideFormula(body));
      }
      if (p === '/api/sim/formula-verification') {
        const active = calc.verifyFormulas(query('SELECT * FROM src_salary_history'));
        let company = null;
        try {
          const f2 = path.join(__dirname, 'company-data', 'emp_ctc.csv');
          if (fs.existsSync(f2)) { const rows = parseCsv(fs.readFileSync(f2, 'utf8')); const hd = rows[0]; company = calc.verifyFormulas(rows.slice(1).map((l) => Object.fromEntries(hd.map((c, i) => [c.trim(), l[i] === '' ? null : l[i]])))); }
        } catch (e) { company = null; }
        return writeJson(res, 200, { activeDataset: active, companyReference: company, note: 'Counts show how many imported records each formula reproduces. Only the confirmed definitions are applied automatically; everything else needs configuration and HR approval.' });
      }
      if (p === '/api/sim/current-salary') return writeJson(res, 200, currentSalary(u.searchParams.get('fy') || null));
      if (p === '/api/sim/readiness') return writeJson(res, 200, readiness());
      if (p === '/api/sim/salary-validation') return writeJson(res, 200, salaryValidation());
      if (p === '/api/sim/salary-history') return writeJson(res, 200, { columns: SALARY_COLS, rows: salaryHistory(shFilters(u)), financialYears: distinctValues().financialYears });
      if (p === '/api/sim/salary-history.xlsx') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="TVS_Salary_History.xlsx"' });
        return res.end(salaryHistoryXlsx(shFilters(u)));
      }
      if (p === '/api/sim/salary-history-report') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(salaryHistoryReport(shFilters(u))); }
      if (p === '/api/sim/import-csv' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        let text, name;
        if (body.text) { text = body.text; name = body.fileName; }
        else {
          const full = path.resolve(__dirname, body.path || 'company-data/emp_ctc.csv');
          if (!full.startsWith(path.resolve(__dirname) + path.sep)) throw new Error('CSV path must be inside the project folder');
          text = fs.readFileSync(full, 'utf8'); name = path.basename(full);
        }
        const out = importSalaryCsv(text, name); syncLegacyReadModel(); return writeJson(res, 200, out);
      }
      if (p === '/api/sim/reconciliation') return writeJson(res, 200, { ...reconciliation(), issues: query('SELECT * FROM import_issues WHERE batch_id = (SELECT MAX(id) FROM import_batches) ORDER BY id LIMIT 500') });
      if (p === '/api/sim/export.xlsx') {
        const buf = exportXlsx(filtersOf(u));
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="TVS_Salary_Simulation.xlsx"' });
        return res.end(buf);
      }
      if (p === '/api/sim/report') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(reportHtml(filtersOf(u))); }
      if (p === '/api/sim/import-promotion-csv' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const text = body.text !== undefined ? String(body.text) : (body.base64 ? Buffer.from(body.base64, 'base64').toString('utf8') : null);
        if (text === null) throw new Error('Provide the CSV text');
        if (!body.confirm) return writeJson(res, 200, analysePromotionCsv(text, body.fileName));
        const out = importPromotionCsv(text, body.fileName); syncLegacyReadModel(); return writeJson(res, 200, out);
      }
      if (p === '/api/sim/import-master-csv' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const text = body.text !== undefined ? String(body.text) : (body.base64 ? Buffer.from(body.base64, 'base64').toString('utf8') : null);
        if (text === null) throw new Error('Provide the CSV text');
        if (!body.confirm) return writeJson(res, 200, analyseMasterCsv(text, body.fileName));
        const out = importMasterCsv(text, body.fileName); syncLegacyReadModel(); return writeJson(res, 200, out);
      }
      if (p === '/api/sim/import' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (/\.csv$/i.test(body.fileName || body.path || '')) throw new Error('CSV files are not workbooks. Employee Master CSVs are imported with preview and confirmation (/api/sim/import-master-csv); the .xlsx workbook import is unchanged.');
        let buf;
        if (body.base64) buf = Buffer.from(body.base64, 'base64');
        else if (body.path) buf = fs.readFileSync(body.path);
        else throw new Error('Provide base64 file content or a path');
        // preview:true = validate and report exactly what would happen, saving nothing
        const out = importWorkbook(buf, body.fileName || path.basename(body.path || 'Book8.xlsx'), { dryRun: !!body.preview, updateMaster: Array.isArray(body.updateMaster) ? body.updateMaster : [] });
        if (!body.preview) syncLegacyReadModel();
        return writeJson(res, 200, out);
      }
      if (p === '/api/sim/modules' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        for (const m of body.modules || []) {
          if (!['PERCENT', 'FIXED'].includes(m.increment_type)) throw new Error('increment_type must be PERCENT or FIXED');
          if (!COMPONENTS[m.basis]) throw new Error('Unknown salary basis ' + m.basis);
          if (!['MATRIX', 'MATRIX_START'].includes(m.percent_mode || 'MATRIX')) throw new Error('Unknown percent_mode');
          const val = m.increment_value === '' || m.increment_value === null || m.increment_value === undefined ? null : Number(m.increment_value);
          if (val !== null && (!Number.isFinite(val) || val < 0)) throw new Error('Increment value must be a non-negative number');
          run('UPDATE sim_modules SET name = ?, increment_type = ?, increment_value = ?, basis = ?, percent_mode = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [String(m.name || `Module ${m.id}`), m.increment_type, val, m.basis, m.percent_mode || 'MATRIX', m.is_active === 0 ? 0 : 1, Number(m.id)]);
        }
        return writeJson(res, 200, { success: true, modules: query('SELECT * FROM sim_modules ORDER BY id') });
      }
      if (p === '/api/sim/settings' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const allowed = { basic_method: ['NOT_CONFIGURED', 'DELTA', 'PROPORTIONAL'], gross_method: ['NOT_CONFIGURED', 'GROSS_COMPONENTS', 'DELTA', 'PROPORTIONAL'], ...calc.METHOD_OPTIONS, rounding: ['NONE', 'RUPEE', 'TEN'], allow_test_approval: ['0', '1'], increment_check_base: ['PREVIOUS_GROSS', 'CURRENT_GROSS', 'PREVIOUS_BASIC', 'CURRENT_BASIC', 'PREVIOUS_CTC', 'CURRENT_CTC', 'NONE'] };
        for (const [k, v] of Object.entries(body.settings || {})) {
          if (['pf_rate', 'esi_rate', 'bonus_rate'].includes(k)) { if (!(v === '' || (String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100))) throw new Error(`${k} must be a percentage between 0 and 100`); continue; }
          if (!allowed[k] || !allowed[k].includes(v)) throw new Error(`Invalid setting ${k}=${v}`);
        }
        const actor = String(body.changedBy || 'Administrator').slice(0, 80);
        for (const [k, v] of Object.entries(body.settings || {})) applySetting(k, v, actor);
        return writeJson(res, 200, { success: true });
      }
      if (p === '/api/sim/score-upload/template') {
        const fy = u.searchParams.get('fy') || '', fmt = u.searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
        const out = scoreTemplate(fy, fmt);
        res.writeHead(200, { 'Content-Type': fmt === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="Appraisal_Score_Template_${fy}.${fmt}"` });
        return res.end(out);
      }
      if (p === '/api/sim/score-upload/history') return writeJson(res, 200, scoreHistory(u.searchParams.get('fy') || ''));
      if (p === '/api/sim/score-upload/batch') return writeJson(res, 200, scoreBatch(u.searchParams.get('id')));
      if (p === '/api/sim/score-upload/users') return writeJson(res, 200, { users: query('SELECT id, full_name, role_name FROM users WHERE status = 1 ORDER BY full_name'), correctors: authorisedApprovers() });
      if ((p === '/api/sim/score-upload/preview' || p === '/api/sim/score-upload/confirm') && req.method === 'POST') {
        // the same importer for preview (writes nothing) and confirmation; the file is validated again on confirmation
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const apply = p.endsWith('/confirm'), update = body.update === true;
        if (!String(body.fy || '').trim()) throw new Error('Select the financial year of the scores');
        if (update) authoriseScoreCorrection(body.userId, body.reason);
        if (apply && !body.userId) throw new Error('Select who is uploading the scores');
        const result = importScores(scoreRowsOf(body), String(body.fileName || 'scores'), { apply, update, fy: String(body.fy).trim(), userId: body.userId, reason: body.reason, fileType: body.xlsx ? 'Excel' : 'CSV' });
        if (apply) syncLegacyReadModel();
        return writeJson(res, 200, result);
      }
      if (p === '/api/sim/appraisal-score-csv' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (body.update === true) authoriseScoreCorrection(body.userId, body.reason); // a stored score is never replaced without an authorised correction
        const result = importScoresCsv(String(body.csv || ''), body.fileName, { apply: body.apply === true, update: body.update === true, userId: body.userId, reason: body.reason });
        if (body.apply === true) syncLegacyReadModel();
        return writeJson(res, 200, result);
      }
      return writeJson(res, 404, { error: 'Unknown simulation endpoint' });
    } catch (e) {
      return writeJson(res, 400, { error: e.message });
    }
  }

  // one-time: CTC = Gross + PF + ESI + Bonus (confirmed definition) replaces the earlier placeholder CTC methods (DELTA / PROPORTIONAL)
  if (!one("SELECT 1 x FROM sim_settings WHERE key = 'migrated_ctc_components'")) {
    run("INSERT INTO sim_settings (key, value, approved, note) VALUES ('migrated_ctc_components', '1', 0, 'ctc_method moved to COMPONENTS (confirmed definition)')");
    const curCtc = one("SELECT value FROM sim_settings WHERE key = 'ctc_method'");
    if (!curCtc || curCtc.value !== 'COMPONENTS') applySetting('ctc_method', 'COMPONENTS', 'System (new salary-structure engine)');
  }

  return { SALARY_COLS, empData, employeeMasterPage, STATUS, classifyEmployee, compOf, withScaleCheck, configuredRanges, configuredGrades, COMPONENTS, importScoresCsv, importScores, scoreRowsOf, scoreTemplate, scoreHistory, scoreBatch, authoriseScoreCorrection, approverNamed, recordApprover, approveModel, approvalEligibility, authorisedApprovers, requiredFormulas, fOk, formulaState_: formulaState, FORMULA, getSettings, ordersFor, approvalsList, letterPage, handle, formulaState, decideFormula, syncLegacyReadModel, consistencyReport, readiness, currentSalary, simulate, importWorkbook, importSalaryCsv, analyseMasterCsv, importMasterCsv, analysePromotionCsv, importPromotionCsv, salaryValidation, matrixPercent, matrixContext, reconciliation };
};
