# Data Consistency Report (2026-11-17)

Single source of truth: the imported tables `src_employee_master`, `src_salary_history`, `src_promotion_history`.
Backup taken before the audit: `data/backups/appraisal_2026-11-17T05-00-04-762Z_before_consistency_audit.db`.
Live check: `GET /api/sim/consistency`.

## Where each page reads from (after the fix)

| Page | Source |
|---|---|
| Employee Master | `src_employee_master` + latest `src_salary_history` row (new renderer, `/api/sim/employee-master`) |
| Salary History | `src_salary_history` (`/api/sim/salary-history`) |
| Promotion History | `src_promotion_history` (`/api/sim/promotion-history`) |
| Appraisal History | `src_salary_history.rank` + master grade (`/api/sim/appraisal-history`) |
| Dynamic Appraisal Matrix | matrix config tables; employee selector from the derived employee table |
| Salary Simulation | `src_*` via the simulation engine (`/api/sim/run`) |
| Financial Comparison | same simulation engine (`/api/sim/comparison`) |
| Dashboard / Reporting | legacy tables `employees`, `salary_history`, `appraisal_history`, which are now a DERIVED copy of `src_*`, rebuilt at every server start and after every import |

## What was wrong
Employee Master, Promotion History, Appraisal History, Financial Comparison and the Dashboard read seeded sample tables
(12 employees TVS-1001..1012 with invented salaries, scores, grades, "Engineer -> Senior Engineer" promotions) while
Salary History and Salary Simulation read the imported data. The old pages also displayed invented defaults
(grade 2.5, "Completed & Signed", ctc x1.08, etc.) and the legacy simulation engine invented Gross/CTC (x1.4, x1.6).

## What was changed
* Seeded rows removed from `employees`, `salary_history`, `appraisal_history`, `promotion_history`, `salary_simulation`
  (12 seeded employees; logged in Audit History). Source: `ensureSeedData()` in server.js.
* Those tables are rebuilt from `src_*` (blank stays NULL; no promotions created).
* Legacy "Add employee" / "Add promotion" POST endpoints refuse (409) - they created invented records.
* The legacy start-up pre-population of `salary_simulation` (invented formulas) is disabled.
* Four pages rewritten to show real values only ("not provided", "unavailable", "Pending").
* Not touched: the 139 Book8 master records, 621 promotion records, models, settings, matrix, ranges, formulas.

## Matches (all PASS)
| Check | Result |
|---|---|
| Salary records | 10 |
| Employees | 7001 ARUN KUMAR, 7002 PRIYA DEVI, 7003 KARTHIK RAJ, 7004 MEENA S, 7005 SURESH B |
| Employee Master contains all five; names equal salary-history names | yes |
| Seeded TVS-10xx employees remaining | 0 |
| Simulation employees (FY 2025-26) | 7001-7005 |
| Current Basic / Gross / CTC totals (FY 2025-26) | 52,380 / 1,08,162 / 1,19,622.06 (exactly as expected) |
| Dashboard Basic total | 52,380 |
| Pages showing exactly the five codes and names | Employee Master, Salary History, Promotion History, Appraisal History, Dynamic Matrix selector, Salary Simulation, Financial Comparison |

## Unresolved
* Grades for 7001-7005 are TEST values (2.1, 2.5, 1.5, 2.3, 1.3).
* Dept, Dept_category, Qualification, cost_type for 7001-7005 not provided.
* No promotion records exist for 7001-7005 (shown as unavailable).
* `rank` is used as the appraisal score provisionally; its meaning is not confirmed.
* Gross / CTC recalculation rules pending HR approval; performance ranges leave scores 45-79 uncovered (7005, rank 76).
* The top-bar "Model:" chip, the Increment Model Config page and Final Model Selection still use the 3 legacy models
  (Balanced Growth etc.), not the 4 simulation modules.
* Dashboard "Current CTC" sums CTC1 (annual, 14,35,464.72) whereas Salary Simulation shows monthly CTC (1,19,622.06);
  both are correct for their column but labelled differently.
