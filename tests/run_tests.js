'use strict';
/**
 * Automated tests. They run on a THROWAWAY COPY of the database (in the temp folder) - the live database is only read.
 * usage: node tests/run_tests.js "<company workbook.xlsx>" [--scale=100,500,1000]
 * Employees with codes starting "T-" are TEST-ONLY records created inside the throwaway copy.
 */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { EventEmitter } = require('events'); const { DatabaseSync } = require('node:sqlite'); const { spawnSync } = require('child_process');
const XLSX = require('xlsx');
const ROOT = path.join(__dirname, '..');
const BOOK = process.argv[2];
if (!BOOK || !fs.existsSync(BOOK)) { console.error('Give the path of the company workbook'); process.exit(2); }
const SCALE = (process.argv.find((a) => a.startsWith('--scale=')) || '--scale=100,500,1000').split('=')[1].split(',').filter(Boolean).map(Number);

let passed = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); passed++; console.log('PASS ', name); } catch (e) { failed++; console.log('FAIL ', name, '\n      ', e.message); } };
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`); };
const near = (a, b, what) => { if (!(Math.abs(a - b) < 0.011)) throw new Error(`${what}: expected ${b}, got ${a}`); };
const truthy = (v, what) => { if (!v) throw new Error(what); };

// ------------------------------------------------------------ throwaway copy with all company data removed
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvs-test-'));
fs.copyFileSync(path.join(ROOT, 'data', 'appraisal.db'), path.join(tmp, 'test.db'));
process.env.APPRAISAL_IMPORTS_DIR = path.join(tmp, 'imports'); // test uploads are archived in the temp folder, never in the live data/imports
const db = new DatabaseSync(path.join(tmp, 'test.db'));
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = (res, code, body) => res.done(code, body);
const load = (f) => require(path.join(ROOT, f));
const matrixApi = load('matrix.js')({ db, run, query, one, writeJson });
const sim = load('sim.js')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = load('modelcreation.js')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = load('salarycalc.js')({ db, run, query, one, writeJson, sim, modelCreation });
db.exec('PRAGMA foreign_keys = OFF');
for (const tb of ['sc_results', 'sc_runs', 'fc_confirmations', 'sim_order_log', 'sim_approval_lines', 'sim_wizard_adjust', 'sim_wizard_events', 'sim_wizard_runs', 'sim_wizard_drafts', 'sim_approvals', 'import_issues', 'src_salary_history', 'src_employee_master', 'src_promotion_history', 'import_batches', 'mc_matrices', 'mc_modules']) { try { db.exec('DELETE FROM ' + tb); } catch { /* table not present */ } }
db.exec('PRAGMA foreign_keys = ON');
// TEST-ONLY formula settings, written into the throwaway copy only (ESI/Bonus held at the imported value, as this suite's assertions expect; NOT company policy, NOT HR-approved)
for (const [k, v] of Object.entries({ pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12', esi_method: 'UNCHANGED', bonus_method: 'UNCHANGED', ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12', ctc2_method: 'CURRENT_GAP', ctc3_method: 'CURRENT_GAP', basic_method: 'DELTA', gross_method: 'GROSS_COMPONENTS', rounding: 'NONE' })) { if (!db.prepare('UPDATE sim_settings SET value = ? WHERE key = ?').run(v, k).changes) db.prepare('INSERT INTO sim_settings (key, value, approved) VALUES (?, ?, 0)').run(k, v); }

const api = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter(); req.method = method; req.headers = {};
  modelCreation.handle(req, { done: (code, out) => resolve({ code, ...out }) }, new URL(url, 'http://x'));
  if (method === 'POST') process.nextTick(() => { req.emit('data', JSON.stringify(body)); req.emit('end'); });
});
const makeModule = async (name, type, value, h, v) => {
  const m = await api('POST', '/api/model-creation/modules/add', { name, increment_type: type, increment_value: value, salary_basis: 'BASIC', highest_grade: 2.9, horizontal_decrement: h, vertical_decrement: v });
  const g = await api('POST', '/api/model-creation/matrix/generate', { module_id: m.id, params: { starting_grade: 2.9, horizontal_decrement: h, vertical_decrement: v } });
  truthy(g.success, 'matrix generation failed: ' + g.error); return m.id;
};
const NOFILTER = { dept: '', grade: '', location: '', q: '', page: 1, pageSize: 200 };
const resultsOf = (fy, id, extra) => salaryCalc.results(fy, id, { ...NOFILTER, ...(extra || {}) });

// workbook read directly (the expected values)
const wb = XLSX.readFile(BOOK, { raw: true });
const grid = XLSX.utils.sheet_to_json(wb.Sheets.Sheet1, { header: 1, raw: true, defval: null, blankrows: true });
const hi = grid.findIndex((r) => r.some((v) => String(v).trim() === 'EmpCode')); const HDR = grid[hi].map((x) => String(x).trim());
const bookRows = grid.slice(hi + 1).filter((r) => r.some((v) => v !== null && v !== '')).map((r) => Object.fromEntries(HDR.map((h, i) => [h, r[i]])));
const missing = (v) => v === null || v === undefined || String(v).trim() === '' || String(v).trim().toUpperCase() === 'NULL';

(async () => {
  console.log('--- formulas');
  // (the former checksum test pinned calc.js to the 18 Nov file; calc.js now uses decimal-safe money.js arithmetic, so its
  //  behaviour is verified by the formula tests below and tests/calc_regression.test.js instead of a checksum)
  await t('original formula unit tests (scripts/test_calc.js)', () => { const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test_calc.js')], { cwd: ROOT, encoding: 'utf8' }); truthy(r.status === 0 && /\d+ passed, 0 failed/.test(r.stdout), r.stdout.slice(-600)); });

  console.log('--- company workbook import');
  const first = sim.importWorkbook(fs.readFileSync(BOOK), 'company.xlsx');
  await t('imports 33 salary, 139 master and 621 promotion rows with no failures', () => { eq(first.counts.salary.added, 33, 'salary'); eq(first.counts.master.added, 139, 'master'); eq(first.counts.promotion.added, 621, 'promotion'); eq(first.counts.salary.failed + first.counts.master.failed + first.counts.promotion.failed, 0, 'failed'); });
  const stored = query('SELECT * FROM src_salary_history ORDER BY source_row');
  await t('all 34 salary columns are stored and every value matches the workbook (blank/NULL stays missing, never 0)', () => {
    eq(HDR.filter(Boolean).length, 34, 'workbook columns'); const cols = query('PRAGMA table_info(src_salary_history)').map((c) => c.name);
    HDR.forEach((h) => truthy(cols.includes(h), 'column not stored: ' + h));
    bookRows.forEach((b, i) => HDR.forEach((h) => { const s = stored[i][h]; if (missing(b[h])) truthy(s === null || String(s).toUpperCase() === 'NULL', `row ${i} ${h}: missing in workbook but stored as ${s}`); else if (Number.isFinite(Number(b[h])) && s !== null && Number.isFinite(Number(s))) near(Number(s), Number(b[h]), `row ${i} ${h}`); else truthy(String(s).trim() !== '' && s !== null, `row ${i} ${h} lost`); }));
  });
  await t('the original Excel row number is kept for audit (data starts on row 5, header row 4)', () => { eq(stored[0].source_row, 5, 'first source row'); eq(stored[stored.length - 1].source_row, 37, 'last source row'); });
  await t('multiple years per employee are all kept (6007: 12 rows, 6008: 21 rows)', () => { eq(stored.filter((r) => r.EmpCode === '6007').length, 12, '6007'); eq(stored.filter((r) => r.EmpCode === '6008').length, 21, '6008'); });
  const master = new Set(query('SELECT empcode FROM src_employee_master').map((r) => r.empcode));
  await t('unmatched codes are kept, not assigned elsewhere: salary 6007/6008, 49 promotion codes', () => { truthy(!master.has('6007') && !master.has('6008'), '6007/6008 should be unmatched'); eq(new Set(query('SELECT empcode FROM src_promotion_history').map((r) => r.empcode).filter((c) => !master.has(c))).size, 49, 'promotion unmatched'); });
  await t('9999-09-09 DOP is flagged as unknown and the 17 employees are still imported', () => { const r = query('SELECT * FROM src_employee_master WHERE dop_placeholder = 1'); eq(r.length, 17, 'placeholders'); truthy(r.every((x) => !x.dop_iso || !String(x.dop_iso).startsWith('9999')), 'placeholder stored as a real date'); });
  await t('"Present" is kept as a status (142 rows), not converted to a date', () => { const r = query('SELECT * FROM src_promotion_history WHERE is_present = 1'); eq(r.length, 142, 'present rows'); truthy(r.every((x) => /present/i.test(String(x.increment_date))), 'text changed'); });
  const again = sim.importWorkbook(fs.readFileSync(BOOK), 'company.xlsx');
  await t('re-importing the same workbook adds nothing (no duplicates, nothing overwritten)', () => { eq(again.counts.salary.added + again.counts.master.added + again.counts.promotion.added, 0, 'added'); eq(one('SELECT COUNT(*) n FROM src_salary_history').n, 33, 'salary rows'); eq(one('SELECT COUNT(*) n FROM src_employee_master').n, 139, 'master rows'); eq(one('SELECT COUNT(*) n FROM src_promotion_history').n, 621, 'promotion rows'); });

  console.log('--- employee rank and appraisal score');
  await t('ranks are stored as Employee Rank; blank ranks stay blank', () => { eq(stored.filter((r) => r.rank !== null && !missing(r.rank)).length, bookRows.filter((r) => !missing(r.rank)).length, 'filled ranks'); eq(bookRows.filter((r) => missing(r.rank)).length, 13, 'blank ranks'); });
  await t('no appraisal score is derived from rank', () => eq(one('SELECT COUNT(appraisal_score) n FROM src_salary_history').n, 0, 'scores after import'));
  const csv = 'EmpCode,Increment_Date,Appraisal_Score\n6007,2024-25,88\n9999,2024-25,80\n6007,2023-24,150\n6007,2022-23,';
  await t('appraisal score import: preview writes nothing; unmatched, out-of-range and blank rows are rejected', () => { const p = sim.importScoresCsv(csv, 's.csv'); eq(p.valid, 1, 'valid'); eq(p.rejected.length, 3, 'rejected'); eq(one('SELECT COUNT(appraisal_score) n FROM src_salary_history').n, 0, 'written by preview'); });
  await t('appraisal score import: apply stores the score, leaves rank unchanged and never overwrites without the update option', () => {
    const before = one("SELECT rank FROM src_salary_history WHERE EmpCode='6007' AND Increment_Date='2024-25'").rank; sim.importScoresCsv(csv, 's.csv', { apply: true });
    const r = one("SELECT rank, appraisal_score FROM src_salary_history WHERE EmpCode='6007' AND Increment_Date='2024-25'"); eq(r.appraisal_score, 88, 'score'); eq(r.rank, before, 'rank');
    const c2 = 'EmpCode,Increment_Date,Appraisal_Score\n6007,2024-25,70'; eq(sim.importScoresCsv(c2, 's.csv', { apply: true }).valid, 0, 'overwrite without update'); eq(sim.importScoresCsv(c2, 's.csv', { apply: true, update: true }).valid, 1, 'update option');
    run('UPDATE src_salary_history SET appraisal_score = NULL');
  });

  console.log('--- salary simulation (TEST-ONLY employees T-.., salary values copied from the real 6007 FY 2024-25 record)');
  const FY = '2024-25';
  const base = one("SELECT * FROM src_salary_history WHERE EmpCode='6007' AND Increment_Date=?", [FY]);
  const copyCols = Object.keys(base).filter((k) => k !== 'id');
  const addEmployee = (code, grade, rank, score, inMaster = true) => {
    const row = { ...base, EmpCode: code, EmpName: code, rank, appraisal_score: score, row_hash: 'test-' + code, source_row: null };
    run(`INSERT INTO src_salary_history (${copyCols.map((c) => `"${c}"`).join(',')}) VALUES (${copyCols.map(() => '?').join(',')})`, copyCols.map((c) => row[c]));
    if (inMaster) run('INSERT INTO src_employee_master (batch_id, row_hash, empcode, NAME, grade, Dept) VALUES ((SELECT MIN(id) FROM import_batches), ?, ?, ?, ?, ?)', ['test-' + code, code, code, grade, 'TEST']);
  };
  addEmployee('T-NOSCORE', '2.9', 99, null); addEmployee('T-SCORE', '2.9', 10, 96); addEmployee('T-GRADE', '9.9', 5, 96);
  const flat = await makeModule('Test Flat Value', 'FIXED', 1500, 0, 0), banded = await makeModule('Test Banded Value', 'FIXED', 1500, 10, 20), pct = await makeModule('Test Percent', 'PERCENT', 10, 0.5, 0.5);
  const historyBefore = JSON.stringify(query("SELECT * FROM src_salary_history WHERE EmpCode IN ('6007','6008') ORDER BY id"));
  [flat, banded, pct].forEach((id) => salaryCalc.calculate(FY, id));
  const row = (id, code) => resultsOf(FY, id, { q: code.toLowerCase() }).rows.find((r) => r.empcode === code);
  const detail = (id, code) => JSON.parse(one('SELECT detail_json d FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.module_id = ? AND u.fy = ? AND r.empcode = ?', [id, FY, code]).d);

  const expected = (inc) => {
    const n = (k) => Number(base[k]); const basic = n('Basic') + inc, gross = n('Gross') + inc;
    const pf = Math.round(0.12 * (basic + n('DA')) * 100) / 100, ctc = Math.round((gross + pf + n('ESI') + n('Bonus')) * 100) / 100, c1 = Math.round(ctc * 12);
    return { basic, gross, pf, ctc, c1, c2: Math.round((c1 + (n('CTC2') - n('CTC1'))) * 100) / 100, c3: Math.round((c1 + (n('CTC3') - n('CTC1'))) * 100) / 100 };
  };
  const check = (id, code, inc) => {
    const r = row(id, code), d = detail(id, code), x = expected(inc); eq(r.status, 'CALCULATED', code + ' status ' + (r.reason || ''));
    near(d.increment.amount, inc, 'increment'); near(r.new_basic, x.basic, 'Basic'); near(d.proposed.BasicDA, x.basic + Number(base.DA), 'Basic + DA'); near(r.new_gross, x.gross, 'Gross'); near(d.proposed.PF, x.pf, 'PF 12% x (Basic+DA)'); near(d.proposed.ESI, Number(base.ESI), 'ESI (configured: unchanged)'); near(d.proposed.Bonus, Number(base.Bonus), 'Bonus (configured: unchanged)'); near(d.proposed.CTC, x.ctc, 'Monthly CTC'); near(r.new_ctc1, x.c1, 'CTC1 = monthly CTC x 12 (rupee)'); near(r.new_ctc2, x.c2, 'CTC2 (configured method)'); near(r.new_ctc3, x.c3, 'CTC3 (configured method)');
  };
  await t('fixed value, same for every score: calculates WITHOUT an appraisal score; Basic, PF, ESI, Bonus, CTC, CTC1-3 as expected', () => check(flat, 'T-NOSCORE', 1500));
  await t('percentage matrix without a score: "Invalid Performance Score" even though a rank (99) exists', () => eq(row(pct, 'T-NOSCORE').category, 'Invalid Performance Score', 'status'));
  await t('score-banded value matrix without a score: "Invalid Performance Score"', () => eq(row(banded, 'T-NOSCORE').category, 'Invalid Performance Score', 'status'));
  await t('percentage increment with a real score (96, rank 10): 10% of Basic and all components as expected', () => check(pct, 'T-SCORE', Math.round(Number(base.Basic) * 0.10)));
  await t('score-banded value with a real score takes the matrix cell (1500)', () => check(banded, 'T-SCORE', 1500));
  await t('changing only the rank does not change any result', () => { const a = row(pct, 'T-SCORE'); run("UPDATE src_salary_history SET rank = 99 WHERE EmpCode = 'T-SCORE'"); salaryCalc.calculate(FY, pct); const b = row(pct, 'T-SCORE'); ['new_basic', 'new_ctc1', 'new_ctc2', 'new_ctc3'].forEach((k) => near(b[k], a[k], k)); });
  await t('unmatched employee code (6007) is reported as such and not calculated', () => { eq(row(pct, '6007').category, 'Invalid Employee Data', 'status'); truthy(/not in the Employee Master/.test(row(pct, '6007').reason), row(pct, '6007').reason); eq(row(pct, '6007').new_basic, null, 'no proposed value'); });
  await t('master employee without salary is "Invalid Employee Data" (no salary record) with empty values, not zero', () => { const r = resultsOf(FY, pct, { pageSize: 200 }).rows.find((x) => x.category === 'Invalid Employee Data' && /No salary record/.test(x.reason || '')); truthy(r, 'none found'); eq(r.cur_basic ?? null, null, 'current basic'); });
  await t('grade not in the grade master (9.9) is EXCLUDED with the exact reason - no result row, not counted under any status', () => { eq(row(pct, 'T-GRADE'), undefined, 'no result row'); const x = (resultsOf(FY, pct, {}).excludedEmployees || []).find((e) => String(e.code) === 'T-GRADE'); truthy(x && /^Employee Grade: /.test(x.reason), 'excluded with reason: ' + JSON.stringify(x)); });
  await t('simulation never changes imported historical salary records', () => eq(JSON.stringify(query("SELECT * FROM src_salary_history WHERE EmpCode IN ('6007','6008') ORDER BY id")), historyBefore, 'history'));
  await t('multiple modules keep independent saved results; recalculating creates no duplicates', () => { salaryCalc.calculate(FY, flat); eq(one('SELECT COUNT(*) n FROM sc_runs WHERE fy = ?', [FY]).n, 3, 'runs'); eq(one('SELECT COUNT(*) n FROM (SELECT run_id, empcode, COUNT(*) c FROM sc_results GROUP BY 1,2 HAVING c > 1)').n, 0, 'duplicates'); });

  console.log('--- rows that cannot be calculated, and supplying the missing data');
  await t('a row that cannot be calculated still shows stored current salary and rank, with no proposed values', () => { const r = row(pct, '6007'); near(r.cur_basic, Number(base.Basic), 'current Basic'); near(r.cur_gross, Number(base.Gross), 'current Gross'); near(r.cur_ctc1, Number(base.CTC1), 'current CTC1'); eq(r.rank === null ? null : Number(r.rank), base.rank === null ? null : Number(base.rank), 'rank'); eq(r.new_ctc1, null, 'proposed'); });
  await t('when nothing is calculated every total is unavailable, not zero', () => { const s = resultsOf(FY, pct, { q: '6007' }).filteredSummary; [s.basic.current, s.basic.proposed, s.gross.current, s.gross.proposed, s.ctc1.current, s.ctc1.proposed, s.ctc2.increment, s.ctc3.proposed].forEach((v) => eq(v, null, 'total')); });
  await t('missing-data lists contain only stored codes and names; grade and score are left blank', () => { const m = salaryCalc.missingTemplate('master', FY).trim().split('\r\n'); truthy(m.length === 3 && m.slice(1).every((l) => /^600[78],[^,]*,,,,,,$/.test(l)), m.join(' / ')); const sc = salaryCalc.missingTemplate('score', FY).trim().split('\r\n'); truthy(sc.includes('6007,' + FY + ',') && !sc.some((l) => l.startsWith('T-SCORE,')), sc.slice(0, 5).join(' / ')); });
  await t('filled grade list (TEST-ONLY grade, in the throwaway copy) imports, and a score-independent module then calculates those employees', () => {
    const filled = salaryCalc.missingTemplate('master', FY).trim().split('\r\n').map((l, i) => (i ? l.split(',').map((v, k) => (k === 2 ? '2.5' : v)).join(',') : l)).join('\n');
    eq(sim.importMasterCsv(filled, 'filled.csv').counts.added, 2, 'added'); salaryCalc.calculate(FY, flat);
    ['6007', '6008'].forEach((c) => { const r = row(flat, c); if (r.cur_basic !== null) eq(r.category, 'Successfully Calculated', c + ' ' + (r.reason || '')); });
    eq(row(flat, '6007').category, 'Successfully Calculated', '6007'); near(row(flat, '6007').new_basic, Number(base.Basic) + 1500, '6007 proposed Basic');
    eq(salaryCalc.missingTemplate('master', FY).trim().split('\r\n').length, 1, 'nothing left to fill');
  });

  await t('modules are named by their saved name and permanent ID, not by list position', async () => { const lab = () => salaryCalc.allModules().find((m) => m.id === pct).label; const a = lab(); await api('POST', '/api/model-creation/modules/delete', { id: flat }); eq(lab(), a, 'label after another module was deleted'); truthy(a.startsWith('Test Percent'), a); });

  if (SCALE.length) console.log('--- scale (TEST-ONLY generated employees in the throwaway copy)');
  let made = 0;
  for (const size of SCALE) {
    await t(`${size} employees: every one is processed, none skipped`, () => {
      db.exec('BEGIN'); for (; made < size; made++) addEmployee('T-L' + String(made).padStart(6, '0'), ['1.2', '1.8', '2.1', '2.5', '2.9'][made % 5], made % 100, [97, 94, 91, 88, 82, 30][made % 6] /* scores inside the configured ranges only - no range is invented for the 45-79 gap */); db.exec('COMMIT');
      let t0 = Date.now(); const c = salaryCalc.calculate(FY, pct); const calcMs = Date.now() - t0;
      t0 = Date.now(); const page = salaryCalc.results(FY, pct, { ...NOFILTER, pageSize: 25 }); const readMs = Date.now() - t0;
      truthy(c.calculated >= size, `only ${c.calculated} calculated`); eq(page.rows.length, 25, 'page size'); eq(page.pagination.total, c.eligible, 'total');
      console.log(`       ${c.eligible} eligible (${c.calculated} calculated) - calculation ${(calcMs / 1000).toFixed(1)} s, one results page ${(readMs / 1000).toFixed(1)} s`);
    });
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  db.close(); fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
