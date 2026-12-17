'use strict';

/**
 * TEST-ONLY configuration helper.
 * It refuses to configure the calculation engine unless every imported salary row
 * reproduces the test dataset's PF, ESI and Bonus values and contains CTC1/2/3.
 * It backs up the database and DOES NOT create HR formula approvals.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const calc = require('../calc');

if (!process.argv.includes('--confirm-test-only')) {
  console.error('Refusing to run. Use: npm run setup:test-calculation');
  process.exit(2);
}

const ROOT = path.join(__dirname, '..');
const DB_PATH = process.env.APPRAISAL_DB_PATH || path.join(ROOT, 'data', 'appraisal.db');
if (!fs.existsSync(DB_PATH)) {
  console.error(`Database not found: ${DB_PATH}`);
  console.error('Start the application once with npm start, import the TEST CSV data, then run this command.');
  process.exit(2);
}

const db = new DatabaseSync(DB_PATH);
const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='src_salary_history'").get();
const settingsExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sim_settings'").get();
if (!tableExists || !settingsExists) {
  console.error('Required import/settings tables are missing. Start the application and complete the test data import first.');
  db.close();
  process.exit(2);
}

const rows = db.prepare('SELECT * FROM src_salary_history').all();
if (!rows.length) {
  console.error('No salary history rows found. Import the three TEST CSV files first.');
  db.close();
  process.exit(2);
}

const required = ['Basic', 'DA', 'Basic + DA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3'];
const incomplete = rows.filter((r) => required.some((k) => r[k] === null || r[k] === undefined || String(r[k]).trim() === ''));
if (incomplete.length) {
  console.error(`Refusing test configuration: ${incomplete.length}/${rows.length} salary rows have blank required fields (${required.join(', ')}).`);
  console.error('Correct the source test data first. The script will not replace blanks with zero.');
  db.close();
  process.exit(2);
}

const testFormulaConfig = {
  pf_method: 'PCT_OF_BASIC_DA', pf_rate: '12',
  esi_method: 'PCT_OF_GROSS', esi_rate: '0.75',
  bonus_method: 'PCT_OF_BASIC_DA', bonus_rate: '8.33',
};
const verification = calc.verifyConfigured(rows, testFormulaConfig);
for (const key of ['PF', 'ESI', 'BONUS']) {
  const v = verification[key];
  if (!v || v.tested !== rows.length || v.matched !== rows.length) {
    console.error(`Refusing test configuration: ${key} formula matches ${v ? `${v.matched}/${v.tested}` : 'no rows'}, expected ${rows.length}/${rows.length}.`);
    console.error('No settings were changed. Use the company-approved formula or correct the test dataset.');
    db.close();
    process.exit(2);
  }
}

const backupDir = path.join(path.dirname(DB_PATH), 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = path.join(backupDir, `appraisal_${stamp}_before_test_calculation_settings.db`);
fs.copyFileSync(DB_PATH, backupPath);

const settings = {
  basic_method: 'DELTA',
  gross_method: 'GROSS_COMPONENTS',
  pf_method: 'PCT_OF_BASIC_DA',
  pf_rate: '12',
  esi_method: 'PCT_OF_GROSS',
  esi_rate: '0.75',
  bonus_method: 'PCT_OF_BASIC_DA',
  bonus_rate: '8.33',
  ctc_method: 'COMPONENTS',
  ctc1_method: 'MONTHLY_X12',
  ctc2_method: 'CURRENT_GAP',
  ctc3_method: 'CURRENT_GAP',
};
const update = db.prepare('UPDATE sim_settings SET value = ? WHERE key = ?');
const insert = db.prepare('INSERT OR IGNORE INTO sim_settings (key, value, approved) VALUES (?, ?, 0)');
db.exec('BEGIN IMMEDIATE');
try {
  for (const [key, value] of Object.entries(settings)) {
    const result = update.run(value, key);
    if (result.changes === 0) insert.run(key, value);
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

console.log('TEST-ONLY calculation settings configured successfully.');
console.log(`Salary rows preflighted: ${rows.length}`);
console.log(`PF verification: ${verification.PF.matched}/${verification.PF.tested}`);
console.log(`ESI verification: ${verification.ESI.matched}/${verification.ESI.tested}`);
console.log(`Bonus verification: ${verification.BONUS.matched}/${verification.BONUS.tested}`);
console.log(`Database backup: ${backupPath}`);
console.log('No HR formula approvals were created. Values remain provisional until authorised HR approval.');
console.log('Do not use these test rates/methods as company policy or in a production database.');
db.close();
