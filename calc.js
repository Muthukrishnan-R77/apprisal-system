'use strict';
/**
 * Salary-structure calculator (pure functions - no database, no HTTP).
 *
 * CONFIRMED definitions (verified against the imported records, see verifyFormulas):
 *   Basic + DA = Basic + DA
 *   Gross      = Basic + DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA
 *   CTC        = Gross + PF + ESI + Bonus
 *   CTC1       = Monthly CTC x 12, rounded to the nearest rupee
 *
 * NOT confirmed (must be configured and HR-approved, never assumed):
 *   PF base/percentage, ESI method, Bonus method, CTC2 method, CTC3 method.
 *
 * A value is only calculated when its formula is configured AND the configured formula reproduces the
 * IMPORTED value for the same employee. Otherwise it is reported as "Pending Formula Configuration".
 * Blank source values are never treated as zero (except blank allowances inside the Gross identity, which the data confirms).
 */
const money = require('./money');

const PENDING = 'Pending Formula Configuration';
// decimal-safe rounding (half-up on the decimal value; see money.js). Math.round(v * 100) / 100 rounded 1.005 to 1.00.
const r2 = money.round2;
// a finite number or null: NaN, Infinity, undefined, null, '' and non-numeric text never enter a calculation
const num = money.toNumber;
const ALLOWANCES = ['HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA'];

/**
 * Validates one imported salary record BEFORE any calculation (used by the employee validation of every screen).
 * missing:      components the calculation needs that are blank / not numeric (never treated as zero)
 * inconsistent: imported values that contradict the confirmed definitions (the record itself is wrong)
 * Blank allowances (HRA ... PDA) are allowed: the confirmed Gross identity counts them as zero.
 */
const REQUIRED_COMPONENTS = ['Basic', 'DA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'];
function validateSalaryRecord(cur, extraRequired = []) {
  const c = cur || {};
  const missing = [...new Set([...REQUIRED_COMPONENTS, ...extraRequired])].filter((k) => num(c[k]) === null);
  const inconsistent = [];
  const n = (k) => num(c[k]);
  ['Basic', 'DA', 'Gross', 'CTC', 'CTC1'].forEach((k) => { if (n(k) !== null && n(k) < 0) inconsistent.push(`${k} is negative (${n(k)})`); });
  if (n('Basic') === 0) inconsistent.push('Basic is zero - a zero salary cannot be revised by a percentage and is not a valid salary record');
  if (n('Basic') !== null && n('DA') !== null && n('BasicDA') !== null && Math.abs(money.add(n('Basic'), n('DA')) - n('BasicDA')) > 0.01) inconsistent.push(`Basic + DA is ${n('BasicDA')} but Basic ${n('Basic')} + DA ${n('DA')} = ${money.add(n('Basic'), n('DA'))}`);
  if (n('Basic') !== null && n('DA') !== null && n('Gross') !== null) {
    const g = money.sum([n('Basic'), n('DA'), ...ALLOWANCES.map((a) => n(a) ?? 0)]);
    if (Math.abs(g - n('Gross')) > 0.01) inconsistent.push(`Gross is ${n('Gross')} but Basic + DA + allowances = ${g}`);
  }
  if (['Gross', 'PF', 'ESI', 'Bonus', 'CTC'].every((k) => n(k) !== null)) {
    const t = money.sum([n('Gross'), n('PF'), n('ESI'), n('Bonus')]);
    if (Math.abs(t - n('CTC')) > 1.0) inconsistent.push(`Monthly CTC is ${n('CTC')} but Gross + PF + ESI + Bonus = ${t}`);
  }
  if (n('CTC') !== null && n('CTC1') !== null && Math.abs(money.roundRupee(n('CTC') * 12) - n('CTC1')) > 12) inconsistent.push(`Annual CTC1 is ${n('CTC1')} but Monthly CTC × 12 = ${money.roundRupee(n('CTC') * 12)}`);
  return { missing, inconsistent, ok: !missing.length && !inconsistent.length };
}

/**
 * Recalculate Gross from the confirmed company component definition.
 * Blank allowance fields are treated as zero, matching the documented imported-data
 * Gross identity. Basic and DA are required; a missing value is never invented.
 */
