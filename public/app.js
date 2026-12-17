/**
 * TVS SENSING SOLUTIONS - EMPLOYEE APPRAISAL & SIMULATION SYSTEM
 * Core Application Controller
 * High-performance, reactive, enterprise-grade architecture.
 * Strictly NO black colors used.
 */

// Navigation items definition
// Every page keeps its id (= its section id and route). Only the way they are reached changed.
const navItems = [
  { id: 'dashboard', label: 'Executive Dashboard', icon: '▣' },
  { id: 'employee-master', label: 'Employee Master', icon: '👥' },
  { id: 'appraisal-upload', label: 'Upload Appraisal Values', icon: '⇪' },
  { id: 'model-creation', label: 'Proposed Model', icon: '🧩' },
  { id: 'salary-simulation', label: 'Simulate Model', icon: '📈' },
  { id: 'module-comparison', label: 'Module Comparison', icon: '⚖' },
  { id: 'financial-comparison', label: 'Financial Comparison', icon: '💰' },
  { id: 'salary-history', label: 'Salary History', icon: '₹' },
  { id: 'promotion-history', label: 'Promotion', icon: '↗' },
  { id: 'appraisal-history', label: 'Appraisal History', icon: '📊' },
  { id: 'final-model-selection', label: 'Final Model Selection', icon: '✅' },
  { id: 'increment-order-generation', label: 'Increment Order Generation', icon: '📝' },
  { id: 'employee-history-report', label: 'Employee History & Approval Report', icon: '🗂' },
  { id: 'appraisal-configuration', label: 'Appraisal Configuration', icon: '⚙' },
  { id: 'increment-model-configuration', label: 'Increment Model Config', icon: '🧮' },
  { id: 'financial-year-management', label: 'Financial Year Management', icon: '📅' },
  { id: 'user-management', label: 'User Management', icon: '👤' },
  { id: 'audit-history', label: 'Audit History', icon: '🧾' },
  { id: 'settings', label: 'Settings', icon: '🔧' },
];

// The primary sidebar tabs. A tab opens its first page; the other pages of the tab are reached from the page switcher under the top bar.
const navGroups = [
  { id: 'dashboard', label: 'Executive Dashboard', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/></svg>', pages: ['dashboard'] },
  { id: 'employee-master', label: 'Employee Master', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M18 15a6 6 0 0 1 4 6"/></svg>', pages: ['employee-master', 'salary-history', 'appraisal-history'] },
  { id: 'appraisal', label: 'Appraisal', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l1 3H8z"/><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 12l2.5 2.5L16 9"/></svg>', pages: ['appraisal-upload', 'model-creation', 'salary-simulation', 'promotion-history', 'final-model-selection'], extra: { 'module-comparison': 'model-creation', 'increment-order-generation': 'final-model-selection' }, steps: true,
    // Step 5 holds two existing pages, shown as sub-tabs: Final Model Selection and Increment Order Generation
    stepLabels: { 'final-model-selection': 'Final Model Selection & Order Generation' },
    stepIcons: ['<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/></svg>', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 6-7"/></svg>', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21v-5h5v-5h5V6h6"/><path d="M16 2l4 4-4 4"/></svg>', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>'] },
  // Final Model Selection and Increment Order Generation moved into Appraisal › Step 5; Financial Comparison keeps its own entry
  { id: 'financial-comparison', label: 'Financial Comparison', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M17 7H9.5a2.5 2.5 0 0 0 0 5h5a2.5 2.5 0 0 1 0 5H6"/></svg>', pages: ['financial-comparison'] },
  { id: 'employee-history-report', label: 'Employee History & Approval Report', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>', pages: ['employee-history-report'] },
];
// Secondary administration pages: in the Administration menu (top bar), not in the sidebar.
const adminPages = ['appraisal-configuration', 'increment-model-configuration', 'financial-year-management', 'user-management', 'audit-history', 'settings'];
const pageLabel = (id) => (navItems.find((i) => i.id === id) || {}).label || id;
const groupOf = (pageId) => navGroups.find((g) => g.pages.includes(pageId) || (g.extra && g.extra[pageId])) || null;

const state = {
  selectedSection: 'model-creation',
  currentDashboard: null,
  currentEmployees: [],
  currentSimulation: null,
  selectedFinalModelId: 1,
  activeFinancialYear: '2025-26',
};

// ==========================================================================
// FORMATTING HELPERS
// ==========================================================================
function fmtMoney(value) {
  const num = Number(value || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(num);
}

// A missing amount is shown as a dash, never as ₹0 or an invented estimate.
function fmtMoneyOpt(value) {
  return value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? '—' : fmtMoney(value);
}

function fmtLakhs(value) {
  const num = Number(value || 0);
  if (num >= 10000000) {
    return `₹${(num / 10000000).toFixed(2)} Cr`;
  }
  if (num >= 100000) {
    return `₹${(num / 100000).toFixed(2)} L`;
  }
  return fmtMoney(num);
}

function fmtNumber(value) {
  return Number(value || 0).toLocaleString('en-IN');
}

function formatPercent(value) {
  return `${Number(value || 0).toFixed(2)}%`;
}

// Robust API fetcher with graceful JSON parsing
async function api(path, options = {}) {
  try {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `HTTP ${response.status}: Request failed`);
    }
    return await response.json();
  } catch (err) {
    console.warn(`API call error for ${path}:`, err);
    throw err;
  }
}

// ==========================================================================
// NAVIGATION CONTROLLER
// ==========================================================================
function renderNav() {
  const nav = document.getElementById('navMenu');
  if (!nav) return;

  const current = groupOf(state.selectedSection);
  nav.innerHTML = navGroups.map((group) => `
    <button class="nav-item ${current && current.id === group.id ? 'active' : ''}" data-page="${group.pages[0]}" title="${group.label}">
      <span class="nav-icon">${group.icon}</span>
      <span>${group.label}</span>
    </button>
  `).join('');

  nav.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      const pageId = button.dataset.page;
      navigateTo(pageId);
    });
  });
  renderSubNav();
  renderAdminMenu();
}

// Page switcher: shows the other pages of the current tab (or of Administration). Hidden when a tab has a single page.
function renderSubNav() {
  const bar = document.getElementById('subNav');
  if (!bar) return;
  const group = groupOf(state.selectedSection);
  const ids = group ? group.pages : (adminPages.includes(state.selectedSection) ? adminPages : []);
  if (ids.length < 2) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.classList.toggle('ap-steps', !!(group && group.steps));
  if (group && group.steps) {
    const st = typeof window.appraisalStepStatus === 'function' ? window.appraisalStepStatus() : {};
    const fy = typeof window.appraisalStatusFy === 'function' ? window.appraisalStatusFy() : '';
    const on = (group.extra && group.extra[state.selectedSection]) || state.selectedSection;
    const q = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    bar.setAttribute('aria-label', 'Appraisal steps');
    bar.innerHTML = group.pages.map((id, i) => { const s = st[id];
      return `<button type="button" class="sub-nav-item ap-step ${id === on ? 'active' : ''}" data-page="${id}" ${id === on ? 'aria-current="page"' : ''}><span class="ap-step-ic">${group.stepIcons[i]}</span><span class="ap-step-txt"><small>Step ${i + 1}${s ? ` <span class="ap-pill ${s.tone}" title="${q((fy ? 'FY ' + fy + ': ' : '') + s.detail)}">${q(s.label)}</span>` : ''}</small><b>${q((group.stepLabels && group.stepLabels[id]) || pageLabel(id))}</b></span></button>`; }).join('<span class="ap-step-sep" aria-hidden="true"></span>');
    bar.querySelectorAll('.sub-nav-item').forEach((b) => b.addEventListener('click', () => navigateTo(b.dataset.page)));
    if (typeof window.renderStep5Tabs === 'function') window.renderStep5Tabs(); // Step 5 sub-tabs (appraisal.js)
    return;
  }
  bar.setAttribute('aria-label', group ? group.label + ' pages' : 'Administration pages');
  bar.innerHTML = (group ? '' : '<span class="sub-nav-title">Administration</span>') + ids.map((id) => `<button type="button" class="sub-nav-item ${id === state.selectedSection ? 'active' : ''}" data-page="${id}" ${id === state.selectedSection ? 'aria-current="page"' : ''}>${(group && group.labels && group.labels[id]) || pageLabel(id)}</button>`).join('');
  bar.querySelectorAll('.sub-nav-item').forEach((b) => b.addEventListener('click', () => navigateTo(b.dataset.page)));
}

// Administration menu (top bar): the six secondary pages.
function renderAdminMenu() {
  const btn = document.getElementById('adminMenuBtn'), menu = document.getElementById('adminMenu');
  if (!btn || !menu) return;
  btn.classList.toggle('active', adminPages.includes(state.selectedSection));
  menu.innerHTML = adminPages.map((id) => `<button type="button" role="menuitem" class="admin-item ${id === state.selectedSection ? 'active' : ''}" data-page="${id}">${pageLabel(id)}</button>`).join('');
  menu.querySelectorAll('.admin-item').forEach((b) => b.addEventListener('click', () => { closeAdminMenu(); navigateTo(b.dataset.page); }));
}
function closeAdminMenu() {
  const btn = document.getElementById('adminMenuBtn'), menu = document.getElementById('adminMenu');
  if (menu) menu.hidden = true; if (btn) btn.setAttribute('aria-expanded', 'false');
}
document.addEventListener('click', (e) => {
  const btn = document.getElementById('adminMenuBtn'), menu = document.getElementById('adminMenu');
  if (!btn || !menu) return;
  if (btn.contains(e.target)) { const open = menu.hidden; menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); }
  else if (!menu.contains(e.target)) closeAdminMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAdminMenu(); });

