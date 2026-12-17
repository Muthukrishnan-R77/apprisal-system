# Phase 1 – Book8.xlsx Analysis and Pre-Implementation Package

Source: `C:\Users\muthu\Downloads\Book8.xlsx` (38,580 bytes). Not modified.

## Existing application (inspected)

- Express + better-sqlite3 (SQLite file `data/appraisal.db`), vanilla JS frontend (`public/`), ~1,000 line `server.js`.
- Its schema is **generic** and does not match Book8: `employees` has flattened `current_basic_pay / gross / ctc_1..3`; `salary_history` keeps only 5 of the 34 Sheet1 columns; `promotion_history` uses designations, not grades; no import module, no reconciliation, no model/increment-type/component fields, no manual-override or order tables.
- Conclusion: keep Express + the UI shell, **replace the data layer** with a Book8-faithful schema (below).

## A. Source Excel -> database mapping

| Sheet | Actual layout | Target table | Notes |
|---|---|---|---|
| Sheet1 | Row 1 = title `emp_ctc`, row 2 blank, **row 3 = header**, rows 4-36 data (33 records) | `src_salary_history` | all 34 columns kept with source names; stored as-is |
| DATE OR PROBATION | header row 1, 139 records | `src_employee_master` | `DOP` is an Excel serial number (e.g. 42742); `grade` is text ("2.1") |
| PROMOTION | header row 1, 621 records | `src_promotion_history` | `increment_date` contains `" Present"` (leading space); grades are text |
| Sheet4 | empty | none | ignored, left for future |

Design rules: every source column stored verbatim as TEXT (`raw_*`) plus a typed/parsed shadow column (`dop_date`, numeric salary fields, `grade_num`); `Increment_Date` and `increment_date` are **never** converted - labels like `2008-09 (1)`, `2008-09 (2)`, ` Present` stay exactly as imported; each row carries `import_batch_id`, `source_sheet`, `source_row`, and a row hash for idempotent re-import (same hash = skipped, no duplicate).

## B. Validation and reconciliation (measured on the real file)

| Check | Result |
|---|---|
| Employee master records | 139 (139 distinct codes) |
| Salary history records | 33, only **2 distinct codes: 6007, 6008** |
| Salary codes found in master | **0 of 2** -> both unmatched (kept, flagged) |
| Promotion records | 621, **166 distinct codes** |
| Promotion codes in master | 117 matched, **49 unmatched** (kept, flagged) |
| Salary `Increment_Date` labels | 2005-06 ... 2025-26 incl. `2008-09 (1)` and `2008-09 (2)` - preserved |
| Master grade values | 0.0, 1.2-1.8, 2.1-2.5, **3.0, 9.9** (outside the 1.0-2.9 range - grade list must be configurable) |
| Salary `rank` values | 76-99 plus blanks (see open question U1) |
| Salary `DOP` | text like `10/1/2013` (ambiguous d/m vs m/d), whereas master DOP is an Excel serial |

Important consequence: since 6007/6008 are not in the master, **the simulation has no employee with both a master record and a current salary record**. Simulation needs either a Sheet1 export covering the 139 master employees, or an approved rule for using unmatched salary rows (U2). I will not fabricate a link.

Still to be produced by the import module itself (needs the code): exact duplicate rows, blank/non-numeric salary cells, whitespace-code variants, and the downloadable reconciliation report.

## C. Proposed database structure (summary)

- **Import**: `import_batches`, `import_errors`, `src_employee_master`, `src_salary_history` (34 cols), `src_promotion_history`.
- **Config (versioned per financial year)**: `financial_years`, `grade_scale`, `score_ranges` (min/max with inclusive-low/exclusive-high rule, overlap validation), `matrix_configs` (start grade, start increment, horizontal and vertical decrement, version), `matrix_cells`, `increment_models` (name, type PERCENT|FIXED, value, salary component, FY, active), `component_rules` (which component a model applies to, pending HR approval).
- **Results**: `simulation_runs`, `simulation_results` (per employee x model, decimal stored as integer paise / `decimal.js` in code), `model_selections`, `salary_overrides` (original, revised, reason, user, date), `increment_orders`.
- **Governance**: `users`, `roles`, `audit_log`; no table is ever updated in place for a closed financial year.