function grossFromComponents(cur, proposedBasic) {
  const basic = num(proposedBasic);
  const da = num(cur && cur.DA);
  if (basic === null) return { value: null, basicDA: null, reason: 'Proposed Basic is unavailable' };
  if (da === null) return { value: null, basicDA: null, reason: 'DA is blank in the salary record' };
  // summed in whole paise: no floating-point drift, no component added twice (Basic + DA is formed once, allowances exclude Basic and DA)
  const basicDA = money.add(basic, da);
  return { value: money.sum([basicDA, ...ALLOWANCES.map((key) => num(cur && cur[key]) ?? 0)]), basicDA, reason: null };
}

/**
 * User-selected rule for CTC-basis increments:
 * convert the selected basis increment to monthly amount before calling this helper,
 * add it to Basic, then recalculate Gross using grossFromComponents().
 * Annual CTC1/CTC2/CTC3 increments must therefore be divided by 12 by the caller.
 */
function applyCtcIncrementToBasic(cur, monthlyIncrement) {
  const basic = num(cur && cur.Basic);
  const increment = num(monthlyIncrement);
  if (basic === null) return { Basic: null, BasicDA: null, Gross: null, reason: 'Basic is blank in the salary record' };
  if (increment === null) return { Basic: null, BasicDA: null, Gross: null, reason: 'Monthly increment is unavailable' };
  const proposedBasic = money.add(basic, increment);
  const gross = grossFromComponents(cur, proposedBasic);
  return { Basic: proposedBasic, BasicDA: gross.basicDA, Gross: gross.value, reason: gross.reason };
}

const METHOD_OPTIONS = {
  pf_method: ['NOT_CONFIGURED', 'PCT_OF_BASIC_DA', 'PCT_OF_BASIC'],
  esi_method: ['NOT_CONFIGURED', 'UNCHANGED', 'PCT_OF_GROSS'],
  bonus_method: ['NOT_CONFIGURED', 'UNCHANGED', 'PCT_OF_BASIC', 'PCT_OF_BASIC_DA'],
  ctc_method: ['NOT_CONFIGURED', 'COMPONENTS', 'DELTA', 'PROPORTIONAL'],
  ctc1_method: ['NOT_CONFIGURED', 'MONTHLY_X12'],
  ctc2_method: ['NOT_CONFIGURED', 'CURRENT_GAP', 'RATIO_TO_CTC1'],
  ctc3_method: ['NOT_CONFIGURED', 'CURRENT_GAP', 'RATIO_TO_CTC1'],
};

/** Plain-language description of a configured method (shown on the approval screen). */
function describeFormula(component, method, rate) {
  const R = rate === null || rate === undefined || rate === '' ? '(rate not set)' : `${rate}%`;
  if (!method || method === 'NOT_CONFIGURED') return 'No calculation method selected';
  switch (component) {
    case 'BASIC': return method === 'DELTA' ? 'Proposed Basic = Current Basic + the increment amount (monthly) - used only when the model\'s salary basis is not Basic' : 'Proposed Basic = Current Basic × (proposed basis component ÷ current basis component) - used only when the model\'s salary basis is not Basic';
    case 'GROSS': return method === 'GROSS_COMPONENTS' ? 'Proposed Gross = Proposed Basic + current DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA (confirmed company component formula)' : (method === 'DELTA' ? 'Proposed Gross = Current Gross + the Basic increment (Basic revised; DA, HRA and every other allowance unchanged)' : 'Proposed Gross = Current Gross × (proposed basis component ÷ current basis component)');
    case 'PF': return method === 'PCT_OF_BASIC_DA' ? `Proposed PF = ${R} × (Proposed Basic + DA)` : `Proposed PF = ${R} × Proposed Basic`;
    case 'ESI': return method === 'UNCHANGED' ? 'Proposed ESI = Current ESI (held at the imported value)' : `Proposed ESI = ${R} × Proposed Gross`;
    case 'BONUS': return method === 'UNCHANGED' ? 'Proposed Bonus = Current Bonus (held at the imported value)' : (method === 'PCT_OF_BASIC_DA' ? `Proposed Bonus = ${R} × (Proposed Basic + DA)` : `Proposed Bonus = ${R} × Proposed Basic`);
    case 'CTC': return method === 'COMPONENTS' ? 'Proposed monthly CTC = Proposed Gross + PF + ESI + Bonus (confirmed definition; needs the PF, ESI and Bonus formulas)' : (method === 'DELTA' ? 'Proposed CTC = Current CTC + the increment amount (placeholder, not a company formula)' : 'Proposed CTC = Current CTC × (proposed basis ÷ current basis) (placeholder, not a company formula)');
    case 'CTC2': return method === 'CURRENT_GAP' ? 'Proposed CTC2 = Proposed CTC1 + (Current CTC2 − Current CTC1)' : 'Proposed CTC2 = Proposed CTC1 × (Current CTC2 ÷ Current CTC1)';
    case 'CTC3': return method === 'CURRENT_GAP' ? 'Proposed CTC3 = Proposed CTC1 + (Current CTC3 − Current CTC1)' : 'Proposed CTC3 = Proposed CTC1 × (Current CTC3 ÷ Current CTC1)';
    default: return method;
  }
}