function navigateTo(pageId) {
  state.selectedSection = pageId;
  document.querySelectorAll('.page-section').forEach((section) => {
    section.classList.toggle('active', section.id === pageId);
  });

  const activeItem = navItems.find((item) => item.id === pageId);
  const titleEl = document.getElementById('activeSectionTitle');
  if (titleEl && activeItem) {
    titleEl.textContent = activeItem.label;
  }

  renderNav();
  if (location.hash.slice(1) !== pageId) history.replaceState(null, '', '#' + pageId); // every page has its own address
  applyHeaderFyToPage();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Refresh view-specific content if needed
  if (pageId === 'dashboard') loadDashboard();
  if (pageId === 'employee-master') loadEmployees();
  if (pageId === 'salary-history') { if (typeof loadSalaryHistoryPage === 'function') loadSalaryHistoryPage(); else loadSalaryHistory(); }
  if (pageId === 'promotion-history') loadPromotionHistory();
  if (pageId === 'appraisal-history') loadAppraisalHistory();
  if (pageId === 'model-creation' && typeof loadModelCreation === 'function') loadModelCreation();
  if (pageId === 'model-creation' && typeof loadProposedModel === 'function') loadProposedModel(); // Appraisal › Proposed Model comparison and selection
  if (pageId === 'appraisal-upload' && typeof loadAppraisalUploadPage === 'function') loadAppraisalUploadPage(); // Appraisal › Upload Appraisal Values
  if (pageId === 'module-comparison' && typeof loadModuleComparison === 'function') loadModuleComparison(); // Module Comparison - Executive Financial Analysis
  if (pageId === 'salary-simulation') {
    if (typeof loadSalaryCalcPage === 'function') loadSalaryCalcPage(); // Salary Simulation - Calculation Results
  }
  if (pageId === 'appraisal-configuration' && typeof pmRangesHome === 'function') pmRangesHome(); // the range panel may be shown inside Salary Simulation
  if (pageId === 'financial-comparison') loadComparison();
  if (pageId === 'final-model-selection') loadFinalModelSelection();
  if (pageId === 'increment-order-generation') loadIncrementOrders();
  if (pageId === 'employee-history-report' && typeof loadHistoryReport === 'function') loadHistoryReport(); // Employee History & Approval Report
  const grp = groupOf(pageId);
  if (grp && grp.steps && typeof refreshAppraisalStatus === 'function') refreshAppraisalStatus(); // step statuses of the Appraisal module
}

// ==========================================================================
// SVG CHART GENERATOR ENGINE
// Solves: "Large blank areas appearing with small blue bars at the bottom."
// Renders responsive, pixel-perfect, crisp enterprise SVG charts.
// ==========================================================================

/**
 * Generates an enterprise-grade vertical bar chart in pure SVG.
 * @param {Object} options
 * @param {Array<{label: string, value: number, sublabel?: string, isHighlight?: boolean}>} options.data
 * @param {string} options.valueType - 'currency' | 'percent' | 'count'
 * @param {string} options.containerId - DOM element ID
 * @param {number} [options.height=210] - Height in px
 */
function renderSvgBarChart({ data, valueType = 'count', containerId, height = 210 }) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!data || data.length === 0) {
    container.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:${height}px;color:var(--text-muted);font-size: 15px;">No chart data available</div>`;
    return;
  }

  const values = data.map((d) => Number(d.value || 0));
  const rawMax = Math.max(...values, 1);
  // Add 18% headroom so labels never clip at top
  const maxVal = rawMax * 1.18;

  const width = 560; // Internal SVG viewBox width
  const padLeft = 55;
  const padRight = 20;
  const padTop = 32;
  const padBottom = 38;

  const chartWidth = width - padLeft - padRight;
  const chartHeight = height - padTop - padBottom;

  const numBars = data.length;
  const slotWidth = chartWidth / numBars;
  const barWidth = Math.min(Math.max(slotWidth * 0.52, 28), 64);

  // Horizontal Gridlines (4 intervals)
  const gridTicks = [0, 0.33, 0.66, 1.0];
  const gridLinesSvg = gridTicks.map((tick) => {
    const yVal = maxVal * tick;
    const yPos = padTop + chartHeight - (tick * chartHeight);
    let label = '';
    if (valueType === 'currency') {
      label = yVal >= 100000 ? `₹${(yVal / 100000).toFixed(1)}L` : fmtMoney(yVal);
    } else if (valueType === 'percent') {
      label = `${yVal.toFixed(0)}%`;
    } else {
      label = Math.round(yVal).toString();
    }
    return `
      <g>
        <line x1="${padLeft}" y1="${yPos}" x2="${width - padRight}" y2="${yPos}" stroke="#dce8f2" stroke-dasharray="3 3" />
        <text x="${padLeft - 8}" y="${yPos + 3.5}" text-anchor="end" fill="#6482a0" font-size="10" font-weight="600">${label}</text>
      </g>
    `;
  }).join('');

  // Bars Svg
  const barsSvg = data.map((item, i) => {
    const val = Number(item.value || 0);
    const barH = Math.max((val / maxVal) * chartHeight, 6);
    const x = padLeft + (i * slotWidth) + (slotWidth / 2) - (barWidth / 2);
    const y = padTop + chartHeight - barH;

    let displayVal = '';
    if (valueType === 'currency') {
      displayVal = fmtLakhs(val);
    } else if (valueType === 'percent') {
      displayVal = `${val.toFixed(2)}%`;
    } else {
      displayVal = `${val} ${val === 1 ? 'Emp' : 'Emps'}`;
    }

    const isHigh = item.isHighlight;
    const gradId = isHigh ? `tvsGradHighlight_${containerId}` : `tvsGradDefault_${containerId}`;
    const fillDef = `url(#${gradId})`;

    return `
      <g class="chart-bar-group" data-index="${i}">
        <!-- Value Badge Above Bar -->
        <text x="${x + barWidth / 2}" y="${y - 8}" class="chart-bar-label" fill="${isHigh ? '#0067b8' : '#123358'}">
          ${displayVal}
        </text>

        <!-- Rounded Top Bar Rect -->
        <rect x="${x}" y="${y}" width="${barWidth}" height="${barH}" rx="6" ry="6" fill="${fillDef}" class="chart-bar-rect" />

        <!-- X-Axis Category Label -->
        <text x="${x + barWidth / 2}" y="${height - 18}" class="chart-bar-label" font-size="11">
          ${item.label}
        </text>
        ${item.sublabel ? `
          <text x="${x + barWidth / 2}" y="${height - 5}" class="chart-bar-sublabel">
            ${item.sublabel}
          </text>
        ` : ''}
      </g>
    `;
  }).join('');

  const svgContent = `
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%">
      <defs>
        <linearGradient id="tvsGradDefault_${containerId}" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#1b74ba" />
          <stop offset="100%" stop-color="#0067b8" />
        </linearGradient>
        <linearGradient id="tvsGradHighlight_${containerId}" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#0284c7" />
          <stop offset="100%" stop-color="#004d8a" />
        </linearGradient>
      </defs>
      <!-- Base Axis Line -->
      <line x1="${padLeft}" y1="${padTop + chartHeight}" x2="${width - padRight}" y2="${padTop + chartHeight}" stroke="#b8d4e9" stroke-width="1.5" />
      <!-- Gridlines -->
      ${gridLinesSvg}
      <!-- Bars -->
      ${barsSvg}
    </svg>
  `;

  container.innerHTML = svgContent;
}

// Financial year = latest year with salary records; Model = the currently approved model, or "Not approved"
async function refreshHeaderIndicators() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  try {
    const [meta, approvals] = await Promise.all([api('/api/salary-calc/meta'), api('/api/sim/approvals')]);
    const years = meta.financialYears || [];
    const fy = state.headerFyChosen && years.includes(state.activeFinancialYear) ? state.activeFinancialYear : years[0] || state.activeFinancialYear;
    state.activeFinancialYear = fy;
    set('selectedYearLabel', fy); set('sidebarFy', fy);
    const hs = document.getElementById('headerFy');
    if (hs) { hs.innerHTML = (years.length ? years : [fy]).map((y) => `<option value="${y}">${y}</option>`).join(''); hs.value = fy; }
    const current = approvals.current && !approvals.current.stale ? approvals.current : null;
    set('headerModelLabel', current ? current.module_name + (current.is_test ? ' (TEST)' : '') : 'Not approved');
  } catch (err) { console.error('Failed to refresh header indicators:', err); }
}
document.addEventListener('DOMContentLoaded', refreshHeaderIndicators);

