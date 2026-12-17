/**
 * Employee Salary History page - reads imported company data (emp_ctc / Sheet1) from /api/sim/salary-history.
 * Blank source cells are displayed as "—" (missing), never as 0.
 */
(function () {
  const H = { data: null, ready: false, tab: 'rec' };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const blank = (v) => v === null || v === undefined || v === '';
  const TEXT_COLS = ['EmpCode', 'Increment_Date', 'EmpName', 'DOP', 'Active'];
const fmt = (v, c) => {
    if (blank(v)) return '<span class="c-pend">—</span>';
    const n = typeof v === 'number' ? v : (!TEXT_COLS.includes(c) && /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);
    return n === null ? esc(v) : new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 }).format(n);
  };
  async function get(u) { const r = await fetch(u); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }
  async function post(u, b) { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; }

  const GROUPS = {
    core: ['Basic', 'DA', 'Basic + DA', 'HRA', 'Gross', 'CTC'],
    allow: ['Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', 'Gross'],
    ded: ['Gross', 'PF', 'ESI', 'Bonus', 'CTC'],
    incr: ['Gross', 'CTC', 'Incre_amt', 'Incre_Per', 'c1_Incre_amt', 'c1_Incre_per', 'c2_Incre_amt', 'c2_Incre_per', 'c3_Incre_amt', 'c3_Incre_per'],
    ctcs: ['CTC', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers'],
  };
  const query = () => {
    const p = new URLSearchParams();
    if ($('shEmp').value) p.set('emp', $('shEmp').value);
    if ($('shFy').value) p.set('fy', $('shFy').value);
    if ($('shQ').value.trim()) p.set('q', $('shQ').value.trim());
    return p.toString();
  };

  window.loadSalaryHistoryPage = async function () {
    try {
      if (!H.ready) bind();
      const all = await get('/api/sim/salary-history');
      const emps = [...new Map(all.rows.map((r) => [r.EmpCode, r.EmpName])).entries()];
      const keep = (id) => $(id).value;
      const e0 = keep('shEmp'), f0 = keep('shFy');
      $('shEmp').innerHTML = '<option value="">All employees</option>' + emps.map(([c, n]) => `<option value="${esc(c)}">${esc(c)} – ${esc(n)}</option>`).join('');
      $('shFy').innerHTML = '<option value="">All financial years</option>' + all.financialYears.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
      if (e0) $('shEmp').value = e0; if (f0) $('shFy').value = f0;
      H.all = all;
      await refresh();
      renderValidation();
    } catch (e) { $('shTable').innerHTML = `<div class="sim-alert err">Could not load salary history: ${esc(e.message)}</div>`; }
  };

  async function refresh() {
    H.data = await get('/api/sim/salary-history?' + query());
    renderKpis(); renderTable(); renderCompare();
  }

  function renderKpis() {
    const rows = H.data.rows, codes = new Set(rows.map((r) => r.EmpCode));
    const incs = rows.map((r) => r.Incre_Per).filter((v) => typeof v === 'number');
    const avg = incs.length ? incs.reduce((a, b) => a + b, 0) / incs.length : null;
    const matched = [...codes].filter((c) => rows.find((r) => r.EmpCode === c).inMaster).length;
    const yrs = new Set(rows.map((r) => r.Increment_Date));
    $('shKpis').innerHTML = [
      ['Salary Records', rows.length, 'as imported'],
      ['Employees', codes.size, `${matched} matched in Employee Master`],
      ['Financial Years', yrs.size, 'labels as supplied'],
      ['Average Past Increment', avg === null ? '—' : avg.toFixed(2) + '%', `${incs.length} records with Incre_Per`],
      ['Missing Values', rows.reduce((a, r) => a + H.data.columns.filter((c) => blank(r[c])).length, 0), 'blank cells (not zero)'],
      ['Active Records', rows.filter((r) => String(r.Active).toUpperCase() === 'Y').length, `${rows.filter((r) => blank(r.Active)).length} with blank status`],
    ].map(([t, v, s]) => `<div class="kpi"><span class="kpi-t">${t}</span><strong>${v}</strong><small>${s}</small></div>`).join('');
  }

  function renderTable() {
    const rows = H.data.rows;
    if (!rows.length) { $('shTable').innerHTML = '<div class="sim-empty">No salary records match the selection.</div>'; $('shNote').textContent = ''; return; }
    const cols = GROUPS[$('shGroup').value] || H.data.columns.filter((c) => !['EmpCode', 'Increment_Date', 'EmpName'].includes(c));
    const body = rows.map((r, i) => `<tr class="shrow" data-i="${i}"><td class="l">▸</td><td>${esc(r.EmpCode)}</td><td class="l">${esc(r.EmpName)}</td><td class="l">${esc(r.Increment_Date)}</td>${cols.map((c) => `<td>${fmt(r[c], c)}</td>`).join('')}<td>${fmt(r.Active, "Active")}</td><td>${fmt(r.rank, "rank")}</td><td class="l vstat ${r.inMaster ? 'ok' : 'bad'}">${esc(r.matchStatus)}</td></tr>
      <tr class="shdet" id="shd${i}" hidden><td colspan="${cols.length + 7}"><div class="sh-detail">${H.data.columns.map((c) => `<div><span>${esc(c)}</span><b>${fmt(r[c], c)}</b></div>`).join('')}</div></td></tr>`).join('');
    $('shTable').innerHTML = `<table class="sim-grid"><thead><tr><th></th><th>EmpCode</th><th>EmpName</th><th>Increment_Date</th>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}<th>Active</th><th>rank</th><th>Employee Master</th></tr></thead><tbody>${body}</tbody></table>`;
    $('shNote').textContent = 'Click a row to expand all 34 source columns. Financial-year labels (including “2008-09 (1)” and “2008-09 (2)”) are shown exactly as supplied.';
    $('shTable').querySelectorAll('tr.shrow').forEach((tr) => tr.addEventListener('click', () => {
      const d = $('shd' + tr.dataset.i); d.hidden = !d.hidden; tr.firstElementChild.textContent = d.hidden ? '▸' : '▾';
    }));
  }

  // ---- compare two financial years of one employee
  function renderCompare() {
    const rows = H.all?.rows || [];
    const emps = [...new Set(rows.map((r) => r.EmpCode))];
    const e = H.cmpEmp && emps.includes(H.cmpEmp) ? H.cmpEmp : emps[0];
    H.cmpEmp = e;
    const mine = rows.filter((r) => r.EmpCode === e);
    const labels = mine.map((r) => r.Increment_Date);
    const a = labels.includes(H.cmpA) ? H.cmpA : labels[labels.length - 2] || labels[0];
    const b = labels.includes(H.cmpB) ? H.cmpB : labels[labels.length - 1];
    H.cmpA = a; H.cmpB = b;
    const ra = mine.find((r) => r.Increment_Date === a), rb = mine.find((r) => r.Increment_Date === b);
    const comps = ['Basic', 'DA', 'Basic + DA', 'HRA', 'Edn', 'Medi', 'Conv', 'Wash', 'Spl', 'PDA', 'Gross', 'PF', 'ESI', 'Bonus', 'CTC', 'CTC1', 'CTC2', 'CTC3', 'CTCOthers'];
    const sel = (id, val, opts) => `<select id="${id}">${opts.map((o) => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    const line = (c) => {
      const x = ra?.[c], y = rb?.[c];
      if (blank(x) || blank(y) || typeof x !== 'number' || typeof y !== 'number') return `<tr><td class="l">${c}</td><td>${fmt(x, "n")}</td><td>${fmt(y, "n")}</td><td class="c-pend">n/a</td><td class="c-pend">n/a</td></tr>`;
      const d = y - x; const p = x !== 0 ? (d / x) * 100 : null;
      return `<tr><td class="l">${c}</td><td>${fmt(x, "n")}</td><td>${fmt(y, "n")}</td><td>${d > 0 ? '+' : ''}${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(d)}</td><td>${p === null ? 'n/a' : (p > 0 ? '+' : '') + p.toFixed(2) + '%'}</td></tr>`;
    };
    $('shTabCmp').innerHTML = `<div class="sim-rules"><label>Employee${sel('cmpE', e, emps)}</label><label>From year${sel('cmpA', a, labels)}</label><label>To year${sel('cmpB', b, labels)}</label></div>
      <table class="sim-cfg"><thead><tr><th>Component</th><th>${esc(a)}</th><th>${esc(b)}</th><th>Change</th><th>% change</th></tr></thead><tbody>${comps.map(line).join('')}</tbody></table>
      <div class="sim-note">“n/a” appears where either year has no recorded value; blanks are never compared as zero.</div>`;
    ['cmpE', 'cmpA', 'cmpB'].forEach((id) => $(id).addEventListener('change', () => { H.cmpEmp = $('cmpE').value; if (id === 'cmpE') { H.cmpA = H.cmpB = null; } else { H.cmpA = $('cmpA').value; H.cmpB = $('cmpB').value; } renderCompare(); }));
  }

  // ---- validation report + CSV import
  async function renderValidation() {
    let v;
    try { v = await get('/api/sim/salary-validation'); } catch (e) { $('shTabVal').innerHTML = `<div class="sim-alert err">${esc(e.message)}</div>`; return; }
    const by = {}; v.inconsistencies.forEach((i) => { (by[i.type] = by[i.type] || []).push(i); });
    $('shTabVal').innerHTML = `
      <div class="sim-import"><button class="primary-btn" id="shCsvGo" type="button">Import company-data/emp_ctc.csv</button><input type="file" id="shCsvFile" accept=".csv" /><button class="secondary-btn" id="shCsvUp" type="button">Import selected CSV</button><span id="shCsvMsg" class="sim-msg"></span></div>
      <div class="sim-note">Import is repeatable: existing records are matched on EmpCode + Increment_Date and never duplicated or overwritten; differences are reported.</div>
      <table class="sim-cfg"><tbody>
        <tr><td class="l">1. Total records</td><td class="l">${v.totalRecords}</td></tr>
        <tr><td class="l">2. Unique employee codes</td><td class="l">${v.uniqueEmployees} — ${v.employees.map((e) => `${esc(e.empcode)} ${esc(e.name)} (${e.records})`).join(', ')}</td></tr>
        <tr><td class="l">3. Financial years (${v.financialYears.length})</td><td class="l">${v.financialYears.map((f) => esc(f.label) + (f.records > 1 ? ` ×${f.records}` : '')).join(', ')}</td></tr>
        <tr><td class="l">4. Missing values (${v.missingCells} blank cells)</td><td class="l">${Object.entries(v.missingValuesByColumn).map(([c, n]) => `${esc(c)}: ${n}`).join(' · ')}</td></tr>
        <tr><td class="l">5. Duplicate records</td><td class="l">Same employee + year: ${v.duplicates.sameEmployeeAndYear.length}; exact duplicate rows: ${v.duplicates.exactDuplicateRows}</td></tr>
        <tr><td class="l">6. Active / inactive</td><td class="l">Active Y: ${v.active.Y} · Inactive N: ${v.active.N} · Blank: ${v.active.blank}</td></tr>
        <tr><td class="l">7. Employee Master matching</td><td class="l">Matched: ${v.masterMatching.matched.length ? esc(v.masterMatching.matched.join(', ')) : 'none'} · <strong>Unmatched: ${esc(v.masterMatching.unmatched.join(', ') || 'none')}</strong> (records kept; master has ${v.masterMatching.masterRecords} employees)</td></tr>
      </tbody></table>
      <h5>Incre_Per check base (configurable - not assumed)</h5>
      <div class="sim-note">Each candidate base is tested against every record that has Incre_amt and Incre_Per. Mismatches below are reported against the base you select; no value is changed.</div>
      <div class="sim-rules"><label>Check base<select id="shBase">${['PREVIOUS_GROSS', 'CURRENT_GROSS', 'PREVIOUS_BASIC', 'CURRENT_BASIC', 'PREVIOUS_CTC', 'CURRENT_CTC', 'NONE'].map((b) => `<option ${b === v.incrementCheckBase ? 'selected' : ''}>${b}</option>`).join('')}</select></label></div>
      <table class="sim-cfg"><thead><tr><th>Candidate base</th><th>Records tested</th><th>Records matching Incre_Per</th></tr></thead><tbody>${v.incrementBaseFit.map((f) => `<tr><td class="l">${esc(f.base)}</td><td class="l">${f.tested}</td><td class="l">${f.matched}</td></tr>`).join('')}</tbody></table>
      <h5>Data inconsistencies</h5>
      <table class="sim-cfg"><thead><tr><th>Type</th><th>Count</th><th>Examples</th></tr></thead><tbody>${Object.entries(by).map(([t, a]) => `<tr><td class="l">${esc(t)}</td><td>${a.length}</td><td class="l">${a.slice(0, 6).map((i) => esc(i.empcode + ' ' + i.fy)).join(', ')}${a.length > 6 ? ' …' : ''}</td></tr>`).join('') || '<tr><td class="l" colspan="3">None found</td></tr>'}</tbody></table>`;
    $('shBase').addEventListener('change', async () => { try { await post('/api/sim/settings', { settings: { increment_check_base: $('shBase').value } }); await renderValidation(); setTab('val'); } catch (e) { alert(e.message); } });
    const done = async (fn) => { const m = $('shCsvMsg'); try { m.textContent = 'Importing…'; m.className = 'sim-msg'; const r = await fn(); await window.loadSalaryHistoryPage(); setTab('val'); $('shCsvMsg').textContent = `CSV read ${r.csv.read}: ${r.csv.added} added, ${r.csv.identical} identical to stored, ${r.csv.differing} differing.`; $('shCsvMsg').className = 'sim-msg ok'; } catch (e) { m.textContent = e.message; m.className = 'sim-msg bad'; } };
    $('shCsvGo').addEventListener('click', () => done(() => post('/api/sim/import-csv', {})));
    $('shCsvUp').addEventListener('click', () => { const f = $('shCsvFile').files[0]; if (!f) { $('shCsvMsg').textContent = 'Choose a CSV first.'; $('shCsvMsg').className = 'sim-msg bad'; return; } done(async () => post('/api/sim/import-csv', { fileName: f.name, text: await f.text() })); });
  }

  function setTab(t) {
    H.tab = t;
    document.querySelectorAll('[data-shtab]').forEach((b) => b.classList.toggle('active', b.dataset.shtab === t));
    ['Rec', 'Cmp', 'Val'].forEach((k) => { $('shTab' + k).hidden = k.toLowerCase() !== t; });
  }
  function bind() {
    H.ready = true;
    ['shEmp', 'shFy'].forEach((id) => $(id).addEventListener('change', refresh));
    $('shGroup').addEventListener('change', renderTable);
    let t; $('shQ').addEventListener('input', () => { clearTimeout(t); t = setTimeout(refresh, 250); });
    $('shXlsx').addEventListener('click', () => { window.location.href = '/api/sim/salary-history.xlsx?' + query(); });
    $('shPdf').addEventListener('click', () => window.open('/api/sim/salary-history-report?' + query(), '_blank'));
    document.querySelectorAll('[data-shtab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.shtab)));
  }
})();
