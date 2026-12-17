# Promotion History & Career Progression dashboard - data mapping

Database: the existing SQLite file `data/appraisal.db` (Node `node:sqlite`). No new tables or databases. Three read-only indexes are added
(`idx_promo_emp`, `idx_master_emp`, `idx_salary_emp`) so queries stay fast with thousands of employees.

## Source tables (as they exist)

| Table | Columns used | Meaning |
|---|---|---|
| `src_employee_master` | `empcode`, `NAME`, `grade`, `DOP`, `dop_iso`, `Dept`, `Dept_category`, `cost_type` | One row per employee. `grade` = grade stored in the master (may lag behind the history). `dop_iso` = parsed DOP (date of probation / joining as recorded). |
| `src_promotion_history` | `empcode`, `increment_date`, `grade`, `is_present` | One row per recorded grade event: the grade the employee holds **from** that financial year (`increment_date`, e.g. `2025-26`). `increment_date = ' Present'` (`is_present = 1`) is a snapshot of the current grade, not an event. **There is no promotion effective date and no designation column.** |
| `src_salary_history` | `EmpCode`, `Increment_Date`, `Active` | Used only for the active / inactive flag of the latest salary record and to know which financial years exist. Salary increments are **never** used to detect promotions. |
| `grades` | `grade_value` | Configured grade scale (used for the Y axis: 1.0 - 2.9). |
| `audit_log` | `action_type`, `entity_name`, `description` | Exports are written here. |

Employee mapping key: employee code (`empcode` = `EmpCode`). The employee register is the union of Employee Master, Promotion History and Salary History codes, so
nobody disappears (a code that is missing from the master is listed as "Not in Employee Master").

## Dashboard field -> database field

| Dashboard item | Source |
|---|---|
| Employee code / name | master `empcode` / `NAME` (name falls back to salary `EmpName` only when the master has none) |
| Department | master `Dept` (blank / missing master -> `Unassigned`) |
| Date of joining | master `dop_iso` (shown as "DOP - date of probation / joining as recorded") |
| Current designation | **not available in the data** (shown as "Not available") |
| Grade in a financial year | `src_promotion_history.grade` of the record for that FY; between two records the earlier grade is **carried forward** (marked as carried); before the first record: **missing** (never invented) |
| Current grade | grade of the latest dated promotion-history record (master grade is shown next to it; a difference is flagged) |
| Previous grade / new grade | previous and later record of the same employee |
| Promotion effective date | **not recorded** - only the financial year is known; the dashboard shows the FY and "exact date not recorded" |
| Verified promotion | two consecutive recorded grades of the same employee with a **higher** grade in the later record (both numeric, no conflicting duplicates). A grade decrease is reported as "grade decrease", not as a promotion |
| Active employee | not flagged `Active = 'N'` in the latest salary record |

## Promotion status (mutually exclusive, evaluated for the selected period; default = last five financial years)

1. **No promotion history recorded** - no dated promotion record at all.
2. **Promoted within selected period** - at least one verified promotion event with FY in the period.
3. **Incomplete promotion history** - not promoted in the period but the history cannot prove it: fewer than 2 grade records, conflicting duplicate records, invalid rows,
   the first record starts after the period start, or the history does not reach the period end (unless a "Present" snapshot confirms the last grade).
4. **Not promoted in selected period** - complete history covering the whole period and no verified promotion in it.

An employee without a record is never called "never promoted", and a salary increment without a grade change is never counted as a promotion.
