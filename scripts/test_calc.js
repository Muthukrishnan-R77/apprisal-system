'use strict';
// Unit tests for calc.js - run with:  node scripts/test_calc.js
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { computeStructure, verifyFormulas, verifyConfigured, describeFormula, diff, PENDING, applyCtcIncrementToBasic, grossFromComponents } = require('../calc');

let passed = 0, failed = 0;
const t = (name, fn) => { try { fn(); passed++; console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); } };

t('Option 1: monthly CTC increment is applied to Basic and Gross is recalculated from company components', () => {
  const cur = { Basic: 20000, DA: 4000, HRA: 3000, Edn: 200, Medi: 500, Conv: 800, Wash: 250, Spl: 500, PDA: 0 };
  const r = applyCtcIncrementToBasic(cur, 10000);
  assert.strictEqual(r.Basic, 30000);
  assert.strictEqual(r.BasicDA, 34000);
  assert.strictEqual(r.Gross, 39250);
  assert.strictEqual(r.reason, null);
});

t('Option 1: annual CTC increment is converted to monthly amount before applying to Basic', () => {
  const cur = { Basic: 20000, DA: 4000, HRA: 3000, Edn: 200, Medi: 500, Conv: 800, Wash: 250, Spl: 500, PDA: 0 };
  const annualIncrement = 12000;
  const monthlyEquivalent = annualIncrement / 12;
  const r = applyCtcIncrementToBasic(cur, monthlyEquivalent);
  assert.strictEqual(r.Basic, 21000);
  assert.strictEqual(r.BasicDA, 25000);
  assert.strictEqual(r.Gross, 30250);
});

t('Option 1: missing DA does not get replaced with zero', () => {
  const cur = { Basic: 20000, DA: null, HRA: 3000 };
  const r = applyCtcIncrementToBasic(cur, 10000);
  assert.strictEqual(r.Basic, 30000);
  assert.strictEqual(r.BasicDA, null);
  assert.strictEqual(r.Gross, null);
  assert.match(r.reason, /DA is blank/);
});

t('Gross component helper matches confirmed formula and treats blank allowances as zero', () => {
  const r = grossFromComponents({ DA: 4000, HRA: 3000, Edn: null, Medi: 500, Conv: 800, Wash: 250, Spl: 500, PDA: 0 }, 30000);
  assert.strictEqual(r.basicDA, 34000);
  assert.strictEqual(r.value, 39050);
});

// dummy employee 7001, FY 2025-26 (values copied from the imported CSV)
const cur7001 = { Basic: 9180, DA: 4536, BasicDA: 13716, HRA: 1944, Edn: 540, Medi: 540, Conv: 756, Wash: 324, Spl: 1080, PDA: 0, Gross: 18900, PF: 1101.6, ESI: 141.75, Bonus: 764.69, CTC: 20908.04, CTC1: 250896.48, CTC2: 253896.48, CTC3: 256896.48 };
const allOk = () => true;
const cfgFull = { pf_method: 'PCT_OF_BASIC', pf_rate: '12', esi_method: 'UNCHANGED', bonus_method: 'UNCHANGED', ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12', ctc2_method: 'CURRENT_GAP', ctc3_method: 'CURRENT_GAP' };
const cfgDefault = { pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12', esi_method: 'NOT_CONFIGURED', bonus_method: 'NOT_CONFIGURED', ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12', ctc2_method: 'NOT_CONFIGURED', ctc3_method: 'NOT_CONFIGURED' };

t('full configuration: Module 2 (+10,000 Basic) for 7001 follows Gross+PF+ESI+Bonus and CTC1 = CTC x 12 rounded', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: cfgFull, ok: allOk });
  assert.deepStrictEqual(r.pending, {});
  assert.strictEqual(r.values.Basic, 19180);
  assert.strictEqual(r.values.PF, 2301.6);                    // 12% x 19,180
  assert.strictEqual(r.values.ESI, 141.75);
  assert.strictEqual(r.values.Bonus, 764.69);
  assert.strictEqual(r.values.CTC, 32108.04);                 // 28,900 + 2,301.60 + 141.75 + 764.69
  assert.strictEqual(r.values.CTC1, 385296);                  // round(32,108.04 x 12 = 385,296.48)
  assert.strictEqual(r.values.CTC2, 388296);                  // CTC1 + (253,896.48 - 250,896.48)
  assert.strictEqual(r.values.CTC3, 391296);
  assert.strictEqual(r.values.BasicDA, 23716);                // 19,180 + 4,536
});

