const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
// APPRAISAL_DB_PATH lets tests and staging run against a copy - the live data/appraisal.db is never touched by them.
const DB_PATH = process.env.APPRAISAL_DB_PATH ? path.resolve(process.env.APPRAISAL_DB_PATH) : path.join(ROOT, 'data', 'appraisal.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');

function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}

function query(sql, params = []) {
  return db.prepare(sql).all(...params);
}

function one(sql, params = []) {
  return db.prepare(sql).get(...params);
}

const matrixApi = require('./matrix')({ db, run, query, one, writeJson });
const sim = require('./sim')({ db, run, query, one, writeJson, matrixApi });
const wizard = require('./wizard')({ db, run, query, one, writeJson, sim, matrixApi });
const execDash = require('./exec')({ query, one, writeJson });
const promoApi = require('./promo')({ db, query, one, run, writeJson });
const modelCreation = require('./modelcreation')({ db, run, query, one, writeJson, matrixApi });
const salaryCalc = require('./salarycalc')({ db, run, query, one, writeJson, sim, modelCreation });
const scale = require('./scale');
const finCompare = require('./fincompare')({ db, run, query, one, writeJson, sim, salaryCalc });
const historyReport = require('./history')({ query, one, writeJson, sim, promoApi, salaryCalc }); // Employee History & Approval Report (read-only)

function padNumber(value, digits = 2) {
  return Number(value).toFixed(digits);
}

function roundMoney(value) {
  return Number(value || 0).toFixed(2);
}

function getCurrentYear() {
  return one('SELECT * FROM financial_years WHERE is_active = 1 ORDER BY year_name DESC LIMIT 1') ||
    one('SELECT * FROM financial_years ORDER BY year_name DESC LIMIT 1');
}

function normalizeGradeValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(1)) : null;
}

