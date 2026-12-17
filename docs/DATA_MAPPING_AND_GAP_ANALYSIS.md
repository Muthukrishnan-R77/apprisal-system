# Data Mapping and Gap Analysis (Phase 1)

Reference workbook: `Book8 (4).xlsx`. Project analysed: `e:\apraisal system19`. The analysis itself changed no code or data. Sections 3 and 4 were updated on 30 Nov 2026 after the first corrections (see `TEST_REPORT.md`).
The workbook import below was a **preview only**, run on a throwaway copy of the database.

## 1. Workbook contents

| Sheet | Module | Data rows | Employees | Notes |
|---|---|---|---|---|
| Sheet1 (`emp_ctc`) | Salary history | 33 | 2 (6007: 12 rows, 6008: 21 rows) | Headings are on Excel row 4; data is on rows 5-37. 253 cells contain the text `NULL`. |
| DATE OR PROBATION | Employee master | 139 | 139 unique codes | 17 DOP values are 9999-09-09. 9 rows have grade 9.9 and 7 have grade 0.0. |
| PROMOTION | Promotion history | 621 | 166 | 142 rows say `Present`. 7 rows repeat a code + year. |
| Sheet4 | not used | 0 | - | Empty. |

Linking results:
- 6007 and 6008 are **not** in the employee master, so none of the 139 master employees has salary history.
- 49 promotion codes (87 rows) are not in the employee master.
- 6 salary rows have no Basic, PF, ESI, Bonus or monthly CTC. 5 have no CTC1, CTC2 or CTC3.
- 6008 has two rows for 2008-09, labelled `2008-09 (1)` and `2008-09 (2)`.

### Difference between the brief and the workbook
The brief says there is no rank column. **Sheet1 does have a `rank` column** (34 columns in total, also including `DOP`, `Active` and `no_of_person`).
It is filled in 20 of 33 rows (blank in 13) with values between 76 and 99, and the values change by year. The file does not say whether this is a rank or a score.
Until the company confirms, it should be stored as **Employee Rank** only, and never used as an appraisal score.

## 2. Data mapping

Employee code is stored as text everywhere. Blank and `NULL` mean "missing", never zero.

### Sheet1 -> `src_salary_history` (one row per employee per year, all kept)
| Workbook column | Database column | Rule |
|---|---|---|
| EmpCode | EmpCode | text, link key |
| Increment_Date | Increment_Date | financial-year label, kept as supplied |
| Basic, DA, Basic + DA, HRA, Edn, Medi, Conv, Wash, Spl, PDA, Gross, PF, ESI, Bonus, CTC | same names | numeric or missing |
| Incre_amt, Incre_Per, c1/c2/c3_Incre_amt, c1/c2/c3_Incre_per | same names | historical values; not used to derive formulas |
| EmpName, DOP, Active, no_of_person | same names | as supplied |
| CTC1, CTC2, CTC3, CTCOthers | same names | three separate values, never mixed |
| rank | rank | Employee Rank only (see above) |
| *(not in workbook)* | appraisal score | **new**: separate store, filled only from a company-supplied file |

### DATE OR PROBATION -> `src_employee_master`
| Workbook column | Database column | Rule |
|---|---|---|
| empcode | empcode | text; must become unique |
| NAME, grade, Qualification, Dept, Dept_category, cost_type | same names | grade 0.0 and 9.9 are to be flagged for confirmation |
| DOP | DOP, dop_iso, dop_placeholder | 9999-09-09 is stored as "unknown" |
| *(not in workbook)* | active/inactive status, grade and department history | **new** |

### PROMOTION -> `src_promotion_history`
| Workbook column | Database column | Rule |
|---|---|---|
| empcode | empcode | text; unmatched codes are kept and reported |
| increment_date | increment_date, is_present | `Present` is flagged, not read as a date |
| grade | grade | previous and revised grade are derived by ordering years; a row creates no salary increment |

### Importer preview result
| Sheet | Read | Would add | Failed |
|---|---|---|---|
| Salary | 33 | 33 | 0 |
| Master | 139 | 139 | 0 |
| Promotion | 621 | 621 | 0 |

It reported 17 DOP placeholders, 49 unmatched promotion employees and 6 missing Basic values.
The preview ran against the current database, which also holds the 30 rows from the two recently supplied CSV files.

## 3. Salary formulas

`scripts/test_calc.js`: **20 passed, 0 failed**. This covers `calc.js` only, not the matrix and increment code in `sim.js`.

