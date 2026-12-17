# Test report - 30 November 2026

## Automated tests: 31 passed, 0 failed
Run: `node tests/run_tests.js "<company workbook.xlsx>" --scale=100,500,1000,5000,10000`
Workbook used: `Book8 (4).xlsx`. A file named `Book8 (4)(1).xlsx` was not found; the other Book8 copies found in Downloads were byte-identical.
The tests run on a temporary copy of the database with company data removed. They do not write to the live database.

| Area | Covered |
|---|---|
| Formulas | `calc.js` matches the assumed original; the 20 existing formula tests pass; one worked case checks Basic, Basic + DA, Gross, PF, ESI, Bonus, monthly CTC, CTC1, CTC2, CTC3 |
| Import | 33 salary / 139 master / 621 promotion rows; 34 columns compared value by value; Excel row numbers; several years per employee; unmatched codes; 9999 DOP; "Present"; re-import adds nothing |
| Rank and score | rank never used as score; changing rank changes no result; score import preview, rejection and no overwrite by default |
| Simulation | percentage and value modules; missing score; missing salary; unmatched code; invalid grade; history unchanged; no duplicate results; permanent module names |

CTC2 and CTC3 are checked against the configured method (the current gap to CTC1 is carried forward). The workbook does not prove that rule.

## Scale (generated test-only employees, one module, this PC, single run)
| Generated employees | Total eligible in run | Calculation | One results page |
|---|---|---|---|
| 100 | 244 | 0.1 s | under 0.1 s |
| 500 | 644 | 0.6 s | 0.1 s |
| 1,000 | 1,144 | 2.2 s | 0.3 s |
| 5,000 | 5,144 | 11.3 s | 0.9 s |
| 10,000 | 10,144 | 9.3 s | 1.4 s |

Not measured: browser rendering, import speed, export speed, several users at once, memory use. Timings varied between sizes.
Sizes above 10,000 were not tested.

## Bug found by these tests and fixed
The workbook import stored Excel row numbers one too low when a sheet's used range did not start on row 1.

## Browser check (headless Chrome, live data, no saving actions)
Dashboard, Employee Master, Model Creation, Salary Simulation, Module Comparison, Appraisal History, Financial Comparison,
Final Model Selection and Salary History loaded with no script errors. Buttons, imports, exports and approvals were not exercised.
Fixed: Salary Simulation showed ₹0 totals when nothing was calculated; it now shows a dash.

## Database migration
`node scripts/migrate_rank_score.js` (stop the server first). Tried twice on a copy, then run on the live database:
backup written to `data/backups/`, one empty column added, row counts unchanged, integrity check ok.
Rollback steps are in the script header; **the rollback itself has not been tested**.

## Not covered by tests
Employee Master editing, promotion screens, module comparison totals, dashboard figures, approval, increment orders, exports.

## Files changed in this round
`calc.js`, `sim.js`, `salarycalc.js`, `public/pages.js`, `public/salarycalc.js`, `public/salarycalc.css`,
`public/modulecomparison.js`, `public/fincompare.js`; new: `tests/run_tests.js`, `scripts/migrate_rank_score.js`, `scripts/workbook_reports.js`.
Previous versions: `data/backups/phase1_before_master_brief/`.

## Update (later on 30 November 2026): missing data on Salary Simulation
Latest automated run: **35 passed, 0 failed** (includes 4 new tests).

Fixed:
- Rows that could not be calculated showed blank current salary and employee rank although both were stored.
- Basic and Gross totals showed ₹0 when nothing was calculated.
- Rows waiting for data were labelled "failed" or "calculation errors".
- Added "Add the Missing Data": download a list of employees to fill, preview the file, confirm, recalculate. Employee list uploads with a blank grade are blocked,
  because a saved employee is never overwritten by a later upload.

Browser check on a separate copy of the app with test-only grades: download, blank-grade block, preview, import and recalculation worked for the grade list
(rows then showed "Missing Appraisal Score"). The appraisal score upload was not exercised in the browser (its server function is covered by automated tests).

Scale timings from the latest run, which differ widely from the first run above and were not investigated:
100: 0.1 s; 500: 2.7 s; 1,000: 7.4 s; 5,000: 21.0 s; 10,000: **73.3 s** (one results page 13.0 s). Earlier run at 10,000: 9.3 s (page 1.4 s).

Also changed: `public/index.html`. Previous versions: `data/backups/before_missing_data_panel/`.
