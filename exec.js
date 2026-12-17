/**
 * Executive Dashboard data API (read-only). Every figure comes from the imported source tables:
 *   src_salary_history  - annual CTC1/2/3, Gross, increment % (one record per employee per financial year)
 *   src_employee_master - department and grade (matched on employee code)
 *   src_promotion_history - one row per increment event with the grade held from that date
 * Nothing here writes to the database.
 */
const XLSX = require('xlsx');

module.exports = function createExec({ query, one, writeJson }) {
  const empData = require('./employeedata')({ query }); // same exclusion rule as Salary Simulation and Promotion
  const num = (v) => { if (v === null || v === undefined || String(v).trim() === '') return null; const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  // salary components the dashboard can total. CTC1/2/3 are annual in the imported records; Gross and Basic are monthly, shown x 12
  const BASIS = { CTC1: { col: 'CTC1', times: 1, label: 'CTC1' }, CTC2: { col: 'CTC2', times: 1, label: 'CTC2' }, CTC3: { col: 'CTC3', times: 1, label: 'CTC3' }, GROSS: { col: 'Gross', times: 12, label: 'Gross' }, BASIC: { col: 'Basic', times: 12, label: 'Basic' } };
  const basisKey = (k) => (BASIS[k] ? k : 'CTC1');
  const annual = (r, k) => { if (!r) return null; const v = num(r[BASIS[k].col]); return v === null ? null : v * BASIS[k].times; };
  // a promotion is a grade increase over the previous recorded grade (the same rule as the Promotion History page)
  const isIncrease = (prev, grade) => prev !== null && grade !== null && Number(grade) > Number(prev);
  const UNASSIGNED = 'Unassigned';
  const fyStart = (fy) => { const m = /^(\d{4})-\d{2}$/.exec(String(fy || '').trim()); return m ? Number(m[1]) : null; };
  const validFy = (fy) => fyStart(fy) !== null;
  const gradeKey = (g) => (g === null || g === undefined || String(g).trim() === '' ? null : String(g).trim());
  const round2 = (v) => Math.round(v * 100) / 100;

  function load() {
    // employees whose master data needs correction are left out of every total until it is corrected (their records are untouched)
    const exMap = empData.excludedMap(null);
    const excluded = [...exMap.keys()];
    const masters = new Map(query('SELECT empcode, NAME, grade, Dept FROM src_employee_master').filter((m) => !exMap.has(String(m.empcode))).map((m) => [String(m.empcode), m]));
    // one salary record per employee per FY (if a FY is repeated the first stored record is used - the same record the Salary Simulation uses)
    const salMap = new Map();
    query('SELECT * FROM src_salary_history ORDER BY id').forEach((r) => { const k = r.EmpCode + '|' + r.Increment_Date; if (validFy(r.Increment_Date) && !salMap.has(k)) salMap.set(k, r); });
    const sal = [...salMap.values()].filter((r) => !exMap.has(String(r.EmpCode)));
    const promoRaw = query('SELECT empcode, increment_date, grade FROM src_promotion_history ORDER BY empcode, source_row');
    const events = new Map(); // empcode -> [{fy, grade}] sorted by FY, " Present" snapshot rows are not events
    promoRaw.forEach((p) => {
      const fy = String(p.increment_date || '').trim();
      if (!validFy(fy)) return;
      const k = String(p.empcode);
      if (exMap.has(k)) return;
      if (!events.has(k)) events.set(k, new Map());
      events.get(k).set(fy, gradeKey(p.grade));
    });
    return { masters, sal, events, excluded };
  }

  const deptOf = (masters, code) => { const m = masters.get(String(code)); return m && m.Dept ? m.Dept : UNASSIGNED; };
  const nameOf = (masters, code, fallback) => { const m = masters.get(String(code)); return (m && m.NAME) || fallback || null; };

  /** every increment event: from promotion history (grade held from that FY) and salary history (Incre_Per > 0), one per employee per FY */
  function buildEvents(d, basis) {
    const key = new Map();
    const salBy = new Map(d.sal.map((r) => [r.EmpCode + '|' + r.Increment_Date, r]));
    const ctcOf = (code, fy) => annual(salBy.get(code + '|' + fy), basis);
    const prevFy = (code, fy) => { const y = fyStart(fy); const p = `${y - 1}-${String(y).slice(-2)}`; return p; };
    for (const [code, byFy] of d.events) {
      const fys = [...byFy.keys()].sort();
      fys.forEach((fy, i) => {
        const grade = byFy.get(fy), prev = i > 0 ? byFy.get(fys[i - 1]) : null;
        const promoted = isIncrease(prev, grade);
        key.set(code + '|' + fy, { code, fy, source: 'Promotion History', promoted, prevGrade: prev, grade, incrPct: null });
      });
    }
    d.sal.forEach((r) => {
      const pct = num(r.Incre_Per), amt = num(r.Incre_amt);
      if (!((pct !== null && pct > 0) || (amt !== null && amt > 0))) return;
      const k = r.EmpCode + '|' + r.Increment_Date;
      const e = key.get(k);
      if (e) { e.incrPct = pct; e.source = 'Promotion History + Salary History'; }
      else key.set(k, { code: r.EmpCode, fy: r.Increment_Date, source: 'Salary History', promoted: false, prevGrade: null, grade: gradeKey(d.masters.get(String(r.EmpCode))?.grade), incrPct: pct });
    });
    const out = [...key.values()].map((e) => ({
      ...e, name: nameOf(d.masters, e.code, salBy.get(e.code + '|' + e.fy)?.EmpName), dept: deptOf(d.masters, e.code),
      type: e.promoted ? 'Promotion' : 'Increment', prevCtc: ctcOf(e.code, prevFy(e.code, e.fy)), revCtc: ctcOf(e.code, e.fy),
    }));
    out.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
    return out;
  }

  function summary(f) {
    const d = load();
    const basis = basisKey(f.basis);
    const allFys = [...new Set([...d.sal.map((r) => r.Increment_Date), ...[...d.events.values()].flatMap((m) => [...m.keys()])])].sort();
    const salFys = [...new Set(d.sal.map((r) => r.Increment_Date))].sort();
    const fy = f.fy && allFys.includes(f.fy) ? f.fy : '';
    const dept = f.dept || '';
    // cost scope: the chosen FY, or - for "All Years" - the latest year that has salary data (annual figures of different years are never summed)
    const costFy = fy || salFys[salFys.length - 1] || '';
    const inDept = (code) => !dept || deptOf(d.masters, code) === dept;
    const costRows = d.sal.filter((r) => r.Increment_Date === costFy && inDept(r.EmpCode));
    const withCtc = costRows.filter((r) => annual(r, basis) !== null);
    const notes = [];
    if (costFy && costRows.length > withCtc.length) notes.push(`${costRows.length - withCtc.length} employee(s) have no ${basis} value in FY ${costFy} and are left out of cost totals.`);
    const unmatched = costRows.filter((r) => !d.masters.has(String(r.EmpCode)));
    if (unmatched.length) notes.push(`${unmatched.length} employee(s) with salary records are not in the Employee Master (${unmatched.map((r) => r.EmpCode).join(', ')}); they appear under "${UNASSIGNED}" for department and grade.`);
    if (!costFy) notes.push('Salary data is pending: headcount comes from the Employee Master; cost, payroll and increment figures are unavailable (not zero).');
    else if (!fy) notes.push(`"All Years": cost and headcount cards/charts show the latest year with salary data (FY ${costFy || '—'}); promotions and increments cover every year.`);

    const ev = buildEvents(d, basis).filter((e) => inDept(e.code));
    const evScope = fy ? ev.filter((e) => e.fy === fy) : ev;
    const promotions = evScope.filter((e) => e.type === 'Promotion');
    const promoted = new Set(promotions.map((e) => e.code)).size; // unique employees
    const active = costRows.filter((r) => String(r.Active || '').trim().toUpperCase() === 'Y').length;
    const pcts = (fy ? d.sal.filter((r) => r.Increment_Date === fy) : d.sal).filter((r) => inDept(r.EmpCode)).map((r) => num(r.Incre_Per)).filter((v) => v !== null && v > 0);

    const scored = costRows.filter((r) => num(r.appraisal_score) !== null).length;
    if (costFy && scored < costRows.length) notes.push(`Appraisal score pending for ${costRows.length - scored} of ${costRows.length} employee(s) in FY ${costFy}.`);
    const sumComp = (k) => {
      const rows = costRows.filter((r) => annual(r, k) !== null);
      return rows.length ? round2(rows.reduce((a, r) => a + annual(r, k), 0)) : null;
    };
    const kpis = {
      costFy, scored,
      employees: costFy ? costRows.length : [...d.masters.keys()].filter(inDept).length, employeesInMaster: d.masters.size, excludedDataCorrection: d.excluded.length,
      ctc: withCtc.length ? round2(withCtc.reduce((a, r) => a + annual(r, basis), 0)) : null, ctcCovered: withCtc.length, active,
      ctc1: sumComp('CTC1'), ctc2: sumComp('CTC2'),
      payroll: costRows.filter((r) => num(r.Gross) !== null).length ? round2(costRows.reduce((a, r) => a + (num(r.Gross) || 0) * 12, 0)) : null,
      promoted, promotionEvents: promotions.length, promotedScope: fy || 'All years',
      avgIncrement: pcts.length ? round2(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null, avgIncrementN: pcts.length,
    };

    // chart 1 - department cost / headcount (department filter is applied via inDept, so it shows the chosen department only)
    const dm = new Map();
    costRows.forEach((r) => { const k = deptOf(d.masters, r.EmpCode); const c = dm.get(k) || { dept: k, employees: 0, cost: 0, costN: 0 }; c.employees++; if (annual(r, basis) !== null) { c.cost += annual(r, basis); c.costN++; } dm.set(k, c); });
    if (!costFy) d.masters.forEach((m, code) => { if (!inDept(code)) return; const k = deptOf(d.masters, code); const c = dm.get(k) || { dept: k, employees: 0, cost: 0, costN: 0 }; c.employees++; dm.set(k, c); });
    const deptCost = [...dm.values()].map((c) => ({ ...c, cost: c.costN ? round2(c.cost) : null })).sort((a, b) => (b.cost || 0) - (a.cost || 0));

    // chart 2 - total annual CTC per financial year (only years that have salary data; nothing is invented)
    const ctcByYear = salFys.map((y) => {
      const rows = d.sal.filter((r) => r.Increment_Date === y && inDept(r.EmpCode) && annual(r, basis) !== null);
      return { fy: y, employees: rows.length, ctc: rows.length ? round2(rows.reduce((a, r) => a + annual(r, basis), 0)) : null };
    });
    ctcByYear.forEach((c, i) => { const p = ctcByYear[i - 1]; c.growth = p && p.ctc && c.ctc !== null && p.employees === c.employees ? round2(((c.ctc - p.ctc) / p.ctc) * 100) : null; c.growthNote = !p ? 'first year' : (p.employees !== c.employees ? `headcount changed (${p.employees} -> ${c.employees}); growth not comparable` : null); });

    // chart 3 - grade (Employee Master) by department, cost for the cost year
    const gm = new Map(); const gradeSet = new Set();
    const yearRows = d.sal.filter((r) => r.Increment_Date === costFy); // every department: the grade card has its own department selector
    yearRows.forEach((r) => {
      const m = d.masters.get(String(r.EmpCode)); const g = gradeKey(m && m.grade) || UNASSIGNED; const dp = deptOf(d.masters, r.EmpCode);
      gradeSet.add(g); const k = dp + '|' + g; const c = gm.get(k) || { dept: dp, grade: g, employees: 0, cost: 0, costN: 0 };
      c.employees++; if (annual(r, basis) !== null) { c.cost += annual(r, basis); c.costN++; } gm.set(k, c);
    });
    const grades = [...gradeSet].sort((a, b) => (a === UNASSIGNED) - (b === UNASSIGNED) || Number(a) - Number(b));
    const gradeByDept = { depts: [...new Set([...gm.values()].map((c) => c.dept))].sort(), grades, cells: [...gm.values()].map((c) => ({ ...c, cost: c.costN ? round2(c.cost) : null })) };

    // chart 4 - promotions vs increment-only, distinct employee per FY (an employee is counted once per year)
    const evAll = ev;
    const evByFy = allFys.map((y) => {
      const rows = evAll.filter((e) => e.fy === y);
      const p = rows.filter((e) => e.type === 'Promotion').length;
      return { fy: y, promoted: p, incrementOnly: rows.length - p, total: rows.length };
    }).filter((x) => x.total > 0);

    return {
      basis, basisLabel: BASIS[basis].label, fy, dept, costFy, financialYears: allFys, salaryYears: salFys, departments: [...new Set([...d.masters.values()].map((m) => m.Dept).filter(Boolean)), ...(d.sal.some((r) => !d.masters.has(String(r.EmpCode))) ? [UNASSIGNED] : [])].sort(),
      kpis, deptCost, ctcByYear, gradeByDept, events: evByFy, notes,
      definitions: {
        employees: 'Employees with a salary record in the cost year (Employee Master count shown separately).',
        ctc: `Sum of annual ${basis} (annual structure as imported) for the cost year.`,
        payroll: 'Sum of monthly Gross x 12 for the cost year.',
        promoted: 'Unique employees with a grade increase over their previous recorded grade in Promotion History.',
        avgIncrement: 'Average of the imported Incre_Per (increment %) where an increment > 0 was recorded.',
      },
    };
  }

  /** employee-level rows behind a card or chart: one salary record per employee of the year */
  function employeeRows(f) {
    const d = load(), basis = basisKey(f.basis);
    const salFys = [...new Set(d.sal.map((r) => r.Increment_Date))].sort();
    const fy = f.fy && salFys.includes(f.fy) ? f.fy : (f.fy ? f.fy : salFys[salFys.length - 1] || '');
    const rows = d.sal.filter((r) => r.Increment_Date === fy && (!f.activeOnly || String(r.Active || '').trim().toUpperCase() === 'Y')).map((r) => {
      const m = d.masters.get(String(r.EmpCode)), gross = num(r.Gross);
      return { code: String(r.EmpCode), name: nameOf(d.masters, r.EmpCode, r.EmpName), dept: deptOf(d.masters, r.EmpCode), grade: gradeKey(m && m.grade) || UNASSIGNED, value: annual(r, basis), basic: num(r.Basic), gross, payroll: gross === null ? null : round2(gross * 12), incrPct: num(r.Incre_Per) };
    }).filter((r) => (!f.dept || r.dept === f.dept) && (!f.grade || r.grade === f.grade) && (!f.incremented || (r.incrPct !== null && r.incrPct > 0)))
      .sort((a, b) => (b.value || 0) - (a.value || 0));
    return { basis, basisLabel: BASIS[basis].label, fy, rows, total: rows.length, value: round2(rows.reduce((a, r) => a + (r.value || 0), 0)), payroll: round2(rows.reduce((a, r) => a + (r.payroll || 0), 0)) };
  }

  function eventRows(f) {
    const d = load();
    const basis = basisKey(f.basis);
    const q = (f.q || '').toLowerCase().trim();
    let rows = buildEvents(d, basis).filter((e) => (!f.fy || e.fy === f.fy) && (!f.dept || e.dept === f.dept) && (!f.type || f.type === 'all' || (f.type === 'promotion' && e.type === 'Promotion') || (f.type === 'increment' && e.type === 'Increment'))
      && (!q || String(e.code).toLowerCase().includes(q) || String(e.name || '').toLowerCase().includes(q)));
    rows = rows.map((e) => ({
      code: e.code, name: e.name, dept: e.dept, type: e.type, prevGrade: e.prevGrade, grade: e.grade, incrPct: e.incrPct,
      prevCtc: e.prevCtc, revCtc: e.revCtc, period: e.fy, promotionDate: null, effectiveDate: null, source: e.source,
    }));
    return { basis, basisLabel: BASIS[basis].label, fy: f.fy || '', rows, total: rows.length, employees: new Set(rows.map((r) => r.code)).size, promotions: rows.filter((r) => r.type === 'Promotion').length };
  }

  function handle(req, res, u) {
    try {
      const p = u.pathname;
      const g = (k) => u.searchParams.get(k) || '';
      if (p === '/api/exec/summary') return writeJson(res, 200, summary({ fy: g('fy'), dept: g('dept'), basis: g('basis') }));
      if (p === '/api/exec/events') return writeJson(res, 200, eventRows({ fy: g('fy'), dept: g('dept'), type: g('type'), q: g('q'), basis: g('basis') }));
      if (p === '/api/exec/employees' || p === '/api/exec/employees.xlsx') {
        const r = employeeRows({ fy: g('fy'), dept: g('dept'), grade: g('grade'), basis: g('basis'), incremented: g('incremented') === '1', activeOnly: g('activeOnly') === '1' });
        if (p === '/api/exec/employees') return writeJson(res, 200, r);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Employee Code', 'Employee Name', 'Department', 'Grade', `Annual ${r.basisLabel}`, 'Monthly Basic', 'Monthly Gross', 'Annual Payroll (Gross x 12)', 'Increment %', 'Financial Year'], ...r.rows.map((e) => [e.code, e.name ?? 'Not Available', e.dept, e.grade, e.value ?? 'Not Available', e.basic ?? 'Not Available', e.gross ?? 'Not Available', e.payroll ?? 'Not Available', e.incrPct ?? 'Not Available', r.fy])]), 'Employees');
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="employees_${(r.fy || 'none').replace(/[^0-9-]/g, '')}.xlsx"` });
        return res.end(buf);
      }
      if (p === '/api/exec/events.xlsx') {
        const r = eventRows({ fy: g('fy'), dept: g('dept'), type: g('type'), q: g('q'), basis: g('basis') });
        const NA = 'Not Available';
        const head = ['Employee Code', 'Employee Name', 'Department', 'Type', 'Previous Grade', 'Revised Grade', 'Increment %', `Previous Annual ${r.basis}`, `Revised Annual ${r.basis}`, 'Financial Year', 'Promotion Date', 'Effective Date', 'Source'];
        const data = [head, ...r.rows.map((e) => [e.code, e.name ?? NA, e.dept, e.type, e.prevGrade ?? NA, e.grade ?? NA, e.incrPct ?? NA, e.prevCtc ?? NA, e.revCtc ?? NA, e.period, NA, NA, e.source])];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), 'Promotions & Increments');
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="promotions_increments_${g('fy') || 'all-years'}.xlsx"` });
        return res.end(buf);
      }
      return writeJson(res, 404, { error: 'Unknown executive dashboard endpoint' });
    } catch (e) {
      return writeJson(res, 500, { error: e.message });
    }
  }

  return { handle, summary, eventRows, employeeRows };
};