### Workbook rows against the formulas (rows with the needed values)
| Check | Rows matching |
|---|---|
| Basic + DA; Gross = sum of components; CTC = Gross + PF + ESI + Bonus | 27/27 each |
| PF = 12% x (Basic + DA) | **27/27** |
| PF = 12% x Basic, maximum 1800 | 1/27 |
| CTC1 = monthly CTC x 12, rounded to the rupee | **23/27** exact; 27/27 within Rs 12 |
| CTC1 = monthly CTC x 12 to the paisa | 8/27 |
| Tested ESI and Bonus percentage candidates | at most 1/27: no rule established |
| CTC2 / CTC3 as a constant ratio or constant gap to CTC1 | not established |

The two recent CSV files follow different PF and CTC patterns from this workbook. These checks are validation only; no formula should be derived from them.

### Earlier departures from the original calculation (made by the assistant)
| Change | Status on 30 Nov 2026 |
|---|---|
| CTC1 changed to paisa precision | Reverted. `calc.js` matches the one in `apraisal system18.zip`. |
| `rank` used as appraisal score with a "out of 5" scale | Removed. Separate `appraisal_score` field added. The two old settings rows remain in the database but are not read. |
| Fixed-value modules require a score | Now: no score needed when the module's matrix gives the same amount for every score. A score-banded matrix still needs a genuine score. **HR to confirm.** |
| Modules labelled by list position | Fixed: saved module name is used. |
| Import / reconciliation, formula approval and wizard screens unreachable | **Still open.** |

### Which version is "original"
No original ZIP was attached. `apraisal system18.zip` (18 Nov) is **assumed** to be the original; this is not confirmed.
`calc.js` was compared with it. `sim.js` has not been compared line by line.

## 4. Gap analysis

"Exists" means present in the code. It does not mean it was re-tested in this phase.

| Brief section | Status | Main gaps |
|---|---|---|
| 2-3 Workbook import and validation | Partial | Importer reads all sheets. No Excel validation report with row, column, correction and status; several listed checks need confirming. |
| 4 Employee management | Partial | No single employee profile; no active/inactive or grade/department history; employee code uniqueness not enforced by the database. |
| 5-6 Calculation engine, CTC1/2/3 | Partial | Separate CTC values exist. Restore the items in section 3. CTC2/CTC3, ESI and Bonus rules are configuration choices the workbook does not prove. |
| 7 Rank, score, grade | Partial | Rank and score are separate. Score import exists as a server function with preview; it has no screen yet. |
| 8 Model Creation | Mostly exists | Labels by position (item 4). |
| 9 Bulk simulation | Partial | Search, filters and pagination exist. No separate "missing salary / score / configuration" counts. Only tested with very small data; inserts are per row and some checks reread whole tables, so large volumes need work and testing. |
| 10 Promotions | Partial | Page and dashboard exist; needs the profile view, report and export checks. |
| 11 Five navigation tabs | Not met | 18 tabs today. |
| 12 Database and performance | Partial | Employee-code indexes exist (`promo.js`). Need an appraisal score table, uniqueness constraints, migrations and bulk operations. |
| 13 Import / export | Partial | Some previews exist. No appraisal score import, templates, downloadable rejection report or controlled update mode. |
| 14 Executive dashboard | Exists, not audited | Check every figure against the database. |
| 15 Approval and orders | Partial | Select, confirm, approve and orders exist. Check submit-for-approval, PDF/Excel export, and remove TEST wording from production letters. |
| 16 Automated tests | Partial | Only the `calc.js` tests are in the project. |
| 17 Deliverables | Not started | ZIP, migrations, templates, reports, instructions. |

### Proposed five tabs (nothing deleted; screens move under a tab)
| Tab | Contains |
|---|---|
| Executive Dashboard | Dashboard, Financial Comparison, Audit History |
| Employee Master | Profiles, Salary / Promotion / Appraisal History, imports, Financial Year, Users, Settings |
| Model Creation | Model Creation, Appraisal Configuration, Dynamic Matrix, Increment Model Config, formula settings and HR approval |
| Salary Simulation | Calculation results, Module Comparison |
| Final Approval & Increment Orders | Final Model Selection, approval history, Increment Orders |

## 5. Implementation order
1. Restore the original formula behaviour and separate rank from appraisal score; add engine tests, including `sim.js`. **Done.**
2. Database migration (appraisal score table, constraints, indexes), tested on a copy.
3. Imports: preview, validation report, templates, safe re-import.
4. Bulk calculation and tests with generated 100 / 500 / 1,000 / 5,000 employee **test-only** data in a separate database.
5. Five-tab navigation and employee profile.
6. Dashboard audit, approval and order generation.
7. Test report, instructions and project ZIP.

## 6. Decisions needed
1. Is `apraisal system18.zip` the original source for the formulas? If not, which file?
2. What does the workbook's `rank` column (76-99) mean?
3. Which data should the live database hold: the workbook, the two recent CSV files, or both? Importing the workbook would add to the current data.
4. For a fixed-value module: one amount for everyone (no score needed), or an amount by score and grade from its matrix?
5. Where will genuine appraisal scores come from, and on what scale?
