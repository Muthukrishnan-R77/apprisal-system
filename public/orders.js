/**
 * Increment Order Generation (Final Model Selection is in fms.js).
 * Data comes from /api/sim/* (approval snapshots built from the imported salary records).
 * Orders exist only for an approved model; nothing is approved automatically.
 * TEST approvals (status "TEST APPROVED") are always labelled and never treated as production approvals.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inr = (v, na) => (v === null || v === undefined ? (na ? '<span class="c-rule">' + na + '</span>' : '<span class="c-pend">—</span>') : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v));
  const STALE = 'The server is running older code. Stop it (Ctrl+C) and run "node server.js" again, then reload.';
  async function call(u, body) {
    const r = await fetch(u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown simulation endpoint' ? STALE : (j.error || 'HTTP ' + r.status));
    return j;
  }
  const bound = {};
  const badge = (status) => (status === 'TEST APPROVED' ? '<span class="tag-warn">TEST APPROVED</span>' : status === 'APPROVED' ? '<span class="tag-ok">PRODUCTION APPROVED</span>' : esc(status));

  // ------------------------------------------------------------ Increment Orders
  async function loadOrdersReal() {
    try {
      if (!bound.io) { bound.io = true; $('ioPrintAll').addEventListener('click', () => { if (!bound.cur) { alert('No approved model - there are no orders to print.'); return; } window.open('/api/sim/orders/print?approval=' + bound.cur, '_blank'); }); }
      const d = await call('/api/sim/orders');
      if (!d.approval) {
        bound.cur = null;
        let strip = ''; try { const fy = ((await call('/api/salary-calc/meta')).financialYears || [])[0]; if (fy && window.tvsFinalStripFor) strip = await window.tvsFinalStripFor(fy); } catch { /* optional */ }
        $('ioBanner').innerHTML = strip + '<div class="sim-alert warn"><strong>No model has been approved.</strong> Approve the confirmed final model in <em>Final Model Selection</em> first. No increment orders are generated automatically.</div>';
        $('ioTable').innerHTML = '<div class="sim-empty">No increment orders - no approved model.</div>'; $('ioSub').textContent = ''; $('ioNote').textContent = '';
        return;
      }
      const a = d.approval; bound.cur = a.id;
      let strip = ''; try { if (window.tvsFinalStripFor) strip = await window.tvsFinalStripFor(a.fy); } catch { /* optional */ }
      const test = a.status === 'TEST APPROVED';
      $('ioBanner').innerHTML = strip + `<div class="sim-alert ${test ? 'warn' : 'ok'}">${badge(a.status)} <strong>${esc(a.module_name)}</strong> - ${esc(a.module.increment_type === 'PERCENT' ? 'percentage' : 'fixed amount')} on ${esc(a.module.basis)} · FY ${esc(a.fy)} · effective <strong>${esc(a.effective_date)}</strong> · approved by ${esc(a.approved_by)} on ${esc(String(a.approved_at).slice(0, 10))}.${test ? ' <strong>TEST DATA - testing only, not a company approval.</strong>' : ''}${a.basic_only ? ' <strong>Basic only</strong> - Gross/CTC not approved.' : ''}${a.provisional ? ' <strong>PROVISIONAL</strong> - Gross/CTC recalculation rules are not HR-approved.' : ''}</div>`;
      $('ioSub').textContent = `${d.lines.length} employee orders · approval #${a.id}`;
      const NA = a.is_test ? 'Not Approved – TEST' : 'Not approved';
      $('ioTable').innerHTML = `<table class="sim-grid"><thead><tr><th>Emp Code</th><th>Name</th><th>Grade</th><th>Previous Basic</th><th>Revised Basic</th><th>Previous Gross</th><th>Revised Gross</th><th>Previous CTC</th><th>Revised CTC</th><th>Increment</th><th>%</th><th>Effective</th><th>Letter</th></tr></thead><tbody>${d.lines.map((l) => `<tr><td>${esc(l.empcode)}</td><td class="l">${esc(l.emp_name)}</td><td>${esc(l.grade ?? '—')}</td><td>${inr(l.prev_basic)}</td><td><strong>${inr(l.approved_basic)}</strong></td><td>${inr(l.prev_gross)}</td><td><strong>${inr(l.approved_gross, NA)}</strong></td><td>${inr(l.prev_ctc)}</td><td><strong>${inr(l.approved_ctc, NA)}</strong></td><td>${inr(l.increment_amount)}</td><td>${l.increment_pct === null ? '—' : Number(l.increment_pct).toFixed(2) + '%'}</td><td class="l">${esc(a.effective_date)}</td><td class="l"><button class="secondary-btn btn-sm io-letter" data-emp="${esc(l.empcode)}" type="button">View / PDF</button></td></tr>`).join('')}</tbody></table>`;
      $('ioNote').textContent = 'Values are the approved snapshot taken at approval time and do not change when the simulation is re-run. “View / PDF” opens the individual letter - choose Save as PDF in the print dialog.';
      document.querySelectorAll('.io-letter').forEach((b) => b.addEventListener('click', () => window.open(`/api/sim/orders/letter?approval=${a.id}&emp=${encodeURIComponent(b.dataset.emp)}`, '_blank')));
    } catch (e) { $('ioBanner').innerHTML = `<div class="sim-alert err">${esc(e.message)}</div>`; $('ioTable').innerHTML = ''; }
  }

  window.loadIncrementOrders = loadOrdersReal;
})();