/**
 * Component states (never a bare "Pending"):
 *   CALCULATED          value produced (approval status says whether it is HR-approved / verified)
 *   NOT_CONFIGURED      no formula method selected - HR decision needed
 *   VERIFICATION_FAILED the configured formula does not reproduce the IMPORTED value of this record
 *   DATA_MISSING        a source value in the salary record is blank
 *   DEPENDENCY          cannot be calculated because an upstream component is blocked (blockedBy lists them)
 *   FAILED              the calculation cannot be completed (invalid percentage etc.)
 */
const KEY_OF = { Basic: 'BASIC', Gross: 'GROSS', PF: 'PF', ESI: 'ESI', Bonus: 'BONUS', CTC: 'CTC', CTC1: 'CTC', CTC2: 'CTC2', CTC3: 'CTC3' };
const NAME_OF = { Basic: 'Basic', Gross: 'Gross', PF: 'PF', ESI: 'ESI', Bonus: 'Bonus', CTC: 'Monthly CTC', CTC1: 'Annual CTC1', CTC2: 'Annual CTC2', CTC3: 'Annual CTC3' };

/** Human label for a component status ({state, approval, warning, blockedBy}). */
function stateLabel(st) {
  if (!st) return 'Not evaluated';
  const ap = st.approval;
  switch (st.state) {
    case 'NOT_CONFIGURED': return 'Formula not configured - awaiting HR confirmation';
    case 'VERIFICATION_FAILED': return ap === 'Approved' ? 'Approved but not verified (does not reproduce the imported value)' : ap === 'Rejected' ? 'Rejected by HR; does not reproduce the imported value' : 'Configured, awaiting HR approval; does not reproduce the imported value';
    case 'DATA_MISSING': return 'Source value missing in the salary record';
    case 'DEPENDENCY': return 'Blocked by ' + (st.blockedBy || []).map((b) => NAME_OF[b] || b).join(', ');
    case 'FAILED': return 'Calculation failed';
    case 'CALCULATED':
      if (st.warning) return 'Calculated - approved for prospective use (historical check failed)';
      return ap === 'Approved' || ap === 'Confirmed definition' ? 'Verified and calculated' : (ap === 'Rejected' ? 'Calculated - formula rejected by HR' : 'Calculated - formula awaiting HR approval (provisional)');
    default: return st.state;
  }
}
/** Short label for table cells. */
function stateShort(st) {
  if (!st) return 'Pending';
  switch (st.state) {
    case 'NOT_CONFIGURED': return 'Not configured';
    case 'VERIFICATION_FAILED': return st.approval === 'Approved' ? 'Approved, not verified' : 'Not verified';
    case 'DATA_MISSING': return 'Source missing';
    case 'DEPENDENCY': return 'Blocked: ' + (st.blockedBy || []).map((b) => NAME_OF[b] || b).join(', ');
    case 'FAILED': return 'Failed';
    default: return 'Calculated';
  }
}

