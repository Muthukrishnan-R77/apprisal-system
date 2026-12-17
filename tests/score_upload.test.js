'use strict';
/**
 * Performance Score Upload: preview / validation / confirmation / authorised correction / history, and the uploaded scores
 * flowing into the existing Salary Simulation engine (CTC1 / CTC2 / CTC3).
 *
 * Runs on THROWAWAY COPIES of data/appraisal.db - the live file is never modified (checked at the end).
 *   node --test tests/score_upload.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), http = require('http');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { DatabaseSync } = require('node:sqlite');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..');
const LIVE_DB = path.join(ROOT, 'data', 'appraisal.db');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const LIVE_HASH = sha(LIVE_DB);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvs-score-upload-'));
const DB_FILE = path.join(tmp, 'copy.db'), SERVER_DB = path.join(tmp, 'server.db');
fs.copyFileSync(LIVE_DB, DB_FILE); fs.copyFileSync(LIVE_DB, SERVER_DB);
process.env.APPRAISAL_IMPORTS_DIR = path.join(tmp, 'imports');

const db = new DatabaseSync(DB_FILE);
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const writeJson = (res, code, body) => res.done(code, body);
const money = require('../money');
const scale = require('../scale');
const matrixApi = require('../matrix')({ db, run, query, one, writeJson });
const sim = require('../sim')({ db, run, query, one, writeJson, matrixApi });
const modelCreation = require('../modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('../salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
const mcApi = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter(); req.method = method; req.headers = {};
  modelCreation.handle(req, { done: (code, out) => resolve({ code, ...out }) }, new URL(url, 'http://x'));
  if (method === 'POST') process.nextTick(() => { req.emit('data', JSON.stringify(body)); req.emit('end'); });
});
test.after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const FY = salaryCalc.financialYears()[0];
const HEAD = 'Employee Code,Employee Name,Financial Year,Appraisal Score';
const csvOf = (rows) => [HEAD, ...rows.map((r) => r.join(','))].join('\r\n');
const preview = (csv, o = {}) => sim.importScores(sim.scoreRowsOf({ csv }), 't.csv', { fy: FY, ...o });
const scoreOf = (code, fy = FY) => one('SELECT appraisal_score s FROM src_salary_history WHERE EmpCode = ? AND Increment_Date = ?', [code, fy]).s;
const snapshot = () => JSON.stringify([query('SELECT id, EmpCode, Increment_Date, appraisal_score, rank FROM src_salary_history ORDER BY id'), one('SELECT COUNT(*) n FROM score_upload_batches').n, one('SELECT COUNT(*) n FROM score_upload_changes').n, one('SELECT COUNT(*) n FROM audit_log').n]);
const cov = scale.validateRanges(query('SELECT label, min_score, max_score FROM performance_ranges WHERE is_active = 1 ORDER BY sequence, id'));
// scores used by the tests: inside the configured scale and inside a configured range (never a hard-coded range)
const inRange = (() => { const out = []; for (let v = cov.scale.max; v >= cov.scale.min && out.length < 3; v--) if (!scale.bandFor(v, null, cov).error) out.push(v); return out; })();
const outOfScale = cov.scale.max + 50;
// employees in the approval population with a salary record for FY (excluded employees are left alone)
const excluded = sim.empData.excludedMap(FY);
const emps = query('SELECT DISTINCT EmpCode c FROM src_salary_history WHERE Increment_Date = ? ORDER BY CAST(EmpCode AS INTEGER)', [FY]).map((r) => String(r.c)).filter((c) => !excluded.has(c));
const [A, B, C, D, E] = emps;
const liveModule = (one('SELECT id FROM mc_modules ORDER BY id LIMIT 1') || {}).id;

test('setup: data available for the tests', () => {
  assert.ok(FY, 'a financial year with salary records');
  assert.ok(emps.length >= 5, 'at least five employees with a salary record');
  assert.ok(inRange.length >= 2, 'at least two scores inside configured ranges');
  // two employees start WITHOUT a stored score (copy only), so a new upload can be tested
  run('UPDATE src_salary_history SET appraisal_score = NULL WHERE EmpCode IN (?, ?) AND Increment_Date = ?', [A, B, FY]);
});
test('template: actual employee codes and the financial-year structure the importer reads; CSV and Excel', () => {
  const csv = sim.scoreTemplate(FY, 'csv').replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(csv[0], HEAD);
  const codes = csv.slice(1).map((l) => l.split(',')[0]);
  assert.deepEqual(new Set(codes), new Set(query('SELECT DISTINCT EmpCode c FROM src_salary_history WHERE Increment_Date = ?', [FY]).map((r) => String(r.c))));
  csv.slice(1).forEach((l) => { const c = l.split(','); assert.equal(c[2], FY); assert.equal(c[3], '', 'score left blank - never pre-filled from rank'); });
  const wb = XLSX.read(sim.scoreTemplate(FY, 'xlsx'), { type: 'buffer' });
  assert.equal(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }).length, csv.length);
});
test('preview (CSV): counts valid, duplicate, invalid, missing and unknown records, and writes nothing', () => {
  const before = snapshot();
  const p = preview(csvOf([[A, 'x', FY, inRange[0]], [B, '', FY, inRange[1]], [C, '', FY, inRange[0]], [C, '', FY, inRange[1]], [D, '', FY, ''], [E, '', FY, 'abc'], [E, '', FY, outOfScale], ['NO-SUCH-EMP', '', FY, inRange[0]]]));
  assert.equal(snapshot(), before, 'preview wrote nothing');
  assert.equal(p.preview, true);
  assert.equal(p.counts.total, 8);
  assert.equal(p.counts.valid, 2, JSON.stringify(p.items));
  assert.equal(p.counts.duplicate, 2, 'C twice with different scores: both rejected');
  assert.equal(p.counts.missing, 1); assert.equal(p.counts.invalid, 2); assert.equal(p.counts.unknown, 1);
  assert.equal(p.counts.rejected, 6);
  assert.ok(p.rejected.every((r) => r.issue && r.reason), 'every rejection has an issue and a reason');
  assert.ok(p.warnings.some((w) => w.empcode === A && /differs from the Employee Master/.test(w.reason)), 'a different name is a warning, matching is on the code');
  assert.deepEqual(p.items.filter((x) => x.action === 'ADD').map((x) => x.empcode).sort(), [A, B].sort());
});
test('preview: identical duplicates keep the first row; employees are never matched by name', () => {
  const p = preview(csvOf([[A, '', FY, inRange[0]], [A, '', FY, inRange[0]]]));
  assert.equal(p.counts.valid, 1); assert.equal(p.counts.duplicate, 1);
  const name = one('SELECT NAME n FROM src_employee_master WHERE empcode = ?', [A]).n;
  const q = preview(csvOf([['', name, FY, inRange[0]]]));
  assert.equal(q.counts.valid, 0, 'a name without a code matches nobody'); assert.equal(q.counts.incomplete, 1);
});
test('financial-year matching: rows for another year are rejected; an employee without a salary record for the year is rejected', () => {
  const other = query('SELECT DISTINCT Increment_Date f FROM src_salary_history WHERE Increment_Date <> ?', [FY]).map((r) => r.f)[0] || '1999-00';
  const p = preview(csvOf([[A, '', other, inRange[0]]]));
  assert.equal(p.counts.fyMismatch, 1); assert.equal(p.counts.valid, 0);
  const noRec = one('SELECT empcode c FROM src_employee_master WHERE empcode NOT IN (SELECT EmpCode FROM src_salary_history WHERE Increment_Date = ?) LIMIT 1', [FY]);
  if (noRec) { const q = sim.importScores(sim.scoreRowsOf({ csv: csvOf([[noRec.c, '', FY, inRange[0]]]) }), 't.csv', {}); assert.equal(q.counts.noSalary, 1); }
});
test('preview (Excel): the same validation for an .xlsx file', () => {
  const ws = XLSX.utils.aoa_to_sheet([HEAD.split(','), [A, '', FY, inRange[0]], ['NO-SUCH-EMP', '', FY, inRange[0]], [B, '', FY, '']]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Scores');
  const p = sim.importScores(sim.scoreRowsOf({ xlsx: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64') }), 't.xlsx', { fy: FY });
  assert.deepEqual([p.counts.total, p.counts.valid, p.counts.unknown, p.counts.missing], [3, 1, 1, 1]);
});
let batch1 = null;
test('confirmation: only valid records are saved, with upload history, change log and audit entry; rank is untouched', () => {
  const rankBefore = query('SELECT id, rank FROM src_salary_history ORDER BY id');
  const auditBefore = one('SELECT COUNT(*) n FROM audit_log').n;
  const r = sim.importScores(sim.scoreRowsOf({ csv: csvOf([[A, '', FY, inRange[0]], [B, '', FY, inRange[1]], ['NO-SUCH-EMP', '', FY, inRange[0]]]) }), 'scores.csv', { fy: FY, apply: true, userId: 1 });
  batch1 = r.batchId;
  assert.equal(r.counts.valid, 2); assert.equal(scoreOf(A), inRange[0]); assert.equal(scoreOf(B), inRange[1]);
  assert.deepEqual(query('SELECT id, rank FROM src_salary_history ORDER BY id'), rankBefore, 'employee rank is never changed');
  const b = sim.scoreBatch(r.batchId);
  assert.deepEqual([b.fy, b.file_name, b.total_n, b.imported_n, b.rejected_n, b.uploaded_by, b.mode, b.status], [FY, 'scores.csv', 3, 2, 1, one('SELECT full_name n FROM users WHERE id = 1').n, 'NEW', 'Imported with rejections']);
  assert.equal(b.changes.length, 2); assert.ok(b.changes.every((c) => c.old_score === null && c.action === 'ADD'));
  assert.equal(b.rejected[0].issue, 'Unknown employee');
  assert.equal(one('SELECT COUNT(*) n FROM audit_log').n, auditBefore + 1);
  assert.ok(sim.scoreHistory(FY).rows.some((x) => x.id === r.batchId && x.batch === r.batch));
});
test('no accidental overwrite: a different score for a stored employee is rejected unless it is an authorised correction', () => {
  const before = snapshot();
  const p = sim.importScores(sim.scoreRowsOf({ csv: csvOf([[A, '', FY, inRange[1]]]) }), 's.csv', { fy: FY, apply: true, userId: 1 });
  assert.equal(p.counts.valid, 0); assert.equal(p.counts.alreadyStored, 1); assert.equal(scoreOf(A), inRange[0], 'stored score kept');
  assert.notEqual(snapshot(), before, 'the rejected upload is still recorded in the history');
  assert.equal(preview(csvOf([[A, '', FY, inRange[0]]])).counts.unchanged, 1, 'the same score again is "unchanged", not an error');
});
test('authorised correction: approver role and reason required; old and new score kept in the history', () => {
  const approvers = sim.authorisedApprovers();
  const nonApprover = query('SELECT id FROM users WHERE status = 1').map((u) => u.id).find((id) => !approvers.users.some((u) => u.id === id));
  if (nonApprover) assert.throws(() => sim.authoriseScoreCorrection(nonApprover, 'valid reason'), /approver role/);
  assert.ok(approvers.users.length, 'at least one user in an approver role');
  const ok = approvers.users[0];
  assert.throws(() => sim.authoriseScoreCorrection(ok.id, ''), /reason/);
  assert.equal(sim.authoriseScoreCorrection(ok.id, 'Committee review').id, ok.id);
  const r = sim.importScores(sim.scoreRowsOf({ csv: csvOf([[A, '', FY, inRange[1]]]) }), 'fix.csv', { fy: FY, apply: true, update: true, userId: ok.id, reason: 'Committee review' });
  assert.equal(r.counts.toUpdate, 1); assert.equal(scoreOf(A), inRange[1]);
  const b = sim.scoreBatch(r.batchId);
  assert.equal(b.mode, 'CORRECTION'); assert.equal(b.reason, 'Committee review');
  assert.deepEqual([b.changes[0].old_score, b.changes[0].new_score, b.changes[0].action], [inRange[0], inRange[1], 'UPDATE']);
  assert.match(one('SELECT description d FROM audit_log ORDER BY id DESC LIMIT 1').d, /Correction reason: Committee review/);
});
test('salary simulation uses the uploaded score: configured range, matrix value, increment and CTC1 / CTC2 / CTC3 from the existing engine', { skip: !liveModule && 'no Model Creation module' }, () => {
  const r = salaryCalc.calculate(FY, liveModule);
  const rows = []; for (let page = 1; ; page++) { const x = salaryCalc.results(FY, liveModule, { dept: '', grade: '', location: '', q: '', page, pageSize: 200 }); rows.push(...x.rows); if (page >= x.pagination.pages) break; }
  const row = rows.find((x) => String(x.empcode) === A);
  assert.ok(row, 'uploaded employee is calculated'); assert.equal(row.score, inRange[1], 'the uploaded (corrected) score is used');
  assert.equal(r.eligible, rows.length);
  const band = scale.bandFor(inRange[1], null, cov);
  const d = JSON.parse(one('SELECT r.detail_json j FROM sc_results r JOIN sc_runs u ON u.id = r.run_id WHERE u.fy = ? AND u.module_id = ? AND r.empcode = ?', [FY, liveModule, A]).j);
  if (d.matrix) assert.equal(d.matrix.range, band.label, 'range from the configured performance ranges');
  // the no-save preview gives exactly what calculate() saved (same engine, same formulas)
  const pv = salaryCalc.preview(FY, liveModule, [A, B]);
  const pa = pv.rows.find((x) => x.empcode === A);
  ['new_basic', 'new_gross', 'new_ctc1', 'new_ctc2', 'new_ctc3', 'cur_ctc1'].forEach((k) => assert.equal(pa[k], row[k] ?? null, k));
  assert.equal(pa.range, d.matrix ? d.matrix.range : null);
  if (row.status === 'CALCULATED') {
    const p = d.proposed;
    assert.equal(p.CTC, money.add(p.Gross, p.PF, p.ESI, p.Bonus), 'monthly CTC = Gross + PF + ESI + Bonus');
    assert.equal(row.new_ctc1, money.roundRupee(p.CTC * 12), 'CTC1 = monthly CTC x 12');
    const st = Object.fromEntries(query('SELECT key, value FROM sim_settings').map((x) => [x.key, x.value]));
    if (st.ctc2_method === 'CURRENT_GAP') assert.equal(row.new_ctc2, money.add(row.new_ctc1, d.current.CTC2, -d.current.CTC1), 'CTC2 keeps the current CTC2 - CTC1 gap');
    if (st.ctc3_method === 'CURRENT_GAP') assert.equal(row.new_ctc3, money.add(row.new_ctc1, d.current.CTC3, -d.current.CTC1), 'CTC3 keeps the current CTC3 - CTC1 gap');
  }
});
test('a module that does not use the score still calculates without one; a score-based module reports the missing score', async () => {
  const m = await mcApi('POST', '/api/model-creation/modules/add', { name: 'TEST flat score-independent', increment_type: 'FIXED', increment_value: 1000, salary_basis: 'BASIC', highest_grade: 2.9, horizontal_decrement: 0, vertical_decrement: 0 });
  assert.ok(m.id, JSON.stringify(m));
  const g = await mcApi('POST', '/api/model-creation/matrix/generate', { module_id: m.id, params: { starting_grade: 2.9, horizontal_decrement: 0, vertical_decrement: 0 } });
  assert.ok(g.success, g.error);
  run('UPDATE src_salary_history SET appraisal_score = NULL WHERE EmpCode = ? AND Increment_Date = ?', [C, FY]);
  const flat = salaryCalc.preview(FY, m.id, [C]).rows[0];
  assert.equal(flat.status, 'CALCULATED', 'score-independent module: ' + flat.reason);
  if (liveModule) {
    const live = salaryCalc.preview(FY, liveModule, [C]).rows[0];
    assert.ok(live.status === 'CALCULATED' || /score/i.test(live.reason || '') || live.category === sim.STATUS.INVALID_SCORE, 'score-based module: missing score reported, never a default: ' + JSON.stringify(live));
    if (live.status !== 'CALCULATED') assert.equal(live.new_ctc1, null, 'no proposed CTC without the score');
  }
});

// ------------------------------------------------------------------ HTTP (server on its own copy)
const PORT = 3800 + Math.floor(Math.random() * 90);
let child = null, log = '';
const req = (p, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method: body ? 'POST' : 'GET', headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
    const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => { const b = Buffer.concat(ch); let json = null; try { json = JSON.parse(b.toString('utf8')); } catch { /* file */ } resolve({ code: res.statusCode, json, text: b.toString('utf8'), type: res.headers['content-type'] }); });
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});
test('API: server starts on a database copy', async () => {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env: { ...process.env, APPRAISAL_DB_PATH: SERVER_DB, PORT: String(PORT) } });
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 60 && !/running at/.test(log); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(log, /running at/, log);
});
test('API: template, preview (no write), confirm, correction rules and history', async () => {
  const t = await req('/api/sim/score-upload/template?fy=' + FY);
  assert.equal(t.code, 200); assert.match(t.type, /text\/csv/); assert.match(t.text, /Employee Code,Employee Name,Financial Year,Appraisal Score/);
  const sdb = () => { const d = new DatabaseSync(SERVER_DB, { readOnly: true }); const v = d.prepare('SELECT appraisal_score s FROM src_salary_history WHERE EmpCode = ? AND Increment_Date = ?').get(E, FY).s; const n = d.prepare('SELECT COUNT(*) n FROM score_upload_batches').get().n; d.close(); return [v, n]; };
  const before = sdb();
  const csv = csvOf([[E, '', FY, before[0] === inRange[0] ? inRange[1] : inRange[0]]]);
  const p = await req('/api/sim/score-upload/preview', { fy: FY, fileName: 'a.csv', csv });
  assert.equal(p.code, 200, p.text); assert.equal(p.json.preview, true);
  assert.deepEqual(sdb(), before, 'preview wrote nothing');
  assert.equal((await req('/api/sim/score-upload/confirm', { fy: FY, fileName: 'a.csv', csv })).code, 400, 'confirmation needs the uploader');
  const approvers = (await req('/api/sim/score-upload/users')).json.correctors.users;
  const nonApprover = (await req('/api/sim/score-upload/users')).json.users.find((u) => !approvers.some((a) => a.id === u.id));
  if (nonApprover) { const x = await req('/api/sim/score-upload/confirm', { fy: FY, fileName: 'a.csv', csv, update: true, userId: nonApprover.id, reason: 'not allowed' }); assert.equal(x.code, 400); assert.match(x.json.error, /approver role/); }
  const legacy = await req('/api/sim/appraisal-score-csv', { csv: `EmpCode,Increment_Date,Appraisal_Score\n${E},${FY},${inRange[0]}`, apply: true, update: true });
  assert.equal(legacy.code, 400, 'the original endpoint also refuses an unauthorised overwrite');
  const c = await req('/api/sim/score-upload/confirm', { fy: FY, fileName: 'a.csv', csv, userId: approvers[0].id, update: before[0] !== null, reason: before[0] !== null ? 'Test correction' : '' });
  assert.equal(c.code, 200, c.text); assert.equal(c.json.counts.valid, 1);
  const h = await req('/api/sim/score-upload/history?fy=' + FY);
  assert.equal(h.json.rows[0].id, c.json.batchId);
  const b = await req('/api/sim/score-upload/batch?id=' + c.json.batchId);
  assert.equal(b.json.changes.length, 1);
  const pv = await req(`/api/salary-calc/preview?fy=${FY}&module=${liveModule}&codes=${E}`);
  if (liveModule) { assert.equal(pv.code, 200, pv.text); assert.equal(pv.json.rows[0].score, c.json.items[0].score, 'salary simulation reads the uploaded score'); }
});
test('API: stop server', async () => { if (child && child.exitCode === null) { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; } });
test('the live database file is unchanged', () => { assert.equal(sha(LIVE_DB), LIVE_HASH); });
