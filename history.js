'use strict';
/**
 * Employee History & Approval Report - READ-ONLY.
 *
 * One continuous report of every employee: the proposed salary of the selected financial year (from the saved Salary Simulation
 * results) next to the previous ten financial years of actual records. Nothing here calculates salaries, scores or grades and
 * nothing is written to the database.
 *
 *   Column / row                 Source (existing data, reused)
 *   ---------------------------  ------------------------------------------------------------------------------------------
 *   Proposed column              sc_results of the saved run (sc_runs) for the selected FY + increment model
 *                                (new_basic, new_ctc1..3, score used by that calculation). The selected FY holds the current
 *                                salary and score, so the proposal is for the NEXT appraisal year (2025-26 -> 2026-27)
 *   Proposed Grade               promo.proposedGradeOf(): never below MAX(Employee Master grade, latest valid promotion-history grade)
 *   History Basic/CTC1-3         src_salary_history record of that FY (sim.empData.load(fy).salary) - "Basic","CTC1","CTC2","CTC3"
 *   History Appraisal Score      src_salary_history.appraisal_score of that FY (never the "rank" column)
 *   History Grade                src_promotion_history via promo.yearly(): RECORDED for that FY, or CARRIED from the last earlier
 *                                record (the promotion-history convention, always labelled), otherwise N/A
 *   Employee header              src_employee_master (name, department, DOP, grade). Designation / Date of Joining are not in
 *                                the company data: shown as "Not recorded" / the Date of Probation, labelled as such.
 *   Approval status              sim_approvals (APPROVED, not superseded, not test) + sim_approval_lines for the FY
 * Anything missing is returned as null and shown as N/A - historical values are never derived from current formulas.
 */
const XLSX = require('xlsx');