/**
 * @param {object} p
 * @param {object} p.cur      current components as numbers/null: Basic, DA, BasicDA, HRA, Edn, Medi, Conv, Wash, Spl, PDA, Gross, PF, ESI, Bonus, CTC, CTC1, CTC2, CTC3
 * @param {object} p.revised  { Basic, Gross, CTCLegacy, basicDeps:[..], grossDeps:[..] } produced by the increment logic
 * @param {object} p.cfg      method settings (pf_method, pf_rate, esi_method, esi_rate, bonus_method, bonus_rate, ctc_method, ctc1_method, ctc2_method, ctc3_method)
 * @param {function} p.ok     (component) => true when that formula is HR-approved or a confirmed definition
 * @param {function} [p.info] (component) => { status, prospective }  approval status text and whether HR approved prospective use
 * @returns {{values:object, pending:object, unapproved:object, status:object, warnings:object}}
 */
function computeStructure({ cur, revised, cfg, ok, info }) {
  const infoOf = (c) => (info ? info(c) : { status: ok(c) ? 'Approved' : 'Pending HR Approval', prospective: false });
  const values = {}; const pending = {}; const unapproved = {}; const status = {}; const warnings = {};
  const dep = (name, comps) => { const u = [...new Set(comps)].filter((c) => !ok(c)); if (u.length) unapproved[name] = u; };
  const setPending = (name, why, state, blockedBy) => { values[name] = null; pending[name] = why; status[name] = { state: state || 'FAILED', reason: why, blockedBy: blockedBy || [] }; };
  const calculated = (name, warning) => { status[name] = { state: 'CALCULATED', reason: warning || null, blockedBy: [], warning: warning || null }; if (warning) warnings[name] = warning; };
  const chainOf = (name) => { const s = status[name]; if (!s || !s.blockedBy || !s.blockedBy.length) return NAME_OF[name] || name; return `${NAME_OF[name] || name} ← ${s.blockedBy.map((b) => chainOf(b)).join(' + ')}`; };
  const why = (k) => `${NAME_OF[k]}: ${stateLabel({ ...status[k], approval: infoOf(KEY_OF[k]).status })}`;

  // --- Basic, DA, allowances ------------------------------------------------------------------
  if (num(revised.Basic) === null) setPending('Basic', 'Revised Basic cannot be calculated (the Basic revision rule is not configured or the salary value is blank)', 'FAILED');
  else { values.Basic = revised.Basic; dep('Basic', revised.basicDeps || []); calculated('Basic'); }
  values.DA = cur.DA ?? null;
  ALLOWANCES.forEach((a) => { values[a] = cur[a] ?? null; });
  values.BasicDA = values.Basic !== null && values.Basic !== undefined && values.DA !== null ? money.add(values.Basic, values.DA) : null;
  if (values.BasicDA === null) pending.BasicDA = values.Basic === null || values.Basic === undefined ? 'Revised Basic is not available' : 'DA is blank in the salary record';

  // --- Gross (existing Gross method) ----------------------------------------------------------
  if (num(revised.Gross) === null) setPending('Gross', 'Revised Gross cannot be calculated (the Gross revision rule is not configured or the salary value is blank)', 'FAILED');
  else { values.Gross = revised.Gross; dep('Gross', [...(revised.grossDeps || []), ...(revised.basicDeps || [])]); calculated('Gross'); }

  // The rate of a component must be reproduced by the configured formula on the IMPORTED record before it is used - unless HR
  // explicitly approved the formula for prospective use (then it is used and the historical mismatch stays visible as a warning).
  const gate = (name, key, expected, imported, what) => {
    if (Math.abs(expected - imported) <= 0.51) return null;
    const msg = `the configured ${name} formula gives ₹${r2(expected)} but the imported ${name} is ₹${imported}${what ? ' (' + what + ')' : ''}`;
    if (infoOf(key).prospective && infoOf(key).status === 'Approved') return { allowed: true, warning: `Historical check failed: ${msg}` };
    return { allowed: false, msg };
  };

  // --- PF ---------------------------------------------------------------------------------------
  const pm = cfg.pf_method || 'NOT_CONFIGURED';
  if (pm === 'NOT_CONFIGURED') setPending('PF', 'PF formula is not configured - HR must confirm the PF base (Basic or Basic + DA) and percentage', 'NOT_CONFIGURED');
  else {
    const rate = num(cfg.pf_rate);
    const baseOf = (b, da) => (pm === 'PCT_OF_BASIC_DA' ? (b !== null && b !== undefined && da !== null && da !== undefined ? b + da : null) : (b ?? null));
    const baseCur = baseOf(cur.Basic, cur.DA), baseRev = baseOf(values.Basic, values.DA);
    if (rate === null || rate < 0 || rate > 100) setPending('PF', 'PF percentage is not set correctly', 'FAILED');
    else if (cur.PF === null || cur.PF === undefined) setPending('PF', 'PF is blank in the imported salary record, so the formula cannot be verified', 'DATA_MISSING');
    else if (baseCur === null || baseRev === null) setPending('PF', 'PF base is not available (Basic or DA missing, or revised Basic is blocked)', baseRev === null && values.Basic === null ? 'DEPENDENCY' : 'DATA_MISSING', baseRev === null && values.Basic === null ? ['Basic'] : []);
    else {
      const g = gate('PF', 'PF', (rate / 100) * baseCur, cur.PF, 'PF base ' + (pm === 'PCT_OF_BASIC_DA' ? 'Basic + DA' : 'Basic'));
      if (g && !g.allowed) setPending('PF', g.msg, 'VERIFICATION_FAILED');
      else { values.PF = money.pctOf(baseRev, rate); dep('PF', ['PF', ...(revised.basicDeps || [])]); calculated('PF', g && g.warning); }
    }
  }

  // --- ESI --------------------------------------------------------------------------------------
  const em = cfg.esi_method || 'NOT_CONFIGURED';
  if (em === 'NOT_CONFIGURED') setPending('ESI', 'ESI rule is not configured - HR must confirm how ESI is calculated (the imported data may not establish it)', 'NOT_CONFIGURED');
  else if (cur.ESI === null || cur.ESI === undefined) setPending('ESI', 'ESI is blank in the imported salary record, so the formula cannot be verified', 'DATA_MISSING');
  else if (em === 'UNCHANGED') { values.ESI = cur.ESI; dep('ESI', ['ESI']); calculated('ESI'); }
  else {
    const rate = num(cfg.esi_rate);
    if (rate === null || rate < 0 || rate > 100) setPending('ESI', 'ESI percentage is not set correctly', 'FAILED');
    else if (cur.Gross === null || cur.Gross === undefined || values.Gross === null || values.Gross === undefined) setPending('ESI', 'ESI needs Gross, which is not available', values.Gross === null ? 'DEPENDENCY' : 'DATA_MISSING', values.Gross === null ? ['Gross'] : []);
    else {
      const g = gate('ESI', 'ESI', (rate / 100) * cur.Gross, cur.ESI, 'ESI base Gross');
      if (g && !g.allowed) setPending('ESI', g.msg, 'VERIFICATION_FAILED');
      else { values.ESI = money.pctOf(values.Gross, rate); dep('ESI', ['ESI', ...(unapproved.Gross || [])]); calculated('ESI', g && g.warning); }
    }
  }

  // --- Bonus ------------------------------------------------------------------------------------
  const bm = cfg.bonus_method || 'NOT_CONFIGURED';
  if (bm === 'NOT_CONFIGURED') setPending('Bonus', 'Bonus rule is not configured - HR must confirm how Bonus is calculated (the imported data may not establish it)', 'NOT_CONFIGURED');
  else if (cur.Bonus === null || cur.Bonus === undefined) setPending('Bonus', 'Bonus is blank in the imported salary record, so the formula cannot be verified', 'DATA_MISSING');
  else if (bm === 'UNCHANGED') { values.Bonus = cur.Bonus; dep('Bonus', ['BONUS']); calculated('Bonus'); }
  else {
    const rate = num(cfg.bonus_rate);
    const useBD = bm === 'PCT_OF_BASIC_DA';
    const baseCur = useBD ? (cur.Basic !== null && cur.Basic !== undefined && cur.DA !== null && cur.DA !== undefined ? cur.Basic + cur.DA : null) : cur.Basic;
    const baseRev = useBD ? (values.Basic !== null && values.Basic !== undefined && values.DA !== null && values.DA !== undefined ? values.Basic + values.DA : null) : values.Basic;
    if (rate === null || rate < 0 || rate > 100) setPending('Bonus', 'Bonus percentage is not set correctly', 'FAILED');
    else if (baseCur === null || baseCur === undefined || baseRev === null || baseRev === undefined) setPending('Bonus', 'Bonus needs ' + (useBD ? 'Basic + DA' : 'Basic') + ', which is not available', values.Basic === null ? 'DEPENDENCY' : 'DATA_MISSING', values.Basic === null ? ['Basic'] : []);
    else {
      const g = gate('Bonus', 'BONUS', (rate / 100) * baseCur, cur.Bonus, 'Bonus base ' + (useBD ? 'Basic + DA' : 'Basic'));
      if (g && !g.allowed) setPending('Bonus', g.msg, 'VERIFICATION_FAILED');
      else { values.Bonus = money.pctOf(baseRev, rate); dep('Bonus', ['BONUS', ...(revised.basicDeps || [])]); calculated('Bonus', g && g.warning); }
    }
  }

  // --- Monthly CTC ------------------------------------------------------------------------------
  const cm = cfg.ctc_method || 'NOT_CONFIGURED';
  if (cm === 'COMPONENTS') {
    const missing = ['Gross', 'PF', 'ESI', 'Bonus'].filter((k) => values[k] === null || values[k] === undefined);
    if (missing.length) {
      const detail = missing.map((k) => `${NAME_OF[k]} (${stateLabel({ ...status[k], approval: infoOf(KEY_OF[k]).status })})`).join('; ');
      setPending('CTC', `Monthly CTC = Gross + PF + ESI + Bonus cannot be calculated yet - blocked by: ${detail}`, 'DEPENDENCY', missing);
    } else if ([cur.Gross, cur.PF, cur.ESI, cur.Bonus, cur.CTC].some((v) => v === null || v === undefined)) setPending('CTC', 'A current Gross / PF / ESI / Bonus / CTC value is blank in the salary record', 'DATA_MISSING');
    else if (Math.abs(cur.Gross + cur.PF + cur.ESI + cur.Bonus - cur.CTC) > 1.0) setPending('CTC', 'The imported CTC is not Gross + PF + ESI + Bonus for this record', 'VERIFICATION_FAILED');
    else { values.CTC = money.add(values.Gross, values.PF, values.ESI, values.Bonus); dep('CTC', ['GROSS', 'PF', 'ESI', 'BONUS', ...(revised.basicDeps || [])]); calculated('CTC'); }
  } else if (cm === 'DELTA' || cm === 'PROPORTIONAL') {
    if (revised.CTCLegacy === null || revised.CTCLegacy === undefined) setPending('CTC', 'CTC placeholder rule cannot be calculated', 'FAILED');
    else { values.CTC = revised.CTCLegacy; dep('CTC', ['CTC']); calculated('CTC'); }
  } else setPending('CTC', 'Monthly CTC rule is not configured - HR must confirm it (confirmed definition: Gross + PF + ESI + Bonus)', 'NOT_CONFIGURED');

  // --- CTC1 = monthly CTC x 12, rounded to the nearest rupee (confirmed definition) ------------------
  const c1 = cfg.ctc1_method || 'NOT_CONFIGURED';
  if (c1 === 'NOT_CONFIGURED') setPending('CTC1', 'CTC1 formula is not configured - HR must confirm it', 'NOT_CONFIGURED');
  else if (values.CTC === null || values.CTC === undefined) setPending('CTC1', `Annual CTC1 = Monthly CTC × 12 cannot be calculated yet: ${chainOf('CTC')}`, 'DEPENDENCY', ['CTC']);
  else { values.CTC1 = money.roundRupee(values.CTC * 12); /* monthly -> annual exactly once, rounded to the rupee */ calculated('CTC1'); if (unapproved.CTC) unapproved.CTC1 = unapproved.CTC; }

  // --- CTC2 / CTC3 (each has its own method; never assumed equal to CTC1) ----------------------------------
  [['CTC2', cfg.ctc2_method], ['CTC3', cfg.ctc3_method]].forEach(([k, m]) => {
    const method = m || 'NOT_CONFIGURED';
    const curK = cur[k];
    if (method === 'NOT_CONFIGURED') setPending(k, `${NAME_OF[k]} formula is not configured - HR must confirm how ${k} relates to CTC1 (CTC2 and CTC3 are never assumed equal to CTC1)`, 'NOT_CONFIGURED');
    else if (values.CTC1 === null || values.CTC1 === undefined) setPending(k, `${NAME_OF[k]} cannot be calculated yet: ${k} ← CTC1 ← ${chainOf('CTC').replace(/^Monthly CTC/, 'Monthly CTC')}`, 'DEPENDENCY', ['CTC1']);
    else if (curK === null || curK === undefined || cur.CTC1 === null || cur.CTC1 === undefined || cur.CTC1 === 0) setPending(k, `Current ${k} or CTC1 is blank in the imported salary record`, 'DATA_MISSING');
    else {
      values[k] = method === 'CURRENT_GAP' ? money.add(values.CTC1, curK, -cur.CTC1) : r2(values.CTC1 * (curK / cur.CTC1));
      dep(k, [k, ...(unapproved.CTC1 || [])]); calculated(k);
    }
  });

  // finish: attach approval status + label + dependency chain to every component status
  for (const [k, s] of Object.entries(status)) {
    s.approval = infoOf(KEY_OF[k]).status;
    s.label = stateLabel(s);
    s.short = stateShort(s);
    if (s.state === 'DEPENDENCY') s.chain = chainOf(k);
  }
  return { values, pending, unapproved, status, warnings };
}

