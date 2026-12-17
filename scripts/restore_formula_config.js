'use strict';
/**
 * Restores the salary-formula configuration and its recorded HR approvals from the original installation database.
 *
 * Why: this project copy started with a NEW database (2026-12-10) whose formula settings were the defaults (ESI, Bonus,
 * CTC2, CTC3 not configured; no approvals). The original installation holds the configuration approved in the application
 * on 2026-11-18 (approver as recorded there). The user decided on 2026-12-11 to restore it as approved.
 *
 *   node scripts/restore_formula_config.js --from "<original data/appraisal.db>"            (dry run)
 *   node scripts/restore_formula_config.js --from "<original data/appraisal.db>" --apply    (backup + apply)
 *
 * Copied: the formula settings below (value + approved flag) and every formula_approvals record with its original
 * approver, role, date and superseded flag (history included). Each record's note says it was restored and from where.
 * Nothing else is changed. Employee, salary, promotion and score data are not touched.
 */
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');

const KEYS = ['basic_method', 'gross_method', 'pf_method', 'pf_rate', 'esi_method', 'esi_rate', 'bonus_method', 'bonus_rate', 'ctc_method', 'ctc1_method', 'ctc2_method', 'ctc3_method', 'rounding'];
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const FROM = arg('--from'), APPLY = process.argv.includes('--apply');
const ROOT = path.join(__dirname, '..');
const TARGET = process.env.APPRAISAL_DB_PATH ? path.resolve(process.env.APPRAISAL_DB_PATH) : path.join(ROOT, 'data', 'appraisal.db');
if (!FROM || !fs.existsSync(FROM)) { console.error('Give the source database: --from "<original data/appraisal.db>"'); process.exit(2); }
if (path.resolve(FROM) === TARGET) { console.error('Source and target are the same database.'); process.exit(2); }

const src = new DatabaseSync(FROM, { readOnly: true });
const sSet = new Map(src.prepare('SELECT key, value, approved FROM sim_settings').all().map((r) => [r.key, r]));
const sApp = src.prepare('SELECT * FROM formula_approvals ORDER BY id').all();
src.close();
const missingKeys = KEYS.filter((k) => !sSet.has(k));
if (missingKeys.length) { console.error('Source lacks settings: ' + missingKeys.join(', ')); process.exit(1); }

const db = new DatabaseSync(TARGET);
const tSet = new Map(db.prepare('SELECT key, value, approved FROM sim_settings').all().map((r) => [r.key, r]));
const tAppN = db.prepare('SELECT COUNT(*) n FROM formula_approvals').get().n;
console.log(`Source: ${FROM}\nTarget: ${TARGET}\n\nSettings (target -> restored):`);
const changes = KEYS.map((k) => ({ k, from: tSet.get(k) ? tSet.get(k).value : '(absent)', to: sSet.get(k).value, approved: sSet.get(k).approved ? 1 : 0 }));
changes.forEach((c) => console.log(`  ${c.k.padEnd(13)} ${String(c.from).padEnd(17)} -> ${c.to}${c.approved ? '  (approved)' : ''}`));
console.log(`\nFormula approvals in target: ${tAppN}; to copy from source: ${sApp.length}`);
sApp.forEach((a) => console.log(`  ${a.component.padEnd(6)} ${a.method.padEnd(16)} ${a.status} by ${a.decided_by} (${a.decided_role}) ${a.decided_at}${a.superseded ? '  [superseded - history]' : '  [ACTIVE]'}`));
if (tAppN) { console.error('\nTarget already has formula approvals - not overwritten. Resolve manually.'); process.exit(1); }
if (!APPLY) { console.log('\nDry run - nothing changed. Add --apply to back up the database and apply.'); process.exit(0); }

const stamp = new Date().toISOString();
const backup = path.join(path.dirname(TARGET), 'backups', `before_formula_restore_${stamp.replace(/[:.]/g, '-')}.db`);
fs.mkdirSync(path.dirname(backup), { recursive: true });
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
console.log('\nBackup: ' + backup);
const note = `Restored ${stamp.slice(0, 10)} from the original installation database ${FROM} (user decision: restore as approved).`;
db.exec('BEGIN IMMEDIATE');
try {
  const upd = db.prepare('UPDATE sim_settings SET value = ?, approved = ? WHERE key = ?');
  const ins = db.prepare('INSERT INTO sim_settings (key, value, approved) VALUES (?, ?, ?)');
  changes.forEach((c) => { if (!upd.run(c.to, c.approved, c.k).changes) ins.run(c.k, c.to, c.approved); });
  const insA = db.prepare('INSERT INTO formula_approvals (component, method, description, status, decided_by, decided_by_user_id, decided_role, decided_at, note, superseded, prospective_ok) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  sApp.forEach((a) => insA.run(a.component, a.method, a.description, a.status, a.decided_by, a.decided_by_user_id, a.decided_role, a.decided_at, [a.note, note].filter(Boolean).join(' | '), a.superseded, a.prospective_ok));
  const aud = db.prepare('INSERT INTO formula_audit (component, event, from_value, to_value, actor, note) VALUES (?,?,?,?,?,?)');
  changes.filter((c) => c.from !== c.to).forEach((c) => aud.run(c.k, 'RESTORED', c.from, c.to, 'Restore script', note));
  db.prepare("INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (NULL, 'Update', 'Salary Formula Configuration', ?)").run(`${note} ${changes.filter((c) => c.from !== c.to).length} setting(s) changed, ${sApp.length} approval record(s) copied. Backup: ${backup}`);
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); console.error('Rolled back: ' + e.message); process.exit(1); }
console.log(`Applied: ${changes.filter((c) => c.from !== c.to).length} setting(s) changed, ${sApp.length} approval record(s) copied with their original approver and date.`);
db.close();
