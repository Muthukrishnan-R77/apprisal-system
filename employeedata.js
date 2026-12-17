'use strict';
/**
 * Common employee data retrieval layer - the ONE place that decides where each employee attribute comes from.
 *
 *   Field                    Source (existing tables - nothing is copied or duplicated)
 *   -----------------------  --------------------------------------------------------------------------------------
 *   Employee Code (key)      src_employee_master.empcode  ⟷  src_salary_history."EmpCode"  (trimmed, exact match)
 *   Employee Name            src_employee_master.NAME (salary "EmpName" only when the code is not in the master)
 *   Department / category    src_employee_master.Dept / Dept_category
 *   Cost type, qualification src_employee_master.cost_type / Qualification
 *   Date of Probation        src_employee_master.DOP (dop_iso; 9/9/9999 = unknown placeholder)
 *   Employee Grade           src_employee_master.grade          <- decided by HR/user 2026-12-11 for ALL modules
 *   Appraisal Score          src_salary_history.appraisal_score for the financial year (NEVER the "rank" column)
 *   Employee Rank            src_salary_history.rank (shown separately, never used as a score)
 *   Employment Status        src_salary_history."Active"
 *   Salary components        src_salary_history (one record per employee per financial year)
 *   Promotion history        src_promotion_history (history only; its latest / "Present" grade is NOT the increment grade)
 *   Designation, Date of Joining: not present in the company data - reported as not available, never assumed.
 *
 * Grades are validated against the configured grade master (table grades) by scale.js. Nothing here writes to the database.
 *
 * EXCLUSION (decision 2026-12-11): an employee whose master data is present but invalid ("Master data that needs correction":
 * grade not in the configured grade scale, grade not a number, duplicate master or salary record, non-numeric stored score)
 * is EXCLUDED from every calculation - salary simulation, appraisal, increment and promotion figures and all totals.
 * The exclusion is a RULE evaluated on the current data, never a stored flag: no record is deleted, moved, copied or changed,
 * and the employee is re-included automatically (exactly once - the record is the same one) as soon as the data is valid.
 */
const scale = require('./scale');