// ---- header financial year <-> the open page's own year filter
const PAGE_FY_SELECTS = ['exFy', 'scFy', 'fmFy', 'xcFy', 'fcFySel', 'shFy', 'ahFy', 'suFy', 'apFy'];
const APPRAISAL_FY_SELECTS = ['suFy', 'apFy', 'scFy'];
const pageFySelect = () => { const sec = document.querySelector('.page-section.active'); return sec ? PAGE_FY_SELECTS.map((id) => document.getElementById(id)).find((el) => el && sec.contains(el)) || null : null; };
function setHeaderFy(fy) {
  if (!fy) return;
  state.activeFinancialYear = fy;
  const hs = document.getElementById('headerFy');
  if (hs) { if (![...hs.options].some((o) => o.value === fy)) hs.insertAdjacentHTML('beforeend', `<option value="${fy}">${fy}</option>`); hs.value = fy; }
  ['selectedYearLabel', 'sidebarFy'].forEach((id) => { const el = document.getElementById(id); if (el) el.textContent = fy; });
}
// apply the header year to the open page once its selector has its options (pages load their lists asynchronously)
async function applyHeaderFyToPage() {
  const fy = state.activeFinancialYear; if (!state.headerFyChosen || !fy) return;
  for (let i = 0; i < 30; i++) {
    const sel = pageFySelect();
    if (sel && [...sel.options].some((o) => o.value === fy)) { if (sel.value !== fy) { sel.value = fy; sel.dispatchEvent(new Event('change', { bubbles: true })); } return; }
    await new Promise((r) => setTimeout(r, 150));
  }
}
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t && t.id === 'headerFy') { state.headerFyChosen = true; setHeaderFy(t.value); applyHeaderFyToPage(); return; }
  if (t && APPRAISAL_FY_SELECTS.includes(t.id) && e.isTrusted && t.value) state.headerFyChosen = true; // chosen by the user in an Appraisal step: keep it for the other steps
  if (t && PAGE_FY_SELECTS.includes(t.id) && t.value && /^\d{4}-\d{2}$/.test(t.value)) setHeaderFy(t.value); // the page's own selector was changed
});

