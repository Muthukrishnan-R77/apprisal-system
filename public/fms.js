/**
 * Final Model Selection page, laid out with the Model Creation components (mc- classes, see modelcreation.css).
 * All figures come from the existing APIs; nothing is calculated here beyond totalling the saved employee rows for display.
 * Two kinds of module appear:
 *   mc  - Model Creation modules: confirmed here (/api/fin-compare/confirm), then approved in the confirmed-module panel (fincompare.js)
 *   sim - Salary Simulation modules: the existing direct approval (/api/sim/approve)
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v, na) => (v === null || v === undefined ? (na ? '<span class="c-rule">' + na + '</span>' : '<span class="c-pend">—</span>') : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const pct = (v) => (v === null || v === undefined ? '<span class="c-pend">—</span>' : Number(v).toFixed(2) + '%');
  const dt = (s) => String(s || '').replace('T', ' ').slice(0, 16);
  const STALE = 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.';
  async function call(u, body, headers) {
    const r = await fetch(u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: JSON.stringify(body) } : undefined);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown simulation endpoint' ? STALE : (j.error || 'HTTP ' + r.status));
    return j;
  }
  const badge = (status) => (status === 'TEST APPROVED' ? '<span class="tag-warn">TEST APPROVED</span>' : status === 'APPROVED' ? '<span class="tag-ok">PRODUCTION APPROVED</span>' : esc(status));
  const tag = (kind, text) => `<span class="fms-tag ${kind}">${esc(text)}</span>`;
  // group blocker messages ("7001: Grade is ...") into "5× Grade is ..."
  const group = (arr) => { const g = {}; arr.forEach((b) => { const k = b.replace(/^[A-Za-z0-9_.-]+: /, '').replace(/Score \d+/, 'Score'); g[k] = (g[k] || 0) + 1; }); return Object.entries(g).map(([k, n]) => (n > 1 ? n + '× ' : '') + k); };
  const codeOf = (b) => { const m = /^([A-Za-z0-9_.-]+): /.exec(b); return m ? m[1] : null; };
  const MATRIX_MSG = /outside every configured performance range|not in the configured grade scale|above the matrix starting grade/;
  const S = { revising: false, sel: null, user: null, model: null, bound: false, seq: 0, f: { q: '', module: '', dept: '', type: '' }, open: false };
  try { S.user = Number(localStorage.getItem('tvs.fc.user')) || null; } catch { /* optional */ }

  // ------------------------------------------------------------------ one view model from the existing APIs
  async function fetchModel(fyWanted) {
    const el = await call('/api/sim/approval-eligibility' + (fyWanted ? '?fy=' + encodeURIComponent(fyWanted) : ''));
    const fy = el.fy || '', q = encodeURIComponent(fy);
    const [ap, meta, val, conf, cur, master] = await Promise.all([call('/api/sim/approvals'), call('/api/salary-calc/meta'), call('/api/salary-calc/validation?fy=' + q), call('/api/fin-compare/confirmations?fy=' + q), call('/api/sim/current-salary?fy=' + q), call('/api/sim/employee-master')]);
    const people = new Map(master.rows.map((r) => [String(r.empcode), r]));
    // mandatory employee information that blocks approval (matrix grade problems are per module and counted separately)
    const info = new Map();
    // only the employees in the approval population: employees excluded for data correction are not part of it (same rule as the server)
    cur.employees.filter((e) => !e.excluded).forEach((e) => {
      const list = e.missing.filter((m) => !MATRIX_MSG.test(m) && !(el.allowTestApproval && e.isTest && /TEST value|not provided \(needs confirmation\)/.test(m)));
      const p = people.get(String(e.empcode)) || {};
      const blank = [['Dept', 'Department'], ['Qualification', 'Qualification'], ['cost_type', 'Cost Type']].filter(([k]) => !String(p[k] ?? '').trim()).map(([, n]) => n);
      if (list.length) info.set(String(e.empcode), list.map((t) => (/^Dept \/ qualification \/ cost type/.test(t) && blank.length ? blank.join(', ') + ' missing in Employee Master' : t)));
    });
    const infoText = group([...info].flatMap(([c, l]) => l.map((m) => c + ': ' + m)));
    const active = conf.active;

    const mc = val.modules.map((m) => {
      const cfg = meta.modules.find((x) => x.id === m.id) || {};
      const rows = val.rows.filter((r) => r.moduleId === m.id);
      const ok = rows.filter((r) => r.status === 'CALCULATED');
      const sum = (k) => (ok.length ? ok.reduce((a, r) => a + r[k], 0) : null);
      const calcCurrent = sum('currentBasic'), revisedBasic = sum('proposedBasic');
      const currentBasic = rows.length ? rows.reduce((a, r) => a + (r.currentBasic || 0), 0) : null;
      const failed = rows.filter((r) => r.status !== 'CALCULATED');
      const confirmed = !!active && active.module_id === m.id;
      const status = m.status === 'NONE' ? ['warn', 'Not calculated'] : m.status === 'OUTDATED' ? ['warn', 'Outdated – recalculate'] : m.errors || m.formulaPending ? ['bad', `${m.errors} error(s)${m.formulaPending ? ', ' + m.formulaPending + ' formula pending' : ''}`] : ['ok', 'Fully calculated'];
      const done = confirmed && !active.runChanged && !!active.approval_id;
      const eligibility = done ? ['ok', 'Approved'] : !m.confirmable ? ['bad', 'Blocked'] : info.size ? ['bad', 'Approval blocked'] : confirmed && !active.runChanged ? ['ok', 'Confirmed – ready to approve'] : ['ok', 'Ready to confirm'];
      return {
        key: 'mc' + m.id, kind: 'mc', id: m.id, name: m.name, group: 'Model Creation',
        definition: `${cfg.typeLabel || ''} ${cfg.type === 'FIXED' ? '₹' + new Intl.NumberFormat('en-IN').format(cfg.value) : (cfg.value ?? '—') + '%'} on ${cfg.basisLabel || ''}`,
        employees: m.status === 'NONE' ? el.employees.length : m.eligible, calculated: m.calculated, errors: m.status === 'NONE' ? 0 : m.errors + m.formulaPending,
        currentBasic, revisedBasic, increment: ok.length ? revisedBasic - calcCurrent : null, pct: ok.length && calcCurrent ? ((revisedBasic - calcCurrent) / calcCurrent) * 100 : null,
        status, eligibility, runId: m.runId, done, calcAt: m.calculatedAt ? dt(m.calculatedAt) : 'Not calculated', confirmable: m.confirmable, confirmed,
        calcText: group(failed.map((r) => r.empcode + ': ' + r.error)), missing: infoText,
        failed, errorCodes: new Set(failed.map((r) => String(r.empcode))), gradeCodes: new Set(failed.filter((r) => /grade/i.test(r.error)).map((r) => String(r.empcode))),
        issue: m.issue,
      };
    });

    // Model Creation is the single source of truth: the predefined Salary Simulation modules (Module 1-4) are not listed.
    const sim = [];

    // employee-wise rows
    const person = (c) => people.get(String(c)) || {};
    const rows = [];
    const salary = new Map(cur.employees.map((e) => [String(e.empcode), e.record || {}]));
    const errorType = (type, error) => (type === 'Missing information' ? (/score/i.test(error) ? 'Appraisal score missing' : 'Employee details missing') : /grade/i.test(error) ? 'Grade not in module matrix' : /score/i.test(error) ? 'Appraisal score' : /blank|salary record/i.test(error) ? 'Salary input' : 'Formula');
    const add = (code, module, type, error, resolution) => { const p = person(code), s = salary.get(String(code)) || {}; rows.push({ code: String(code), name: p.NAME ?? '', dept: p.Dept ?? '', grade: p.grade ?? '', basic: s.Basic, da: s.DA, gross: s.Gross, ctc: s.CTC, module, type, errorType: errorType(type, error), error, resolution }); };
    mc.forEach((m) => m.failed.forEach((r) => add(r.empcode, m.name, 'Calculation', r.error, r.status === 'OUTDATED' ? 'Recalculation required' : 'Unresolved – blocks confirmation')));
    sim.forEach((m) => m.failed.forEach((r) => add(r.empcode, m.name, 'Calculation', r.error, 'Unresolved – blocks approval')));
    info.forEach((list, code) => add(code, 'All modules', 'Missing information', list.join('; '), 'Unresolved – blocks approval'));
    rows.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }) || a.module.localeCompare(b.module));
    return { el, fy, ap, conf, info, modules: [...mc, ...sim], rows };
  }

  // ------------------------------------------------------------------ rendering
  const selected = () => S.model.modules.find((m) => m.key === S.sel) || null;

  function banner() {
    const { el, ap } = S.model, c = ap.current;
    let h = '';
    if (el.isTestData) h += `<div class="sim-alert warn"><span class="tag-warn">TEST DATA</span> The employees in scope include TEST records (${el.testEmployees.length}). TEST approval mode is <strong>${el.allowTestApproval ? 'ON' : 'OFF'}</strong> (Salary Simulation → Module &amp; Rule Settings → “Allow approval using TEST employee data”). ${el.allowTestApproval ? 'Approvals made now are stored as <strong>TEST APPROVED</strong> - testing only, never a production approval.' : 'While it is off, all production validations apply and TEST employees block approval.'}</div>`;
    if (el.isTestData && el.provisionalRules) h += '<div class="sim-alert warn">Gross and CTC calculation rules are <strong>not HR-approved</strong>. TEST approvals are therefore <strong>Basic-only</strong>: Gross and CTC are recorded as “Not Approved – TEST” and provisional Gross/CTC is never used as a final value.</div>';
    h += c
      ? `<div class="sim-alert ${c.status === 'TEST APPROVED' ? 'warn' : 'ok'}">${badge(c.status)} <strong>${esc(c.module_name)}</strong> for FY ${esc(c.fy)}, effective ${esc(c.effective_date)} - approved by ${esc(c.approved_by)} on ${esc(String(c.approved_at).slice(0, 10))}.${c.basic_only ? ' <strong>Basic only</strong> - Gross/CTC not approved.' : ''}${c.provisional ? ' Gross/CTC from provisional (unapproved) rules.' : ''}${c.status === 'TEST APPROVED' ? ' <strong>Testing only - not a company approval.</strong>' : ''}</div>`
      : '<div class="sim-alert warn"><strong>No model has been approved.</strong> Increment orders cannot be generated until one is approved here.</div>';
    if (c && c.stale) h += `<div class="sim-alert warn"><span class="tag-warn">STALE</span> The approval above (#${c.id}) was recorded for employees who are no longer in the data (${c.employeesStillInData} of ${c.employees} still exist). It does not apply to the current employees and is <strong>not</strong> a production approval.</div>`;
    const fb = el.formulaBlocks || [];
    if (fb.length) {
      h += `<div class="sim-alert warn fm-resolve"><strong>Why production approval is blocked, and how an authorised HR user resolves it</strong>
        <p>${fb.length} salary formula(s) used by the revised Gross / CTC have no valid HR approval. <strong>Nothing is approved automatically</strong>, no rate is assumed, and production approval cannot be bypassed. A Basic-only TEST approval is a separate testing workflow and never satisfies these requirements.</p>
        ${fb.map((f) => `<div class="fm-block"><div><strong>${esc(f.label)}</strong> - <span class="tag-warn">${esc(f.stageLabel)}</span> <small>(setting: ${esc(f.method)}${f.rate ? ' ' + esc(f.rate) + '%' : ''}; fields ${f.settingFields.map(esc).join(', ')})</small></div><div class="fm-why">${esc(f.why)}</div><ol>${f.steps.map((x) => '<li>' + esc(x) + '</li>').join('')}</ol>${f.dataFits.length ? '<div class="sim-note">Imported records fit exactly: ' + f.dataFits.map(esc).join('; ') + '. This is only a suggestion for HR - it has not been applied.</div>' : ''}</div>`).join('')}
        <div class="sim-note">Authorised HR approvers: ${(el.approvers || []).map((u) => esc(u.name) + ' - ' + esc(u.role)).join('; ') || 'none'}.</div>
        <button class="mc-btn" id="fmOpenCfg" type="button">Open Module &amp; Rule Settings →</button></div>`;
    }
    $('fmBanner').innerHTML = h;
    const open = $('fmOpenCfg');
    if (open) open.addEventListener('click', () => { if (typeof navigateTo === 'function') navigateTo('salary-simulation'); setTimeout(() => { if (window.simOpenTab) window.simOpenTab('cfg'); }, 900); });
  }

  function info() {
    const m = selected();
    const chip = (k, v) => `<span class="mc-chip"><span class="mc-muted">${k}:</span> ${v}</span>`;
    $('fmSummary').innerHTML = chip('Financial Year', esc(S.model.fy || '—')) + chip('Selected Model', m ? `<span class="mc-chip-name">${esc(m.name)}</span>` : '—') + (m && m.kind === 'mc' ? chip('Module ID / Run', esc(m.id + ' / ' + (m.runId ? '#' + m.runId : 'none'))) : '') + chip('Calculation Status', m ? tag(m.status[0], m.status[1]) : '—') + chip('Last Calculation', m ? esc(m.calcAt) : '—');
  }

  const partial = (m) => (m.calculated < m.employees ? `<small class="fms-part">${m.calculated} of ${m.employees} only</small>` : '');
  const kv = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  /** the final-model state: a confirmation exists (act), it is locked unless a revision was started, and it may already be approved */
  const lockInfo = () => { const act = S.model.conf.active; return { act, approved: !!(act && act.approval_id), locked: !!act && !S.revising }; };
  function cards() {
    const { act, approved, locked } = lockInfo();
    const card = (m) => {
      const isSel = m.key === S.sel, isConf = !!act && act.module_id === m.id;
      const flag = isConf ? tag('ok', approved ? 'Final model · Approved' : locked ? 'Final model · Confirmed' : 'Currently confirmed') : isSel ? tag('ok', 'Selected') : '';
      const pick = !locked ? `data-pick="${m.key}" tabindex="0" role="radio" aria-checked="${isSel}"` : '';
      return `<article class="mc-card fms-mod ${isSel ? 'sel' : ''} ${isConf ? 'conf' : ''} ${locked && !isConf ? 'dim' : ''} ${!locked ? 'pickable' : ''}" ${pick}><div class="fms-modhead"><h4 class="mc-title">${esc(m.name)}</h4>${flag}</div>
      <p class="fms-def">${esc(m.definition)}</p>
      <dl class="fms-kv">${kv('Eligible Employees', m.employees)}${kv('Current Basic Total', inr(m.currentBasic))}${kv('Revised Basic Total', inr(m.revisedBasic, 'Pending') + partial(m))}${kv('Increment Amount', inr(m.increment, 'Pending'))}${kv('Increment Percentage', pct(m.pct))}${kv('Calculation Status', tag(m.status[0], m.status[1]))}</dl>
      <div class="fms-foot"><small>Monthly Basic · increment covers calculated employees</small><span class="fms-btns">${m.errors ? `<button type="button" class="mc-btn" data-errors="${m.key}">View Errors</button>` : ''}${locked ? '' : `<button type="button" class="mc-btn ${isSel ? 'mc-primary' : ''}" data-pick="${m.key}">${isSel ? '✓ Selected' : 'Select'}</button>`}</span></div></article>`;
    };
    const head = `<h4 class="fms-group">Select the final model <small>${locked ? (approved ? 'The final model is confirmed and approved. Use “Change Final Model” below to replace it.' : 'The final model is confirmed - selection is locked. Use “Change Final Model” below to change it.') : 'Click a model to select it, then confirm it below. This is the only page where the final model is chosen.'}</small></h4>`;
    $('fmCards').innerHTML = S.model.modules.length ? head + `<div class="fms-cards" role="radiogroup" aria-label="Final model">${S.model.modules.map(card).join('')}</div>` : '<div class="mc-card">No models available. Please create a model in Model Creation.</div>';
  }

  function validation() {
    const m = selected();
    if (!m) { $('fmValidation').innerHTML = '<p class="fms-def">Select a module.</p>'; return; }
    const blocked = new Set([...m.errorCodes, ...S.model.info.keys()]);
    const stat = (label, n, bad, note) => `<div class="fms-stat ${bad ? (n ? 'bad' : 'ok') : ''}"><span>${label}</span><b>${n}</b><small>${note}</small></div>`;
    const modsBlocked = S.model.modules.filter((x) => x.eligibility[0] === 'bad').length;
    const state = (label, kind, value, note) => `<div class="fms-stat ${kind === 'ok' ? 'ok' : 'bad'}"><span>${label}</span><b class="fms-word">${esc(value)}</b><small>${note}</small></div>`;
    const date = dateState(), todo = [];
    if (!m.done) {
      if (m.gradeCodes.size) todo.push(`<strong>${m.gradeCodes.size} employee(s)</strong> have a grade that is not in the module matrix. HR must confirm the correct grade, or approve adding that grade to the grade setup.`);
      const other = m.errors - m.gradeCodes.size;
      if (other > 0) todo.push(`<strong>${other} other calculation error(s)</strong> – see View Errors.`);
      if (S.model.info.size) todo.push(`<strong>${S.model.info.size} employee(s)</strong> have missing mandatory information (${esc(group([...S.model.info.values()].flat()).join('; '))}).`);
      if (!date.ok) todo.push(esc(date.problem));
    }
    $('fmValidation').innerHTML = `<div class="fms-stats">${stat('Total Employees', m.employees, false, 'in FY ' + esc(S.model.fy))}${stat('Successfully Calculated', m.calculated, false, 'for ' + esc(m.name))}${stat('Not Calculated', m.employees - m.calculated, true, 'for ' + esc(m.name))}${stat('Calculation Errors', m.errors, true, m.errors ? 'see employee list' : 'none')}${stat('Missing Mandatory Information', S.model.info.size, true, 'employees · blocks approval')}${stat('Grade Validation Errors', m.gradeCodes.size, true, 'grade not usable')}${stat('Employees Blocking Approval', blocked.size, true, 'employees · ' + modsBlocked + ' of ' + S.model.modules.length + ' modules blocked')}${state('Effective Date', date.ok ? 'ok' : 'bad', date.label, date.note)}${state('Module Approval Eligibility', m.eligibility[0], m.eligibility[1], esc(m.name))}</div>
      ${todo.length ? `<div class="mc-stale fms-flush"><strong>${esc(m.name)} cannot be approved yet:</strong><ol class="fms-todo">${todo.map((t) => '<li>' + t + '</li>').join('')}</ol></div>` : m.done ? '' : `<p class="fms-def">All checks pass for ${esc(m.name)}. ${m.kind === 'mc' && !m.confirmed ? 'Confirm the module below, then approve it.' : 'It can be approved now.'}</p>`}
      ${m.issue ? `<div class="mc-stale fms-flush">${esc(m.issue)}</div>` : ''}
      <div class="fms-confirm">${S.model.modules.map((x) => `<span>${esc(x.name)}: ${tag(x.status[0], x.status[1])}</span>`).join('')}</div>
      <div class="fms-confirm">${blocked.size ? `<button type="button" class="mc-btn mc-primary" data-errors="${m.key}">View Errors – ${esc(m.name)} (${blocked.size} employees)</button>` : ''}${S.model.info.size ? `<button type="button" class="mc-btn" data-errors="info">View Missing Information (${S.model.info.size})</button>` : ''}</div>`;
  }

  function employeeRows() {
    const f = S.f, q = f.q.toLowerCase();
    return S.model.rows.filter((r) => (!f.module || r.module === f.module || r.module === 'All modules') && (!f.dept || r.dept === f.dept) && (!f.type || r.type === f.type) && (!q || r.code.toLowerCase().includes(q) || String(r.name).toLowerCase().includes(q)));
  }
  function employeeTable() {
    const rows = employeeRows(), employees = new Set(rows.map((r) => r.code)).size;
    $('fmEmpCount').textContent = `${rows.length} issue(s) · ${employees} employee(s)`;
    $('fmEmpTable').innerHTML = rows.length ? `<table class="mc-tbl fms-tbl"><thead><tr><th>Employee Code</th><th>Employee Name</th><th>Department</th><th>Grade</th><th>Basic Pay</th><th>DA</th><th>Gross Salary</th><th>Monthly CTC</th><th>Module</th><th>Error Type</th><th>Error Description</th><th>Resolution Status</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td>${esc(r.dept)}</td><td>${esc(r.grade)}</td><td class="n">${inr(r.basic ?? null)}</td><td class="n">${inr(r.da ?? null)}</td><td class="n">${inr(r.gross ?? null)}</td><td class="n">${inr(r.ctc ?? null)}</td><td>${esc(r.module)}</td><td>${esc(r.errorType)}</td><td class="wrap">${esc(r.error)}</td><td>${tag(r.resolution === 'Recalculation required' ? 'warn' : 'bad', r.resolution)}</td></tr>`).join('')}</tbody></table>` : '<p class="fms-def">No incomplete employees match the filters.</p>';
  }
  function employeeFilters() {
    const all = S.model.rows;
    const opts = (key, label) => { const vals = [...new Set(all.map((r) => r[key]).filter(Boolean))].sort(); if (S.f[key] && !vals.includes(S.f[key])) S.f[key] = ''; return `<option value="">${label}</option>` + vals.map((v) => `<option ${v === S.f[key] ? 'selected' : ''}>${esc(v)}</option>`).join(''); };
    $('fmFModule').innerHTML = opts('module', 'All modules'); $('fmFDept').innerHTML = opts('dept', 'All departments'); $('fmFType').innerHTML = opts('type', 'All issue types');
    employeeTable();
  }

  const typeText = (a) => `${a.increment_type === 'FIXED' ? 'Fixed Amount ' + inr(a.increment_value) : 'Percentage ' + a.increment_value + '%'} on ${esc(a.basis || '')}`;
  function confirmation() {
    const m = selected(), c = S.model.conf, { act, approved } = lockInfo(), users = c.users;
    // no separate user choice: the confirming user is the signed-in user (header); the server still checks the role
    const signed = $('userName') ? $('userName').textContent.trim() : '';
    const me = users.find((u) => u.name === signed) || users.find((u) => u.canConfirm) || users[0] || null;
    S.user = me ? me.id : null;
    const fy = esc(S.model.fy);
    const row = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    let h = '';
    if (!S.model.modules.length) h = '<p class="fms-def">No models available. Please create a model in Model Creation.</p>';
    else if (act && !S.revising) {
      h = `<div class="fms-final ${approved ? 'ok' : ''}"><div class="fms-final-head">${tag('ok', approved ? 'Approved' : 'Confirmed')}<strong>${esc(act.module_label)} · ${esc(act.module_name)}</strong><small>Final model for FY ${fy}</small></div>
        <dl class="fm-kv2">${row('Increment', typeText(act))}${row('Confirmed by', esc(act.confirmed_by) + ' (' + esc(act.confirmed_role) + ')')}${row('Confirmed on', esc(dt(act.confirmed_at)))}${row('Remarks', esc(act.remarks))}${row('Calculation', esc(act.matrix_version) + ' · ' + esc(dt(act.calculated_at)))}</dl>
        ${act.runChanged && !approved ? '<div class="mc-stale fms-flush"><strong>The Salary Simulation results changed after this confirmation.</strong> Revise the final model to refresh it before approval.</div>' : ''}
        <div class="fms-confirm"><button type="button" class="mc-btn" id="fmRevise" ${me && me.canConfirm ? '' : 'disabled'} title="${me && me.canConfirm ? '' : 'Only ' + esc(c.roles.join(', ')) + ' can change the final model'}">Change Final Model</button><span class="fms-def">${approved ? `Approved as approval #${act.approval_id}${act.approval && act.approval.orders != null ? ' (' + act.approval.orders + ' increment orders)' : ''}. Changing the model withdraws that approval and its orders (kept in history) and requires a reason.` : 'A change needs a reason and is recorded in the audit trail; the earlier confirmation stays in the history.'}${me && !me.canConfirm ? ' Your role is not authorised to change it.' : ''}</span></div></div>`;
    } else if (m) {
      const revising = S.revising, same = !!act && act.module_id === m.id && !act.runChanged;
      const reasons = [];
      if (!m.confirmable) reasons.push(`${m.name} cannot be confirmed: ${m.status[1]}${m.errors ? ' – see Employee-wise Validation' : ''}.`);
      if (me && !me.canConfirm) reasons.push(`${me.name} (${me.role}) is not authorised to confirm. Authorised roles: ${c.roles.join(', ')}.`);
      if (revising && same) reasons.push(`${m.name} is already the confirmed model. Select a different model to revise it.`);
      const hadOrders = !!(act && act.approval_id), ordN = act && act.approval && act.approval.orders != null ? act.approval.orders : '';
      const ok = m.confirmable && me && me.canConfirm && !(revising && same);
      h = `<div class="fms-final pending"><div class="fms-final-head">${tag('warn', revising ? 'Revision' : 'Not confirmed')}<strong>${esc(m.name)}</strong><small>Selected model for FY ${fy}</small></div>
        <dl class="fm-kv2">${row('Increment', esc(m.definition))}${row('Eligible employees', m.employees)}${row('Current Basic (monthly)', inr(m.currentBasic))}${row('Revised Basic (monthly)', inr(m.revisedBasic, 'Pending'))}${row('Increment amount', inr(m.increment, 'Pending'))}${row('Increment %', pct(m.pct))}${row('Confirmed by', me ? esc(me.name) + ' (' + esc(me.role) + ')' : '—')}</dl>
        ${reasons.length ? `<div class="mc-stale fms-flush">${reasons.map(esc).join('<br>')}</div>` : ''}
        ${revising && hadOrders ? `<div class="mc-stale fms-flush"><label><input type="checkbox" id="fmWithdraw" ${ok ? '' : 'disabled'} /> <strong>Increment orders already exist</strong> (approval #${act.approval_id}${ordN !== '' ? ', ' + ordN + ' orders' : ''}). I authorise withdrawing that approval and its orders; they stay in the history and new orders must be generated for the new model.</label></div>` : ''}
        <div class="fms-confirm"><input id="fmRemarks" type="text" maxlength="500" placeholder="${revising ? 'Reason for the change (required)' : 'Remarks (optional)'}" ${ok ? '' : 'disabled'} aria-label="${revising ? 'Reason for the change' : 'Remarks'}" />
          <button type="button" class="mc-btn mc-primary" id="fmConfirm" ${ok ? '' : 'disabled'}>Confirm Final Model</button>${revising ? '<button type="button" class="mc-btn" id="fmCancelRev">Cancel</button>' : ''}<span id="fmMsg" class="sim-msg" role="status"></span></div>
        <p class="fms-def">Confirming records the final model for FY ${fy}; every later page uses it automatically. It does not generate increment orders.</p></div>`;
    }
    $('fmConfirmBox').innerHTML = h;
    const rv = $('fmRevise'); if (rv) rv.addEventListener('click', () => { S.revising = true; S.sel = null; window.loadFinalModelSelection(); });
    const cr = $('fmCancelRev'); if (cr) cr.addEventListener('click', () => { S.revising = false; S.sel = null; window.loadFinalModelSelection(); });
    const b = $('fmConfirm');
    if (b) b.addEventListener('click', async () => {
      const msg = $('fmMsg'), revising = S.revising;
      const remarks = $('fmRemarks').value.trim() || (revising ? '' : `Final model confirmed for FY ${S.model.fy}`);
      if (!remarks) { msg.textContent = 'Enter the reason for the change.'; msg.className = 'sim-msg bad'; return; }
      const wd = $('fmWithdraw');
      if (wd && !wd.checked) { msg.textContent = 'Tick the box to authorise withdrawing the existing increment orders.'; msg.className = 'sim-msg bad'; return; }
      b.disabled = true;
      try {
        await call('/api/fin-compare/confirm', { fy: S.model.fy, module_id: m.id, basis: 1, remarks, change: revising, withdraw_orders: !!(wd && wd.checked) }, { 'X-User-Id': String(S.user) });
        S.revising = false;
        await window.loadFinalModelSelection();
        const after = $('fmMsg'); if (after) { after.textContent = 'Final model confirmed. Continue with Final Approval below.'; after.className = 'sim-msg ok'; }
      } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; b.disabled = false; }
    });
  }

  function history() {
    const ap = S.model.ap;
    $('fmHistory').innerHTML = ap.approvals.length ? `<table class="mc-tbl fms-tbl"><thead><tr><th>#</th><th>Model</th><th>Financial year</th><th>Employees</th><th>Current Basic</th><th>Revised Basic</th><th>Increment</th><th>Increment %</th><th>Total Gross</th><th>Total CTC</th><th>Approved by</th><th>Effective date</th><th>Approved at</th><th>Status</th></tr></thead><tbody>${ap.approvals.map((a) => `<tr><td>${a.id}</td><td>${esc(a.module_name)}${a.basic_only ? ' <small>(Basic only)</small>' : ''}</td><td>${esc(a.fy)}</td><td class="n">${a.employees}</td><td class="n">${inr(a.total_prev_basic)}</td><td class="n">${inr(a.total_basic)}</td><td class="n">${inr(a.total_increment)}</td><td class="n">${pct(a.increment_pct)}</td><td class="n">${inr(a.total_gross, a.is_test ? 'Not Approved – TEST' : 'Not approved')}</td><td class="n">${inr(a.total_ctc, a.is_test ? 'Not Approved – TEST' : 'Not approved')}</td><td>${esc(a.approved_by)}</td><td>${esc(a.effective_date)}</td><td>${esc(a.approved_at)}</td><td>${a.status === 'SUPERSEDED' ? (a.is_test ? 'TEST - ' : 'PRODUCTION - ') + 'SUPERSEDED' : badge(a.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="fms-def">No model has been approved yet.</p>';
  }

  function select(key) { if (!S.model || lockInfo().locked) return; S.sel = key; info(); cards(); validation(); confirmation(); syncApproval(); }

  /** open the employee-wise list filtered to one module's calculation errors, or to the missing information */
  function viewErrors(key) {
    const m = S.model.modules.find((x) => x.key === key);
    if (m) select(key);
    Object.assign(S.f, { q: '', dept: '', module: m ? m.name : '', type: m ? '' : 'Missing information' });
    $('fmFQ').value = ''; employeeFilters();
    const d = document.querySelector('#final-model-selection .fms-details'); d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** the effective date is typed by the approver; nothing is filled in for them */
  function dateState() {
    const input = $('fmEff'), value = input.value;
    const saved = S.model && S.model.ap.current && S.model.ap.current.fy === S.model.fy ? S.model.ap.current : null;
    const kept = saved ? `saved with approval #${saved.id}: ${saved.effective_date}` : 'required for approval';
    if (input.validity.badInput || (value && (value < '1900-01-01' || value > '2100-12-31'))) return { ok: false, label: 'Invalid', note: kept, problem: 'The effective date is not a valid date.' };
    if (!value) return { ok: false, label: saved ? saved.effective_date : 'Missing', note: saved ? 'saved with approval #' + saved.id : kept, problem: 'Enter the effective date at the top of the page.' };
    return { ok: true, label: value, note: 'entered, not saved until approval', problem: '' };
  }
  /** approve buttons are available only when the server says the module is eligible AND date and approver are present */
  function syncApproval() {
    if (!S.model) return;
    const date = dateState(), by = $('fmBy').value, note = $('fmEffMsg');
    note.textContent = date.ok ? '' : date.problem + (S.model.ap.current && S.model.ap.current.fy === S.model.fy ? ` Saved date of approval #${S.model.ap.current.id}: ${S.model.ap.current.effective_date}.` : '');
    document.querySelectorAll('#fcApprove, #fcApproveBasic').forEach((b) => {
      if (b.dataset.eligible === undefined) b.dataset.eligible = b.disabled ? '0' : '1';
      b.disabled = !(b.dataset.eligible === '1' && date.ok && by);
      b.title = b.dataset.eligible !== '1' ? 'Blocked – see the Calculation Validation Summary' : !date.ok ? date.problem : !by ? 'Choose the approver.' : '';
    });
  }
  window.fmSyncApproval = syncApproval;

  function bind() {
    S.bound = true;
    $('fmFy').addEventListener('change', () => window.loadFinalModelSelection());
    $('fmRefresh').addEventListener('click', () => window.loadFinalModelSelection());
    $('final-model-selection').addEventListener('click', (e) => {
      const errs = e.target.closest('[data-errors]');
      if (errs) { viewErrors(errs.dataset.errors); return; }
      const pick = e.target.closest('[data-pick]');
      if (pick && !pick.disabled) select(pick.dataset.pick);
    });
    $('final-model-selection').addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const p = e.target.closest && e.target.closest('article[data-pick]'); if (p && e.target === p) { e.preventDefault(); select(p.dataset.pick); } });
    $('fmFQ').addEventListener('input', (e) => { S.f.q = e.target.value.trim(); employeeTable(); });
    [['fmFModule', 'module'], ['fmFDept', 'dept'], ['fmFType', 'type']].forEach(([id, k]) => $(id).addEventListener('change', (e) => { S.f[k] = e.target.value; employeeTable(); }));
    ['input', 'change'].forEach((t) => $('fmEff').addEventListener(t, () => { if (S.model) { validation(); syncApproval(); } }));
    $('fmBy').addEventListener('change', syncApproval);
  }
  function approvers() {
    const list = S.model.el.approvers || [], signedIn = $('userName') ? $('userName').textContent.trim() : '';
    const keep = $('fmBy').value || signedIn;
    $('fmBy').innerHTML = (list.length ? '' : '<option value="">No authorised approver</option>') + list.map((u) => `<option value="${esc(u.name)}">${esc(u.name)} – ${esc(u.role)}</option>`).join('');
    if (list.some((u) => u.name === keep)) $('fmBy').value = keep;
  }

  async function load() {
    if (!S.bound) bind();
    const my = ++S.seq;
    $('fmLoad').hidden = false;
    try {
      const model = await fetchModel($('fmFy').value);
      if (my !== S.seq) return;
      S.model = model;
      $('fmFy').innerHTML = model.el.financialYears.map((f) => `<option>${esc(f)}</option>`).join(''); $('fmFy').value = model.fy;
      if (model.conf.active && !S.revising) S.sel = 'mc' + model.conf.active.module_id; // a confirmed final model is the selection
      else if (!model.modules.some((m) => m.key === S.sel)) S.sel = (model.modules.find((m) => m.confirmed) || model.modules[0] || {}).key || null;
      approvers(); banner(); info(); cards(); validation(); employeeFilters(); confirmation(); history(); syncApproval();
    } catch (e) { $('fmBanner').innerHTML = `<div class="sim-alert err">${esc(e.message)}</div>`; }
    finally { if (my === S.seq) $('fmLoad').hidden = true; }
  }

  // ------------------------------------------------------------------ read-only reference to the confirmed final model, shown on the other pages
  window.tvsFinalStrip = function (a, fy) {
    const go = '<button type="button" class="mc-btn" data-gofms>Final Model Selection →</button>';
    if (!a) return `<div class="fm-strip none"><b>Final model · FY ${esc(fy)}:</b> <span>not confirmed yet</span> ${go}</div>`;
    const state = a.approval_id ? tag('ok', 'Approved #' + a.approval_id) : a.runChanged ? tag('warn', 'Results changed – re-confirm') : tag('warn', 'Awaiting approval');
    return `<div class="fm-strip"><b>Final model · FY ${esc(a.fy)}:</b> <span class="mc-chip-name">${esc(a.module_name)}</span> <span>${typeText(a)}</span> <span>confirmed by ${esc(a.confirmed_by)} on ${esc(dt(a.confirmed_at))}</span> ${state} ${go}</div>`;
  };
  window.tvsFinalStripFor = async function (fy) { try { const c = await call('/api/fin-compare/confirmations?fy=' + encodeURIComponent(fy)); return window.tvsFinalStrip(c.active, fy); } catch { return ''; } };
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-gofms]') && typeof navigateTo === 'function') navigateTo('final-model-selection'); });

  window.loadFinalModelSelection = load;
})();
