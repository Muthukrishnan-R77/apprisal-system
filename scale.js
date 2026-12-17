'use strict';
/**
 * Performance-score scale and grade scale: the ONE place where an appraisal score is matched to a performance range
 * and an Employee Master grade is matched to the grade master. Pure functions (no database).
 *
 * Used by the calculation engine (sim.js), the appraisal-score import, the Employee Master import, the appraisal
 * history page, the configuration API (server.js) and the Model Creation / Salary Simulation modules, so every screen
 * applies the same rule and reports the same message.
 *
 * Rules
 *   - The performance scale runs from the lowest configured minimum to the highest configured maximum (inclusive).
 *   - A score outside that scale is invalid.
 *   - A score inside the scale that no configured range covers is a CONFIGURATION GAP (the score is not changed and
 *     not moved to a neighbouring range; HR must define the missing range).
 *   - Ranges must not overlap; gaps are reported, never filled automatically.
 *   - A grade must be a number that exists in the grade master. A missing grade is never replaced by a default.
 */
const { toNumber, blank } = require('./money');

const EPS = 1e-9;
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4))));
const fmtGrade = (v) => (Math.abs(v * 10 - Math.round(v * 10)) < EPS ? v.toFixed(1) : String(v));

/** ranges as stored ({label, min_score, max_score} or {label, min, max}) -> numeric, in their configured order */
function normalizeRanges(rows) {
  return (rows || []).map((r, i) => ({
    label: String(r.label ?? '').trim(), min: toNumber(r.min_score ?? r.min), max: toNumber(r.max_score ?? r.max),
    rawMin: r.min_score ?? r.min, rawMax: r.max_score ?? r.max, order: i,
  }));
}

/**
 * Checks a performance-range configuration.
 * @returns {{ranges, errors:string[], gaps:{from,to,label}[], fractionalGaps:{after,before,label}[], scale:{min,max}|null, complete:boolean, summary:string}}
 */
function validateRanges(rows) {
  const ranges = normalizeRanges(rows);
  const errors = [];
  ranges.forEach((r) => {
    if (!r.label) errors.push(`A performance range has no label (${r.rawMin ?? '?'}–${r.rawMax ?? '?'})`);
    if (r.min === null) errors.push(`Performance range "${r.label}": minimum score "${r.rawMin ?? ''}" is not a number`);
    if (r.max === null) errors.push(`Performance range "${r.label}": maximum score "${r.rawMax ?? ''}" is not a number`);
    if (r.min !== null && r.max !== null && r.min > r.max) errors.push(`Performance range "${r.label}": minimum ${fmt(r.min)} is greater than maximum ${fmt(r.max)}`);
  });
  const usable = ranges.filter((r) => r.min !== null && r.max !== null && r.min <= r.max).sort((a, b) => a.min - b.min || a.max - b.max);
  const gaps = [], fractionalGaps = [];
  for (let i = 1; i < usable.length; i++) {
    const p = usable[i - 1], n = usable[i];
    if (n.min <= p.max + EPS) { errors.push(`Performance ranges "${p.label}" (${fmt(p.min)}–${fmt(p.max)}) and "${n.label}" (${fmt(n.min)}–${fmt(n.max)}) overlap`); continue; }
    const intBounds = Number.isInteger(p.max) && Number.isInteger(n.min);
    if (intBounds && n.min - p.max === 1) { fractionalGaps.push({ after: p.max, before: n.min, label: `between ${fmt(p.max)} and ${fmt(n.min)}` }); continue; }
    // after / before: every score strictly between the two ranges is uncovered (44.5 as well as 45-79)
    if (intBounds) gaps.push({ from: p.max + 1, to: n.min - 1, after: p.max, before: n.min, label: p.max + 1 === n.min - 1 ? fmt(p.max + 1) : `${fmt(p.max + 1)}–${fmt(n.min - 1)}` });
    else gaps.push({ from: p.max, to: n.min, after: p.max, before: n.min, label: `above ${fmt(p.max)} and below ${fmt(n.min)}` });
  }
  const scale = usable.length ? { min: usable[0].min, max: Math.max(...usable.map((r) => r.max)) } : null;
  const complete = !errors.length && !gaps.length && usable.length > 0;
  const summary = !usable.length ? 'No performance ranges are configured'
    : (errors.length ? errors.join('; ')
      : (gaps.length ? `Scores ${gaps.map((g) => g.label).join(', ')} are not covered by any performance range` : `All scores ${fmt(scale.min)}–${fmt(scale.max)} are covered`));
  return { ranges, errors, gaps, fractionalGaps, scale, complete, summary };
}

const listRanges = (cov) => cov.ranges.filter((r) => r.min !== null && r.max !== null).map((r) => `${r.label} (${fmt(r.min)}–${fmt(r.max)})`).join(', ');

/**
 * Matches an appraisal score to a configured range.
 * Success: {index, label, range}. Failure: {error, code, message} with code
 *   MISSING | NOT_NUMERIC | NO_RANGES | INVALID_CONFIG | OUT_OF_SCALE | UNCOVERED
 * The messages keep the phrase "outside every configured performance range" for any score that has no range.
 */
