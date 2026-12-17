/**
 * Employee History & Approval Report - every employee on one continuous page (no per-employee "View Report").
 * Read-only: all values come from /api/history/report (saved Salary Simulation results + actual history records).
 * Missing data is shown as N/A, never filled in.
 */
(function () {
  'use strict';
  const HR = { fy: '', module: '', q: '', dept: '', grade: '', status: '', page: 1, pageSize: 50, data: null, loading: false, seq: 0 };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const NA = '<span class="hr-na" title="No record in the company data">N/A</span>';
  const ROWS = [['Basic Pay', 'basic', 'm'], ['CTC1', 'ctc1', 'm'], ['CTC2', 'ctc2', 'm'], ['CTC3', 'ctc3', 'm'], ['Appraisal Score', 'score', 's'], ['Grade', 'grade', 'g']];
  const STATUS_CLASS = { APPROVED: 'ok', PENDING: 'warn', EXCLUDED: 'bad' };

  function params(extra) {
    const p = new URLSearchParams();
    if (HR.fy) p.set('fy', HR.fy);
    if (HR.module) p.set('module', HR.module);
    if (HR.q) p.set('q', HR.q);
    if (HR.dept) p.set('dept', HR.dept);
    if (HR.grade) p.set('grade', HR.grade);
    if (HR.status) p.set('status', HR.status);
    Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
    return p.toString();
  }

  function setExports() {
    const q = params();
    $('hrExcel').href = '/api/history/export.xlsx?' + q;
    $('hrPdf').href = '/api/history/report.pdf?' + q;
    $('hrTemplate').href = '/api/history/template.xlsx?' + params({});
  }

  function fillSelect(sel, values, current, all) {
    const opts = (all ? [`<option value="">${esc(all)}</option>`] : []).concat(values.map((v) => `<option value="${esc(v.value ?? v)}"${String(v.value ?? v) === String(current) ? ' selected' : ''}${v.disabled ? ' disabled' : ''}>${esc(v.label ?? v)}</option>`));
    sel.innerHTML = opts.join('');
    if (current !== undefined) sel.value = String(current ?? '');
  }

  async function load() {
    const my = ++HR.seq;
    HR.loading = true;
    $('hrList').setAttribute('aria-busy', 'true');
    $('hrInfo').innerHTML = '<span class="hr-muted">Loading report…</span>';
    try {
      const r = await fetch('/api/history/report?' + params({ page: HR.page, pageSize: HR.pageSize }));
      const d = await r.json();
      if (my !== HR.seq) return;
      if (!r.ok) throw new Error(d.error || 'The report could not be loaded.');
      HR.data = d; HR.fy = d.fy; HR.module = d.model ? String(d.model.id) : ''; HR.page = d.pagination.page;
      render();
    } catch (e) {
      if (my !== HR.seq) return;
      $('hrInfo').innerHTML = `<div class="hr-alert bad">${esc(e.message)}</div>`;
      $('hrList').innerHTML = '';
      $('hrPagerTop').innerHTML = $('hrPagerBottom').innerHTML = '';
    } finally {
      if (my === HR.seq) { HR.loading = false; $('hrList').removeAttribute('aria-busy'); }
    }
  }

  function renderFilters(d) {
    fillSelect($('hrFy'), d.financialYears, d.fy);
    fillSelect($('hrModel'), d.models.length ? d.models.map((m) => ({ value: m.id, label: `${m.name}${m.hasRun ? (m.status === 'OUTDATED' ? ' (outdated)' : '') : ' (not calculated)'}`, disabled: !m.hasRun })) : [{ value: '', label: 'No models' }], d.model ? d.model.id : '');
    fillSelect($('hrDept'), d.options.departments, HR.dept, 'All');
    fillSelect($('hrGrade'), d.options.grades, HR.grade, 'All');
    $('hrStatus').value = HR.status;
    if (document.activeElement !== $('hrQ')) $('hrQ').value = HR.q;
  }

  function renderInfo(d) {
    const parts = [];
    if (d.model) {
      parts.push(`<span><b>Proposed ${esc(d.proposedFy)}</b> model ${esc(d.model.label)} · saved ${esc(d.model.calculatedAt)}</span>`);
      if (d.model.status === 'OUTDATED') parts.push(`<div class="hr-alert warn">The saved results of model ${esc(d.model.name)} are outdated: ${esc(d.model.reasons.join(' '))} Recalculate in Appraisal › Simulate Model.</div>`);
    } else parts.push(`<div class="hr-alert warn">No increment model has saved Salary Simulation results for ${esc(d.fy)} – the Proposed column shows N/A. Calculate a model in Appraisal › Simulate Model.</div>`);
    if (d.approval) {
      const same = d.model && Number(d.approval.moduleId) === Number(d.model.id);
      parts.push(`<span><b>Approval on record</b> model ${esc(d.approval.moduleName)}${d.approval.moduleExists ? '' : ' (no longer exists)'} · effective ${esc(d.approval.effectiveDate)} · ${esc(d.approval.approvedBy)}</span>`);
      if (!same) parts.push(`<div class="hr-alert warn">The approval on record (model ${esc(d.approval.moduleName)}) is for a different model than the proposed values shown (${esc(d.model ? d.model.name : 'none')}). "Approved" means the employee is in that approval; the figures shown are not the approved figures.</div>`);
    } else parts.push(`<span><b>Approval on record</b> none for ${esc(d.fy)}</span>`);
    parts.push(`<span class="hr-counts"><b>${d.totals.employees}</b> employees · <span class="hr-badge ok">${d.totals.approved} approved</span> <span class="hr-badge warn">${d.totals.pending} pending</span> <span class="hr-badge bad">${d.totals.excluded} excluded</span></span>`);
    const miss = d.missing.map((m) => `<li><b>${esc(m.item)}</b> <span class="hr-muted">(${esc(m.source)})</span> – ${esc(m.detail)}</li>`).join('');
    const avail = `<table class="hr-avail"><thead><tr><th>Year</th>${d.availability.map((a) => `<th>${esc(a.fy)}</th>`).join('')}</tr></thead><tbody>
      <tr><th>Salary records</th>${d.availability.map((a) => `<td class="${a.salary ? '' : 'z'}">${a.salary}</td>`).join('')}</tr>
      <tr><th>Appraisal scores</th>${d.availability.map((a) => `<td class="${a.score ? '' : 'z'}">${a.score}</td>`).join('')}</tr>
      <tr><th>Grades recorded / carried</th>${d.availability.map((a) => `<td>${a.gradeRecorded} / ${a.gradeCarried}</td>`).join('')}</tr></tbody></table>`;
    $('hrInfo').innerHTML = `<div class="hr-meta">${parts.join('')}</div>
      <details class="hr-missing"><summary>Missing historical data sources (${d.missing.length}) – shown as N/A, never estimated</summary><ul>${miss}</ul>${avail}
      <p class="hr-muted">Grades: <span class="hr-cf">cf</span> = no record for that year; the last earlier promotion-history grade is carried forward. Employee rank is never shown as an appraisal score.</p></details>`;
  }

  function pager(el, d) {
    const p = d.pagination;
    const nums = [];
    for (let i = 1; i <= p.pages; i++) if (i === 1 || i === p.pages || Math.abs(i - p.page) <= 2) nums.push(i); else if (nums[nums.length - 1] !== '…') nums.push('…');
    el.innerHTML = `<span class="hr-showing">Showing ${p.total ? `${p.from}–${p.to}` : '0'} of ${p.total} employees</span>
      <label class="hr-size">Per page <select data-size>${[10, 25, 50, 100].map((n) => `<option${n === p.pageSize ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <nav class="hr-pages" aria-label="Report pages"><button type="button" data-pg="${p.page - 1}" ${p.page <= 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>${nums.map((n) => (n === '…' ? '<span>…</span>' : `<button type="button" data-pg="${n}"${n === p.page ? ' class="on" aria-current="page"' : ''}>${n}</button>`)).join('')}<button type="button" data-pg="${p.page + 1}" ${p.page >= p.pages ? 'disabled' : ''} aria-label="Next page">›</button></nav>`;
  }

  function val(c, k, t, prop) {
    const v = c[k];
    if (v === null || v === undefined || v === '') return `<td class="na">${NA}</td>`;
    if (t === 'm') return `<td class="n${prop ? ' p' : ''}">₹${INR.format(v)}</td>`;
    if (t === 'g' && c.gradeState === 'CARRIED') return `<td class="n" title="${esc(c.gradeNote)}">${esc(v)}<span class="hr-cf">cf</span></td>`;
    if (t === 'g' && prop && c.gradeNote) return `<td class="n p" title="${esc(c.gradeNote)}">${esc(v)}</td>`;
    if (t === 'g' && !prop) return `<td class="n" title="${esc(c.gradeNote)}">${esc(v)}</td>`;
    return `<td class="n${prop ? ' p' : ''}">${esc(v)}</td>`;
  }

  function card(e, d) {
    const prop = e.proposed ? { ...e.proposed } : {};
    const pHead = `Proposed<small>${esc(d.proposedFy)}${d.model ? ' · ' + esc(d.model.name) : ''}</small>`;
    const pTitle = e.proposed ? (e.proposed.status !== 'CALCULATED' ? `${e.proposed.status}${e.proposed.reason ? ': ' + e.proposed.reason : ''}` : 'Saved Salary Simulation result') : e.proposedNote;
    const notes = [e.proposedNote && `Proposed: ${e.proposedNote}`, e.proposed && e.proposed.status !== 'CALCULATED' && `Proposed result status: ${e.proposed.status}${e.proposed.reason ? ' – ' + e.proposed.reason : ''}`, e.gradeNote].filter(Boolean);
    return `<article class="hr-emp" data-code="${esc(e.code)}" aria-label="Employee ${esc(e.code)} ${esc(e.name || '')}">
      <header class="hr-emphead">
        <span><i>ID</i><b>${esc(e.code)}</b></span><span class="nm"><i>Name</i><b>${esc(e.name || 'N/A')}</b></span>
        <span title="${esc(e.dojNote)}"><i>Date of Joining (DOP)</i><b>${e.doj ? esc(e.doj) : 'N/A'}</b></span><span><i>Department</i><b>${esc(e.department || 'N/A')}</b></span>
        <span><i>Designation</i><b class="hr-muted">Not recorded</b></span><span><i>Current Grade</i><b>${esc(e.grade ?? 'N/A')}</b></span>
        <span class="hr-badge ${STATUS_CLASS[e.status]}"${e.exclusion ? ` title="${esc(e.exclusion)}"` : ''}>${esc(e.statusLabel)}</span>
      </header>
      <div class="hr-tablewrap"><table class="hr-table"><thead><tr><th scope="col" class="lbl">Component</th><th scope="col" class="p" title="${esc(pTitle)}">${pHead}</th>${e.years.map((y) => `<th scope="col" class="h">${esc(y.fy)}</th>`).join('')}</tr></thead>
      <tbody>${ROWS.map(([l, k, t]) => `<tr><th scope="row" class="lbl">${l}</th>${val(prop, k, t, true)}${e.years.map((y) => val(y, k, t, false)).join('')}</tr>`).join('')}</tbody></table></div>
      ${notes.length ? `<p class="hr-note">${notes.map(esc).join(' · ')}</p>` : ''}
    </article>`;
  }

  function render() {
    const d = HR.data;
    renderFilters(d); renderInfo(d); setExports();
    pager($('hrPagerTop'), d); pager($('hrPagerBottom'), d);
    $('hrList').innerHTML = d.employees.length ? d.employees.map((e) => card(e, d)).join('') : '<div class="hr-empty">No employees match the filters.</div>';
  }

  function readFilters() {
    HR.q = $('hrQ').value.trim(); HR.dept = $('hrDept').value; HR.grade = $('hrGrade').value; HR.status = $('hrStatus').value;
  }

  let wired = false;
  function wire() {
    if (wired) return; wired = true;
    $('hrFilters').addEventListener('submit', (ev) => { ev.preventDefault(); readFilters(); HR.page = 1; load(); });
    $('hrReset').addEventListener('click', () => { HR.q = HR.dept = HR.grade = HR.status = ''; HR.page = 1; $('hrQ').value = ''; load(); });
    ['hrDept', 'hrGrade', 'hrStatus'].forEach((id) => $(id).addEventListener('change', () => { readFilters(); HR.page = 1; load(); }));
    $('hrFy').addEventListener('change', () => { HR.fy = $('hrFy').value; HR.module = ''; HR.page = 1; load(); });
    $('hrModel').addEventListener('change', () => { HR.module = $('hrModel').value; HR.page = 1; load(); });
    const onPager = (ev) => {
      const b = ev.target.closest('button[data-pg]');
      if (b && !b.disabled) { HR.page = Number(b.dataset.pg); load().then(() => $('hrPagerTop').scrollIntoView({ block: 'nearest' })); }
    };
    const onSize = (ev) => { if (ev.target.matches('select[data-size]')) { HR.pageSize = Number(ev.target.value); HR.page = 1; load(); } };
    ['hrPagerTop', 'hrPagerBottom'].forEach((id) => { $(id).addEventListener('click', onPager); $(id).addEventListener('change', onSize); });
  }

  window.loadHistoryReport = function () { wire(); return load(); };
})();
