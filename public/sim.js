/**
 * Employee Salary Simulation page (Book8.xlsx data, four configurable modules).
 * Talks to /api/sim/* (see sim.js on the server). No sample data lives here.
 */
(function () {
  const S = { meta: null, data: null, selected: null, page: 1, pageSize: 25, tab: 'cfg', ready: false };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MOD_COLORS = ['#5BA8DD', '#F0A860', '#6CBF7C', '#E88DAE'];

  const inr = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(v)));
  const inrShort = (v) => {
    if (v === null || v === undefined) return '—';
    const n = Number(v), a = Math.abs(n);
    if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
    if (a >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
    return inr(n);
  };
  const pct = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(2)}%`);

  async function get(url) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown simulation endpoint' ? 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.' : (j.error || `HTTP ${r.status}`));
    return j;
  }
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown simulation endpoint' ? 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.' : (j.error || `HTTP ${r.status}`));
    return j;
  }
  const qsRun = () => {
    const p = new URLSearchParams();
    if ($('simFy').value) p.set('fy', $('simFy').value);
    if ($('simDept').value) p.set('dept', $('simDept').value);
    if ($('simCost').value) p.set('cost', $('simCost').value);
    if ($('simAll').checked) p.set('all', '1');
    return p.toString();
  };
  const qs = () => {
    const p = new URLSearchParams();
    if ($('simFy').value) p.set('fy', $('simFy').value);
    if ($('simDept').value) p.set('dept', $('simDept').value);
    if ($('simGrade').value) p.set('grade', $('simGrade').value);
    if ($('simCost').value) p.set('cost', $('simCost').value);
    if ($('simQ').value.trim()) p.set('q', $('simQ').value.trim());
    if ($('simAll').checked) p.set('all', '1');
    return p.toString();
  };

  function fillSelect(sel, values, allLabel, keep) {
    const cur = keep ? sel.value : '';
    sel.innerHTML = (allLabel ? `<option value="">${allLabel}</option>` : '') + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    if (cur && values.map(String).includes(cur)) sel.value = cur;
  }

  // ---------------------------------------------------------------- load
  window.simOpenTab = (t) => setTab(t);
  window.loadSimPage = async function loadSimPage() {
    try {
      S.meta = await get('/api/sim/meta');
      if (!S.ready) {
        bind();
        S.ready = true;
      }
      fillSelect($('simFy'), S.meta.financialYears, '', true);
      fillSelect($('simDept'), S.meta.departments, 'All Departments', true);
      const firstLoad = !S.ready;
      fillSelect($('simGrade'), S.meta.grades, 'All Grades', true);
      if (firstLoad) { $('simGrade').value = ''; $('simQ').value = ''; }
      fillSelect($('simCost'), S.meta.costTypes, 'All Cost Types', true);
      renderCfgTab();
      renderImportTab(S.meta.reconciliation);
      renderCurTab();
      if (!S.meta.financialYears.length) {
        $('simBanner').innerHTML = `<div class="sim-alert warn"><strong>No company data imported yet.</strong> Open “Data Import &amp; Reconciliation” and import Book8.xlsx. Nothing is shown until real data exists.</div>`;
        $('simTable').innerHTML = '<div class="sim-empty">No salary records available.</div>';
        setTab('imp');
        return;
      }
      await runSim();
    } catch (e) {
      $('simBanner').innerHTML = `<div class="sim-alert err">Could not load simulation data: ${esc(e.message)}</div>`;
    }
  };

  async function runSim() {
    try {
      S.data = await get('/api/sim/run?' + qsRun());
      $('simFyChip').textContent = S.data.fy || '—';
      if (!S.data.rows.find((r) => r.code === S.selected)) S.selected = S.data.rows[0]?.code ?? null;
      S.page = 1;
      renderAll();
    } catch (e) {
      $('simBanner').innerHTML = `<div class="sim-alert err">Simulation failed: ${esc(e.message)}</div>`;
    }
  }

  function renderAll() {
    renderBanner();
    renderKpis();
    renderTable();
    renderImpact();
    renderPanels();
    renderChart();
    renderCalcStatus();
  }

  // ---------------------------------------------------------------- calculation status: formula stage, verification, per-module component states, dependency chain
  function renderCalcStatus() {
    const w = $('cfgStatus'); if (!w || !S.data) return;
    const d = S.data;
    const TAG = { NOT_CONFIGURED: 'tag-grey', AWAITING_APPROVAL: 'tag-warn', REJECTED: 'tag-bad', APPROVED: 'tag-ok', APPROVED_NOT_VERIFIED: 'tag-warn', APPROVED_PROSPECTIVE: 'tag-warn', VERIFIED: 'tag-ok', CONFIRMED: 'tag-ok' };
    const fr = (d.formulas || []).map((f) => `<tr><td class="l"><strong>${esc(f.label)}</strong></td><td class="l">${esc(f.method)}${f.rate ? ' · ' + esc(f.rate) + '%' : ''}</td><td class="l"><span class="${TAG[f.stage] || 'tag-grey'}">${esc(f.stageLabel)}</span></td><td>${f.verification ? f.verification.matched + ' / ' + f.verification.tested : 'n/a'}</td><td class="l">${f.decisionNeeded ? esc(f.decisionNeeded) : '—'}</td></tr>`).join('');
    const CS = { CALCULATED: 'tag-ok', NOT_CONFIGURED: 'tag-grey', VERIFICATION_FAILED: 'tag-warn', DEPENDENCY: 'tag-warn', DATA_MISSING: 'tag-bad', FAILED: 'tag-bad', NOT_EVALUATED: 'tag-grey' };
    const mods = (d.componentStatus || []).map((m, i) => {
      const chk = (d.moduleChecks || [])[i] || { complete: true, issues: [] };
      return `<h6 style="margin:12px 0 4px">${esc(m.name)} <span class="${chk.complete ? 'tag-ok' : 'tag-bad'}">${chk.complete ? 'configuration complete' : 'configuration incomplete'}</span> <small>${m.calculable} of ${m.employees} employees eligible for calculation</small></h6>${chk.issues.length ? '<div class="sim-alert err">' + chk.issues.map(esc).join('; ') + '</div>' : ''}<div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Component</th><th>Calculated</th><th class="l">Status</th><th class="l">Reason / dependency</th></tr></thead><tbody>${m.components.map((c) => `<tr><td class="l">${esc(c.name)}</td><td>${c.calculated} / ${c.total}</td><td class="l"><span class="${CS[c.state] || 'tag-grey'}">${esc(c.label)}</span></td><td class="l">${c.chain ? esc(c.chain) + ' - ' : ''}${c.reason ? esc(c.reason) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    }).join('');
    w.innerHTML = `<h5>Calculation status <span class="tag-grey">live from the calculation engine</span></h5>
      <div class="sim-note">A value is calculated when its formula is configured, its inputs are available and it either reproduces the imported records (verified) or HR approved it for prospective use. Nothing is invented; an unresolved rule only blocks the components that depend on it.</div>
      <div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Formula</th><th class="l">Method</th><th class="l">Stage</th><th>Reproduces imported records</th><th class="l">Decision needed</th></tr></thead><tbody>${fr}</tbody></table></div>${mods}`;
  }

  // ---------------------------------------------------------------- shared helpers (monthly vs annual are always labelled)
  const PENDING = 'Pending Formula Configuration';
  const ROOT_KEYS = ['Basic', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC2', 'CTC3'];
  /** specific reason (never a bare "Pending") for a module-level total: t = the module's entry in totals.modules, key = Basic|Gross|CTC|CTC1|CTC2|CTC3 */
  function pendInfo(t, key) {
    const d = S.data, i = d.totals.modules.indexOf(t), cs = d.componentStatus && d.componentStatus[i];
    if (t && !t.configured) return { short: 'Not set', why: 'The module increment value is not set' };
    if (!cs) return { short: 'Not calculated', why: 'No status available' };
    const c = cs.components.find((x) => x.key === key);
    if (!c) return { short: 'Not calculated', why: '' };
    if (c.state === 'CALCULATED') return { short: 'Partial', why: c.calculated + ' of ' + c.total + ' employees calculated' };
    const roots = cs.components.filter((x) => ROOT_KEYS.includes(x.key) && x.state !== 'CALCULATED' && x.state !== 'DEPENDENCY').map((x) => x.name);
    const short = c.state === 'DEPENDENCY' ? (roots.length ? 'Blocked by ' + roots.join(', ') : 'Blocked') : ({ NOT_CONFIGURED: 'Not configured', VERIFICATION_FAILED: 'Not verified', DATA_MISSING: 'Data missing', FAILED: 'Failed' }[c.state] || 'Not calculated');
    return { short, why: c.label + (c.chain ? ' [' + c.chain + ']' : '') + (c.reason ? ' - ' + c.reason : '') };
  }
  const NA = '<span class="c-pend">Not Available</span>';
  const COMPONENT_ROWS = [['Basic', 'Basic', 'M'], ['DA', 'DA', 'M'], ['BasicDA', 'Basic + DA', 'M'], ['HRA', 'HRA', 'M'], ['Edn', 'Education Allowance', 'M'], ['Medi', 'Medical Allowance', 'M'], ['Conv', 'Conveyance', 'M'], ['Wash', 'Washing Allowance', 'M'], ['Spl', 'Special Allowance', 'M'], ['PDA', 'PDA', 'M'], ['Gross', 'Gross Salary', 'M'], ['PF', 'PF', 'M'], ['ESI', 'ESI', 'M'], ['Bonus', 'Bonus', 'M'], ['CTC', 'Monthly CTC', 'M'], ['CTC1', 'Annual CTC1', 'A'], ['CTC2', 'Annual CTC2', 'A'], ['CTC3', 'Annual CTC3', 'A']];
  const unitTag = (u) => (u === 'A' ? '<span class="unit a">annual</span>' : '<span class="unit m">monthly</span>');
  const selectedEmp = () => S.data?.rows.find((r) => r.code === S.selected) || null;
  /** result of one value for one employee under one module: {kind:'num'|'pend', v, why, prov} */
  function mres(m, k) {
    if (!m) return { kind: 'pend', why: 'No salary record', short: 'Pending' };
    if (m.status === 'NOT_CONFIGURED') return { kind: 'pend', why: m.note || 'Module value not set', short: 'Not set' };
    if (m.status !== 'OK') return { kind: 'pend', why: m.note || 'Pending', short: 'Pending' };
    const v = m.detail.values[k];
    if (v === null || v === undefined) {
      const st = m.detail.status && m.detail.status[k];
      const why = (st ? st.label + ' - ' : '') + (m.detail.pending[k] || 'Cannot be calculated') + (st && st.chain ? ' [' + st.chain + ']' : '');
      const SHORT = { NOT_CONFIGURED: 'Not configured', VERIFICATION_FAILED: 'Not verified', DATA_MISSING: 'Data missing', DEPENDENCY: 'Blocked', FAILED: 'Failed' };
      return { kind: 'pend', why, short: st ? (SHORT[st.state] || 'Pending') : 'Pending', state: st ? st.state : null, st };
    }
    return { kind: 'num', v, prov: !!(m.detail.unapproved && m.detail.unapproved[k]) };
  }
  const numTd = (r, cls) => (r.kind === 'num' ? `<td class="${cls || ''}">${inr(r.v)}${r.prov ? '<sup class="prov" title="Uses a formula that is not yet HR-approved">P</sup>' : ''}</td>` : `<td class="c-pend ${cls || ''}" title="${esc(r.why)}">${esc(r.short)}</td>`);
  const compTd = (e, k, cls) => (e.comp && e.comp[k] !== null && e.comp[k] !== undefined ? `<td class="${cls || ''}">${inr(e.comp[k])}</td>` : `<td class="c-pend ${cls || ''}">n/a</td>`);
  const incPctOf = (m) => (m && m.status === 'OK' ? (m.pct !== null && m.pct !== undefined ? m.pct : m.detail.incrementPctEff) : null);
  const modLabel = (mod) => `${mod.increment_type === 'PERCENT' ? 'Percentage' : 'Fixed amount'} · ${esc(mod.basis)}${mod.increment_type === 'FIXED' && mod.increment_value !== null ? ' · ' + inr(mod.increment_value) : ''}${mod.increment_type === 'PERCENT' && mod.percent_mode === 'MATRIX_START' && mod.increment_value !== null ? ' · matrix start ' + mod.increment_value + '%' : ''}`;

  // ---------------------------------------------------------------- banner
  function renderBanner() {
    const d = S.data, notes = [];
    const unconf = d.modules.filter((m) => d.totals.modules.find((t) => t.moduleId === m.id && !t.configured));
    if (unconf.length) notes.push(`<strong>${unconf.map((m) => esc(m.name)).join(', ')}</strong> ${unconf.length > 1 ? 'have' : 'has'} no increment value yet - set it under “Module &amp; Rule Settings”.`);
    const notReady = (d.formulas || []).filter((f) => ['NOT_CONFIGURED', 'AWAITING_APPROVAL', 'REJECTED', 'APPROVED_NOT_VERIFIED'].includes(f.stage));
    if (notReady.length) notes.push('<strong>Why some revised values are not calculated yet:</strong><ul class="why-list">' + notReady.map((f) => `<li><strong>${esc(f.label)}</strong> - ${esc(f.stageLabel)}${f.decisionNeeded ? '. <em>' + esc(f.decisionNeeded) + '</em>' : ''}</li>`).join('') + '</ul>See “Module &amp; Rule Settings” for the full status and the dependency chain.');
    const prov = (d.formulas || []).filter((f) => f.stage === 'AWAITING_APPROVAL' || f.stage === 'REJECTED');
    if (prov.length) notes.push(`Values that use a formula without HR approval are marked <sup class="prov">P</sup>: <strong>${prov.map((f) => esc(f.label)).join(', ')}</strong>.`);
    const incomplete = (d.moduleChecks || []).filter((m) => !m.complete);
    if (incomplete.length) notes.push('<strong>Incomplete module configuration:</strong> ' + incomplete.map((m) => esc(m.name) + ' - ' + m.issues.map(esc).join('; ')).join(' | '));
    if (d.validationSummary.unmatched) notes.push(`${d.validationSummary.unmatched} employee(s) are <strong>not in the Employee Master</strong> (no grade, department or cost type) - see validation column.`);
    $('simBanner').innerHTML = notes.length ? `<div class="sim-alert warn">${notes.map((n) => `<div>${n}</div>`).join('')}</div>` : '';
  }

  // ---------------------------------------------------------------- KPI cards (all values come from the simulation result)
  function bestOption() {
    const d = S.data, T = d.totals, n = d.rows.filter((r) => r.hasSalary).length;
    if (!n) return { pend: 'No salary records' };
    const cands = [];
    for (const [i, t] of T.modules.entries()) {
      if (!t.configured) return { pend: `${t.name}: increment value not set` };
      if (!t.ctc1 || t.ctc1.n < n || !T.current.ctc1 || T.current.ctc1.n < n) { const p = pendInfo(t, 'CTC1'); return { pend: `${t.name}: ${p.short}` }; }
      if (t.provisional) return { pend: `Formulas not yet HR-approved (${t.name})` };
      cands.push({ name: t.name, cost: Math.round((t.ctc1.total - T.current.ctc1.total) * 100) / 100, i });
    }
    if (!cands.length) return { pend: 'No modules' };
    cands.sort((a, b) => a.cost - b.cost);
    return { best: cands[0] };
  }
  function renderKpis() {
    const d = S.data, T = d.totals, n = d.rows.length;
    const tot = (c) => (c && c.n ? inr(c.total) + (c.n < d.rows.filter((r) => r.hasSalary).length ? '*' : '') : `<span class="c-pend" style="font-size: 16px">Not available</span>`);
    const b = bestOption();
    $('simKpis').innerHTML = `
      <div class="kpi k1"><small>Total Employees</small><strong>${n}</strong><small>FY ${esc(d.fy)}</small></div>
      <div class="kpi k2"><small>Current Total CTC1 <span class="unit a">annual</span></small><strong>${tot(T.current.ctc1)}</strong></div>
      <div class="kpi k3"><small>Current Total CTC2 <span class="unit a">annual</span></small><strong>${tot(T.current.ctc2)}</strong></div>
      <div class="kpi k4"><small>Current Total CTC3 <span class="unit a">annual</span></small><strong>${tot(T.current.ctc3)}</strong></div>
      <div class="kpi k5"><small>Best Option (Lowest Cost)</small>${b.best ? `<strong>${esc(b.best.name)}</strong><small>Additional annual CTC1 cost ${inr(b.best.cost)}</small>` : `<strong style="font-size: 17px">Pending</strong><small>${esc(b.pend)}</small>`}</div>`;
  }

  // ---------------------------------------------------------------- employee-wise table: 19 columns (4 employee + 3 current + 4 modules x 3), sticky code/name
  function visibleRows() {
    const g = $('simGrade').value, q = $('simQ').value.trim().toLowerCase();
    return S.data.rows.filter((r) => (!g || String(r.grade) === g) && (!q || String(r.code).toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q)));
  }
  /** shows every active filter and how many of the employees the table currently displays - nothing is filtered silently */
  function renderFilterBar(vis, d) {
    const act = [];
    const v = (id) => $(id).value;
    if (v('simFy')) act.push('Financial year ' + esc(v('simFy')) + ' <small>(totals)</small>');
    if (v('simDept')) act.push('Department ' + esc(v('simDept')) + ' <small>(totals)</small>');
    if (v('simCost')) act.push('Cost type ' + esc(v('simCost')) + ' <small>(totals)</small>');
    if (v('simGrade')) act.push('Grade ' + esc(v('simGrade')) + ' <small>(table rows only)</small>');
    if (v('simQ').trim()) act.push('Search “' + esc(v('simQ').trim()) + '” <small>(table rows only)</small>');
    const tableOnly = !!(v('simGrade') || v('simQ').trim());
    $('simGrade').classList.toggle('flt-on', !!v('simGrade')); $('simQ').classList.toggle('flt-on', !!v('simQ').trim());
    const hidden = d.rows.length - vis.length;
    $('simFilterBar').innerHTML = `<div class="sim-alert ${tableOnly ? 'warn' : 'ok'} flt-bar"><span><strong>Showing ${vis.length} of ${d.rows.length} employee${d.rows.length === 1 ? '' : 's'}</strong> in the selected dataset (FY ${esc(d.fy || '—')}).${act.length ? ' Active filters: ' + act.join(' · ') + '.' : ' No row filter is active.'}${tableOnly ? ` <strong>${hidden} employee${hidden === 1 ? ' is' : 's are'} hidden by the grade / search filter - the company total below still covers all ${d.rows.length}.</strong>` : ''}</span>${tableOnly ? '<button type="button" class="secondary-btn btn-sm" id="simClearRowFilters">Clear grade &amp; search filters</button>' : ''}</div>`;
    const b = $('simClearRowFilters');
    if (b) b.addEventListener('click', () => { $('simGrade').value = ''; $('simQ').value = ''; S.page = 1; renderTable(); });
  }
  function renderTable() {
    const d = S.data, mods = d.modules, vis = visibleRows();
    renderFilterBar(vis, d);
    if (!vis.length) {
      $('simTable').innerHTML = '<div class="sim-empty">No employees match the selected filters / financial year. Use “Clear grade &amp; search filters” above.</div>';
      $('simTableNote').innerHTML = '';
      return;
    }
    const pages = Math.max(1, Math.ceil(vis.length / S.pageSize));
    S.page = Math.min(S.page, pages);
    const slice = vis.slice((S.page - 1) * S.pageSize, S.page * S.pageSize);
    const K = ['CTC1', 'CTC2', 'CTC3'];
    const head1 = `<tr><th colspan="2" class="grp stk s1">Employee</th><th colspan="2" class="grp">Details</th><th colspan="3" class="mh cur">Current (Annual)</th>${mods.map((m, i) => `<th colspan="3" class="mh m${i + 1}">${esc(m.name)}<small>${m.increment_type === 'PERCENT' ? 'Percentage' : 'Fixed amount'}</small></th>`).join('')}</tr>`;
    const head2 = `<tr><th class="stk s1">Emp Code</th><th class="stk s2">Employee Name</th><th>Department</th><th>Grade</th>${K.map((k) => `<th class="cur">${k}</th>`).join('')}${mods.map((_, i) => K.map((k) => `<th class="m${i + 1}">${k}</th>`).join('')).join('')}</tr>`;
    const body = slice.map((e) => `<tr class="${e.code === S.selected ? 'sel' : ''} ${e.validation === 'Valid' ? '' : 'warnrow'}" data-code="${esc(e.code)}" title="${esc(e.validation)}">
      <td class="l stk s1">${esc(e.code)}</td><td class="l stk s2">${esc(e.name)}</td><td class="l">${e.department ? esc(e.department) : NA}</td><td>${esc(e.grade ?? '—')}</td>
      ${K.map((k) => compTd(e, k, 'curc')).join('')}
      ${mods.map((_, i) => K.map((k) => numTd(mres(e.modules[i], k), 'm' + (i + 1) + 'c')).join('')).join('')}</tr>`).join('');
    const T = d.totals, n = d.rows.filter((r) => r.hasSalary).length;
    const tc = (c, cls, prov, t, key) => { if (c && c.n) return `<td class="${cls}">${inr(c.total)}${c.n < n ? '<sup title="Only ' + c.n + ' of ' + n + ' employees could be calculated">*</sup>' : ''}${prov ? '<sup class="prov">P</sup>' : ''}</td>`; const p = t ? pendInfo(t, key) : { short: 'n/a', why: 'No value' }; return `<td class="c-pend ${cls}" title="${esc(p.why)}">${esc(p.short)}</td>`; };
    const foot = `<tr class="tot"><td colspan="2" class="l stk s1">Company total (${n} employees${vis.length < d.rows.length ? ' · table shows ' + vis.length : ''})</td><td></td><td></td>
      ${tc(T.current.ctc1, 'curc')}${tc(T.current.ctc2, 'curc')}${tc(T.current.ctc3, 'curc')}
      ${T.modules.map((t, i) => tc(t.ctc1, 'm' + (i + 1) + 'c', t.provisional, t, 'CTC1') + tc(t.ctc2, 'm' + (i + 1) + 'c', t.provisional, t, 'CTC2') + tc(t.ctc3, 'm' + (i + 1) + 'c', t.provisional, t, 'CTC3')).join('')}</tr>`;
    $('simTable').innerHTML = `<table class="sim-grid sticky-grid"><thead>${head1}${head2}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>
      <div class="sim-pager"><button type="button" id="simPrev" ${S.page <= 1 ? 'disabled' : ''}>‹ Prev</button><span>Page ${S.page} of ${pages} · ${vis.length} of ${d.rows.length} employees</span><button type="button" id="simNext" ${S.page >= pages ? 'disabled' : ''}>Next ›</button></div>`;
    $('simTableNote').innerHTML = `All CTC1, CTC2 and CTC3 values are <strong>annual</strong>. The company total follows the financial year, department and cost-type selection (not the grade or search box). A grey label in a cell states the exact reason a value is not calculated (hover for the dependency chain) - such values are never counted as ₹0. <sup class="prov">P</sup> = uses a formula not yet HR-approved. * = total covers only some employees. Click a row to update the salary and module panels above.`;
    $('simTable').querySelectorAll('tbody tr').forEach((tr) => tr.addEventListener('click', () => { S.selected = tr.dataset.code; renderTable(); renderPanels(); }));
    $('simPrev')?.addEventListener('click', () => { S.page--; renderTable(); });
    $('simNext')?.addEventListener('click', () => { S.page++; renderTable(); });
  }

  // ---------------------------------------------------------------- increment impact summary (company level)
  function impactTable() {
    const d = S.data, T = d.totals, mods = d.modules, n = d.rows.filter((r) => r.hasSalary).length;
    const head = `<tr><th class="l">Particulars</th><th class="cur">Current</th>${mods.map((m, i) => `<th class="m${i + 1}">${esc(m.name)}</th>`).join('')}</tr>`;
    const cellOf = (c, t, prov, key) => { if (c && c.n) return inr(c.total) + (c.n < n ? `<sup title="${c.n} of ${n} employees">*</sup>` : '') + (prov ? '<sup class="prov">P</sup>' : ''); const p = t ? pendInfo(t, key) : { short: 'n/a', why: '' }; return `<span class="c-rule" title="${esc(p.why)}">${esc(p.short)}</span>`; };
    const row = (label, cur, fn) => `<tr><td class="l">${label}</td><td>${cur}</td>${T.modules.map((t) => `<td>${fn(t)}</td>`).join('')}</tr>`;
    const pctCell = (v) => (v === null || v === undefined ? `<span class="c-rule">Pending</span>` : pct(v));
    const money = (v) => (v === null || v === undefined ? `<span class="c-rule">Pending</span>` : inr(v));
    return `<table class="sim-fin-table"><thead>${head}</thead><tbody>
      ${row('Total Basic <span class="unit m">monthly</span>', cellOf(T.current.basic), (t) => cellOf(t.basic, t, false, 'Basic'))}
      ${row('Total Gross <span class="unit m">monthly</span>', cellOf(T.current.gross), (t) => cellOf(t.gross, t, t.provisional, 'Gross'))}
      ${row('Total Monthly CTC <span class="unit m">monthly</span>', cellOf(T.current.ctc), (t) => cellOf(t.ctc, t, t.provisional, 'CTC'))}
      ${row('Total CTC1 <span class="unit a">annual</span>', cellOf(T.current.ctc1), (t) => cellOf(t.ctc1, t, t.provisional, 'CTC1'))}
      ${row('Total CTC2 <span class="unit a">annual</span>', cellOf(T.current.ctc2), (t) => cellOf(t.ctc2, t, t.provisional, 'CTC2'))}
      ${row('Total CTC3 <span class="unit a">annual</span>', cellOf(T.current.ctc3), (t) => cellOf(t.ctc3, t, t.provisional, 'CTC3'))}
      ${row('Increment Cost <span class="unit m">monthly</span>', '—', (t) => money(t.incrementMonthly))}
      ${row('Increment Cost <span class="unit a">annual</span>', '—', (t) => money(t.additionalAnnual))}
      ${row('Percentage Increase - Basic', '—', (t) => pctCell(t.incrementPct))}
      ${row('Percentage Increase - CTC1', '—', (t) => pctCell(t.ctc1Pct))}
      ${row('Percentage Increase - CTC2', '—', (t) => pctCell(t.ctc2Pct))}
      ${row('Percentage Increase - CTC3', '—', (t) => pctCell(t.ctc3Pct))}
    </tbody></table>
    <div class="sim-note">Totals are calculated from the ${n} employee salary records in the table above (not hardcoded). Increment % is measured on the module's basis component; CTC increase % compares only employees that have both a current and a revised value. “Pending Formula Configuration” means the required formula is not configured or does not reproduce the imported value.</div>`;
  }
  function compactImpact() {
    const d = S.data, T = d.totals, n = d.rows.filter((r) => r.hasSalary).length;
    const cell = (c, prov, conf, t, key) => { if (c && c.n === n && n) return inr(c.total) + (prov ? '<sup class="prov">P</sup>' : ''); const p = t ? pendInfo(t, key) : { short: 'n/a', why: '' }; return `<span class="c-rule" title="${esc(p.why)}">${esc(p.short)}</span>`; };
    const row = (label, cur, fn) => `<tr><td class="l">${label}</td><td>${cur}</td>${T.modules.map((t) => `<td>${fn(t)}</td>`).join('')}</tr>`;
    return `<table class="sim-fin-table compact"><thead><tr><th class="l">Particulars</th><th class="cur">Current</th>${d.modules.map((m, i) => `<th class="m${i + 1}">${esc(m.name)}</th>`).join('')}</tr></thead><tbody>
      ${row('Total Basic <span class="unit m">monthly</span>', cell(T.current.basic), (t) => cell(t.basic, false, t.configured, t, 'Basic'))}
      ${row('Total Gross <span class="unit m">monthly</span>', cell(T.current.gross), (t) => cell(t.gross, t.provisional, t.configured, t, 'Gross'))}
      ${row('Total CTC1 <span class="unit a">annual</span>', cell(T.current.ctc1), (t) => cell(t.ctc1, t.provisional, t.configured, t, 'CTC1'))}
      ${row('Total CTC2 <span class="unit a">annual</span>', cell(T.current.ctc2), (t) => cell(t.ctc2, t.provisional, t.configured, t, 'CTC2'))}
      ${row('Total CTC3 <span class="unit a">annual</span>', cell(T.current.ctc3), (t) => cell(t.ctc3, t.provisional, t.configured, t, 'CTC3'))}
      ${row('Increment Cost (vs Current) <span class="unit a">annual</span>', '—', (t) => (t.additionalAnnual === null || t.additionalAnnual === undefined ? '<span class="c-rule">Pending</span>' : inr(t.additionalAnnual)))}
      ${row('Percentage Increase <span class="unit">on Basic</span>', '—', (t) => (t.incrementPct === null || t.incrementPct === undefined ? '<span class="c-rule">Pending</span>' : pct(t.incrementPct)))}
    </tbody></table>
    <div class="sim-note">Totals are summed from the ${n} employee records above. Increment cost is the annual (×12) cost of the module's Basic increment; CTC1, CTC2 and CTC3 are shown separately and are never added together. A grey label states why a total is not available (hover for the dependency chain); it is never counted as ₹0.</div>`;
  }
  function renderImpact() {
    $('simImpact').innerHTML = compactImpact();
    $('simTabFin').innerHTML = impactTable();
  }

  // ---------------------------------------------------------------- selected employee: current salary + one coloured panel per module
  function renderPanels() {
    if (!$('simPanels')) return; // "Employee Salary & Increment Modules" panel removed from the page
    const e = selectedEmp(), d = S.data;
    if (!e) { $('simPanels').innerHTML = '<div class="sim-empty">Select an employee from the table.</div>'; $('simCompare').innerHTML = ''; $('simSelSub').textContent = ''; return; }
    $('simSelSub').textContent = `${e.code} · ${e.name || ''}`;
    const strip = `<div class="sel-strip"><div><span>Employee Code</span><b>${esc(e.code)}</b></div><div><span>Employee Name</span><b>${esc(e.name)}</b></div><div><span>Department</span><b>${e.department ? esc(e.department) : NA}</b></div><div><span>Grade</span><b>${esc(e.grade ?? '—')}</b></div><div class="vstat ${e.validation === 'Valid' ? 'ok' : 'bad'}"><span>Validation</span><b>${esc(e.validation)}</b></div></div>`;
    if (!e.hasSalary) { $('simPanels').innerHTML = strip + '<div class="sim-empty">No salary record for this employee in the selected financial year.</div>'; $('simCompare').innerHTML = ''; return; }
    const curVal = (k) => (e.comp && e.comp[k] !== null && e.comp[k] !== undefined ? inr(e.comp[k]) : NA);
    const pfLbl = d.settings && d.settings.pf_method !== 'NOT_CONFIGURED' && d.settings.pf_rate ? `PF (${esc(d.settings.pf_rate)}%)` : 'PF';
    const CUR_ROWS = [['Department', e.department ? esc(e.department) : NA], ['Grade', esc(e.grade ?? '—')], ...[['Basic', 'Basic'], ['DA', 'DA'], ['BasicDA', 'Basic + DA'], ['HRA', 'HRA'], ['Edn', 'Edn'], ['Medi', 'Medi'], ['Conv', 'Conv'], ['Wash', 'Wash'], ['Spl', 'Spl'], ['PDA', 'PDA'], ['Gross', 'Gross'], ['PF', pfLbl], ['ESI', 'ESI'], ['Bonus', 'Bonus'], ['CTC', 'Monthly CTC']].map(([k, l]) => [l, curVal(k)])];
    const curPanel = `<div class="sp cur"><h5>Employee Current Salary – ${esc(e.name)} (${esc(e.code)}) <small>Monthly values · FY ${esc(d.fy)}</small></h5><dl>${CUR_ROWS.map(([l, v]) => `<dt>${l}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="ctc3box"><div><span>CTC1 (Annual)</span><b>${curVal('CTC1')}</b></div><div><span>CTC2 (Annual)</span><b>${curVal('CTC2')}</b></div><div><span>CTC3 (Annual)</span><b>${curVal('CTC3')}</b></div></div></div>`;
    const diffTxt = (df) => (df && df.amount !== null ? `${df.amount >= 0 ? '+' : ''}${inr(df.amount)}${df.pct !== null ? ` (${df.pct >= 0 ? '+' : ''}${df.pct.toFixed(2)}%)` : ''}` : null);
    const modPanel = (mod, i) => {
      const m = e.modules[i];
      const head = `<h5>${esc(mod.name)} <small>${modLabel(mod)}</small></h5>`;
      if (!m || m.status !== 'OK') return `<div class="sp m${i + 1}">${head}<div class="sim-note">${m && m.status === 'NOT_CONFIGURED' ? 'Module value not set' : 'Pending: ' + esc(m ? m.note : 'No salary record')}</div></div>`;
      const pv = (k) => { const r = mres(m, k); return r.kind === 'num' ? inr(r.v) + (r.prov ? '<sup class="prov" title="Uses a formula that is not yet HR-approved">P</sup>' : '') + (m.detail.warnings && m.detail.warnings[k] ? '<sup class="prov" title="' + esc(m.detail.warnings[k]) + '">!</sup>' : '') : `<span class="c-rule" title="${esc(r.why)}">${esc(r.st && r.st.state === 'DEPENDENCY' ? r.st.short : r.short)}</span>`; };
      const dv = (k) => { const t = diffTxt(m.detail.diffs[k]); return t ? t : `<span class="c-rule" title="${esc(mres(m, k).why || '')}">${esc(mres(m, k).short || 'Blocked')}</span>`; };
      const rows = [];
      if (mod.increment_type === 'PERCENT') rows.push(['Increment %', m.pct !== null && m.pct !== undefined ? m.pct.toFixed(2) + '%' : '—'], ['Increment Amount', inr(m.increment)]);
      else rows.push(['Increment Amount', inr(mod.increment_value)], ['Equivalent %', m.detail.incrementPctEff === null ? '—' : m.detail.incrementPctEff.toFixed(2) + '%']);
      rows.push(['Revised Basic', pv('Basic')], ['Revised Gross', pv('Gross')], ['Revised CTC1', pv('CTC1')], ['Revised CTC2', pv('CTC2')], ['Revised CTC3', pv('CTC3')],
        ['Increment vs Current', ''], ['CTC1 amount / %', dv('CTC1')], ['CTC2 amount / %', dv('CTC2')], ['CTC3 amount / %', dv('CTC3')]);
      const stt = m.detail.status || {};
      const roots = Object.entries(stt).filter(([k, x]) => x.state !== 'CALCULATED' && x.state !== 'DEPENDENCY' && ['PF', 'ESI', 'Bonus', 'CTC2', 'CTC3', 'Basic', 'Gross'].includes(k)).map(([k, x]) => `${k}: ${x.label}`);
      const chain = stt.CTC1 && stt.CTC1.chain ? stt.CTC1.chain : (stt.CTC && stt.CTC.chain ? stt.CTC.chain : null);
      const why = roots.length || chain ? { roots, chain } : null;
      const prov = [...new Set(Object.values(m.detail.unapproved || {}).flat())];
      return `<div class="sp m${i + 1}">${head}<dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>${why ? `<div class="why"><strong>Not calculated yet:</strong><ul>${why.roots.map((x) => '<li>' + esc(x) + '</li>').join('')}${why.chain ? '<li><em>' + esc(why.chain) + '</em></li>' : ''}</ul></div>` : ''}${prov.length ? `<div class="why prov-note"><sup class="prov">P</sup> uses formula(s) not yet HR-approved: ${prov.map(esc).join(', ')}</div>` : ''}</div>`;
    };
    $('simPanels').innerHTML = `<div class="sp-layout">${curPanel}<div class="sp-mods">${d.modules.map(modPanel).join('')}</div></div>`;
    // detailed side-by-side comparison
    const cmpRow = ([k, label, u]) => `<tr><td class="l">${label} ${unitTag(u)}</td><td class="curc">${curVal(k)}</td>${d.modules.map((_, i) => { const r = mres(e.modules[i], k); return r.kind === 'num' ? `<td class="m${i + 1}c">${inr(r.v)}${r.prov ? '<sup class="prov">P</sup>' : ''}</td>` : `<td class="c-pend m${i + 1}c" title="${esc(r.why)}">${esc(r.short)}</td>`; }).join('')}</tr>`;
    $('simCompare').innerHTML = `<h5 class="cmp-h">Detailed salary comparison - ${esc(e.name)}</h5><div class="sim-table-wrap"><table class="sim-grid cmp"><thead><tr><th class="l">Component</th><th class="cur">Current</th>${d.modules.map((m, i) => `<th class="m${i + 1}">${esc(m.name)}</th>`).join('')}</tr></thead><tbody>${COMPONENT_ROWS.map(cmpRow).join('')}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- CTC comparison chart: company total (annual); X = CTC1/CTC2/CTC3, series = Current + modules
  const SER_COL = ['#0076BC', '#2E9E5B', '#F0A860', '#5BB6EA', '#8E6FD1'];
  function renderChart() {
    if (!S.data) return;
    const d = S.data, T = d.totals, n = d.rows.filter((r) => r.hasSalary).length;
    $('simChartSub').textContent = `${n} employees · annual values`;
    if (!n) { $('simChart').innerHTML = '<div class="sim-empty">No employees in this selection.</div>'; return; }
    const val = (c) => (c && c.n === n ? c.total : null);
    const series = [{ label: 'Current', get: (k) => val(T.current[k]), note: 'not available' }, ...T.modules.map((t) => ({ label: t.name, get: (k) => val(t[k]), prov: t.provisional, note: pendInfo(t, 'CTC1').why }))];
    const KEYS = [['CTC1', 'ctc1'], ['CTC2', 'ctc2'], ['CTC3', 'ctc3']];
    const all = series.flatMap((s) => KEYS.map(([, k]) => s.get(k))).filter((v) => v !== null);
    const max = Math.max(...all, 1);
    const W = 640, H = 380, padL = 66, padR = 10, padT = 66, padB = 62;
    const gw = (W - padL - padR) / 3, bw = Math.min(26, (gw - 20) / series.length);
    const y = (v) => H - padB - ((H - padB - padT) * v) / max;
    const short = (v) => { const a = Math.abs(v); return a >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `₹${(v / 1e5).toFixed(2)} L` : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(v); };
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
    $('simChart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="sim-svg" role="img" aria-label="Company total CTC comparison">
      ${ticks.map((t) => `<line x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}" stroke="#E1ECF4"/><text x="${padL - 6}" y="${y(t) + 4}" text-anchor="end" class="bar-l">${short(t)}</text>`).join('')}
      ${KEYS.map(([label, k], gi) => {
        const x0 = padL + gi * gw, bx0 = x0 + (gw - series.length * (bw + 3)) / 2;
        const bars = series.map((s, si) => {
          const v = s.get(k), bx = bx0 + si * (bw + 3);
          if (v === null) return `<text x="${bx + bw / 2 + 4}" y="${H - padB - 6}" text-anchor="start" class="bar-p" transform="rotate(-90 ${bx + bw / 2 + 4} ${H - padB - 6})"><title>${esc(s.label)} ${label}: ${esc(s.note)}</title>Pending</text>`;
          return `<rect x="${bx}" y="${y(v)}" width="${bw}" height="${H - padB - y(v)}" rx="3" fill="${SER_COL[si]}"><title>${esc(s.label)} · ${label} (annual): ${inr(v)}${s.prov ? ' (uses a formula not yet HR-approved)' : ''}</title></rect><text x="${bx + bw / 2 + 4}" y="${y(v) - 5}" class="bar-v" transform="rotate(-90 ${bx + bw / 2 + 4} ${y(v) - 5})">${short(v)}${s.prov ? '<tspan class="prov">P</tspan>' : ''}</text>`;
        }).join('');
        return `<g>${bars}<text x="${x0 + gw / 2}" y="${H - padB + 18}" text-anchor="middle" class="bar-g">${label} (Annual)</text></g>`;
      }).join('')}
      <g transform="translate(${padL},${H - 14})">${series.map((s, i) => `<rect x="${i * 96}" y="-9" width="11" height="11" rx="2" fill="${SER_COL[i]}"/><text x="${i * 96 + 16}" y="0" class="bar-l">${esc(s.label)}</text>`).join('')}</g>
    </svg><div class="sim-note">Company totals (annual). A bar shows “Pending” when any employee cannot be calculated (formula not configured) - partial sums are never shown as totals. CTC1, CTC2 and CTC3 are separate structures and are not added together.</div>`;
  }

  // ---------------------------------------------------------------- current salary & readiness (no increments involved)
  async function renderCurTab(useFy) {
    const pane = $('simTabCur');
    try {
      const r = await get('/api/sim/current-salary' + (useFy ? '?fy=' + encodeURIComponent($('simFy').value) : ''));
      const cols = r.componentColumns;
      const money = (v) => (v === null || v === undefined || v === '' ? '<span class="c-pend">—</span>' : esc(new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 }).format(Number(v))));
      const rows = r.employees.map((e) => {
        const rec = e.record;
        return '<tr class="' + (e.ready ? '' : 'warnrow') + '"><td>' + esc(e.empcode) + '</td><td class="l">' + esc(e.name) + '</td><td class="l">' + esc(e.recordFy ?? '—') + (e.recordFy && !e.isLatestRecord ? ' <small>(not latest)</small>' : '') + '</td><td>' + esc(e.grade ?? '—') + '</td>' +
          cols.map((c) => '<td>' + money(rec ? rec[c] : null) + '</td>').join('') + '<td>' + esc(rec && rec.rank !== null ? rec.rank : '—') + '</td><td>' + esc(rec && rec.Active ? rec.Active : '—') + '</td>' +
          '<td class="l vstat ' + (e.excluded ? 'warn' : e.ready ? 'ok' : 'bad') + '">' + (e.excluded ? 'Excluded – data correction required: ' + esc(e.excluded) : e.ready ? 'Ready' : e.missing.map(esc).join('; ')) + '</td></tr>';
      }).join('');
      const gate = r.ready
        ? '<div class="sim-alert ok">All employees have the data needed for simulation.</div>'
        : '<div class="sim-alert warn"><strong>' + (r.total - r.readyCount) + ' of ' + r.total + ' employees are incomplete.</strong> Final model selection and increment order generation are <strong>blocked</strong> until every employee has a grade (Employee Master), an appraisal score (rank) and Basic, Gross and CTC values.</div>';
      pane.innerHTML = gate +
        '<div class="sim-rules"><label>Record shown<select id="curMode"><option value="latest" ' + (useFy ? '' : 'selected') + '>Each employee’s latest record</option><option value="fy" ' + (useFy ? 'selected' : '') + '>Selected financial year (' + esc($('simFy').value || '—') + ')</option></select></label></div>' +
        '<div class="sim-table-wrap"><table class="sim-grid"><thead><tr><th>EmpCode</th><th>EmpName</th><th>Record (Increment_Date)</th><th>Grade (master)</th>' + cols.map((c) => '<th>' + esc(c) + '</th>').join('') + '<th>rank</th><th>Active</th><th>Readiness</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '<div class="sim-note">Current values exactly as imported - “—” means the source cell is blank (not zero). No increment has been calculated on this tab. Essential for simulation: ' + r.essential.map(esc).join(', ') + ', rank and an Employee Master grade.</div>' +
        '<h5>Available components by employee</h5><table class="sim-cfg"><tbody>' + r.employees.map((e) => '<tr><td class="l">' + esc(e.empcode) + ' ' + esc(e.name) + ' (' + esc(e.recordFy ?? '—') + ')</td><td class="l"><strong>Available:</strong> ' + (e.available.map(esc).join(', ') || 'none') + '<br/><strong>Blank:</strong> ' + (e.blank.map(esc).join(', ') || 'none') + '</td></tr>').join('') + '</tbody></table>';
      $('curMode').addEventListener('change', () => renderCurTab($('curMode').value === 'fy'));
    } catch (e) { pane.innerHTML = '<div class="sim-alert err">' + esc(e.message) + '</div>'; }
  }

  // ---------------------------------------------------------------- tabs
  function setTab(t) {
    S.tab = t;
    document.querySelectorAll('.sim-tab[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    ['Emp', 'Cur', 'Fin', 'Cfg', 'Imp'].forEach((k) => { $('simTab' + k).hidden = k.toLowerCase() !== t; });
  }

  // ---------------------------------------------------------------- config tab
  function renderCfgTab() {
    const m = S.meta;
    const comp = m.components.map((c) => `<option value="${c.key}">${esc(c.label)} (${c.unit.toLowerCase()})</option>`).join('');
    const sel = (opts, val) => opts.map((o) => `<option value="${o}" ${o === val ? 'selected' : ''}>${o}</option>`).join('');
    const OPT = { NOT_CONFIGURED: 'Not configured', COMPONENTS: 'Gross + PF + ESI + Bonus (confirmed)', GROSS_COMPONENTS: 'Recalculate Gross from salary components (confirmed)', DELTA: 'Add the increment (placeholder)', PROPORTIONAL: 'Scale by ratio (placeholder)', PCT_OF_BASIC_DA: '% of Basic + DA', PCT_OF_BASIC: '% of Basic', UNCHANGED: 'Unchanged - hold the imported value (no future formula)', PCT_OF_GROSS: '% of Gross', MONTHLY_X12: 'Monthly CTC × 12 (rounded)', CURRENT_GAP: 'CTC1 + current gap', RATIO_TO_CTC1: 'CTC1 × current ratio' };
    const selL = (opts, val) => opts.map((o) => `<option value="${o}" ${o === val ? 'selected' : ''}>${OPT[o] || o}</option>`).join('');
    const rate = (id, key) => `<input id="${id}" type="number" step="any" min="0" max="100" value="${esc(st[key] ?? '')}" placeholder="%" style="width:80px"/>`;
    const rows = m.modules.map((x) => `<tr data-id="${x.id}">
      <td><input class="cm-name" value="${esc(x.name)}"/></td>
      <td><select class="cm-type">${sel(['PERCENT', 'FIXED'], x.increment_type)}</select></td>
      <td><input class="cm-val" type="number" step="any" min="0" value="${x.increment_value ?? ''}" placeholder="not set"/></td>
      <td><select class="cm-basis">${comp.replace(`value="${x.basis}"`, `value="${x.basis}" selected`)}</select></td>
      <td><select class="cm-mode" title="Only used by percentage modules">${sel(['MATRIX', 'MATRIX_START'], x.percent_mode)}</select></td>
      <td><input class="cm-act" type="checkbox" ${x.is_active ? 'checked' : ''}/></td></tr>`).join('');
    const st = m.settings;
    $('simTabCfg').innerHTML = `
      <p class="sim-note">Administrator settings. Percentage modules take their percentage from the Appraisal Matrix: <strong>MATRIX</strong> uses the matrix as configured; <strong>MATRIX_START</strong> uses the module value as the matrix starting increment. The percentage is applied once. Fixed amounts are added to the chosen basis component.</p>
      <div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Module name</th><th>Increment type</th><th>Increment value (% start / ₹)</th><th>Salary basis</th><th>Percent source</th><th>Active</th></tr></thead><tbody>${rows}</tbody></table></div>
      <h5>Recalculation rules for other components <span class="tag-warn">Pending HR approval</span></h5>
      <div class="sim-rules">
        <label>Proposed Basic (when basis is not Basic)<select id="stBasic">${sel(['NOT_CONFIGURED', 'DELTA', 'PROPORTIONAL'], st.basic_method)}</select></label>
        <label>Proposed Gross<select id="stGross">${selL(['NOT_CONFIGURED', 'GROSS_COMPONENTS', 'DELTA', 'PROPORTIONAL'], st.gross_method)}</select></label>
        <label>Proposed CTC<select id="stCtc">${selL(['NOT_CONFIGURED', 'COMPONENTS', 'DELTA', 'PROPORTIONAL'], st.ctc_method)}</select></label>
        <label>Rounding of increment<select id="stRound">${sel(['NONE', 'RUPEE', 'TEN'], st.rounding)}</select></label>
        <label>Allow approval using TEST employee data<select id="stTest">${sel(['0', '1'], st.allow_test_approval || '0')}</select></label>
      </div>
      <h5>Salary structure formulas (PF, ESI, Bonus, CTC1, CTC2, CTC3) <span class="tag-warn">Pending HR approval</span></h5>
      <div class="sim-rules">
        <label>PF method<select id="stPf">${selL(['NOT_CONFIGURED', 'PCT_OF_BASIC_DA', 'PCT_OF_BASIC'], st.pf_method)}</select></label>
        <label>PF %${rate('stPfRate', 'pf_rate')}</label>
        <label>ESI method<select id="stEsi">${selL(['NOT_CONFIGURED', 'UNCHANGED', 'PCT_OF_GROSS'], st.esi_method)}</select></label>
        <label>ESI %${rate('stEsiRate', 'esi_rate')}</label>
        <label>Bonus method<select id="stBonus">${selL(['NOT_CONFIGURED', 'UNCHANGED', 'PCT_OF_BASIC', 'PCT_OF_BASIC_DA'], st.bonus_method)}</select></label>
        <label>Bonus %${rate('stBonusRate', 'bonus_rate')}</label>
        <label>CTC1 (annual)<select id="stCtc1">${selL(['NOT_CONFIGURED', 'MONTHLY_X12'], st.ctc1_method)}</select></label>
        <label>CTC2 (annual)<select id="stCtc2">${selL(['NOT_CONFIGURED', 'CURRENT_GAP', 'RATIO_TO_CTC1'], st.ctc2_method)}</select></label>
        <label>CTC3 (annual)<select id="stCtc3">${selL(['NOT_CONFIGURED', 'CURRENT_GAP', 'RATIO_TO_CTC1'], st.ctc3_method)}</select></label>
      </div>
      <div class="sim-note"><strong>Confirmed definitions (applied automatically):</strong> Basic + DA; Gross = Basic + DA + HRA + Edn + Medi + Conv + Wash + Spl + PDA; <strong>CTC = Gross + PF + ESI + Bonus</strong>; <strong>CTC1 = Monthly CTC × 12, rounded to the rupee</strong>. <strong>Not confirmed:</strong> PF base/percentage, ESI, Bonus, CTC2, CTC3 - select a method, Save, then approve it under “HR formula approval”. A configured method is used for an employee only if it reproduces that employee's imported value; otherwise the value stays <em>Pending Formula Configuration</em>. CTC2 and CTC3 are never assumed equal to CTC1. Changing a method or percentage withdraws its approval.</div>
      <div id="cfgVerify"></div>
      <div class="sim-note">DELTA = current value + the increment amount. PROPORTIONAL = current value × (proposed basis ÷ current basis). Neither is a company-approved formula; leave NOT_CONFIGURED until HR confirms.</div>
      <div class="sim-note"><strong>CTC-basis increment rule (selected):</strong> For CTC, CTC1, CTC2 and CTC3 basis modules, the increment is converted to a monthly amount and added to Basic. Gross is then recalculated from the confirmed company salary-component formula. Annual CTC-basis increments are divided by 12 before applying to Basic.</div>
      <div class="sim-note"><strong>TEST approval mode</strong> (1 = on): lets Final Model Selection approve models that include clearly identified TEST employees. Approvals are stored as <strong>TEST APPROVED</strong> with a permanent TEST DATA label and are never production approvals. It never relaxes checks for company employees. When off (0), all production validations apply.</div>
      <div class="sim-note"><strong>Save &amp; Recalculate only applies your selection - it is not HR approval.</strong> Changing a calculation method withdraws its earlier HR approval; the formula approval section below records the approval.</div>
      <button class="primary-btn" id="cfgSave" type="button">Save &amp; Recalculate</button> <span id="cfgMsg" class="sim-msg"></span>
      <div id="cfgStatus"></div>
      <div id="cfgFormulas"></div>
      <h5>Rules requiring HR confirmation</h5>
      <table class="sim-cfg"><thead><tr><th>#</th><th>Rule</th><th>Status</th><th>Detail</th></tr></thead><tbody>${m.rulesForHr.map((r) => `<tr><td>${r.id}</td><td class="l">${esc(r.rule)}</td><td class="l">${esc(r.status)}</td><td class="l">${esc(r.detail)}</td></tr>`).join('')}</tbody></table>`;
    $('cfgSave').addEventListener('click', saveCfg);
    loadFormulaVerification();
    loadFormulaApproval(); const wrap = document.createElement('div'); wrap.id = 'cfgTestWrap'; $('simTabCfg').appendChild(wrap); loadTestEditor();
  }
  async function saveCfg() {
    const msg = $('cfgMsg');
    try {
      const modules = [...document.querySelectorAll('.sim-cfg tbody tr[data-id]')].map((tr) => ({
        id: Number(tr.dataset.id), name: tr.querySelector('.cm-name').value, increment_type: tr.querySelector('.cm-type').value,
        increment_value: tr.querySelector('.cm-val').value, basis: tr.querySelector('.cm-basis').value, percent_mode: tr.querySelector('.cm-mode').value, is_active: tr.querySelector('.cm-act').checked ? 1 : 0,
      }));
      await post('/api/sim/modules', { modules });
      await post('/api/sim/settings', { settings: { basic_method: $('stBasic').value, gross_method: $('stGross').value, ctc_method: $('stCtc').value, rounding: $('stRound').value, allow_test_approval: $('stTest').value, pf_method: $('stPf').value, pf_rate: $('stPfRate').value, esi_method: $('stEsi').value, esi_rate: $('stEsiRate').value, bonus_method: $('stBonus').value, bonus_rate: $('stBonusRate').value, ctc1_method: $('stCtc1').value, ctc2_method: $('stCtc2').value, ctc3_method: $('stCtc3').value }, changedBy: ($('userName') ? $('userName').textContent.trim() : 'Administrator') });
      msg.textContent = 'Saved. Recalculated.'; msg.className = 'sim-msg ok';
      S.meta = await get('/api/sim/meta');
      await runSim();
      renderCfgTab();
      setTab('cfg');
    } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; }
  }


  // ---------------------------------------------------------------- TEST employee validation report + explicit TEST value entry
  async function loadTestEditor() {
    const wrap = $('cfgTestWrap'); if (!wrap) return;
    try {
      const d = await get('/api/sim/test-validation');
      const cell = (e, k, label) => e.editable
        ? '<input class="te-in" data-k="' + k + '" value="' + esc(e.values && e.values[k] ? e.values[k] : '') + '" placeholder="TEST ' + label + '" style="width:130px"/>'
        : (e.values && e.values[k] ? esc(e.values[k]) : '<span class="c-pend">Not Available</span>');
      const grade = (e) => e.editable
        ? '<select class="te-in" data-k="grade"><option value="">—</option>' + d.grades.map((g) => '<option ' + (e.values && Number(e.values.grade) === g ? 'selected' : '') + '>' + g.toFixed(1) + '</option>').join('') + '</select>'
        : (e.values && e.values.grade ? esc(e.values.grade) : '<span class="c-pend">Not Available</span>');
      wrap.innerHTML = '<h5>Employee validation report &amp; TEST values</h5>' +
        '<div class="sim-note">Shows what is missing for each employee in the salary dataset. For <strong>TEST employees only</strong> an administrator can enter explicit test values (stored and logged as TEST). Company records cannot be edited here and nothing is invented. <strong>rank</strong> is shown as imported; its meaning as an appraisal score is not confirmed.</div>' +
        '<div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Emp</th><th>Name</th><th>Dataset</th><th>Department</th><th>Dept category</th><th>Qualification</th><th>Cost type</th><th>Grade</th><th>rank (unconfirmed)</th><th>Missing</th><th></th></tr></thead><tbody>' +
        d.employees.map((e) => '<tr data-emp="' + esc(e.empcode) + '"><td class="l">' + esc(e.empcode) + '</td><td class="l">' + esc(e.name) + '</td><td class="l">' + esc(e.dataset) + (e.editable ? ' <span class="tag-warn">TEST</span>' : '') + '</td><td class="l">' + cell(e, 'Dept', 'department') + '</td><td class="l">' + cell(e, 'Dept_category', 'category') + '</td><td class="l">' + cell(e, 'Qualification', 'qualification') + '</td><td class="l">' + cell(e, 'cost_type', 'cost type') + '</td><td class="l">' + grade(e) + '</td><td>' + esc(e.rank ?? '—') + '</td><td class="l vstat ' + (e.complete ? 'ok' : 'bad') + '">' + (e.complete ? 'Complete' : esc(e.missing.join(', '))) + '</td><td class="l">' + (e.editable ? '<button class="secondary-btn btn-sm te-save" type="button">Save TEST values</button>' : '') + '</td></tr>').join('') +
        '</tbody></table></div><span id="teMsg" class="sim-msg"></span>';
      wrap.querySelectorAll('.te-save').forEach((b) => b.addEventListener('click', async () => {
        const tr = b.closest('tr'); const body = { empcode: tr.dataset.emp };
        tr.querySelectorAll('.te-in').forEach((i) => { if (i.value.trim()) body[i.dataset.k] = i.value.trim(); });
        const msg = $('teMsg');
        try { const r = await post('/api/sim/test-employee', body); msg.textContent = 'Saved TEST values for ' + r.empcode + ': ' + r.changed.join(', '); msg.className = 'sim-msg ok'; await loadTestEditor(); $('teMsg').textContent = 'Saved TEST values for ' + r.empcode + ': ' + r.changed.join(', '); $('teMsg').className = 'sim-msg ok'; runSim(); }
        catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; }
      }));
    } catch (e) { wrap.innerHTML = '<div class="sim-alert err">' + esc(e.message) + '</div>'; }
  }



  // ---------------------------------------------------------------- how well each formula reproduces the imported records
  async function loadFormulaVerification() {
    const w = $('cfgVerify'); if (!w) return;
    try {
      const d = await get('/api/sim/formula-verification');
      const cell = (g, i) => (g ? (() => { const x = g.results[i]; return x.tested ? x.matched + ' / ' + x.tested : 'n/a'; })() : 'not available');
      const base = d.activeDataset.results;
      w.innerHTML = '<h5>Formula verification against imported records</h5><div class="sim-note">' + esc(d.note) + ' Active dataset: ' + d.activeDataset.withComponents + ' records with components' + (d.companyReference ? '; company reference (company-data/emp_ctc.csv): ' + d.companyReference.withComponents : '') + '.</div>' +
        '<div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Formula</th><th>Standing</th><th>Active dataset (matches / tested)</th><th>Company records (matches / tested)</th></tr></thead><tbody>' +
        base.map((x, i) => '<tr><td class="l">' + esc(x.formula) + '</td><td class="l"><span class="' + (x.status === 'confirmed' ? 'tag-ok' : x.status === 'configurable' ? 'tag-warn' : 'tag-grey') + '">' + esc(x.status) + '</span></td><td>' + cell(d.activeDataset, i) + '</td><td>' + cell(d.companyReference, i) + '</td></tr>').join('') +
        '</tbody></table></div>';
    } catch (e) { w.innerHTML = '<div class="sim-alert err">' + esc(e.message) + '</div>'; }
  }

  // ---------------------------------------------------------------- HR formula approval workflow
  async function loadFormulaApproval() {
    const wrap = $('cfgFormulas'); if (!wrap) return;
    try {
      const d = await get('/api/sim/formulas');
      const cls = { 'Approved': 'tag-ok', 'Pending HR Approval': 'tag-warn', 'Rejected': 'tag-bad', 'Not configured': 'tag-grey' };
      const fmt = (t) => (t ? esc(String(t).replace('T', ' ').slice(0, 19)) : '—');
      wrap.innerHTML = '<h5>HR formula approval <span class="tag-warn">Production salary approval needs these approved</span></h5>' +
        '<div class="sim-note">' + esc(d.note) + ' Only an active user with an authorised HR role (' + d.approvers.roles.map(esc).join(', ') + ') can approve or reject. TEST approvals are separate and never use unapproved Gross/CTC.</div>' +
        '<div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Component</th><th>Selected method</th><th>Formula description</th><th>Status</th><th>Decided by</th><th>Date &amp; time</th><th>Note</th><th>Action</th></tr></thead><tbody>' +
        d.components.map((c) => '<tr><td class="l"><strong>' + esc(c.label) + '</strong></td><td class="l">' + esc(c.method) + '</td><td class="l">' + esc(c.description) + '</td><td class="l"><span class="' + (cls[c.status] || 'tag-grey') + '">' + esc(c.status) + '</span><div class="stage-note">' + esc(c.stageLabel || '') + (c.decisionNeeded ? ' - ' + esc(c.decisionNeeded) : '') + '</div></td><td class="l">' + (c.decidedBy ? esc(c.decidedBy) + '<br/><small>' + esc(c.decidedRole || '') + '</small>' : '—') + '</td><td class="l">' + fmt(c.decidedAt) + '</td><td class="l">' + esc(c.note || '') + '</td><td class="l">' +
          '<button class="primary-btn btn-sm fml-act" data-c="' + c.component + '" data-a="APPROVE" type="button" ' + (c.status === 'Approved' || c.method === 'NOT_CONFIGURED' ? 'disabled' : '') + '>Approve Formula</button> ' +
          '<button class="secondary-btn btn-sm fml-act" data-c="' + c.component + '" data-a="REJECT" type="button" ' + (c.status === 'Rejected' || c.method === 'NOT_CONFIGURED' ? 'disabled' : '') + '>Reject</button></td></tr>').join('') +
        '</tbody></table></div><div id="fmlForm"></div>' +
        '<h6 style="margin:14px 0 6px">Formula audit history</h6><div class="table-wrap"><table class="sim-cfg"><thead><tr><th>Date &amp; time</th><th>Component</th><th>Event</th><th>From</th><th>To</th><th>By</th><th>Note</th></tr></thead><tbody>' +
        (d.audit.length ? d.audit.map((a) => '<tr><td class="l">' + fmt(a.at) + '</td><td class="l">' + esc(a.component) + '</td><td class="l">' + esc(a.event) + '</td><td class="l">' + esc(a.from_value ?? '') + '</td><td class="l">' + esc(a.to_value ?? '') + '</td><td class="l">' + esc(a.actor ?? '') + '</td><td class="l">' + esc(a.note ?? '') + '</td></tr>').join('') : '<tr><td class="l" colspan="7">No formula changes or decisions recorded yet.</td></tr>') + '</tbody></table></div>';
      wrap.querySelectorAll('.fml-act').forEach((b) => b.addEventListener('click', () => {
        const c = d.components.find((x) => x.component === b.dataset.c); const act = b.dataset.a;
        const f = $('fmlForm');
        if (!d.approvers.users.length) { f.innerHTML = '<div class="sim-alert err">No active user with an authorised HR role exists, so no formula can be approved.</div>'; return; }
        f.innerHTML = '<div class="sim-alert ' + (act === 'APPROVE' ? 'ok' : 'warn') + '"><strong>' + (act === 'APPROVE' ? 'Approve' : 'Reject') + ' formula - ' + esc(c.label) + '</strong><br/>Method: <strong>' + esc(c.method) + '</strong> - ' + esc(c.description) + '</div>' +
          '<div class="sim-rules"><label>Authorised HR approver<select id="fmlApprover">' + d.approvers.users.map((u) => '<option value="' + u.id + '">' + esc(u.full_name) + ' - ' + esc(u.role_name) + '</option>').join('') + '</select></label>' +
          '<label style="min-width:320px">' + (act === 'APPROVE' ? 'Note (optional)' : 'Reason (required)') + '<input id="fmlNote" type="text" style="width:100%" /></label></div>' +
          (act === 'APPROVE' && c.verification && !c.verification.verified ? '<div class="sim-alert warn">This formula reproduces only <strong>' + c.verification.matched + ' of ' + c.verification.tested + '</strong> imported records. It will stay unused for calculation unless you also permit prospective use below.</div><label class="sim-check" style="margin:6px 0"><input type="checkbox" id="fmlProspective" /> Permit this formula for prospective (future) salary simulation although it does not reproduce the historical values. The historical mismatch stays visible as a warning.</label>' : '') +
          (act === 'APPROVE' ? '<label class="sim-check" style="margin:6px 0"><input type="checkbox" id="fmlConfirm" /> I confirm, as an authorised HR approver, that this is the company-approved calculation for ' + esc(c.label) + '. (Date and time are recorded automatically.)</label>' : '') +
          '<button class="primary-btn" id="fmlSubmit" type="button">' + (act === 'APPROVE' ? 'Approve Formula' : 'Reject Formula') + '</button> <button class="secondary-btn" id="fmlCancel" type="button">Cancel</button> <span id="fmlMsg" class="sim-msg"></span>';
        $('fmlCancel').addEventListener('click', () => { f.innerHTML = ''; });
        $('fmlSubmit').addEventListener('click', async () => {
          try {
            await post('/api/sim/formula-approval', { component: c.component, action: act, approverId: $('fmlApprover').value, confirm: act === 'APPROVE' ? $('fmlConfirm').checked : undefined, prospective: act === 'APPROVE' && $('fmlProspective') ? $('fmlProspective').checked : false, note: $('fmlNote').value });
            await loadFormulaApproval(); runSim();
          } catch (e) { $('fmlMsg').textContent = e.message; $('fmlMsg').className = 'sim-msg bad'; }
        });
        f.scrollIntoView({ block: 'nearest' });
      }));
    } catch (e) { wrap.innerHTML = '<div class="sim-alert err">' + esc(e.message) + '</div>'; }
  }

  // ---------------------------------------------------------------- import tab
  function renderImportTab(r) {
    const list = (a) => (a.length ? a.map(esc).join(', ') : 'none');
    $('simTabImp').innerHTML = `
      <p class="sim-note"><strong>.xlsx workbook</strong> (Sheet1 = Salary History, DATE OF PROBATION or DATE OR PROBATION = Employee Master, PROMOTION = Promotion History; sheet names are matched ignoring case and extra spaces): all three sheets are read and previewed before anything is saved, headers are validated against the approved mapping, rows are stored unchanged and re-importing never creates duplicates. <strong>.csv Employee Master file</strong> (columns empcode, NAME, grade, DOP, Qualification, Dept, Dept_category, cost_type): every row is validated and shown in a preview first; nothing is saved until you confirm. Existing employees are never overwritten. Original files are kept in <em>data/imports</em> and never modified.</p>
      <div class="sim-import"><input type="file" id="impFile" accept=".xlsx,.csv" /><button class="primary-btn" id="impGo" type="button">Import / Preview</button><span id="impMsg" class="sim-msg"></span></div>
      <div id="impPreview"></div>
      <h5>Data reconciliation</h5>
      <table class="sim-cfg"><tbody>
        <tr><td class="l">Employee Master records</td><td>${r.masterRecords}</td></tr>
        <tr><td class="l">Salary history records (distinct employees)</td><td>${r.salaryRecords} (${r.salaryEmployees})</td></tr>
        <tr><td class="l">Promotion records (distinct employees)</td><td>${r.promotionRecords} (${r.promotionEmployees})</td></tr>
        <tr><td class="l">Salary employees matched in master</td><td>${r.salaryMatched} of ${r.salaryEmployees}</td></tr>
        <tr><td class="l">Unmatched salary employee codes</td><td class="l">${list(r.salaryUnmatched)}</td></tr>
        <tr><td class="l">Promotion employees matched in master</td><td>${r.promotionMatched} of ${r.promotionEmployees}</td></tr>
        <tr><td class="l">Unmatched promotion employee codes (${r.promotionUnmatched.length})</td><td class="l">${list(r.promotionUnmatched)}</td></tr>
        <tr><td class="l">Master employees with no salary record</td><td>${r.masterWithoutSalary}</td></tr>
      </tbody></table>
      <h5>Validation issues (latest import)</h5>
      <table class="sim-cfg"><tbody>${r.issuesByType.length ? r.issuesByType.map((i) => `<tr><td class="l">${esc(i.issue_type)}</td><td>${i.n}</td></tr>`).join('') : '<tr><td class="l">No issues / nothing imported</td><td></td></tr>'}</tbody></table>`;
    $('impGo').addEventListener('click', async () => {
      const f = $('impFile').files[0], msg = $('impMsg');
      if (!f) { msg.textContent = 'Choose a .xlsx workbook or an Employee Master .csv file first.'; msg.className = 'sim-msg bad'; return; }
      $('impPreview').innerHTML = '';
      try {
        msg.textContent = 'Reading…'; msg.className = 'sim-msg';
        if (/\.csv$/i.test(f.name)) { await masterCsvPreview(f); return; }
        if (!/\.xlsx$/i.test(f.name)) throw new Error('Unsupported file type. Choose a .xlsx workbook or a .csv file.');
        msg.textContent = 'Validating the workbook…';
        const buf = new Uint8Array(await f.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        const b64 = btoa(bin);
        const pv = await post('/api/sim/import', { fileName: f.name, base64: b64, preview: true });
        workbookPreview(f.name, b64, pv);
      } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; }
    });
  }

  // ---- .xlsx workbook: validate -> preview (nothing saved) -> confirm -> save -> refresh every page
  function workbookPreview(fileName, b64, pv) {
    const msg = $('impMsg'), c = pv.counts, mods = [['master', 'Employee Master'], ['salary', 'Salary History'], ['promotion', 'Promotion History']];
    const total = (k) => mods.reduce((a, [r]) => a + (c[r][k] || 0), 0);
    const sheetRows = mods.map(([r, label]) => `<tr><td class="l">${label}</td><td class="l">${esc(pv.sheets[r].sheet)}</td><td>${c[r].read}</td><td><strong>${c[r].added}</strong></td><td>${c[r].skipped}</td><td>${c[r].conflicts}</td><td>${c[r].failed}</td></tr>`).join('');
    const un = pv.fileUnmatched || { salary: [], promotion: [] };
    const dups = (pv.reconciliation.masterDuplicates || []).map((d) => d.empcode + ' (' + d.records + ' records)');
    const masterConf = pv.conflicts.filter((x) => x.role === 'master');
    const otherConf = pv.conflicts.filter((x) => x.role !== 'master');
    const confRows = masterConf.map((x) => `<tr><td class="l">Employee Master</td><td>${x.row}</td><td>${esc(x.empcode)}</td><td class="l">${esc(x.detail)}</td><td><label><input type="checkbox" class="impUpd" value="${esc(x.empcode)}" /> replace stored details with the workbook values</label></td></tr>`).join('')
      + otherConf.slice(0, 200).map((x) => `<tr><td class="l">${esc(x.module)}</td><td>${x.row}</td><td>${esc(x.empcode)}</td><td class="l">${esc(x.detail)}</td><td class="l c-pend">historical record preserved (never overwritten)</td></tr>`).join('');
    const failRows = pv.failures.map((x) => `<tr class="warnrow"><td class="l">${esc(x.module)}</td><td>${x.row}</td><td>${esc(x.empcode)}</td><td class="l c-bad">${esc(x.detail)}</td></tr>`).join('');
    const nothing = total('added') === 0;
    $('impPreview').innerHTML = `<h5>Preview - ${esc(fileName)} (workbook) <span class="tag-warn">nothing saved yet</span></h5>
      <div class="sim-alert ${total('failed') ? 'warn' : 'ok'}">All three sheets were recognised. <strong>${total('added')} record(s) will be added</strong>, ${total('skipped')} are duplicates of stored records (skipped), ${total('conflicts')} clash with a stored record (stored one kept), ${total('failed')} failed validation.</div>
      <div class="table-wrap sim-table-wrap"><table class="sim-grid"><thead><tr><th class="l">Dataset</th><th class="l">Sheet in file</th><th>Rows read</th><th>To add</th><th>Duplicates skipped</th><th>Conflicts (kept)</th><th>Failed</th></tr></thead><tbody>${sheetRows}</tbody></table></div>
      <h5>Employee matching (by employee code)</h5>
      <table class="sim-cfg"><tbody>
        <tr><td class="l">Salary History employee codes not in Employee Master</td><td class="l">${un.salary.length ? esc(un.salary.join(', ')) : 'none'}</td></tr>
        <tr><td class="l">Promotion History employee codes not in Employee Master</td><td class="l">${un.promotion.length ? esc(un.promotion.join(', ')) : 'none'}</td></tr>
        <tr><td class="l">Employee codes that appear more than once in Employee Master</td><td class="l">${dups.length ? esc(dups.join(', ')) : 'none'}</td></tr>
      </tbody></table>
      ${un.salary.length || un.promotion.length ? '<div class="sim-note">Unmatched records are kept (never discarded) and no employee is created automatically. To resolve them, import their Employee Master details (.csv with empcode, NAME, grade, DOP, Qualification, Dept, Dept_category, cost_type, or the workbook sheet).</div>' : ''}
      ${confRows ? `<h5>Records that clash with stored data</h5><div class="table-wrap sim-table-wrap"><table class="sim-grid"><thead><tr><th class="l">Dataset</th><th>Row</th><th>Code</th><th class="l">What differs</th><th class="l">Action</th></tr></thead><tbody>${confRows}</tbody></table></div><div class="sim-note">Stored records are never overwritten by default. Tick an Employee Master row only if the workbook is the correct version; the old values are written to the import log. Salary and promotion history are never overwritten.</div>` : ''}
      ${failRows ? `<h5>Failed rows</h5><div class="table-wrap sim-table-wrap"><table class="sim-grid"><thead><tr><th class="l">Dataset</th><th>Row</th><th>Code</th><th class="l">Reason</th></tr></thead><tbody>${failRows}</tbody></table></div>` : ''}
      <div class="sim-import" style="margin-top:10px"><button class="primary-btn" id="impConfirm" type="button">${nothing ? 'Confirm (nothing new to add)' : 'Confirm &amp; import ' + total('added') + ' record(s)'}</button><button class="secondary-btn" id="impCancel" type="button">Cancel</button></div>`;
    msg.textContent = 'Review the preview, then confirm.'; msg.className = 'sim-msg';
    $('impCancel').addEventListener('click', () => { $('impPreview').innerHTML = ''; msg.textContent = 'Import cancelled - nothing was saved.'; msg.className = 'sim-msg'; });
    $('impConfirm').addEventListener('click', async () => {
      $('impConfirm').disabled = true; msg.textContent = 'Saving…'; msg.className = 'sim-msg';
      try {
        const upd = [...document.querySelectorAll('.impUpd:checked')].map((x) => x.value);
        const res = await post('/api/sim/import', { fileName, base64: b64, updateMaster: upd });
        const k = res.counts, sum = (key) => mods.reduce((a, [r]) => a + (k[r][key] || 0), 0);
        await loadSimPage();
        for (const fn of ['loadEmployees', 'loadSalaryHistoryPage', 'loadPromotionHistory']) { if (typeof window[fn] === 'function') { try { await window[fn](); } catch (e) { /* page refreshes when opened */ } } }
        setTab('imp');
        $('impPreview').innerHTML = `<h5>Import complete - ${esc(fileName)}</h5><div class="table-wrap sim-table-wrap"><table class="sim-grid"><thead><tr><th class="l">Dataset</th><th>Imported</th><th>Duplicates skipped</th><th>Conflicts kept</th><th>Updated</th><th>Failed</th></tr></thead><tbody>${mods.map(([r, label]) => `<tr><td class="l">${label}</td><td><strong>${k[r].added}</strong></td><td>${k[r].skipped}</td><td>${k[r].conflicts}</td><td>${k[r].updated || 0}</td><td>${k[r].failed}</td></tr>`).join('')}</tbody></table></div><div class="sim-note">Saved as import batch #${res.batchId} and written to the audit log. Employee Master, Salary History, Promotion History and the Salary Simulation have been refreshed.</div>`;
        $('impMsg').textContent = `Imported ${sum('added')} record(s); ${sum('skipped')} duplicate(s) skipped; ${sum('conflicts')} conflict(s) kept; ${sum('failed')} failed.`; $('impMsg').className = 'sim-msg ok';
      } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; $('impConfirm').disabled = false; }
    });
  }

  // ---- Employee Master CSV: validate -> preview -> confirm -> save
  async function masterCsvPreview(f) {
    const msg = $('impMsg');
    const text = await f.text();
    const head = (text.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '').split(',').map((h) => h.trim());
    if (head[0] === 'EmpCode' && head.length > 20) throw new Error('This looks like a Salary History CSV (34 columns), not an Employee Master file. Employee Master columns: empcode, NAME, grade, DOP, Qualification, Dept, Dept_category, cost_type.');
    const a = await post('/api/sim/import-master-csv', { fileName: f.name, text });
    const c = a.counts, canSave = c.new > 0;
    const chip = { new: '<span class="tag-ok">New</span>', identical: '<span class="tag-grey">Already in master</span>', conflict: '<span class="tag-warn">Exists - kept</span>', invalid: '<span class="tag-bad">Error</span>' };
    const rows = a.rows.map((r) => `<tr class="${r.status === 'invalid' ? 'warnrow' : ''}"><td>${r.line}</td><td>${esc(r.empcode)}</td><td class="l">${esc(r.NAME)}</td><td>${esc(r.grade)}</td><td>${r.dopIso ? esc(r.dopIso) : esc(r.DOP)}</td><td class="l">${esc(r.Qualification)}</td><td class="l">${esc(r.Dept)}</td><td class="l">${esc(r.Dept_category)}</td><td class="l">${esc(r.cost_type)}</td><td>${chip[r.status]}</td><td class="l">${r.errors.map((e) => '<div class="c-bad">' + esc(e) + '</div>').join('')}${r.warnings.map((w) => '<div class="c-pend">' + esc(w) + '</div>').join('')}</td></tr>`).join('');
    $('impPreview').innerHTML = `<h5>Preview - ${esc(a.fileName)} (Employee Master CSV)</h5>
      <div class="sim-alert ${c.invalid ? 'warn' : 'ok'}">${a.total} row(s): <strong>${c.new} new</strong>, ${c.identical} already in the master (identical, skipped), ${c.conflict} exist with different values (existing record kept), <strong>${c.invalid} with errors</strong> (skipped). Nothing has been saved yet.</div>
      <div class="table-wrap sim-table-wrap"><table class="sim-grid"><thead><tr><th>Row</th><th>empcode</th><th>NAME</th><th>grade</th><th>DOP</th><th>Qualification</th><th>Dept</th><th>Dept_category</th><th>cost_type</th><th>Status</th><th>Validation</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="sim-import" style="margin-top:10px"><button class="primary-btn" id="impConfirm" type="button" ${canSave ? '' : 'disabled'}>Confirm &amp; import ${c.new} new employee(s)</button><button class="secondary-btn" id="impCancel" type="button">Cancel</button></div>`;
    msg.textContent = canSave ? 'Review the preview, then confirm.' : 'No new valid rows to import.'; msg.className = 'sim-msg' + (canSave ? '' : ' bad');
    $('impCancel').addEventListener('click', () => { $('impPreview').innerHTML = ''; msg.textContent = 'Import cancelled - nothing was saved.'; msg.className = 'sim-msg'; });
    $('impConfirm').addEventListener('click', async () => {
      $('impConfirm').disabled = true; msg.textContent = 'Saving…'; msg.className = 'sim-msg';
      try {
        const res = await post('/api/sim/import-master-csv', { fileName: f.name, text, confirm: true });
        const done = `Employee Master CSV imported: ${res.counts.added} new employee(s) saved (${res.added.join(', ')}); ${res.counts.identical} identical skipped, ${res.counts.conflict} existing kept, ${res.counts.invalid} rejected.`;
        await loadSimPage();
        if (typeof window.loadEmployees === 'function') { try { await window.loadEmployees(); } catch (e) { /* page refreshes when opened */ } }
        setTab('imp');
        $('impMsg').textContent = done; $('impMsg').className = 'sim-msg ok';
      } catch (e) { msg.textContent = e.message; msg.className = 'sim-msg bad'; $('impConfirm').disabled = false; }
    });
  }

  // ---------------------------------------------------------------- bindings
  function bind() {
    ['simFy', 'simDept', 'simCost', 'simAll'].forEach((id) => $(id).addEventListener('change', runSim));
    $('simGrade').addEventListener('change', () => { S.page = 1; renderTable(); });
    let t;
    $('simQ').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.page = 1; renderTable(); }, 200); });
    $('simRun').addEventListener('click', runSim);
    $('simXlsx').addEventListener('click', () => { window.location.href = '/api/sim/export.xlsx?' + qs(); });
    $('simPdf').addEventListener('click', () => window.open('/api/sim/report?' + qs(), '_blank'));
    document.querySelectorAll('.sim-tab[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  }
})();
