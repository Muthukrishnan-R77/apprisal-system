/**
 * Appraisal module: the five-step workflow shared by Upload Appraisal Values, Proposed Model, Simulate Model, Promotion and
 * Final Model Selection & Order Generation (Step 5 = the existing Final Model Selection and Increment Order Generation pages, shown as sub-tabs).
 * - keeps one financial year across the four steps (appraisalFy)
 * - step statuses come only from saved data: stored scores (/api/salary-calc/data-status), the saved model selection
 *   (/api/salary-calc/selection) and the saved simulation run of the selected model (/api/fin-compare/data). Promotion has no status.
 * - Proposed Model: comparison of the models created in Model Creation (read-only) and "Select Model for Simulation",
 *   which saves the model and its current matrix version for the year (configuration and matrix are never changed).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : '₹' + Math.round(Number(v)).toLocaleString('en-IN'));
  const dt = (s) => { if (!s) return '—'; const d = new Date(String(s).replace(' ', 'T') + 'Z'); return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); };
  async function call(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j;
  }
  const savedUser = () => { try { return Number(localStorage.getItem('tvs.fc.user')) || null; } catch { return null; } };
  const go = (page) => { if (typeof navigateTo === 'function') navigateTo(page); };
  const AP = { fy: '', status: {}, seq: 0, pmSeq: 0, years: [] };

  // ------------------------------------------------------------------ one financial year for the whole module
  window.appraisalFy = () => AP.fy || '';
  const FY_IDS = ['suFy', 'apFy', 'scFy', 'fmFy'];
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t && FY_IDS.includes(t.id) && /^\d{4}-\d{2}$/.test(t.value)) { AP.fy = t.value; refreshAppraisalStatus(AP.fy); }
  });
  // buttons that move between steps
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-go]');
    if (b) { e.preventDefault(); go(b.dataset.go); }
  });

  // ------------------------------------------------------------------ step statuses (saved data only; nothing is assumed complete)
  const S = (label, tone, detail) => ({ label, tone, detail: detail || '' });
  async function refreshAppraisalStatus(fy) {
    fy = fy || AP.fy;
    if (!fy) { try { const m = await call('/api/salary-calc/meta'); AP.years = m.financialYears || []; fy = AP.fy = AP.years[0] || ''; } catch { return; } }
    if (!fy) return;
    const seq = ++AP.seq;
    const [ds, sel, fc, cf] = await Promise.all([
      call('/api/salary-calc/data-status?fy=' + encodeURIComponent(fy)).catch(() => null),
      call('/api/salary-calc/selection?fy=' + encodeURIComponent(fy)).catch(() => null),
      call('/api/fin-compare/data?fy=' + encodeURIComponent(fy)).catch(() => null),
      call('/api/fin-compare/confirmations?fy=' + encodeURIComponent(fy)).catch(() => null)]);
    if (seq !== AP.seq) return;
    const st = {};
    if (!ds) st['appraisal-upload'] = S('Unknown', 'muted', 'Score status could not be read');
    else {
      const missing = (ds.needsUpload && ds.needsUpload.scores) || 0;
      st['appraisal-upload'] = !ds.withSalary ? S('No salary data', 'muted', `No salary records for FY ${fy}`)
        : !ds.scoresFromData ? S('Not Started', 'muted', `No appraisal scores stored for FY ${fy}`)
          : missing ? S('Pending', 'warn', `${ds.scoresFromData} of ${ds.withSalary} employees have a score · ${missing} missing`)
            : S('Completed', 'good', `All ${ds.withSalary} employees have a score for FY ${fy}`);
    }
    const cur = sel && sel.current;
    // Step 2 is complete only when the saved selection still describes the model as it is now: the model exists, its matrix is
    // ready and the matrix version saved with the selection is the current one (an edited matrix must be confirmed by selecting again).
    const selIssue = !cur ? null
      : !cur.exists ? `${cur.name} no longer exists in Model Creation – select another model`
        : !cur.ready ? `${cur.name}: ${cur.issue || 'the matrix is not ready'}`
          : cur.matrixChanged ? `${cur.name}: the matrix was edited after the model was selected on ${dt(cur.selected_at)} (selected matrix ${cur.matrix_version}, current matrix ${cur.matrixVersionNow}). Select ${cur.name} again in Proposed Model to confirm the edited matrix`
            : null;
    st['model-creation'] = !cur ? S('Not Started', 'muted', `No model selected for simulation for FY ${fy}`)
      : selIssue ? S('Pending', 'warn', selIssue)
        : S('Completed', 'good', `${cur.name} selected (matrix ${cur.matrix_version})`);
    // Step 3 depends on Step 2: it can only be complete for a valid selection, and only when the saved run is current AND was
    // calculated with the selected matrix version (compared by version, not by timestamps).
    if (!cur) st['salary-simulation'] = S('Not Started', 'muted', 'Select a model in Proposed Model first');
    else if (selIssue) st['salary-simulation'] = S('Pending', 'warn', `Waiting for Step 2 – ${selIssue}`);
    else {
      const m = fc && (fc.modules || []).find((x) => Number(x.id) === Number(cur.module_id));
      const calcAt = m && m.run && m.run.calculatedAt, runMatrix = m && m.run && m.run.matrixVersion;
      st['salary-simulation'] = !m ? S('Pending', 'warn', `${cur.name} is not an active model`)
        : m.status === 'OUTDATED' ? S('Outdated', 'bad', (m.reasons || []).join(' ') || 'The data changed after the last calculation – recalculate')
          : m.status !== 'CURRENT' ? S('Not Started', 'muted', `${cur.name} has not been simulated for FY ${fy}`)
            : runMatrix && cur.matrix_version && runMatrix !== cur.matrix_version ? S('Outdated', 'bad', `The last calculation (${dt(calcAt)}) used matrix ${runMatrix}; the selected matrix is ${cur.matrix_version} – recalculate`)
              : S('Completed', 'good', `${cur.name} simulated on ${dt(calcAt)} with the selected matrix ${cur.matrix_version}`);
    }
    // Step 5 (Final Model Selection & Order Generation) - from the saved final-model confirmation and the approval / increment
    // orders created from it (/api/fin-compare/confirmations). Completed only when the confirmed model is approved and its orders exist.
    const s5 = { fms: null, ord: null };
    if (!cf) { s5.fms = s5.ord = S('Unknown', 'muted', 'The final model status could not be read'); }
    else {
      const act = cf.active, apv = act && act.approval, live = !!apv && (apv.status === 'APPROVED' || apv.status === 'TEST APPROVED');
      s5.fms = !act ? S('Not confirmed', 'muted', `No final model has been confirmed for FY ${fy}`)
        : act.currentStatus === 'MISSING' ? S('Model deleted', 'warn', `${act.module_name} was confirmed on ${dt(act.confirmed_at)} but no longer exists in Model Creation – use Change Final Model to confirm a current model`)
          : act.runChanged && !live ? S('Re-confirm', 'warn', `The Salary Simulation results of ${act.module_name} changed after it was confirmed – revise the final model`)
            : S('Confirmed', 'good', `${act.module_label} confirmed by ${act.confirmed_by} on ${dt(act.confirmed_at)}`);
      s5.ord = !act ? S('Not generated', 'muted', 'Orders are generated when the confirmed final model is approved')
        : !apv ? S('Not generated', 'muted', `${act.module_name} is confirmed but not approved yet – approve it in Final Model Selection to generate the increment orders`)
          : !live ? S(apv.status === 'WITHDRAWN' ? 'Withdrawn' : String(apv.status || 'Not approved'), 'warn', `Approval #${apv.id} is ${apv.status} – its orders are not current`)
            : !apv.orders ? S('No orders', 'warn', `Approval #${apv.id} has no employee orders`)
              : apv.status === 'TEST APPROVED' ? S('Test only', 'warn', `${apv.orders} TEST orders (approval #${apv.id}) – testing only, not a production approval`)
                : S(`${apv.orders} orders`, 'good', `Approval #${apv.id} · effective ${apv.effective_date} · approved by ${apv.approved_by}`);
      const st3 = st['salary-simulation'];
      const other = cur && cur.exists && act && Number(cur.module_id) !== Number(act.module_id) ? ` · Note: the model selected in Step 2 is ${cur.name}` : '';
      st['final-model-selection'] = s5.fms.tone === 'good' && s5.ord.tone === 'good'
        ? S('Completed', 'good', `${act.module_name} confirmed and approved; ${apv.orders} increment orders generated (approval #${apv.id}, effective ${apv.effective_date})${other}`)
        : !act && st3.label !== 'Completed' ? S('Pending', 'warn', `Complete Step 3 first – ${st3.detail}`)
          : !act ? S('Not Started', 'muted', `Confirm the final model for FY ${fy} in Final Model Selection`)
            : S('Pending', 'warn', (s5.fms.tone !== 'good' ? s5.fms.detail : s5.ord.detail) + other);
    }
    if (!st['final-model-selection']) st['final-model-selection'] = S('Unknown', 'muted', 'The final model status could not be read');
    AP.status = { fy, steps: st, selection: cur || null, fc, step5: s5 };
    if (typeof renderSubNav === 'function' && typeof state !== 'undefined' && ['appraisal-upload', 'model-creation', 'module-comparison', 'salary-simulation', 'promotion-history', 'final-model-selection', 'increment-order-generation'].includes(state.selectedSection)) renderSubNav();
    return AP.status;
  }
  window.refreshAppraisalStatus = refreshAppraisalStatus;
  window.appraisalStepStatus = () => (AP.status && AP.status.steps) || {};
  window.appraisalStatusFy = () => (AP.status && AP.status.fy) || '';

  // ------------------------------------------------------------------ Step 5 sub-tabs: the two existing pages, switched in place
  window.renderStep5Tabs = function () {
    const on = typeof state !== 'undefined' ? state.selectedSection : '';
    const t = (AP.status && AP.status.step5) || {}, s5 = AP.status && AP.status.steps && AP.status.steps['final-model-selection'];
    const tabs = [['final-model-selection', 'Final Model Selection', t.fms], ['increment-order-generation', 'Increment Order Generation', t.ord]];
    const html = `<div class="ap-s5tabs" role="tablist" aria-label="Step 5 – Final Model Selection &amp; Order Generation">${tabs.map(([id, label, s], i) => `<button type="button" role="tab" class="ap-s5tab ${id === on ? 'active' : ''}" aria-selected="${id === on}" data-go="${id}"><span class="ap-s5n">${i + 1}</span><span>${esc(label)}</span>${s ? `<span class="ap-pill ${s.tone}" title="${esc(s.detail)}">${esc(s.label)}</span>` : ''}</button>`).join('')}</div>`
      + (s5 && s5.label !== 'Completed' ? `<div class="ap-s5note ${s5.tone}" role="status"><b>Step 5 · ${esc(s5.label)}</b> – ${esc(s5.detail)}</div>` : '');
    document.querySelectorAll('[data-s5tabs]').forEach((el) => { el.innerHTML = html; });
  };
  // confirming or approving in Final Model Selection reloads that page; refresh the step statuses with it
  const fmsLoad = window.loadFinalModelSelection;
  if (typeof fmsLoad === 'function') window.loadFinalModelSelection = async function () { const r = await fmsLoad.apply(this, arguments); refreshAppraisalStatus(); return r; };

  // ------------------------------------------------------------------ Proposed Model: comparison + selection
  const TYPE = { FIXED: 'Fixed Amount', PERCENT: 'Percentage' };
  const fmtVal = (m) => (m.value === null || m.value === undefined ? '—' : m.type === 'PERCENT' ? `${m.value}%` : inr(m.value));
  const STATUS = {
    CURRENT: ['Simulated', 'good', 'Saved simulation results are current'],
    OUTDATED: ['Simulation outdated', 'bad', ''],
    NOT_CALCULATED: ['Ready – not simulated', 'muted', 'The matrix is ready; run it in Simulate Model to see totals'],
    NOT_READY: ['Matrix not ready', 'warn', ''],
  };
  async function loadProposedModel(msgHtml) {
    const seq = ++AP.pmSeq;
    try {
      const meta = await call('/api/salary-calc/meta');
      AP.years = meta.financialYears || [];
      const fy = AP.years.includes(AP.fy) ? AP.fy : (AP.years.includes($('apFy').value) ? $('apFy').value : AP.years[0] || '');
      AP.fy = fy;
      $('apFy').innerHTML = AP.years.map((f) => `<option value="${esc(f)}" ${f === fy ? 'selected' : ''}>${esc(f)}</option>`).join('') || '<option value="">No salary records</option>';
      if (!fy) { $('apCmpRows').innerHTML = '<tr><td colspan="10" class="su-muted">No financial year with salary records was found.</td></tr>'; return; }
      const [fc, sel] = await Promise.all([call('/api/fin-compare/data?fy=' + encodeURIComponent(fy)), call('/api/salary-calc/selection?fy=' + encodeURIComponent(fy))]);
      if (seq !== AP.pmSeq) return;
      const metaById = new Map((meta.modules || []).map((m) => [Number(m.id), m]));
      const cur = sel.current;
      const selId = cur && cur.exists ? Number(cur.module_id) : null;
      const mods = fc.modules || [];
      $('apCmpRows').innerHTML = mods.length ? mods.map((m) => {
        const mm = metaById.get(Number(m.id)) || {};
        const s = STATUS[m.status] || [m.status, 'muted', ''];
        const why = m.status === 'OUTDATED' || m.status === 'NOT_READY' ? (m.reasons || []).join(' ') : s[2];
        const sum = m.status === 'CURRENT' && m.summary ? m.summary : null;
        const isSel = selId === Number(m.id) && !cur.matrixChanged;
        const cost = sum ? `<div class="ap-cost">${[1, 2, 3].map((k) => `<span><small>CTC${k}</small>${esc(inr(sum['ctc' + k].increment))}</span>`).join('')}</div>` : '<span class="su-muted">—</span>';
        const btn = isSel ? '<span class="su-tag good ap-selected">✓ Selected</span>'
          : `<button type="button" class="primary-btn ap-selbtn" data-select="${m.id}" ${m.ready ? '' : 'disabled title="' + esc(m.issue || 'Matrix not ready') + '"'}>Select Model for Simulation</button>`;
        return `<tr class="${isSel ? 'ap-row-sel' : ''}"><td><b>${esc(m.name)}</b></td><td>${esc(m.typeLabel || TYPE[m.type] || m.type)}</td><td class="num">${esc(fmtVal(m))}</td><td>${esc(m.basisLabel || m.basis || '—')}</td>`
          + `<td><code>${esc(mm.matrixVersion || '—')}</code></td><td>${cost}</td>${[1, 2, 3].map((k) => `<td class="num">${sum ? esc(inr(sum['ctc' + k].proposed)) : '<span class="su-muted">—</span>'}</td>`).join('')}`
          + `<td><span class="su-tag ${s[1]}" title="${esc(why)}">${esc(s[0])}</span>${why && s[1] !== 'good' ? `<div class="su-reason">${esc(why)}</div>` : ''}<div class="ap-act">${btn}</div></td></tr>`;
      }).join('') : '<tr><td colspan="10" class="su-muted">No active increment model exists. Create one in Model Configuration below.</td></tr>';
      $('apCmpRows').querySelectorAll('[data-select]').forEach((b) => b.addEventListener('click', () => selectModel(fy, Number(b.dataset.select), mods.find((x) => Number(x.id) === Number(b.dataset.select)))));
      renderSelection(fy, cur, msgHtml);
    } catch (e) { $('apSelCur').innerHTML = `<div class="su-banner err">${esc(e.message)}</div>`; }
  }
  function renderSelection(fy, cur, msgHtml) {
    let html = msgHtml || '';
    if (!cur) html += `<div class="ap-sel none">No increment model has been selected for simulation for FY <b>${esc(fy)}</b> yet. Choose one with <b>Select Model for Simulation</b>.</div>`;
    else {
      const warn = !cur.exists ? 'This model no longer exists in Model Creation – select another model.' : !cur.ready ? `This model is not ready: ${esc(cur.issue)}` : cur.matrixChanged ? `The model's matrix changed after it was selected (now ${esc(cur.matrixVersionNow)}). Select it again to use the new matrix, then recalculate.` : '';
      html += `<div class="ap-sel ${warn ? 'warn' : 'ok'}"><div><span>Selected for simulation · FY ${esc(fy)}</span><b>${esc(cur.name)}</b> <small>Matrix version <code>${esc(cur.matrix_version || '—')}</code> · selected by ${esc(cur.selected_by || '—')} on ${esc(dt(cur.selected_at))}</small>${warn ? `<p>${warn}</p>` : ''}</div>`
        + (cur.exists && cur.ready ? `<button type="button" class="primary-btn" id="apToSim">Continue to Simulate Model →</button>` : '') + '</div>';
    }
    $('apSelCur').innerHTML = html;
    const b = $('apToSim'); if (b) b.addEventListener('click', () => { if (typeof window.openSalarySimulationFor === 'function') window.openSalarySimulationFor(fy, cur.module_id); else go('salary-simulation'); });
  }
  async function selectModel(fy, id, m) {
    const name = m ? m.name : 'this model';
    if (!window.confirm(`Select ${name} for simulation in FY ${fy}?\n\nThe model configuration and matrix are not changed. Saved simulation results calculated before this selection will be shown as outdated until you recalculate.`)) return;
    try {
      await call('/api/salary-calc/selection', { fy, module_id: id, userId: savedUser() });
      await loadProposedModel(`<div class="su-banner ok"><b>${esc(name)}</b> is now the selected model for FY ${esc(fy)}.</div>`);
      refreshAppraisalStatus(fy);
    } catch (e) { $('apSelCur').insertAdjacentHTML('afterbegin', `<div class="su-banner err">${esc(e.message)}</div>`); }
  }
  window.loadProposedModel = loadProposedModel;

  // the comparison changes when a model is saved, generated or deleted in Model Configuration below
  document.addEventListener('click', (e) => {
    const t = e.target.closest && e.target.closest('#mcSave, #mcGenerate, #mcDelete, #mcAdd');
    if (t) setTimeout(() => { loadProposedModel(); refreshAppraisalStatus(); }, 900);
  });
  document.addEventListener('DOMContentLoaded', () => {
    const f = $('apFy'); if (f) f.addEventListener('change', () => { AP.fy = f.value; loadProposedModel(); }); // the status refresh runs from the shared listener above
  });
})();