t('default configuration: nothing is invented - PF mismatch, ESI, Bonus, CTC, CTC1, CTC2, CTC3 are all pending', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: cfgDefault, ok: allOk });
  ['PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'].forEach((k) => { assert.strictEqual(r.values[k], null, k + ' must be null'); assert.ok(r.pending[k], k + ' needs a pending reason'); });
  assert.ok(/gives ₹1645\.92 but the imported PF is ₹1101\.6/.test(r.pending.PF), r.pending.PF);   // (Basic+DA) x 12% does not fit the dummy data
  assert.ok(/ESI rule is not configured - HR must confirm/.test(r.pending.ESI), r.pending.ESI);
  assert.strictEqual(r.status.ESI.state, 'NOT_CONFIGURED');
  assert.strictEqual(r.status.PF.state, 'VERIFICATION_FAILED');
  assert.ok(/blocked by: .*PF.*ESI.*Bonus/.test(r.pending.CTC), r.pending.CTC);
  assert.strictEqual(r.status.CTC.state, 'DEPENDENCY');
  assert.deepStrictEqual(r.status.CTC.blockedBy, ['PF', 'ESI', 'Bonus']);
  assert.strictEqual(r.values.Gross, 28900);                  // Gross still computed (existing Gross method)
});

t('CTC2 / CTC3 stay pending when only CTC2 is configured; CTC3 is NOT assumed equal to CTC1 or CTC2', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: { ...cfgFull, ctc3_method: 'NOT_CONFIGURED' }, ok: allOk });
  assert.strictEqual(r.values.CTC2, 388296);
  assert.strictEqual(r.values.CTC3, null);
  assert.strictEqual(r.status.CTC3.state, 'NOT_CONFIGURED');
  assert.ok(/never assumed equal to CTC1/.test(r.pending.CTC3));
});

t('RATIO_TO_CTC1 method', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: { ...cfgFull, ctc2_method: 'RATIO_TO_CTC1' }, ok: allOk });
  assert.strictEqual(r.values.CTC2, Math.round(385296 * (253896.48 / 250896.48) * 100) / 100);
});

t('company record 6007 FY 2024-25: PF = 12% x (Basic+DA) reproduces the imported PF', () => {
  const cur = { Basic: 8330, DA: 8670, BasicDA: 17000, HRA: 4510, Edn: 600, Medi: 400, Conv: 400, Wash: 1095, Spl: null, PDA: null, Gross: 24005, PF: 2040, ESI: 0, Bonus: 3081, CTC: 29126, CTC1: 349512, CTC2: 368772, CTC3: 378580 };
  const r = computeStructure({ cur, revised: { Basic: 8830, Gross: 24505 }, cfg: { ...cfgFull, pf_method: 'PCT_OF_BASIC_DA' }, ok: allOk });
  assert.strictEqual(r.pending.PF, undefined);
  assert.strictEqual(r.values.PF, 2100);                      // 12% x (8,830 + 8,670) = 2,100
  assert.strictEqual(r.values.CTC, 24505 + 2100 + 0 + 3081);  // blank Spl / PDA are NOT treated as zero in revised components
  assert.strictEqual(r.values.Spl, null);
});

t('a blank imported value is never treated as zero (ESI blank -> pending)', () => {
  const r = computeStructure({ cur: { ...cur7001, ESI: null }, revised: { Basic: 19180, Gross: 28900 }, cfg: cfgFull, ok: allOk });
  assert.strictEqual(r.values.ESI, null);
  assert.strictEqual(r.status.ESI.state, 'DATA_MISSING');
  assert.ok(/ESI is blank in the imported salary record/.test(r.pending.ESI));
  assert.strictEqual(r.values.CTC, null);
});

t('revised Basic pending -> every dependent value pending', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: null, Gross: null }, cfg: cfgFull, ok: allOk });
  ['Basic', 'PF', 'CTC', 'CTC1', 'CTC2', 'CTC3'].forEach((k) => assert.strictEqual(r.values[k], null, k));
});

t('approval tracking: values built on unapproved formulas are marked provisional', () => {
  const approved = new Set(['GROSS', 'ESI', 'BONUS']);
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900, grossDeps: ['GROSS'] }, cfg: cfgFull, ok: (c) => approved.has(c) });
  assert.deepStrictEqual(r.unapproved.PF, ['PF']);
  assert.deepStrictEqual(r.unapproved.CTC, ['PF']);           // CTC inherits the unapproved PF formula
  assert.deepStrictEqual(r.unapproved.CTC1, ['PF']);
  assert.ok(r.unapproved.CTC2.includes('CTC2') && r.unapproved.CTC2.includes('PF'));
  assert.strictEqual(r.unapproved.Gross, undefined);
  assert.strictEqual(r.unapproved.ESI, undefined);
});