/** difference helper: revised - current, only when both exist */
function diff(revised, current) {
  if (revised === null || revised === undefined || current === null || current === undefined) return { amount: null, pct: null };
  const amount = money.add(revised, -current);
  return { amount, pct: current !== 0 ? r2((amount / current) * 100) : null };
}

/**
 * Test the confirmed (and candidate) formulas against salary rows. rows use the original column names
 * (Basic, DA, "Basic + DA", HRA, ... PF, ESI, Bonus, CTC, CTC1 ...). Returns one line per formula.
 */
function verifyFormulas(rows) {
  const n = num;
  const full = rows.filter((r) => n(r.Basic) !== null && n(r.Gross) !== null);
  const tests = [
    ['Basic + DA = Basic + DA', 'confirmed', (r) => [n(r.Basic) + (n(r.DA) ?? NaN), n(r['Basic + DA'])], 0.01],
    ['Gross = Basic + DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA', 'confirmed', (r) => [n(r['Basic + DA']) + ALLOWANCES.reduce((a, c) => a + (n(r[c]) || 0), 0), n(r.Gross)], 0.01],
    ['CTC = Gross + PF + ESI + Bonus', 'confirmed', (r) => (n(r.CTC) === null ? null : [n(r.Gross) + (n(r.PF) || 0) + (n(r.ESI) || 0) + (n(r.Bonus) || 0), n(r.CTC)]), 1.0],
    ['CTC1 = Monthly CTC × 12, rounded to the rupee (exact match)', 'confirmed', (r) => (n(r.CTC1) === null || n(r.CTC) === null ? null : [money.roundRupee(n(r.CTC) * 12), n(r.CTC1)]), 0.001],
    ['CTC1 within ₹12 of Monthly CTC × 12', 'confirmed', (r) => (n(r.CTC1) === null || n(r.CTC) === null ? null : [n(r.CTC) * 12, n(r.CTC1)]), 12],
    ['PF = 12% × (Basic + DA)', 'configurable', (r) => (n(r.PF) === null ? null : [0.12 * n(r['Basic + DA']), n(r.PF)]), 0.51],
    ['PF = 12% × Basic', 'configurable', (r) => (n(r.PF) === null ? null : [0.12 * n(r.Basic), n(r.PF)]), 0.51],
    ['ESI = 0.75% × Gross', 'candidate', (r) => (n(r.ESI) === null ? null : [0.0075 * n(r.Gross), n(r.ESI)]), 0.51],
    ['Bonus = 8.33% × (Basic + DA)', 'candidate', (r) => (n(r.Bonus) === null ? null : [0.0833 * n(r['Basic + DA']), n(r.Bonus)]), 0.51],
    ['Bonus = 8.33% × Basic', 'candidate', (r) => (n(r.Bonus) === null ? null : [0.0833 * n(r.Basic), n(r.Bonus)]), 0.51],
    ['Bonus = Basic ÷ 12', 'candidate', (r) => (n(r.Bonus) === null ? null : [n(r.Basic) / 12, n(r.Bonus)]), 0.51],
  ];
  const out = tests.map(([label, status, fn, tol]) => {
    let tested = 0, matched = 0; const mismatches = [];
    full.forEach((r) => {
      const x = fn(r); if (!x || Number.isNaN(x[0]) || Number.isNaN(x[1])) return;
      tested++; if (Math.abs(x[0] - x[1]) <= tol) matched++; else if (mismatches.length < 3) mismatches.push(`${r.EmpCode} ${r.Increment_Date}: ${r2(x[0])} vs ${x[1]}`);
    });
    return { formula: label, status, tested, matched, mismatches };
  });
  // CTC2 / CTC3 as a constant multiple of CTC1 (a candidate, never assumed)
  [['CTC2', 'CTC2'], ['CTC3', 'CTC3']].forEach(([label, col]) => {
    const ratios = full.filter((r) => n(r.CTC1) && n(r[col]) !== null).map((r) => n(r[col]) / n(r.CTC1));
    const base = ratios.length ? ratios[0] : null;
    const matched = base === null ? 0 : ratios.filter((x) => Math.abs(x - base) < 0.0005).length;
    out.push({ formula: label + ' = CTC1 × constant ratio' + (base ? ' (' + base.toFixed(4) + ')' : ''), status: 'candidate', tested: ratios.length, matched, mismatches: [] });
  });
  const gaps = full.filter((r) => n(r.CTC1) !== null && n(r.CTC2) !== null && n(r.CTC3) !== null).map((r) => `${n(r.CTC2) - n(r.CTC1)}/${n(r.CTC3) - n(r.CTC1)}`);
  out.push({ formula: 'CTC2 and CTC3 relationship to CTC1 (constant gap?)', status: 'unconfirmed', tested: gaps.length, matched: gaps.length && new Set(gaps).size === 1 ? gaps.length : 0, mismatches: gaps.length ? [`${new Set(gaps).size} distinct (CTC2−CTC1 / CTC3−CTC1) values`] : [] });
  return { records: rows.length, withComponents: full.length, results: out };
}

