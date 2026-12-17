/**
 * Guided Salary Simulation wizard (9 steps). Every number comes from /api/wizard/* which orchestrates the existing
 * simulation engine; nothing is hardcoded or mocked here. Permissions are enforced by the server - this file only
 * reflects them (disabled controls) and shows the server's refusals.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = (v, d = 2) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: d }).format(v);
  const inr = (v) => (v === null || v === undefined ? '<span class="c-pend">Pending</span>' : '₹' + num(v));
  const inrT = (v) => (v === null || v === undefined ? 'Pending' : '₹' + num(v));
  const pct = (v) => (v === null || v === undefined ? '<span class="c-pend">Pending</span>' : num(v, 2) + '%');
  const dateOf = (s) => String(s || '').slice(0, 16).replace('T', ' ');
  const STEPS = ['Employee Selection', 'Increment Model', 'Rule Configuration', 'Formula Validation', 'Salary Simulation', 'Results Review', 'Model Comparison', 'Final Approval', 'Increment Orders'];
  const NEEDS_USER = 'Choose who you are acting as (top right) - every action is recorded against a named user.';
  const SERIES = ['#16415F', '#0076BC', '#6FA8D6', '#9AA9B8'];
  const savedUser = () => { try { return Number(localStorage.getItem('tvs.matrix.user')) || null; } catch { return null; } };

  const W = { userId: savedUser(), st: null, fy: '', draft: null, step: 1, emp: null, sel: new Set(), f: { q: '', dept: '', cat: '', grade: '', cost: '', data: '' }, modelId: null,
    val: null, res: null, cmp: null, imp: null, ord: null, info: null, rf: { q: '', dept: '', grade: '', rating: '', sort: 'code' }, metric: 'increment', hide: new Set(), msg: null, busy: false, ready: false, dirty: false, loaded: false, flash: null };

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(W.userId ? { 'X-User-Id': String(W.userId) } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.data = j; e.status = r.status; throw e; }
    return j;
  }
  const can = (k) => !!(W.st && W.st.permissions && W.st.permissions[k]);
  const editableDraft = () => !W.draft || ['DRAFT', 'REJECTED'].includes(W.draft.status);
  const canWork = () => can('edit') && editableDraft();
  const model = () => (W.st ? W.st.modules.find((m) => m.id === Number(W.modelId)) : null);
  const mLabel = (m) => `M${m.id} – ${m.kind}`;
  const say = (kind, text) => { W.msg = text ? { kind, text } : null; };
  const banner = () => (W.msg ? `<div class="sim-alert ${W.msg.kind}">${W.msg.text}</div>` : '');
  const chip = (cls, t) => `<span class="wz-chip ${cls}">${esc(t)}</span>`;
  const statusChip = (s) => ({ Passed: chip('ok', 'Passed'), Failed: chip('bad', 'Failed'), 'Pending Approval': chip('warn', 'Pending HR Approval'), 'Not tested': chip('mute', 'Not tested') }[s] || chip('mute', s));

  // ------------------------------------------------------------------ state loading
  async function loadState() {
    W.st = await api('GET', '/api/wizard/state');
    if (!W.userId || !W.st.users.some((u) => u.id === W.userId)) { W.userId = (W.st.users.find((u) => u.canEdit) || W.st.users[0] || {}).id || null; W.st = await api('GET', '/api/wizard/state'); }
  }
  async function loadEmployees() {
    if (!W.fy) return;
    W.emp = await api('GET', '/api/wizard/employees?fy=' + encodeURIComponent(W.fy));
  }
  async function loadDraft(id) {
    const d = await api('GET', '/api/wizard/draft?id=' + id);
    W.draft = d.draft; W.info = d; W.fy = d.draft.fy; W.modelId = d.draft.model_id; W.step = d.draft.step || 1;
    await loadEmployees();
    W.sel = new Set((d.selection.codes || []).map(String));
    W.val = W.res = W.cmp = W.imp = W.ord = null;
  }
  function newSim() {
    W.draft = null; W.info = null; W.step = 1; W.modelId = null; W.val = W.res = W.cmp = W.imp = W.ord = null; W.sel = new Set(W.emp ? W.emp.employees.map((e) => e.code) : []);
    say(null);
  }
  const selection = () => { const all = W.emp ? W.emp.employees.length : 0; return { mode: all && W.sel.size === all ? 'ALL' : 'SELECTED', codes: [...W.sel], filters: W.f }; };
  async function persist(step, silent) {
    if (!can('edit')) return false;
    if (W.draft && !editableDraft()) return false;
    const r = await api('POST', '/api/wizard/draft', { id: W.draft ? W.draft.id : undefined, name: W.draft ? W.draft.name : undefined, fy: W.fy, step, modelId: W.modelId, selection: selection() });
    const d = await api('GET', '/api/wizard/draft?id=' + r.id);
    W.draft = d.draft; W.info = d; W.dirty = false;
    W.st = await api('GET', '/api/wizard/state');
    if (!silent) say('ok', 'Draft saved.');
    return true;
  }

  // ------------------------------------------------------------------ progress tracker
  function maxStep() {
    if (!W.draft) return 1;
    let m = 1;
    if (W.fy && W.sel.size) m = 2;
    if (m === 2 && W.modelId) m = 5;           // rules, validation and the run screen are reachable once a model is chosen
    const hasRun = W.info && W.info.runs && W.info.runs.length > 0;
    if (hasRun) m = 8;
    if (W.draft.status === 'APPROVED') m = 9;
    return m;
  }
  function doneSteps() {
    const d = new Set();
    if (W.draft) { d.add(1); }
    if (W.draft && W.modelId) { d.add(2); d.add(3); }
    if (W.val && W.val.canRun) d.add(4);
    if (W.info && W.info.runs && W.info.runs.length) { d.add(4); d.add(5); d.add(6); }
    if (W.cmp) d.add(7);
    if (W.draft && ['SUBMITTED', 'APPROVED'].includes(W.draft.status)) d.add(7);
    if (W.draft && W.draft.status === 'APPROVED') { d.add(8); }
    if (W.ord && W.ord.generated) d.add(9);
    return d;
  }
  function stepper() {
    const m = maxStep(), done = doneSteps();
    return `<ol class="wz-steps">${STEPS.map((t, i) => { const n = i + 1; const st = n === W.step ? 'cur' : (done.has(n) ? 'done' : (n <= m ? 'open' : 'lock')); return `<li class="${st}"><button type="button" data-go="${n}" ${n > m ? 'disabled' : ''} title="${n > m ? 'Complete the earlier steps first' : esc(t)}"><span class="n">${done.has(n) && n !== W.step ? '✓' : n}</span><span class="t">${esc(t)}</span></button></li>`; }).join('')}</ol>
      <div class="wz-sumline"><b>${done.size}</b> of 9 steps completed · <b>${9 - done.size}</b> pending</div>`;
  }

  // ------------------------------------------------------------------ header
  function topBar() {
    const st = W.st;
    const drafts = st.drafts.map((d) => `<option value="${d.id}" ${W.draft && W.draft.id === d.id ? 'selected' : ''}>#${d.id} ${esc(d.name)} · v${d.version} · ${esc(d.status)}</option>`).join('');
    const status = W.draft ? { DRAFT: chip('mute', 'Draft'), SUBMITTED: chip('warn', 'Submitted for approval'), APPROVED: chip('ok', 'Approved'), REJECTED: chip('bad', 'Rejected') }[W.draft.status] : chip('mute', 'Not saved yet');
    return `<div class="panel wz-top">
      <div class="wz-top-l">
        <label>Simulation<select id="wzDraft"><option value="">+ New simulation</option>${drafts}</select></label>
        <div class="wz-meta">${status}${W.draft ? ` <span>Version ${W.draft.version}</span> · <span>FY ${esc(W.draft.fy)}</span>` : ''}</div>
      </div>
      <div class="wz-top-r">
        <label>Acting as<select id="wzUser">${st.users.map((u) => `<option value="${u.id}" ${u.id === W.userId ? 'selected' : ''}>${esc(u.name)} - ${esc(u.role)}</option>`).join('')}</select></label>
        <small>${can('edit') ? (can('approve') ? 'Can edit and approve' : 'Can edit') : 'View only'}</small>
      </div></div>`;
  }

  // ------------------------------------------------------------------ step 1
  function filteredEmployees() {
    const f = W.f, q = f.q.toLowerCase();
    return W.emp.employees.filter((e) => (!f.dept || e.department === f.dept) && (!f.cat || e.deptCategory === f.cat) && (!f.grade || String(e.grade) === f.grade) && (!f.cost || e.costType === f.cost)
      && (f.data === '' || (f.data === 'complete' ? e.complete : !e.complete)) && (!q || String(e.code).toLowerCase().includes(q) || String(e.name || '').toLowerCase().includes(q)));
  }
  function s1() {
    const opts = (arr, sel, all) => `<option value="">${all}</option>` + arr.map((v) => `<option ${String(v) === String(sel) ? 'selected' : ''}>${esc(v)}</option>`).join('');
    let body = `<div class="wz-card"><h4>Financial year</h4><div class="wz-row"><label>Financial year<select id="wzFy" ${canWork() ? '' : 'disabled'}><option value="">Select…</option>${W.st.financialYears.map((y) => `<option ${y === W.fy ? 'selected' : ''}>${esc(y)}</option>`).join('')}</select></label></div></div>`;
    if (!W.fy) return body + '<div class="sim-note">Select a financial year to list the eligible employees.</div>';
    if (!W.emp) return body + '<div class="sim-note">Loading employees…</div>';
    const t = W.emp.totals, list = filteredEmployees();
    const inc = W.emp.employees.filter((e) => !e.complete && W.sel.has(e.code));
    body += `<div class="wz-kpis">
      <div class="wz-kpi"><span>Total eligible employees</span><b>${t.all}</b><small>${t.withSalary} with a salary record for ${esc(W.fy)}</small></div>
      <div class="wz-kpi"><span>Selected</span><b>${W.sel.size}</b><small>${W.sel.size === t.all ? 'All employees' : 'Specific employees'}</small></div>
      <div class="wz-kpi ${t.incomplete ? 'warn' : ''}"><span>Missing or incomplete data</span><b>${t.incomplete}</b><small>${t.noSalary} without a salary record</small></div></div>`;
    if (inc.length) body += `<div class="sim-alert warn"><b>${inc.length} selected employee${inc.length > 1 ? 's have' : ' has'} missing or incomplete data.</b> They are not removed: they stay in the simulation and will show "Pending" where a value cannot be calculated. ${inc.slice(0, 4).map((e) => `${esc(e.code)} (${esc(e.issues[0])})`).join('; ')}${inc.length > 4 ? ' …' : ''}</div>`;
    body += `<div class="wz-card"><h4>Filter and select</h4>
      <div class="wz-row wz-filters">
        <label>Department<select data-f="dept">${opts(W.emp.departments, W.f.dept, 'All')}</select></label>
        <label>Department category<select data-f="cat">${opts(W.emp.deptCategories, W.f.cat, 'All')}</select></label>
        <label>Grade<select data-f="grade">${opts(W.emp.grades, W.f.grade, 'All')}</select></label>
        <label>Cost type<select data-f="cost">${opts(W.emp.costTypes, W.f.cost, 'All')}</select></label>
        <label>Data status<select data-f="data"><option value="">All</option><option value="complete" ${W.f.data === 'complete' ? 'selected' : ''}>Complete</option><option value="incomplete" ${W.f.data === 'incomplete' ? 'selected' : ''}>Missing / incomplete</option></select></label>
        <label>Employee<input type="search" data-f="q" value="${esc(W.f.q)}" placeholder="Code or name" autocomplete="off"></label>
      </div>
      <div class="sim-note">Designation is not recorded in the Employee Master, so there is no designation filter; department category and cost type are offered instead.</div>
      <div class="wz-row wz-btns"><button type="button" class="secondary-btn" data-sel="all" ${canWork() ? '' : 'disabled'}>Select all employees (${t.all})</button><button type="button" class="secondary-btn" data-sel="shown" ${canWork() ? '' : 'disabled'}>Select the ${list.length} shown</button><button type="button" class="secondary-btn" data-sel="none" ${canWork() ? '' : 'disabled'}>Clear selection</button></div>
      <div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th></th><th>Employee code</th><th>Name</th><th>Department</th><th>Grade</th><th>Rating</th><th>Current Basic</th><th>Data status</th></tr></thead><tbody>
      ${list.map((e) => `<tr><td><input type="checkbox" data-pick="${esc(e.code)}" ${W.sel.has(e.code) ? 'checked' : ''} ${canWork() ? '' : 'disabled'}></td><td class="l">${esc(e.code)}</td><td class="l">${esc(e.name)}</td><td class="l">${e.department ? esc(e.department) : '<span class="c-pend">not provided</span>'}</td><td>${e.grade ? esc(e.grade) : '<span class="c-pend">—</span>'}</td><td>${e.rating ?? '<span class="c-pend">—</span>'}</td><td>${inr(e.basic)}</td><td class="l">${e.complete ? chip('ok', 'Complete') : `<span class="wz-tip" title="${esc(e.issues.join('; '))}">${chip('warn', 'Incomplete')}</span> <small>${esc(e.issues[0])}</small>`}</td></tr>`).join('') || '<tr><td colspan="8" class="l">No employees match the filters.</td></tr>'}
      </tbody></table></div></div>`;
    return body;
  }

  // ------------------------------------------------------------------ step 2
  function s2() {
    return `<div class="wz-intro">Choose the increment model to configure and simulate. The cards show the rules exactly as configured in Increment Model Configuration.</div><div class="wz-cards">${W.st.modules.filter((m) => m.active).map((m) => `
      <label class="wz-mcard ${Number(W.modelId) === m.id ? 'sel' : ''}"><input type="radio" name="wzModel" value="${m.id}" ${Number(W.modelId) === m.id ? 'checked' : ''} ${canWork() ? '' : 'disabled'}>
        <div class="wz-mhead"><span class="wz-mid">M${m.id}</span><div><b>${esc(m.kind)}</b><small>${esc(m.name)}</small></div></div>
        <dl><dt>Calculation method</dt><dd>${esc(m.method)}</dd><dt>Applied to</dt><dd>${m.basis === 'BASIC' ? 'Basic salary' : esc(m.basis)}</dd><dt>Configured value</dt><dd>${m.value === null || m.value === undefined ? '<span class="c-pend">Not set</span>' : (m.type === 'FIXED' ? '₹' + num(m.value) : (m.percentMode === 'MATRIX_START' ? num(m.value) + ' % starting increment' : 'Approved matrix'))}</dd><dt>Grade / rating rules</dt><dd>${esc(m.gradeWise)}</dd></dl></label>`).join('')}</div>`;
  }

  // ------------------------------------------------------------------ step 3
  function s3() {
    const m = model();
    if (!m) return '<div class="sim-alert warn">Choose an increment model in step 2 first.</div>';
    const mx = W.matrix;
    let input = '';
    if (m.editableField) input = `<div class="wz-card"><h4>${esc(m.editableField)}</h4><div class="wz-row"><label>${esc(m.editableField)}<input id="wzRuleVal" type="number" step="${m.type === 'FIXED' ? '0.01' : '0.1'}" min="0" ${m.type === 'PERCENT' ? 'max="30"' : ''} value="${m.value ?? ''}" ${canWork() ? '' : 'disabled'} placeholder="Enter a value"></label><button type="button" class="primary-btn" id="wzRuleSave" ${canWork() ? '' : 'disabled'}>Save rule</button></div>
      <div class="sim-note">This is the shared configuration of ${esc(m.name)}; saving it changes the model everywhere (it is recorded in the audit history). Nothing is assumed: an empty value blocks the simulation.</div></div>`;
    else input = `<div class="wz-card"><h4>Percentages</h4><p>${esc(m.name)} reads its percentage for every employee from the approved Appraisal Matrix (grade × appraisal score), so there is no single value to type here. To change a percentage, use Model Creation.</p></div>`;
    const matrixBox = m.type === 'PERCENT' ? `<div class="wz-card"><h4>Approved appraisal matrix in use</h4>${mx && mx.active ? `<div class="wz-row wz-facts"><div><span>Matrix version</span><b>v${mx.active.version}</b></div><div><span>Status</span><b>${esc(mx.active.statusLabel)}</b></div><div><span>Starting top grade</span><b>${mx.active.params.starting_grade}</b></div><div><span>Starting increment</span><b>${mx.active.params.starting_increment} %</b></div><div><span>Horizontal / vertical decrement</span><b>${mx.active.params.horizontal_decrement} / ${mx.active.params.vertical_decrement} %</b></div></div>` : '<div class="sim-alert warn">No approved matrix found for this financial year.</div>'}</div>` : '';
    const sel = selection();
    const rows = [['Financial year', W.fy], ['Employees', `${sel.codes.length} (${sel.mode === 'ALL' ? 'all eligible' : 'specific selection'})`], ['Increment model', mLabel(m) + ' – ' + m.name], ['Method', m.method], ['Applied to', m.basis === 'BASIC' ? 'Basic salary' : m.basis], ['Grade / rating rules', m.gradeWise]];
    return `${input}${matrixBox}<div class="wz-card"><h4>Summary of the configured rules</h4><table class="sim-grid wz-kv"><tbody>${rows.map(([k, v]) => `<tr><td class="l"><b>${esc(k)}</b></td><td class="l">${esc(v)}</td></tr>`).join('')}</tbody></table>${m.value === null || m.value === undefined ? '<div class="sim-alert warn">The value for this model is not set - enter it above before continuing.</div>' : ''}</div>`;
  }

  // ------------------------------------------------------------------ step 4
  function s4() {
    const v = W.val;
    if (!v) return '<div class="sim-note">Checking the formulas…</div>';
    const need = v.formulas.filter((f) => f.needed);
    return `<div class="wz-intro">Before calculating, the salary relationships found in the historical records and the company formulas this model depends on are checked. Only HR-approved formulas can be used.</div>
      <div class="wz-kpis"><div class="wz-kpi ok"><span>Passed</span><b>${v.summary.passed}</b></div><div class="wz-kpi ${v.summary.pending ? 'warn' : ''}"><span>Pending HR approval</span><b>${v.summary.pending}</b></div><div class="wz-kpi ${v.summary.failed ? 'bad' : ''}"><span>Failed</span><b>${v.summary.failed}</b></div></div>
      ${v.canRun ? '<div class="sim-alert ok"><b>All required validations have passed.</b> You can continue to run the simulation.</div>' : `<div class="sim-alert err"><b>The simulation cannot run yet:</b><ul>${v.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>A formula marked <i>Pending HR Approval</i> must be approved by an authorised HR approver in <a href="#" id="wzGoFormula">Detailed view → Module &amp; Rule Settings</a>. It is never approved automatically.</div>`}
      <div class="wz-card"><h4>Salary relationships (from the imported salary history)</h4><table class="sim-grid wz-val"><thead><tr><th>Rule</th><th>Result</th><th>Evidence</th></tr></thead><tbody>${v.checks.map((c) => `<tr><td class="l">${esc(c.label)}</td><td>${statusChip(c.status)}</td><td class="l">${esc(c.detail)}</td></tr>`).join('')}</tbody></table></div>
      <div class="wz-card"><h4>Company formulas used for the revised salary</h4><table class="sim-grid wz-val"><thead><tr><th>Component</th><th>Formula in plain words</th><th>Result</th><th>Approval</th></tr></thead><tbody>${need.map((f) => `<tr><td class="l"><b>${esc(f.label)}</b></td><td class="l">${f.method === 'NOT_CONFIGURED' ? '<span class="c-pend">Not configured</span>' : esc(f.description || f.method)}${f.rate ? ' (' + esc(f.rate) + '%)' : ''}</td><td>${statusChip(f.status)}</td><td class="l">${esc(f.detail)}</td></tr>`).join('')}</tbody></table>
      <div class="sim-note">The Provident Fund percentage shown here is the one HR approved; it is not treated as a universal rule - if company policy differs, HR must change and re-approve it. ESI, Bonus, CTC2 and CTC3 are never assumed: each uses only the formula approved by HR.</div></div>
      ${v.matrix ? `<div class="sim-note">Appraisal matrix: version ${v.matrix.version} (${esc(v.matrix.status)}).</div>` : ''}
      <div class="wz-row wz-btns"><button type="button" class="secondary-btn" id="wzRevalidate">Re-check formulas</button></div>`;
  }

  // ------------------------------------------------------------------ step 5
  function s5() {
    const m = model(), v = W.val, sel = selection();
    if (!m) return '<div class="sim-alert warn">Choose an increment model first.</div>';
    const lr = W.info && W.info.run;
    const last = W.info && W.info.runs && W.info.runs[0];
    const prog = `<div id="wzProg" class="wz-prog" hidden><div class="wz-bar"><i></i></div><span>Calculating employee-wise salaries…</span></div>`;
    return `<div class="wz-card"><h4>Confirm before running</h4><table class="sim-grid wz-kv"><tbody>
      <tr><td class="l"><b>Financial year</b></td><td class="l">${esc(W.fy)}</td></tr>
      <tr><td class="l"><b>Increment model</b></td><td class="l">${esc(mLabel(m))} – ${esc(m.name)}</td></tr>
      <tr><td class="l"><b>Employees</b></td><td class="l">${sel.codes.length} ${sel.mode === 'ALL' ? '(all eligible)' : '(selected)'}</td></tr>
      <tr><td class="l"><b>Increment rule</b></td><td class="l">${esc(m.method)}</td></tr>
      <tr><td class="l"><b>Formula validation</b></td><td class="l">${v ? (v.canRun ? chip('ok', 'Passed') : chip('bad', 'Not passed')) : '…'}</td></tr>
      ${v && v.matrix ? `<tr><td class="l"><b>Appraisal matrix</b></td><td class="l">v${v.matrix.version} (${esc(v.matrix.status)})</td></tr>` : ''}</tbody></table>
      ${v && !v.canRun ? `<div class="sim-alert err">Formula validation has not passed: ${v.blockers.map(esc).join('; ')}</div>` : ''}
      ${last ? `<div class="sim-alert ${lr && lr.stale ? 'warn' : 'ok'}">Last run: <b>run ${last.run_no}</b> by ${esc(last.created_by)} on ${esc(dateOf(last.created_at))}. ${lr && lr.stale ? 'The configuration has changed since then - run again.' : 'The configuration has not changed since then; running again would duplicate it.'}</div>` : ''}
      <div class="wz-row wz-btns"><button type="button" class="primary-btn" id="wzRun" ${canWork() && v && v.canRun ? '' : 'disabled'}>Run Simulation</button>
      <label class="wz-inline"><input type="checkbox" id="wzNewRun" ${last && !(lr && lr.stale) ? '' : 'disabled'}> Create a new run (new version) even though nothing changed</label></div>${prog}</div>`;
  }

  // ------------------------------------------------------------------ step 6
  function visibleResults() {
    const f = W.rf, q = f.q.toLowerCase();
    let rows = W.res.rows.filter((r) => (!f.dept || r.department === f.dept) && (!f.grade || String(r.grade) === f.grade) && (!f.rating || String(r.rating) === f.rating) && (!q || String(r.code).toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q)));
    const by = { code: (a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }), amtD: (a, b) => (b.increment ?? -1) - (a.increment ?? -1), amtA: (a, b) => (a.increment ?? 1e18) - (b.increment ?? 1e18), pctD: (a, b) => (b.incrementPct ?? -1) - (a.incrementPct ?? -1), pctA: (a, b) => (a.incrementPct ?? 1e18) - (b.incrementPct ?? 1e18) };
    return rows.sort(by[f.sort] || by.code);
  }
  function s6() {
    const r = W.res;
    if (!r) return '<div class="sim-note">Loading results…</div>';
    const opts = (arr, sel, all) => `<option value="">${all}</option>` + arr.map((v) => `<option ${String(v) === String(sel) ? 'selected' : ''}>${esc(v)}</option>`).join('');
    const rows = visibleResults(), t = r.totals.module;
    return `${r.run ? `<div class="sim-alert ${r.run.stale ? 'warn' : 'ok'}">Run ${r.run.runNo} · ${esc(dateOf(r.run.at))} · ${esc(r.run.by)}${r.run.stale ? ' - <b>the configuration has changed since this run; run again (step 5).</b>' : ''}</div>` : '<div class="sim-alert warn">The simulation has not been run yet (step 5). The figures below are a live preview.</div>'}
      <div class="wz-kpis"><div class="wz-kpi"><span>Employees</span><b>${r.rows.length}</b><small>${t.computedEmployees} fully calculated</small></div><div class="wz-kpi"><span>Total increment (Basic, monthly)</span><b>${inrT(t.incrementMonthly)}</b></div><div class="wz-kpi"><span>Average increment</span><b>${t.incrementPct === null ? 'Pending' : num(t.incrementPct) + '%'}</b></div><div class="wz-kpi"><span>Adjusted manually</span><b>${r.rows.filter((x) => x.adjusted).length}</b></div></div>
      <div class="wz-card"><div class="wz-row wz-filters"><label>Search<input type="search" data-rf="q" value="${esc(W.rf.q)}" placeholder="Code or name" autocomplete="off"></label>
        <label>Department<select data-rf="dept">${opts(r.ranks.departments, W.rf.dept, 'All')}</select></label><label>Grade<select data-rf="grade">${opts(r.ranks.grades, W.rf.grade, 'All')}</select></label><label>Appraisal rating<select data-rf="rating">${opts(r.ranks.ratings, W.rf.rating, 'All')}</select></label>
        <label>Sort by<select data-rf="sort">${[['code', 'Employee code'], ['amtD', 'Increment amount ↓'], ['amtA', 'Increment amount ↑'], ['pctD', 'Increment % ↓'], ['pctA', 'Increment % ↑']].map(([v, l]) => `<option value="${v}" ${W.rf.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div class="sim-table-wrap"><table class="sim-grid wz-res"><thead><tr><th>Employee code</th><th>Name</th><th>Department</th><th>Grade</th><th>Appraisal rating</th><th>Current Basic</th><th>Current Gross</th><th>Current CTC1</th><th>Revised Basic</th><th>Revised Gross</th><th>Revised CTC1</th><th>Increment amount</th><th>Increment %</th><th>Status</th></tr></thead><tbody>
      ${rows.map((x) => `<tr data-emp="${esc(x.code)}" title="Open the detailed calculation"><td class="l"><b>${esc(x.code)}</b></td><td class="l">${esc(x.name)}</td><td class="l">${x.department ? esc(x.department) : '<span class="c-pend">—</span>'}</td><td>${x.grade ? esc(x.grade) : '—'}</td><td>${x.rating ?? '—'}</td><td>${inr(x.curBasic)}</td><td>${inr(x.curGross)}</td><td>${inr(x.curCtc1)}</td><td>${inr(x.newBasic)}</td><td>${inr(x.newGross)}</td><td>${inr(x.newCtc1)}</td><td>${inr(x.increment)}${x.adjusted ? ' <span class="wz-adj" title="Manually adjusted">adj</span>' : ''}</td><td>${pct(x.incrementPct)}</td><td class="l">${x.status === 'Calculated' ? chip('ok', 'Calculated') : chip(x.status === 'Partly calculated' ? 'warn' : 'mute', x.status)}${x.note ? ` <small title="${esc(x.note)}">${esc(x.note.slice(0, 60))}${x.note.length > 60 ? '…' : ''}</small>` : ''}</td></tr>`).join('') || '<tr><td colspan="14" class="l">No employees match the filters.</td></tr>'}
      </tbody></table></div><div class="sim-note">Click a row for the detailed calculation (previous and revised components) and, where permitted, a manual adjustment with a mandatory reason. Amounts are monthly except CTC1 (annual). "Pending" means a value cannot be calculated yet - it is never shown as zero.</div></div>
      ${r.adjustments.length ? `<div class="wz-card"><h4>Manual adjustment history (this model)</h4><table class="sim-grid"><thead><tr><th>When</th><th>Employee</th><th>Original</th><th>Adjusted</th><th>Reason</th><th>By</th><th>State</th></tr></thead><tbody>${r.adjustments.map((a) => `<tr><td>${esc(dateOf(a.at))}</td><td class="l">${esc(a.empcode)}</td><td>${inrT(a.original_increment)}</td><td>${inrT(a.adjusted_increment)}</td><td class="l">${esc(a.reason)}</td><td class="l">${esc(a.user_name)}</td><td class="l">${a.active ? chip('ok', 'Active') : `<span title="${esc(a.removed_reason || '')}">${chip('mute', 'Removed')}</span> <small>${esc(a.removed_reason || '')}</small>`}${a.active && canWork() ? ` <button type="button" class="wz-link" data-unadj="${a.id}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  }
  async function openEmployee(code) {
    const d = await api('GET', `/api/wizard/employee?draft=${W.draft.id}&code=${encodeURIComponent(code)}`);
    const x = d.model, ad = d.adjustments;
    const adjustable = canWork() && x && x.status === 'OK';
    $('wzModal').hidden = false;
    $('wzModal').innerHTML = `<div class="wz-dlg"><div class="wz-dlg-h"><div><h4>${esc(d.employee.code)} · ${esc(d.employee.name)}</h4><small>${esc(d.employee.department || '')} · Grade ${esc(d.employee.grade || '—')} · Rating ${d.employee.rating ?? '—'}</small></div><button type="button" class="wz-x" id="wzClose">✕</button></div>
      <div class="wz-dlg-b">${x ? `<p>${esc(x.name)}: ${x.status === 'OK' ? `increment <b>${inrT(x.increment)}</b>${x.pct !== null && x.pct !== undefined ? ' (' + num(x.pct, 4) + '%' + (x.matrixVersion ? ', matrix v' + x.matrixVersion : '') + ')' : ''}${x.adjusted ? ` - <b>manually adjusted</b> (calculated: ${inrT(x.originalIncrement)})` : ''}` : `<span class="c-pend">${esc(x.note || x.status)}</span>`}</p>` : ''}
      <table class="sim-grid"><thead><tr><th>Component (monthly unless stated)</th><th>Previous</th><th>Revised</th><th>Change</th></tr></thead><tbody>${d.components.map((c) => `<tr><td class="l">${esc(c.label)}</td><td>${inr(c.previous)}</td><td>${c.revised === null ? `<span class="c-pend" title="${esc(c.pending || '')}">Pending</span>` : inr(c.revised)}</td><td>${c.revised !== null && c.previous !== null ? inr(Math.round((c.revised - c.previous) * 100) / 100) : '—'}</td></tr>`).join('')}</tbody></table>
      ${adjustable ? `<div class="wz-card"><h4>Manual adjustment</h4><div class="wz-row"><label>Revised increment amount (₹, on Basic)<input id="wzAdjAmt" type="number" min="0" step="0.01" placeholder="${x.increment}"></label><label class="grow">Reason (mandatory)<input id="wzAdjWhy" type="text" maxlength="300" placeholder="Why is the calculated increment being changed?"></label><button type="button" class="primary-btn" id="wzAdjGo" data-code="${esc(code)}">Apply adjustment</button></div><div id="wzAdjMsg"></div><div class="sim-note">Gross and CTC are recomputed from the adjusted Basic using the approved formulas. The change, reason and user are recorded in the audit history.</div></div>` : (x && x.status === 'OK' ? `<div class="sim-note">${can('edit') ? 'This simulation is locked (submitted or approved).' : 'You have view-only access; adjustments need the HR Manager or Administrator role.'}</div>` : '')}
      ${ad.length ? `<h4>Adjustment history</h4><table class="sim-grid"><tbody>${ad.map((a) => `<tr><td>${esc(dateOf(a.at))}</td><td>${inrT(a.original_increment)} → ${inrT(a.adjusted_increment)}</td><td class="l">${esc(a.reason)}</td><td class="l">${esc(a.user_name)}</td><td>${a.active ? 'Active' : 'Removed'}</td></tr>`).join('')}</tbody></table>` : ''}</div></div>`;
  }

  // ------------------------------------------------------------------ step 7
  function barChart(models, metric) {
    const vals = models.map((m) => ({ id: m.id, name: 'M' + m.id, v: m[metric], sel: m.selected }));
    const known = vals.filter((x) => x.v !== null && x.v !== undefined);
    const max = Math.max(1, ...known.map((x) => x.v));
    const W_ = 560, H = 230, pad = 54, bw = 70, gap = (W_ - pad - 20 - bw * vals.length) / Math.max(1, vals.length - 1 || 1);
    const fmt = (v) => (metric === 'ctc1Pct' || metric === 'avgIncrementPct' ? num(v) + '%' : (Math.abs(v) >= 1e5 ? '₹' + num(v / 1e5) + ' L' : '₹' + num(v)));
    return `<svg viewBox="0 0 ${W_} ${H}" class="wz-svg" role="img" aria-label="Model comparison chart"><line x1="${pad}" y1="190" x2="${W_ - 10}" y2="190" stroke="#C9DCEA"/>${[0, 0.5, 1].map((f) => `<g><line x1="${pad}" y1="${190 - f * 160}" x2="${W_ - 10}" y2="${190 - f * 160}" stroke="#E6F2FA"/><text x="${pad - 6}" y="${194 - f * 160}" text-anchor="end" font-size="10" fill="#4F6F86">${fmt(max * f)}</text></g>`).join('')}
      ${vals.map((x, i) => { const bx = pad + 10 + i * (bw + (gap > 0 ? gap : 20)); if (x.v === null || x.v === undefined) return `<text x="${bx + bw / 2}" y="180" text-anchor="middle" font-size="11" fill="#7C93A6">Pending</text><text x="${bx + bw / 2}" y="208" text-anchor="middle" font-size="12" fill="#16415F">${x.name}</text>`; const hh = Math.max(1, (x.v / max) * 160); return `<g class="wz-bar-g" data-model="${x.id}"><rect x="${bx}" y="${190 - hh}" width="${bw}" height="${hh}" rx="3" fill="${SERIES[i % 4]}" ${x.sel ? 'stroke="#0076BC" stroke-width="3"' : ''}><title>${esc(models[i].name)}: ${fmt(x.v)}${x.sel ? ' (selected model)' : ''}</title></rect><text x="${bx + bw / 2}" y="${190 - hh - 6}" text-anchor="middle" font-size="11" fill="#16415F">${fmt(x.v)}</text><text x="${bx + bw / 2}" y="208" text-anchor="middle" font-size="12" fill="#16415F" ${x.sel ? 'font-weight="700"' : ''}>${x.name}</text></g>`; }).join('')}</svg>`;
  }
  function deptChart(c) {
    const shown = c.models.filter((m) => !W.hide.has(m.id));
    const depts = c.department;
    const max = Math.max(1, ...depts.flatMap((d) => d.models.filter((x) => !W.hide.has(x.id)).map((x) => x.increment)));
    const bw = 16, gw = shown.length * bw + 18, W_ = Math.max(560, 60 + depts.length * gw), H = 230;
    return `<div class="wz-legend">${c.models.map((m, i) => `<button type="button" class="wz-lg ${W.hide.has(m.id) ? 'off' : ''}" data-hide="${m.id}"><i style="background:${SERIES[i % 4]}"></i>M${m.id}</button>`).join('')}<small>Click a model to show/hide it</small></div>
      <div class="sim-table-wrap"><svg viewBox="0 0 ${W_} ${H}" class="wz-svg" style="min-width:${W_}px" role="img" aria-label="Department-wise increment cost"><line x1="46" y1="190" x2="${W_ - 8}" y2="190" stroke="#C9DCEA"/>${[0, 0.5, 1].map((f) => `<text x="42" y="${194 - f * 160}" text-anchor="end" font-size="10" fill="#4F6F86">₹${num(max * f / 1000, 1)}k</text>`).join('')}
      ${depts.map((d, gi) => { const gx = 56 + gi * gw; return d.models.filter((x) => !W.hide.has(x.id)).map((x, j) => { const mi = c.models.findIndex((m) => m.id === x.id); const hh = Math.max(1, (x.increment / max) * 160); return `<rect x="${gx + j * bw}" y="${190 - hh}" width="${bw - 2}" height="${hh}" rx="2" fill="${SERIES[mi % 4]}"><title>${esc(d.department)} · M${x.id}: increase in annual CTC1 ₹${num(x.increment)} (${x.covered} employees)</title></rect>`; }).join('') + `<text x="${gx + (shown.length * bw) / 2}" y="206" text-anchor="middle" font-size="10.5" fill="#16415F">${esc(d.department)}</text>`; }).join('')}</svg></div>`;
  }
  const METRICS = [['increment', 'Increase in annual CTC1'], ['revisedCtc1', 'Total revised CTC1'], ['ctc1Pct', 'CTC1 increase %'], ['avgIncrementPct', 'Average Basic increment %']];
  function s7() {
    const c = W.cmp;
    if (!c) return '<div class="sim-note">Calculating all four models…</div>';
    const sel = c.models.find((m) => m.selected);
    return `<div class="wz-intro">All four models are calculated by the same engine for the ${c.employees.length} employees in this simulation. Pending values are never shown as zero.${c.models.some((m) => !m.complete) ? ' <b>Some models do not cover every employee - compare the "employees covered" column.</b>' : ''}</div>
      <div class="wz-card"><h4>Model comparison</h4><div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th>Model</th><th>Employees covered</th><th>Total current CTC1</th><th>Total revised CTC1</th><th>Total increment (CTC1)</th><th>CTC1 increase %</th><th>Average Basic increment %</th></tr></thead><tbody>
      ${c.models.map((m, i) => `<tr class="${m.selected ? 'sel' : ''}"><td class="l"><i class="wz-dot" style="background:${SERIES[i % 4]}"></i><b>M${m.id}</b> ${esc(m.kind)}${m.selected ? ' ' + chip('ok', 'selected') : ''}${m.adjustedEmployees ? ` <small>(${m.adjustedEmployees} adjusted)</small>` : ''}</td><td>${m.employeesCovered} / ${m.employeesTotal}</td><td>${inr(m.employeesCovered ? m.currentCtc1 : null)}</td><td>${inr(m.employeesCovered ? m.revisedCtc1 : null)}</td><td>${inr(m.employeesCovered ? m.increment : null)}</td><td>${pct(m.ctc1Pct)}</td><td>${pct(m.avgIncrementPct)}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="wz-card"><div class="wz-row"><h4 style="margin:0">Chart</h4><label>Show<select id="wzMetric">${METRICS.map(([v, l]) => `<option value="${v}" ${W.metric === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div><div id="wzChart">${barChart(c.models.map((m) => ({ ...m, revisedCtc1: m.employeesCovered ? m.revisedCtc1 : null, increment: m.employeesCovered ? m.increment : null })), W.metric)}</div><div class="sim-note">Hover a bar for the exact value. The selected model has a blue outline. Differences below ₹1 come from rounding: the imported current CTC1 is stored to the paisa while revised CTC1 is rounded to the rupee.</div></div>
      <div class="wz-card"><h4>Department-wise financial impact (increase in annual CTC1)</h4>${deptChart(c)}<div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th>Department</th><th>Employees</th>${c.models.map((m) => `<th>M${m.id} increase</th>`).join('')}</tr></thead><tbody>${c.department.map((d) => `<tr><td class="l">${esc(d.department)}</td><td>${d.employees}</td>${d.models.map((x) => `<td>${x.covered ? inr(x.increment) : inr(null)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
      <div class="wz-card"><h4>Employee-wise differences between models</h4><div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th>Employee</th><th>Department</th><th>Current CTC1</th>${c.models.map((m) => `<th>M${m.id} revised CTC1</th><th>M${m.id} vs M${sel ? sel.id : '?'}</th>`).join('')}</tr></thead><tbody>${c.employees.map((e) => { const ref = e.models.find((x) => sel && x.id === sel.id); return `<tr><td class="l"><b>${esc(e.code)}</b> ${esc(e.name)}</td><td class="l">${esc(e.department || '—')}</td><td>${inr(e.currentCtc1)}</td>${e.models.map((x) => `<td>${x.ok ? inr(x.revised) : `<span class="c-pend" title="${esc(x.note)}">Pending</span>`}</td><td>${x.ok && ref && ref.ok ? (x.id === ref.id ? '—' : inr(Math.round((x.revised - ref.revised) * 100) / 100)) : '—'}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div></div>`;
  }

  // ------------------------------------------------------------------ step 8
  function s8() {
    const i = W.imp, c = W.cmp, d = W.draft;
    if (!i || !c) return '<div class="sim-note">Loading the financial impact…</div>';
    const m = i.model;
    const ev = (W.info && W.info.events) || [];
    const hist = `<div class="wz-card"><h4>Workflow history</h4><table class="sim-grid"><thead><tr><th>When</th><th>User</th><th>Event</th><th>Details</th></tr></thead><tbody>${ev.map((e) => `<tr><td>${esc(dateOf(e.at))}</td><td class="l">${esc(e.user_name || '')} <small>${esc(e.user_role || '')}</small></td><td class="l">${esc(e.event)}</td><td class="l">${esc(e.detail || '')}</td></tr>`).join('')}</tbody></table></div>`;
    const opts = `<div class="wz-card"><h4>Preferred model</h4><div class="wz-mini">${c.models.map((x, k) => `<label class="wz-mini-c ${x.selected ? 'sel' : ''}"><input type="radio" name="wzPref" value="${x.id}" ${x.selected ? 'checked' : ''} ${canWork() ? '' : 'disabled'}><b>M${x.id}</b><span>${esc(x.kind)}</span><span>Increase ${inr(x.employeesCovered ? x.increment : null)}</span><span>${pct(x.ctc1Pct)} of CTC1</span></label>`).join('')}</div><div class="sim-note">Changing the preferred model needs a new simulation run (you will be taken to step 5).</div></div>`;
    const impact = `<div class="wz-card"><h4>Financial impact of ${esc(m.name)} (${esc(m.kind)})</h4><div class="wz-kpis"><div class="wz-kpi"><span>Employees covered</span><b>${m.employeesCovered} / ${m.employeesTotal}</b></div><div class="wz-kpi"><span>Current annual CTC1</span><b>${inrT(m.employeesCovered ? m.currentCtc1 : null)}</b></div><div class="wz-kpi"><span>Revised annual CTC1</span><b>${inrT(m.employeesCovered ? m.revisedCtc1 : null)}</b></div><div class="wz-kpi"><span>Additional annual cost</span><b>${inrT(m.employeesCovered ? m.increment : null)}</b><small>${m.ctc1Pct === null ? '' : num(m.ctc1Pct) + '% of current CTC1'}</small></div></div>
      ${i.runStale ? '<div class="sim-alert warn">The configuration changed since the last run - run the simulation again (step 5) before submitting.</div>' : ''}
      ${i.eligibility && !i.eligibility.eligible ? `<div class="sim-alert err"><b>This model cannot be submitted for approval yet:</b><ul>${i.eligibility.blockers.slice(0, 8).map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>` : ''}</div>`;
    let flow = '';
    if (d.status === 'APPROVED') flow = `<div class="sim-alert ok"><b>Approved</b> by ${esc(d.decided_by)} on ${esc(dateOf(d.decided_at))}. Model: ${esc(m.name)}. Effective ${esc(d.effective_date)}.${d.decision_comment ? ' Comment: ' + esc(d.decision_comment) : ''}</div>`;
    else if (d.status === 'SUBMITTED') {
      flow = `<div class="sim-alert warn"><b>Submitted for approval</b> by ${esc(d.submitted_by)} on ${esc(dateOf(d.submitted_at))}, effective ${esc(d.effective_date)}.<br>Comment: ${esc(d.submit_comment)}${i.pendingApproval && i.pendingApproval.changedSinceSubmission ? '<br><b>The configuration changed after submission - it must be re-run and re-submitted.</b>' : ''}</div>`;
      flow += can('approve') ? `<div class="wz-card"><h4>Approval decision</h4>${W.st.separateApprover && d.submitted_by_id === W.userId ? '<div class="sim-alert err">You submitted this simulation and the separate-approver rule is on - another approver must decide.</div>' : ''}<div class="wz-row"><label class="grow">Comments<input id="wzDecNote" type="text" maxlength="400" placeholder="Approval comments (required for rejection)"></label></div><label class="wz-inline"><input type="checkbox" id="wzDecOk"> I have reviewed the financial impact and approve ${esc(m.name)} for FY ${esc(d.fy)}.</label><div class="wz-row wz-btns"><button type="button" class="primary-btn" id="wzApprove">Approve</button><button type="button" class="secondary-btn" id="wzReject">Reject</button></div></div>` : `<div class="sim-note">Waiting for an authorised approver (${i.approvers.map((a) => esc(a.full_name + ' - ' + a.role_name)).join('; ')}). Your role cannot approve.</div>`;
    } else {
      flow = `${d.status === 'REJECTED' ? `<div class="sim-alert err"><b>Rejected</b> by ${esc(d.decided_by)}: ${esc(d.decision_comment || '')}. Adjust and submit again.</div>` : ''}<div class="wz-card"><h4>Submit for approval</h4><div class="wz-row"><label>Effective date (required)<input id="wzEff" type="date" value="${esc(d.effective_date || '')}" ${canWork() ? '' : 'disabled'}></label><label class="grow">Comments (why this model)<input id="wzSubNote" type="text" maxlength="400" value="${esc(d.submit_comment || '')}" ${canWork() ? '' : 'disabled'}></label></div><div class="wz-row wz-btns"><button type="button" class="primary-btn" id="wzSubmit" ${canWork() && !i.runStale && i.eligibility && i.eligibility.eligible ? '' : 'disabled'}>Submit for approval</button></div><div class="sim-note">Submitting does not approve anything and locks the simulation. An authorised approver must approve it; the approval keeps the same eligibility checks as Final Model Selection.</div></div>`;
    }
    return `${opts}${impact}${flow}${hist}`;
  }

  // ------------------------------------------------------------------ step 9
  function s9() {
    const o = W.ord;
    if (!o) return '<div class="sim-note">Loading…</div>';
    if (!o.approval) return `<div class="sim-alert warn"><b>Orders are locked.</b> ${esc(o.reason)}</div>`;
    const a = o.approval;
    return `<div class="sim-alert ${o.live ? 'ok' : 'warn'}">Approval #${a.id} · ${esc(a.module)} · FY ${esc(a.fy)} · ${esc(a.status)}${a.isTest ? ' (TEST data)' : ''} · approved by ${esc(a.approvedBy)} on ${esc(dateOf(a.approvedAt))}, effective ${esc(a.effectiveDate)}${a.comments ? '. Comments: ' + esc(a.comments) : ''}${o.reason ? '<br>' + esc(o.reason) : ''}</div>
      <div class="wz-card"><div class="wz-row wz-btns">
        ${o.generated ? `<span>${chip('ok', 'Orders generated')}</span>` : `<button type="button" class="primary-btn" id="wzGen" ${can('edit') && o.live ? '' : 'disabled'}>Generate ${o.lines.length} increment orders</button>`}
        ${o.generated ? `<a class="secondary-btn wz-a" href="/api/wizard/orders.xlsx?draft=${W.draft.id}">Download Excel</a><a class="secondary-btn wz-a" target="_blank" rel="noopener" href="/api/wizard/orders/print?draft=${W.draft.id}">Print / Save as PDF</a>` : ''}
        ${o.generated && can('approve') ? '<button type="button" class="secondary-btn" id="wzRegen">Regenerate (approver, reason required)</button>' : ''}</div>
      <div class="sim-note">The orders use the approved employee-wise values and cannot be edited here. PDF is produced with the browser's "Save as PDF" on the print page.</div></div>
      ${o.generated ? `<div class="wz-card"><h4>Increment orders</h4><div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th>Employee</th><th>Grade</th><th>Previous Basic</th><th>Revised Basic</th><th>Revised Gross</th><th>Revised CTC</th><th>Increment</th><th>%</th></tr></thead><tbody>${o.lines.map((l) => `<tr><td class="l"><b>${esc(l.empcode)}</b> ${esc(l.emp_name)}</td><td>${esc(l.grade || '—')}</td><td>${inr(l.prev_basic)}</td><td>${inr(l.approved_basic)}</td><td>${inr(l.approved_gross)}</td><td>${inr(l.approved_ctc)}</td><td>${inr(l.increment_amount)}</td><td>${pct(l.increment_pct)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
      ${o.log.length ? `<div class="wz-card"><h4>Order generation record</h4><table class="sim-grid"><thead><tr><th>When</th><th>User</th><th>Event</th><th>Employees</th><th>Reason</th></tr></thead><tbody>${o.log.map((l) => `<tr><td>${esc(dateOf(l.at))}</td><td class="l">${esc(l.user_name)} <small>${esc(l.user_role || '')}</small></td><td class="l">${esc(l.event)}</td><td>${l.employees}</td><td class="l">${esc(l.note || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  }

  // ------------------------------------------------------------------ render / navigation
  const RENDER = [null, s1, s2, s3, s4, s5, s6, s7, s8, s9];
  function nextBlock() {
    const s = W.step;
    if (s === 1) { if (!W.fy) return 'Select a financial year.'; if (!W.sel.size) return 'Select at least one employee.'; if (!can('edit') && !W.draft) return 'View-only users cannot start a simulation.'; }
    if (s === 2 && !W.modelId) return 'Choose an increment model.';
    if (s === 3) { const m = model(); if (m && (m.value === null || m.value === undefined) && m.editableField) return 'Enter and save the value for this model.'; }
    if (s === 4 && !(W.val && W.val.canRun)) return 'Formula validation has not passed.';
    if (s === 5 && !(W.info && W.info.runs && W.info.runs.length)) return 'Run the simulation first.';
    if (s === 8 && !(W.draft && W.draft.status === 'APPROVED')) return 'Orders become available after approval.';
    return '';
  }
  function render() {
    const root = $('wzRoot');
    if (!root || !W.st) return;
    const block = nextBlock();
    root.innerHTML = `${topBar()}<div class="panel wz-body">${stepper()}<div class="wz-stephead"><span class="eyebrow">Step ${W.step} of 9</span><h4>${esc(STEPS[W.step - 1])}</h4></div>${banner()}<div id="wzStep">${RENDER[W.step]()}</div>
      <div class="wz-foot"><button type="button" class="secondary-btn" id="wzBack" ${W.step === 1 ? 'disabled' : ''}>Back</button><span class="wz-foot-m">${block && W.step < 9 ? esc(block) : ''}</span><button type="button" class="secondary-btn" id="wzSave" ${canWork() && W.fy && W.sel.size ? '' : 'disabled'}>Save as Draft</button>${W.step === 9 ? '' : `<button type="button" class="primary-btn" id="wzNext" ${block ? 'disabled' : ''}>Continue</button>`}</div></div><div id="wzModal" class="wz-modal" hidden></div>`;
  }
  async function enter(step) {
    W.step = step; say(null);
    try {
      if (step === 1 && !W.emp) await loadEmployees();
      if (step === 3 && model() && model().type === 'PERCENT') { try { W.matrix = await api('GET', '/api/matrix/state?fy=' + encodeURIComponent(W.fy)); } catch { W.matrix = null; } }
      if (W.draft) {
        if (step === 4 || step === 5) W.val = await api('GET', '/api/wizard/validate?draft=' + W.draft.id);
        if (step === 5 || step === 6 || step === 8) { const d = await api('GET', '/api/wizard/draft?id=' + W.draft.id); W.draft = d.draft; W.info = d; }
        if (step === 6) W.res = await api('GET', '/api/wizard/results?draft=' + W.draft.id);
        if (step === 7 || step === 8) W.cmp = await api('GET', '/api/wizard/compare?draft=' + W.draft.id);
        if (step === 8) { W.imp = await api('GET', '/api/wizard/impact?draft=' + W.draft.id); }
        if (step === 9) W.ord = await api('GET', '/api/wizard/orders?draft=' + W.draft.id);
      }
    } catch (e) { say('err', esc(e.message)); }
    render();
  }
  async function go(n) {
    if (n > maxStep()) return;
    if (W.draft && canWork() && n !== W.step && W.fy && W.sel.size) { try { await persist(n, true); } catch (e) { say('err', esc(e.message)); render(); return; } }
    enter(n);
  }
  async function next() {
    const b = nextBlock(); if (b) { say('warn', esc(b)); render(); return; }
    try {
      if (W.step === 1 && canWork()) { await persist(2, true); }
      else if (W.draft && canWork()) await persist(W.step + 1, true);
    } catch (e) { say('err', esc(e.message)); render(); return; }
    enter(W.step + 1);
  }

  // ------------------------------------------------------------------ actions
  async function guard(fn) { if (W.busy) return; W.busy = true; try { await fn(); } catch (e) { say('err', esc(e.message) + (e.data && e.data.blockers ? '<ul>' + e.data.blockers.slice(0, 8).map((b) => `<li>${esc(b)}</li>`).join('') + '</ul>' : '')); render(); } finally { W.busy = false; } }
  async function runSim() {
    if (!confirm(`Run the simulation for ${W.sel.size} employee(s) using ${mLabel(model())}?`)) return;
    await guard(async () => {
      const p = $('wzProg'); if (p) p.hidden = false; $('wzRun').disabled = true;
      const t0 = Date.now();
      let res, err;
      try { res = await api('POST', '/api/wizard/run', { draftId: W.draft.id, newVersion: !!($('wzNewRun') && $('wzNewRun').checked) }); } catch (e) { err = e; }
      const wait = 700 - (Date.now() - t0); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (err) { say(err.data && err.data.duplicate ? 'warn' : 'err', esc(err.message) + (err.data && err.data.blockers ? '<ul>' + err.data.blockers.map((b) => `<li>${esc(b)}</li>`).join('') + '</ul>' : '')); await enter(5); return; }
      await enter(5); say('ok', `Simulation completed - run ${res.runNo}: ${res.summary.calculated} of ${res.summary.employees} employees fully calculated.`); render();
    });
  }
  function applyFilters(inputEl) { render(); const el = document.querySelector(`[data-f="${inputEl.dataset.f}"],[data-rf="${inputEl.dataset.rf}"]`); if (el && el.tagName === 'INPUT') { el.focus(); const l = el.value.length; try { el.setSelectionRange(l, l); } catch { /* ignore */ } } }

  function bind() {
    const root = $('wzRoot');
    root.addEventListener('click', (ev) => {
      const t = ev.target.closest('button,a,tr[data-emp],.wz-bar-g'); if (!t) return;
      if (t.dataset.go) return go(Number(t.dataset.go));
      if (t.id === 'wzBack') return go(W.step - 1);
      if (t.id === 'wzNext') return next();
      if (t.id === 'wzSave') return guard(async () => { await persist(W.step); render(); });
      if (t.dataset.sel) { if (t.dataset.sel === 'all') W.sel = new Set(W.emp.employees.map((e) => e.code)); else if (t.dataset.sel === 'none') W.sel = new Set(); else filteredEmployees().forEach((e) => W.sel.add(e.code)); render(); return; }
      if (t.id === 'wzRuleSave') return guard(async () => { const v = $('wzRuleVal').value; const m = model(); if (!confirm(`Save ${m.editableField} = ${v} for ${m.name}? This is the shared model configuration.`)) return; await api('POST', '/api/wizard/rule', { moduleId: m.id, value: v, draftId: W.draft && W.draft.id }); await loadState(); say('ok', 'Rule saved and recorded in the audit history. Re-run the simulation to use it.'); render(); });
      if (t.id === 'wzRevalidate') return guard(async () => { await enter(4); });
      if (t.id === 'wzRun') return runSim();
      if (t.id === 'wzGoFormula') { ev.preventDefault(); setView('classic'); if (window.simOpenTab) window.simOpenTab('cfg'); return; }
      if (t.dataset.emp) return guard(() => openEmployee(t.dataset.emp));
      if (t.dataset.unadj) return guard(async () => { const why = prompt('Reason for removing this adjustment (mandatory):'); if (why === null) return; await api('POST', '/api/wizard/adjust/remove', { id: Number(t.dataset.unadj), reason: why }); await enter(6); say('ok', 'Adjustment removed and recorded.'); render(); });
      if (t.id === 'wzSubmit') return guard(async () => { if (!confirm('Submit this simulation for approval? It will be locked against further changes.')) return; await api('POST', '/api/wizard/submit', { draftId: W.draft.id, effectiveDate: $('wzEff').value, comment: $('wzSubNote').value }); await loadDraft(W.draft.id); await loadState(); await enter(8); say('ok', 'Submitted for approval. Nothing has been approved yet.'); render(); });
      if (t.id === 'wzApprove') return guard(async () => { if (!confirm('Approve this model? This creates the approved increment record used for the orders.')) return; await api('POST', '/api/wizard/approve', { draftId: W.draft.id, comment: $('wzDecNote').value, confirm: $('wzDecOk').checked }); await loadDraft(W.draft.id); await loadState(); await enter(8); say('ok', 'Approved and recorded.'); render(); });
      if (t.id === 'wzReject') return guard(async () => { await api('POST', '/api/wizard/reject', { draftId: W.draft.id, comment: $('wzDecNote').value }); await loadDraft(W.draft.id); await loadState(); await enter(8); say('ok', 'Rejected - the preparer can adjust and re-submit.'); render(); });
      if (t.id === 'wzGen') return guard(async () => { if (!confirm(`Generate ${W.ord.lines.length} increment orders from this approval?`)) return; await api('POST', '/api/wizard/orders/generate', { draftId: W.draft.id }); await enter(9); say('ok', 'Increment orders generated and recorded.'); render(); });
      if (t.id === 'wzRegen') return guard(async () => { const why = prompt('Reason for regenerating the orders (mandatory):'); if (why === null) return; await api('POST', '/api/wizard/orders/generate', { draftId: W.draft.id, reason: why }); await enter(9); say('ok', 'Orders regenerated and recorded.'); render(); });
      if (t.id === 'wzClose') { $('wzModal').hidden = true; return; }
      if (t.id === 'wzAdjGo') return guard(async () => { try { await api('POST', '/api/wizard/adjust', { draftId: W.draft.id, code: t.dataset.code, amount: $('wzAdjAmt').value, reason: $('wzAdjWhy').value }); await enter(6); say('ok', 'Adjustment saved with its reason.'); render(); } catch (e) { $('wzAdjMsg').innerHTML = `<div class="sim-alert err">${esc(e.message)}</div>`; } });
      if (t.dataset.hide) { const id = Number(t.dataset.hide); if (W.hide.has(id)) W.hide.delete(id); else W.hide.add(id); render(); return; }
    });
    root.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.id === 'wzUser') { W.userId = Number(t.value); try { localStorage.setItem('tvs.matrix.user', String(W.userId)); } catch { /* ignore */ } return guard(async () => { await loadState(); render(); }); }
      if (t.id === 'wzDraft') return guard(async () => { if (!t.value) { newSim(); render(); return; } await loadDraft(Number(t.value)); await enter(Math.min(W.step, maxStep())); });
      if (t.id === 'wzFy') return guard(async () => { W.fy = t.value; W.emp = null; W.sel = new Set(); if (W.fy) { await loadEmployees(); W.sel = new Set(W.emp.employees.map((e) => e.code)); } render(); });
      if (t.dataset.f) { W.f[t.dataset.f] = t.value; return render(); }
      if (t.dataset.rf) { W.rf[t.dataset.rf] = t.value; return render(); }
      if (t.dataset.pick !== undefined) { if (t.checked) W.sel.add(t.dataset.pick); else W.sel.delete(t.dataset.pick); return render(); }
      if (t.name === 'wzModel') { W.modelId = Number(t.value); W.val = null; return render(); }
      if (t.name === 'wzPref') return guard(async () => { const id = Number(t.value); if (id === Number(W.modelId)) return; if (!confirm('Change the preferred model? The simulation must be run again for it.')) { render(); return; } W.modelId = id; await persist(5, true); await enter(5); say('warn', 'Model changed - run the simulation again.'); render(); });
      if (t.id === 'wzMetric') { W.metric = t.value; $('wzChart').innerHTML = barChart(W.cmp.models.map((m) => ({ ...m, revisedCtc1: m.employeesCovered ? m.revisedCtc1 : null, increment: m.employeesCovered ? m.increment : null })), W.metric); }
    });
    root.addEventListener('input', (ev) => { const t = ev.target; if (t.dataset.f === 'q' || t.dataset.rf === 'q') { (t.dataset.f ? W.f : W.rf).q = t.value; clearTimeout(bind.t); bind.t = setTimeout(() => applyFilters(t), 250); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('wzModal') && !$('wzModal').hidden) $('wzModal').hidden = true; });
    $('wzViewBar').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
  }
  function setView(v) {
    $('wzRoot').hidden = v !== 'guided'; $('simClassic').hidden = v !== 'classic';
    document.querySelectorAll('#wzViewBar .wz-vbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    $('wzViewHint').textContent = v === 'guided' ? 'Step-by-step: select employees, choose a model, validate, simulate, review, compare, approve and issue orders.' : 'Advanced: every table, setting and import of the Salary Simulation module (unchanged).';
  }

  async function init() {
    if (!$('wzRoot')) return;
    if (!W.loaded) { W.loaded = true; bind(); }
    try {
      await loadState();
      if (!W.emp && !W.draft) { W.fy = W.fy || W.st.financialYears[0] || ''; await loadEmployees(); W.sel = new Set(W.emp ? W.emp.employees.map((e) => e.code) : []); }
      render();
    } catch (e) { $('wzRoot').innerHTML = `<div class="sim-alert err">${esc(e.message === 'Unknown wizard endpoint' || /Unexpected token/.test(e.message) ? 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.' : e.message)}</div>`; }
  }
  // the classic page keeps working; the wizard is shown first
  const orig = window.loadSimPage;
  window.loadSimPage = function () { init(); return orig ? orig.apply(this, arguments) : undefined; };
  const origTab = window.simOpenTab;
  window.simOpenTab = (t) => { setView('classic'); if (origTab) origTab(t); };
  window.wizardOpen = (id) => { setView('guided'); return init().then(() => loadDraft(id)).then(() => enter(W.step)); };
})();