function bandFor(score, rows, cov) {
  if (blank(score)) return { error: true, code: 'MISSING', message: 'No appraisal score. This calculation depends on the score range; the employee rank is never used as a score.' };
  const v = toNumber(score);
  if (v === null) return { error: true, code: 'NOT_NUMERIC', message: `Appraisal score "${score}" is not a number` };
  const c = cov || validateRanges(rows);
  if (!c.scale) return { error: true, code: 'NO_RANGES', message: 'No performance ranges are configured - HR must configure the performance score ranges' };
  const hit = c.ranges.find((r) => r.min !== null && r.max !== null && v >= r.min - EPS && v <= r.max + EPS);
  if (hit) return { index: hit.order, label: hit.label, range: hit, value: v };
  if (v < c.scale.min - EPS || v > c.scale.max + EPS) return { error: true, code: 'OUT_OF_SCALE', message: `Score ${fmt(v)} is outside every configured performance range: the performance scale is ${fmt(c.scale.min)}–${fmt(c.scale.max)}` };
  const gap = c.gaps.find((g) => v > g.after && v < g.before);
  if (gap) return { error: true, code: 'UNCOVERED', gap: gap.label, message: `Score ${fmt(v)} is outside every configured performance range: no range covers ${gap.label} (configuration gap - HR must define the range for these scores; configured: ${listRanges(c)})` };
  const fg = c.fractionalGaps.find((g) => v > g.after && v < g.before);
  if (fg) return { error: true, code: 'UNCOVERED', gap: fg.label, message: `Score ${fmt(v)} is outside every configured performance range: the ranges end at ${fmt(fg.after)} and start again at ${fmt(fg.before)}, so a score with decimals between them has no range (HR must confirm how such scores are banded)` };
  return { error: true, code: 'INVALID_CONFIG', message: `Score ${fmt(v)} is outside every configured performance range: the performance range configuration is invalid (${c.errors.join('; ') || 'unknown'})` };
}

/** "1.0–2.9 (20 grades)" when the grades are a 0.1 sequence, otherwise the list */
function describeGrades(grades) {
  const g = [...new Set((grades || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  if (!g.length) return 'no grades configured';
  const seq = g.every((x, i) => i === 0 || Math.abs(x - g[i - 1] - 0.1) < 1e-6);
  return seq ? `${fmtGrade(g[0])}–${fmtGrade(g[g.length - 1])}, ${g.length} grades` : g.map(fmtGrade).join(', ');
}

/**
 * Matches an Employee Master grade to the grade master (and, optionally, to a matrix that starts at `startingGrade`).
 * Grades are stored as text ("2.1") in the Employee Master and as REAL in the grade master: both are compared as numbers.
 * Success: {value}. Failure: {error, code, message} with code MISSING | NOT_NUMERIC | NOT_IN_SCALE | ABOVE_START.
 * The messages keep the phrases "is not in the configured grade scale" / "is above the matrix starting grade".
 */
function gradeCheck(grade, grades, startingGrade) {
  if (blank(grade)) return { error: true, code: 'MISSING', message: 'No grade: the grade is missing in the Employee Master (no default grade is assumed)' };
  const v = toNumber(grade);
  if (v === null) return { error: true, code: 'NOT_NUMERIC', message: `Grade "${grade}" in the Employee Master is not a number` };
  const list = (grades || []).map(Number);
  if (!list.some((x) => Math.abs(x - v) < EPS)) return { error: true, code: 'NOT_IN_SCALE', value: v, message: `Grade ${fmtGrade(v)} is not in the configured grade scale (${describeGrades(list)}): the Employee Master value must be corrected, or HR must add grade ${fmtGrade(v)} to the grade master and the matrix` };
  const start = toNumber(startingGrade);
  if (start !== null && v > start + EPS) return { error: true, code: 'ABOVE_START', value: v, message: `Grade ${fmtGrade(v)} is above the matrix starting grade ${fmtGrade(start)}: the matrix has no column for it` };
  return { value: v };
}

/**
 * Proposed grade of the next appraisal year: upward only.
 *   minimum grade = MAX(Employee Master grade, latest valid historical promotion grade); a historical grade that is missing or not
 *                   in the grade master is ignored
 *   proposed      = the next higher configured grade when the employee is eligible for a promotion (the minimum grade when it is
 *                   already the highest), otherwise the minimum grade
 * Grades are compared as numbers. When the master grade is not valid there is nothing to propose from: it is returned unchanged.
 * @returns {{minimum, proposed, fromHistory:boolean}}
 */
function proposedGrade(master, historical, grades, eligible) {
  const m = gradeCheck(master, grades), h = gradeCheck(historical, grades);
  if (m.error) return { minimum: master, proposed: master, fromHistory: false };
  const fromHistory = !h.error && h.value > m.value + EPS;
  const value = fromHistory ? h.value : m.value, minimum = fmtGrade(value);
  const higher = eligible ? (grades || []).map(Number).filter((g) => g > value + EPS) : [];
  return { minimum, proposed: higher.length ? fmtGrade(Math.min(...higher)) : minimum, fromHistory };
}

/** same score ranges (label, min, max, order)? */
function sameRanges(a, b) {
  const x = normalizeRanges(a), y = normalizeRanges(b);
  return x.length === y.length && x.every((r, i) => r.label === y[i].label && r.min === y[i].min && r.max === y[i].max);
}
/** same set of grades? */
function sameGrades(a, b) {
  const x = [...new Set((a || []).map((v) => Number(v).toFixed(4)))].sort(), y = [...new Set((b || []).map((v) => Number(v).toFixed(4)))].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** messages produced by bandFor / gradeCheck (used where only the text of a reason is available) */
const MATRIX_ISSUE_RE = /outside every configured performance range|not in the configured grade scale|above the matrix starting grade/;
const SCORE_ISSUE_RE = /outside every configured performance range|No appraisal score|Appraisal score .* is not a number|No performance ranges are configured/i;
const GRADE_ISSUE_RE = /not in the configured grade scale|above the matrix starting grade|No grade:|Grade ".*" in the Employee Master is not a number/;

module.exports = { validateRanges, bandFor, gradeCheck, proposedGrade, describeGrades, sameRanges, sameGrades, normalizeRanges, fmtGrade, MATRIX_ISSUE_RE, SCORE_ISSUE_RE, GRADE_ISSUE_RE };
