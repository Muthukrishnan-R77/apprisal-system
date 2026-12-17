/**
 * Dynamic Appraisal Matrix - versioned, editable, approval-controlled (integrated with the existing database and Salary Simulation).
 *
 * Tables (created in the existing database): matrix_versions, matrix_cells, matrix_audit.
 * A version = one financial year's matrix (score ranges x grades -> increment %). Only an APPROVED, active version is used by the simulation.
 * Every edit creates / updates a DRAFT; a draft becomes active only after an authorised approver approves it. Nothing approved is ever edited in place.
 *
 * Identity: the application has no login. The acting user is identified by the id sent in the X-User-Id header (same trust model as the
 * existing HR formula approval); the SERVER checks that user's role in the users table on every write.
 */
module.exports = function createMatrix({ db, run, query, one, writeJson }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS matrix_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, financial_year TEXT NOT NULL, version INTEGER NOT NULL,
      status TEXT NOT NULL, is_active INTEGER DEFAULT 0, params_json TEXT NOT NULL, is_custom INTEGER DEFAULT 0, based_on INTEGER, note TEXT,
      created_by TEXT, created_by_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_by TEXT, updated_by_id INTEGER, updated_at TEXT,
      submitted_by TEXT, submitted_by_id INTEGER, submitted_at TEXT,
      approved_by TEXT, approved_by_id INTEGER, approved_role TEXT, approved_at TEXT, decision_note TEXT
    );
    CREATE TABLE IF NOT EXISTS matrix_cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT, version_id INTEGER NOT NULL, range_label TEXT NOT NULL, min_score REAL NOT NULL, max_score REAL NOT NULL, row_order INTEGER NOT NULL,
      grade REAL NOT NULL, percent REAL NOT NULL, generated_percent REAL NOT NULL, edited INTEGER DEFAULT 0,
      FOREIGN KEY(version_id) REFERENCES matrix_versions(id)
    );
    CREATE TABLE IF NOT EXISTS matrix_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT CURRENT_TIMESTAMP, version_id INTEGER, financial_year TEXT, event TEXT,
      range_label TEXT, grade REAL, previous_value REAL, new_value REAL, user_id INTEGER, user_name TEXT, user_role TEXT,
      approval_status TEXT, approver TEXT, note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_matrix_cells_v ON matrix_cells(version_id);
    CREATE INDEX IF NOT EXISTS idx_matrix_versions_fy ON matrix_versions(financial_year, status);
    CREATE INDEX IF NOT EXISTS idx_matrix_audit_v ON matrix_audit(version_id);
  `);

  const r2 = (v) => Math.round(v * 100) / 100;
  const gKey = (g) => Number(g).toFixed(1);
  const FY_RE = /^\d{4}-\d{2}$/;
  const STATUS_LABEL = { DRAFT: 'Saved draft - not submitted', PENDING_APPROVAL: 'Pending approval', APPROVED: 'Approved', REJECTED: 'Rejected', SUPERSEDED: 'Superseded (kept)', DISCARDED: 'Discarded (kept)' };

  // ------------------------------------------------------------------ roles
  const roleList = (key, dflt) => { let v = dflt; try { const r = one('SELECT value FROM sim_settings WHERE key = ?', [key]); if (r && r.value) v = r.value; } catch { /* settings table not ready */ } return String(v).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean); };
  const hasRole = (u, list) => !!u && list.some((t) => String(u.role_name || '').toLowerCase().includes(t));
  const editorRoles = () => roleList('matrix_editor_roles', 'HR Manager,Administrator');
  const approverRoles = () => roleList('matrix_approver_roles', 'Administrator');
  const canEdit = (u) => hasRole(u, editorRoles());
  const canApprove = (u) => hasRole(u, approverRoles());
  const userOf = (req, body) => {
    const id = Number(req.headers['x-user-id'] || (body && body.userId) || 0);
    return id ? one('SELECT id, full_name, role_name, status FROM users WHERE id = ? AND status = 1', [id]) || null : null;
  };
  class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
  const need = (u, kind) => {
    if (!u) throw new HttpError(401, 'Identify yourself: no active user was supplied (X-User-Id). Matrix changes are recorded against a named user.');
    if (kind === 'edit' && !canEdit(u)) throw new HttpError(403, `Your role (${u.role_name || 'none'}) cannot edit the appraisal matrix. Authorised roles: ${editorRoles().join(', ')}.`);
    if (kind === 'approve' && !canApprove(u)) throw new HttpError(403, `Your role (${u.role_name || 'none'}) cannot approve or reject a matrix. Authorised roles: ${approverRoles().join(', ')}.`);
  };

  // ------------------------------------------------------------------ helpers
  const scaleGrades = () => [...new Set(query('SELECT grade_value FROM grades WHERE is_active = 1').map((g) => Number(g.grade_value)))].sort((a, b) => b - a);
  const scaleRanges = () => query('SELECT label, min_score, max_score FROM performance_ranges WHERE is_active = 1 ORDER BY sequence ASC, id ASC');
  function paramsOk(p) {
    const n = (k) => Number(p[k]);
    const bad = [];
    if (!(n('starting_grade') >= 1 && n('starting_grade') <= 3)) bad.push('Starting top grade must be between 1.0 and 3.0');
    if (!scaleGrades().some((g) => Math.abs(g - n('starting_grade')) < 1e-9)) bad.push('Starting top grade is not in the configured grade scale');
    if (!(n('starting_increment') >= 0 && n('starting_increment') <= 30)) bad.push('Starting increment must be between 0 and 30 %');
    if (!(n('horizontal_decrement') >= 0 && n('horizontal_decrement') <= 3)) bad.push('Horizontal decrement must be between 0 and 3 %');
    if (!(n('vertical_decrement') >= 0 && n('vertical_decrement') <= 3)) bad.push('Vertical decrement must be between 0 and 3 %');
    if (bad.length) throw new HttpError(400, bad.join('; '));
    return { starting_grade: n('starting_grade'), starting_increment: n('starting_increment'), horizontal_decrement: n('horizontal_decrement'), vertical_decrement: n('vertical_decrement') };
  }
  /** the formula: percent = start - gradeStep x horizontal - rangeStep x vertical (never below 0); only grades at or below the starting grade have a cell */
  function generate(params, ranges, grades) {
    const startIdx = grades.findIndex((g) => Math.abs(g - params.starting_grade) < 1e-9);
    const cells = [];
    ranges.forEach((rg, row) => grades.forEach((g, idx) => { const col = idx - startIdx; if (col < 0) return; cells.push({ label: rg.label, min: Number(rg.min_score), max: Number(rg.max_score), row, grade: g, pct: Math.max(0, r2(params.starting_increment - col * params.horizontal_decrement - row * params.vertical_decrement)) }); }));
    return cells;
  }
  const knownFys = () => { let a = []; try { a = query('SELECT DISTINCT "Increment_Date" v FROM src_salary_history').map((x) => x.v); } catch { /* salary table not ready */ } return [...new Set([...a, ...query('SELECT DISTINCT financial_year v FROM matrix_versions').map((x) => x.v)])].filter((x) => FY_RE.test(String(x))).sort().reverse(); };
  const audit = (v, ev, u, extra = {}) => run('INSERT INTO matrix_audit (version_id, financial_year, event, range_label, grade, previous_value, new_value, user_id, user_name, user_role, approval_status, approver, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [v.id, v.financial_year, ev, extra.range ?? null, extra.grade ?? null, extra.prev ?? null, extra.next ?? null, u ? u.id : null, u ? u.full_name : 'System', u ? u.role_name : null, extra.status ?? v.status, extra.approver ?? null, extra.note ?? null]);
  const generalAudit = (u, text) => { try { run("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Update', 'Appraisal matrix', ?)", [u ? u.id : 1, text]); } catch { /* optional */ } };

  function insertVersion({ fy, params, cells, status, user, basedOn, custom, note, active, generatedFrom }) {
    const ver = (one('SELECT COALESCE(MAX(version), 0) m FROM matrix_versions').m || 0) + 1;
    const id = Number(run('INSERT INTO matrix_versions (financial_year, version, status, is_active, params_json, is_custom, based_on, note, created_by, created_by_id, updated_by, updated_by_id, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      [fy, ver, status, active ? 1 : 0, JSON.stringify(params), custom ? 1 : 0, basedOn ?? null, note ?? null, user ? user.full_name : 'System', user ? user.id : null, user ? user.full_name : 'System', user ? user.id : null]).lastInsertRowid);
    cells.forEach((c) => run('INSERT INTO matrix_cells (version_id, range_label, min_score, max_score, row_order, grade, percent, generated_percent, edited) VALUES (?,?,?,?,?,?,?,?,?)', [id, c.label, c.min, c.max, c.row, c.grade, c.pct, c.gen ?? c.pct, c.edited ? 1 : 0]));
    return one('SELECT * FROM matrix_versions WHERE id = ?', [id]);
  }
  /** first run: the matrix that already drives the simulation becomes approved version 1 (nothing changes for existing results) */
  function ensureBaseline() {
    if (one('SELECT 1 x FROM matrix_versions LIMIT 1')) return;
    const cfg = one('SELECT * FROM appraisal_matrix_config WHERE is_active = 1 ORDER BY id DESC LIMIT 1') || { starting_grade: 2.9, starting_increment: 12, horizontal_decrement: 0.5, vertical_decrement: 0.5 };
    const params = { starting_grade: Number(cfg.starting_grade), starting_increment: Number(cfg.starting_increment), horizontal_decrement: Number(cfg.horizontal_decrement), vertical_decrement: Number(cfg.vertical_decrement) };
    const fy = knownFys().slice(-1)[0] || '2025-26';
    db.exec('BEGIN');
    try {
      const v = insertVersion({ fy, params, cells: generate(params, scaleRanges(), scaleGrades()), status: 'APPROVED', user: null, active: true, note: 'Baseline: the matrix that was already active (appraisal_matrix_config #' + (cfg.id || '-') + '). Applies to this financial year and every later year until a newer approved matrix exists.' });
      run("UPDATE matrix_versions SET approved_by = 'System (baseline)', approved_at = CURRENT_TIMESTAMP WHERE id = ?", [v.id]);
      audit(v, 'BASELINE', null, { status: 'APPROVED', note: 'Existing active matrix imported as approved version 1' });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // ------------------------------------------------------------------ the matrix the simulation uses
  const ctxCache = new Map();
  function load(id) {
    const v = one('SELECT * FROM matrix_versions WHERE id = ?', [id]);
    if (!v) return null;
    const cells = query('SELECT * FROM matrix_cells WHERE version_id = ? ORDER BY row_order, grade DESC', [id]);
    const params = JSON.parse(v.params_json);
    const ranges = []; const seen = new Set(); cells.forEach((c) => { if (!seen.has(c.range_label)) { seen.add(c.range_label); ranges.push({ label: c.range_label, min_score: c.min_score, max_score: c.max_score }); } });
    const grades = [...new Set(cells.map((c) => c.grade))].sort((a, b) => b - a);
    return { v, params, ranges, cells, grades };
  }
  /** approved active matrix for a financial year: the newest approved version whose FY <= fy, else the earliest approved one */
  function activeFor(fy) {
    ensureBaseline();
    let v = fy && FY_RE.test(fy) ? one("SELECT id FROM matrix_versions WHERE is_active = 1 AND status = 'APPROVED' AND financial_year <= ? ORDER BY financial_year DESC, version DESC LIMIT 1", [fy]) : null;
    if (!v) v = one("SELECT id FROM matrix_versions WHERE is_active = 1 AND status = 'APPROVED' ORDER BY financial_year ASC, version DESC LIMIT 1");
    if (!v) return null;
    if (!ctxCache.has(v.id)) {
      const m = load(v.id);
      ctxCache.set(v.id, { id: m.v.id, version: m.v.version, financialYear: m.v.financial_year, status: m.v.status, params: m.params, ranges: m.ranges, grades: m.grades, cells: new Map(m.cells.map((c) => [c.range_label + '|' + gKey(c.grade), c.percent])) });
    }
    return ctxCache.get(v.id);
  }

  // ------------------------------------------------------------------ view model
  const summaryOf = (v) => ({ id: v.id, financialYear: v.financial_year, version: v.version, status: v.status, statusLabel: STATUS_LABEL[v.status] || v.status, active: !!v.is_active, custom: !!v.is_custom, basedOn: v.based_on, note: v.note, params: JSON.parse(v.params_json),
    createdBy: v.created_by, createdAt: v.created_at, updatedBy: v.updated_by, updatedAt: v.updated_at, submittedBy: v.submitted_by, submittedAt: v.submitted_at, approvedBy: v.approved_by, approvedRole: v.approved_role, approvedAt: v.approved_at, decisionNote: v.decision_note });
  function matrixView(id, compareId) {
    const m = load(id); if (!m) return null;
    const cmp = compareId ? new Map(query('SELECT range_label, grade, percent FROM matrix_cells WHERE version_id = ?', [compareId]).map((c) => [c.range_label + '|' + gKey(c.grade), c.percent])) : null;
    const rows = m.ranges.map((r) => ({ label: r.label, minScore: r.min_score, maxScore: r.max_score, cells: m.grades.map((g) => {
      const c = m.cells.find((x) => x.range_label === r.label && Math.abs(x.grade - g) < 1e-9);
      if (!c) return null;
      const prev = cmp ? cmp.get(r.label + '|' + gKey(g)) : undefined;
      return { grade: g, percent: c.percent, generated: c.generated_percent, edited: !!c.edited, changedVsApproved: cmp ? prev !== undefined && Math.abs(prev - c.percent) > 1e-9 : false, approvedValue: prev ?? null };
    }) }));
    return { ...summaryOf(m.v), grades: m.grades, rows };
  }
  function stateFor(fy, versionId, user) {
    ensureBaseline();
    const fys = knownFys();
    fy = fy && FY_RE.test(fy) ? fy : (fys[0] || '2025-26');
    const act = activeFor(fy);
    const working = one("SELECT * FROM matrix_versions WHERE financial_year = ? AND status IN ('DRAFT','PENDING_APPROVAL') ORDER BY id DESC LIMIT 1", [fy]);
    const versions = query('SELECT * FROM matrix_versions ORDER BY version DESC LIMIT 200').map(summaryOf); // every version stays available (approved, superseded, rejected, discarded)
    const showId = versionId ? Number(versionId) : (working ? working.id : (act ? act.id : null));
    const approvers = query('SELECT id, full_name, role_name FROM users WHERE status = 1').filter((u) => canApprove(u));
    const editors = query('SELECT id, full_name, role_name FROM users WHERE status = 1').filter((u) => canEdit(u));
    const compare = act && showId && showId !== act.id ? act.id : null;
    return {
      fy, financialYears: [...new Set([fy, ...fys])],
      me: user ? { id: user.id, name: user.full_name, role: user.role_name, canEdit: canEdit(user), canApprove: canApprove(user) } : null,
      users: query('SELECT id, full_name, role_name FROM users WHERE status = 1 ORDER BY id').map((u) => ({ id: u.id, name: u.full_name, role: u.role_name, canEdit: canEdit(u), canApprove: canApprove(u) })),
      permissions: { editRoles: editorRoles(), approveRoles: approverRoles(), editors: editors.map((u) => u.full_name + ' (' + u.role_name + ')'), approvers: approvers.map((u) => u.full_name + ' (' + u.role_name + ')'), approverAvailable: approvers.length > 0, selfApproval: false },
      active: act ? summaryOf(one('SELECT * FROM matrix_versions WHERE id = ?', [act.id])) : null,
      working: working ? summaryOf(working) : null, versions, shownVersionId: showId,
      matrix: showId ? matrixView(showId, compare) : null, comparedWith: compare,
      scale: { grades: scaleGrades(), ranges: scaleRanges().map((r) => r.label) },
      usedBySimulation: act ? { versionId: act.id, version: act.version, financialYear: act.financialYear } : null,
    };
  }

  // ------------------------------------------------------------------ writes
  const workingOf = (fy) => one("SELECT * FROM matrix_versions WHERE financial_year = ? AND status IN ('DRAFT','PENDING_APPROVAL') ORDER BY id DESC LIMIT 1", [fy]);
  function cloneToDraft(fy, user, note) {
    const act = activeFor(fy);
    if (!act) throw new HttpError(409, 'There is no approved matrix to start from - generate one first.');
    const src = load(act.id);
    const cells = src.cells.map((c) => ({ label: c.range_label, min: c.min_score, max: c.max_score, row: c.row_order, grade: c.grade, pct: c.percent, gen: c.generated_percent, edited: c.edited }));
    return insertVersion({ fy, params: src.params, cells, status: 'DRAFT', user, basedOn: act.id, custom: !!src.v.is_custom, note: note || `Draft based on approved version ${src.v.version} (${src.v.financial_year})` });
  }
  function save(body, user) {
    need(user, 'edit');
    const fy = String(body.fy || ''); if (!FY_RE.test(fy)) throw new HttpError(400, 'A valid financial year (for example 2025-26) is required');
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (!changes.length) throw new HttpError(400, 'There are no changes to save');
    let w = workingOf(fy);
    if (w && w.status === 'PENDING_APPROVAL') throw new HttpError(409, 'This financial year\'s matrix is pending approval and cannot be edited. Withdraw the submission first, or wait for the decision.');
    const clean = changes.map((c) => {
      const pct = Number(c.percent);
      if (c.percent === '' || c.percent === null || c.percent === undefined || !Number.isFinite(pct)) throw new HttpError(400, `Percentage for ${c.range} / grade ${c.grade} is not a number`);
      if (pct < 0 || pct > 100) throw new HttpError(400, `Percentage for ${c.range} / grade ${c.grade} must be between 0 and 100`);
      if (Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-6) throw new HttpError(400, `Percentage for ${c.range} / grade ${c.grade} may have at most 2 decimal places`);
      return { range: String(c.range), grade: Number(c.grade), pct };
    });
    db.exec('BEGIN');
    try {
      if (!w) w = cloneToDraft(fy, user);
      let applied = 0;
      for (const c of clean) {
        const cell = one('SELECT * FROM matrix_cells WHERE version_id = ? AND range_label = ? AND ABS(grade - ?) < 0.000001', [w.id, c.range, c.grade]);
        if (!cell) throw new HttpError(400, `The matrix has no cell for ${c.range} / grade ${gKey(c.grade)}`);
        if (Math.abs(cell.percent - c.pct) < 1e-9) continue;
        run('UPDATE matrix_cells SET percent = ?, edited = ? WHERE id = ?', [c.pct, Math.abs(c.pct - cell.generated_percent) > 1e-9 ? 1 : 0, cell.id]);
        audit(w, 'CELL_EDITED', user, { range: c.range, grade: c.grade, prev: cell.percent, next: c.pct, status: 'DRAFT' });
        applied++;
      }
      const edited = one('SELECT COUNT(*) n FROM matrix_cells WHERE version_id = ? AND edited = 1', [w.id]).n;
      run('UPDATE matrix_versions SET updated_by = ?, updated_by_id = ?, updated_at = CURRENT_TIMESTAMP, is_custom = ? WHERE id = ?', [user.full_name, user.id, edited > 0 ? 1 : 0, w.id]);
      if (!applied) { db.exec('ROLLBACK'); throw new HttpError(400, 'The entered values are identical to the saved matrix - nothing to save'); }
      generalAudit(user, `${user.full_name} saved ${applied} matrix change(s) for FY ${fy} (version ${w.version}, draft)`);
      db.exec('COMMIT');
      return { applied, versionId: w.id };
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already */ } throw e; }
  }
  function generateDraft(body, user) {
    need(user, 'edit');
    const fy = String(body.fy || ''); if (!FY_RE.test(fy)) throw new HttpError(400, 'A valid financial year is required');
    const params = paramsOk(body.params || {});
    const w = workingOf(fy), act = activeFor(fy);
    if (w && w.status === 'PENDING_APPROVAL') throw new HttpError(409, 'A matrix is pending approval for this financial year. Withdraw it before generating a new one.');
    const customWorking = w && (w.is_custom || one('SELECT 1 x FROM matrix_cells WHERE version_id = ? AND edited = 1 LIMIT 1', [w.id]));
    const customActive = act && one('SELECT is_custom c FROM matrix_versions WHERE id = ?', [act.id]).c;
    if ((customWorking || customActive) && body.confirmReplace !== true) {
      throw new HttpError(409, customWorking ? 'The saved draft contains custom (manually edited) percentages. Generating a new matrix will replace the draft (it stays in the version history, but the custom values will not be in the new matrix).' : 'The approved matrix contains custom (manually edited) percentages. A generated matrix would replace them once approved (the approved version is kept).', { needsConfirmation: true, customWorking: !!customWorking, customActive: !!customActive });
    }
    db.exec('BEGIN');
    try {
      if (w) { run("UPDATE matrix_versions SET status = 'SUPERSEDED', updated_by = ?, updated_by_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [user.full_name, user.id, w.id]); audit(w, 'SUPERSEDED', user, { status: 'SUPERSEDED', note: 'Replaced by a newly generated matrix (kept for reference)' }); }
      const v = insertVersion({ fy, params, cells: generate(params, scaleRanges(), scaleGrades()), status: 'DRAFT', user, basedOn: act ? act.id : null, custom: false, note: 'Generated from parameters: top grade ' + params.starting_grade + ', start ' + params.starting_increment + '%, horizontal -' + params.horizontal_decrement + '%, vertical -' + params.vertical_decrement + '%' });
      audit(v, 'GENERATED', user, { status: 'DRAFT', note: v.note });
      generalAudit(user, `${user.full_name} generated a new matrix draft for FY ${fy} (version ${v.version})`);
      db.exec('COMMIT');
      return { versionId: v.id };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function diffCount(id) { const base = one('SELECT based_on FROM matrix_versions WHERE id = ?', [id]).based_on; if (!base) return null; return one('SELECT COUNT(*) n FROM matrix_cells a JOIN matrix_cells b ON b.version_id = ? AND b.range_label = a.range_label AND ABS(b.grade - a.grade) < 0.000001 WHERE a.version_id = ? AND ABS(a.percent - b.percent) > 0.000001', [base, id]).n; }
  function submit(body, user) {
    need(user, 'edit');
    const v = one('SELECT * FROM matrix_versions WHERE id = ?', [Number(body.versionId)]);
    if (!v) throw new HttpError(404, 'Matrix version not found');
    if (v.status !== 'DRAFT') throw new HttpError(409, 'Only a saved draft can be submitted (status is ' + STATUS_LABEL[v.status] + ')');
    const d = diffCount(v.id);
    if (d === 0 && JSON.stringify(JSON.parse(v.params_json)) === JSON.stringify(JSON.parse(one('SELECT params_json p FROM matrix_versions WHERE id = ?', [v.based_on]).p))) throw new HttpError(400, 'The draft is identical to the approved matrix - there is nothing to approve');
    run("UPDATE matrix_versions SET status = 'PENDING_APPROVAL', submitted_by = ?, submitted_by_id = ?, submitted_at = CURRENT_TIMESTAMP, updated_by = ?, updated_by_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [user.full_name, user.id, user.full_name, user.id, v.id]);
    audit({ ...v, status: 'PENDING_APPROVAL' }, 'SUBMITTED', user, { status: 'PENDING_APPROVAL', note: (d === null ? '' : d + ' cell(s) differ from the approved matrix') + (body.note ? ' - ' + body.note : '') });
    generalAudit(user, `${user.full_name} submitted matrix version ${v.version} (FY ${v.financial_year}) for approval`);
    return { versionId: v.id, approverAvailable: query('SELECT id, role_name FROM users WHERE status = 1').some((u) => canApprove(u)) };
  }
  function withdraw(body, user) {
    need(user, 'edit');
    const v = one('SELECT * FROM matrix_versions WHERE id = ?', [Number(body.versionId)]);
    if (!v || v.status !== 'PENDING_APPROVAL') throw new HttpError(409, 'Only a matrix pending approval can be withdrawn');
    if (v.submitted_by_id !== user.id && !canApprove(user)) throw new HttpError(403, 'Only the user who submitted the matrix (or an approver) can withdraw it');
    run("UPDATE matrix_versions SET status = 'DRAFT', updated_by = ?, updated_by_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [user.full_name, user.id, v.id]);
    audit({ ...v, status: 'DRAFT' }, 'WITHDRAWN', user, { status: 'DRAFT', note: 'Submission withdrawn - back to saved draft' });
    return { versionId: v.id };
  }
  function discard(body, user) {
    need(user, 'edit');
    const v = one('SELECT * FROM matrix_versions WHERE id = ?', [Number(body.versionId)]);
    if (!v || v.status !== 'DRAFT') throw new HttpError(409, 'Only a saved draft can be discarded');
    run("UPDATE matrix_versions SET status = 'DISCARDED', updated_by = ?, updated_by_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [user.full_name, user.id, v.id]);
    audit({ ...v, status: 'DISCARDED' }, 'DISCARDED', user, { status: 'DISCARDED', note: 'Draft discarded (kept in the version history)' });
    return { versionId: v.id };
  }
  function decide(body, user, approve) {
    need(user, 'approve');
    const v = one('SELECT * FROM matrix_versions WHERE id = ?', [Number(body.versionId)]);
    if (!v) throw new HttpError(404, 'Matrix version not found');
    if (v.status !== 'PENDING_APPROVAL') throw new HttpError(409, 'Only a matrix that is pending approval can be ' + (approve ? 'approved' : 'rejected'));
    if (v.submitted_by_id === user.id) throw new HttpError(403, 'Separation of duties: the user who submitted the matrix cannot approve or reject it');
    const note = String(body.note || '').trim();
    if (!approve && !note) throw new HttpError(400, 'A reason is required to reject a matrix');
    db.exec('BEGIN');
    try {
      if (approve) {
        const prev = query("SELECT * FROM matrix_versions WHERE financial_year = ? AND status = 'APPROVED' AND is_active = 1", [v.financial_year]);
        prev.forEach((p) => { run("UPDATE matrix_versions SET status = 'SUPERSEDED', is_active = 0 WHERE id = ?", [p.id]); audit({ ...p, status: 'SUPERSEDED' }, 'SUPERSEDED', user, { status: 'SUPERSEDED', approver: user.full_name, note: 'Replaced by approved version ' + v.version + ' (kept)' }); });
        run("UPDATE matrix_versions SET status = 'APPROVED', is_active = 1, approved_by = ?, approved_by_id = ?, approved_role = ?, approved_at = CURRENT_TIMESTAMP, decision_note = ? WHERE id = ?", [user.full_name, user.id, user.role_name, note || null, v.id]);
        const p = JSON.parse(v.params_json);
        run('UPDATE appraisal_matrix_config SET is_active = 0 WHERE is_active = 1'); // keeps the legacy parameter table in step with the approved matrix
        run("INSERT INTO appraisal_matrix_config (starting_grade, starting_increment, horizontal_decrement, vertical_decrement, active_range_label, is_active) VALUES (?,?,?,?,?,1)", [p.starting_grade, p.starting_increment, p.horizontal_decrement, p.vertical_decrement, 'Above 95']);
      } else run("UPDATE matrix_versions SET status = 'REJECTED', approved_by = ?, approved_by_id = ?, approved_role = ?, approved_at = CURRENT_TIMESTAMP, decision_note = ? WHERE id = ?", [user.full_name, user.id, user.role_name, note, v.id]);
      audit({ ...v, status: approve ? 'APPROVED' : 'REJECTED' }, approve ? 'APPROVED' : 'REJECTED', user, { status: approve ? 'APPROVED' : 'REJECTED', approver: `${user.full_name} (${user.role_name})`, note: (diffCount(v.id) === null ? '' : diffCount(v.id) + ' cell(s) differ from the previous approved matrix. ') + note });
      generalAudit(user, `${user.full_name} (${user.role_name}) ${approve ? 'approved' : 'rejected'} matrix version ${v.version} for FY ${v.financial_year}${note ? ' - ' + note : ''}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    ctxCache.clear();
    return { versionId: v.id, status: approve ? 'APPROVED' : 'REJECTED' };
  }
  const history = (q) => {
    const where = [], args = [];
    if (q.fy) { where.push('h.financial_year = ?'); args.push(q.fy); }
    if (q.version) { where.push('h.version_id = ?'); args.push(Number(q.version)); }
    return query(`SELECT h.*, v.version AS version_no FROM matrix_audit h LEFT JOIN matrix_versions v ON v.id = h.version_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.id DESC LIMIT 1000`, args);
  };

  // ------------------------------------------------------------------ HTTP
  const readBody = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) reject(new Error('Body too large')); }); req.on('end', () => resolve(b)); req.on('error', reject); });
  async function handle(req, res, u) {
    try {
      const p = u.pathname, g = (k) => u.searchParams.get(k) || '';
      if (req.method === 'GET') {
        if (p === '/api/matrix/state') return writeJson(res, 200, stateFor(g('fy'), g('version'), userOf(req)));
        if (p === '/api/matrix/history') return writeJson(res, 200, { rows: history({ fy: g('fy'), version: g('version') }) });
        if (p === '/api/matrix/versions') return writeJson(res, 200, { versions: query('SELECT * FROM matrix_versions ORDER BY financial_year DESC, version DESC').map(summaryOf) });
        return writeJson(res, 404, { error: 'Unknown matrix endpoint' });
      }
      if (req.method !== 'POST') return writeJson(res, 405, { error: 'Method not allowed' });
      const body = JSON.parse((await readBody(req)) || '{}');
      const user = userOf(req, body);
      let out;
      if (p === '/api/matrix/save') out = save(body, user);
      else if (p === '/api/matrix/generate') out = generateDraft(body, user);
      else if (p === '/api/matrix/submit') out = submit(body, user);
      else if (p === '/api/matrix/withdraw') out = withdraw(body, user);
      else if (p === '/api/matrix/discard') out = discard(body, user);
      else if (p === '/api/matrix/approve') out = decide(body, user, true);
      else if (p === '/api/matrix/reject') out = decide(body, user, false);
      else return writeJson(res, 404, { error: 'Unknown matrix endpoint' });
      return writeJson(res, 200, { success: true, ...out, state: stateFor(body.fy || '', out.versionId, user) });
    } catch (e) {
      if (e instanceof HttpError) return writeJson(res, e.code, { error: e.message, ...(e.extra || {}) });
      return writeJson(res, 500, { error: e.message });
    }
  }
  return { handle, activeFor, stateFor, save, generateDraft, submit, decide, ensureBaseline, canEdit, canApprove, generate, paramsOk, scaleGrades, scaleRanges }; // last four: read-only helpers reused by Model Creation
};
