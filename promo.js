/**
 * Promotion History & Career Progression API (read-only; only indexes are created).
 * Sources (see docs/PROMOTION_DASHBOARD_MAPPING.md): src_employee_master, src_promotion_history, src_salary_history, grades.
 * A promotion = a higher grade in a later recorded grade event of the same employee. Salary increments, designation changes and
 * department transfers are never used. Nothing is invented: unknown years are "missing", un-recorded years between two records
 * are "carried forward" and labelled as such, and exact promotion dates are reported as not recorded.
 */
const XLSX = require('xlsx');

const { proposedGrade, gradeCheck } = require('./scale');

module.exports = function createPromo({ db, query, one, run, writeJson }) {
  const empData = require('./employeedata')({ query }); // same grade source and exclusion rule as every other module
  // ---- indexes (no data is touched)
  db.exec('CREATE INDEX IF NOT EXISTS idx_promo_emp ON src_promotion_history(empcode, increment_date)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_master_emp ON src_employee_master(empcode)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_salary_emp ON src_salary_history("EmpCode", "Increment_Date")');

  const FY_RE = /^(\d{4})-(\d{2})$/;
  const fyNum = (s) => { const m = FY_RE.exec(String(s ?? '').trim()); return m ? Number(m[1]) : null; };
  const fyLabel = (n) => `${n}-${String(n + 1).slice(-2)}`;
  const gradeNum = (g) => { if (g === null || g === undefined || String(g).trim() === '') return null; const n = Number(String(g).trim()); return Number.isFinite(n) ? n : null; };
  const gFmt = (n) => (n === null || n === undefined ? null : n.toFixed(1));
  const UNASSIGNED = 'Unassigned';
  const STATUS = {
    PROMOTED: 'Promoted within selected period',
    NOT_PROMOTED: 'Not promoted in selected period',
    NO_HISTORY: 'No promotion history recorded',
    INCOMPLETE: 'Incomplete promotion history',
  };

  // ------------------------------------------------------------------ build every employee record once (cached until the data changes)
  let cache = null;
  const signature = () => JSON.stringify([one('SELECT COUNT(*) n, COALESCE(MAX(id),0) m FROM src_promotion_history'), one('SELECT COUNT(*) n, COALESCE(MAX(id),0) m FROM src_employee_master'), one('SELECT COUNT(*) n, COALESCE(MAX(id),0) m FROM src_salary_history'), one('SELECT COUNT(*) n, COALESCE(MAX(id),0) m FROM grades'),
    // contents that decide grades and exclusions: a corrected grade (updated in place) must refresh the cache
    one("SELECT group_concat(empcode || ':' || COALESCE(grade, ''), ',') g FROM (SELECT empcode, grade FROM src_employee_master ORDER BY id)"), one("SELECT group_concat(grade_value || ':' || is_active, ',') g FROM (SELECT grade_value, is_active FROM grades ORDER BY id)")]);
  function build() {
    const sig = signature();
    if (cache && cache.sig === sig) return cache.data;
    const masters = new Map(query('SELECT empcode, NAME, grade, DOP, dop_iso, Dept, Dept_category FROM src_employee_master ORDER BY id').map((m) => [String(m.empcode).trim(), m]));
    const promoRows = query('SELECT empcode, increment_date, grade, is_present FROM src_promotion_history ORDER BY empcode, id');
    const salRows = query('SELECT "EmpCode" c, "Increment_Date" f, "EmpName" n, Active a FROM src_salary_history ORDER BY id');
    const scale = [...new Set(query('SELECT grade_value FROM grades WHERE is_active = 1').map((g) => Number(g.grade_value)))].sort((a, b) => a - b);

    const byCode = new Map();
    const ensure = (code) => { if (!byCode.has(code)) byCode.set(code, { code, rows: [], present: [], invalid: 0, salary: [] }); return byCode.get(code); };
    masters.forEach((_, c) => ensure(c));
    promoRows.forEach((p) => {
      const e = ensure(String(p.empcode).trim());
      if (p.is_present) { const g = gradeNum(p.grade); if (g !== null) e.present.push(g); else e.invalid++; return; }
      const n = fyNum(p.increment_date), g = gradeNum(p.grade);
      if (n === null || g === null) { e.invalid++; return; }
      e.rows.push({ n, g });
    });
    let latestFy = 0;
    salRows.forEach((s) => { const e = ensure(String(s.c).trim()); const n = fyNum(s.f); if (n !== null) { e.salary.push({ n, name: s.n, active: s.a }); latestFy = Math.max(latestFy, n); } });
    promoRows.forEach((p) => { const n = fyNum(p.increment_date); if (n !== null) latestFy = Math.max(latestFy, n); });

    const employees = [];
    for (const e of byCode.values()) {
      const m = masters.get(e.code) || null;
      // one record per FY; conflicting duplicates are flagged and the first one is used
      const per = new Map(); let conflicts = 0, duplicates = 0;
      e.rows.forEach((r) => { if (!per.has(r.n)) per.set(r.n, r); else if (per.get(r.n).g !== r.g) conflicts++; else duplicates++; });
      const records = [...per.values()].sort((a, b) => a.n - b.n);
      const events = [];
      records.forEach((r, i) => {
        if (i === 0) return;
        const prev = records[i - 1];
        if (r.g > prev.g) events.push({ type: 'promotion', n: r.n, fy: fyLabel(r.n), previousGrade: gFmt(prev.g), newGrade: gFmt(r.g), previousFy: fyLabel(prev.n), effectiveDate: null, effectiveNote: 'Exact effective date is not recorded; the record applies from financial year ' + fyLabel(r.n), verified: !conflicts, previousDesignation: null, newDesignation: null });
        else if (r.g < prev.g) events.push({ type: 'decrease', n: r.n, fy: fyLabel(r.n), previousGrade: gFmt(prev.g), newGrade: gFmt(r.g), previousFy: fyLabel(prev.n), effectiveDate: null, verified: false });
      });
      const last = records[records.length - 1] || null;
      const presentG = e.present.length ? e.present[e.present.length - 1] : null;
      const sal = e.salary.sort((a, b) => a.n - b.n);
      const lastSal = sal[sal.length - 1] || null;
      const masterG = m ? gradeNum(m.grade) : null;
      // ONE grade for every module (decision 2026-12-11): the employee's grade is the Employee Master grade. The latest grade in the
      // promotion history is shown as history and any difference is flagged - it is never used in its place.
      const latestPromoG = last ? last.g : presentG;
      const currentG = masterG;
      employees.push({
        code: e.code, inMaster: !!m, name: (m && m.NAME) || (lastSal && lastSal.name) || null, dept: (m && m.Dept) || UNASSIGNED,
        dopIso: m ? m.dop_iso : null, dop: m ? m.DOP : null, masterGrade: masterG, currentGrade: currentG, latestPromotionGrade: latestPromoG,
        records, events, presentGrade: presentG, conflicts, duplicates, invalid: e.invalid, hasSalary: sal.length > 0,
        active: lastSal ? String(lastSal.active || '').trim().toUpperCase() !== 'N' : true, inactiveKnown: !!lastSal,
        masterGradeDiffers: masterG !== null && latestPromoG !== null && Math.abs(masterG - latestPromoG) > 1e-9,
      });
    }
    employees.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
    const fyAll = [...new Set(employees.flatMap((e) => e.records.map((r) => r.n)).concat(salRows.map((s) => fyNum(s.f)).filter((x) => x !== null)))].sort((a, b) => a - b);
    // employees whose master data needs correction are excluded from every promotion figure; their history stays viewable (byCode)
    const exMap = empData.excludedMap(null);
    employees.forEach((e) => { e.excluded = exMap.get(String(e.code)) || null; });
    const active = employees.filter((e) => !e.excluded);
    const excluded = employees.filter((e) => e.excluded).map((e) => ({ code: e.code, name: e.name, dept: e.dept, reason: e.excluded }));
    const data = { employees: active, excluded, byCode: new Map(employees.map((e) => [e.code, e])), latestFy, fyAll, scale, departments: [...new Set(active.map((e) => e.dept))].sort() };
    cache = { sig, data };
    return data;
  }

  // ------------------------------------------------------------------ proposed grade of the next appraisal year (the ONE place it is decided)
  // HR has not configured a promotion eligibility rule, so nobody is assumed to be eligible and no grade is stepped up.
  // When HR defines the rule, evaluate it here: every screen and report that shows a proposed grade uses proposedGradeOf().
  const promotionEligible = () => false;
  /**
   * Latest valid historical grade up to financial year n: the most recent dated record whose grade is in the grade master. The undated
   * "Present" snapshot is used only when there is no such record. The company data has no promotion status (rejected / cancelled)
   * and no exact date: a record applies from its financial year.
   */
  function latestValidGrade(e, d, n) {
    const valid = (g) => g !== null && !gradeCheck(g, d.scale).error;
    const rec = [...e.records].reverse().find((r) => r.n <= n && valid(r.g));
    if (rec) return { grade: gFmt(rec.g), fy: fyLabel(rec.n) };
    return valid(e.presentGrade) ? { grade: gFmt(e.presentGrade), fy: null } : { grade: null, fy: null };
  }
  /** proposal made from financial year `fy` for the next one; null when the employee is unknown */
  function proposedGradeOf(code, fy) {
    const d = build(), e = d.byCode.get(String(code).trim());
    if (!e) return null;
    const hist = latestValidGrade(e, d, fyNum(fy) ?? d.latestFy);
    return { master: gFmt(e.masterGrade), historical: hist.grade, historicalFy: hist.fy, ...proposedGrade(gFmt(e.masterGrade), hist.grade, d.scale, promotionEligible(e)) };
  }

  // ------------------------------------------------------------------ period + classification
  function period(d, q) {
    const to = fyNum(q.to) ?? d.latestFy;
    const from = fyNum(q.from) ?? (to - 4);
    return from <= to ? { from, to } : { from: to, to: from };
  }
  /** is the history able to prove what happened in the whole period? returns the reasons it cannot */
  function incompleteReasons(e, d, p) {
    const why = [];
    if (e.records.length < 2) why.push('Only ' + e.records.length + ' dated grade record' + (e.records.length === 1 ? '' : 's') + ' - a grade change cannot be established');
    if (e.conflicts) why.push(e.conflicts + ' conflicting duplicate record(s) for the same financial year');
    if (e.invalid) why.push(e.invalid + ' record(s) with an invalid financial year or grade were ignored');
    if (e.records.length) {
      const first = e.records[0], last = e.records[e.records.length - 1];
      if (first.n > p.from) why.push('History starts in FY ' + fyLabel(first.n) + ', after the period start (' + fyLabel(p.from) + ')');
      const coversTo = last.n >= d.latestFy || (e.presentGrade !== null && Math.abs(e.presentGrade - last.g) < 1e-9) ? d.latestFy : last.n;
      if (coversTo < p.to) why.push('History ends in FY ' + fyLabel(last.n) + ', before the period end (' + fyLabel(p.to) + ')');
    }
    return why;
  }
  function classify(e, d, p) {
    const inPeriod = e.events.filter((x) => x.type === 'promotion' && x.verified && x.n >= p.from && x.n <= p.to);
    const reasons = incompleteReasons(e, d, p);
    let status;
    if (!e.records.length) status = 'NO_HISTORY';
    else if (inPeriod.length) status = 'PROMOTED';
    else if (reasons.length) status = 'INCOMPLETE';
    else status = 'NOT_PROMOTED';
    const promos = e.events.filter((x) => x.type === 'promotion');
    const lastPromo = promos[promos.length - 1] || null;
    return { status, statusLabel: STATUS[status], reasons: status === 'INCOMPLETE' ? reasons : (status === 'NO_HISTORY' ? ['No dated promotion record exists for this employee' + (e.presentGrade !== null ? ' (only a "Present" grade snapshot)' : '')] : []), promotionsInPeriod: inPeriod.length, totalPromotions: promos.length, lastPromotionFy: lastPromo ? lastPromo.fy : null, lastPromotionN: lastPromo ? lastPromo.n : null };
  }

  // ------------------------------------------------------------------ filters
  function population(d, q) {
    const p = period(d, q);
    const text = String(q.q || '').toLowerCase().trim();
    const grade = q.grade ? gradeNum(q.grade) : null;
    let rows = d.employees.map((e) => ({ e, c: classify(e, d, p) }));
    const deptRows = rows.filter(({ e }) => !q.dept || e.dept === q.dept);
    rows = deptRows.filter(({ e, c }) => (grade === null || (e.currentGrade !== null && Math.abs(e.currentGrade - grade) < 1e-9))
      && (!q.status || c.status === q.status)
      && (!text || e.code.toLowerCase().includes(text) || String(e.name || '').toLowerCase().includes(text) || e.dept.toLowerCase().includes(text) || (e.currentGrade !== null && gFmt(e.currentGrade).includes(text))));
    return { p, rows, deptRows };
  }
  const registerRow = ({ e, c }) => ({
    code: e.code, name: e.name, dept: e.dept, inMaster: e.inMaster, active: e.active, masterGrade: gFmt(e.masterGrade), currentGrade: gFmt(e.currentGrade), masterGradeDiffers: !!e.masterGradeDiffers,
    status: c.status, statusLabel: c.statusLabel, reasons: c.reasons, promotionsInPeriod: c.promotionsInPeriod, totalPromotions: c.totalPromotions, lastPromotionFy: c.lastPromotionFy,
    firstRecordFy: e.records.length ? fyLabel(e.records[0].n) : null, lastRecordFy: e.records.length ? fyLabel(e.records[e.records.length - 1].n) : null, records: e.records.length,
  });
  const meta = (d) => ({ financialYears: d.fyAll.map(fyLabel), latestFy: d.latestFy ? fyLabel(d.latestFy) : null, departments: d.departments, grades: [...new Set(d.employees.map((e) => e.currentGrade).filter((g) => g !== null))].sort((a, b) => a - b).map(gFmt), gradeScale: d.scale.map(gFmt) });

  // ------------------------------------------------------------------ API 1: summary
  function summary(q) {
    const d = build(), { p, rows, deptRows } = population(d, q);
    const count = (st) => rows.filter((r) => r.c.status === st).length;
    const allInDept = deptRows;
    return {
      period: { from: fyLabel(p.from), to: fyLabel(p.to), isDefault: !q.from && !q.to }, filters: { dept: q.dept || '', grade: q.grade || '', status: q.status || '', q: q.q || '' },
      totals: { employeesInScope: rows.length, employeesInDepartment: allInDept.length, employeesAll: d.employees.length, excludedDataCorrection: d.excluded.length },
      excludedEmployees: d.excluded,
      kpi: {
        activeEmployees: rows.filter((r) => r.e.active).length,
        promotedInPeriod: count('PROMOTED'), notPromoted: count('NOT_PROMOTED'), noHistory: count('NO_HISTORY'), incomplete: count('INCOMPLETE'),
        promotionEvents: rows.reduce((a, r) => a + r.c.promotionsInPeriod, 0), promotionEventsAllTime: rows.reduce((a, r) => a + r.c.totalPromotions, 0),
      },
      dataQuality: {
        notInMaster: rows.filter((r) => !r.e.inMaster).length, masterGradeDiffers: rows.filter((r) => r.e.masterGradeDiffers).length,
        gradeDecreases: rows.reduce((a, r) => a + r.e.events.filter((x) => x.type === 'decrease').length, 0), conflictingDuplicates: rows.reduce((a, r) => a + r.e.conflicts, 0), invalidRows: rows.reduce((a, r) => a + r.e.invalid, 0),
        inactive: rows.filter((r) => !r.e.active).length,
      },
      statusLabels: STATUS,
      definitions: {
        active: 'Employees not flagged Active = N in their latest salary record (employees with no salary record are counted as active).',
        promoted: 'A verified promotion = a higher grade in a later recorded grade event of the same employee within the period. Salary increments, designation changes and transfers are not promotions.',
        notPromoted: 'Complete history covering the whole period and no verified promotion in it.',
        noHistory: 'No dated promotion record exists. These employees are NOT treated as "never promoted".',
        incomplete: 'Records exist but cannot prove what happened in the period (too few records, conflicting duplicates, history starts after the period start or ends before its end).',
      },
      meta: meta(d),
    };
  }

  // ------------------------------------------------------------------ API 2: department-wise
  function departments(q) {
    const d = build(), p = period(d, q);
    const grade = q.grade ? gradeNum(q.grade) : null;
    const map = new Map();
    d.departments.forEach((x) => map.set(x, { dept: x, employees: 0, promoted: 0, notPromoted: 0, noHistory: 0, incomplete: 0, promotionEvents: 0 }));
    d.employees.forEach((e) => {
      if (q.dept && e.dept !== q.dept) return;
      if (grade !== null && !(e.currentGrade !== null && Math.abs(e.currentGrade - grade) < 1e-9)) return;
      const c = classify(e, d, p);
      if (q.status && c.status !== q.status) return;
      const r = map.get(e.dept); r.employees++; r.promotionEvents += c.promotionsInPeriod;
      if (c.status === 'PROMOTED') r.promoted++; else if (c.status === 'NOT_PROMOTED') r.notPromoted++; else if (c.status === 'NO_HISTORY') r.noHistory++; else r.incomplete++;
    });
    const rows = [...map.values()].filter((r) => r.employees > 0).sort((a, b) => b.employees - a.employees || a.dept.localeCompare(b.dept));
    return { period: { from: fyLabel(p.from), to: fyLabel(p.to) }, departments: rows, totalEmployees: rows.reduce((a, r) => a + r.employees, 0) };
  }

  // ------------------------------------------------------------------ yearly grade progression of one employee
  function yearly(e, d, fyList) {
    const recs = e.records, last = recs[recs.length - 1] || null;
    const currentEnd = last && (last.n >= d.latestFy || (e.presentGrade !== null && Math.abs(e.presentGrade - last.g) < 1e-9));
    return fyList.map((n) => {
      const rec = recs.find((r) => r.n === n);
      if (rec) {
        const ev = e.events.find((x) => x.n === n);
        const i = recs.indexOf(rec), prev = i > 0 ? recs[i - 1] : null;
        return { fy: fyLabel(n), grade: gFmt(rec.g), state: 'RECORDED', promoted: !!(ev && ev.type === 'promotion' && ev.verified), decrease: !!(ev && ev.type === 'decrease'), previousGrade: prev ? gFmt(prev.g) : null, newGrade: gFmt(rec.g), effectiveDate: null, verified: !!(ev && ev.type === 'promotion' && ev.verified) };
      }
      const before = [...recs].reverse().find((r) => r.n < n), after = recs.find((r) => r.n > n);
      if (!before) return { fy: fyLabel(n), grade: null, state: 'MISSING', reason: 'No grade is recorded for this or any earlier year' };
      if (after || currentEnd) return { fy: fyLabel(n), grade: gFmt(before.g), state: 'CARRIED', carriedFrom: fyLabel(before.n), promoted: false };
      return { fy: fyLabel(n), grade: null, state: 'MISSING', reason: 'History ends in FY ' + fyLabel(last.n) + '; later years are not recorded' };
    });
  }
  function fyListOf(d, p, codes) {
    let from = p.from;
    const list = []; for (let n = from; n <= p.to; n++) list.push(n);
    return list;
  }

  // ------------------------------------------------------------------ API 3: progression (many employees, chart data)
  function progression(q) {
    const d = build(), p = period(d, q);
    const limit = Math.max(1, Math.min(Number(q.limit) || 10, 50));
    const asked = String(q.codes || '').split(',').map((x) => x.trim()).filter(Boolean);
    const fyList = fyListOf(d, p);
    const found = [], missing = [];
    asked.forEach((c) => { const e = d.byCode.get(c); if (e) found.push(e); else missing.push(c); });
    const used = found.slice(0, limit);
    let list = fyList, trimmedBefore = null;
    if (q.trim === '1' && used.length) {
      const firstData = fyList.findIndex((n) => used.some((e) => e.records.some((r) => r.n <= n)));
      if (firstData > 0) { trimmedBefore = fyLabel(fyList[firstData]); list = fyList.slice(firstData); }
    }
    return {
      period: { from: fyLabel(p.from), to: fyLabel(p.to) }, trimmedBefore, financialYears: list.map(fyLabel), gradeScale: d.scale.map(gFmt), limit, requested: asked.length, shown: used.length, notShownDueToLimit: found.length - used.length, unknownCodes: missing,
      employees: used.map((e) => { const c = classify(e, d, p); return { code: e.code, name: e.name, dept: e.dept, currentGrade: gFmt(e.currentGrade), masterGrade: gFmt(e.masterGrade), status: c.status, statusLabel: c.statusLabel, years: yearly(e, d, list), events: e.events.filter((x) => x.n >= p.from && x.n <= p.to) }; }),
    };
  }

  // ------------------------------------------------------------------ API 4: one employee
  function employee(code) {
    const d = build(), e = d.byCode.get(String(code).trim());
    if (!e) return null;
    const p = { from: Math.min(d.latestFy - 4, e.records.length ? e.records[0].n : d.latestFy), to: d.latestFy };
    const c = classify(e, d, { from: d.latestFy - 4, to: d.latestFy });
    const promos = e.events.filter((x) => x.type === 'promotion');
    const lastPromo = promos[promos.length - 1] || null;
    const fyList = []; for (let n = p.from; n <= p.to; n++) fyList.push(n);
    return {
      code: e.code, name: e.name, inMaster: e.inMaster, dept: e.dept, dateOfJoining: e.dopIso, dop: e.dop, dateNote: 'DOP = date of probation / joining as recorded in the Employee Master', designation: null, designationNote: 'Designation is not part of the imported data',
      active: e.active, masterGrade: gFmt(e.masterGrade), currentGrade: gFmt(e.currentGrade), presentSnapshotGrade: gFmt(e.presentGrade), latestPromotionGrade: gFmt(e.latestPromotionGrade), masterGradeDiffers: !!e.masterGradeDiffers,
      status: c.status, statusLabel: c.statusLabel, statusPeriod: { from: fyLabel(d.latestFy - 4), to: fyLabel(d.latestFy) }, incompleteReasons: c.reasons,
      totalPromotionEvents: promos.length, lastPromotion: lastPromo ? { fy: lastPromo.fy, effectiveDate: null, note: lastPromo.effectiveNote, previousGrade: lastPromo.previousGrade, newGrade: lastPromo.newGrade } : null,
      previousGrade: lastPromo ? lastPromo.previousGrade : (e.records.length > 1 ? gFmt(e.records[e.records.length - 2].g) : null),
      records: e.records.map((r, i) => ({ fy: fyLabel(r.n), grade: gFmt(r.g), previousGrade: i ? gFmt(e.records[i - 1].g) : null, change: i === 0 ? 'first record' : (r.g > e.records[i - 1].g ? 'promotion' : (r.g < e.records[i - 1].g ? 'grade decrease' : 'no change')) })),
      promotions: promos.map((x) => ({ fy: x.fy, effectiveDate: x.effectiveDate, effectiveNote: x.effectiveNote, previousGrade: x.previousGrade, newGrade: x.newGrade, previousDesignation: null, newDesignation: null, verified: x.verified })),
      gradeDecreases: e.events.filter((x) => x.type === 'decrease'),
      yearly: yearly(e, d, fyList), financialYears: fyList.map(fyLabel),
      dataQuality: [
        ...(!e.inMaster ? ['Not in the Employee Master'] : []),
        ...(e.masterGradeDiffers ? [`Employee Master grade ${gFmt(e.masterGrade)} (used by every module) differs from the latest promotion-history grade ${gFmt(e.latestPromotionGrade)} - correct whichever source is wrong`] : []),
        ...(e.conflicts ? [e.conflicts + ' conflicting duplicate record(s)'] : []), ...(e.duplicates ? [e.duplicates + ' identical duplicate record(s) ignored'] : []), ...(e.invalid ? [e.invalid + ' invalid record(s) ignored'] : []),
        ...(e.events.some((x) => x.type === 'decrease') ? ['Grade decrease recorded - not counted as a promotion'] : []),
      ],
    };
  }

  // ------------------------------------------------------------------ Employee Promotion Journey (one employee, queried directly - never loads all records)
  function journeySearch(text) {
    const t = String(text || '').trim();
    if (!t) return { results: [] };
    const like = '%' + t.replace(/[\\%_]/g, '\\$&') + '%', start = like.slice(1);
    return { results: query(`SELECT empcode AS code, NAME AS name, Dept AS dept FROM src_employee_master
      WHERE empcode LIKE ? ESCAPE '\\' OR NAME LIKE ? ESCAPE '\\'
      ORDER BY (lower(empcode) = lower(?) OR lower(NAME) = lower(?)) DESC, (empcode LIKE ? ESCAPE '\\' OR NAME LIKE ? ESCAPE '\\') DESC, CAST(empcode AS INTEGER), empcode LIMIT 10`, [like, like, t, t, start, start]) };
  }
  /** a full calendar date (YYYY-MM-DD or DD-MM-YYYY); order places it within the April-March year only for sorting */
  function calendarDate(s) {
    let m, y, mo, d;
    if ((m = /^(\d{4})-(\d{2})-(\d{2})([ T].*)?$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; } else if ((m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; } else return null;
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || y < 1900 || y > 2100) return null;
    return { order: (mo >= 4 ? y : y - 1) + (mo - 4 + 12) % 12 / 100 + d / 10000, label: t.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) };
  }
  /** splits one employee's source rows into dated records (oldest first, with movement), "Present" snapshots and excluded rows */
  function splitRows(rows) {
    const source = (r) => ({ file: r.file_name || null, row: r.source_row, increment_date: r.increment_date, grade: r.grade });
    const excluded = [], present = [], valid = [], seen = new Map();
    rows.forEach((r) => {
      const fy = String(r.increment_date ?? '').trim();
      if (r.is_present || fy.toLowerCase() === 'present') { present.push({ grade: gFmt(gradeNum(r.grade)), source: source(r) }); excluded.push({ type: 'Present snapshot', reason: '"Present" is a status, not a date', source: source(r) }); return; }
      // a financial year (YYYY-YY) is kept exactly as supplied; a full calendar date is shown as a date and is not mixed into the financial-year charts
      let n = fyNum(fy), label = fy, isDate = false;
      if (n === null || fy !== fyLabel(n)) {
        const cal = calendarDate(fy);
        if (!cal) { excluded.push({ type: 'Invalid', reason: fy ? 'Date Not Available (unrecognised value "' + fy + '")' : 'Date Not Available', source: source(r) }); return; }
        n = cal.order; label = cal.label; isDate = true;
      }
      const key = label + '|' + String(r.grade ?? '').trim();
      if (seen.has(key)) { excluded.push({ type: 'Duplicate', reason: 'Duplicate of source row ' + seen.get(key), source: source(r) }); return; }
      seen.set(key, r.source_row);
      valid.push({ n, fy: label, isDate, grade: gradeNum(r.grade), source: source(r) });
    });
    valid.sort((a, b) => a.n - b.n || a.source.row - b.source.row);
    valid.forEach((e, i) => {
      const prev = i ? valid[i - 1] : null;
      e.prev = prev && prev.n !== e.n && prev.grade !== null ? prev : null;
      e.change = !prev ? 'First recorded grade' : (prev.grade === null || e.grade === null ? 'Cannot compare (grade missing)' : (e.grade > prev.grade ? 'Grade increase' : (e.grade < prev.grade ? 'Grade decrease' : 'No grade change')));
    });
    return { valid, present, excluded };
  }
  const PROMO_SQL = 'SELECT p.id, p.empcode, p.source_row, p.increment_date, p.grade, p.is_present, b.file_name FROM src_promotion_history p LEFT JOIN import_batches b ON b.id = p.batch_id';

  // ------------------------------------------------------------------ Promotion History tab: whole-company view of the same rules
  function everyone() {
    const masters = query('SELECT empcode, NAME, grade, Dept, dop_iso FROM src_employee_master ORDER BY CAST(empcode AS INTEGER), empcode');
    const byCode = new Map(masters.map((m) => [String(m.empcode), []]));
    let unmatched = 0;
    query(PROMO_SQL + ' ORDER BY p.source_row, p.id').forEach((r) => { const list = byCode.get(String(r.empcode)); if (list) list.push(r); else unmatched++; });
    return { unmatched, people: masters.map((m) => ({ code: String(m.empcode), name: m.NAME || null, dept: m.Dept || UNASSIGNED, grade: gFmt(gradeNum(m.grade)), doj: m.dop_iso || null, count: byCode.get(String(m.empcode)).length, ...splitRows(byCode.get(String(m.empcode))) })) };
  }
  /** one summary per employee; "needs verification" = the history and the Employee Master do not agree, or a record looks wrong */
  function summarise(p) {
    const inc = p.valid.filter((e) => e.change === 'Grade increase');
    const last = p.valid.length ? p.valid[p.valid.length - 1] : null;
    const latestGrade = last ? gFmt(last.grade) : null;
    const presentGrade = p.present.length ? p.present[p.present.length - 1].grade : null;
    const warnings = [];
    if (latestGrade !== null && p.grade !== null && latestGrade !== p.grade) warnings.push(`Latest recorded promotion grade ${latestGrade} differs from Employee Master grade ${p.grade}`);
    if (presentGrade !== null && p.grade !== null && presentGrade !== p.grade) warnings.push(`"Present" grade ${presentGrade} differs from Employee Master grade ${p.grade}`);
    if (p.valid.some((e) => e.change === 'Grade decrease')) warnings.push('A grade decrease is recorded');
    if (p.valid.some((e) => e.grade === 0)) warnings.push('Grade 0.0 is recorded in the history');
    const status = !p.valid.length ? 'No Promotion History' : (inc.length ? 'Promoted' : 'No Grade Increase Recorded'); // verification warnings are shown beside the status, never instead of it
    return { code: p.code, name: p.name, dept: p.dept, grade: p.grade, doj: p.doj, sourceRecords: p.count, records: p.valid.length, increases: inc.length, lastIncrease: inc.length ? inc[inc.length - 1].fy : null, latestYear: last ? last.fy : null, latestGrade, presentGrade, warnings, verify: warnings.length > 0, status };
  }
  function analytics() {
    const { people, unmatched } = everyone();
    const events = [];
    people.forEach((p) => p.valid.forEach((e) => events.push({ code: p.code, name: p.name, dept: p.dept, year: e.fy, isDate: e.isDate, previousGrade: e.prev ? gFmt(e.prev.grade) : null, newGrade: gFmt(e.grade), change: e.change })));
    const employees = people.map(summarise);
    const nums = events.filter((e) => !e.isDate).map((e) => fyNum(e.year));
    const years = []; if (nums.length) for (let n = Math.min(...nums); n <= Math.max(...nums); n++) years.push(fyLabel(n));
    const excl = (type) => people.reduce((a, p) => a + p.excluded.filter((x) => x.type === type).length, 0);
    return { totals: { employees: people.length, records: people.reduce((a, p) => a + p.count, 0), dated: events.length, present: excl('Present snapshot'), duplicates: excl('Duplicate'), invalid: excl('Invalid'), unmatched }, years, employees, events };
  }
  const textHit = (value, wanted) => !wanted || String(value || '').toLowerCase().includes(String(wanted).toLowerCase().trim());
  const personFilter = (p, q) => (!q.dept || p.dept === q.dept) && (!q.grade || p.grade === q.grade) && (!q.emp || p.code === q.emp) && textHit(p.code, q.code) && textHit(p.name, q.name) && (!q.q || textHit(p.code, q.q) || textHit(p.name, q.q));
  const remarks = (e) => {
    const out = [e.change === 'Grade increase' ? 'Grade increased' : e.change === 'Grade decrease' ? 'Grade decreased - please verify' : e.change === 'No grade change' ? 'Grade unchanged from the previous record' : e.change === 'First recorded grade' ? 'First recorded grade; previous grade not available' : e.change];
    if (e.grade === 0) out.push('grade 0.0 recorded in source');
    return out.join('; ');
  };
  function detailRows(q) {
    const rows = [];
    everyone().people.filter((p) => personFilter(p, q)).forEach((p) => {
      const base = { code: p.code, name: p.name, dept: p.dept, masterGrade: p.grade };
      p.valid.forEach((e, i) => rows.push({ ...base, serial: i + 1, year: e.fy, previousGrade: e.prev ? gFmt(e.prev.grade) : null, newGrade: gFmt(e.grade), change: e.change, type: 'Dated record', remarks: remarks(e), sourceRow: e.source.row }));
      p.excluded.forEach((x) => rows.push({ ...base, serial: null, year: x.type === 'Present snapshot' ? 'Present' : (String(x.source.increment_date ?? '').trim() || null), previousGrade: null, newGrade: gFmt(gradeNum(x.source.grade)), change: 'Not counted', type: x.type, remarks: x.reason, sourceRow: x.source.row }));
    });
    const out = rows.filter((r) => (!q.type || r.type === q.type) && (!q.year || r.year === q.year) && (!q.change || r.change === q.change));
    const key = ['code', 'name', 'dept', 'year', 'previousGrade', 'newGrade', 'change', 'type'].includes(q.sort) ? q.sort : 'code';
    const dir = q.dir === 'desc' ? -1 : 1;
    out.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }) * dir || a.code.localeCompare(b.code, undefined, { numeric: true }) || String(a.year).localeCompare(String(b.year)));
    return out;
  }
  function send(res, format, name, sheet, data, q) {
    try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Export', ?, ?)", [sheet, `${data.length - 1} row(s) exported as ${format}; filters: ${JSON.stringify(Object.fromEntries(Object.entries(q).filter(([k, v]) => v && !['format', 'page', 'pageSize'].includes(k))))}`]); } catch { /* audit optional */ }
    if (format === 'csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` });
      return res.end('\uFEFF' + data.map((r) => r.map(csvCell).join(',')).join('\r\n'));
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), sheet.slice(0, 31));
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` });
    return res.end(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  }
  const isExport = (q) => q.format === 'csv' || q.format === 'xlsx';
  const NAV = (v) => v ?? 'Not Available';
  const fileSafe = (s) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_');
  function details(res, q) {
    const out = detailRows(q);
    if (!isExport(q)) {
      const pageSize = Math.max(1, Math.min(Number(q.pageSize) || 25, 200)), pages = Math.max(1, Math.ceil(out.length / pageSize)), page = Math.min(Math.max(1, Number(q.page) || 1), pages);
      return writeJson(res, 200, { total: out.length, page, pages, pageSize, rows: out.slice((page - 1) * pageSize, page * pageSize) });
    }
    const head = ['Serial Number', 'Employee Code', 'Employee Name', 'Department', 'Financial Year / Promotion Date', 'Previous Grade', 'New Grade', 'Movement', 'Promotion Remarks', 'Record Type', 'Source Row'];
    const name = q.emp ? 'promotion_journey_' + fileSafe(q.emp) : 'promotion_history' + (q.dept ? '_' + fileSafe(q.dept) : '') + (q.year ? '_' + fileSafe(q.year) : '');
    return send(res, q.format, name, 'Promotion History', [head, ...out.map((r, i) => [q.emp ? r.serial ?? '' : i + 1, r.code, NAV(r.name), r.dept, r.year ?? 'Date Not Available', r.previousGrade ?? 'Previous Grade Not Available', NAV(r.newGrade), r.change, r.remarks, r.type, r.sourceRow])], q);
  }
  function employeeList(res, q) {
    const rows = everyone().people.filter((p) => personFilter(p, q)).map(summarise).filter((e) => !q.status || (q.status === 'Data Requires Verification' ? e.verify : e.status === q.status));
    if (!isExport(q)) return writeJson(res, 200, { total: rows.length, rows });
    const head = ['Employee Code', 'Employee Name', 'Department', 'Date of Joining (DOP)', 'Current Grade (Employee Master)', 'Total Promotions (grade increases)', 'Promotion Records', 'Latest Promotion Financial Year', 'Latest Recorded Promotion Grade', 'Promotion Status', 'Data Requires Verification', 'Verification Notes'];
    return send(res, q.format, 'employees' + (q.dept ? '_' + fileSafe(q.dept) : ''), 'Employee List', [head, ...rows.map((e) => [e.code, NAV(e.name), e.dept, NAV(e.doj), NAV(e.grade), e.increases, e.records, NAV(e.latestYear), NAV(e.latestGrade), e.status, e.verify ? 'Yes' : 'No', e.warnings.join('; ')])], q);
  }

  function journey(code) {
    const c = String(code || '').trim();
    const m = one('SELECT empcode, NAME, grade, DOP, dop_iso, dop_placeholder, Dept, source_row FROM src_employee_master WHERE empcode = ? ORDER BY id LIMIT 1', [c]);
    if (!m) return null;
    const { valid, present, excluded } = splitRows(query(PROMO_SQL + ' WHERE p.empcode = ? ORDER BY p.source_row, p.id', [c]));
    const joinYear = m.dop_iso ? Number(m.dop_iso.slice(0, 4)) : null;
    const events = valid.map((e, i) => {
      const sameYear = valid.filter((x) => x.n === e.n).length > 1;
      const flags = [];
      if (e.grade === null) flags.push('Grade is missing');
      else if (e.grade === 0) flags.push('Grade 0.0 is recorded in the source');
      if (sameYear) flags.push('More than one different grade is recorded for FY ' + e.fy);
      if (joinYear !== null && e.n + 1 < joinYear) flags.push('Recorded before the DOP year (' + joinYear + ')');
      return { year: e.fy, date: e.isDate ? e.fy : null, grade: gFmt(e.grade), previousGrade: e.prev ? gFmt(e.prev.grade) : null, previousYear: e.prev ? e.prev.fy : null, change: e.change, latest: i === valid.length - 1, flags, source: e.source };
    });
    const latest = events.length ? events[events.length - 1] : null;
    const masterG = gradeNum(m.grade);
    const presentG = present.length ? present[present.length - 1].grade : null;
    const discrepancies = [];
    if (masterG === null) discrepancies.push('Grade is not available in Employee Master.');
    if (latest && latest.grade !== null && masterG !== null && Number(latest.grade) !== masterG) discrepancies.push(`Latest dated promotion grade ${latest.grade} (FY ${latest.year}) differs from the Employee Master grade ${gFmt(masterG)}.`);
    if (presentG !== null && masterG !== null && Number(presentG) !== masterG) discrepancies.push(`The "Present" record shows grade ${presentG}; Employee Master shows ${gFmt(masterG)}.`);
    if (presentG !== null && latest && latest.grade !== null && presentG !== latest.grade) discrepancies.push(`The "Present" record shows grade ${presentG}; the latest dated record (FY ${latest.year}) shows ${latest.grade}.`);
    events.forEach((e) => e.flags.forEach((f) => discrepancies.push(`FY ${e.year}: ${f}.`)));
    return {
      employee: { code: m.empcode, name: m.NAME || null, department: m.Dept || null, currentGrade: gFmt(masterG), dateOfJoining: m.dop_iso || null, records: events.length, joiningNote: m.dop_iso ? 'DOP (date of probation) as recorded in Employee Master' : (m.dop_placeholder ? 'DOP is the placeholder 9999-09-09 (unknown)' : 'DOP is not recorded'), totalPromotions: events.filter((e) => e.change === 'Grade increase').length, gradeIncreases: events.filter((e) => e.change === 'Grade increase').length, masterSourceRow: m.source_row },
      joining: { date: m.dop_iso || null, year: joinYear, grade: null, gradeNote: 'The grade at joining is not recorded in the imported data' },
      events, latest: latest ? { year: latest.year, grade: latest.grade } : null, present, excluded, discrepancies,
    };
  }

  // ------------------------------------------------------------------ API 5: search
  function search(q) {
    const d = build(), { rows } = population(d, { ...q, status: '', from: q.from, to: q.to });
    const limit = Math.max(1, Math.min(Number(q.limit) || 20, 100));
    return { total: rows.length, shown: Math.min(rows.length, limit), results: rows.slice(0, limit).map((r) => ({ code: r.e.code, name: r.e.name, dept: r.e.dept, currentGrade: gFmt(r.e.currentGrade), status: r.c.status, statusLabel: r.c.statusLabel })) };
  }

  // ------------------------------------------------------------------ API 6: register (server-side pagination / sorting / filtering)
  const SORTS = {
    code: (a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }), name: (a, b) => String(a.name || '').localeCompare(String(b.name || '')), dept: (a, b) => a.dept.localeCompare(b.dept),
    grade: (a, b) => (Number(a.currentGrade) || 0) - (Number(b.currentGrade) || 0), status: (a, b) => a.statusLabel.localeCompare(b.statusLabel), events: (a, b) => a.totalPromotions - b.totalPromotions,
    lastPromotion: (a, b) => String(a.lastPromotionFy || '').localeCompare(String(b.lastPromotionFy || '')), records: (a, b) => a.records - b.records,
  };
  function registerAll(q) {
    const d = build(), { p, rows, deptRows } = population(d, q);
    const out = rows.map(registerRow);
    const key = SORTS[q.sort] ? q.sort : 'code';
    out.sort((a, b) => SORTS[key](a, b) * (q.dir === 'desc' ? -1 : 1) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    return { out, p, totalInDepartment: deptRows.length, totalAll: d.employees.length };
  }
  function register(q) {
    const { out, p, totalInDepartment, totalAll } = registerAll(q);
    const pageSize = Math.max(1, Math.min(Number(q.pageSize) || 25, 200));
    const pages = Math.max(1, Math.ceil(out.length / pageSize)), page = Math.min(Math.max(1, Number(q.page) || 1), pages);
    return { period: { from: fyLabel(p.from), to: fyLabel(p.to) }, total: out.length, totalInDepartment, totalAll, page, pages, pageSize, sort: SORTS[q.sort] ? q.sort : 'code', dir: q.dir === 'desc' ? 'desc' : 'asc', rows: out.slice((page - 1) * pageSize, page * pageSize) };
  }

  // ------------------------------------------------------------------ export (all matching rows, not just the visible page)
  function exportRows(q) {
    const { out } = registerAll({ ...q, sort: q.sort || 'code' });
    const NA = 'Not available';
    const head = ['Employee Code', 'Employee Name', 'Department', 'Master Grade', 'Current Grade (promotion history)', 'Promotion Status', 'Promotions in Period', 'Total Promotion Events', 'Last Promotion FY', 'First Record FY', 'Last Record FY', 'Dated Grade Records', 'Why History Is Incomplete / Missing', 'In Employee Master', 'Active'];
    const rows = out.map((r) => [r.code, r.name ?? NA, r.dept, r.masterGrade ?? NA, r.currentGrade ?? NA, r.statusLabel, r.promotionsInPeriod, r.totalPromotions, r.lastPromotionFy ?? 'None recorded', r.firstRecordFy ?? NA, r.lastRecordFy ?? NA, r.records, r.reasons.join('; '), r.inMaster ? 'Yes' : 'No', r.active ? 'Yes' : 'No']);
    return { head, rows };
  }
  const csvCell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

  function handle(req, res, u) {
    try {
      const p = u.pathname, g = (k) => u.searchParams.get(k) || '';
      const q = { trim: g('trim'), from: g('from'), to: g('to'), dept: g('dept'), grade: g('grade'), status: g('status'), q: g('q'), codes: g('codes'), limit: g('limit'), page: g('page'), pageSize: g('pageSize'), sort: g('sort'), dir: g('dir') };
      if (p === '/api/promo/summary') return writeJson(res, 200, summary(q));
      if (p === '/api/promo/departments') return writeJson(res, 200, departments(q));
      if (p === '/api/promo/progression') return writeJson(res, 200, progression(q));
      if (p === '/api/promo/analytics') return writeJson(res, 200, analytics());
      if (p === '/api/promo/details' || p === '/api/promo/employee-list') { const f = Object.fromEntries(['q', 'code', 'name', 'emp', 'dept', 'grade', 'status', 'year', 'change', 'type', 'sort', 'dir', 'page', 'pageSize', 'format'].map((k) => [k, g(k)])); return p === '/api/promo/details' ? details(res, f) : employeeList(res, f); }
      if (p === '/api/promo/journey-search') return writeJson(res, 200, journeySearch(g('q')));
      if (p.startsWith('/api/promo/journey/')) { const r = journey(decodeURIComponent(p.slice('/api/promo/journey/'.length))); return r ? writeJson(res, 200, r) : writeJson(res, 404, { error: 'Employee code not found in Employee Master' }); }
      if (p === '/api/promo/search') return writeJson(res, 200, search(q));
      if (p === '/api/promo/register') return writeJson(res, 200, register(q));
      if (p.startsWith('/api/promo/employee/')) { const r = employee(decodeURIComponent(p.slice('/api/promo/employee/'.length))); return r ? writeJson(res, 200, r) : writeJson(res, 404, { error: 'Employee code not found' }); }
      if (p === '/api/promo/export') {
        const fmt = g('format') === 'xlsx' ? 'xlsx' : 'csv';
        const { head, rows } = exportRows(q);
        try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (1, 'Export', 'Promotion register', ?)", [`${rows.length} employee row(s) exported as ${fmt}; filters: ${JSON.stringify({ dept: q.dept, grade: q.grade, status: q.status, q: q.q, from: q.from, to: q.to })}`]); } catch { /* audit optional */ }
        if (fmt === 'csv') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="promotion_register.csv"' });
          return res.end('﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'));
        }
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...rows]), 'Promotion Register');
        const d = build(), per = period(d, q);
        const codes = rows.map((r) => r[0]), fyList = fyListOf(d, per);
        const prog = [['Employee Code', 'Employee Name', 'Department', 'Financial Year', 'Grade', 'State', 'Promotion (verified)', 'Previous Grade', 'New Grade', 'Effective Date']];
        codes.forEach((c) => { const e = d.byCode.get(c); yearly(e, d, fyList).forEach((y) => prog.push([c, e.name ?? 'Not available', e.dept, y.fy, y.grade ?? 'Missing', y.state === 'CARRIED' ? 'Carried forward from ' + y.carriedFrom : (y.state === 'MISSING' ? 'Missing - ' + y.reason : 'Recorded'), y.promoted ? 'Yes' : 'No', y.previousGrade ?? '', y.newGrade ?? '', 'Not recorded (FY ' + y.fy + ')'])); });
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(prog), 'Yearly Grade Progression');
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="promotion_register.xlsx"' });
        return res.end(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      }
      return writeJson(res, 404, { error: 'Unknown promotion endpoint' });
    } catch (e) { return writeJson(res, 500, { error: e.message }); }
  }
  return { handle, summary, departments, progression, employee, search, register, build, journey, journeySearch, yearly, proposedGradeOf }; // yearly: read-only grade-per-FY helper, also used by the Employee History & Approval Report
};
