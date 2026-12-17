'use strict';
/**
 * Migration: separate Employee Rank from Appraisal Score.
 *  1. backs the database up (consistent copy, VACUUM INTO) next to it, in backups/
 *  2. adds src_salary_history.appraisal_score (empty - scores are never derived from rank) if missing
 *  3. checks that every table still has the same number of rows
 *     (nothing is deleted: two settings left by an earlier correction, appraisal_score_scale and ctc1_rounding, are no longer read)
 * Safe to run more than once. No employee, salary, promotion or module record is changed.
 * ROLLBACK: stop the server, copy the backup file named in the output over data/appraisal.db
 *           (delete appraisal.db-wal and appraisal.db-shm if present), start the server with the previous code.
 * usage: node scripts/migrate_rank_score.js [path to database]      (stop the server first)
 */
const fs = require('fs'), path = require('path'); const { DatabaseSync } = require('node:sqlite');
const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'appraisal.db'));
if (!fs.existsSync(file)) { console.error('Database not found: ' + file); process.exit(1); }
const db = new DatabaseSync(file);
const dir = path.join(path.dirname(file), 'backups'); fs.mkdirSync(dir, { recursive: true });
const backup = path.join(dir, `${path.basename(file, '.db')}_before_rank_score_${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
db.prepare('VACUUM INTO ?').run(backup);
console.log('Backup:', backup);
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
const counts = () => Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n]));
const before = counts();
db.exec('BEGIN');
try {
  if (!db.prepare('PRAGMA table_info(src_salary_history)').all().some((c) => c.name === 'appraisal_score')) { db.exec('ALTER TABLE src_salary_history ADD COLUMN appraisal_score REAL'); console.log('Added column src_salary_history.appraisal_score'); }
  else console.log('Column appraisal_score already present');
  const after = counts();
  const wrong = tables.filter((t) => after[t] !== before[t]);
  if (wrong.length) throw new Error('Row counts changed unexpectedly: ' + wrong.join(', '));
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); console.error('Migration stopped, nothing changed:', e.message); process.exit(1); }
const check = db.prepare('PRAGMA integrity_check').get();
console.log('Integrity check:', Object.values(check)[0], `- ${tables.length} tables, row counts verified`);
db.close();
