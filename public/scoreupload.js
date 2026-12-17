/**
 * Appraisal › Upload Appraisal Values (step 1 of the Appraisal module).
 * The existing Performance Score Upload: same importer (/api/sim/score-upload/* -> sim.importScores, the same validation,
 * duplicate checks, authorised corrections, batch history and audit), the existing Performance Range Configuration panel
 * (moved in while its section is open) and the Score Upload History. Nothing is saved until the user confirms.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dt = (s) => { if (!s) return '—'; const d = new Date(String(s).replace(' ', 'T') + 'Z'); return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); };
  async function call(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j;
  }
  const savedUser = () => { try { return Number(localStorage.getItem('tvs.fc.user')) || null; } catch { return null; } };
  const saveUser = (id) => { try { localStorage.setItem('tvs.fc.user', String(id)); } catch { /* optional */ } };
  const S = { bound: false, file: null, preview: null, payload: null, users: [], correctors: { roles: [], users: [] }, home: null, statSeq: 0 };
  const msg = (html, kind) => { $('suMsg').innerHTML = html ? `<div class="su-banner ${kind || ''}">${html}</div>` : ''; };
  const fyNow = () => $('suFy').value || '';
  const refreshWorkflow = () => { if (typeof window.refreshAppraisalStatus === 'function') window.refreshAppraisalStatus(fyNow()); };

  // ------------------------------------------------------------------ page load
  async function loadScoreUploadPage() {
    bind();
    try {
      const [meta, users, ranges] = await Promise.all([call('/api/salary-calc/meta'), call('/api/sim/score-upload/users'), call('/api/performance-ranges').catch(() => null)]);
      const fys = meta.financialYears || [];
      const apFy = typeof window.appraisalFy === 'function' ? window.appraisalFy() : '';
      const keep = (apFy && fys.includes(apFy) ? apFy : '') || $('suFy').value; // the year chosen in any Appraisal step is kept
      if (keep !== $('suFy').value && S.preview) { resetPreview(); msg(''); }
      $('suFy').innerHTML = fys.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('') || '<option value="">No salary records</option>';
      if (keep && fys.includes(keep)) $('suFy').value = keep;
      S.users = users.users || []; S.correctors = users.correctors || { roles: [], users: [] };
      const curUser = $('suUser').value;
      $('suUser').innerHTML = '<option value="">Select user…</option>' + S.users.map((u) => `<option value="${u.id}">${esc(u.full_name)} – ${esc(u.role_name || '')}</option>`).join('');
      if (curUser && S.users.some((u) => String(u.id) === curUser)) $('suUser').value = curUser;
      else if (savedUser() && S.users.some((u) => u.id === savedUser())) $('suUser').value = String(savedUser());
      const list = ranges && (ranges.ranges || ranges.rows || (Array.isArray(ranges) ? ranges : null));
      // the configured ranges (Appraisal Configuration) as compact badges; the label is shown only when it differs from the range itself
      const rng = (r) => `${r.min_score}–${r.max_score}`, sameAsRange = (r) => String(r.label).replace(/\s/g, '').replace(/[-–]/g, '–') === rng(r);
      $('suRanges').innerHTML = list && list.length ? `<b class="sg-rh">Performance Score Ranges</b><div class="su-chips" title="Uploaded scores are checked against these configured ranges">${list.filter((r) => r.is_active !== 0).map((r) => `<span>${sameAsRange(r) ? esc(rng(r)) : `${esc(r.label)}: ${esc(rng(r))}`}</span>`).join('')}</div>` : '';
      templateLinks(); correctionInfo();
    } catch (e) { msg(esc(e.message), 'err'); }
  }
  async function loadAppraisalUploadPage() {
    await loadScoreUploadPage();
    loadUploadStat();
    if ($('apHistoryBox').open) openHistory();
  }
  function templateLinks() {
    const fy = encodeURIComponent(fyNow());
    $('suTplCsv').href = '/api/sim/score-upload/template?format=csv&fy=' + fy;
    $('suTplXlsx').href = '/api/sim/score-upload/template?format=xlsx&fy=' + fy;
  }
  function correctionInfo() {
    const on = $('suCorrect').checked;
    $('suCorrectBox').hidden = !on;
    const uid = Number($('suUser').value);
    const ok = S.correctors.users.some((u) => u.id === uid);
    $('suCorrectWho').innerHTML = !uid ? 'Select the user making the correction.' : ok ? `<span class="su-ok">✓ ${esc(S.users.find((u) => u.id === uid)?.full_name)} may make corrections.</span>`
      : `<span class="su-bad">The selected user is not in an approver role (${esc(S.correctors.roles.join(', '))}). Corrections are allowed for: ${esc(S.correctors.users.map((u) => u.full_name).join(', ') || 'nobody')}.</span>`;
  }
  function resetPreview() { S.preview = null; S.payload = null; $('suPreviewBox').hidden = true; }

  // stored scores for the year, from the saved data only
  async function loadUploadStat() {
    const fy = fyNow(); const seq = ++S.statSeq; const box = $('apUpStat');
    if (!fy) { box.innerHTML = ''; return; }
    const [ds, hs] = await Promise.all([
      call('/api/salary-calc/data-status?fy=' + encodeURIComponent(fy)).catch(() => null),
      call('/api/sim/score-upload/history?fy=' + encodeURIComponent(fy)).catch(() => null)]);
    if (seq !== S.statSeq) return; // a newer year was selected meanwhile
    const item = (label, value, tone, title) => `<div class="sc-pm-stat ${tone || ''}"${title ? ` title="${esc(title)}"` : ''}><span>${label}</span><b>${value}</b></div>`;
    const parts = [];
    if (ds) {
      const missing = (ds.needsUpload && ds.needsUpload.scores) || 0;
      parts.push(item('Scores stored', `${ds.scoresFromData} / ${ds.withSalary}`, missing ? 'warn' : 'good', 'Employees with a salary record for FY ' + fy + ' that have an appraisal score'));
      parts.push(item('Scores missing', missing, missing ? 'warn' : 'good'));
    } else parts.push(item('Scores', 'unavailable', 'bad'));
    const last = hs && hs.rows && hs.rows[0];
    parts.push(item('Last upload', last ? `${esc(last.batch)} · ${esc(dt(last.uploaded_at))}` : 'None for this year', 'wide', last ? `${last.file_name} by ${last.uploaded_by || '—'} (${last.status})` : ''));
    box.innerHTML = parts.join('');
  }

  // ------------------------------------------------------------------ file -> preview (nothing is saved)
  function readFile(f) {
    return new Promise((resolve, reject) => {
      const rd = new FileReader();
      rd.onerror = () => reject(new Error('The file could not be read'));
      if (/\.(xlsx|xls)$/i.test(f.name)) { rd.onload = () => resolve({ xlsx: String(rd.result).split(',')[1] || '' }); rd.readAsDataURL(f); }
      else { rd.onload = () => resolve({ csv: String(rd.result) }); rd.readAsText(f); }
    });
  }
  function bodyOf() {
    return { ...S.payload, fileName: S.file.name, fy: fyNow(), userId: Number($('suUser').value) || null, update: $('suCorrect').checked, reason: $('suReason').value.trim() };
  }
  async function doPreview() {
    msg(''); resetPreview(); $('suNext').hidden = true;
    const f = $('suFile').files && $('suFile').files[0];
    if (!fyNow()) return msg('Select the financial year.', 'warn');
    if (!f) return msg('Choose the Excel or CSV file with the appraisal scores.', 'warn');
    if (!/\.(csv|xlsx|xls)$/i.test(f.name)) return msg('Only Excel (.xlsx, .xls) or CSV files can be uploaded.', 'err');
    S.file = f;
    try {
      S.payload = await readFile(f);
      const p = await call('/api/sim/score-upload/preview', bodyOf());
      S.preview = p; renderPreview(p);
    } catch (e) { msg(esc(e.message), 'err'); }
  }
  // one employee-wise list: every record of the file with its validation result
  function previewRows(p) {
    const ok = (p.items || []).map((x) => ({ row: x.row, empcode: x.empcode, name: x.name, dept: x.dept, grade: x.grade, score: x.score, kind: x.action === 'UNCHANGED' ? 'unchanged' : 'valid',
      status: x.action === 'UPDATE' ? ['Valid – Correction', 'warn'] : x.action === 'UNCHANGED' ? ['Unchanged', 'muted'] : ['Valid – New', 'good'],
      remark: x.action === 'UPDATE' ? `Stored score ${x.oldScore} will be replaced` : x.action === 'UNCHANGED' ? 'Already stored with the same score – no change' : 'Will be saved' }));
    const bad = (p.rejected || []).map((r) => ({ row: r.row, empcode: r.empcode, name: r.name, dept: r.dept, grade: r.grade, score: r.value === '' ? '(blank)' : r.value, kind: 'rejected',
      status: [r.issue, /Duplicate|Missing|already/i.test(r.issue) ? 'warn' : 'bad'], remark: r.reason }));
    return [...ok, ...bad].sort((a, b) => (Number(a.row) || 0) - (Number(b.row) || 0));
  }
  function renderRows() {
    if (!S.preview) return;
    const f = $('suPrevFilter').value; const all = previewRows(S.preview);
    const rows = f ? all.filter((r) => r.kind === f) : all;
    $('suPrevSub').textContent = `${rows.length} of ${all.length} record(s) shown · preview only, nothing saved yet.`;
    $('suPrevRows').innerHTML = rows.length ? rows.map((r) => `<tr class="ap-k-${r.kind}"><td>${esc(r.row)}</td><td>${esc(r.empcode || '—')}</td><td>${esc(r.name ?? '—')}</td><td>${esc(r.dept ?? '—')}</td><td>${esc(r.grade ?? '—')}</td><td class="num"><b>${esc(r.score ?? '—')}</b></td><td><span class="su-tag ${r.status[1]}">${esc(r.status[0])}</span></td><td class="ap-remark">${esc(r.remark || '')}</td></tr>`).join('')
      : '<tr><td colspan="8" class="su-muted">No record matches this filter.</td></tr>';
  }
  function renderPreview(p) {
    const c = p.counts;
    const card = (label, v, tone, hint) => `<div class="su-card ${tone}"><span>${esc(label)}</span><b>${v}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
    $('suCards').innerHTML = card('Total Records', c.total, '') + card('Valid Records', c.valid, c.valid ? 'good' : '', c.toUpdate ? `${c.toAdd} new · ${c.toUpdate} corrected` : 'ready to save')
      + card('Invalid Records', c.invalid, c.invalid ? 'bad' : '') + card('Duplicate Records', c.duplicate, c.duplicate ? 'warn' : '') + card('Missing Scores', c.missing, c.missing ? 'warn' : '') + card('Unknown Employees', c.unknown, c.unknown ? 'bad' : '');
    const other = [[c.unchanged, 'already stored with the same score (no change)'], [c.alreadyStored, 'already have a different stored score (authorised correction required)'], [c.noSalary, `have no salary record for ${p.fy}`], [c.fyMismatch, `are for a different financial year than ${p.fy}`], [c.incomplete, 'are incomplete (no code or year)']].filter(([n]) => n);
    const warn = (p.warnings || []).length;
    $('suOther').innerHTML = (other.length ? 'Also: ' + other.map(([n, t]) => `<b>${n}</b> record(s) ${esc(t)}`).join('; ') + '. ' : '')
      + (warn ? `<span class="su-warn-txt">${warn} warning(s): ${esc(p.warnings.slice(0, 3).map((w) => `${w.empcode}: ${w.reason}`).join(' | '))}${warn > 3 ? ' …' : ''}</span>` : '')
      + ` <span class="su-muted">Preview only – nothing has been saved.</span>`;
    $('suRejDownload').hidden = !(p.rejected || []).length;
    $('suPrevFilter').value = '';
    renderRows();
    $('suConfirmBar').hidden = !c.valid;
    $('suConfirmText').innerHTML = `<b>${c.valid}</b> valid record(s) will be saved for FY <b>${esc(p.fy)}</b>${c.rejected ? ` · ${c.rejected} rejected record(s) will not be saved` : ''}.`;
    $('suConfirm').textContent = `Confirm Upload (${c.valid} Record${c.valid === 1 ? '' : 's'})`;
    $('suPreviewBox').hidden = false;
    if (!c.valid) msg(c.unchanged && !c.rejected ? 'Every score in the file is already stored – nothing to import.' : 'No record in this file can be imported. See the rejected records below.', c.rejected ? 'warn' : 'ok');
  }
  function downloadRejected() {
    const rows = (S.preview && S.preview.rejected) || [];
    const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + [['Row', 'Employee Code', 'Employee Name', 'Department', 'Grade', 'Financial Year', 'Appraisal Score', 'Issue', 'Rejection Reason'], ...rows.map((r) => [r.row, r.empcode, r.name ?? '', r.dept ?? '', r.grade ?? '', r.financialYear, r.value, r.issue, r.reason])].map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `rejected_scores_${(S.preview && S.preview.fy) || ''}.csv`; document.body.appendChild(a); a.click(); a.remove();
  }

  // ------------------------------------------------------------------ confirmation (the file is validated again by the server)
  async function doConfirm() {
    if (!S.preview || !S.payload) return;
    if (!$('suUser').value) return msg('Select who is uploading the scores (Uploaded By).', 'warn');
    const c = S.preview.counts;
    const text = `Save ${c.valid} appraisal score(s) for FY ${S.preview.fy}?` + (c.toUpdate ? `\n\n${c.toUpdate} stored score(s) will be REPLACED (authorised correction: "${$('suReason').value.trim()}").` : '') + (c.rejected ? `\n\n${c.rejected} rejected record(s) will not be saved.` : '');
    if (!window.confirm(text)) return;
    $('suConfirm').disabled = true;
    try {
      const r = await call('/api/sim/score-upload/confirm', bodyOf());
      saveUser($('suUser').value);
      msg(`<b>${esc(r.batch)}</b> – ${esc(r.status)}: ${r.counts.toAdd} score(s) added, ${r.counts.toUpdate} corrected, ${r.counts.rejected} rejected. Uploaded by ${esc(r.uploadedBy)}.${r.valid !== c.valid ? ` <b>Note:</b> the stored data changed since the preview, so ${r.valid} record(s) were saved.` : ''}`, 'ok');
      const changed = r.counts.toAdd + r.counts.toUpdate;
      resetPreview(); $('suFile').value = ''; $('suCorrect').checked = false; $('suReason').value = ''; correctionInfo();
      $('suNextText').innerHTML = changed ? `Scores saved for FY <b>${esc(r.fy)}</b>. Saved simulation results that used the previous scores are now marked <b>Outdated</b> until they are recalculated.` : `No score changed for FY <b>${esc(r.fy)}</b>.`;
      $('suNext').hidden = false;
      loadUploadStat(); if ($('apHistoryBox').open) loadScoreHistoryPage();
      refreshWorkflow();
    } catch (e) { msg(esc(e.message), 'err'); }
    $('suConfirm').disabled = false;
  }

  // ------------------------------------------------------------------ Score Upload History
  async function loadScoreHistoryPage() {
    bind();
    try {
      const keep = $('suhFy').value;
      const h = await call('/api/sim/score-upload/history' + (keep ? '?fy=' + encodeURIComponent(keep) : ''));
      $('suhFy').innerHTML = '<option value="">All years</option>' + (h.financialYears || []).map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
      $('suhFy').value = (h.financialYears || []).includes(keep) ? keep : '';
      $('suhRows').innerHTML = h.rows.length ? h.rows.map((b) => `<tr><td><b>${esc(b.batch)}</b></td><td>${esc(b.fy ?? '—')}</td><td>${esc(b.file_name)}</td><td>${b.mode === 'CORRECTION' ? '<span class="su-tag warn">Correction</span>' : 'Upload'} <small>${esc(b.file_type || '')}</small></td><td>${b.total_n}</td><td>${b.imported_n}${b.updated_n ? ` <small>(${b.updated_n} corrected)</small>` : ''}</td><td>${b.rejected_n}</td><td>${esc(b.uploaded_by || '—')}</td><td>${esc(dt(b.uploaded_at))}</td>`
        + `<td><span class="su-tag ${/^Imported$/.test(b.status) ? 'good' : /rejection/i.test(b.status) ? 'warn' : 'bad'}">${esc(b.status)}</span></td><td><button type="button" class="secondary-btn su-small" data-batch="${b.id}">View</button></td></tr>`).join('')
        : '<tr><td colspan="11" class="su-muted">No score uploads have been confirmed yet.</td></tr>';
      $('suhRows').querySelectorAll('[data-batch]').forEach((b) => b.addEventListener('click', () => showBatch(b.dataset.batch)));
    } catch (e) { $('suhRows').innerHTML = `<tr><td colspan="11">${esc(e.message)}</td></tr>`; }
  }
  async function showBatch(id) {
    const box = $('suhDetail');
    try {
      const b = await call('/api/sim/score-upload/batch?id=' + encodeURIComponent(id));
      const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const rejCsv = '﻿' + [['Row', 'Employee Code', 'Employee Name', 'Financial Year', 'Appraisal Score', 'Issue', 'Rejection Reason'], ...b.rejected.map((r) => [r.row, r.empcode, r.name ?? '', r.financialYear, r.value, r.issue, r.reason])].map((r) => r.map(cell).join(',')).join('\r\n');
      box.hidden = false;
      box.innerHTML = `<div class="panel-header"><div class="panel-header-left"><h4>${esc(b.batch)} – ${esc(b.file_name)}</h4><span class="panel-sub">FY ${esc(b.fy ?? '—')} · ${esc(b.mode === 'CORRECTION' ? 'Authorised correction' : 'Upload')} by ${esc(b.uploaded_by || '—')} on ${esc(dt(b.uploaded_at))}${b.reason ? ' · Reason: ' + esc(b.reason) : ''}</span></div>`
        + (b.rejected.length ? `<a class="secondary-btn" download="rejected_${esc(b.batch)}.csv" href="data:text/csv;charset=utf-8,${encodeURIComponent(rejCsv)}">Download Rejected Records</a>` : '') + `</div>`
        + `<h5 class="su-sub">Scores saved (${b.changes.length})</h5>` + (b.changes.length ? `<div class="su-tablewrap"><table class="su-table"><thead><tr><th>Employee Code</th><th>Employee Name</th><th>Financial Year</th><th>Previous Score</th><th>New Score</th><th>Action</th></tr></thead><tbody>${b.changes.map((c) => `<tr><td>${esc(c.empcode)}</td><td>${esc(c.name ?? '—')}</td><td>${esc(c.fy)}</td><td>${c.old_score === null ? '—' : esc(c.old_score)}</td><td><b>${esc(c.new_score)}</b></td><td>${c.action === 'UPDATE' ? '<span class="su-tag warn">Correction</span>' : '<span class="su-tag good">New</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="su-muted">No score was saved in this batch.</p>')
        + `<h5 class="su-sub">Rejected records (${b.rejected.length})</h5>` + (b.rejected.length ? `<div class="su-tablewrap"><table class="su-table"><thead><tr><th>Row</th><th>Employee Code</th><th>Employee Name</th><th>Financial Year</th><th>Score in File</th><th>Issue</th><th>Rejection Reason</th></tr></thead><tbody>${b.rejected.map((r) => `<tr><td>${r.row}</td><td>${esc(r.empcode)}</td><td>${esc(r.name ?? '—')}</td><td>${esc(r.financialYear)}</td><td>${esc(r.value === '' ? '(blank)' : r.value)}</td><td>${esc(r.issue)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="su-muted">None.</p>');
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { box.hidden = false; box.innerHTML = `<div class="su-banner err">${esc(e.message)}</div>`; }
  }
  function openHistory() {
    const fy = fyNow();
    if (fy && ![...$('suhFy').options].some((o) => o.value === fy)) $('suhFy').insertAdjacentHTML('beforeend', `<option value="${esc(fy)}">${esc(fy)}</option>`);
    $('suhFy').value = fy; $('suhDetail').hidden = true; loadScoreHistoryPage();
  }

  // ------------------------------------------------------------------ Performance Score Ranges: the existing Appraisal Configuration panel, moved here while open
  function rangesIn() {
    const p = $('rangeConfigPanel'); if (!p || p.parentElement === $('pmRanges')) return;
    if (!S.home) S.home = { parent: p.parentElement, next: p.nextSibling };
    $('pmRanges').appendChild(p);
    if (typeof loadRanges === 'function') loadRanges();
  }
  function pmRangesHome() {
    const p = $('rangeConfigPanel'); if (!p || !S.home || p.parentElement === S.home.parent) return;
    S.home.parent.insertBefore(p, S.home.next && S.home.next.parentElement === S.home.parent ? S.home.next : null);
    if ($('apRangesBox')) $('apRangesBox').open = false;
  }

  function bind() {
    if (S.bound) return; S.bound = true;
    $('suFy').addEventListener('change', () => { templateLinks(); resetPreview(); msg(''); $('suNext').hidden = true; loadUploadStat(); if ($('apHistoryBox').open) openHistory(); refreshWorkflow(); });
    $('suUser').addEventListener('change', () => { correctionInfo(); });
    $('suCorrect').addEventListener('change', () => { correctionInfo(); resetPreview(); });
    $('suFile').addEventListener('change', () => { resetPreview(); msg(''); $('suNext').hidden = true; });
    $('suPreview').addEventListener('click', doPreview);
    $('suConfirm').addEventListener('click', doConfirm);
    $('suCancel').addEventListener('click', () => { resetPreview(); msg('Upload cancelled – nothing was saved.', ''); });
    $('suRejDownload').addEventListener('click', downloadRejected);
    $('suPrevFilter').addEventListener('change', renderRows);
    $('suhFy').addEventListener('change', loadScoreHistoryPage);
    [$('suTplCsv'), $('suTplXlsx')].forEach((a) => a.addEventListener('click', (e) => { if (!fyNow()) { e.preventDefault(); msg('Select the financial year first.', 'warn'); } }));
    $('apRangesBox').addEventListener('toggle', () => { if ($('apRangesBox').open) rangesIn(); else pmRangesHome(); });
    $('apHistoryBox').addEventListener('toggle', () => { if ($('apHistoryBox').open) openHistory(); });
    // a saved range changes every calculation: refresh the workflow status (results become Outdated)
    const rf = $('rangeForm');
    if (rf) rf.addEventListener('submit', () => setTimeout(refreshWorkflow, 600));
  }
  // older links (Performance Management panel) open the matching part of this page
  function openPerformancePanel(tab) {
    if (typeof navigateTo === 'function') navigateTo('appraisal-upload');
    setTimeout(() => {
      if (tab === 'ranges') $('apRangesBox').open = true;
      if (tab === 'history') $('apHistoryBox').open = true;
      const t = tab === 'ranges' ? $('apRangesBox') : tab === 'history' ? $('apHistoryBox') : null;
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 200);
  }
  window.loadAppraisalUploadPage = loadAppraisalUploadPage;
  window.openPerformancePanel = openPerformancePanel;
  window.pmRangesHome = pmRangesHome;
  window.loadScoreUploadPage = loadScoreUploadPage;
  window.loadScoreHistoryPage = loadScoreHistoryPage;
})();
