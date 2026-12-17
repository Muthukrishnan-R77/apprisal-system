/**
 * Model Creation page: one Model Configuration card (eight fields + Active / Save Configuration / Generate Matrix) and, below it,
 * the selected module's own appraisal matrix (percentage for PERCENT modules, rupees for VALUE modules).
 * Talks only to /api/model-creation/* (see modelcreation.js on the server). Independent of the Dynamic Appraisal Matrix page.
 * "VALUE" in the Increment Type list is the existing FIXED type (rupee amount) - the stored value stays FIXED everywhere else in the application.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MC = { modules: [], basis: [{ key: 'BASIC', label: 'Basic (monthly)' }], cur: null, st: null, pending: new Map(), editing: null, ready: false };
  const keyOf = (label, g) => label + '|' + Number(g).toFixed(1);
  const fmtVal = (v, unit) => (unit === 'FIXED' ? '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : Number(v).toFixed(2) + '%');

  async function api(path, body) {
    const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch(path, opt); const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.data = j; e.status = r.status; throw e; }
    return j;
  }
  // notifications: a small toast that disappears by itself - no permanent space on the page
  let toastTimer = null;
  const msg = (text, bad) => {
    let el = document.getElementById('mcToast');
    if (!text) { if (el) el.hidden = true; return; }
    if (!el) { el = document.createElement('div'); el.id = 'mcToast'; el.className = 'mc-toast'; el.setAttribute('role', 'status'); el.addEventListener('click', () => { el.hidden = true; }); document.body.appendChild(el); }
    el.textContent = text; el.className = 'mc-toast ' + (bad ? 'bad' : 'ok'); el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 7000 : 4000);
  };
  const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

  window.loadModelCreation = async function loadModelCreation() {
    if (!MC.ready) {
      MC.ready = true; bind();
      try { const m = await api('/api/sim/meta'); if (m.components && m.components.length) MC.basis = m.components.map((c) => ({ key: c.key, label: c.label + ' (' + String(c.unit).toLowerCase() + ')' })); } catch { /* keep default basis list */ }
      $('mcBasis').innerHTML = MC.basis.map((b) => `<option value="${esc(b.key)}">${esc(b.label)}</option>`).join('');
    }
    try { await refreshList(); if (MC.cur && MC.cur.id && MC.modules.some((m) => m.id === MC.cur.id)) { if (!MC.cur.dirty) await selectModule(MC.cur.id, true); } else if (!MC.cur || MC.cur.id) { MC.modules[0] ? await selectModule(MC.modules[0].id, true) : await newModule(true); } }
    catch (e) { msg('Could not load modules: ' + e.message, true); }
  };

  /** summary row: always the SAVED configuration of the selected module (never unsaved edits, never hardcoded) */
  function renderSummary() {
    const box = $('mcSummary'), st = MC.st;
    if (!st) { box.innerHTML = `<span class="mc-chip mc-chip-name">New module</span><span class="mc-chip mc-muted">not saved yet</span>`; return; }
    const m = st.module, f = st.form, fx = m.increment_type === 'FIXED';
    const money = (v) => (v === null || v === undefined ? 'not set' : (fx ? '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : Number(v) + '%'));
    const chips = [`<span class="mc-chip mc-chip-name">${esc(m.name)}</span>`, `<span class="mc-chip">${fx ? 'VALUE' : 'PERCENT'} (${esc(money(m.increment_value))})</span>`, `<span class="mc-chip">Highest Grade: ${esc(f.starting_grade ?? 'not set')}</span>`, `<span class="mc-chip">Grade Difference: ${esc(money(f.horizontal_decrement))}</span>`, `<span class="mc-chip">Score Difference: ${esc(money(f.vertical_decrement))}</span>`];
    box.innerHTML = chips.join('');
  }
  // ------------------------------------------------------------------ module list (the selector in the card header)
  /** "Name – PERCENT (12%)" / "Name – VALUE (₹10,000)", always from the saved configuration */
  function optionLabel(m) {
    const v = m.increment_value, fx = m.increment_type === 'FIXED';
    const val = v === null || v === undefined || v === '' ? 'not set' : (fx ? '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : Number(v) + '%');
    return `${m.name} – ${fx ? 'VALUE' : 'PERCENT'} (${val})${m.is_active ? '' : ' – inactive'}${m.needs_regen ? ' ⚠' : ''}`;
  }
  async function refreshList() {
    MC.modules = (await api('/api/model-creation/modules')).modules;
    // only saved modules are options; nothing is hardcoded. An unsaved new module is not an option (a disabled placeholder is shown while it is being filled in)
    const placeholder = !MC.modules.length ? '<option value="" selected disabled>No models created yet</option>' : (MC.cur && !MC.cur.id ? '<option value="" selected disabled>New model (not saved yet)</option>' : '');
    $('mcPick').innerHTML = placeholder + MC.modules.map((m) => `<option value="${m.id}" ${MC.cur && MC.cur.id === m.id ? 'selected' : ''}>${esc(optionLabel(m))}</option>`).join('');
    $('mcDelete').disabled = !(MC.cur && MC.cur.id);
    renderSummary();
  }
  /** unsaved matrix edits or unsaved configuration must not be lost silently */
  function guard() {
    if (MC.pending.size && !window.confirm(`You have ${MC.pending.size} unsaved matrix change(s). Discard them?`)) return false;
    if (MC.cur && MC.cur.dirty && !window.confirm('You have unsaved changes in Model Configuration. Discard them?')) return false;
    return true;
  }
  async function selectModule(id, force) {
    if (!force && !guard()) { $('mcPick').value = MC.cur && MC.cur.id ? MC.cur.id : ''; return; }
    MC.pending.clear(); MC.editing = null; msg('');
    $('mcMatrixWrap').hidden = false; $('mcMatrixOut').innerHTML = '<div class="sim-empty">Loading…</div>';
    try {
      const st = await api('/api/model-creation/matrix?module=' + id);
      MC.st = st; const m = st.module, f = st.form;
      MC.cur = { id: m.id, name: m.name, increment_type: m.increment_type, increment_value: m.increment_value, salary_basis: m.salary_basis, percent_source: m.percent_source, is_active: m.is_active ? 1 : 0, highest_grade: f.starting_grade, h: f.horizontal_decrement, v: f.vertical_decrement, dirty: false };
      await refreshList(); fillForm(); showMatrix(st);
    } catch (e) { $('mcMatrixOut').innerHTML = ''; msg(e.message, true); }
  }
  async function newModule(force) {
    if (!force && !guard()) return;
    MC.pending.clear(); MC.editing = null; msg('');
    let d = { highest_grade: null, horizontal_decrement: null, vertical_decrement: null };
    try { d = await api('/api/model-creation/defaults?type=PERCENT'); } catch { /* blank */ }
    MC.cur = { id: null, name: '', increment_type: 'PERCENT', increment_value: null, salary_basis: MC.basis[0].key, percent_source: 'MATRIX_START', is_active: 1, highest_grade: d.highest_grade, h: d.horizontal_decrement, v: d.vertical_decrement, dirty: true };
    MC.st = null; await refreshList(); fillForm(); renderSummary(); $('mcMatrixWrap').hidden = true; $('mcName').focus();
  }

  // ------------------------------------------------------------------ the card: fields <-> state
  function unitText(t) { return t === 'FIXED' ? '₹' : '%'; }
  function fillForm() {
    const c = MC.cur; if (!c) return;
    $('mcName').value = c.name; $('mcType').value = c.increment_type; $('mcValue').value = c.increment_value ?? ''; $('mcBasis').value = c.salary_basis;
    $('mcGrade').value = c.highest_grade ?? ''; $('mcH').value = c.h ?? ''; $('mcV').value = c.v ?? ''; $('mcActive').value = c.is_active ? '1' : '0';
    updateLabels();
  }
  function updateLabels() {
    const u = unitText(MC.cur.increment_type);
    $('mcLblVal').textContent = `Increment Value (${u})`; $('mcLblH').textContent = `Grade Difference (${u})`; $('mcLblV').textContent = `Score Difference (${u})`;
    $('mcActive').classList.toggle('mc-on', !!MC.cur.is_active);
    $('mcSave').disabled = !MC.cur.dirty;
  }
  function onField(fn) { return () => { fn(); MC.cur.dirty = true; updateLabels(); }; }
  function bind() {
    $('mcName').addEventListener('input', onField(() => { MC.cur.name = $('mcName').value; }));
    $('mcType').addEventListener('change', onField(() => { MC.cur.increment_type = $('mcType').value; }));
    $('mcValue').addEventListener('input', onField(() => { MC.cur.increment_value = numOrNull($('mcValue').value); }));
    $('mcBasis').addEventListener('change', onField(() => { MC.cur.salary_basis = $('mcBasis').value; }));
    $('mcGrade').addEventListener('input', onField(() => { MC.cur.highest_grade = numOrNull($('mcGrade').value); }));
    $('mcH').addEventListener('input', onField(() => { MC.cur.h = numOrNull($('mcH').value); }));
    $('mcV').addEventListener('input', onField(() => { MC.cur.v = numOrNull($('mcV').value); }));
    $('mcActive').addEventListener('change', onField(() => { MC.cur.is_active = Number($('mcActive').value); }));
    $('mcPick').addEventListener('change', () => { const id = Number($('mcPick').value); if (id) selectModule(id); });
    $('mcAdd').addEventListener('click', () => newModule());
    $('mcDelete').addEventListener('click', deleteModule);
    $('mcSave').addEventListener('click', () => saveConfig());
    $('mcGenerate').addEventListener('click', generate);
    $('mcSaveCells').addEventListener('click', saveCells);
    $('mcDiscard').addEventListener('click', () => { MC.pending.clear(); MC.editing = null; renderMatrix(); msg('Unsaved matrix changes discarded.'); });
  }

  // ------------------------------------------------------------------ save / delete
  /** saves the whole card (module fields + Highest Grade + Grade Difference + Score Difference). Returns the module id, or null when validation failed. */
  async function saveConfig(quiet) {
    const c = MC.cur;
    const body = { name: c.name, increment_type: c.increment_type, increment_value: c.increment_value, salary_basis: c.salary_basis, percent_source: c.percent_source, is_active: c.is_active ? 1 : 0, highest_grade: c.highest_grade, horizontal_decrement: c.h, vertical_decrement: c.v };
    try {
      const old = MC.st && c.id ? MC.st.module : null;
      let id = c.id;
      if (!id) id = (await api('/api/model-creation/modules/add', body)).id; else await api('/api/model-creation/modules/update', { id, ...body });
      const changed = old && (old.increment_type !== c.increment_type || old.percent_source !== c.percent_source || Number(old.increment_value ?? NaN) !== Number(c.increment_value ?? NaN));
      if (changed && MC.pending.size && !window.confirm(`Saving changes the configuration; your ${MC.pending.size} unsaved matrix change(s) will be discarded. Continue?`)) { await refreshList(); return id; }
      MC.cur.dirty = false; MC.cur.id = id;
      await selectModule(id, true);
      if (!quiet) msg(`Configuration saved for “${body.name.trim()}”.${MC.st && (MC.st.outOfSync || MC.st.stale) ? ' The saved matrix is out of date - click Generate Matrix to rebuild it.' : ''}`);
      return id;
    } catch (e) { msg(e.message, true); return null; }
  }
  async function deleteModule() {
    const c = MC.cur; if (!c || !c.id) return;
    if (!window.confirm(`Delete module “${c.name}”?\n\nIts configuration, matrix parameters, generated matrix and any manual edits will be permanently removed. Other modules are not affected.`)) return;
    try {
      const r = await api('/api/model-creation/modules/delete', { id: c.id });
      MC.cur = null; MC.st = null; MC.pending.clear(); await refreshList();
      if (MC.modules[0]) await selectModule(MC.modules[0].id, true); else await newModule(true);
      msg(`Module “${r.deleted}” and its matrix were deleted.`);
    } catch (e) { msg(e.message, true); }
  }

  // ------------------------------------------------------------------ the module's matrix (own section below the card)
  function showMatrix(st) {
    MC.st = st; MC.pending.clear(); MC.editing = null;
    const fx = st.unit === 'FIXED';
    $('mcMatrixTitle').textContent = `Appraisal Matrix (Increment ${fx ? '₹' : '%'}) - ${st.module.name}`;
    renderSummary(); renderMatrix();
  }
  // lightweight hover tooltip for Grade Matrix cells (small, light, never dark/oversized)
  let mxTipEl = null;
  function getMxTip() {
    if (!mxTipEl) {
      mxTipEl = document.createElement('div');
      mxTipEl.id = 'mcMxTip';
      mxTipEl.className = 'mc-mx-tip';
      mxTipEl.setAttribute('role', 'tooltip');
      mxTipEl.hidden = true;
      document.body.appendChild(mxTipEl);
    }
    return mxTipEl;
  }
  function hideMxTip() { if (mxTipEl) mxTipEl.hidden = true; }
  function showMxTip(td, ev) {
    const tip = getMxTip();
    const range = td.dataset.label || '';
    const marks = td.dataset.marks || '';
    const grade = td.dataset.grade || '';
    const val = td.dataset.val || '';
    const note = td.dataset.note || '';
    tip.innerHTML = `<span>${esc(range)}${marks ? ' (' + esc(marks) + ')' : ''}</span><span class="mc-tip-sep">·</span><span>Grade ${esc(grade)}</span><span class="mc-tip-sep">·</span><b>${esc(val)}</b>${note ? `<span class="mc-tip-note">${esc(note)}</span>` : ''}`;
    tip.hidden = false;
    const rect = tip.getBoundingClientRect();
    const pad = 12;
    let x = (ev ? ev.clientX : td.getBoundingClientRect().left) + 12;
    let y = (ev ? ev.clientY : td.getBoundingClientRect().top) - rect.height - 10;
    if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, window.innerWidth - rect.width - pad);
    if (y < pad) y = (ev ? ev.clientY : td.getBoundingClientRect().bottom) + 16;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }
  function renderMatrix() {
    hideMxTip();
    const st = MC.st, m = st.matrix, out = $('mcMatrixOut'), fx = st.unit === 'FIXED';
    const n = MC.pending.size;
    $('mcSaveCells').hidden = !n; $('mcDiscard').hidden = !n; $('mcSaveCells').textContent = n ? `Save Changes (${n})` : 'Save Changes';
    $('mcMatrixSub').textContent = m ? `Generated ${String(st.generatedAt || '').slice(0, 16)} · highest grade ${st.params.starting_grade} · start ${fmtVal(st.params.starting_increment, m.unit)} · grade difference ${fmtVal(st.params.horizontal_decrement, m.unit)} · score difference ${fmtVal(st.params.vertical_decrement, m.unit)}${st.editedCount ? ' · ' + st.editedCount + ' manually edited' : ''}` : '';
    const hint = $('mcEditHint');
    if (!m) { hint.hidden = true; out.innerHTML = `<div class="sim-empty">No matrix has been generated for <strong>${esc(st.module.name)}</strong> yet. Set the configuration above and click <strong>Generate Matrix</strong>.</div>`; return; }
    hint.hidden = false;
    if (st.stale) { hint.className = 'mc-stale'; hint.innerHTML = `<strong>This matrix was generated as ${esc(m.unit)} but the module is now ${esc(st.module.increment_type)}.</strong> Click Generate Matrix to rebuild it in ${fx ? 'rupees' : 'percentages'}; cells cannot be edited until then.`; }
    else if (st.outOfSync) { hint.className = 'mc-stale'; hint.innerHTML = `<strong>This matrix starts from ${esc(fmtVal(st.params.starting_increment, m.unit))}, but the module’s Increment Value is now ${esc(fmtVal(st.lockedStart, m.unit))}.</strong> Click Generate Matrix to rebuild it from the module’s value.`; }
    else if (st.paramsDiffer) { hint.className = 'mc-stale'; hint.innerHTML = '<strong>Highest Grade, Grade Difference or Score Difference differ from this saved matrix.</strong> Click Generate Matrix to rebuild it.'; }
    else { hint.className = 'mc-hint'; hint.innerHTML = `Click any cell to change its ${m.unit === 'FIXED' ? 'rupee amount' : 'percentage'}, then click <strong>Save Changes</strong>. Edited cells are highlighted.`; }
    const unit = m.unit;
    const all = m.rows.flatMap((r) => r.cells.filter((v) => v !== null)); const mx = Math.max(0, ...all);
    const head = m.grades.map((g) => `<th><span class="mx-gl">Grade</span>${Number(g).toFixed(1)}</th>`).join('');
    const body = m.rows.map((r) => `<tr><td class="mx-rowh"><strong>${esc(r.label)}</strong><div class="mx-sm">${r.minScore} – ${r.maxScore} marks</div></td>${r.cells.map((v, i) => {
      if (v === null) return '<td class="mx-na" title="Above the highest grade - no value">—</td>';
      const g = m.grades[i], k = keyOf(r.label, g), has = MC.pending.has(k), val = has ? MC.pending.get(k) : v;
      let cls = unit === 'PERCENT' ? (val >= 11 ? 'matrix-cell-high' : val >= 10 ? 'matrix-cell-med' : 'matrix-cell-low') : (mx > 0 && val >= mx * 0.66 ? 'matrix-cell-high' : mx > 0 && val >= mx * 0.33 ? 'matrix-cell-med' : 'matrix-cell-low');
      cls += ' mc-cell'; if (r.edited[i]) cls += ' mc-edited'; if (has) cls += ' mc-pend';
      if (MC.editing === k) return `<td class="${cls} mc-editing" data-k="${esc(k)}"><input id="mcInput" type="number" step="0.01" min="0" value="${esc(val)}" /><button type="button" id="mcOk" title="Apply">✓</button><button type="button" id="mcNo" title="Cancel">✕</button><div class="mc-err" id="mcErr"></div></td>`;
      const note = (r.edited[i] ? 'Edited (was ' + fmtVal(r.gen[i], unit) + ')' : '') + (has ? (r.edited[i] ? ' · ' : '') + 'Unsaved (saved ' + fmtVal(v, unit) + ')' : '');
      const tip = `${r.label} (${r.minScore}–${r.maxScore} marks) · Grade ${Number(g).toFixed(1)} · ${fmtVal(val, unit)}${note ? ' · ' + note : ''}`;
      return `<td class="${cls}" data-label="${esc(r.label)}" data-marks="${r.minScore}–${r.maxScore}" data-grade="${Number(g).toFixed(1)}" data-val="${esc(fmtVal(val, unit))}" data-note="${esc(note)}" aria-label="${esc(tip)}">${fmtVal(val, unit)}</td>`;
    }).join('')}</tr>`).join('');
    out.innerHTML = `<table class="matrix-table mx-table mc-mx"><thead><tr><th class="mx-rowh">Score Range / Grade (${unit === 'FIXED' ? '₹' : '%'})</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
    out.onscroll = hideMxTip;
    out.querySelectorAll('td.mc-cell[data-label]').forEach((td) => {
      td.addEventListener('mouseenter', (ev) => showMxTip(td, ev));
      td.addEventListener('mousemove', (ev) => showMxTip(td, ev));
      td.addEventListener('mouseleave', hideMxTip);
    });
    if (!st.stale) out.querySelectorAll('td[data-label]').forEach((td) => td.addEventListener('click', () => { hideMxTip(); MC.editing = keyOf(td.dataset.label, td.dataset.grade); renderMatrix(); }));
    const inp = $('mcInput');
    if (inp) {
      inp.focus(); inp.select();
      const apply = () => applyCell(MC.editing, inp.value);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } if (e.key === 'Escape') { MC.editing = null; renderMatrix(); } });
      $('mcOk').addEventListener('click', apply); $('mcNo').addEventListener('click', () => { MC.editing = null; renderMatrix(); });
    }
  }
  function applyCell(k, raw) {
    const m = MC.st.matrix, [label, g] = k.split('|'), unit = m.unit;
    const row = m.rows.find((r) => r.label === label), gi = m.grades.findIndex((x) => Math.abs(x - Number(g)) < 1e-9);
    const s = String(raw).trim(), v = Number(s), lim = unit === 'PERCENT' ? 100 : 10000000;
    const bad = s === '' || !Number.isFinite(v) ? 'Enter a number' : (v < 0 || v > lim ? 'Must be between 0 and ' + (unit === 'PERCENT' ? '100' : '1,00,00,000') : (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 ? 'At most 2 decimal places' : ''));
    if (bad) { $('mcErr').textContent = bad; return; }
    if (Math.abs(row.cells[gi] - v) < 1e-9) MC.pending.delete(k); else MC.pending.set(k, v);
    MC.editing = null; renderMatrix();
  }
  async function saveCells() {
    const id = MC.cur && MC.cur.id; if (!id || !MC.pending.size) return;
    const changes = [...MC.pending].map(([k, value]) => { const [range, grade] = k.split('|'); return { range, grade: Number(grade), value }; });
    $('mcSaveCells').disabled = true;
    try { const st = await api('/api/model-creation/matrix/save', { module_id: id, changes }); showMatrix(st); msg(`${changes.length} matrix change(s) saved for “${st.module.name}”.`); }
    catch (e) { msg(e.message, true); }
    finally { $('mcSaveCells').disabled = false; }
  }

  // ------------------------------------------------------------------ Generate Matrix (saves the card first, so the matrix always follows what is shown)
  async function generate() {
    const c = MC.cur; if (!c) return;
    if (MC.pending.size && !window.confirm(`You have ${MC.pending.size} unsaved matrix change(s). Generating a new matrix will discard them. Continue?`)) return;
    const btn = $('mcGenerate'); btn.disabled = true; msg('Generating…');
    try {
      MC.pending.clear();
      let id = c.id;
      if (!id || c.dirty) { id = await saveConfig(true); if (!id) return; }
      const cur = MC.cur;
      const params = { starting_grade: cur.highest_grade, horizontal_decrement: cur.h, vertical_decrement: cur.v }; // Starting Increment is not a field: the module's Increment Value / matrix parameter supplies it on the server
      let st;
      try { st = await api('/api/model-creation/matrix/generate', { module_id: id, params }); }
      catch (e) {
        if (!(e.data && e.data.needsConfirmation)) throw e;
        const n = e.data.editedCount;
        // 1st choice: keep the edited cells (everything else is regenerated); 2nd choice: replace them too; otherwise cancel
        if (window.confirm(`This module's matrix has ${n} manually edited value(s).\n\nOK = regenerate the matrix and KEEP your ${n} edited cell(s).\nCancel = more options.`)) st = await api('/api/model-creation/matrix/generate', { module_id: id, params, keepEdited: true });
        else if (window.confirm(`Replace the ${n} manually edited value(s) with newly generated ones? This cannot be undone.\n\nOK = replace them.\nCancel = leave the matrix unchanged.`)) st = await api('/api/model-creation/matrix/generate', { module_id: id, params, confirmReplace: true });
        else { msg('Regeneration cancelled - your edited values were kept.'); return; }
      }
      await refreshList(); showMatrix(st);
      msg(`Matrix generated and saved for “${st.module.name}”.${st.keptEdited ? ' ' + st.keptEdited + ' manually edited cell(s) were kept.' : ''}`);
    } catch (e) { msg(e.message, true); }
    finally { btn.disabled = false; }
  }
})();
