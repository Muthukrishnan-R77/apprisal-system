'use strict';
// Integration test for the selected business rule:
// CTC / CTC1 / CTC2 / CTC3 basis increment -> apply monthly-equivalent increment to Basic,
// recalculate Gross from the confirmed company component formula, then run calc.js dependencies.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const calc = require('../calc');

const file = path.join(__dirname, '..', 'company-data', 'new_dataset', 'Sheet1_emp_ctc.csv');
assert.ok(fs.existsSync(file), 'new_dataset salary CSV must exist');
const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
const headers = lines[0].split(',');
const rows = lines.slice(1).map((line) => {
  const cells = line.split(',');
  return Object.fromEntries(headers.map((h, i) => [h, cells[i] === '' || cells[i] === undefined ? null : cells[i]]));
});
const num = (v) => v === null || v === undefined || String(v).trim() === '' ? null : Number(v);
const toCur = (r) => ({
  Basic: num(r.Basic), DA: num(r.DA), BasicDA: num(r['Basic + DA']),
  HRA: num(r.HRA), Edn: num(r.Edn), Medi: num(r.Medi), Conv: num(r.Conv),
  Wash: num(r.Wash), Spl: num(r.Spl), PDA: num(r.PDA), Gross: num(r.Gross),
  PF: num(r.PF), ESI: num(r.ESI), Bonus: num(r.Bonus), CTC: num(r.CTC),
  CTC1: num(r.CTC1), CTC2: num(r.CTC2), CTC3: num(r.CTC3),
});
const cfg = {
  pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12',
  esi_method: 'PCT_OF_GROSS', esi_rate: '0.75',
  bonus_method: 'PCT_OF_BASIC_DA', bonus_rate: '8.33',
  ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12',
  ctc2_method: 'CURRENT_GAP', ctc3_method: 'CURRENT_GAP',
};
const selectedFy = rows.filter((r) => r.Increment_Date === '2025-26');
assert.strictEqual(selectedFy.length, 139, 'expected 139 employees for FY 2025-26');

let calculated = 0;
for (const r of selectedFy) {
  const cur = toCur(r);
  const increment = 10000; // monthly fixed-value CTC basis test module
  const revision = calc.applyCtcIncrementToBasic(cur, increment);
  assert.ok(revision.Basic !== null, `${r.EmpCode}: proposed Basic is null`);
  assert.ok(revision.Gross !== null, `${r.EmpCode}: proposed Gross is null`);
  const result = calc.computeStructure({
    cur,
    revised: { Basic: revision.Basic, Gross: revision.Gross, basicDeps: ['BASIC'], grossDeps: [] },
    cfg,
    ok: () => true,
    info: () => ({ status: 'Approved', prospective: false }),
  });
  for (const key of ['Basic', 'BasicDA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3']) {
    assert.notStrictEqual(result.values[key], null, `${r.EmpCode}: ${key} is null (${result.pending[key] || 'no reason'})`);
    assert.notStrictEqual(result.values[key], undefined, `${r.EmpCode}: ${key} is undefined`);
  }
  assert.strictEqual(result.pending && Object.keys(result.pending).length, 0, `${r.EmpCode}: pending ${JSON.stringify(result.pending)}`);
  calculated++;
}
console.log(`PASS CTC-basis Option 1 integration: ${calculated}/${selectedFy.length} employees fully calculated; 0 null outputs.`);
