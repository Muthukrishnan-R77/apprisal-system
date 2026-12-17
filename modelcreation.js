/**
 * Model Creation: user-defined increment modules, each with its OWN independently stored matrix (percentage or rupee, following the module's increment type).
 * Separate tables (mc_modules, mc_matrices); nothing in the Dynamic Appraisal Matrix, Salary Simulation or Increment Model Config is read-written here.
 * Matrix generation reuses the existing formula (matrix.js generate / paramsOk / scaleGrades / scaleRanges).
 */
module.exports = function createModelCreation({ db, run, query, one, writeJson, matrixApi }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mc_modules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, increment_type TEXT NOT NULL DEFAULT 'PERCENT',
      increment_value REAL, salary_basis TEXT NOT NULL DEFAULT 'BASIC', percent_source TEXT NOT NULL DEFAULT 'MATRIX',
      is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mc_matrices (
      module_id INTEGER PRIMARY KEY, params_json TEXT NOT NULL, matrix_json TEXT NOT NULL, generated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(module_id) REFERENCES mc_modules(id)
    );
  `);
  // additive migration: each module can keep its own Highest Grade and decrements even before a matrix is generated (existing rows stay NULL)
  { const have = new Set(query('PRAGMA table_info(mc_modules)').map((c) => c.name)); [['highest_grade', 'REAL'], ['h_dec', 'REAL'], ['v_dec', 'REAL']].forEach(([c, t]) => { if (!have.has(c)) db.exec(`ALTER TABLE mc_modules ADD COLUMN ${c} ${t}`); }); }
  // No predefined modules: the list contains only what users have created and saved (nothing is copied in from Salary Simulation).

  const TYPES = ['PERCENT', 'FIXED'], SOURCES = ['MATRIX', 'MATRIX_START'];
  const MAX_AMOUNT = 10000000;
  class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }

  function cleanModule(b) {
    const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Enter a module name');
    if (name.length > 80) throw new HttpError(400, 'Module name must be 80 characters or fewer');
    if (!TYPES.includes(b.increment_type)) throw new HttpError(400, 'Increment type must be PERCENT or FIXED');
    const source = b.percent_source ? b.percent_source : 'MATRIX_START'; // Percent Source is no longer user-selectable; stored only for compatibility with existing records
    if (!SOURCES.includes(source)) throw new HttpError(400, 'Percent source must be MATRIX or MATRIX_START');
    let val = null;
    if (b.increment_value !== null && b.increment_value !== undefined && b.increment_value !== '') {
      val = Number(b.increment_value);
      if (!Number.isFinite(val) || val < 0) throw new HttpError(400, 'Increment value must be a number of 0 or more');
    }
    const basis = String(b.salary_basis || '').trim();
    if (!basis) throw new HttpError(400, 'Choose a salary basis');
    const opt = (v, label, lo, hi) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${label} must be a number from ${lo} to ${hi}`); return n; };
    const grade = opt(b.highest_grade, 'Highest Grade', 1, 3), hd = opt(b.horizontal_decrement, 'Grade Difference', 0, MAX_AMOUNT), vd = opt(b.vertical_decrement, 'Score Difference', 0, MAX_AMOUNT);
    return { name, type: b.increment_type, val, basis, source, active: b.is_active === 0 || b.is_active === false ? 0 : 1, grade, hd, vd };
  }
  // needs_regen: the saved matrix no longer matches the module (its starting value or unit changed since it was generated)
  const listModules = () => query('SELECT m.*, (SELECT 1 FROM mc_matrices x WHERE x.module_id = m.id) AS has_matrix FROM mc_modules m ORDER BY m.id').map((m) => {
    const st = m.has_matrix ? matrixState(m.id) : null;
    return { ...m, has_matrix: !!m.has_matrix, needs_regen: !!st && (st.stale || st.outOfSync) };
  });

  function matrixState(id) {
    const mod = one('SELECT * FROM mc_modules WHERE id = ?', [id]);
    if (!mod) throw new HttpError(404, 'Module not found');
    const row = one('SELECT * FROM mc_matrices WHERE module_id = ?', [id]);
    const cfg = one('SELECT starting_grade, starting_increment, horizontal_decrement, vertical_decrement FROM appraisal_matrix_config WHERE is_active = 1 ORDER BY id DESC LIMIT 1');
    const fixed = mod.increment_type === 'FIXED';
    const grade = cfg ? Number(cfg.starting_grade) : 2.9;
    // Default parameters offered for a module with no matrix yet.
    // The module's Increment Value is the matrix starting value for every module (percentage or rupees) - no default or hardcoded start exists.
    // FIXED: the module's rupee amount is the starting increment; there is no existing rupee-decrement configuration to copy, so decrements start at 0 for the user to set.
    const defaults = fixed
      ? { starting_grade: grade, starting_increment: mod.increment_value !== null ? Number(mod.increment_value) : null, horizontal_decrement: 0, vertical_decrement: 0 }
      : { starting_grade: grade, starting_increment: mod.increment_value !== null ? Number(mod.increment_value) : null, horizontal_decrement: cfg ? Number(cfg.horizontal_decrement) : 0.5, vertical_decrement: cfg ? Number(cfg.vertical_decrement) : 0.5 };
    const matrix = row ? JSON.parse(row.matrix_json) : null;
    let edited = 0;
    if (matrix) {
      matrix.unit = matrix.unit || 'PERCENT';
      matrix.rows.forEach((r) => { r.gen = r.gen || r.cells; r.edited = r.cells.map((v, i) => v !== null && Math.abs(v - r.gen[i]) > 1e-9); edited += r.edited.filter(Boolean).length; });
    }
    const params = row ? JSON.parse(row.params_json) : null;
    // The module's configured Increment Value is the authoritative starting increment (never a stale saved parameter or a default) for
    // FIXED modules and for PERCENT modules whose Percent Source is MATRIX_START. PERCENT + MATRIX keeps the free, matrix-driven parameter.
    const startLocked = true; // Increment Value is the single source of the matrix starting value (the stored Percent Source is ignored)
    const lockedStart = startLocked && mod.increment_value !== null ? Number(mod.increment_value) : null;
    const form = { ...(params || defaults) };
    if (mod.highest_grade !== null && mod.highest_grade !== undefined) form.starting_grade = Number(mod.highest_grade);
    if (mod.h_dec !== null && mod.h_dec !== undefined) form.horizontal_decrement = Number(mod.h_dec);
    if (mod.v_dec !== null && mod.v_dec !== undefined) form.vertical_decrement = Number(mod.v_dec);
    if (startLocked) form.starting_increment = lockedStart;
    const paramsDiffer = !!params && !!matrix && ['starting_grade', 'horizontal_decrement', 'vertical_decrement'].some((k) => Math.abs(Number(form[k]) - Number(params[k])) > 1e-9);
    const outOfSync = startLocked && !!params && !!matrix && matrix.unit === mod.increment_type && lockedStart !== null && Math.abs(Number(params.starting_increment) - lockedStart) > 1e-9;
    return { module: mod, unit: mod.increment_type, params, form, paramsDiffer, startLocked, lockedStart, outOfSync, matrix, editedCount: edited, stale: !!matrix && matrix.unit !== mod.increment_type, generatedAt: row ? row.generated_at : null, defaults };
  }

  function paramsFor(unit, p) {
    // existing percentage rules (0-30 % start, 0-3 % steps); the shared validator's wording is relabelled to this page's field names
    if (unit === 'PERCENT') { try { return matrixApi.paramsOk(p); } catch (e) { throw new HttpError(e.code || 400, String(e.message).replace(/Starting increment/g, 'Increment Value').replace(/Starting top grade/g, 'Highest Grade').replace(/Horizontal decrement/g, 'Grade Difference').replace(/Vertical decrement/g, 'Score Difference')); } }
    // FIXED: the grade rules come from the existing validator; the three amounts are rupees
    const g = matrixApi.paramsOk({ starting_grade: p.starting_grade, starting_increment: 0, horizontal_decrement: 0, vertical_decrement: 0 });
    const bad = [];
    [['starting_increment', 'Increment Value'], ['horizontal_decrement', 'Grade Difference'], ['vertical_decrement', 'Score Difference']].forEach(([k, l]) => {
      const v = Number(p[k]);
      if (p[k] === '' || p[k] === null || p[k] === undefined || !Number.isFinite(v) || v < 0 || v > MAX_AMOUNT) bad.push(l + ' must be an amount from ₹0 to ₹' + MAX_AMOUNT.toLocaleString('en-IN'));
    });
    if (bad.length) throw new HttpError(400, bad.join('; '));
    return { starting_grade: g.starting_grade, starting_increment: Number(p.starting_increment), horizontal_decrement: Number(p.horizontal_decrement), vertical_decrement: Number(p.vertical_decrement) };
  }

  function generateFor(body) {
    const id = Number(body.module_id);
    const mod = one('SELECT * FROM mc_modules WHERE id = ?', [id]);
    if (!mod) throw new HttpError(404, 'Module not found');
    const unit = mod.increment_type; // the matrix always follows the module's own increment type
    let input = { ...(body.params || {}) };
    {
      if (mod.increment_value === null || mod.increment_value === undefined) throw new HttpError(400, `Set the Increment Value (${unit === 'FIXED' ? '₹' : '%'}) for “${mod.name}” and save it before generating its matrix - it is the matrix starting value.`);
      input = { ...input, starting_increment: Number(mod.increment_value) }; // the module's configured value always wins over anything sent by the form
    }
    let params;
    try { params = paramsFor(unit, input); } catch (e) { throw new HttpError(e.code || 400, e.message); }
    const cur = matrixState(id);
    if (cur.editedCount > 0 && body.confirmReplace !== true && body.keepEdited !== true) throw new HttpError(409, `This module's matrix has ${cur.editedCount} manually edited value(s).`, { needsConfirmation: true, editedCount: cur.editedCount });
    const grades = matrixApi.scaleGrades(), ranges = matrixApi.scaleRanges();
    const cells = matrixApi.generate(params, ranges, grades); // existing formula: start - gradeStep x horizontal - rangeStep x vertical, never below 0 (unit-neutral arithmetic)
    const startIdx = grades.findIndex((g) => Math.abs(g - params.starting_grade) < 1e-9);
    // keepEdited: manually edited cells of the previous matrix (same unit, same range and grade) are carried over; every other cell is regenerated
    const keep = body.keepEdited === true && cur.matrix && cur.matrix.unit === unit ? cur.matrix : null;
    let kept = 0;
    const rows = ranges.map((r, ri) => {
      const gen = grades.map((g, gi) => { if (gi < startIdx) return null; const c = cells.find((x) => x.row === ri && Math.abs(x.grade - g) < 1e-9); return c ? c.pct : null; });
      const vals = gen.slice();
      if (keep) {
        const old = keep.rows.find((x) => x.label === r.label);
        if (old) grades.forEach((g, gi) => { const oi = keep.grades.findIndex((x) => Math.abs(x - g) < 1e-9); if (oi >= 0 && vals[gi] !== null && old.edited[oi]) { vals[gi] = old.cells[oi]; kept++; } });
      }
      return { label: r.label, minScore: Number(r.min_score), maxScore: Number(r.max_score), cells: vals, gen };
    });
    run('INSERT INTO mc_matrices (module_id, params_json, matrix_json, generated_at) VALUES (?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(module_id) DO UPDATE SET params_json = excluded.params_json, matrix_json = excluded.matrix_json, generated_at = CURRENT_TIMESTAMP', [id, JSON.stringify(params), JSON.stringify({ unit, grades, rows })]);
    run('UPDATE mc_modules SET highest_grade = ?, h_dec = ?, v_dec = ? WHERE id = ?', [params.starting_grade, params.horizontal_decrement, params.vertical_decrement, id]); // the module remembers the parameters it was generated with
    return { ...matrixState(id), keptEdited: kept };
  }

  function saveCells(body) {
    const id = Number(body.module_id);
    const st = matrixState(id);
    if (!st.matrix) throw new HttpError(409, 'Generate the matrix first');
    if (st.stale) throw new HttpError(409, `This matrix was generated as ${st.matrix.unit}, but the module is now ${st.module.increment_type}. Generate the matrix again before editing.`);
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (!changes.length) throw new HttpError(400, 'There are no changes to save');
    const m = st.matrix, unit = m.unit, lim = unit === 'PERCENT' ? 100 : MAX_AMOUNT;
    changes.forEach((c) => {
      const tag = `${c.range} / grade ${Number(c.grade).toFixed(1)}`;
      const row = m.rows.find((r) => r.label === String(c.range));
      const gi = m.grades.findIndex((g) => Math.abs(g - Number(c.grade)) < 1e-9);
      if (!row || gi < 0 || row.cells[gi] === null) throw new HttpError(400, `The matrix has no cell for ${tag}`);
      const v = Number(c.value);
      if (c.value === '' || c.value === null || c.value === undefined || !Number.isFinite(v)) throw new HttpError(400, `Value for ${tag} is not a number`);
      if (v < 0 || v > lim) throw new HttpError(400, `Value for ${tag} must be between ${unit === 'PERCENT' ? '0 and 100 %' : '₹0 and ₹' + lim.toLocaleString('en-IN')}`);
      if (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) throw new HttpError(400, `Value for ${tag} may have at most 2 decimal places`);
      row.cells[gi] = v;
    });
    const out = { unit, grades: m.grades, rows: m.rows.map((r) => ({ label: r.label, minScore: r.minScore, maxScore: r.maxScore, cells: r.cells, gen: r.gen })) };
    run('UPDATE mc_matrices SET matrix_json = ? WHERE module_id = ?', [JSON.stringify(out), id]);
    return matrixState(id);
  }

  function deleteModule(body) {
    const id = Number(body.id);
    const mod = one('SELECT * FROM mc_modules WHERE id = ?', [id]);
    if (!mod) throw new HttpError(404, 'Module not found');
    db.exec('BEGIN');
    try {
      run('DELETE FROM mc_matrices WHERE module_id = ?', [id]); run('DELETE FROM mc_modules WHERE id = ?', [id]);
      // saved Salary Simulation calculation results belong to the module and go with it (tables exist once Salary Simulation - Calculation Results has run)
      try { run('DELETE FROM sc_results WHERE run_id IN (SELECT id FROM sc_runs WHERE module_id = ?)', [id]); run('DELETE FROM sc_runs WHERE module_id = ?', [id]); } catch { /* tables not created yet */ }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { name: mod.name };
  }

  const readBody = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) reject(new Error('Body too large')); }); req.on('end', () => resolve(b)); req.on('error', reject); });

  async function handle(req, res, u) {
    try {
      const p = u.pathname;
      if (req.method === 'GET') {
        if (p === '/api/model-creation/modules') return writeJson(res, 200, { modules: listModules() });
        if (p === '/api/model-creation/defaults') { const t = u.searchParams.get('type') === 'FIXED' ? 'FIXED' : 'PERCENT'; const cfg = one('SELECT starting_grade, horizontal_decrement, vertical_decrement FROM appraisal_matrix_config WHERE is_active = 1 ORDER BY id DESC LIMIT 1'); return writeJson(res, 200, { highest_grade: cfg ? Number(cfg.starting_grade) : 2.9, horizontal_decrement: t === 'FIXED' ? 0 : (cfg ? Number(cfg.horizontal_decrement) : 0.5), vertical_decrement: t === 'FIXED' ? 0 : (cfg ? Number(cfg.vertical_decrement) : 0.5) }); }
        if (p === '/api/model-creation/matrix') return writeJson(res, 200, matrixState(Number(u.searchParams.get('module'))));
        return writeJson(res, 404, { error: 'Unknown model-creation endpoint' });
      }
      if (req.method !== 'POST') return writeJson(res, 405, { error: 'Method not allowed' });
      const body = JSON.parse((await readBody(req)) || '{}');
      if (p === '/api/model-creation/modules/add') {
        const m = cleanModule({ increment_type: 'PERCENT', percent_source: 'MATRIX_START', salary_basis: 'BASIC', ...body });
        const id = Number(run('INSERT INTO mc_modules (name, increment_type, increment_value, salary_basis, percent_source, is_active, highest_grade, h_dec, v_dec) VALUES (?,?,?,?,?,?,?,?,?)', [m.name, m.type, m.val, m.basis, m.source, m.active, m.grade, m.hd, m.vd]).lastInsertRowid);
        return writeJson(res, 200, { success: true, id, modules: listModules() });
      }
      if (p === '/api/model-creation/modules/update') {
        const id = Number(body.id);
        if (!one('SELECT 1 x FROM mc_modules WHERE id = ?', [id])) throw new HttpError(404, 'Module not found');
        const m = cleanModule(body);
        run('UPDATE mc_modules SET name = ?, increment_type = ?, increment_value = ?, salary_basis = ?, percent_source = ?, is_active = ?, highest_grade = COALESCE(?, highest_grade), h_dec = COALESCE(?, h_dec), v_dec = COALESCE(?, v_dec), updated_at = CURRENT_TIMESTAMP WHERE id = ?', [m.name, m.type, m.val, m.basis, m.source, m.active, m.grade, m.hd, m.vd, id]);
        return writeJson(res, 200, { success: true, modules: listModules() });
      }
      if (p === '/api/model-creation/modules/delete') { const d = deleteModule(body); return writeJson(res, 200, { success: true, deleted: d.name, modules: listModules() }); }
      if (p === '/api/model-creation/matrix/generate') return writeJson(res, 200, { success: true, ...generateFor(body) });
      if (p === '/api/model-creation/matrix/save') return writeJson(res, 200, { success: true, ...saveCells(body) });
      return writeJson(res, 404, { error: 'Unknown model-creation endpoint' });
    } catch (e) {
      return writeJson(res, e instanceof HttpError ? e.code : 500, { error: e.message, ...(e.extra || {}) });
    }
  }
  return { handle, matrixState, listModules };
};
