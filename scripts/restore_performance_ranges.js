'use strict';
/**
 * Restores the company's performance-range configuration from an earlier database of this application.
 *
 * Why: this project copy started with a NEW database (created 2026-12-10), which the server seeded with its 6 default
 * ranges. The working database of the original installation holds the company configuration (11 ranges, added
 * 2026-11-17), including 76-79, 71-75, 66-70, 61-65 and 45-60. Nothing is invented: rows are copied as they are stored.
 *
 *   node scripts/restore_performance_ranges.js --from "<path to the original data/appraisal.db>"            (dry run)
 *   node scripts/restore_performance_ranges.js --from "<path>" --apply                                    (backup + apply)
 *
 * Only performance_ranges is changed (missing rows inserted, sequences aligned to the source order). Employee, salary,
 * promotion and score data are not touched. Model Creation matrices that froze the old ranges are regenerated with their
 * own saved parameters (unless they contain manually edited cells - then they are listed for the user).
 */
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const scale = require('../scale');

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const FROM = arg('--from'), APPLY = process.argv.includes('--apply');
const ROOT = path.join(__dirname, '..');
const TARGET = process.env.APPRAISAL_DB_PATH ? path.resolve(process.env.APPRAISAL_DB_PATH) : path.join(ROOT, 'data', 'appraisal.db');
if (!FROM || !fs.existsSync(FROM)) { console.error('Give the source database: --from "<path to data/appraisal.db of the original installation>"'); process.exit(2); }
if (path.resolve(FROM) === TARGET) { console.error('Source and target are the same database.'); process.exit(2); }

const src = new DatabaseSync(FROM, { readOnly: true });
const srcRanges = src.prepare('SELECT label, min_score, max_score, sequence, created_at FROM performance_ranges WHERE is_active = 1 ORDER BY sequence, id').all();
src.close();
const srcCov = scale.validateRanges(srcRanges);
console.log(`Source: ${FROM}\n  ${srcRanges.length} active ranges: ${srcRanges.map((r) => `${r.label} [${r.min_score}-${r.max_score}]`).join(', ')}\n  coverage: ${srcCov.summary}`);
if (srcCov.errors.length) { console.error('Source configuration has errors - not restored:\n  ' + srcCov.errors.join('\n  ')); process.exit(1); }

const db = new DatabaseSync(TARGET);
const tgt = db.prepare('SELECT id, label, min_score, max_score, sequence, is_active FROM performance_ranges ORDER BY sequence, id').all();
const tgtActive = tgt.filter((r) => r.is_active);
const sameRow = (a, b) => a.label === b.label && Number(a.min_score) === Number(b.min_score) && Number(a.max_score) === Number(b.max_score);
const conflicts = tgtActive.filter((t) => !srcRanges.some((s) => sameRow(s, t)) && srcRanges.some((s) => Number(s.min_score) <= Number(t.max_score) && Number(s.max_score) >= Number(t.min_score)));
if (conflicts.length) { console.error('Target has active ranges that overlap the source differently - resolve manually:\n  ' + conflicts.map((r) => `${r.label} [${r.min_score}-${r.max_score}]`).join('\n  ')); process.exit(1); }
const toInsert = srcRanges.filter((s) => !tgtActive.some((t) => sameRow(s, t)));
const resequence = tgtActive.map((t) => { const i = srcRanges.findIndex((s) => sameRow(s, t)); return i >= 0 && Number(t.sequence) !== i + 1 ? { id: t.id, label: t.label, from: t.sequence, to: i + 1 } : null; }).filter(Boolean);
const after = [...tgtActive.map((t) => ({ ...t })), ...toInsert];
const cov = scale.validateRanges(after);
console.log(`Target: ${TARGET}\n  now: ${tgtActive.map((r) => `${r.label} [${r.min_score}-${r.max_score}]`).join(', ')}\n  coverage now: ${scale.validateRanges(tgtActive).summary}`);
console.log(`  to insert: ${toInsert.map((r) => `${r.label} [${r.min_score}-${r.max_score}]`).join(', ') || 'nothing'}`);
console.log(`  sequence aligned to source order: ${resequence.map((r) => `${r.label} ${r.from}->${r.to}`).join(', ') || 'nothing'}`);
console.log(`  coverage after: ${cov.summary}${cov.errors.length ? ' ERRORS: ' + cov.errors.join('; ') : ''}`);
if (cov.errors.length) process.exit(1);
if (!APPLY) { console.log('\nDry run - nothing changed. Add --apply to back up the database and apply.'); process.exit(0); }

const backup = path.join(path.dirname(TARGET), 'backups', `before_range_restore_${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
fs.mkdirSync(path.dirname(backup), { recursive: true });
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
console.log('\nBackup: ' + backup);
db.exec('BEGIN IMMEDIATE');
try {
  const ins = db.prepare('INSERT INTO performance_ranges (label, min_score, max_score, sequence, is_active) VALUES (?, ?, ?, ?, 1)');
  toInsert.forEach((r) => ins.run(r.label, Number(r.min_score), Number(r.max_score), srcRanges.indexOf(r) + 1));
  const upd = db.prepare('UPDATE performance_ranges SET sequence = ? WHERE id = ?');
  resequence.forEach((r) => upd.run(r.to, r.id));
  db.prepare("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (NULL, 'Update', 'Performance Ranges', ?)")
    .run(`Restored ${toInsert.length} performance range(s) from the original installation database (${FROM}): ${toInsert.map((r) => `${r.label} ${r.min_score}-${r.max_score}`).join(', ')}. Backup: ${backup}`);
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); console.error('Rolled back: ' + e.message); process.exit(1); }
console.log(`Applied: ${toInsert.length} range(s) inserted, ${resequence.length} sequence(s) aligned.`);

// regenerate Model Creation matrices so they use the restored ranges (each with its own saved parameters)
const run = (s, p = []) => db.prepare(s).run(...p), query = (s, p = []) => db.prepare(s).all(...p), one = (s, p = []) => db.prepare(s).get(...p);
const { EventEmitter } = require('events');
const matrixApi = require('../matrix')({ db, run, query, one, writeJson: () => {} });
/** POST /api/model-creation/matrix/generate through the real handler, with the module's own saved parameters */
const regenerate = (moduleId, params) => new Promise((resolve) => {
  const mc = require('../modelcreation')({ db, run, query, one, writeJson: (res, code, out) => resolve({ code, ...out }), matrixApi });
  const req = new EventEmitter(); req.method = 'POST'; req.headers = {};
  mc.handle(req, {}, new URL('http://x/api/model-creation/matrix/generate'));
  process.nextTick(() => { req.emit('data', JSON.stringify({ module_id: moduleId, params })); req.emit('end'); });
});
(async () => {
  for (const m of query('SELECT module_id, params_json FROM mc_matrices')) {
    const r = await regenerate(m.module_id, JSON.parse(m.params_json || '{}'));
    console.log(`Model Creation module #${m.module_id}: ${r.success ? 'matrix regenerated with its saved parameters and the restored ranges' : 'NOT regenerated - ' + (r.error || JSON.stringify(r))}`);
  }
  db.close();
})();
