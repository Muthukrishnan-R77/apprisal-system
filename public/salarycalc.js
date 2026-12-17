/**
 * Salary Simulation page: calculation results, financial summaries, module comparison and final module selection.
 * Every figure comes from the server (/api/salary-calc/* runs the existing calculation engine; /api/fin-compare/* reads the saved results
 * of ALL modules and records the confirmation that Final Model Selection then approves). Nothing is calculated in the browser except display formatting.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v) => (v === null || v === undefined ? '—' : (v < 0 ? '−₹' : '₹') + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Math.abs(v)));
  const sinr = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + inr(v));
  const pc = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2) + '%');
  const spc = (v) => (v === null || v === undefined ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Number(v)).toFixed(2) + '%');
  const dt = (s) => String(s || '').replace('T', ' ').slice(0, 16);
  const sign = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const incSign = (v) => (v === null || v === undefined ? 'inc-empty' : v > 0 ? 'inc-pos' : v < 0 ? 'inc-neg' : 'inc-zero');
  const TYPE = (m) => (m.type === 'FIXED' ? 'VALUE' : 'PERCENT');
  const incVal = (m) => (m.value === null || m.value === undefined || m.value === '' ? 'not set' : (m.type === 'FIXED' ? inr(m.value) : Number(m.value) + '%'));
  const code = (m) => String(m.name || m.label); // saved module name (never a list position)
  const optLabel = (m) => `${code(m)} – ${TYPE(m)} (${incVal(m)})`;
  const SC = { meta: null, fy: '', module: '', dept: '', grade: '', loc: '', q: '', page: 1, pageSize: 25, sort: { key: 'empcode', dir: 1 }, allCols: false, selectedSalaryValues: ['ctc1'], selectedIncrementModels: [], cmpCache: { key: '', map: {} }, cmpFy: '', open:{ company: false, dept: false, grade: false }, data: null, ready: false, busy: false, cfgOpen: false, sel: null, modPicked: false };

  async function api(path, body, uid) {
    const opt = { headers: {} };
    if (uid) opt.headers['X-User-Id'] = String(uid);
    if (body !== undefined) { opt.method = 'POST'; opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(path, opt); const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.data = j; throw e; }
    return j;
  }
  const qs = (extra) => new URLSearchParams({ fy: SC.fy, module: SC.module, dept: SC.dept, grade: SC.grade, q: SC.q, ...(extra || {}) }).toString();
  const banner = (html, kind) => { $('scStatus').innerHTML = html ? `<div class="sc-banner ${kind || ''}">${html}</div>` : ''; };
  const go = (page) => { if (typeof navigateTo === 'function') navigateTo(page); };

  /** used by Module Comparison: open this page on a given financial year and module (e.g. to calculate or recalculate it) */
  window.openSalarySimulationFor = (fy, moduleId) => { if (fy) SC.fy = fy; if (moduleId) { SC.module = String(moduleId); SC.modPicked = true; } SC.page = 1; go('salary-simulation'); };
  window.loadSalaryCalcPage = async function loadSalaryCalcPage() {
    if (!SC.ready) { SC.ready = true; bind(); }
    try { await loadMeta(); await load(); } catch (e) { banner('<strong>Could not load the page:</strong> ' + esc(e.message), 'err'); }
  };

  // ------------------------------------------------------------------ 1. selection
  async function loadMeta() {
    const m = await api('/api/salary-calc/meta'); SC.meta = m;
    // the year is the global (header) financial year; an Appraisal step's year is used when the header has none with salary records
    const hdFy = typeof state !== 'undefined' ? state.activeFinancialYear : '';
    const apFy = typeof window.appraisalFy === 'function' ? window.appraisalFy() : '';
    SC.hdFy = hdFy || '';
    if (hdFy && m.financialYears.includes(hdFy)) SC.fy = hdFy; else if (apFy && m.financialYears.includes(apFy)) SC.fy = apFy;
    if (!SC.fy || !m.financialYears.includes(SC.fy)) SC.fy = m.financialYears[0] || '';
    const act = m.modules.filter((x) => x.active);
    if (!SC.module || !act.some((x) => String(x.id) === String(SC.module))) SC.module = act[0] ? String(act[0].id) : '';
    $('scFy').innerHTML = m.financialYears.map((f) => `<option ${f === SC.fy ? 'selected' : ''}>${esc(f)}</option>`).join('') || '<option value="">No salary records</option>';
    SC.cmpCache = { key: '', map: {} }; // model configuration may have changed
    $('scModule').innerHTML = act.map((x) => `<option value="${x.id}" ${String(x.id) === String(SC.module) ? 'selected' : ''}>${esc(optLabel(x))}${x.ready ? '' : ' – matrix not ready'}</option>`).join('') || '<option value="">No models available. Please create a model in Model Creation.</option>';
    const opts = (list, all, cur) => `<option value="">${all}</option>` + list.map((v) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(v)}</option>`).join('');
    ['scDept', 'scDept2'].forEach((id) => { $(id).innerHTML = opts(m.departments, 'All Departments', SC.dept); });
    ['scGrade', 'scGrade2'].forEach((id) => { $(id).innerHTML = opts(m.grades, 'All Grades', SC.grade); });
    $('scLocWrap').hidden = !m.locationAvailable; // shown only when the employee data really has a location
    if (m.locationAvailable) $('scLoc').innerHTML = opts(m.locations, 'All Locations', SC.loc);
    await syncSelection();
  }
  // Appraisal › Proposed Model: the model saved as "selected for simulation" for the year is the default here
  async function syncSelection() {
    SC.sel = null;
    if (SC.fy) { try { SC.sel = (await api('/api/salary-calc/selection?fy=' + encodeURIComponent(SC.fy))).current; } catch { SC.sel = null; } }
    const act = SC.meta ? SC.meta.modules.filter((x) => x.active) : [];
    const selId = SC.sel && SC.sel.exists ? String(SC.sel.module_id) : '';
    if (selId && !SC.modPicked && act.some((x) => String(x.id) === selId)) { SC.module = selId; $('scModule').value = selId; }
    ensureCmpSel(); selNote();
  }
  function selNote() {
    const box = $('scSelNote'); if (!box) return;
    const s = SC.sel, run = SC.data && SC.data.run;
    if (!SC.fy) { box.hidden = true; return; }
    box.hidden = false;
    if (!s) { box.className = 'ap-selnote warn'; box.innerHTML = `No model has been selected in <b>Proposed Model</b> for FY ${esc(SC.fy)}. <button type="button" class="link-btn" data-go="model-creation">Select a model →</button>`; return; }
    const same = String(s.module_id) === String(SC.module);
    if (!same) { box.className = 'ap-selnote warn'; box.innerHTML = `You are viewing a different model. The model selected in Proposed Model for FY ${esc(SC.fy)} is <b>${esc(s.name)}</b>. <button type="button" class="link-btn" id="scUseSel">Use the selected model</button>`; $('scUseSel').addEventListener('click', () => { SC.modPicked = false; SC.module = String(s.module_id); $('scModule').value = SC.module; SC.page = 1; load(); }); return; }
    // compared by matrix version (what was calculated vs what was selected), not by timestamps
    const stale = !s.matrixChanged && run && run.matrixVersion && s.matrix_version && run.matrixVersion !== s.matrix_version;
    const issues = [s.matrixChanged ? `its matrix was edited after it was selected (selected ${s.matrix_version}, current ${s.matrixVersionNow}) – select it again in Proposed Model` : '', stale ? `these results were calculated with matrix ${run.matrixVersion}, not the selected matrix ${s.matrix_version} – recalculate` : ''].filter(Boolean);
    if (!issues.length) { box.hidden = true; return; }
    box.className = 'ap-selnote ' + (issues.length ? 'warn' : 'ok');
    box.innerHTML = `${issues.length ? '⚠' : '✓'} Selected in Proposed Model: <b>${esc(s.name)}</b> · matrix <code>${esc(s.matrix_version || '—')}</code>${issues.length ? ' – ' + esc(issues.join('; ')) + '.' : ''}`;
  }
  async function load() {
    if (!SC.fy || !SC.module) { SC.data = null; render(); banner(!SC.module ? 'No active increment module exists. Create one in <strong>Model Creation</strong> first.' : 'No financial year with salary records was found.', 'warn'); return; }
    try {
      const first = await api('/api/salary-calc/results?' + qs({ page: 1, pageSize: 200 }));
      if (first.run && first.pagination && first.pagination.pages > 1) {
        for (let pg = 2; pg <= first.pagination.pages; pg++) first.rows = first.rows.concat((await api('/api/salary-calc/results?' + qs({ page: pg, pageSize: 200 }))).rows);
      }
      SC.data = first; cacheSet(cmpKey(), SC.module, first); await loadCompare(); render(); selNote();
    }
    catch (e) { SC.data = null; render(); banner(esc(e.message), 'err'); }
  }
  const curMod = () => SC.meta && SC.meta.modules.find((x) => String(x.id) === String(SC.module));

  // Selected Increment Model card
  function modCard(mod, d) {
    $('scMcName').textContent = mod ? mod.name : 'No model available';
    const ver = mod ? mod.matrixVersion || (d && d.run ? d.run.matrixVersion : '') : '';
    $('scMcVer').textContent = ver ? 'Matrix ' + ver : '';
    if (!mod) { $('scModInfo').innerHTML = '<div class="sc-mc-fact wide"><dt>Status</dt><dd>Create a model in Proposed Model first.</dd></div>'; return; }
    const st = !mod.active ? ['Inactive', 'bad'] : mod.ready ? ['Active', 'good'] : ['Active – matrix not ready', 'warn'];
    const fyNote = SC.hdFy && SC.hdFy !== SC.fy ? ` <small title="The header year has no salary records">(no salary records for ${esc(SC.hdFy)})</small>` : '';
    $('scModInfo').innerHTML = [['Increment Type', mod.type === 'FIXED' ? 'Fixed Amount' : 'Percentage'], ['Increment Value', incVal(mod)], ['Financial Year', esc(SC.fy || '—') + fyNote, true]].map(([k, v, raw]) => `<div class="sc-mc-fact"><dt>${esc(k)}</dt><dd>${raw ? v : esc(v)}</dd></div>`).join('')
      + `<div class="sc-mc-fact"><dt>Model Status</dt><dd><span class="sc-mc-status ${st[1]}" title="${esc(mod.ready ? '' : mod.issue || '')}">${esc(st[0])}</span></dd></div>`;
  }
  function togglePick(open) {
    const p = $('scMcPick'), b = $('scChangeBtn'); if (!p) return;
    p.hidden = !open; b.setAttribute('aria-expanded', String(open)); b.textContent = open ? 'Cancel' : 'Change Model';
    if (open) $('scModule').focus();
  }

  // ------------------------------------------------------------------ rendering of sections 2-7
  function render() {
    const d = SC.data, mod = curMod();
    $('scFyChip').textContent = SC.fy || '—'; $('scModChip').textContent = mod ? code(mod) : '—';
    modCard(mod, d);
    const hasRun = !!(d && d.run);
    $('scCalc').hidden = hasRun; $('scRecalc').hidden = !hasRun;
    $('scCalc').disabled = $('scRecalc').disabled = SC.busy || !d || !d.ready;
    $('scCalc').title = $('scRecalc').title = d && !d.ready ? d.issue : '';
    $('scRecalc').className = d && d.status === 'OUTDATED' ? 'primary-btn' : 'secondary-btn';
    ['scDept', 'scDept2'].forEach((id) => { $(id).value = SC.dept; }); ['scGrade', 'scGrade2'].forEach((id) => { $(id).value = SC.grade; });
    if (document.activeElement !== $('scSearch')) $('scSearch').value = SC.q;
    $('scCfgPanel').hidden = !(d && d.config);
    $('scResultPanel').hidden = !hasRun; $('scSummaries').hidden = !hasRun;
    $('scCards').innerHTML = ''; $('scProblems').innerHTML = ''; $('scMissing').hidden = true; $('scInvalid').hidden = true;
    if (!d) { $('scCfg').innerHTML = ''; return; }
    if (!SC.busy) {
      if (!d.ready) banner(`<strong>${esc(code(mod))} cannot be calculated yet.</strong> ${esc(d.issue)}`, 'err');
      else if (d.status === 'NONE') banner(`No saved results for <strong>${esc(SC.fy)}</strong> and <strong>${esc(optLabel(mod))}</strong>. Click <strong>Calculate All Employees</strong>.`, '');
      else if (d.status === 'OUTDATED') banner(`<strong>Outdated results.</strong> The saved results (calculated ${esc(dt(d.run.calculatedAt))}) no longer match the current configuration:<ul>${d.outdatedReasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>Click <strong>Recalculate</strong> to refresh this module. Other modules are not affected.`, 'warn');
      else banner(''); // current results: the calculation date and matrix are shown in the results heading
    }
    renderConfig(); if (!hasRun) return;
    const r = d.run, b = d.breakdown || {}, ST = d.statuses && d.statuses.length ? d.statuses : Object.keys(b);
    const sumSt = ST.reduce((a, k) => a + (b[k] || 0), 0);
    // KPI cards: the run's own counts (employees evaluated and the validation status of each), plus the excluded employees
    const kpi = (label, value, tone) => `<div class="sc-kpi ${tone}"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
    const bad = (k) => ((b[k] || 0) ? 'bad' : 'zero');
    const extra = ST.filter((k) => !['Successfully Calculated', 'Invalid Employee Data', 'Missing Salary Components', 'Missing Grade Configuration', 'Invalid Performance Score'].includes(k) && b[k]); // any other status is shown when it occurs
    const nExcl = (d.excludedEmployees || []).length;
    $('scCards').innerHTML = `<div class="sc-kpigrid">${kpi('Employees Evaluated', r.eligible, 'info')}${kpi('Successfully Calculated', b['Successfully Calculated'] || 0, (b['Successfully Calculated'] || 0) === r.eligible ? 'good' : 'warn')}${['Invalid Employee Data', 'Missing Salary Components', 'Missing Grade Configuration', 'Invalid Performance Score', ...extra].map((k) => kpi(k, b[k] || 0, bad(k))).join('')}${kpi('Excluded – Data Correction Required', nExcl, nExcl ? 'warn' : 'zero')}</div>`
      + (sumSt !== r.eligible ? `<div class="sc-breakdown"><span><b>Check:</b> status counts (${sumSt}) do not add up to employees evaluated (${r.eligible}) - recalculate.</span></div>` : '')
      + ((d.configIssues || []).length ? `<div class="sc-banner warn"><strong>Configuration issues (HR):</strong>${listOf(d.configIssues)}</div>` : '');
    renderMissing(); renderTable(); renderCompany(); renderCtc(); renderProblems();
  }
  // employee-level Excel / PDF: the compared models × selected salary values; "Show all columns" exports every column of the simulation model (as before)
  function setExportLinks(M) {
    const ids = M ? M.mods.map((x) => x.id) : [];
    const base = '/api/salary-calc/export?' + qs() + (SC.allCols || !ids.length ? '' : '&modules=' + ids.join(',') + '&view=' + SC.selectedSalaryValues.join(','));
    $('scExpEmpX').href = base + '&scope=employee&format=xlsx'; $('scExpEmpP').href = base + '&scope=employee&format=pdf';
  }
  // ------------------------------------------------------------------ missing data: template -> preview -> confirm -> recalculate
  // Grades and appraisal scores are read automatically from the existing master data (Employee Master grade, stored appraisal
  // score). An upload is offered ONLY for data that genuinely does not exist; values that exist but are invalid are listed for
  // correction at the source - they are never asked for again.
  function renderMissing() {
    const st = SC.data.dataStatus || { missing: [], invalid: [], needsUpload: { grades: 0, scores: 0 } };
    const nG = st.needsUpload.grades, nS = st.needsUpload.scores;
    $('scMissing').hidden = !(nG || nS); $('scMissMaster').hidden = !nG; $('scMissScore').hidden = !nS;
    $('scMissMasterText').textContent = nG ? `${nG} employee(s) have a salary record but no Employee Master record or a blank grade.` : '';
    const ex = (SC.data.run && (SC.data.excludedEmployees || []).length ? SC.data.excludedEmployees : st.excluded) || [];
    const exCodes = new Set(ex.map((x) => String(x.code)));
    const inv = (st.invalid || []).filter((x) => !exCodes.has(String(x.code)));
    // the excluded-employee list is not shown on this page (it stays in the Excel export and the reconciliation report)
    const box = $('scInvalid'); box.hidden = !inv.length;
    box.innerHTML = (inv.length ? `<div class="panel-header"><div class="panel-header-left"><h4>Other master data that needs correction (${inv.length})</h4></div></div><table class="sc-ftable"><thead><tr><th>Employee</th><th>Field</th><th>Source table</th><th>Issue</th></tr></thead><tbody>${inv.map((x) => `<tr><td>${esc(x.code)} · ${esc(x.name ?? '')}</td><td>${esc(x.field)}</td><td>${esc(x.source)}</td><td>${esc(x.issue)}</td></tr>`).join('')}</tbody></table>` : '');
    $('scTplMaster').href = '/api/salary-calc/missing-template?type=master&fy=' + encodeURIComponent(SC.fy);
    $('scTplScore').href = '/api/salary-calc/missing-template?type=score&fy=' + encodeURIComponent(SC.fy);
  }
  const listOf = (items) => (items.length ? `<ul>${items.slice(0, 20).map((x) => `<li>${esc(x)}</li>`).join('')}${items.length > 20 ? `<li>… and ${items.length - 20} more</li>` : ''}</ul>` : '');
  async function previewFile(kind, input) {
    const box = $(kind === 'master' ? 'scPrevMaster' : 'scPrevScore'), f = input.files && input.files[0];
    if (!f) return;
    try {
      const text = await f.text(); let count, problems, summary, save;
      if (kind === 'master') {
        const a = await api('/api/sim/import-master-csv', { fileName: f.name, text });
        const fresh = a.rows.filter((r) => r.status === 'new'), blankGrade = fresh.filter((r) => !r.grade);
        problems = [...a.rows.filter((r) => r.errors.length).map((r) => `Line ${r.line} (${r.empcode}): ${r.errors.join('; ')}`),
          ...blankGrade.map((r) => `Line ${r.line} (${r.empcode}): grade is blank`),
          ...fresh.filter((r) => r.grade).flatMap((r) => r.warnings.filter((w) => /grade/i.test(w)).map((w) => `Line ${r.line} (${r.empcode}): ${w}`)),
          ...a.rows.filter((r) => r.status === 'conflict').map((r) => `Line ${r.line} (${r.empcode}): already saved with different details; the saved record is kept`)];
        // a saved employee is never overwritten by a later file, so rows without a grade must not be saved
        count = blankGrade.length ? 0 : fresh.length;
        summary = `${a.total} row(s) read: ${fresh.length} new, ${a.counts.identical} already saved, ${a.counts.conflict} different from saved, ${a.counts.invalid} invalid.${blankGrade.length ? ' <b>Fill every grade before importing.</b>' : ''}`;
        save = () => api('/api/sim/import-master-csv', { fileName: f.name, text, confirm: true });
      } else {
        const a = await api('/api/sim/appraisal-score-csv', { fileName: f.name, csv: text });
        count = a.valid;
        problems = a.rejected.map((r) => `Line ${r.row} (${r.empcode}): ${r.reason}`);
        summary = `${count} score(s) can be imported, ${problems.length} row(s) rejected.`;
        save = () => api('/api/sim/appraisal-score-csv', { fileName: f.name, csv: text, apply: true });
      }
      box.innerHTML = `<div class="sc-banner ${problems.length ? 'warn' : ''}"><p>${summary}</p>${listOf(problems)}<button type="button" class="primary-btn" ${count ? '' : 'disabled'}>Import ${count} record(s) and recalculate</button></div>`;
      box.querySelector('button').addEventListener('click', async (ev) => {
        ev.target.disabled = true;
        try { await save(); box.innerHTML = `<div class="sc-banner ok">${count} record(s) imported.</div>`; await loadMeta(); await calculate(); }
        catch (e) { box.innerHTML = `<div class="sc-banner err">Nothing was imported: ${esc(e.message)}</div>`; }
      });
    } catch (e) { box.innerHTML = `<div class="sc-banner err">${esc(e.message)}</div>`; }
    finally { input.value = ''; }
  }
  function renderCtc() {
    const s = SC.data.filteredSummary;
    $('scCtc').innerHTML = `<div class="sc-ctcgrid">${[1, 2, 3].map((k) => { const x = s['ctc' + k]; return `<div class="sc-ctcbox"><h5>Annual CTC${k}</h5><div class="sc-ctcmain"><span>Proposed</span><b>${esc(inr(x.proposed))}</b></div><dl><dt>Current Annual CTC${k}</dt><dd>${esc(inr(x.current))}</dd><dt>Total Increment Amount</dt><dd class="${sign(x.increment)}">${esc(sinr(x.increment))}</dd><dt>Overall Increment Percentage</dt><dd class="${sign(x.pct)}">${esc(spc(x.pct))}</dd></dl></div>`; }).join('')}</div>`;
  }
  function renderConfig() {
    const c = SC.data && SC.data.config; $('scCfg').hidden = !SC.cfgOpen; $('scCfgBtn').textContent = SC.cfgOpen ? 'Hide Formulas' : 'Show Formulas'; $('scCfgBtn').setAttribute('aria-expanded', String(SC.cfgOpen));
    if (!c || !SC.cfgOpen) return;
    const kv = [['Financial Year', c.financialYear], ['Selected Module', `${c.moduleName} · ${c.modelName}`], ['Increment Type', c.incrementType], ['Configured Increment Value', incVal({ type: SC.data.module.type, value: SC.data.module.value })], ['Salary Basis', c.salaryBasis], ['Matrix Version', c.matrixVersion + (c.matrixGeneratedAt ? ' · generated ' + dt(c.matrixGeneratedAt) : '')], ['Highest Grade', c.highestGrade], ['Grade Difference', c.gradeDifference], ['Score Difference', c.scoreDifference], ['Matrix Status', c.matrixStatus]];
    $('scCfg').innerHTML = `<div class="sc-kv">${kv.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="sc-scale"><span class="sc-hint">Appraisal scores are matched to the configured score ranges as supplied; a score outside every range is reported as Invalid Performance Score, never moved to another band. Employee rank is never used as a score. CTC1 = monthly CTC × 12, rounded to the rupee.</span></div>
      <table class="sc-ftable"><thead><tr><th>Item</th><th>Formula used by the calculation engine</th><th>Method / status</th></tr></thead><tbody>
      <tr><td><strong>Increment (${esc(c.incrementType)})</strong></td><td>${esc(c.incrementFormula)}</td><td>Module configuration</td></tr>
      ${c.formulas.map((f) => `<tr><td><strong>${esc(f.label)}</strong></td><td>${esc(f.text)}</td><td>${esc(f.method || '')}${f.status && f.status !== f.method ? ' · ' + esc(f.status) : ''}</td></tr>`).join('')}</tbody></table>`;
  }
  const num = (v, cls = '') => `<td class="n ${cls}" title="${v === null || v === undefined ? '' : esc(inr(v))}">${v === null || v === undefined ? '<span title="Formula Pending">—</span>' : esc(inr(v))}</td>`;
  const incCell = (v, cls = '') => `<td class="n ${cls} ${incSign(v)}">${v === null || v === undefined ? '—' : esc(sinr(v))}</td>`;
  const pctCell = (v, cls = '') => `<td class="n ${cls} ${incSign(v)}">${v === null || v === undefined ? '—' : esc(spc(v))}</td>`;
  function statusIcon(r) {
    const label = r.category || (r.status === 'CALCULATED' ? 'Successfully Calculated' : r.status === 'FORMULA_PENDING' ? 'Formula Pending' : 'Calculation Error');
    const tip = r.reason ? `${label}: ${r.reason}` : label;
    if (r.status === 'CALCULATED') {
      return `<span class="sc-icon sc-icon-ok" role="img" aria-label="${esc(tip)}" title="${esc(tip)}" data-status="CALCULATED" data-category="${esc(label)}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="#247447"/><path d="M6.2 10.3l2.5 2.5 5.1-5.4" fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
    }
    if (r.status === 'ERROR') {
      return `<span class="sc-icon sc-icon-err" role="img" aria-label="${esc(tip)}" title="${esc(tip)}" data-status="ERROR" data-category="${esc(label)}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2.2L18.5 17H1.5L10 2.2z" fill="#DC2626"/><path d="M10 7.5v4.3" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round"/><circle cx="10" cy="14.2" r="1.1" fill="#FFFFFF"/></svg></span>`;
    }
    return `<span class="sc-icon sc-icon-pend" role="img" aria-label="${esc(tip)}" title="${esc(tip)}" data-status="${esc(r.status)}" data-category="${esc(label)}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="#64748B"/><path d="M10 5.5v4.8l3 1.8" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
  }
  // columns: the main view shows the requested columns; "Show all columns" adds every other existing column (none is removed)
  const stOrder = (r) => (r.status === 'CALCULATED' ? 0 : r.status === 'FORMULA_PENDING' ? 1 : 2);
  const COLS = [
    { k: 'sno', l: 'S.No', g: 'emp', cls: 'c sno', v: null, cell: (r, i) => `<td class="c sno">${i}</td>` },
    { k: 'empcode', l: 'Employee Code', g: 'emp', cls: 'stk stk-1', v: (r) => Number(r.empcode) || r.empcode, x: (r) => r.empcode, cell: (r) => `<td class="stk stk-1">${esc(r.empcode)}</td>` },
    { k: 'name', l: 'Employee Name', g: 'emp', cls: 'stk stk-2', v: (r) => String(r.name || '').toLowerCase(), x: (r) => r.name, cell: (r) => `<td class="stk stk-2">${esc(r.name)}</td>` },
    { k: 'dept', l: 'Department', g: 'emp', v: (r) => String(r.dept || ''), x: (r) => r.dept, cell: (r) => `<td>${esc(r.dept ?? '—')}</td>` },
    { k: 'grade', l: 'Grade', g: 'emp', v: (r) => Number(r.grade), x: (r) => r.grade, cell: (r) => `<td class="c">${esc(r.grade ?? '—')}</td>` },
    { k: 'rank', l: 'Employee Rank', g: 'emp', full: true, v: (r) => (r.rank === null || r.rank === undefined ? null : Number(r.rank)), cell: (r) => `<td class="n">${esc(r.rank ?? '—')}</td>` },
    { k: 'score', l: 'Appraisal Score', g: 'emp', v: (r) => (r.score === null || r.score === undefined ? null : Number(r.score)), cell: (r) => `<td class="n">${esc(r.score ?? 'Not Available')}</td>` },
    { k: 'range', l: 'Performance Range', g: 'emp', v: (r) => String(r.range || ''), x: (r) => r.range, cell: (r) => `<td>${esc(r.range ?? '—')}</td>` },
    ...['basic', 'gross', 'ctc1', 'ctc2', 'ctc3'].map((x, i) => ({ k: 'cur_' + x, l: 'Current ' + (x.startsWith('ctc') ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1)), g: 'cur', full: true, start: i === 0, v: (r) => r['cur_' + x], cell: (r) => num(r['cur_' + x], i === 0 ? 'gs' : ''), tot: (s) => inr(s[x].current) })),
    ...['basic', 'gross'].map((x, i) => ({ k: 'new_' + x, l: 'Proposed ' + x[0].toUpperCase() + x.slice(1), g: 'prop', full: true, start: i === 0, v: (r) => r['new_' + x], cell: (r) => num(r['new_' + x], i === 0 ? 'gs' : ''), tot: (s) => inr(s[x].proposed) })),
    ...['ctc1', 'ctc2', 'ctc3'].map((x) => ({ k: 'new_' + x, l: 'Proposed ' + x.toUpperCase(), g: 'prop', v: (r) => r['new_' + x], cell: (r) => num(r['new_' + x], 'prop'), tot: (s) => inr(s[x].proposed) })),
    ...[1, 2, 3].flatMap((n) => [
      { k: 'inc' + n, l: `CTC${n} Increment`, g: 'inc', full: true, start: n === 1, v: (r) => r['inc' + n], cell: (r) => incCell(r['inc' + n], n === 1 ? 'gs' : ''), tot: (s) => sinr(s['ctc' + n].increment) },
      { k: 'pct' + n, l: `CTC${n} %`, g: 'inc', full: true, v: (r) => r['pct' + n], cell: (r) => pctCell(r['pct' + n]), tot: (s) => spc(s['ctc' + n].pct) }]),
    { k: 'status', l: 'Status', g: 'act', start: true, v: (r) => stOrder(r) + ':' + String(r.category || ''), x: (r) => (r.status === 'CALCULATED' ? 'Successfully Calculated' : r.category || r.status), cell: (r) => `<td class="sc-st-cell gs">${statusIcon(r)}<span class="sc-stlbl ${r.status === 'CALCULATED' ? 'ok' : r.status === 'FORMULA_PENDING' ? 'pend' : 'err'}">${esc(r.status === 'CALCULATED' ? 'Calculated' : r.category || r.status)}</span></td>` },
    { k: 'act', l: 'Details', g: 'act', v: null, cell: (r) => `<td class="c"><button type="button" class="secondary-btn sc-view" data-emp="${esc(r.empcode)}" ${r.status === 'ERROR' ? 'disabled title="' + esc(r.reason || 'Not calculated') + '"' : 'title="View calculation details"'}>View</button></td>` },
  ];
  // section colour classes: Current Salary (blue), Proposed Salary (green), Increment Details (amber); presentation only
  const SECTION = { cur: 'g-cur', prop: 'g-prop', inc: 'g-inc' };
  const inSection = (c, html) => (SECTION[c.g] ? html.replace(/^<td class="/, `<td class="${SECTION[c.g]} `).replace(/^<td>/, `<td class="${SECTION[c.g]}">`) : html);
  // ---------- Employee-wise results: increment models (A) × salary values (B) – two independent selections ----------
  // A  SC.selectedIncrementModels: module ids. Every model shows ITS OWN saved calculation (GET /api/salary-calc/results for that
  //    module), fetched once per year + filters and then reused; nothing is copied between models or calculated in the browser.
  // B  SC.selectedSalaryValues: basic / ctc1 / ctc2 / ctc3, shown as Current and Proposed under every selected model.
  // Changing B never calls the server; ticking a model that is not yet in memory reads its saved results once.
  const VIEWS = { basic: 'Basic', ctc1: 'CTC1', ctc2: 'CTC2', ctc3: 'CTC3' };
  const ORDER = Object.keys(VIEWS);
  const visibleCols = () => COLS; // "Show all columns": the full single-model table, unchanged
  let msgTimer;
  function viewMsg(text) { const m = $('scViewMsg'); m.textContent = text; m.classList.toggle('on', !!text); clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => viewMsg(''), 4000); }
  const activeMods = () => (SC.meta ? SC.meta.modules.filter((x) => x.active) : []);
  const modById = (id) => activeMods().find((x) => String(x.id) === String(id));
  const modName = (id) => (modById(id) || { name: 'Model ' + id }).name;
  const modColor = (id) => Math.max(0, activeMods().findIndex((x) => String(x.id) === String(id))) % 6;
  const cmpKey = () => [SC.fy, SC.dept, SC.grade, SC.q].join('|');
  function cacheSet(key, id, data) {
    if (key !== cmpKey()) return; // a response for filters that are no longer current is dropped
    if (SC.cmpCache.key !== key) SC.cmpCache = { key, map: {} };
    if (data && data.rows) data.by = new Map(data.rows.map((r) => [String(r.empcode), r]));
    SC.cmpCache.map[String(id)] = data;
  }
  const cached = (id) => (SC.cmpCache.key === cmpKey() ? SC.cmpCache.map[String(id)] : undefined);
  async function fetchModel(id) {
    const q = (p) => qs({ module: id, page: p, pageSize: 200 });
    const first = await api('/api/salary-calc/results?' + q(1));
    if (first.run && first.pagination && first.pagination.pages > 1) for (let pg = 2; pg <= first.pagination.pages; pg++) first.rows = first.rows.concat((await api('/api/salary-calc/results?' + q(pg))).rows);
    return first;
  }
  async function loadCompare() {
    const key = cmpKey(), need = SC.selectedIncrementModels.filter((id) => !cached(id));
    if (!need.length) return;
    $('scCmpNote').hidden = false; $('scCmpNote').textContent = `Loading saved results for ${need.map(modName).join(', ')}…`;
    await Promise.all(need.map(async (id) => { try { cacheSet(key, id, await fetchModel(id)); } catch (e) { cacheSet(key, id, { error: e.message, run: null }); } }));
  }
  // year changed: start again from the simulation model; otherwise keep the selection (active models only)
  function ensureCmpSel() {
    const ids = activeMods().map((m) => String(m.id));
    if (SC.cmpFy !== SC.fy) { SC.cmpFy = SC.fy; SC.selectedIncrementModels = SC.module ? [String(SC.module)] : []; }
    SC.selectedIncrementModels = ids.filter((id) => SC.selectedIncrementModels.includes(id));
    if (!SC.selectedIncrementModels.length && SC.module) SC.selectedIncrementModels = [String(SC.module)];
  }
  function syncViewSel() {
    const sel = SC.selectedIncrementModels;
    $('scModBoxes').innerHTML = activeMods().map((m) => {
      const id = String(m.id), on = sel.includes(id), d = cached(id);
      const st = !m.ready ? 'matrix not ready' : d && d.error ? 'could not load' : d && !d.run ? 'not calculated' : d && d.status === 'OUTDATED' ? 'outdated' : '';
      return `<label class="mcol-${modColor(id)}${on ? ' on' : ''}" title="${esc(optLabel(m))}${st ? ' – ' + esc(st) : ''}${!m.ready && m.issue ? ': ' + esc(m.issue) : ''}"><input type="checkbox" name="scCmpMod" value="${id}" autocomplete="off" ${on ? 'checked' : ''} ${SC.allCols || !m.ready ? 'disabled' : ''} />${esc(m.name)}${st ? `<small>${esc(st)}</small>` : ''}</label>`;
    }).join('') || '<span class="sc-hint">No increment model</span>';
    document.querySelectorAll('#scViewSel input[name="scView"]').forEach((x) => { x.checked = SC.selectedSalaryValues.includes(x.value); x.disabled = SC.allCols; x.closest('label').classList.toggle('on', x.checked); });
    const t = SC.allCols ? 'Show all columns is on: the full table of the simulation model is shown. Choose “Show main columns” to compare models.' : '';
    $('scViewSel').title = t; $('scModSel').title = t;
  }
  // notes for selected models that have no usable saved results: shown, never filled in
  function cmpNotes() {
    const items = SC.selectedIncrementModels.map((id) => {
      const d = cached(id), n = esc(modName(id));
      if (!d) return '';
      if (d.error) return `<span><b>${n}</b>: could not load the results (${esc(d.error)})</span>`;
      if (!d.run) return `<span><b>${n}</b> has no saved calculation for FY ${esc(SC.fy)} – not shown. <button type="button" class="link-btn" data-calc="${esc(id)}">Calculate ${n}</button></span>`;
      if (d.status === 'OUTDATED') return `<span><b>${n}</b>: saved results are outdated. <button type="button" class="link-btn" data-calc="${esc(id)}">Recalculate ${n}</button></span>`;
      return '';
    }).filter(Boolean);
    const box = $('scCmpNote'); box.hidden = !items.length || SC.allCols; box.innerHTML = items.join('');
    box.querySelectorAll('[data-calc]').forEach((b) => b.addEventListener('click', () => calculate(b.dataset.calc)));
  }
  async function toggleIncModel(id, on, box) {
    if (!on && SC.selectedIncrementModels.length === 1 && SC.selectedIncrementModels[0] === String(id)) { box.checked = true; viewMsg('At least one increment model must be selected.'); return; }
    SC.selectedIncrementModels = activeMods().map((m) => String(m.id)).filter((k) => (k === String(id) ? on : SC.selectedIncrementModels.includes(k)));
    if (!on && String(SC.sort.key).startsWith(id + '|')) SC.sort = { key: 'empcode', dir: 1 }; // the sorted column was removed
    viewMsg(''); syncViewSel();
    if (on && !cached(id)) await loadCompare(); // that model's own saved results, read once
    if (SC.data && SC.data.run) renderTable();
  }
  function toggleValue(v, on, box) {
    if (!VIEWS[v]) return;
    if (!on && SC.selectedSalaryValues.length === 1 && SC.selectedSalaryValues[0] === v) { box.checked = true; viewMsg('At least one salary value must be selected.'); return; }
    SC.selectedSalaryValues = ORDER.filter((k) => (k === v ? on : SC.selectedSalaryValues.includes(k)));
    if (!on && new RegExp(`\\|(cur|new)_${v}$`).test(SC.sort.key)) SC.sort = { key: 'empcode', dir: 1 };
    viewMsg(''); syncViewSel();
    if (SC.data && SC.data.run) renderTable(); // display only: no request, no recalculation
  }
  // columns for the comparison table: employee details | model × value × (Current, Proposed) | status, details
  function cmpModel() {
    const mods = SC.selectedIncrementModels.map((id) => ({ id, m: modById(id), d: cached(id) })).filter((x) => x.m && x.d && x.d.run);
    const vals = SC.selectedSalaryValues;
    const emp = COLS.filter((c) => c.g === 'emp' && !c.full);
    const valCols = mods.flatMap((x) => vals.flatMap((v, vi) => ['cur', 'new'].map((role, ri) => {
      const f = role + '_' + v, lab = role === 'cur' ? 'Current' : 'Proposed', s = x.d.filteredSummary[v];
      return { k: `${x.id}|${f}`, mx: x, v: (r) => { const o = x.d.by.get(String(r.empcode)); return o ? o[f] : null; }, l: lab, xl: `${x.m.name} ${lab} ${VIEWS[v]}`, role,
        ms: vi === 0 && ri === 0, ss: vi > 0 && ri === 0, tot: () => (s ? (role === 'cur' ? s.current : s.proposed) : null) };
    })));
    const rows = []; const seen = new Set();
    mods.forEach((x) => x.d.rows.forEach((r) => { const c = String(r.empcode); if (!seen.has(c)) { seen.add(c); rows.push(r); } }));
    const per = (r) => mods.map((x) => ({ x, o: x.d.by.get(String(r.empcode)) }));
    const worst = (r) => { const p = per(r); const bad = p.find((y) => !y.o || y.o.status !== 'CALCULATED'); return bad || null; };
    const status = { k: 'status', l: 'Status', v: (r) => { const b = worst(r); return b ? (b.o ? stOrder(b.o) : 3) + ':' + modName(b.x.id) : '0'; },
      x: (r) => { const b = worst(r); return !b ? 'Calculated' : `${b.x.m.name}: ${b.o ? b.o.category || b.o.status : 'not in this calculation'}`; },
      cell: (r) => { const b = worst(r); if (!b) return `<td class="sc-st-cell c">${statusIcon({ ...r, status: 'CALCULATED', category: 'Successfully Calculated in ' + mods.map((x) => x.m.name).join(', ') })}<span class="sc-stlbl ok">Calculated</span></td>`;
        const o = b.o || { status: 'ERROR', category: 'Not in this calculation', reason: 'This employee is not in the saved calculation of ' + b.x.m.name };
        return `<td class="sc-st-cell">${statusIcon({ ...o, reason: `${b.x.m.name}: ${o.reason || ''}` })}<span class="sc-stlbl ${o.status === 'FORMULA_PENDING' ? 'pend' : 'err'}">${esc(b.x.m.name)}: ${esc(o.category || o.status)}</span></td>`; } };
    const act = { k: 'act', l: 'Details', v: null, cell: (r) => `<td class="c"><button type="button" class="secondary-btn sc-view" data-emp="${esc(r.empcode)}" title="View calculation details">View</button></td>` };
    return { mods, vals, emp, valCols, act: [status, act], rows, worst };
  }
  function sortBy(rows, c) {
    const dir = SC.sort.dir;
    return rows.map((r, i) => [r, i]).sort((a, b) => {
      const x = c.v(a[0]), y = c.v(b[0]);
      if (blank(x) || blank(y)) return blank(x) === blank(y) ? a[1] - b[1] : blank(x) ? 1 : -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir || a[1] - b[1];
    }).map((p) => p[0]);
  }
  function cmpSorted(M) {
    const all = [...M.emp, ...M.valCols, ...M.act];
    let c = all.find((x) => x.k === SC.sort.key && x.v);
    if (!c) { SC.sort = { key: 'empcode', dir: 1 }; c = M.emp.find((x) => x.k === 'empcode'); }
    return sortBy(M.rows, c);
  }
  function pager(total, from, pages, again) {
    $('scPager').innerHTML = `<span>${total ? `Showing ${from + 1}–${Math.min(from + SC.pageSize, total)} of ${total}` : '0 employees'}</span><button type="button" class="secondary-btn" id="scFirst" ${SC.page <= 1 ? 'disabled' : ''} aria-label="First page">«</button><button type="button" class="secondary-btn" id="scPrev" ${SC.page <= 1 ? 'disabled' : ''}>‹ Previous</button><span>Page ${SC.page} of ${pages}</span><button type="button" class="secondary-btn" id="scNext" ${SC.page >= pages ? 'disabled' : ''}>Next ›</button><button type="button" class="secondary-btn" id="scLast" ${SC.page >= pages ? 'disabled' : ''} aria-label="Last page">»</button>`;
    const goPage = (p) => { SC.page = p; again(); $('scResultPanel').scrollIntoView({ block: 'nearest' }); };
    $('scFirst').addEventListener('click', () => goPage(1)); $('scPrev').addEventListener('click', () => goPage(SC.page - 1));
    $('scNext').addEventListener('click', () => goPage(SC.page + 1)); $('scLast').addEventListener('click', () => goPage(pages));
  }
  function renderCompare() {
    const M = cmpModel(), rows = cmpSorted(M), filt = SC.dept || SC.grade || SC.q;
    const total = rows.length, pages = Math.max(1, Math.ceil(total / SC.pageSize)); SC.page = Math.min(Math.max(1, SC.page), pages);
    const from = (SC.page - 1) * SC.pageSize, pageRows = rows.slice(from, from + SC.pageSize);
    syncViewSel(); cmpNotes(); setExportLinks(M);
    $('scResSub').textContent = `${total} employee(s)${filt ? ' match the filters' : ''} · ${M.mods.map((x) => x.m.name).join(' vs ') || 'no model with saved results'} · ${M.vals.map((v) => VIEWS[v]).join(' + ')} · FY ${SC.fy}`;
    $('scColsBtn').textContent = 'Show all columns'; $('scColsBtn').setAttribute('aria-pressed', 'false');
    if (!M.mods.length) { $('scTable').innerHTML = `<div class="sim-empty">None of the selected increment models has saved results for FY ${esc(SC.fy)}. Calculate a model or select another one.</div>`; $('scPager').innerHTML = ''; return; }
    const arrow = (c) => (SC.sort.key === c.k ? (SC.sort.dir > 0 ? '▲' : '▼') : '⇅');
    const aria = (c) => `aria-sort="${SC.sort.key === c.k ? (SC.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"`;
    const sortTh = (c, cls, extra = '') => `<th class="${cls}" ${aria(c)} ${extra}${c.xl ? ` title="${esc(c.xl)}"` : ''}><button type="button" class="sc-sort" data-sort="${esc(c.k)}">${esc(c.l)}<i aria-hidden="true">${arrow(c)}</i></button></th>`;
    const n2 = M.vals.length * 2;
    const h1 = M.emp.map((c) => (c.v ? sortTh(c, (c.cls || '') + ' eh', 'rowspan="3"') : `<th class="${c.cls || ''} eh" rowspan="3">${esc(c.l)}</th>`)).join('')
      + M.mods.map((x) => `<th colspan="${n2}" class="mh ms mcol-${modColor(x.id)}" scope="colgroup">${esc(x.m.name)}<small>${esc(x.m.type === 'FIXED' ? 'Fixed ' + incVal(x.m) : incVal(x.m))}${x.d.status === 'OUTDATED' ? ' · outdated' : ''}</small></th>`).join('')
      + sortTh(M.act[0], 'eh ah gs', 'rowspan="3"') + `<th class="eh ah" rowspan="3">Details</th>`;
    const h2 = M.mods.map((x) => M.vals.map((v, vi) => `<th colspan="2" class="vh mcol-${modColor(x.id)} ${vi === 0 ? 'ms' : 'ss'}" scope="colgroup">${esc(VIEWS[v])}</th>`).join('')).join('');
    const h3 = M.valCols.map((c) => sortTh(c, `${c.role === 'new' ? 'cp' : 'cc'} ${c.ms ? 'ms mcol-' + modColor(c.mx.id) : ''} ${c.ss ? 'ss' : ''}`)).join('');
    const vcell = (c, r) => { const v = c.v(r), cls = `n ${c.role === 'new' ? 'cp' : 'cc'} ${c.ms ? 'ms mcol-' + modColor(c.mx.id) : ''} ${c.ss ? 'ss' : ''}`; return `<td class="${cls}"${v === null || v === undefined ? ` title="${esc(c.mx.d.by.has(String(r.empcode)) ? 'Not calculated' : 'Not in this calculation')}"` : ''}>${v === null || v === undefined ? '—' : esc(inr(v))}</td>`; };
    const body = pageRows.map((r, i) => { const b = M.worst(r); return `<tr class="${!b ? '' : b.o && b.o.status === 'FORMULA_PENDING' ? 'pend' : 'err'}">${M.emp.map((c) => c.cell(r, from + i + 1)).join('')}${M.valCols.map((c) => vcell(c, r)).join('')}${M.act.map((c) => c.cell(r)).join('')}</tr>`; }).join('');
    const tot = `<tr class="tot"><td></td><td colspan="2" class="sc-totlbl stk stk-1">Total · ${total} employees${filt ? ' (filtered)' : ''}</td><td colspan="${M.emp.length - 3}" class="sc-totlbl sc-totnote">Amounts cover calculated employees only</td>${M.valCols.map((c) => `<td class="n ${c.role === 'new' ? 'cp' : 'cc'} ${c.ms ? 'ms mcol-' + modColor(c.mx.id) : ''} ${c.ss ? 'ss' : ''}">${esc(inr(c.tot()))}</td>`).join('')}<td class="gs"></td><td></td></tr>`;
    $('scTable').innerHTML = total ? `<table class="sc-emp cmp"><thead><tr class="h1">${h1}</tr><tr class="h2">${h2}</tr><tr class="h3">${h3}</tr></thead><tbody>${body}${tot}</tbody></table>` : '<div class="sim-empty">No employees match the current filters.</div>';
    $('scTable').querySelectorAll('.sc-view').forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.emp, M.mods[0].id)));
    $('scTable').querySelectorAll('.sc-sort').forEach((b) => b.addEventListener('click', () => { const k = b.dataset.sort; SC.sort = { key: k, dir: SC.sort.key === k ? -SC.sort.dir : 1 }; SC.page = 1; renderTable(); }));
    pager(total, from, pages, renderTable);
  }
  const GROUPS = { emp: 'Employee Details', cur: 'Current Salary', prop: 'Proposed Salary', inc: 'Increment Details', act: 'Calculation' };
  const blank = (x) => x === null || x === undefined || x === '' || (typeof x === 'number' && Number.isNaN(x));
  function sortedRows() {
    const c = COLS.find((x) => x.k === SC.sort.key && x.v) || COLS[1]; const dir = SC.sort.dir;
    return SC.data.rows.map((r, i) => [r, i]).sort((a, b) => {
      const x = c.v(a[0]), y = c.v(b[0]);
      if (blank(x) || blank(y)) return blank(x) === blank(y) ? a[1] - b[1] : blank(x) ? 1 : -1; // blanks always last
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir || a[1] - b[1];
    }).map((p) => p[0]);
  }
  function renderTable() {
    if (!SC.allCols) return renderCompare();
    const d = SC.data, s = d.filteredSummary, rows = sortedRows(), cols = visibleCols();
    const total = rows.length, pages = Math.max(1, Math.ceil(total / SC.pageSize)); SC.page = Math.min(Math.max(1, SC.page), pages);
    const from = (SC.page - 1) * SC.pageSize, pageRows = rows.slice(from, from + SC.pageSize);
    $('scResSub').textContent = `${total} employee(s)${SC.dept || SC.grade || SC.q ? ' match the filters' : ''} · all salary columns of ${code(curMod() || { name: '' })} · FY ${d.fy} · matrix ${d.run.matrixVersion} · calculated ${dt(d.run.calculatedAt)}${d.status === 'CURRENT' ? ' · current' : d.status === 'OUTDATED' ? ' · outdated' : ''}`;
    syncViewSel(); cmpNotes(); setExportLinks();
    const arrow = (c) => (SC.sort.key === c.k ? (SC.sort.dir > 0 ? '▲' : '▼') : '⇅');
    const grpRow = `<tr class="sc-grp-row">${cols.reduce((a, c) => { const key = c.m || c.g, last = a[a.length - 1]; if (last && last.key === key) last.n++; else a.push({ key, m: c.m, g: c.g, n: 1 }); return a; }, []).map((x) => (x.m ? `<th colspan="${x.n}" class="gm ms vm-${x.m}" scope="colgroup">${esc(VIEWS[x.m])}</th>` : x.g === 'emp' && x.n > 3 ? `<th class="g-emp"></th><th colspan="2" class="g-emp stk stk-1" scope="colgroup">${GROUPS.emp}</th><th colspan="${x.n - 3}" class="g-emp"></th>` : `<th colspan="${x.n}" class="${SECTION[x.g] || 'g-' + x.g}" scope="colgroup">${GROUPS[x.g]}</th>`)).join('')}</tr>`;
    const head = `<thead>${grpRow}<tr class="sc-col-row">${cols.map((c) => (c.v ? `<th class="${c.cls || ''} ${c.start ? 'gs' : ''} ${c.ms ? 'ms vm-' + c.m : ''} ${SECTION[c.g] || ''}" aria-sort="${SC.sort.key === c.k ? (SC.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"${c.t ? ` title="${esc(c.t)}"` : ''}><button type="button" class="sc-sort" data-sort="${c.k}">${esc(c.l)}<i aria-hidden="true">${arrow(c)}</i></button></th>` : `<th class="${c.cls || ''} ${c.start ? 'gs' : ''} ${SECTION[c.g] || ''}">${esc(c.l)}</th>`)).join('')}</tr></thead>`;
    const body = pageRows.map((r, i) => `<tr class="${r.status === 'CALCULATED' ? '' : r.status === 'FORMULA_PENDING' ? 'pend' : 'err'}">${cols.map((c) => inSection(c, c.cell(r, from + i + 1))).join('')}</tr>`).join('');
    const firstTot = cols.findIndex((c) => c.tot);
    const tot = `<tr class="tot"><td></td><td colspan="2" class="sc-totlbl stk stk-1">Total · ${s.employees} employees${SC.dept || SC.grade || SC.q ? ' (filtered)' : ''}</td><td colspan="${firstTot - 3}" class="sc-totlbl sc-totnote">Amounts cover calculated employees only</td>${cols.slice(firstTot).map((c) => `<td class="n ${c.start ? 'gs' : ''} ${c.ms ? 'ms vm-' + c.m : ''} ${SECTION[c.g] || ''}">${c.tot ? esc(c.tot(s)) : ''}</td>`).join('')}</tr>`;
    $('scTable').innerHTML = total ? `<table class="sc-emp grp${SC.allCols ? ' full' : ''}">${head}<tbody>${body}${tot}</tbody></table>` : '<div class="sim-empty">No employees match the current filters.</div>';
    $('scTable').querySelectorAll('.sc-view').forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.emp)));
    $('scTable').querySelectorAll('.sc-sort').forEach((b) => b.addEventListener('click', () => { const k = b.dataset.sort; SC.sort = { key: k, dir: SC.sort.key === k ? -SC.sort.dir : 1 }; SC.page = 1; renderTable(); }));
    $('scColsBtn').textContent = SC.allCols ? 'Show main columns' : 'Show all columns'; $('scColsBtn').setAttribute('aria-pressed', String(SC.allCols));
    pager(total, from, pages, renderTable);
  }
  // CSV of the rows in the table (all pages, current filters and sort order, the columns currently shown)
  function exportCsv() {
    if (!SC.data || !SC.data.rows) return;
    let cols, rows, tag;
    if (SC.allCols) { cols = visibleCols().filter((c) => c.k !== 'act'); rows = sortedRows(); tag = 'all'; }
    else { const M = cmpModel(); cols = [...M.emp, ...M.valCols, M.act[0]]; rows = cmpSorted(M); tag = M.mods.map((x) => x.m.name).join('-') + '_' + SC.selectedSalaryValues.join('-'); }
    const plain = (c, r, i) => { if (c.k === 'sno') return i; const v = (c.x || c.v)(r); return blank(v) ? '' : v; };
    const cell = (v) => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const lines = [cols.map((c) => c.xl || c.l), ...rows.map((r, i) => cols.map((c) => plain(c, r, i + 1)))];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `salary_simulation_${SC.fy}_${SC.allCols ? code(curMod() || { name: SC.module }) + '_' : ''}${tag}.csv`; document.body.appendChild(a); a.click(); a.remove();
  }
  function renderProblems() {
    const pr = SC.data.problems; if (!pr.length) { $('scProblems').innerHTML = ''; return; }
    const part = (st, title) => { const l = pr.filter((x) => x.status === st); return l.length ? `<h5>${title} (${l.length})</h5><table class="sc-ftable"><thead><tr><th>Employee</th><th>Status</th><th>Reason</th></tr></thead><tbody>${l.map((x) => `<tr><td>${esc(x.empcode)} · ${esc(x.name ?? '')}</td><td>${esc(x.category || '')}</td><td>${esc(x.reason || '')}</td></tr>`).join('')}</tbody></table>` : ''; };
    $('scProblems').innerHTML = `<div class="panel sc-cfgpanel"><div class="panel-header"><div class="panel-header-left"><h4>Pending Calculations and Errors</h4><span class="panel-sub">No eligible employee is skipped silently. Each record that was not calculated is listed with its status and reason.</span></div></div>${part('ERROR', 'Not calculated')}${part('FORMULA_PENDING', 'Formula pending')}</div>`;
  }
  function renderCompany() {
    const d = SC.data, s = d.filteredSummary, r = d.run, filt = SC.dept || SC.grade || SC.q;
    const grp = (list, first) => `<div class="table-wrap sim-table-wrap"><table class="sc-tbl"><thead><tr><th class="l" rowspan="2">${first}</th><th rowspan="2">Employees</th><th colspan="4">CTC1</th><th colspan="4">CTC2</th><th colspan="4">CTC3</th></tr><tr>${'<th>Current</th><th>Proposed</th><th>Increment</th><th>%</th>'.repeat(3)}</tr></thead><tbody>
      ${list.map((g) => `<tr><td class="l">${esc(g.name)}</td><td>${g.employees}</td>${[1, 2, 3].map((k) => `<td>${esc(inr(g['ctc' + k].current))}</td><td>${esc(inr(g['ctc' + k].proposed))}</td><td class="${sign(g['ctc' + k].increment)}">${esc(sinr(g['ctc' + k].increment))}</td><td class="${sign(g['ctc' + k].pct)}">${esc(spc(g['ctc' + k].pct))}</td>`).join('')}</tr>`).join('')}
      <tr class="tot"><td class="l">Total</td><td>${s.employees}</td>${[1, 2, 3].map((k) => `<td>${esc(inr(s['ctc' + k].current))}</td><td>${esc(inr(s['ctc' + k].proposed))}</td><td class="${sign(s['ctc' + k].increment)}">${esc(sinr(s['ctc' + k].increment))}</td><td class="${sign(s['ctc' + k].pct)}">${esc(spc(s['ctc' + k].pct))}</td>`).join('')}</tr></tbody></table></div>`;
    const base = '/api/salary-calc/export?' + qs();
    const scope = filt ? 'Filtered employees only' : 'All eligible employees';
    $('scCompanySub').textContent = `${scope} · Total CTC1 increment ${sinr(s.ctc1.increment)} (${spc(s.ctc1.pct)})`;
    $('scDeptSumSub').textContent = `${d.departments.length} department(s) · ${s.employees} employee(s)`;
    $('scGradeSumSub').textContent = `${d.grades.length} grade(s) · ${s.employees} employee(s)`;
    $('scCompany').innerHTML = `<div class="sc-acc-tools"><span class="panel-sub">${scope} · totals are summed from the employee rows; employees with errors are excluded from every amount.</span>
      <div class="sc-exports"><a class="secondary-btn" href="${base}&scope=company&format=xlsx" role="button">Company-level Excel</a><a class="secondary-btn" href="${base}&scope=company&format=pdf" target="_blank" role="button">Company-level PDF</a></div></div>
      <div id="scCtc"></div>
      <div class="table-wrap sim-table-wrap"><table class="sc-tbl"><thead><tr><th class="l">Metric</th><th>CTC1</th><th>CTC2</th><th>CTC3</th></tr></thead><tbody>
        <tr><td class="l">Total eligible employees</td><td colspan="3">${r.eligible}${filt ? ' (' + s.employees + ' in this filtered view)' : ''}</td></tr><tr><td class="l">Successfully calculated employees</td><td colspan="3">${filt ? s.calculated : r.calculated}</td></tr>
        <tr><td class="l">Current annual CTC</td>${[1, 2, 3].map((k) => `<td>${esc(inr(s['ctc' + k].current))}</td>`).join('')}</tr><tr><td class="l">Proposed annual CTC</td>${[1, 2, 3].map((k) => `<td>${esc(inr(s['ctc' + k].proposed))}</td>`).join('')}</tr>
        <tr class="key"><td class="l">Total increment amount</td>${[1, 2, 3].map((k) => `<td class="${sign(s['ctc' + k].increment)}">${esc(sinr(s['ctc' + k].increment))}</td>`).join('')}</tr><tr><td class="l">Overall increment percentage</td>${[1, 2, 3].map((k) => `<td class="${sign(s['ctc' + k].pct)}">${esc(spc(s['ctc' + k].pct))}</td>`).join('')}</tr></tbody></table></div>`;
    $('scDeptSum').innerHTML = grp(d.departments, 'Department');
    $('scGradeSum').innerHTML = grp(d.grades, 'Grade');
    applyAcc();
  }
  const ACC = { company: 'scCompany', dept: 'scDeptSum', grade: 'scGradeSum' };
  function applyAcc() {
    Object.entries(ACC).forEach(([k, id]) => { const open = !!SC.open[k]; $(id).hidden = !open; $(id + 'Btn').setAttribute('aria-expanded', String(open)); $(id + 'Btn').closest('.sc-acc').classList.toggle('open', open); });
  }

  // ------------------------------------------------------------------ calculate (selected module, or any module from the comparison)
  async function calculate(moduleId) {
    if (SC.busy) return; const mid = moduleId || SC.module;
    SC.busy = true; render();
    banner(`<span class="sc-spin"></span><strong>Calculating…</strong> processing all eligible employees for ${esc(SC.fy)}. Please wait.`, '');
    try {
      const r = await api('/api/salary-calc/calculate', { fy: SC.fy, module_id: Number(mid) });
      SC.cmpCache = { key: '', map: {} };
      SC.busy = false; SC.page = 1; await loadMeta(); await load();
      if (typeof window.refreshAppraisalStatus === 'function') window.refreshAppraisalStatus(SC.fy);
      banner(`<strong>Calculation complete.</strong> Processed <strong>${r.eligible}</strong> employee(s): <strong>${r.calculated}</strong> calculated, <strong>${r.errors + r.formulaPending}</strong> not calculated.${r.excluded ? ' ' + r.excluded + ' inactive employee(s) were not eligible.' : ''}${r.errors + r.formulaPending ? ' See “Pending Calculations and Errors” below for the reasons.' : ''}`, r.errors + r.formulaPending ? 'warn' : 'ok');
    } catch (e) { SC.busy = false; render(); banner('<strong>Calculation failed:</strong> ' + esc(e.message), 'err'); }
  }

  // ------------------------------------------------------------------ employee details side panel
  async function openDrawer(emp, moduleId) {
    const mid = String(moduleId || SC.module);
    const dr = $('scDrawer'); $('scDrawerBack').hidden = false; dr.hidden = false; dr.innerHTML = '<div class="sim-empty">Loading…</div>';
    try {
      const r = await api('/api/salary-calc/detail?' + new URLSearchParams({ fy: SC.fy, module: mid, emp }));
      const others = SC.allCols ? [] : SC.selectedIncrementModels.filter((id) => { const d = cached(id); return d && d.run && d.by && d.by.has(String(emp)); });
      const d = r.detail, c = d.current || {}, p = d.proposed || {}, inc = d.increment, mt = d.matrix;
      const kv = (rows) => `<dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
      const comps = [['Basic', 'Basic'], ['DA', 'DA'], ['BasicDA', 'Basic + DA'], ['HRA', 'HRA'], ['Edn', 'Education'], ['Medi', 'Medical'], ['Conv', 'Conveyance'], ['Wash', 'Washing'], ['Spl', 'Special Allowance'], ['PDA', 'PDA'], ['Gross', 'Gross'], ['PF', 'PF'], ['ESI', 'ESI'], ['Bonus', 'Bonus'], ['CTC', 'Monthly CTC'], ['CTC1', 'Annual CTC1'], ['CTC2', 'Annual CTC2'], ['CTC3', 'Annual CTC3']];
      const prop = (k) => (p[k] !== null && p[k] !== undefined ? esc(inr(p[k])) : `<span title="${esc((d.pending || {})[k] || '')}">Formula Pending</span>`);
      dr.innerHTML = `<button type="button" class="secondary-btn sc-close" id="scClose">Close ✕</button><h4>${esc(r.name)} (${esc(r.empcode)})</h4>${others.length > 1 ? `<div class="sc-dswitch" role="group" aria-label="Increment model">${others.map((id) => `<button type="button" class="secondary-btn${id === mid ? ' on' : ''}" data-mod="${esc(id)}" aria-pressed="${id === mid}">${esc(modName(id))}</button>`).join('')}</div>` : ''}<div class="sc-hint">Model <b>${esc(d.module.name)}</b> · calculated ${esc(dt(r.calculatedAt))} · matrix ${esc(r.matrixVersion)}</div>
        <h5>Employee Details</h5>${kv([['Employee Code', esc(r.empcode)], ['Employee Name', esc(r.name)], ['Department', esc(r.dept ?? '—')], ['Grade', esc(r.grade ?? '—')], ['Employee Rank', esc((d.employee && d.employee.rank) ?? '—')], ['Appraisal Score', esc(r.score ?? 'Not Available')], ['Financial Year', esc(d.fy)]])}
        <h5>Matrix Selection</h5>${kv([['Module', esc(d.module.name) + ' · ' + esc(d.module.label)], ['Matching Score Range', esc(mt ? mt.range : '—')], ['Employee Grade / Matrix Column', esc(mt ? mt.gradeColumn : '—')], ['Selected Matrix Cell Value', mt ? esc(mt.unit === '%' ? mt.value + '%' : inr(mt.value)) : '—'], ['Increment Type', esc(d.module.type === 'FIXED' ? 'VALUE (₹)' : 'PERCENT (%)')], ['Salary Basis', esc(d.module.basisLabel)]])}
        <h5>Increment Calculation</h5>${kv([[`Current ${d.module.basisLabel}`, esc(inr(inc.currentBasis))], [d.module.type === 'PERCENT' ? 'Percentage retrieved' : 'Rupee amount retrieved', d.module.type === 'PERCENT' ? pc(inc.percentage) : esc(inr(inc.matrixValue))], ['Increment amount', esc(inr(inc.amount))], [`Proposed ${d.module.basisLabel}`, esc(inr(inc.proposedBasis))]])}
        <h5>Current vs Proposed salary components</h5><dl><dt><strong>Component</strong></dt><dd><strong>Current → Proposed</strong></dd>${comps.map(([k, l]) => `<dt>${esc(l)}</dt><dd>${c[k] !== null && c[k] !== undefined ? esc(inr(c[k])) : '—'} → ${prop(k)}</dd>`).join('')}</dl>
        <h5>CTC1, CTC2 and CTC3 increments</h5>${kv(['CTC1', 'CTC2', 'CTC3'].map((k) => [`${k}: amount / percentage`, d.diffs[k] && d.diffs[k].amount !== null ? `<span class="${sign(d.diffs[k].amount)}">${esc(sinr(d.diffs[k].amount))} (${esc(spc(d.diffs[k].pct))})</span>` : 'Formula Pending']))}
        <h5>Step-by-step calculation</h5><ol class="sc-steps">${d.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        ${Object.keys(d.unapproved || {}).length ? `<div class="sc-banner warn">Provisional: uses formula(s) not yet HR-approved - ${esc([...new Set(Object.values(d.unapproved).flat())].join(', '))}.</div>` : ''}`;
      $('scClose').addEventListener('click', closeDrawer);
      dr.querySelectorAll('.sc-dswitch [data-mod]').forEach((b) => b.addEventListener('click', () => openDrawer(emp, b.dataset.mod)));
    } catch (e) { dr.innerHTML = `<button type="button" class="secondary-btn sc-close" id="scClose">Close ✕</button><div class="sc-banner err">${esc(e.message)}</div>`; $('scClose').addEventListener('click', closeDrawer); }
  }
  function closeDrawer() { $('scDrawer').hidden = true; $('scDrawerBack').hidden = true; }

  // ------------------------------------------------------------------ events
  function bind() {
    $('scFileMaster').addEventListener('change', (e) => previewFile('master', e.target));
    $('scFileScore').addEventListener('change', (e) => previewFile('score', e.target));
    $('scFy').addEventListener('change', async (e) => { SC.fy = e.target.value; SC.page = 1; SC.modPicked = false; await syncSelection(); load(); });
    $('scModule').addEventListener('change', (e) => { SC.module = e.target.value; SC.modPicked = true; if (!SC.selectedIncrementModels.includes(String(SC.module))) SC.selectedIncrementModels.push(String(SC.module)); ensureCmpSel(); SC.page = 1; closeDrawer(); togglePick(false); selNote(); load(); });
    $('scChangeBtn').addEventListener('click', () => togglePick($('scMcPick').hidden));
    ['scDept', 'scDept2'].forEach((id) => $(id).addEventListener('change', (e) => { SC.dept = e.target.value; SC.page = 1; load(); }));
    ['scGrade', 'scGrade2'].forEach((id) => $(id).addEventListener('change', (e) => { SC.grade = e.target.value; SC.page = 1; load(); }));
    $('scLoc').addEventListener('change', (e) => { SC.loc = e.target.value; SC.page = 1; load(); });
    let t; $('scSearch').addEventListener('input', (e) => { SC.q = e.target.value.trim(); clearTimeout(t); t = setTimeout(() => { SC.page = 1; load(); }, 250); });
    $('scReset').addEventListener('click', () => { SC.dept = ''; SC.grade = ''; SC.loc = ''; SC.q = ''; SC.page = 1; load(); });
    $('scCalc').addEventListener('click', () => calculate()); $('scRecalc').addEventListener('click', () => calculate());
    $('scCfgBtn').addEventListener('click', () => { SC.cfgOpen = !SC.cfgOpen; renderConfig(); });
    $('scToCompare').addEventListener('click', () => go('model-creation')); $('scToFms').addEventListener('click', () => go('final-model-selection'));
    $('scDrawerBack').addEventListener('click', closeDrawer);
    $('scPageSize').addEventListener('change', (e) => { SC.pageSize = Number(e.target.value) || 25; SC.page = 1; if (SC.data && SC.data.run) renderTable(); });
    $('scColsBtn').addEventListener('click', () => { SC.allCols = !SC.allCols; if (SC.data && SC.data.run) renderTable(); });
    $('scExpEmpC').addEventListener('click', exportCsv);
    $('scViewSel').addEventListener('change', (e) => { if (e.target.name === 'scView') toggleValue(e.target.value, e.target.checked, e.target); });
    $('scModSel').addEventListener('change', (e) => { if (e.target.name === 'scCmpMod') toggleIncModel(e.target.value, e.target.checked, e.target); });
    Object.entries(ACC).forEach(([k, id]) => $(id + 'Btn').addEventListener('click', () => { SC.open[k] = !SC.open[k]; applyAcc(); })); // show / hide only - no reload
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  }
})();