// ==========================================================================
// 1. EXECUTIVE DASHBOARD LOADER
// ==========================================================================
async function loadDashboard() {
  if (typeof window.loadExecDashboard === 'function') {
    // keep the shared header/model state the other pages rely on, then draw the executive dashboard
    try {
      const data = await api('/api/dashboard');
      state.currentDashboard = data;
      if (!state.headerFyChosen) state.activeFinancialYear = data.year?.year_name || '2025-26'; // a year chosen in the header is kept
      refreshHeaderIndicators();
      state.selectedFinalModelId = data.summary.finalModelId || 1;
    } catch (err) { console.error('Failed to refresh header state:', err); }
    window.loadExecDashboard();
    return;
  }
  try {
    const data = await api('/api/dashboard');
    state.currentDashboard = data;
    const { summary, year, currentExpenditure, modelSummaries, gradeDistribution, employeePerformance } = data;

    // Header updates
    if (!state.headerFyChosen) state.activeFinancialYear = year?.year_name || '2025-26';
    document.getElementById('selectedYearLabel').textContent = state.activeFinancialYear;
    document.getElementById('headerModelLabel').textContent = summary.finalModel || 'Balanced Growth';
    state.selectedFinalModelId = summary.finalModelId || 1;

    // 10 Balanced KPI Stat Cards
    const kpis = [
      { label: 'Total Employees', value: fmtNumber(summary.totalEmployees), icon: '👥', sub: 'Active Workforce', badge: '100% Enrolled', badgeClass: 'badge-blue' },
      { label: 'Active Employees', value: fmtNumber(summary.activeEmployees), icon: '✓', sub: 'Payroll Verified', badge: 'In Service', badgeClass: 'badge-green' },
      { label: 'Appraisal Eligible', value: summary.eligibleEmployees === null ? '—' : fmtNumber(summary.eligibleEmployees), icon: '⭐', sub: 'Eligibility rule not configured by HR', badge: 'Not configured', badgeClass: 'badge-blue' },
      { label: 'Reviews Completed', value: fmtNumber(summary.completedAppraisals), icon: '📋', sub: 'Cycle 2025-26', badge: '100% Done', badgeClass: 'badge-green' },
      { label: 'Monthly Basic Pay', value: fmtLakhs(summary.totalBasicPay), icon: '₹', sub: `Annual: ${fmtLakhs(summary.totalBasicPay * 12)}`, badge: 'Baseline', badgeClass: 'badge-blue' },
      { label: 'Monthly Gross Pay', value: fmtLakhs(summary.totalGrossSalary), icon: '💼', sub: `Annual: ${fmtLakhs(summary.totalGrossSalary * 12)}`, badge: 'Current', badgeClass: 'badge-blue' },
      { label: 'Total Company CTC', value: fmtLakhs(summary.totalCtc), icon: '🏢', sub: 'CTC1 (annual, as imported)', badge: 'Annual', badgeClass: 'badge-blue' },
      { label: 'Active Financial Year', value: `FY ${state.activeFinancialYear}`, icon: '📅', sub: 'Governance Year', badge: 'Current FY', badgeClass: 'badge-green' },
      { label: 'Simulation Models', value: fmtNumber(summary.modelsCount), icon: '🧮', sub: 'Configured Strategies', badge: '3 Calibrated', badgeClass: 'badge-blue' },
      { label: 'Approved Final Model', value: summary.finalModel || 'Balanced Growth', icon: '✅', sub: 'Selected for FY Orders', badge: 'Locked', badgeClass: 'badge-green' },
    ];

    document.getElementById('kpiGrid').innerHTML = kpis.map((kpi) => `
      <div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">${kpi.label}</span>
          <span class="kpi-icon">${kpi.icon}</span>
        </div>
        <div class="kpi-value">${kpi.value}</div>
        <div class="kpi-sub">
          <span class="kpi-badge ${kpi.badgeClass}">${kpi.badge}</span>
          <span>${kpi.sub}</span>
        </div>
      </div>
    `).join('');

    // CHART 1: Current Salary Expenditure
    const salaryChartData = (currentExpenditure || []).map((item) => ({
      label: item.label,
      value: Number(item.value || 0),
      sublabel: `${((Number(item.value || 0) / (summary.totalCtc || 1)) * 100).toFixed(1)}% of CTC`,
      isHighlight: item.label.includes('CTC'),
    }));
    renderSvgBarChart({
      data: salaryChartData,
      valueType: 'currency',
      containerId: 'salaryChart',
      height: 220,
    });
    document.getElementById('salaryLegend').innerHTML = `
      <span class="legend-item"><span class="legend-dot" style="background:#0067b8"></span> Monthly Structure</span>
    `;
    document.getElementById('salaryChartFooter').innerHTML = `
      <span>Total Monthly Payroll: <strong>${fmtMoney(summary.totalGrossSalary)}</strong></span>
      <span class="chart-stat-chip">Annual CTC1: ${fmtLakhs(summary.totalCtc)}</span>
    `;

    // CHART 2: Increment Model Comparison
    const modelChartData = (modelSummaries || []).map((m) => ({
      label: m.name,
      value: Number(m.avg_increment || 0),
      sublabel: fmtLakhs(m.total_basic),
      isHighlight: m.name === summary.finalModel,
    }));
    renderSvgBarChart({
      data: modelChartData,
      valueType: 'percent',
      containerId: 'incrementChart',
      height: 220,
    });
    document.getElementById('incrementLegend').innerHTML = `
      <span class="legend-item"><span class="legend-dot" style="background:#0067b8"></span> Avg Increment %</span>
      <span class="legend-item"><span class="legend-dot" style="background:#0284c7"></span> Approved Model</span>
    `;
    document.getElementById('incrementChartFooter').innerHTML = `
      <span>Selected Strategy: <strong>${summary.finalModel || 'Balanced Growth'}</strong></span>
      <span class="chart-stat-chip">Approved Increment: ${(() => { const m = (modelSummaries || []).find(x => x.name === summary.finalModel); return m && m.avg_increment !== null ? formatPercent(m.avg_increment) : '—'; })()}</span>
    `;

    // CHART 3: Appraisal Grade Distribution
    const gradeChartData = (gradeDistribution || []).map((g) => ({
      label: `Grade ${g.label}`,
      value: Number(g.count || 0),
      sublabel: `${((Number(g.count || 0) / (summary.totalEmployees || 1)) * 100).toFixed(0)}% Share`,
      isHighlight: Number(g.label) >= 2.7,
    }));
    renderSvgBarChart({
      data: gradeChartData,
      valueType: 'count',
      containerId: 'gradeChart',
      height: 220,
    });
    document.getElementById('totalGradesPill').textContent = `${summary.totalEmployees} Employees Graded`;
    document.getElementById('gradeChartFooter').innerHTML = `
      <span>Top Tier (Grade ≥ 2.7): <strong>${(gradeDistribution || []).filter(g => Number(g.label) >= 2.7).reduce((acc, c) => acc + c.count, 0)} Employees</strong></span>
      <span class="chart-stat-chip">Framework Scale: 1.0 to 3.0</span>
    `;

    // CHART 4: Performance Score Distribution
    const scoreChartData = (employeePerformance || []).map((p) => ({
      label: p.label,
      value: Number(p.count || 0),
      sublabel: p.uncovered ? 'No configured range' : `${p.min_score}–${p.max_score}`,
      isHighlight: !!p.uncovered,
    }));
    renderSvgBarChart({
      data: scoreChartData,
      valueType: 'count',
      containerId: 'scoreChart',
      height: 220,
    });
    document.getElementById('eligibilityPill').textContent = data.rangeCoverage && !data.rangeCoverage.complete ? 'Range gaps: ' + data.rangeCoverage.summary : 'Ranges cover the full scale';
    document.getElementById('scoreChartFooter').innerHTML = `
      <span>Bands from the configured performance ranges</span>
      <span class="chart-stat-chip">No eligibility threshold configured</span>
    `;

    // Dashboard Quick Model Comparison Table
    const compTableBody = document.getElementById('dashboardComparisonBody');
    if (compTableBody) {
      compTableBody.innerHTML = (modelSummaries || []).map((m) => {
        const isApproved = m.name === summary.finalModel;
        const addlBasicMonthly = Math.max(0, Number(m.total_basic || 0) - summary.totalBasicPay);
        const addlAnnual = addlBasicMonthly * 12;
        return `
          <tr>
            <td><strong>${m.name}</strong></td>
            <td><span class="tag-pill tag-info">${m.description || 'Appraisal matrix mapped formula'}</span></td>
            <td class="num-col"><strong>${formatPercent(m.avg_increment)}</strong></td>
            <td class="num-col">${fmtMoney(m.total_basic)}</td>
            <td class="num-col" style="color:var(--status-success-text)">+${fmtMoney(addlBasicMonthly)} / mo</td>
            <td class="num-col">+${fmtLakhs(addlAnnual)} / yr</td>
            <td>
              ${isApproved
                ? '<span class="status-pill tag-success">★ Approved Final Model</span>'
                : `<button class="secondary-btn btn-sm" onclick="selectFinalModel(${m.id})">Approve Model</button>`}
            </td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error('Failed to load dashboard:', err);
  }
}

// ==========================================================================
// 2. EMPLOYEE MASTER CONTROLLER
// ==========================================================================
async function loadEmployees() {
  try {
    const search = document.getElementById('employeeSearch')?.value.trim() || '';
    const data = await api(`/api/employee-master?search=${encodeURIComponent(search)}`);
    const employees = data.employees || [];
    state.currentEmployees = employees;

    const gradeFilter = document.getElementById('employeeFilterGrade')?.value || '';
    const eligibilityFilter = document.getElementById('employeeFilterEligibility')?.value || '';

    const filtered = employees.filter((emp) => {
      if (gradeFilter) {
        const g = Number(emp.appraisal_grade || 0);
        if (gradeFilter === '2.9' && g < 2.9) return false;
        if (gradeFilter === '2.5' && (g < 2.5 || g >= 2.9)) return false;
        if (gradeFilter === '2.0' && (g < 2.0 || g >= 2.5)) return false;
        if (gradeFilter === '1.0' && g >= 2.0) return false;
      }
      // eligibilityFilter ignored: HR has not configured an eligibility threshold (the old 'score >= 80' rule was invented)
      void eligibilityFilter;
      return true;
    });

    const tbody = document.getElementById('employeeTableBody');
    if (!tbody) return;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="13" style="text-align:center;padding:24px;color:var(--text-muted)">No matching employee records found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((emp) => {
      const isEligible = false; // no configured eligibility rule
      return `
        <tr>
          <td><strong style="color:var(--tvs-blue-primary)">${emp.employee_code}</strong></td>
          <td><strong>${emp.employee_name}</strong></td>
          <td>${emp.date_of_probation || '—'}</td>
          <td><span class="tag-pill tag-info">${emp.year_name || state.activeFinancialYear}</span></td>
          <td class="num-col">${fmtMoney(emp.current_basic_pay)}</td>
          <td class="num-col">${fmtMoney(emp.current_gross_salary)}</td>
          <td class="num-col">${fmtMoney(emp.current_ctc_1)}</td>
          <td class="num-col">${fmtMoneyOpt(emp.current_ctc_2)}</td>
          <td class="num-col">${fmtMoneyOpt(emp.current_ctc_3)}</td>
          <td class="center-col">
            <span class="tag-pill ${isEligible ? 'tag-success' : 'tag-warning'}">${emp.appraisal_score}</span>
          </td>
          <td class="center-col"><strong>${emp.appraisal_grade}</strong></td>
          <td>${emp.promotion_history ? `<span class="tag-pill tag-tvs">↗ ${emp.promotion_history}</span>` : '<span style="color:var(--text-muted)">—</span>'}</td>
          <td class="center-col">
            <span class="status-pill tag-success">Active</span>
          </td>
        </tr>
      `;
    }).join('');

    // Populate employee selectors in other forms
    populateEmployeeDropdowns(employees);
  } catch (err) {
    console.error('Failed to load employees:', err);
  }
}

function populateEmployeeDropdowns(employees) {
  const promSelect = document.getElementById('promotionEmployeeSelect');
  if (promSelect) {
    promSelect.innerHTML = employees.map((e) => `<option value="${e.id}">${e.employee_code} - ${e.employee_name}</option>`).join('');
  }

}

// ==========================================================================
// 3. EMPLOYEE SALARY HISTORY
// ==========================================================================
async function loadSalaryHistory() {
  try {
    let history = [];
    try {
      const data = await api('/api/salary-history');
      history = data.history || [];
    } catch {
      // Fallback to employee list if dedicated endpoint not yet restarted
      const empData = await api('/api/employee-master');
      history = (empData.employees || []).map((e) => ({
        employee_code: e.employee_code,
        employee_name: e.employee_name,
        year_name: e.year_name || '2025-26',
        basic_pay: e.current_basic_pay,
        gross_salary: e.current_gross_salary,
        ctc_1: e.current_ctc_1,
        ctc_2: e.current_ctc_2 ?? null,
        ctc_3: e.current_ctc_3 ?? null,
        increment_pct: e.last_increment || 10.0,
        created_at: new Date().toISOString(),
      }));
    }

    const avgInc = history.length > 0 ? (history.reduce((acc, h) => acc + Number(h.increment_pct || 0), 0) / history.length).toFixed(2) : 0;
    const totalOutlay = history.reduce((acc, h) => acc + Number(h.basic_pay || 0), 0);

    const metricsEl = document.getElementById('salaryHistoryMetrics');
    if (metricsEl) {
      metricsEl.innerHTML = `
        <div class="summary-metric-card">
          <div class="label">Total Historical Records</div>
          <div class="val">${history.length}</div>
        </div>
        <div class="summary-metric-card">
          <div class="label">Average Past Increment</div>
          <div class="val">${avgInc}%</div>
        </div>
        <div class="summary-metric-card">
          <div class="label">Base Payroll Under Review</div>
          <div class="val">${fmtLakhs(totalOutlay)}</div>
        </div>
        <div class="summary-metric-card">
          <div class="label">Compensation Cycle</div>
          <div class="val">Annual Matrix</div>
        </div>
      `;
    }

    const tbody = document.getElementById('salaryHistoryBody');
    if (!tbody) return;

    tbody.innerHTML = history.map((item) => `
      <tr>
        <td><strong style="color:var(--tvs-blue-primary)">${item.employee_code}</strong></td>
        <td><strong>${item.employee_name}</strong></td>
        <td><span class="tag-pill tag-info">${item.year_name || '2025-26'}</span></td>
        <td class="num-col">${fmtMoney(item.basic_pay)}</td>
        <td class="num-col">${fmtMoney(item.gross_salary)}</td>
        <td class="num-col">${fmtMoney(item.ctc_1)}</td>
        <td class="num-col">${fmtMoneyOpt(item.ctc_2)}</td>
        <td class="num-col">${fmtMoneyOpt(item.ctc_3)}</td>
        <td class="center-col"><span class="tag-pill tag-success">${formatPercent(item.increment_pct)}</span></td>
        <td>${item.created_at ? new Date(item.created_at).toLocaleDateString('en-IN') : 'Current FY'}</td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Failed to load salary history:', err);
  }
}

// ==========================================================================
// 4. PROMOTION HISTORY
// ==========================================================================
async function loadPromotionHistory() {
  try {
    let promotions = [];
    try {
      const data = await api('/api/promotion-history');
      promotions = data.promotions || [];
    } catch {
      const empData = await api('/api/employee-master');
      promotions = (empData.employees || []).filter(e => e.promotion_history).map(e => ({
        employee_code: e.employee_code,
        employee_name: e.employee_name,
        appraisal_grade: e.appraisal_grade,
        previous_designation: 'Engineer',
        new_designation: e.promotion_history,
        effective_date: '2025-04-01',
        comments: 'Promoted based on appraisal performance.',
      }));
    }

    const tbody = document.getElementById('promotionHistoryBody');
    if (!tbody) return;

    if (promotions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted)">No promotion records found. Record a new promotion above.</td></tr>`;
      return;
    }

    tbody.innerHTML = promotions.map((p) => `
      <tr>
        <td><strong style="color:var(--tvs-blue-primary)">${p.employee_code}</strong></td>
        <td><strong>${p.employee_name}</strong></td>
        <td class="center-col"><span class="tag-pill tag-tvs">Grade ${p.appraisal_grade || '2.5'}</span></td>
        <td>${p.previous_designation || 'Engineer'}</td>
        <td class="center-col" style="color:var(--tvs-blue-primary);font-weight:700">➔</td>
        <td><strong style="color:var(--status-success-text)">${p.new_designation}</strong></td>
        <td>${p.effective_date || '2025-04-01'}</td>
        <td>${p.comments || 'Merit and performance advancement'}</td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Failed to load promotion history:', err);
  }
}

// ==========================================================================
// 5. APPRAISAL HISTORY
// ==========================================================================
async function loadAppraisalHistory() {
  try {
    let appraisals = [];
    try {
      const data = await api('/api/appraisal-history');
      appraisals = data.appraisals || [];
    } catch {
      const empData = await api('/api/employee-master');
      appraisals = (empData.employees || []).map(e => ({
        employee_code: e.employee_code,
        employee_name: e.employee_name,
        year_name: e.year_name || '2025-26',
        appraisal_score: e.appraisal_score,
        appraisal_grade: e.appraisal_grade,
        comments: 'Framework aligned annual appraisal completed.',
      }));
    }

    const tbody = document.getElementById('appraisalHistoryBody');
    if (!tbody) return;

    tbody.innerHTML = appraisals.map((a) => {
      const score = Number(a.appraisal_score || 0);
      void score;
      const tier = a.band || '—'; // tiers come from the configured performance ranges, not hardcoded cut-offs

      return `
        <tr>
          <td><strong style="color:var(--tvs-blue-primary)">${a.employee_code}</strong></td>
          <td><strong>${a.employee_name}</strong></td>
          <td><span class="tag-pill tag-info">${a.year_name || '2025-26'}</span></td>
          <td class="center-col"><strong style="color:var(--tvs-blue-primary);font-size: 16px">${a.appraisal_score}</strong></td>
          <td class="center-col"><strong>${a.appraisal_grade}</strong></td>
          <td class="center-col"><span class="tag-pill tag-info">${tier}</span></td>
          <td><span class="status-pill tag-success">Completed & Signed</span></td>
          <td>${a.comments || 'Evaluated against operational competencies.'}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('Failed to load appraisal history:', err);
  }
}

// ==========================================================================
// 6. APPRAISAL GRADE & PERFORMANCE RANGE CONFIGURATION
// ==========================================================================
async function loadGrades() {
  try {
    const data = await api('/api/grades');
    const items = data.grades || [];
    const list = document.getElementById('gradeList');
    if (!list) return;

    list.innerHTML = items.map((item) => `
      <div class="list-item">
        <div>
          <strong>Grade ${Number(item.grade_value).toFixed(1)}</strong>
          <span style="color:var(--text-muted);font-size: 14px;margin-left:8px;">Sequence #${item.sequence}</span>
        </div>
        <span class="status-pill ${item.is_active ? 'tag-success' : 'tag-warning'}">${item.is_active ? 'Active' : 'Inactive'}</span>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load grades:', err);
  }
}

async function loadRanges() {
  try {
    const data = await api('/api/performance-ranges');
    const items = data.ranges || [];
    const list = document.getElementById('rangeList');
    if (!list) return;
    const cov = data.rangeCoverage;
    const covHtml = cov && !cov.complete ? `<div class="sim-alert warn"><strong>Score scale not fully covered:</strong> ${String(cov.summary).replace(/</g, '&lt;')}. Employees with these scores cannot be calculated until HR adds the missing ranges (then regenerate the matrix).</div>` : '';

    list.innerHTML = covHtml + items.map((item) => `
      <div class="list-item">
        <div>
          <strong>${item.label}</strong>
          <span style="color:var(--text-muted);font-size: 14px;margin-left:8px;">Score Range: ${item.min_score} – ${item.max_score} marks</span>
        </div>
        <span class="status-pill ${item.is_active ? 'tag-success' : 'tag-warning'}">Seq #${item.sequence}</span>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load ranges:', err);
  }
}

// ==========================================================================
// 8. INCREMENT MODEL CONFIGURATION
// ==========================================================================
async function loadModels() {
  try {
    const data = await api('/api/models');
    const models = data.models || [];

    // Model list panel
    const list = document.getElementById('modelList');
    if (list) {
      list.innerHTML = models.map((m) => `
        <div class="list-item">
          <div>
            <strong>${m.name}</strong>
            <p style="margin:2px 0 0;font-size: 14px;color:var(--text-secondary)">${m.description || 'Configured compensation model'}</p>
            <small style="color:var(--text-muted)">Formula: ${m.formula || 'Matrix Decrement Calculation'}</small>
          </div>
          <span class="status-pill tag-success">${m.is_active ? 'Active' : 'Inactive'}</span>
        </div>
      `).join('');
    }

    // Simulation model selector dropdown
    const select = document.getElementById('simulationModelSelect');
    if (select) {
      select.innerHTML = models.map((m) => `<option value="${m.id}">${m.name}</option>`).join('');
    }
  } catch (err) {
    console.error('Failed to load models:', err);
  }
}

// ==========================================================================
// 9. SALARY SIMULATION CONTROLLER (CORE MODULE)
// ==========================================================================
async function runSimulation(e) {
  if (e) e.preventDefault();

  const select = document.getElementById('simulationModelSelect');
  const modelId = Number(select?.value || state.selectedFinalModelId || 1);

  const banner0 = document.getElementById('simulationSummaryCards');
  if (banner0) banner0.innerHTML = '<div class="sim-alert warn">The legacy simulation engine is retired. Use <strong>Model Creation</strong> and <strong>Salary Calculation</strong> - they use the single authoritative engine.</div>';
  return;
  // eslint-disable-next-line no-unreachable
  try {
    const result = await api('/api/simulate', {
      method: 'POST',
      body: JSON.stringify({ modelId }),
    });

    state.currentSimulation = result;
    const { model, rows, totalCurrent, totalProposed, totalGrossProposed, totalCtcProposed, additionalOutlay, avgIncrement } = result;

    // Simulation Banner Metrics
    const banner = document.getElementById('simulationSummaryCards');
    if (banner) {
      const currentCtcTotal = rows.reduce((acc, r) => acc + Number(r.currentCtc || 0), 0);
      const ctcDelta = totalCtcProposed - currentCtcTotal;
      const pctIncrease = totalCurrent > 0 ? ((additionalOutlay / totalCurrent) * 100).toFixed(2) : 0;

      banner.innerHTML = `
        <div class="sim-metric-card">
          <span class="title">Current Monthly Basic</span>
          <span class="amount">${fmtLakhs(totalCurrent)}</span>
          <span class="delta" style="color:var(--text-muted)">${rows.length} Employees</span>
        </div>
        <div class="sim-metric-card">
          <span class="title">Projected Monthly Basic</span>
          <span class="amount">${fmtLakhs(totalProposed)}</span>
          <span class="delta">+${fmtMoney(additionalOutlay)} / mo (${pctIncrease}%)</span>
        </div>
        <div class="sim-metric-card">
          <span class="title">Projected Total CTC</span>
          <span class="amount">${fmtLakhs(totalCtcProposed)}</span>
          <span class="delta">+${fmtLakhs(ctcDelta)} Outlay</span>
        </div>
        <div class="sim-metric-card">
          <span class="title">Average Increment</span>
          <span class="amount" style="color:var(--tvs-blue-primary)">${avgIncrement}%</span>
          <span class="delta">Across Company</span>
        </div>
        <div class="sim-metric-card">
          <span class="title">Annual Additional Budget</span>
          <span class="amount" style="color:var(--status-success-text)">+${fmtLakhs(additionalOutlay * 12)}</span>
          <span class="delta">Annualized Impact</span>
        </div>
      `;
    }

    const titleEl = document.getElementById('simResultsTitle');
    if (titleEl) {
      titleEl.textContent = `Simulation Output — ${model?.name || 'Selected Model'}`;
    }

    // Detailed Table
    renderSimulationTable(rows);
  } catch (err) {
    console.error('Failed to run simulation:', err);
  }
}

function renderSimulationTable(rows) {
  const container = document.getElementById('simulationResults');
  if (!container) return;

  const searchTerm = document.getElementById('simTableSearch')?.value.trim().toLowerCase() || '';
  const filtered = rows.filter((r) => {
    if (!searchTerm) return true;
    return r.employeeName.toLowerCase().includes(searchTerm) ||
           r.employeeCode.toLowerCase().includes(searchTerm);
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-muted)">No matching simulation records.</div>`;
    return;
  }

  container.innerHTML = `
    <table class="enterprise-table">
      <thead>
        <tr>
          <th>Employee</th>
          <th>Name</th>
          <th class="center-col">Score</th>
          <th class="center-col">Grade</th>
          <th class="num-col">Current Basic</th>
          <th class="center-col">Increment %</th>
          <th class="num-col">Proposed Basic</th>
          <th class="num-col">Basic Delta (+₹)</th>
          <th class="num-col">Proposed Gross</th>
          <th class="num-col">Proposed CTC</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.map((r) => `
          <tr>
            <td><strong style="color:var(--tvs-blue-primary)">${r.employeeCode}</strong></td>
            <td><strong>${r.employeeName}</strong></td>
            <td class="center-col"><span class="tag-pill tag-info">${r.appraisalScore}</span></td>
            <td class="center-col"><strong>${r.appraisalGrade}</strong></td>
            <td class="num-col">${fmtMoney(r.currentBasic)}</td>
            <td class="center-col">
              <span class="status-pill tag-success">${formatPercent(r.suggestedIncrement)}</span>
            </td>
            <td class="num-col" style="font-weight:700;color:var(--tvs-blue-deep)">${fmtMoney(r.suggestedBasic)}</td>
            <td class="num-col">
              <span class="delta-tag">+${fmtMoney(r.basicDelta)}</span>
            </td>
            <td class="num-col">${fmtMoney(r.suggestedGross)}</td>
            <td class="num-col">${fmtMoney(r.suggestedCtc)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// Export Simulation CSV
function exportSimulationCsv() {
  if (!state.currentSimulation || !state.currentSimulation.rows) {
    alert('Please run a simulation first before exporting.');
    return;
  }

  const { model, rows } = state.currentSimulation;
  const headers = ['Employee Code', 'Employee Name', 'Appraisal Score', 'Appraisal Grade', 'Current Basic', 'Increment Pct', 'Proposed Basic', 'Monthly Increase', 'Proposed Gross', 'Proposed CTC'];
  const csvRows = [headers.join(',')];

  rows.forEach((r) => {
    csvRows.push([
      `"${r.employeeCode}"`,
      `"${r.employeeName}"`,
      r.appraisalScore,
      r.appraisalGrade,
      r.currentBasic,
      r.suggestedIncrement,
      r.suggestedBasic,
      r.basicDelta,
      r.suggestedGross,
      r.suggestedCtc,
    ].join(','));
  });

  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `TVS_Appraisal_Simulation_${(model?.name || 'Model').replace(/\s+/g, '_')}_FY${state.activeFinancialYear}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ==========================================================================
// 10. FINANCIAL COMPARISON
// ==========================================================================
async function loadComparison() {
  try {
    const data = await api('/api/comparison');
    const { baseline, comparison, selectedModelId } = data;

    // Comparative Model Cards
    const cardsContainer = document.getElementById('financialComparisonCards');
    if (cardsContainer) {
      cardsContainer.innerHTML = comparison.map((m) => {
        const isSelected = m.id === selectedModelId;
        return `
          <div class="model-card ${isSelected ? 'active-model' : ''}">
            <div class="model-card-header">
              <h4>${m.name}</h4>
              ${isSelected ? '<span class="status-pill tag-success">★ Approved Model</span>' : ''}
            </div>
            <div class="model-card-desc">${m.description || 'Appraisal-linked formula with balanced cost control.'}</div>
            <div class="model-card-stats">
              <div class="stat-box">
                <div class="lbl">Avg Increment</div>
                <div class="val">${formatPercent(m.avg_increment)}</div>
              </div>
              <div class="stat-box">
                <div class="lbl">Spread</div>
                <div class="val">${m.min_increment}% - ${m.max_increment}%</div>
              </div>
              <div class="stat-box">
                <div class="lbl">Monthly Basic</div>
                <div class="val">${fmtLakhs(m.total_basic_pay)}</div>
              </div>
              <div class="stat-box">
                <div class="lbl">Annual CTC Outlay</div>
                <div class="val" style="color:var(--tvs-blue-primary)">${fmtLakhs(m.total_ctc)}</div>
              </div>
            </div>
            <div style="margin-top:auto">
              ${isSelected
                ? '<button class="primary-btn btn-full" disabled style="opacity:0.85">Currently Active</button>'
                : `<button class="secondary-btn btn-full" onclick="selectFinalModel(${m.id})">Select as Final Model</button>`}
            </div>
          </div>
        `;
      }).join('');
    }

    // Comparison Table
    const tableContainer = document.getElementById('comparisonTable');
    if (tableContainer) {
      tableContainer.innerHTML = `
        <table class="enterprise-table">
          <thead>
            <tr>
              <th>Simulation Model</th>
              <th>Formula Description</th>
              <th class="num-col">Average Increment</th>
              <th class="num-col">Increment Range</th>
              <th class="num-col">Total Monthly Basic</th>
              <th class="num-col">Additional Monthly Basic</th>
              <th class="num-col">Annual CTC Impact</th>
              <th class="center-col">Action</th>
            </tr>
          </thead>
          <tbody>
            <tr style="background:var(--tvs-blue-ultralight);font-weight:700">
              <td><strong>Baseline (Current Salaries)</strong></td>
              <td>Pre-increment compensation baseline</td>
              <td class="num-col">0.00%</td>
              <td class="num-col">—</td>
              <td class="num-col">${fmtMoney(baseline.currentBasic)}</td>
              <td class="num-col">₹0</td>
              <td class="num-col">${fmtLakhs(baseline.currentCtc)}</td>
              <td class="center-col"><span class="tag-pill tag-info">Current</span></td>
            </tr>
            ${comparison.map((m) => `
              <tr>
                <td><strong>${m.name}</strong></td>
                <td>${m.formula || 'Matrix mapping'}</td>
                <td class="num-col"><strong>${formatPercent(m.avg_increment)}</strong></td>
                <td class="num-col">${m.min_increment}% – ${m.max_increment}%</td>
                <td class="num-col">${fmtMoney(m.total_basic_pay)}</td>
                <td class="num-col" style="color:var(--status-success-text)">+${fmtMoney(m.additional_basic_outlay)}</td>
                <td class="num-col" style="font-weight:700">+${fmtLakhs(m.additional_ctc_outlay)} / yr</td>
                <td class="center-col">
                  ${m.id === selectedModelId
                    ? '<span class="status-pill tag-success">Selected</span>'
                    : `<button class="primary-btn btn-sm" onclick="selectFinalModel(${m.id})">Select</button>`}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }
  } catch (err) {
    console.error('Failed to load comparison:', err);
  }
}

// ==========================================================================
// 11. FINAL MODEL SELECTION CONTROLLER
// ==========================================================================
async function loadFinalModelSelection() {
  try {
    const compData = await api('/api/comparison');
    const { comparison, selectedModelId } = compData;
    const selected = comparison.find(m => m.id === selectedModelId) || comparison[0];

    const bannerTitle = document.getElementById('approvedModelBannerTitle');
    const bannerSub = document.getElementById('approvedModelBannerSub');
    if (bannerTitle) {
      bannerTitle.textContent = `Currently Approved Model: ${selected?.name || 'Balanced Growth'}`;
    }
    if (bannerSub) {
      bannerSub.textContent = `Locked by HR Management for FY ${state.activeFinancialYear} annual increment cycle. (Average: ${formatPercent(selected?.avg_increment)}, Annual CTC Outlay: ${fmtLakhs(selected?.total_ctc || 0)})`;
    }

    const panel = document.getElementById('finalModelPanel');
    if (!panel) return;

    panel.innerHTML = `
      <table class="enterprise-table">
        <thead>
          <tr>
            <th>Simulation Model</th>
            <th>Strategic Objective</th>
            <th class="num-col">Avg Increment</th>
            <th class="num-col">Projected Monthly Basic</th>
            <th class="num-col">Additional Monthly Outlay</th>
            <th class="center-col">Status</th>
            <th class="center-col">Decision Action</th>
          </tr>
        </thead>
        <tbody>
          ${comparison.map((m) => {
            const isApproved = m.id === selectedModelId;
            return `
              <tr>
                <td><strong style="color:var(--tvs-blue-deep);font-size: 16px">${m.name}</strong></td>
                <td>${m.description || 'Configured model'}</td>
                <td class="num-col"><strong>${formatPercent(m.avg_increment)}</strong></td>
                <td class="num-col">${fmtMoney(m.total_basic_pay)}</td>
                <td class="num-col" style="color:var(--status-success-text)">+${fmtMoney(m.additional_basic_outlay)} / mo</td>
                <td class="center-col">
                  ${isApproved ? '<span class="status-pill tag-success">★ Approved & Locked</span>' : '<span class="status-pill tag-info">Calibrated</span>'}
                </td>
                <td class="center-col">
                  ${isApproved
                    ? '<button class="secondary-btn btn-sm" disabled style="opacity:0.7">Current Active Model</button>'
                    : `<button class="primary-btn btn-sm" onclick="selectFinalModel(${m.id})">Approve & Lock Model</button>`}
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    console.error('Failed to load final model selection:', err);
  }
}

async function selectFinalModel(modelId) {
  try {
    const res = await api('/api/final-model', {
      method: 'POST',
      body: JSON.stringify({ modelId: Number(modelId), userId: 1 }),
    });

    state.selectedFinalModelId = modelId;
    alert(`Success: ${res.model?.name || 'Selected model'} has been approved and locked as the final compensation model for FY ${state.activeFinancialYear}.`);

    // Refresh affected sections
    await loadDashboard();
    await loadComparison();
    await loadFinalModelSelection();
    await loadIncrementOrders();
  } catch (err) {
    alert(`Error selecting final model: ${err.message}`);
  }
}

// Global exposure for inline onclick
window.selectFinalModel = selectFinalModel;

// ==========================================================================
// 12. INCREMENT ORDER GENERATION & OFFICIAL LETTER MODAL
// ==========================================================================
async function loadIncrementOrders() {
  try {
    const data = await api('/api/increment-orders');
    const { orders, model, financialYear } = data;

    const panelTitle = document.getElementById('orderPanelTitle');
    const panelSub = document.getElementById('orderPanelSub');
    if (panelTitle) {
      panelTitle.textContent = `Approved Increment Orders — ${financialYear}`;
    }
    if (panelSub) {
      panelSub.textContent = `Calculated via approved model: "${model?.name || 'Balanced Growth'}" (${orders.length} employees)`;
    }

    const container = document.getElementById('incrementOrderPanel');
    if (!container) return;

    if (orders.length === 0) {
      container.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-muted)">No increment orders generated.</div>`;
      return;
    }

    container.innerHTML = `
      <table class="enterprise-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Employee Code</th>
            <th>Employee Name</th>
            <th>Designation</th>
            <th class="center-col">Score</th>
            <th class="center-col">Grade</th>
            <th class="center-col">Increment %</th>
            <th class="num-col">Current Basic</th>
            <th class="num-col">Revised Basic</th>
            <th class="num-col">Revised CTC</th>
            <th class="center-col">Formal Letter</th>
          </tr>
        </thead>
        <tbody>
          ${orders.map((o, idx) => `
            <tr>
              <td>${idx + 1}</td>
              <td><strong style="color:var(--tvs-blue-primary)">${o.employee_code}</strong></td>
              <td><strong>${o.employee_name}</strong></td>
              <td>${o.designation}</td>
              <td class="center-col"><span class="tag-pill tag-info">${o.appraisal_score}</span></td>
              <td class="center-col"><strong>${o.appraisal_grade}</strong></td>
              <td class="center-col">
                <span class="status-pill tag-success">${formatPercent(o.increment_pct)}</span>
              </td>
              <td class="num-col">${fmtMoney(o.current_basic_pay)}</td>
              <td class="num-col" style="font-weight:700;color:var(--tvs-blue-deep)">${fmtMoney(o.revised_basic_pay)}</td>
              <td class="num-col">${fmtMoney(o.revised_ctc)}</td>
              <td class="center-col">
                <button class="secondary-btn btn-sm" onclick="viewIncrementLetter('${o.employee_code}')">
                  View Letter
                </button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    console.error('Failed to load increment orders:', err);
  }
}

// Generate & View Formal TVS Sensing Solutions Increment Letter
async function viewIncrementLetter(empCode) {
  try {
    const data = await api('/api/increment-orders');
    const order = (data.orders || []).find((o) => o.employee_code === empCode);
    if (!order) {
      alert('Order not found for employee.');
      return;
    }

    const modal = document.getElementById('orderLetterModal');
    const body = document.getElementById('modalLetterBody');
    if (!modal || !body) return;

    const todayStr = new Date().toLocaleDateString('en-IN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    body.innerHTML = `
      <div class="letter-header">
        <div class="letter-logo-block">
          <img src="/logo.svg" alt="TVS Sensing Solutions" onerror="this.onerror=null;this.src='/tvs-logo.png';" />
          <div>
            <div class="letter-company-name">TVS SENSING SOLUTIONS</div>
            <div class="letter-company-sub">Private Limited • Human Resources Division</div>
          </div>
        </div>
        <div class="letter-meta">
          <div><strong>Ref:</strong> TVS-SS/HR/INC/${state.activeFinancialYear}/${order.employee_code}</div>
          <div><strong>Date:</strong> ${todayStr}</div>
        </div>
      </div>

      <div class="letter-emp-info">
        <div><strong>To,</strong></div>
        <div><strong>${order.employee_name}</strong> (${order.employee_code})</div>
        <div>Designation: <strong>${order.designation}</strong></div>
        <div>TVS Sensing Solutions Pvt. Ltd.</div>
      </div>

      <div class="letter-title">
        Annual Compensation Revision & Increment Letter — FY ${state.activeFinancialYear}
      </div>

      <p>Dear <strong>${order.employee_name}</strong>,</p>

      <p>
        On behalf of the Management of <strong>TVS Sensing Solutions Private Limited</strong>, we take great pleasure in congratulating you on your performance during the annual appraisal cycle for the financial year <strong>${state.activeFinancialYear}</strong>.
      </p>

      <p>
        In recognition of your dedicated contribution and appraisal rating of <strong>${order.appraisal_score} marks</strong> (Grade <strong>${order.appraisal_grade}</strong>), the Management is pleased to revise your compensation with an increment of <strong>${formatPercent(order.increment_pct)}</strong>, effective from <strong>01-April-2025</strong>.
      </p>

      <table class="letter-table">
        <thead>
          <tr>
            <th>Salary Component</th>
            <th style="text-align:right">Current Structure (₹ / Month)</th>
            <th style="text-align:right">Revised Structure (₹ / Month)</th>
            <th style="text-align:right">Increment (%)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Basic Pay</strong></td>
            <td style="text-align:right">${fmtMoney(order.current_basic_pay)}</td>
            <td style="text-align:right;font-weight:700;color:var(--tvs-blue-primary)">${fmtMoney(order.revised_basic_pay)}</td>
            <td style="text-align:right;font-weight:700;color:var(--status-success-text)">+${formatPercent(order.increment_pct)}</td>
          </tr>
          <tr>
            <td><strong>Gross Salary</strong></td>
            <td style="text-align:right">${fmtMoney(order.current_gross_salary)}</td>
            <td style="text-align:right;font-weight:700">${fmtMoney(order.revised_gross_salary)}</td>
            <td style="text-align:right">+${formatPercent(order.increment_pct)}</td>
          </tr>
          <tr style="background:var(--tvs-blue-ultralight);font-weight:700">
            <td><strong>Total Monthly CTC</strong></td>
            <td style="text-align:right">${fmtMoney(order.current_ctc_1)}</td>
            <td style="text-align:right;color:var(--tvs-blue-deep)">${fmtMoney(order.revised_ctc)}</td>
            <td style="text-align:right">+${formatPercent(order.increment_pct)}</td>
          </tr>
        </tbody>
      </table>

      <p>
        All other terms and conditions of your employment contract remain unchanged. We look forward to your continued commitment and valuable partnership as we pursue our growth objectives.
      </p>

      <div class="letter-signature-block">
        <div>
          <div class="sig-name">Asha Kumar</div>
          <div class="sig-title">Head – Human Resources</div>
          <div class="sig-title">TVS Sensing Solutions Pvt. Ltd.</div>
        </div>
        <div style="text-align:right">
          <div class="sig-name">Authorized Signatory</div>
          <div class="sig-title">Corporate Compensation & Benefits</div>
        </div>
      </div>
    `;

    modal.classList.remove('hidden');
  } catch (err) {
    console.error('Failed to view increment letter:', err);
  }
}
window.viewIncrementLetter = viewIncrementLetter;

// ==========================================================================
// 13. FINANCIAL YEAR MANAGEMENT
// ==========================================================================
async function loadYears() {
  try {
    const data = await api('/api/financial-years');
    const items = data.years || [];
    const list = document.getElementById('yearList');
    if (!list) return;

    list.innerHTML = items.map((item) => `
      <div class="list-item">
        <div>
          <strong>FY ${item.year_name}</strong>
          <span style="color:var(--text-muted);font-size: 14px;margin-left:8px;">${item.description || 'Business year'}</span>
        </div>
        <div>
          ${item.is_active
            ? '<span class="status-pill tag-success">Active Year</span>'
            : `<button class="secondary-btn btn-sm" onclick="activateFinancialYear(${item.id})">Set Active</button>`}
        </div>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load years:', err);
  }
}

async function activateFinancialYear(yearId) {
  try {
    await api('/api/financial-years/activate', {
      method: 'POST',
      body: JSON.stringify({ id: Number(yearId) }),
    });
    await loadYears();
    await loadDashboard();
    alert('Active financial year updated successfully.');
  } catch (err) {
    alert(`Failed to activate year: ${err.message}`);
  }
}
window.activateFinancialYear = activateFinancialYear;

// ==========================================================================
// 14. USER MANAGEMENT, AUDIT HISTORY & SETTINGS
// ==========================================================================
async function loadUsers() {
  try {
    const data = await api('/api/users');
    const items = data.users || [];
    const list = document.getElementById('userList');
    if (!list) return;

    list.innerHTML = items.map((u) => `
      <div class="list-item">
        <div>
          <strong>${u.full_name}</strong> <span style="color:var(--tvs-blue-primary)">(${u.email})</span>
          <div style="font-size: 14px;color:var(--text-secondary)">Role: ${u.role_name} • Department: ${u.department}</div>
        </div>
        <span class="status-pill tag-success">Active</span>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load users:', err);
  }
}

async function loadAuditLog() {
  try {
    const data = await api('/api/audit-log');
    const logs = data.logs || [];
    const tbody = document.getElementById('auditTableBody');
    if (!tbody) return;

    tbody.innerHTML = logs.map((log) => `
      <tr>
        <td><span class="tag-pill tag-info">${log.action_type}</span></td>
        <td><strong>${log.entity_name}</strong></td>
        <td>${log.user_name || 'System Administrator'}</td>
        <td>${log.description}</td>
        <td>${new Date(log.created_at).toLocaleString('en-IN')}</td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Failed to load audit logs:', err);
  }
}

async function loadSettings() {
  try {
    const data = await api('/api/settings');
    const settings = data.settings || [];
    const list = document.getElementById('settingsList');
    if (!list) return;

    list.innerHTML = settings.map((s) => `
      <div class="list-item">
        <div>
          <strong>${s.setting_key}</strong>
          <span style="color:var(--text-muted);font-size: 14px;margin-left:8px;">${s.description || 'System property'}</span>
        </div>
        <span class="tag-pill tag-tvs">${s.setting_value}</span>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load settings:', err);
  }
}

// ==========================================================================
// FORM SUBMISSION EVENT HANDLERS
// ==========================================================================
async function handleNewEmployeeSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    employee_code: form.get('employee_code'),
    employee_name: form.get('employee_name'),
    date_of_probation: form.get('date_of_probation'),
    current_basic_pay: form.get('current_basic_pay'),
    current_gross_salary: form.get('current_gross_salary'),
    current_ctc_1: form.get('current_ctc_1'),
    appraisal_score: form.get('appraisal_score'),
    appraisal_grade: form.get('appraisal_grade'),
  };

  try {
    await api('/api/employee-master', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    alert(`Employee ${payload.employee_code} added successfully.`);
    e.currentTarget.reset();
    document.getElementById('addEmployeePanel')?.classList.add('hidden');
    await loadEmployees();
    await loadDashboard();
  } catch (err) {
    alert(`Failed to add employee: ${err.message}`);
  }
}

async function handleNewPromotionSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    employee_id: Number(form.get('employee_id')),
    previous_designation: form.get('previous_designation'),
    new_designation: form.get('new_designation'),
    effective_date: form.get('effective_date'),
    comments: form.get('comments'),
  };

  try {
    await api('/api/promotion-history', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    alert('Promotion recorded successfully.');
    e.currentTarget.reset();
    document.getElementById('addPromotionPanel')?.classList.add('hidden');
    await loadPromotionHistory();
    await loadEmployees();
  } catch (err) {
    alert(`Failed to record promotion: ${err.message}`);
  }
}

async function handleGradeSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    grade_value: form.get('grade_value'),
    sequence: form.get('sequence'),
    is_active: form.get('is_active') ? 1 : 0,
  };
  try {
    await api('/api/grades', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadGrades();
  } catch (err) {
    alert(`Failed to save grade: ${err.message}`);
  }
}

async function handleRangeSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    label: form.get('label'),
    min_score: form.get('min_score'),
    max_score: form.get('max_score'),
    sequence: form.get('sequence'),
    is_active: 1,
  };
  try {
    await api('/api/performance-ranges', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadRanges();
  } catch (err) {
    alert(`Failed to save score range: ${err.message}`);
  }
}

async function handleModelSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    name: form.get('name'),
    description: form.get('description'),
    formula: form.get('formula'),
  };
  try {
    await api('/api/models', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadModels();
    await loadComparison();
    alert('New simulation model created successfully.');
  } catch (err) {
    alert(`Failed to save model: ${err.message}`);
  }
}

async function handleYearSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    year_name: form.get('year_name'),
    description: form.get('description'),
    is_active: form.get('is_active') ? 1 : 0,
  };
  try {
    await api('/api/financial-years', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadYears();
    alert('Financial year added.');
  } catch (err) {
    alert(`Failed to add year: ${err.message}`);
  }
}

async function handleUserSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    full_name: form.get('full_name'),
    email: form.get('email'),
    role_name: form.get('role_name'),
    department: form.get('department'),
    status: 1,
  };
  try {
    await api('/api/users', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadUsers();
    alert('User created.');
  } catch (err) {
    alert(`Failed to add user: ${err.message}`);
  }
}

async function handleSettingsSubmit(e) {
  e.preventDefault();
  const form = new FormData(e.currentTarget);
  const payload = {
    setting_key: form.get('setting_key'),
    setting_value: form.get('setting_value'),
    description: form.get('description'),
  };
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
    e.currentTarget.reset();
    await loadSettings();
    alert('Setting saved.');
  } catch (err) {
    alert(`Failed to save setting: ${err.message}`);
  }
}

// ==========================================================================
// SYSTEM INITIALIZATION
// ==========================================================================
// open the page named in the address (#page-id), on start-up and when the address changes
// the score upload is Appraisal › Upload Appraisal Values: old addresses open it there (history / ranges sections opened)
const pmLegacy = { 'performance-score-upload': 'upload', 'score-upload-history': 'history', 'performance-management': 'upload', 'performance-ranges': 'ranges' };
const openPmLegacy = (id) => { if (typeof openPerformancePanel === 'function') openPerformancePanel(pmLegacy[id]); else navigateTo('appraisal-upload'); };
const openRoute = () => { const id = location.hash.slice(1); if (pmLegacy[id]) return openPmLegacy(id); if (id !== state.selectedSection && navItems.some((i) => i.id === id)) navigateTo(id); };
// Model Creation is the primary screen: it opens when the address names no known page
const openStart = () => { const id = location.hash.slice(1); if (pmLegacy[id]) return openPmLegacy(id); navigateTo(navItems.some((i) => i.id === id) ? id : 'model-creation'); };
window.addEventListener('hashchange', openRoute);

async function init() {
  renderNav();
  openStart();

  // Sidebar toggle
  document.getElementById('sidebarToggle')?.addEventListener('click', () => {
    document.getElementById('sidebar')?.classList.toggle('collapsed');
  });

  // Quick action buttons in dashboard
  document.getElementById('btnQuickSimulate')?.addEventListener('click', () => {
    navigateTo('salary-simulation');
  });
  document.getElementById('btnQuickOrders')?.addEventListener('click', () => {
    navigateTo('increment-order-generation');
  });
  document.getElementById('btnGoToComparison')?.addEventListener('click', () => {
    navigateTo('financial-comparison');
  });

  // Employee Master controls
  document.getElementById('employeeSearch')?.addEventListener('input', loadEmployees);
  document.getElementById('employeeFilterGrade')?.addEventListener('change', loadEmployees);
  document.getElementById('employeeFilterEligibility')?.addEventListener('change', loadEmployees);
  document.getElementById('refreshEmployeeList')?.addEventListener('click', loadEmployees);

  // Add Employee toggle
  document.getElementById('btnToggleAddEmployee')?.addEventListener('click', () => {
    document.getElementById('addEmployeePanel')?.classList.toggle('hidden');
  });
  document.getElementById('btnCloseAddEmployee')?.addEventListener('click', () => {
    document.getElementById('addEmployeePanel')?.classList.add('hidden');
  });
  document.getElementById('btnCancelAddEmployee')?.addEventListener('click', () => {
    document.getElementById('addEmployeePanel')?.classList.add('hidden');
  });
  document.getElementById('newEmployeeForm')?.addEventListener('submit', handleNewEmployeeSubmit);

  // Add Promotion toggle
  document.getElementById('btnToggleAddPromotion')?.addEventListener('click', () => {
    document.getElementById('addPromotionPanel')?.classList.toggle('hidden');
  });
  document.getElementById('btnCloseAddPromotion')?.addEventListener('click', () => {
    document.getElementById('addPromotionPanel')?.classList.add('hidden');
  });
  document.getElementById('btnCancelAddPromotion')?.addEventListener('click', () => {
    document.getElementById('addPromotionPanel')?.classList.add('hidden');
  });
  document.getElementById('newPromotionForm')?.addEventListener('submit', handleNewPromotionSubmit);

  // Simulation controls
  document.getElementById('simulationForm')?.addEventListener('submit', runSimulation);
  document.getElementById('btnExportSimulation')?.addEventListener('click', exportSimulationCsv);
  document.getElementById('simTableSearch')?.addEventListener('input', () => {
    if (state.currentSimulation?.rows) renderSimulationTable(state.currentSimulation.rows);
  });

  // Order printing
  document.getElementById('printOrder')?.addEventListener('click', () => window.print());
  document.getElementById('btnPrintModalLetter')?.addEventListener('click', () => window.print());
  document.getElementById('btnCloseModalLetter')?.addEventListener('click', () => {
    document.getElementById('orderLetterModal')?.classList.add('hidden');
  });

  // Other forms
  document.getElementById('gradeForm')?.addEventListener('submit', handleGradeSubmit);
  document.getElementById('rangeForm')?.addEventListener('submit', handleRangeSubmit);
  document.getElementById('modelForm')?.addEventListener('submit', handleModelSubmit);
  document.getElementById('yearForm')?.addEventListener('submit', handleYearSubmit);
  document.getElementById('userForm')?.addEventListener('submit', handleUserSubmit);
  document.getElementById('settingsForm')?.addEventListener('submit', handleSettingsSubmit);

  // Initial Data Load
  await loadDashboard();
  await loadEmployees();
  await loadSalaryHistory();
  await loadPromotionHistory();
  await loadAppraisalHistory();
  await loadGrades();
  await loadRanges();
  await loadModels();
  await loadComparison();
  await loadFinalModelSelection();
  await loadIncrementOrders();
  await loadYears();
  await loadUsers();
  await loadAuditLog();
  await loadSettings();
}

// Start application
window.addEventListener('DOMContentLoaded', init);