## D. Screen design (nav order)

Dashboard - Import & Reconciliation - Employee Master (+detail drawer with salary/promotion links) - Salary History (main table + expandable 34-column detail, FY compare, Excel/PDF export) - Promotion History - Appraisal Configuration - Matrix (generate/preview/save/versions) - Increment Models - Simulation (CURRENT vs PROPOSED, dynamic model columns, totals) - Financial Comparison - Final Selection - Manual Modification - Increment Orders - Financial Years - Audit/Users. Theme: #0076BC / #F3F7FA / #FFFFFF / #16415F, no black anywhere (existing CSS to be scanned and fixed).

## E. Unresolved business rules (need HR decision)

- **U1** What does `rank` mean? Not used as appraisal score until confirmed. Where does each employee's performance score come from (import column, manual entry)?
- **U2** Salary rows exist only for 6007/6008, who are not in the master. Provide the complete Sheet1, or approve using unmatched rows?
- **U3** Matrix vs model: is the matrix % the increment and the model only a base/cap, or are they separate alternatives? (Must not apply % twice.)
- **U4** Which component does each model raise (Basic, CTC1/2/3)? Do Gross, PF, ESI, Bonus, CTC recalc from the new Basic, and by which formulas? Does a fixed amount go to one component or split?
- **U5** Matrix: is a "row" a score band and "column" a grade step, and does the matrix start at the top grade (2.9) and run down? How are grades 0.0/3.0/9.9 treated?
- **U6** Rounding rule (to rupee? to 10?) and the effective date of increments.
- **U7** `Increment_Date` duplicates `2008-09 (1)/(2)`: keep as separate records (assumed).
- **U8** Which DOP format is correct for Sheet1 (d/m/Y or m/d/Y)?
- **U9** Roles and who approves model selection.

## Environment blockers found (need your decision)

1. `npm install` fails: npm is configured with `script-shell=powershell.exe` (Windows PowerShell 5.1 cannot parse `prebuild-install || node-gyp rebuild`) and spawning `cmd.exe` as a workaround is blocked in this session (EPERM). So the native `better-sqlite3` cannot be built here. `express` and `xlsx` installed fine (pure JS).
2. The server already answering on port 3000 (PID 38548) is not running from this folder (no `node_modules` here).
3. Your spec recommends React + SQL Server; the project is Express + SQLite. The spec also says not to replace the architecture unnecessarily.

## Addendum - screenshot vs workbook comparison

- Employee Master: 8 headers in the screenshot match Book8.xlsx exactly (same names, order, case).
- Salary History: all 34 headers match exactly; header sits on Excel row 4 in the screenshot (row 3 of the data range, below the `emp_ctc` title).
- Master DOP is stored as an Excel serial; 42742 displays as 7/1/2017, so display format is **d/m/yyyy**. 17 master rows carry the placeholder 9/9/9999 (serial ~2958352+) = "unknown DOP"; kept as-is, flagged, not shown as a real date.
- Salary rows: 6007 = 12 records, 6008 = 21. 6 rows have no Basic and 5 have no CTC1 (older years 2005-06...2009-10 carry only Gross/Increment %). Kept as-is; blanks are not zeros.
- Salary `Basic` is stored as text in some cells and numbers elsewhere (Gross is numeric) - parser must coerce without altering the stored source value.
- Promotion: 7 exact duplicate rows, 142 `Present` rows, 22 master employees with no promotion rows.
- Master: no blank cells in any of the 8 columns; 13 departments, 2 cost types, grades 0.0 (7), 9.9 (9), 3.0 (1) outside 1.0-2.9.