function ensureSeedData() {
  const hasYears = one('SELECT COUNT(*) AS count FROM financial_years')?.count || 0;
  if (Number(hasYears) === 0) {
    run(`INSERT INTO financial_years (year_name, is_active, description) VALUES (?, 1, ?), (?, 0, ?), (?, 0, ?);`,
      ['2025-26', 'Current financial year', '2024-25', 'Previous business year', '2023-24', 'Earlier year']);

    run(`INSERT INTO users (full_name, email, role_name, department, status) VALUES
      (?, ?, ?, ?, 1), (?, ?, ?, ?, 1), (?, ?, ?, ?, 1);`,
      ['Asha Kumar', 'asha.kumar@tvs.com', 'HR Manager', 'Human Resources', 'Rahul Menon', 'rahul.menon@tvs.com', 'Finance Lead', 'Finance', 'Sonia Iyer', 'sonia.iyer@tvs.com', 'Operations Head', 'Operations']);

    run(`INSERT INTO grades (grade_value, sequence, is_active) VALUES
      (1.0, 1, 1), (1.1, 2, 1), (1.2, 3, 1), (1.3, 4, 1), (1.4, 5, 1), (1.5, 6, 1), (1.6, 7, 1), (1.7, 8, 1),
      (1.8, 9, 1), (1.9, 10, 1), (2.0, 11, 1), (2.1, 12, 1), (2.2, 13, 1), (2.3, 14, 1), (2.4, 15, 1), (2.5, 16, 1),
      (2.6, 17, 1), (2.7, 18, 1), (2.8, 19, 1), (2.9, 20, 1);`);

    run(`INSERT INTO performance_ranges (label, min_score, max_score, sequence, is_active) VALUES
      ('Above 95', 95, 100, 1, 1), ('93-94', 93, 94, 2, 1), ('91-92', 91, 92, 3, 1), ('86-90', 86, 90, 4, 1), ('80-85', 80, 85, 5, 1), ('Below 45', 0, 44, 6, 1);`);

    run(`INSERT INTO appraisal_matrix_config (starting_grade, starting_increment, horizontal_decrement, vertical_decrement, active_range_label, is_active) VALUES
      (2.9, 12.0, 0.5, 0.5, 'Above 95', 1);`);

    run(`INSERT INTO simulation_models (name, description, formula, is_active) VALUES
      ('Balanced Growth', 'Moderate salary progression with controlled budget impact.', 'Increment based on grade and performance matrix', 1),
      ('High Performance', 'Reward top performers more aggressively with higher increments.', 'Higher increments for strong appraisal performance', 1),
      ('Conservative Budget', 'Protect compensation cost while maintaining employee morale.', 'Lower overall increment spread to protect budget', 1);`);

    const currentYearId = one('SELECT id FROM financial_years WHERE is_active = 1 LIMIT 1').id;

    const employees = [
      ['TVS-1001', 'Aarav Nair', '2021-01-15', 42000, 58500, 68000, 72000, 76000, 96, 2.9, '2025-26'],
      ['TVS-1002', 'Bhavana Shah', '2020-03-10', 46250, 62750, 71000, 76000, 82000, 90, 2.5, '2025-26'],
      ['TVS-1003', 'Chandan Rao', '2019-04-17', 51000, 69000, 76000, 81000, 87000, 88, 2.3, '2025-26'],
      ['TVS-1004', 'Deepika Iyer', '2022-06-02', 39000, 54200, 61000, 65000, 70000, 94, 2.7, '2025-26'],
      ['TVS-1005', 'Ethan Joseph', '2018-11-30', 58000, 78300, 88000, 93000, 99000, 82, 2.1, '2025-26'],
      ['TVS-1006', 'Farah Khan', '2023-08-16', 36500, 50700, 57000, 61000, 65000, 79, 1.8, '2025-26'],
      ['TVS-1007', 'Gautam Sethi', '2017-12-23', 64000, 86500, 94000, 99000, 104000, 97, 2.9, '2025-26'],
      ['TVS-1008', 'Hema Vijay', '2021-09-09', 43500, 60250, 68500, 73000, 78000, 85, 2.2, '2025-26'],
      ['TVS-1009', 'Ibrahim Ali', '2020-01-28', 49000, 66750, 73600, 78800, 85000, 92, 2.5, '2025-26'],
      ['TVS-1010', 'Jiya Thomas', '2024-02-11', 32000, 44800, 50000, 54000, 59000, 76, 1.7, '2025-26'],
      ['TVS-1011', 'Karan Verma', '2016-06-08', 71000, 95200, 106000, 112000, 118000, 98, 3.0, '2025-26'],
      ['TVS-1012', 'Lina Mathew', '2022-04-19', 40500, 56500, 64500, 69000, 74000, 89, 2.4, '2025-26']
    ];

    for (const item of employees) {
      const [employeeCode, name, probationDate, basic, gross, ctc1, ctc2, ctc3, score, grade, fyLabel] = item;
      const gradeValue = Number(grade);
      run(`INSERT INTO employees (employee_code, employee_name, date_of_probation, current_basic_pay, current_gross_salary, current_ctc_1, current_ctc_2, current_ctc_3, financial_year_id, appraisal_score, appraisal_grade, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1);`,
        [employeeCode, name, probationDate, basic, gross, ctc1, ctc2, ctc3, currentYearId, score, gradeValue]);
    }

    const employeeList = query('SELECT id, employee_code, employee_name, current_basic_pay, appraisal_score, appraisal_grade FROM employees ORDER BY id');
    employeeList.forEach((employee, index) => {
      const historyIncrement = 5 + (index % 4) * 1.5;
      const gross = Number(employee.current_basic_pay) * 1.4;
      run(`INSERT INTO salary_history (employee_id, financial_year_id, basic_pay, gross_salary, ctc_1, ctc_2, ctc_3, increment_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [employee.id, currentYearId, employee.current_basic_pay, gross, gross * 1.1, gross * 1.18, gross * 1.23, historyIncrement]);
      run(`INSERT INTO appraisal_history (employee_id, financial_year_id, appraisal_score, appraisal_grade, comments) VALUES (?, ?, ?, ?, ?);`,
        [employee.id, currentYearId, employee.appraisal_score, employee.appraisal_grade, 'Framework aligned annual appraisal completed.']);
      if (index % 3 === 0) {
        run(`INSERT INTO promotion_history (employee_id, previous_designation, new_designation, effective_date, comments) VALUES (?, ?, ?, ?, ?);`,
          [employee.id, 'Engineer', 'Senior Engineer', '2025-04-01', 'Promoted based on performance and leadership.']);
      }
    });

    const yearSet = query('SELECT * FROM financial_years WHERE year_name IN (?, ?, ?) ORDER BY year_name DESC', ['2025-26', '2024-25', '2023-24']);
    yearSet.forEach((yearRow, index) => {
      run(`INSERT INTO audit_log (user_id, action_type, entity_name, description, created_at) VALUES (?, ?, ?, ?, ?);`,
        [1, 'Create', 'Financial Year', `Initialized ${yearRow.year_name} configuration.`, new Date(Date.now() - index * 86400000).toISOString()]);
    });

    run(`INSERT INTO settings (setting_key, setting_value, description) VALUES
      ('company_name', 'TVS Sensing Solutions', 'Official company name'),
      ('default_currency', 'INR', 'Primary business currency'),
      ('review_cycle', 'Annual', 'Standard performance review cycle'),
      ('approval_limit', '15', 'Maximum simulation approval threshold');`);
  }

  // Ensure a final model selection exists
  const finalCount = Number(one('SELECT COUNT(*) AS count FROM final_model_selection')?.count || 0);
  if (finalCount === 0) {
    run('INSERT INTO final_model_selection (model_id, selected_by) VALUES (1, 1);');
  }
}

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS financial_years (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year_name TEXT NOT NULL,
      description TEXT,
      is_active INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT,
      role_name TEXT,
      department TEXT,
      status INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS grades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grade_value REAL NOT NULL,
      sequence INTEGER NOT NULL,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS performance_ranges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      min_score REAL NOT NULL,
      max_score REAL NOT NULL,
      sequence INTEGER NOT NULL,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS appraisal_matrix_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      starting_grade REAL NOT NULL,
      starting_increment REAL NOT NULL,
      horizontal_decrement REAL NOT NULL,
      vertical_decrement REAL NOT NULL,
      active_range_label TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS simulation_models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      formula TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_code TEXT NOT NULL UNIQUE,
      employee_name TEXT NOT NULL,
      date_of_probation TEXT,
      current_basic_pay REAL,
      current_gross_salary REAL,
      current_ctc_1 REAL,
      current_ctc_2 REAL,
      current_ctc_3 REAL,
      financial_year_id INTEGER,
      appraisal_score REAL,
      appraisal_grade REAL,
      status INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(financial_year_id) REFERENCES financial_years(id)
    );

    CREATE TABLE IF NOT EXISTS salary_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      financial_year_id INTEGER,
      basic_pay REAL,
      gross_salary REAL,
      ctc_1 REAL,
      ctc_2 REAL,
      ctc_3 REAL,
      increment_pct REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(employee_id) REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS promotion_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      previous_designation TEXT,
      new_designation TEXT,
      effective_date TEXT,
      comments TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(employee_id) REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS appraisal_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      financial_year_id INTEGER,
      appraisal_score REAL,
      appraisal_grade REAL,
      comments TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(employee_id) REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS salary_simulation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_id INTEGER,
      employee_id INTEGER,
      current_basic_pay REAL,
      suggested_increment_pct REAL,
      suggested_basic_pay REAL,
      suggested_gross_salary REAL,
      suggested_ctc REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(model_id) REFERENCES simulation_models(id),
      FOREIGN KEY(employee_id) REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS final_model_selection (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_id INTEGER,
      selected_by INTEGER,
      selected_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(model_id) REFERENCES simulation_models(id),
      FOREIGN KEY(selected_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action_type TEXT,
      entity_name TEXT,
      description TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT NOT NULL,
      setting_value TEXT,
      description TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  ensureSeedData();
}

function getEmployeeList({ search = '', financialYearId = null } = {}) {
  let sql = `
    SELECT e.*, fy.year_name,
      (SELECT sh.increment_pct FROM salary_history sh WHERE sh.employee_id = e.id ORDER BY sh.created_at DESC LIMIT 1) AS last_increment,
      (SELECT ph.new_designation FROM promotion_history ph WHERE ph.employee_id = e.id ORDER BY ph.effective_date DESC LIMIT 1) AS promotion_history
    FROM employees e
    LEFT JOIN financial_years fy ON fy.id = e.financial_year_id
    WHERE 1 = 1
  `;
  const params = [];

  if (search) {
    sql += ' AND (e.employee_code LIKE ? OR e.employee_name LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }

  if (financialYearId) {
    sql += ' AND e.financial_year_id = ?';
    params.push(financialYearId);
  }

  sql += ' ORDER BY e.employee_name ASC';
  return query(sql, params);
}

function getDashboardSummary() {
  const year = getCurrentYear();
  const yearId = year?.id || 1;

  const totalEmployees = Number(one('SELECT COUNT(*) AS count FROM employees WHERE financial_year_id = ?', [yearId])?.count || 0) || Number(one('SELECT COUNT(*) AS count FROM employees')?.count || 0);
  const activeEmployees = Number(one('SELECT COUNT(*) AS count FROM employees WHERE status = 1 AND financial_year_id = ?', [yearId])?.count || 0) || Number(one('SELECT COUNT(*) AS count FROM employees WHERE status = 1')?.count || 0);
  // No eligibility cut-off is configured by HR (the old hardcoded 'score >= 80' rule was invented): report null, not a guess.
  const eligibleEmployees = null;
  const completedAppraisals = Number(one('SELECT COUNT(*) AS count FROM appraisal_history WHERE financial_year_id = ?', [yearId])?.count || 0) || Number(one('SELECT COUNT(*) AS count FROM appraisal_history')?.count || 0);

  const totalBasicPay = Number(one('SELECT COALESCE(SUM(current_basic_pay), 0) AS total FROM employees WHERE financial_year_id = ?', [yearId])?.total || 0) || Number(one('SELECT COALESCE(SUM(current_basic_pay), 0) AS total FROM employees')?.total || 0);
  const totalGrossSalary = Number(one('SELECT COALESCE(SUM(current_gross_salary), 0) AS total FROM employees WHERE financial_year_id = ?', [yearId])?.total || 0) || Number(one('SELECT COALESCE(SUM(current_gross_salary), 0) AS total FROM employees')?.total || 0);
  const totalCtc = Number(one('SELECT COALESCE(SUM(current_ctc_1), 0) AS total FROM employees WHERE financial_year_id = ?', [yearId])?.total || 0) || Number(one('SELECT COALESCE(SUM(current_ctc_1), 0) AS total FROM employees')?.total || 0);

  const modelsCount = Number(one('SELECT COUNT(*) AS count FROM simulation_models WHERE is_active = 1')?.count || 0);
  const finalModelRow = one('SELECT sm.id AS model_id, sm.name AS model_name, fms.selected_at FROM final_model_selection fms LEFT JOIN simulation_models sm ON sm.id = fms.model_id ORDER BY fms.id DESC LIMIT 1');
  const finalModel = finalModelRow?.model_name || 'Balanced Growth';

  const currentExpenditure = [
    { label: 'Basic Pay', value: totalBasicPay, code: 'BASIC' },
    { label: 'Gross Salary', value: totalGrossSalary, code: 'GROSS' },
    { label: 'Total CTC', value: totalCtc, code: 'CTC' }
  ];

  const modelSummaries = []; // legacy salary_simulation summaries retired: the authoritative engine is sim.js (Model Creation / Salary Calculation)

  const gradeDistribution = query(`
    SELECT CAST(appraisal_grade AS TEXT) AS label, COUNT(*) AS count
    FROM employees
    WHERE financial_year_id = ?
    GROUP BY appraisal_grade
    ORDER BY appraisal_grade ASC
  `, [yearId]);

  // Distribution uses the same band lookup as the calculation engine (scale.bandFor), so scores in a gap are shown as
  // uncovered instead of disappearing from the chart.
  const rangeRows = query('SELECT * FROM performance_ranges WHERE is_active = 1 ORDER BY sequence ASC');
  const cov = scale.validateRanges(rangeRows);
  const empScores = query('SELECT appraisal_score FROM employees WHERE financial_year_id = ?', [yearId]);
  const performanceDistribution = cov.ranges.map((r) => ({ label: r.label, min_score: r.min, max_score: r.max, sequence: r.order + 1, count: 0 }));
  const unbanded = { label: 'Not covered by any configured range', min_score: null, max_score: null, sequence: 9999, count: 0, uncovered: true };
  const noScore = { label: 'No score', min_score: null, max_score: null, sequence: 10000, count: 0, uncovered: true };
  for (const e of empScores) {
    const b = scale.bandFor(e.appraisal_score, rangeRows, cov);
    if (b.error) { if (b.code === 'MISSING') noScore.count++; else unbanded.count++; continue; }
    const row = performanceDistribution.find((p) => p.label === b.label); if (row) row.count++;
  }
  if (unbanded.count) performanceDistribution.push(unbanded);
  if (noScore.count) performanceDistribution.push(noScore);

  return {
    year: year || { year_name: '2025-26', id: 1 },
    summary: {
      totalEmployees,
      activeEmployees,
      eligibleEmployees,
      completedAppraisals,
      totalBasicPay,
      totalGrossSalary,
      totalCtc,
      modelsCount,
      finalModel,
      finalModelId: finalModelRow?.model_id || 1,
      selectedAt: finalModelRow?.selected_at || null
    },
    currentExpenditure,
    modelSummaries,
    gradeDistribution,
    employeePerformance: performanceDistribution,
    rangeCoverage: { complete: cov.complete, gaps: cov.gaps, errors: cov.errors, summary: cov.summary },
  };
}

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ttf': 'font/ttf'
    };

    res.writeHead(200, { 'Content-Type': mimeTypes[extension] || 'application/octet-stream' });
    res.end(data);
  });
}

function handleApi(req, res, url) {
  const parsedUrl = new URL(req.url, 'http://localhost');
  const pathname = parsedUrl.pathname;

  if (pathname.startsWith('/api/sim/')) {
    sim.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/wizard/')) {
    wizard.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/matrix/')) {
    matrixApi.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/fin-compare/')) {
    finCompare.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/history/')) {
    historyReport.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/salary-calc/')) {
    salaryCalc.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/model-creation/')) {
    modelCreation.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/promo/')) {
    promoApi.handle(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/api/exec/')) {
    execDash.handle(req, res, parsedUrl);
    return;
  }

  if (pathname === '/api/dashboard') {
    writeJson(res, 200, getDashboardSummary());
    return;
  }

  if (pathname === '/api/financial-years') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          if (!payload.year_name) {
            writeJson(res, 400, { error: 'Financial year is required.' });
            return;
          }
          if (payload.is_active) {
            run('UPDATE financial_years SET is_active = 0');
          }
          const result = run(`INSERT INTO financial_years (year_name, description, is_active) VALUES (?, ?, ?);`, [payload.year_name, payload.description || '', payload.is_active ? 1 : 0]);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const years = query('SELECT * FROM financial_years ORDER BY year_name DESC');
    writeJson(res, 200, { years });
    return;
  }

  if (pathname === '/api/financial-years/activate' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        run('UPDATE financial_years SET is_active = 0');
        run('UPDATE financial_years SET is_active = 1 WHERE id = ?', [payload.id]);
        writeJson(res, 200, { success: true });
      } catch (error) {
        writeJson(res, 500, { error: error.message });
      }
    });
    return;
  }

  if (pathname === '/api/users') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = run(`INSERT INTO users (full_name, email, role_name, department, status) VALUES (?, ?, ?, ?, ?);`, [payload.full_name || 'New User', payload.email || 'noreply@company.com', payload.role_name || 'Analyst', payload.department || 'Operations', payload.status === undefined ? 1 : Number(payload.status)]);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const users = query('SELECT * FROM users ORDER BY full_name ASC');
    writeJson(res, 200, { users });
    return;
  }

  if (pathname === '/api/grades') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const gradeValue = normalizeGradeValue(payload.grade_value);
          if (gradeValue === null) {
            writeJson(res, 400, { error: 'Grade value is required and must be a number (for example 2.4).' });
            return;
          }
          if (Number(payload.grade_value) !== gradeValue) {
            writeJson(res, 400, { error: `Grade ${payload.grade_value} has more than one decimal place; grades are configured in steps of 0.1.` });
            return;
          }
          if (one('SELECT id FROM grades WHERE ROUND(grade_value, 1) = ?', [gradeValue])) {
            writeJson(res, 409, { error: `Grade ${scale.fmtGrade(gradeValue)} already exists in the grade master.` });
            return;
          }
          const result = run(`INSERT INTO grades (grade_value, sequence, is_active) VALUES (?, ?, ?);`, [gradeValue, Number(payload.sequence || 1), payload.is_active === undefined ? 1 : Number(payload.is_active)]);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const grades = query('SELECT * FROM grades ORDER BY sequence ASC');
    writeJson(res, 200, { grades });
    return;
  }

  if (pathname === '/api/performance-ranges') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const label = String(payload.label || '').trim();
          const min = payload.min_score === '' || payload.min_score === null || payload.min_score === undefined ? NaN : Number(payload.min_score);
          const max = payload.max_score === '' || payload.max_score === null || payload.max_score === undefined ? NaN : Number(payload.max_score);
          const problems = [];
          if (!label) problems.push('Label is required.');
          if (!Number.isFinite(min)) problems.push('Minimum score is required and must be a number.');
          if (!Number.isFinite(max)) problems.push('Maximum score is required and must be a number.');
          if (Number.isFinite(min) && Number.isFinite(max)) {
            if (min < 0 || max > 100) problems.push('Scores must be within 0-100.');
            if (min > max) problems.push(`Minimum (${min}) is greater than maximum (${max}).`);
          }
          const active = payload.is_active === undefined ? 1 : (Number(payload.is_active) ? 1 : 0);
          if (!problems.length && active) {
            const clash = query('SELECT label, min_score, max_score FROM performance_ranges WHERE is_active = 1').find((r) => min <= Number(r.max_score) && max >= Number(r.min_score));
            if (clash) problems.push(`Overlaps the existing range "${clash.label}" (${clash.min_score}-${clash.max_score}); every score must fall in exactly one range.`);
            if (!problems.length && query('SELECT id FROM performance_ranges WHERE is_active = 1 AND label = ?', [label]).length) problems.push(`A range labelled "${label}" already exists.`);
          }
          if (problems.length) { writeJson(res, 400, { error: problems.join(' '), problems }); return; }
          const range = { label, min_score: min, max_score: max, sequence: Number.isFinite(Number(payload.sequence)) && payload.sequence !== '' ? Number(payload.sequence) : 1, is_active: active };
          const result = run(`INSERT INTO performance_ranges (label, min_score, max_score, sequence, is_active) VALUES (?, ?, ?, ?, ?);`, [range.label, range.min_score, range.max_score, range.sequence, range.is_active]);
          const cov = scale.validateRanges(query('SELECT * FROM performance_ranges WHERE is_active = 1'));
          writeJson(res, 200, { success: true, id: result.lastInsertRowid, rangeCoverage: { complete: cov.complete, gaps: cov.gaps, summary: cov.summary }, note: 'Matrices generated before this change keep their own copy of the ranges: regenerate the matrix (Appraisal Matrix / Model Creation) so calculations use the new range.' });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const ranges = query('SELECT * FROM performance_ranges ORDER BY sequence ASC');
    const cov = scale.validateRanges(ranges.filter((r) => r.is_active !== 0));
    writeJson(res, 200, { ranges, rangeCoverage: { complete: cov.complete, gaps: cov.gaps, fractionalGaps: cov.fractionalGaps, errors: cov.errors, summary: cov.summary } });
    return;
  }

  if (pathname === '/api/matrix-config') {
    writeJson(res, 410, { error: 'Retired: the legacy matrix generator is removed. Use the controlled matrix workflow under /api/matrix/ (generate, save, submit, approve).' });
    return;
  }

  if (pathname === '/api/models') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = run(`INSERT INTO simulation_models (name, description, formula, is_active) VALUES (?, ?, ?, ?);`, [payload.name || 'New model', payload.description || '', payload.formula || 'Standard formula', 1]);
          // Only the record is stored. Increments are calculated by the authoritative engine (sim.js) through
          // Model Creation / Salary Calculation; the legacy invented-multiplier engine is removed.
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const models = query('SELECT * FROM simulation_models WHERE is_active = 1 ORDER BY id ASC');
    writeJson(res, 200, { models });
    return;
  }

  if (pathname === '/api/employee-master') {
    if (req.method === 'POST') {
      writeJson(res, 409, { error: 'Employees cannot be created here: employee, salary and promotion data come only from the imported company files (Salary History / Data Import).' });
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const p = JSON.parse(body || '{}');
          const year = getCurrentYear();
          const basic = Number(p.current_basic_pay || 40000);
          const gross = Number(p.current_gross_salary || basic * 1.4);
          const ctc1 = Number(p.current_ctc_1 || gross * 1.15);
          const ctc2 = Number(p.current_ctc_2 || ctc1 * 1.08);
          const ctc3 = Number(p.current_ctc_3 || ctc2 * 1.05);
          const result = run(`INSERT INTO employees (employee_code, employee_name, date_of_probation, current_basic_pay, current_gross_salary, current_ctc_1, current_ctc_2, current_ctc_3, financial_year_id, appraisal_score, appraisal_grade, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1);`,
            [p.employee_code, p.employee_name, p.date_of_probation || '2023-01-01', basic, gross, ctc1, ctc2, ctc3, year?.id || 1, Number(p.appraisal_score || 85), Number(p.appraisal_grade || 2.5)]);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const search = parsedUrl.searchParams.get('search') || '';
    const yearId = parsedUrl.searchParams.get('financialYearId');
    const employees = getEmployeeList({ search, financialYearId: yearId ? Number(yearId) : null });
    writeJson(res, 200, { employees });
    return;
  }

  if (pathname === '/api/salary-history') {
    const history = query(`
      SELECT sh.*, e.employee_code, e.employee_name, e.appraisal_score, e.appraisal_grade, fy.year_name
      FROM salary_history sh
      JOIN employees e ON e.id = sh.employee_id
      LEFT JOIN financial_years fy ON fy.id = sh.financial_year_id
      ORDER BY sh.id DESC
    `);
    writeJson(res, 200, { history });
    return;
  }

  if (pathname === '/api/promotion-history') {
    if (req.method === 'POST') {
      writeJson(res, 409, { error: 'Promotions cannot be created here: employee, salary and promotion data come only from the imported company files (Salary History / Data Import).' });
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = run(`INSERT INTO promotion_history (employee_id, previous_designation, new_designation, effective_date, comments) VALUES (?, ?, ?, ?, ?);`,
            [payload.employee_id, payload.previous_designation, payload.new_designation, payload.effective_date || new Date().toISOString().split('T')[0], payload.comments || 'Promotion granted']);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const promotions = query(`
      SELECT ph.*, e.employee_code, e.employee_name, e.appraisal_grade
      FROM promotion_history ph
      JOIN employees e ON e.id = ph.employee_id
      ORDER BY ph.effective_date DESC
    `);
    writeJson(res, 200, { promotions });
    return;
  }

  if (pathname === '/api/appraisal-history') {
    const appraisals = query(`
      SELECT ah.*, e.employee_code, e.employee_name, fy.year_name
      FROM appraisal_history ah
      JOIN employees e ON e.id = ah.employee_id
      LEFT JOIN financial_years fy ON fy.id = ah.financial_year_id
      ORDER BY ah.id DESC
    `);
    writeJson(res, 200, { appraisals });
    return;
  }

  if (pathname === '/api/reporting') {
    const year = getCurrentYear();
    const employees = query(`
      SELECT e.employee_name, e.appraisal_score, e.appraisal_grade,
             COALESCE((SELECT MAX(p.h) FROM (SELECT sh.increment_pct AS h FROM salary_history sh WHERE sh.employee_id = e.id) p), 0) AS last_increment
      FROM employees e
      WHERE e.financial_year_id = ?
      ORDER BY e.employee_name ASC
    `, [year?.id || 0]);
    writeJson(res, 200, { employees });
    return;
  }

  if (pathname === '/api/comparison') {
    writeJson(res, 410, { error: 'Retired: this comparison came from the removed legacy engine (invented Gross x1.4 / CTC x1.6 / default 10% multipliers). Use /api/fin-compare/ (Financial Comparison) or /api/salary-calc/.' });
    return;
  }

  if (pathname === '/api/increment-orders') {
    writeJson(res, 410, { error: 'Retired: these orders came from the removed legacy engine (invented Gross x1.4 / CTC x1.6 / default 10% multipliers). Use /api/sim/orders (approved-model snapshot).' });
    return;
  }

  if (pathname === '/api/audit-log') {
    const logs = query('SELECT al.*, u.full_name AS user_name FROM audit_log al LEFT JOIN users u ON u.id = al.user_id ORDER BY al.created_at DESC LIMIT 50');
    writeJson(res, 200, { logs });
    return;
  }

  if (pathname === '/api/settings') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = run(`INSERT INTO settings (setting_key, setting_value, description) VALUES (?, ?, ?);`, [payload.setting_key || 'new_setting', payload.setting_value || '', payload.description || '']);
          writeJson(res, 200, { success: true, id: result.lastInsertRowid });
        } catch (error) {
          writeJson(res, 500, { error: error.message });
        }
      });
      return;
    }

    const settings = query('SELECT * FROM settings ORDER BY id ASC');
    writeJson(res, 200, { settings });
    return;
  }

  if (pathname === '/api/simulate') {
    writeJson(res, 410, { error: 'Retired: this simulation came from the removed legacy engine (invented Gross x1.4 / CTC x1.6 / default 10% multipliers). Use /api/salary-calc/ (Salary Calculation) or /api/sim/.' });
    return;
  }

  if (pathname === '/api/final-model' && req.method === 'POST') {
    {
      const gate = sim.readiness();
      if (!gate.ready) {
        writeJson(res, 409, { error: !gate.total ? 'Blocked: salary data is pending - no salary records have been imported.' : `Blocked: ${gate.total - gate.readyCount} of ${gate.total} employees in the imported salary data are incomplete (missing grade, appraisal score or essential salary values). Complete the data before final model selection or increment orders.`, blocking: gate.blocking });
        return;
      }
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const modelId = Number(payload.modelId || 1);
        const userId = Number(payload.userId || 1);
        run('INSERT INTO final_model_selection (model_id, selected_by) VALUES (?, ?);', [modelId, userId]);
        const model = one('SELECT * FROM simulation_models WHERE id = ?', [modelId]);
        run(`INSERT INTO audit_log (user_id, action_type, entity_name, description) VALUES (?, 'Update', 'Final Model Selection', ?);`,
          [userId, `Approved and locked final simulation model: ${model?.name || modelId}`]);
        writeJson(res, 200, { success: true, model });
      } catch (error) {
        writeJson(res, 500, { error: error.message });
      }
    });
    return;
  }

  writeJson(res, 404, { error: 'API route not found.' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname);
    return;
  }

  if (pathname === '/') {
    serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    return;
  }

  const safePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
    serveFile(res, safePath);
    return;
  }

  serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
});

initDatabase();

{
  const cov = scale.validateRanges(query('SELECT * FROM performance_ranges WHERE is_active = 1'));
  if (!cov.complete) console.warn('[config] Performance ranges do not cover the score scale: ' + cov.summary + ' - employees with these scores cannot be calculated until HR configures the ranges.');
}
sim.syncLegacyReadModel(); // older tables are a derived copy of the imported source tables (single source of truth)

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`TVS Appraisal Simulation System running at http://localhost:${PORT}`);
});