module.exports = function createHistoryReport({ query, one, writeJson, sim, promoApi, salaryCalc }) {
  const FY_RE = /^(\d{4})-(\d{2})$/;
  const fyNum = (s) => { const m = FY_RE.exec(String(s ?? '').trim()); return m ? Number(m[1]) : null; };
  const fyLabel = (n) => `${n}-${String(n + 1).slice(-2)}`;
  const blank = (v) => v === null || v === undefined || String(v).trim() === '' || String(v).trim().toUpperCase() === 'NULL';
  const num = (v) => { if (blank(v)) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
  const byCodeOrder = (a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v) => (v === null || v === undefined ? 'N/A' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const NA = 'N/A';
  const HISTORY_YEARS = 10;
  class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

  function financialYears() {
    const set = new Set(query('SELECT year_name v FROM financial_years').map((x) => x.v).concat(query('SELECT DISTINCT "Increment_Date" v FROM src_salary_history').map((x) => x.v)).filter((v) => fyNum(v) !== null));
    return [...set].sort().reverse();
  }
  function defaultFy() {
    const act = one('SELECT year_name FROM financial_years WHERE is_active = 1 ORDER BY year_name DESC LIMIT 1');
    return act && fyNum(act.year_name) !== null ? act.year_name : financialYears()[0] || null;
  }

  // ------------------------------------------------------------------ the proposed model: saved results only
  function modelsFor(fy) {
    return salaryCalc.allModules().map((m) => {
      let st = null; try { st = salaryCalc.statusOf(fy, m.id); } catch { st = null; }
      return { id: m.id, name: m.name, label: m.label, active: !!m.is_active, hasRun: !!(st && st.runRow), status: st ? st.status : 'NONE', reasons: st ? st.reasons : [], calculatedAt: st && st.runRow ? st.runRow.calculated_at : null, runId: st && st.runRow ? st.runRow.id : null };
    });
  }
  function chooseModel(fy, wanted, models) {
    if (wanted) {
      const m = models.find((x) => x.id === Number(wanted));
      if (!m) throw new HttpError(404, 'The selected increment model does not exist.');
      return m;
    }
    const sel = one('SELECT module_id FROM appraisal_model_selection WHERE fy = ? ORDER BY id DESC LIMIT 1', [fy]);
    const selected = sel && models.find((x) => x.id === Number(sel.module_id) && x.hasRun);
    return selected || models.find((x) => x.hasRun) || null;
  }

  function approvalFor(fy) {
    const a = one(`SELECT * FROM sim_approvals WHERE fy = ? AND status = 'APPROVED' AND superseded_by IS NULL AND COALESCE(is_test, 0) = 0 ORDER BY id DESC LIMIT 1`, [fy]);
    if (!a) return { approval: null, codes: new Set() };
    const codes = new Set(query('SELECT empcode FROM sim_approval_lines WHERE approval_id = ?', [a.id]).map((x) => String(x.empcode).trim()));
    const exists = salaryCalc.allModules().some((m) => m.id === Number(a.module_id));
    return { approval: { id: a.id, moduleId: a.module_id, moduleName: a.module_name, moduleExists: exists, effectiveDate: a.effective_date, approvedBy: a.approved_by, approvedAt: a.approved_at, provisional: !!a.provisional, employees: codes.size }, codes };
  }

  const STATUS_LABEL = { APPROVED: 'Approved', PENDING: 'Pending approval', EXCLUDED: 'Excluded – data correction required' };

  // ------------------------------------------------------------------ the full report (every employee, unfiltered)
  function build(fy, moduleId) {
    if (!fy) fy = defaultFy();
    const base = fyNum(fy);
    if (base === null) throw new HttpError(400, 'Choose a valid financial year (YYYY-YY).');
    const proposedFy = fyLabel(base + 1); // the appraisal year the proposal is for; the history years stay as recorded
    const histFys = []; for (let i = 0; i < HISTORY_YEARS; i++) histFys.push(fyLabel(base - i));
    const models = modelsFor(fy);
    const model = chooseModel(fy, moduleId, models);
    const resRows = model && model.runId ? query('SELECT * FROM sc_results WHERE run_id = ?', [model.runId]) : [];
    const resBy = new Map(resRows.map((r) => [String(r.empcode).trim(), r]));
    const excludedRun = (() => { if (!model || !model.runId) return new Map(); const r = one('SELECT excluded_json FROM sc_runs WHERE id = ?', [model.runId]); try { return new Map(JSON.parse(r.excluded_json || '[]').map((x) => [String(x.code), x.reason])); } catch { return new Map(); } })();
    const { approval, codes: approvedCodes } = approvalFor(fy);

    const cur = sim.empData.load(fy); // header data + exclusion for the selected FY
    const perFy = new Map(histFys.map((f) => [f, f === fy ? cur : sim.empData.load(f)]));
    const pd = promoApi.build();
    const histNums = histFys.map(fyNum);

    const employees = [...cur.values()].map((e) => {
      const pe = pd.byCode.get(e.code);
      const grades = pe ? promoApi.yearly(pe, pd, histNums) : histNums.map((n) => ({ fy: fyLabel(n), grade: null, state: 'MISSING', reason: 'No promotion-history record for this employee' }));
      const years = histFys.map((f, i) => {
        const s = perFy.get(f).get(e.code);
        const sal = s && s.salary ? s.salary : null;
        const g = grades[i];
        return {
          fy: f, hasSalary: !!sal,
          basic: sal ? num(sal.Basic) : null, ctc1: sal ? num(sal.CTC1) : null, ctc2: sal ? num(sal.CTC2) : null, ctc3: sal ? num(sal.CTC3) : null,
          score: s ? s.score : null, rank: s && !blank(s.rank) ? s.rank : null,
          grade: g.grade, gradeState: g.state, gradeNote: g.state === 'CARRIED' ? `No record for ${f}; carried forward from ${g.carriedFrom} (promotion history)` : (g.state === 'MISSING' ? g.reason : 'Recorded in promotion history'),
        };
      });
      const r = resBy.get(e.code) || null;
      const pg = r ? promoApi.proposedGradeOf(e.code, fy) : null;
      const proposed = r ? { basic: r.new_basic, ctc1: r.new_ctc1, ctc2: r.new_ctc2, ctc3: r.new_ctc3, score: r.score, grade: pg ? pg.proposed : e.grade, gradeNote: pg && pg.fromHistory ? `Minimum grade ${pg.minimum}: promotion history${pg.historicalFy ? ' ' + pg.historicalFy : ''} is higher than the Employee Master grade ${pg.master}` : null, status: r.status, reason: r.reason || null } : null;
      const exReason = e.exclusion ? e.exclusion.reason : (excludedRun.get(e.code) || null);
      const status = exReason ? 'EXCLUDED' : (approvedCodes.has(e.code) ? 'APPROVED' : 'PENDING');
      return {
        code: e.code, name: e.name, inMaster: e.inMaster, department: e.department, designation: null,
        doj: e.dop || null, dojNote: 'Date of Joining is not in the company data; the Date of Probation (DOP) from the Employee Master is shown',
        grade: e.grade, status, statusLabel: STATUS_LABEL[status], exclusion: exReason,
        gradeNote: pe && pe.masterGradeDiffers ? `Latest promotion-history grade ${Number(pe.latestPromotionGrade).toFixed(1)} differs from the Employee Master grade ${e.grade}; the Employee Master grade is the current grade` : null,
        proposed, proposedNote: proposed ? null : (exReason ? 'Excluded from calculation: ' + exReason : (model ? `No saved result for this employee in model ${model.name}` : 'No saved Salary Simulation result for ' + fy)),
        years,
      };
    }).sort(byCodeOrder);

    // data availability per history year - the missing sources are reported, never assumed
    const availability = histFys.map((f, i) => {
      const ys = employees.map((e) => e.years[i]);
      return { fy: f, salary: ys.filter((y) => y.hasSalary).length, score: ys.filter((y) => y.score !== null).length, rankOnly: ys.filter((y) => y.score === null && y.rank !== null).length, gradeRecorded: ys.filter((y) => y.gradeState === 'RECORDED').length, gradeCarried: ys.filter((y) => y.gradeState === 'CARRIED').length };
    });
    const n = employees.length;
    const missing = [];
    const noSal = availability.filter((a) => a.salary === 0).map((a) => a.fy), partSal = availability.filter((a) => a.salary > 0 && a.salary < n);
    if (noSal.length) missing.push({ item: 'Salary records (Basic, CTC1, CTC2, CTC3)', source: 'src_salary_history', years: noSal, detail: `No salary record exists for ${noSal.join(', ')}. These cells show N/A until the records are imported.` });
    partSal.forEach((a) => missing.push({ item: 'Salary records', source: 'src_salary_history', years: [a.fy], detail: `${n - a.salary} of ${n} employees have no salary record for ${a.fy}.` }));
    const noScore = availability.filter((a) => a.score === 0).map((a) => a.fy);
    if (noScore.length) missing.push({ item: 'Appraisal scores', source: 'src_salary_history.appraisal_score', years: noScore, detail: `No appraisal score is stored for ${noScore.join(', ')}.` + (availability.some((a) => a.score === 0 && a.rankOnly) ? ' Employee rank exists for some of these years but is not an appraisal score and is not shown as one.' : '') });
    availability.filter((a) => a.score > 0 && a.score < n).forEach((a) => missing.push({ item: 'Appraisal scores', source: 'src_salary_history.appraisal_score', years: [a.fy], detail: `${n - a.score} of ${n} employees have no appraisal score for ${a.fy}.` }));
    const noGrade = availability.filter((a) => a.gradeRecorded + a.gradeCarried < n);
    if (noGrade.length) missing.push({ item: 'Grade history', source: 'src_promotion_history', years: noGrade.map((a) => a.fy), detail: 'Some employees have no grade recorded for (or before) these years. Years without a record of their own show the last earlier recorded grade, marked "carried forward".' });
    missing.push({ item: 'Designation', source: 'Employee Master', years: [], detail: 'Designation is not present in the company data; shown as "Not recorded".' });
    missing.push({ item: 'Date of Joining', source: 'Employee Master', years: [], detail: 'Date of Joining is not present in the company data; the Date of Probation (DOP) is shown and labelled.' });
    if (!model) missing.push({ item: 'Proposed salary', source: 'sc_results (Salary Simulation)', years: [fy], detail: `No increment model has saved Salary Simulation results for ${fy}. Calculate a model in Appraisal › Simulate Model.` });

    return { fy, proposedFy, histFys, models: models.map(({ runId, ...m }) => m), model: model ? { id: model.id, name: model.name, label: model.label, status: model.status, reasons: model.reasons, calculatedAt: model.calculatedAt } : null, approval, employees, availability, missing };
  }

  function filterOf(u) {
    const g = (k) => (u.searchParams.get(k) || '').trim();
    const size = [10, 25, 50, 100].includes(Number(g('pageSize'))) ? Number(g('pageSize')) : 50;
    return { fy: g('fy'), module: g('module'), q: g('q').toLowerCase(), dept: g('dept'), grade: g('grade'), status: g('status').toUpperCase(), page: Math.max(1, Number(g('page')) || 1), pageSize: size };
  }
  const match = (e, f) => (!f.q || String(e.code).toLowerCase().includes(f.q) || String(e.name || '').toLowerCase().includes(f.q)) && (!f.dept || e.department === f.dept) && (!f.grade || String(e.grade ?? '') === f.grade) && (!f.status || e.status === f.status);
  const filterText = (f) => [f.q && `Search "${f.q}"`, f.dept && 'Department ' + f.dept, f.grade && 'Grade ' + f.grade, f.status && 'Status ' + (STATUS_LABEL[f.status] || f.status)].filter(Boolean).join(', ') || 'None (all employees)';

  function report(f) {
    const d = build(f.fy, f.module);
    const rows = d.employees.filter((e) => match(e, f));
    const total = rows.length, pages = Math.max(1, Math.ceil(total / f.pageSize)), page = Math.min(f.page, pages);
    const uniq = (k) => [...new Set(d.employees.map((e) => e[k]).filter((v) => !blank(v)))];
    return {
      ...d, financialYears: financialYears(), employees: rows.slice((page - 1) * f.pageSize, page * f.pageSize),
      pagination: { page, pages, total, pageSize: f.pageSize, from: total ? (page - 1) * f.pageSize + 1 : 0, to: Math.min(total, page * f.pageSize) },
      totals: { employees: d.employees.length, approved: d.employees.filter((e) => e.status === 'APPROVED').length, pending: d.employees.filter((e) => e.status === 'PENDING').length, excluded: d.employees.filter((e) => e.status === 'EXCLUDED').length },
      options: { departments: uniq('department').sort(), grades: uniq('grade').sort((a, b) => Number(a) - Number(b)) },
    };
  }

  const proposedLabel = (d) => `Proposed (${d.proposedFy} appraisal${d.model ? ', model ' + d.model.name : ''})`;
  const cellsOf = (e, d) => [{ key: 'proposed', label: proposedLabel(d), ...(e.proposed || {}), none: !e.proposed, note: e.proposedNote }].concat(e.years.map((y) => ({ key: y.fy, label: y.fy, ...y })));

  // ------------------------------------------------------------------ Excel: one row per employee per financial year
  function xlsx(f) {
    const d = build(f.fy, f.module), rows = d.employees.filter((e) => match(e, f));
    const head = ['Employee ID', 'Name', 'Department', 'Designation', 'Financial Year', 'Basic', 'CTC1', 'CTC2', 'CTC3', 'Score', 'Grade', 'Record Type', 'Approval Status', 'Notes'];
    const v = (x) => (x === null || x === undefined || x === '' ? NA : x);
    const out = [head];
    rows.forEach((e) => cellsOf(e, d).forEach((c) => {
      const prop = c.key === 'proposed';
      const notes = prop ? (c.none ? c.note : [c.status && c.status !== 'CALCULATED' && `${c.status}${c.reason ? ': ' + c.reason : ''}`, c.gradeNote].filter(Boolean).join('; ')) : [!c.hasSalary && 'No salary record', c.score === null && (c.rank !== null ? 'No appraisal score (rank is not a score)' : 'No appraisal score'), c.gradeState === 'CARRIED' && c.gradeNote, c.gradeState === 'MISSING' && 'Grade: ' + c.gradeNote].filter(Boolean).join('; ');
      out.push([e.code, v(e.name), v(e.department), 'Not recorded', prop ? `${d.proposedFy} (Proposed)` : c.fy, v(c.basic), v(c.ctc1), v(c.ctc2), v(c.ctc3), v(c.score), v(c.grade), prop ? `Proposed – Salary Simulation${d.model ? ' (' + d.model.name + ')' : ''}` : (c.hasSalary ? 'Actual record' : 'No record'), e.statusLabel, notes]);
    }));
    const ws = XLSX.utils.aoa_to_sheet(out);
    ws['!cols'] = [10, 26, 18, 13, 17, 11, 11, 11, 11, 7, 7, 30, 22, 60].map((w) => ({ wch: w }));
    ws['!autofilter'] = { ref: `A1:N${out.length}` };
    const notes = [['TVS Sensing Solutions – Employee History & Approval Report'], ['Financial year', d.fy], ['Proposed appraisal year', d.proposedFy], ['Proposed values', d.model ? `Saved Salary Simulation results of model ${d.model.label}, calculated ${d.model.calculatedAt} (${d.model.status === 'CURRENT' ? 'current' : d.model.status})` : 'No saved Salary Simulation results'],
      ['Approval on record', d.approval ? `Approval #${d.approval.id}: model ${d.approval.moduleName}${d.approval.moduleExists ? '' : ' (model no longer exists)'}, effective ${d.approval.effectiveDate}, approved by ${d.approval.approvedBy} on ${d.approval.approvedAt}, ${d.approval.employees} employees` : 'None for this financial year'],
      ['History years', d.histFys.join(', ')], ['Filters', filterText(f)], ['Employees', rows.length], ['Generated', new Date().toISOString().slice(0, 16).replace('T', ' ')], [], ['Missing data sources'], ['Item', 'Source', 'Years', 'Detail'],
      ...d.missing.map((m) => [m.item, m.source, m.years.join(', '), m.detail]), [], ['Availability per year'], ['Financial year', 'Salary records', 'Appraisal scores', 'Grades recorded', 'Grades carried forward'], ...d.availability.map((a) => [a.fy, a.salary, a.score, a.gradeRecorded, a.gradeCarried]),
      [], ['N/A = no record in the company data. Historical values are actual records only; nothing is recalculated with current formulas.']];
    const wn = XLSX.utils.aoa_to_sheet(notes); wn['!cols'] = [{ wch: 26 }, { wch: 36 }, { wch: 40 }, { wch: 90 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'History & Approval');
    XLSX.utils.book_append_sheet(wb, wn, 'Report notes');
    return { buf: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), fy: d.fy };
  }

  // ------------------------------------------------------------------ PDF (print view): one employee per page, landscape
  function pdfHtml(f) {
    const d = build(f.fy, f.module), rows = d.employees.filter((e) => match(e, f));
    const ROWS = [['Basic Pay', 'basic', 'm'], ['CTC1', 'ctc1', 'm'], ['CTC2', 'ctc2', 'm'], ['CTC3', 'ctc3', 'm'], ['Appraisal Score', 'score', 's'], ['Grade', 'grade', 'g']];
    const cell = (c, k, t) => { const x = c[k]; if (x === null || x === undefined || x === '') return '<td class="na">N/A</td>'; const s = t === 'm' ? inr(x) : (t === 'g' ? esc(x) + (c.gradeState === 'CARRIED' ? '<sup>cf</sup>' : '') : esc(x)); return `<td class="n${c.key === 'proposed' ? ' p' : ''}">${s}</td>`; };
    const block = (e, i) => { const cs = cellsOf(e, d); return `<section class="emp"><div class="top"><span>Employee ${i + 1} of ${rows.length}</span><span>${esc(d.fy)} · ${esc(e.statusLabel)}</span></div>
      <div class="info"><div><b>Employee ID</b>${esc(e.code)}</div><div><b>Name</b>${esc(e.name || NA)}</div><div><b>Date of Joining (DOP)</b>${esc(e.doj || NA)}</div><div><b>Department</b>${esc(e.department || NA)}</div><div><b>Designation</b>Not recorded</div><div><b>Current Grade</b>${esc(e.grade ?? NA)}</div></div>
      <table><thead><tr><th>Component</th>${cs.map((c) => `<th class="${c.key === 'proposed' ? 'p' : 'h'}">${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${ROWS.map(([l, k, t]) => `<tr><th>${l}</th>${cs.map((c) => cell(c, k, t)).join('')}</tr>`).join('')}</tbody></table>
      ${e.proposedNote ? `<p class="note">Proposed: ${esc(e.proposedNote)}</p>` : ''}</section>`; };
    return `<!doctype html><html><head><meta charset="utf-8"><title>Employee History & Approval Report – ${esc(d.fy)}</title><style>
      @page{size:A4 landscape;margin:12mm 10mm 14mm;@bottom-right{content:"Page " counter(page) " of " counter(pages);font:9px Segoe UI,Arial,sans-serif;color:#64748B}@bottom-left{content:"Employee History & Approval Report – ${esc(d.fy)}";font:9px Segoe UI,Arial,sans-serif;color:#64748B}}
      body{font-family:Segoe UI,Arial,sans-serif;color:#18324D;margin:0;font-size:11px}h1{font-size:18px;margin:0 0 2px;color:#102F50}.sub{color:#64748B;margin:0 0 8px}
      .cover .meta div{margin:2px 0}.cover .meta b{display:inline-block;min-width:150px}.cover table{border-collapse:collapse;margin-top:6px}.cover td,.cover th{border:1px solid #CBD5E1;padding:3px 6px;text-align:left}
      .emp{break-before:page;page-break-before:always}.top{display:flex;justify-content:space-between;color:#64748B;font-size:10px;border-bottom:2px solid #102F50;padding-bottom:3px;margin-bottom:6px}
      .info{display:grid;grid-template-columns:repeat(6,auto);gap:4px 14px;margin-bottom:8px}.info b{display:block;font-size:9px;color:#64748B;font-weight:600;text-transform:uppercase}
      table.t,.emp table{border-collapse:collapse;width:100%}.emp th,.emp td{border:1px solid #CBD5E1;padding:4px 5px;font-size:10.5px}.emp thead th{background:#E3EFFA;color:#18324D;text-align:right}.emp thead th:first-child{text-align:left}
      .emp thead th.p{background:#CDEBD6}.emp td.p{background:#EEF8F1;font-weight:600}.emp tbody th{text-align:left;background:#F1F5F9;width:110px}.n{text-align:right;white-space:nowrap}.na{text-align:center;color:#94A3B8}
      sup{color:#B45309;font-size:8px}.note{font-size:10px;color:#64748B;margin:4px 0 0}</style></head><body>
      <section class="cover"><h1>Employee History & Approval Report</h1><p class="sub">10-Year Salary & Appraisal History with Proposed Salary for Approval (All Employees)</p><div class="meta">
      <div><b>Financial year</b>${esc(d.fy)}</div><div><b>Proposed values</b>${d.model ? esc(`${d.proposedFy} appraisal – model ${d.model.label} – saved results calculated ${d.model.calculatedAt}${d.model.status === 'CURRENT' ? '' : ' (' + d.model.status + ': ' + d.model.reasons.join(' ') + ')'}`) : 'No saved Salary Simulation results'}</div>
      <div><b>Approval on record</b>${d.approval ? esc(`#${d.approval.id} – model ${d.approval.moduleName}${d.approval.moduleExists ? '' : ' (model no longer exists)'}, effective ${d.approval.effectiveDate}, by ${d.approval.approvedBy}, ${d.approval.employees} employees`) : 'None'}</div>
      <div><b>Filters</b>${esc(filterText(f))}</div><div><b>Employees in this report</b>${rows.length}</div></div>
      <table><thead><tr><th>Missing data</th><th>Source</th><th>Detail</th></tr></thead><tbody>${d.missing.map((m) => `<tr><td>${esc(m.item)}</td><td>${esc(m.source)}</td><td>${esc(m.detail)}</td></tr>`).join('')}</tbody></table>
      <p class="note">N/A = no record in the company data. <sup>cf</sup> = grade carried forward from the last earlier promotion-history record. Historical values are actual records; nothing is recalculated.</p></section>
      ${rows.map(block).join('')}
      <script>window.onload=function(){setTimeout(function(){window.print()},400)}</script></body></html>`;
  }

  // ------------------------------------------------------------------ Template: the existing salary-history import format, no invented rows
  function template(f) {
    const d = build(f.fy, f.module);
    const cols = sim.SALARY_COLS || null;
    const wb = XLSX.utils.book_new();
    const header = cols ? [cols] : [['EmpCode', 'Increment_Date', 'Basic', 'CTC1', 'CTC2', 'CTC3']];
    const ws = XLSX.utils.aoa_to_sheet(header); ws['!cols'] = header[0].map(() => ({ wch: 13 }));
    XLSX.utils.book_append_sheet(wb, ws, 'emp_ctc (import format)');
    const miss = [['Employee ID', 'Name', 'Department', 'Financial Year', 'Missing item', 'Source to supply']];
    d.employees.forEach((e) => e.years.forEach((y) => {
      if (!y.hasSalary) miss.push([e.code, e.name || NA, e.department || NA, y.fy, 'Salary record (Basic, CTC1, CTC2, CTC3)', 'src_salary_history – emp_ctc.csv import']);
      else if (y.score === null) miss.push([e.code, e.name || NA, e.department || NA, y.fy, 'Appraisal score', 'appraisal_score of the salary record']);
      if (y.gradeState === 'MISSING') miss.push([e.code, e.name || NA, e.department || NA, y.fy, 'Grade', 'Promotion history import']);
    }));
    const wm = XLSX.utils.aoa_to_sheet(miss); wm['!cols'] = [{ wch: 11 }, { wch: 28 }, { wch: 18 }, { wch: 14 }, { wch: 36 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(wb, wm, 'Missing records');
    const info = [['How to use this template'], ['1. Sheet "emp_ctc (import format)" has the exact column header of the existing salary-history import (emp_ctc.csv). It deliberately has no data rows.'],
      ['2. For each missing year, add ONE row per employee with the actual values from the payroll records: EmpCode, Increment_Date (e.g. 2023-24), Basic, DA, … CTC1, CTC2, CTC3, appraisal values as recorded.'],
      ['3. Do not add rows for years you do not have records for – every row you add is imported as an actual salary record.'],
      ['4. Save the sheet as CSV and import it with the existing salary-history CSV import. Existing records are never overwritten (differences are reported).'],
      ['5. Sheet "Missing records" lists every employee and year that currently shows N/A in the report.'], [], ['Financial year of the report', d.fy], ['History years', d.histFys.join(', ')]];
    const wi = XLSX.utils.aoa_to_sheet(info); wi['!cols'] = [{ wch: 120 }, { wch: 60 }];
    XLSX.utils.book_append_sheet(wb, wi, 'Instructions');
    return { buf: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), fy: d.fy };
  }

  const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function handle(req, res, u) {
    try {
      if (req.method !== 'GET') return writeJson(res, 405, { error: 'Read-only report' });
      const p = u.pathname, f = filterOf(u);
      if (p === '/api/history/report') return writeJson(res, 200, report(f));
      if (p === '/api/history/export.xlsx') { const x = xlsx(f); res.writeHead(200, { 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="TVS_Employee_History_Approval_${x.fy}.xlsx"` }); return res.end(x.buf); }
      if (p === '/api/history/report.pdf') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(pdfHtml(f)); }
      if (p === '/api/history/template.xlsx') { const x = template(f); res.writeHead(200, { 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="TVS_History_Missing_Records_Template_${x.fy}.xlsx"` }); return res.end(x.buf); }
      return writeJson(res, 404, { error: 'Not found' });
    } catch (e) {
      return writeJson(res, e.code && Number.isInteger(e.code) ? e.code : 500, { error: e.message });
    }
  }
  return { handle, build, report };
};