t('configured PCT_OF_GROSS ESI is accepted only if it reproduces the imported ESI (0.75% x Gross fits the dummy data)', () => {
  const ok = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: { ...cfgFull, esi_method: 'PCT_OF_GROSS', esi_rate: '0.75' }, ok: allOk });
  assert.strictEqual(ok.values.ESI, 216.75);                  // 0.75% x 28,900
  const bad = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: { ...cfgFull, esi_method: 'PCT_OF_GROSS', esi_rate: '4.75' }, ok: allOk });
  assert.strictEqual(bad.values.ESI, null);
  assert.ok(/imported ESI/.test(bad.pending.ESI));
});

t('invalid rates are rejected, not guessed', () => {
  const r = computeStructure({ cur: cur7001, revised: { Basic: 19180, Gross: 28900 }, cfg: { ...cfgFull, pf_rate: '' }, ok: allOk });
  assert.strictEqual(r.values.PF, null);
  assert.ok(/percentage is not set/.test(r.pending.PF));
});

t('diff helper', () => {
  assert.deepStrictEqual(diff(110, 100), { amount: 10, pct: 10 });
  assert.deepStrictEqual(diff(null, 100), { amount: null, pct: null });
});

t('describeFormula never claims a formula is company-approved', () => {
  assert.strictEqual(describeFormula('PF', 'NOT_CONFIGURED', 12), 'No calculation method selected');
  assert.ok(/12% × \(Proposed Basic \+ DA\)/.test(describeFormula('PF', 'PCT_OF_BASIC_DA', 12)));
});

// --- verification against the files that exist in the project (read-only) ---------------------------------------
t('verifyFormulas on company-data/emp_ctc.csv (company records) matches the documented figures', () => {
  const f = path.join(__dirname, '..', 'company-data', 'emp_ctc.csv');
  if (!fs.existsSync(f)) { console.log('     (skipped - file not present)'); return; }
  const lines = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(','));
  const rows = lines.slice(1).map((l) => Object.fromEntries(lines[0].map((c, i) => [c, l[i] === '' ? null : l[i]])));
  const v = verifyFormulas(rows);
  const get = (s) => v.results.find((x) => x.formula.startsWith(s));
  assert.strictEqual(v.withComponents, 27);
  assert.deepStrictEqual([get('Basic + DA').matched, get('Basic + DA').tested], [27, 27]);
  assert.deepStrictEqual([get('Gross =').matched, get('Gross =').tested], [27, 27]);
  assert.deepStrictEqual([get('PF = 12% × (Basic + DA)').matched, get('PF = 12% × (Basic + DA)').tested], [27, 27]);
  assert.strictEqual(get('PF = 12% × Basic').matched, 1);
  assert.deepStrictEqual([get('CTC1 within').matched, get('CTC1 within').tested], [27, 27]);
  assert.strictEqual(get('CTC2 and CTC3').matched, 0);        // no constant relationship
});


// ---------------------------------------------------------------------------- component states, dependency chain, prospective approval
const dataNew = { Basic: 12960, DA: 2592, BasicDA: 15552, HRA: 1944, Edn: 200, Medi: 500, Conv: 800, Wash: 250, Spl: 500, PDA: 0, Gross: 19746, PF: 1866.24, ESI: 148.09, Bonus: 1295.48, CTC: 23055.81, CTC1: 276669.72, CTC2: 298803.3, CTC3: 304336.69 };
const cfgApproved = { ...cfgFull, pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12', esi_method: 'PCT_OF_GROSS', esi_rate: '2', bonus_method: 'PCT_OF_BASIC', bonus_rate: '2', ctc_method: 'COMPONENTS', ctc1_method: 'MONTHLY_X12', ctc2_method: 'CURRENT_GAP', ctc3_method: 'CURRENT_GAP' };
const infoApproved = (flags = {}) => (c) => ({ status: 'Approved', prospective: !!flags[c] });

t('approved PF that reproduces the data is used; an unrelated unresolved rule (ESI) does not block it', () => {
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg: cfgApproved, ok: allOk, info: infoApproved() });
  assert.strictEqual(r.values.PF, 3066.24);                   // 12% x (22,960 + 2,592)
  assert.strictEqual(r.status.PF.state, 'CALCULATED');
  assert.strictEqual(r.status.Gross.state, 'CALCULATED');
  assert.strictEqual(r.values.Gross, 29746);
});