const SOURCE = {
  grade: 'src_employee_master.grade',
  score: 'src_salary_history.appraisal_score',
  salary: 'src_salary_history',
  master: 'src_employee_master',
};
const key = (v) => (v === null || v === undefined ? '' : String(v).trim());
const blank = (v) => v === null || v === undefined || String(v).trim() === '' || String(v).trim().toUpperCase() === 'NULL';
const toNum = (v) => { if (blank(v)) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

module.exports = function createEmployeeData({ query }) {
  const gradeScale = () => [...new Set(query('SELECT grade_value FROM grades WHERE is_active = 1').map((g) => Number(g.grade_value)).filter(Number.isFinite))].sort((a, b) => a - b);

  /** the grade of a master record, with its validation against the configured grade master */
  function gradeOf(m, grades) {
    if (!m) return { raw: null, value: null, valid: false, code: 'NOT_IN_MASTER', message: 'Employee code is not in the Employee Master', source: SOURCE.grade };
    const g = scale.gradeCheck(m.grade, grades || gradeScale(), null);
    return g.error ? { raw: m.grade, value: null, valid: false, code: g.code, message: g.message, source: SOURCE.grade } : { raw: m.grade, value: g.value, valid: true, code: 'OK', message: null, source: SOURCE.grade };
  }

  function masterMap() {
    const rows = query('SELECT m.*, b.file_name AS batch_name FROM src_employee_master m LEFT JOIN import_batches b ON b.id = m.batch_id ORDER BY m.id');
    const map = new Map(), duplicates = [];
    rows.forEach((m) => { const c = key(m.empcode); if (map.has(c)) duplicates.push(c); else map.set(c, m); }); // first record wins; duplicates are reported, never merged
    return { map, duplicates: [...new Set(duplicates)] };
  }

  function salaryFor(fy) {
    const rows = fy ? query('SELECT * FROM src_salary_history WHERE "Increment_Date" = ? ORDER BY id', [fy]) : [];
    const byCode = new Map(), count = new Map();
    rows.forEach((r) => { const c = key(r.EmpCode); count.set(c, (count.get(c) || 0) + 1); if (!byCode.has(c)) byCode.set(c, r); });
    return { byCode, count };
  }

  /**
   * Every employee for a financial year: all master employees plus any salary code that is not in the master.
   * @returns {Map<string, object>} code -> record
   */
  function load(fy) {
    const grades = gradeScale();
    const { map: masters, duplicates } = masterMap();
    const { byCode, count } = salaryFor(fy);
    const codes = [...new Set([...masters.keys(), ...byCode.keys()])];
    const out = new Map();
    for (const code of codes) {
      const m = masters.get(code) || null, s = byCode.get(code) || null;
      const grade = gradeOf(m, grades);
      const score = toNum(s ? s.appraisal_score : null);
      const reasons = [];
      if (m && blank(m.grade)) { /* a blank grade is MISSING data (reported, not excluded) */ } else if (m && !grade.valid) reasons.push('Employee Grade: ' + grade.message);
      if (duplicates.includes(code)) reasons.push('Employee Master: the employee code appears more than once');
      if ((count.get(code) || 0) > 1) reasons.push(`Salary record: ${count.get(code)} records for ${fy}; one is expected`);
      if (s && !blank(s.appraisal_score) && score === null) reasons.push(`Appraisal Score: stored value "${s.appraisal_score}" is not a number`);
      out.set(code, {
        exclusion: reasons.length ? { reason: reasons.join(' | '), reasons } : null,
        code, inMaster: !!m, master: m, salary: s, hasSalary: !!s, dupSalary: (count.get(code) || 0) > 1 ? count.get(code) : 0, dupMaster: duplicates.includes(code),
        name: m ? m.NAME : (s ? s.EmpName : null), department: m?.Dept ?? null, deptCategory: m?.Dept_category ?? null, costType: m?.cost_type ?? null, qualification: m?.Qualification ?? null,
        dop: m ? (m.dop_placeholder ? 'Unknown (9/9/9999)' : m.dop_iso) : (s ? s.DOP : null), isTest: !!m && String(m.batch_name || '').startsWith('TEST'),
        grade: m ? m.grade : null, gradeCheck: grade,
        score, scoreRaw: s ? s.appraisal_score : null, scoreSource: SOURCE.score, rank: s ? s.rank : null, active: s ? s.Active : null,
      });
    }
    return out;
  }

  /**
   * What is GENUINELY missing (must be supplied) versus present-but-invalid (must be corrected at the source or configured by HR).
   * Each item names the employee, the field and the source table.
   */
  function dataStatus(fy) {
    const emps = [...load(fy).values()];
    const item = (e, field, source, issue) => ({ code: e.code, name: e.name, field, source, issue });
    const missing = [], invalid = [];
    for (const e of emps) {
      if (e.hasSalary && !e.inMaster) missing.push(item(e, 'Employee Master record (grade, department)', SOURCE.master, 'Salary record exists but the employee code is not in the Employee Master'));
      if (e.inMaster && !e.hasSalary) missing.push(item(e, `Salary record for ${fy}`, SOURCE.salary, `No salary record for financial year ${fy}`));
      if (e.inMaster && blank(e.grade)) missing.push(item(e, 'Employee Grade', SOURCE.grade, 'Grade is blank in the Employee Master'));
      else if (e.inMaster && !e.gradeCheck.valid) invalid.push(item(e, 'Employee Grade', SOURCE.grade, e.gradeCheck.message));
      if (e.hasSalary && blank(e.scoreRaw)) missing.push(item(e, 'Appraisal Score', SOURCE.score, `No appraisal score stored for ${fy} (employee rank is not used as a score)`));
      else if (e.hasSalary && e.score === null) invalid.push(item(e, 'Appraisal Score', SOURCE.score, `Stored appraisal score "${e.scoreRaw}" is not a number`));
      if (e.dupSalary) invalid.push(item(e, 'Salary record', SOURCE.salary, `${e.dupSalary} salary records for ${fy}; one is expected`));
      if (e.dupMaster) invalid.push(item(e, 'Employee Master record', SOURCE.master, 'Employee code appears more than once in the Employee Master'));
    }
    const count = (list, field) => list.filter((x) => x.field === field).length;
    const excluded = emps.filter((e) => e.exclusion).map((e) => ({ code: e.code, name: e.name, department: e.department, grade: e.grade, score: e.score, reason: e.exclusion.reason, source: SOURCE.master }));
    return {
      fy, employees: emps.length, excluded, active: emps.length - excluded.length, inMaster: emps.filter((e) => e.inMaster).length, withSalary: emps.filter((e) => e.hasSalary).length,
      gradesFromMaster: emps.filter((e) => e.inMaster && !blank(e.grade)).length, scoresFromData: emps.filter((e) => e.hasSalary && e.score !== null).length,
      missing, invalid,
      needsUpload: { grades: missing.filter((x) => x.source === SOURCE.master || x.field === 'Employee Grade').length, scores: count(missing, 'Appraisal Score') },
      sources: SOURCE,
    };
  }

  /** codes excluded from calculations (master-level rules when no financial year is given) */
  const excludedMap = (fy) => new Map([...load(fy || null).values()].filter((e) => e.exclusion).map((e) => [e.code, e.exclusion.reason]));

  return { load, dataStatus, gradeOf, gradeScale, excludedMap, SOURCE };
};
module.exports.SOURCE = SOURCE;