/** How well each CONFIGURED PF / ESI / Bonus formula reproduces the imported records (used for the "verified / not verified" status). */
function verifyConfigured(rows, cfg) {
  const out = {};
  const full = rows.filter((r) => num(r.Basic) !== null && num(r.Gross) !== null);
  const run = (key, fn) => { let tested = 0, matched = 0; full.forEach((r) => { const x = fn(r); if (!x || Number.isNaN(x[0]) || Number.isNaN(x[1])) return; tested++; if (Math.abs(x[0] - x[1]) <= 0.51) matched++; }); out[key] = { tested, matched }; };
  const rate = (k) => (num(cfg[k]) === null ? null : num(cfg[k]) / 100);
  if (cfg.pf_method === 'PCT_OF_BASIC_DA' && rate('pf_rate') !== null) run('PF', (r) => (num(r.PF) === null ? null : [rate('pf_rate') * num(r['Basic + DA']), num(r.PF)]));
  if (cfg.pf_method === 'PCT_OF_BASIC' && rate('pf_rate') !== null) run('PF', (r) => (num(r.PF) === null ? null : [rate('pf_rate') * num(r.Basic), num(r.PF)]));
  if (cfg.esi_method === 'PCT_OF_GROSS' && rate('esi_rate') !== null) run('ESI', (r) => (num(r.ESI) === null ? null : [rate('esi_rate') * num(r.Gross), num(r.ESI)]));
  if (cfg.bonus_method === 'PCT_OF_BASIC' && rate('bonus_rate') !== null) run('BONUS', (r) => (num(r.Bonus) === null ? null : [rate('bonus_rate') * num(r.Basic), num(r.Bonus)]));
  if (cfg.bonus_method === 'PCT_OF_BASIC_DA' && rate('bonus_rate') !== null) run('BONUS', (r) => (num(r.Bonus) === null ? null : [rate('bonus_rate') * num(r['Basic + DA']), num(r.Bonus)]));
  return out;
}

module.exports = { computeStructure, describeFormula, verifyFormulas, verifyConfigured, stateLabel, stateShort, diff, METHOD_OPTIONS, PENDING, num, r2, grossFromComponents, applyCtcIncrementToBasic, validateSalaryRecord, REQUIRED_COMPONENTS, ALLOWANCES };