t('approved ESI / Bonus that do NOT reproduce the data are reported as "approved but not verified" - not as a generic pending', () => {
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg: cfgApproved, ok: allOk, info: infoApproved() });
  assert.strictEqual(r.status.ESI.state, 'VERIFICATION_FAILED');
  assert.strictEqual(r.status.ESI.approval, 'Approved');
  assert.ok(/Approved but not verified/.test(r.status.ESI.label), r.status.ESI.label);
  assert.ok(/gives ₹394\.92 but the imported ESI is ₹148\.09/.test(r.pending.ESI), r.pending.ESI);
  assert.ok(/gives ₹259\.2 but the imported Bonus is ₹1295\.48/.test(r.pending.Bonus), r.pending.Bonus);
});

t('dependency chain: Monthly CTC <- ESI + Bonus, CTC1 <- Monthly CTC, CTC2/CTC3 <- CTC1', () => {
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg: cfgApproved, ok: allOk, info: infoApproved() });
  assert.strictEqual(r.status.CTC.state, 'DEPENDENCY');
  assert.deepStrictEqual(r.status.CTC.blockedBy, ['ESI', 'Bonus']);
  assert.ok(/ESI \(Approved but not verified/.test(r.pending.CTC) && /Bonus \(Approved but not verified/.test(r.pending.CTC), r.pending.CTC);
  assert.strictEqual(r.status.CTC1.chain, 'Annual CTC1 ← Monthly CTC ← ESI + Bonus');
  assert.deepStrictEqual(r.status.CTC2.blockedBy, ['CTC1']);
  assert.strictEqual(r.values.CTC1, null);
});

t('data-supported rules calculate end to end when configured (ESI 0.75% of Gross, Bonus 8.33% of Basic + DA)', () => {
  const cfg = { ...cfgApproved, esi_rate: '0.75', bonus_method: 'PCT_OF_BASIC_DA', bonus_rate: '8.33' };
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg, ok: allOk, info: infoApproved() });
  assert.strictEqual(r.values.ESI, 223.1);                    // 0.75% x 29,746 = 223.095
  assert.strictEqual(r.values.Bonus, 2128.48);                // 8.33% x (22,960 + 2,592) = 2,128.4816
  assert.strictEqual(r.values.CTC, Math.round((29746 + 3066.24 + 223.1 + 2128.48) * 100) / 100);   // 35,163.82
  assert.strictEqual(r.values.CTC1, Math.round(r.values.CTC * 12));
  assert.strictEqual(r.values.CTC2, Math.round((r.values.CTC1 + (dataNew.CTC2 - dataNew.CTC1)) * 100) / 100);
  assert.strictEqual(r.status.CTC1.state, 'CALCULATED');
  assert.ok(/Verified and calculated/.test(r.status.ESI.label), r.status.ESI.label);
});

t('HR approval for PROSPECTIVE use lets a formula that does not reproduce history calculate - with the warning kept', () => {
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg: cfgApproved, ok: allOk, info: infoApproved({ ESI: true, BONUS: true }) });
  assert.strictEqual(r.values.ESI, 594.92);                   // 2% x 29,746
  assert.strictEqual(r.values.Bonus, 459.2);                  // 2% x 22,960
  assert.ok(r.warnings.ESI && /Historical check failed/.test(r.warnings.ESI));
  assert.ok(/prospective use/.test(r.status.ESI.label));
  assert.notStrictEqual(r.values.CTC1, null);
});

t('prospective flag is ignored unless the formula is actually approved', () => {
  const info = (c) => ({ status: c === 'ESI' ? 'Pending HR Approval' : 'Approved', prospective: true });
  const r = computeStructure({ cur: dataNew, revised: { Basic: 22960, Gross: 29746 }, cfg: cfgApproved, ok: (c) => c !== 'ESI', info });
  assert.strictEqual(r.status.ESI.state, 'VERIFICATION_FAILED');
  assert.ok(/awaiting HR approval/i.test(r.status.ESI.label), r.status.ESI.label);
});

t('verifyConfigured reports how many imported records each configured formula reproduces', () => {
  const rows = [{ Basic: 12000, DA: 2400, 'Basic + DA': 14400, Gross: 18450, PF: 1728, ESI: 138.38, Bonus: 1199.52 }, { Basic: 12960, DA: 2592, 'Basic + DA': 15552, Gross: 19746, PF: 1866.24, ESI: 148.09, Bonus: 1295.48 }];
  const v = verifyConfigured(rows, cfgApproved);
  assert.deepStrictEqual(v.PF, { tested: 2, matched: 2 });
  assert.deepStrictEqual(v.ESI, { tested: 2, matched: 0 });
  assert.deepStrictEqual(v.BONUS, { tested: 2, matched: 0 });
  const w = verifyConfigured(rows, { ...cfgApproved, esi_rate: '0.75', bonus_method: 'PCT_OF_BASIC_DA', bonus_rate: '8.33' });
  assert.deepStrictEqual([w.ESI.matched, w.BONUS.matched], [2, 2]);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
