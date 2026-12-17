/**
 * Employee Promotion Journey (top of the Promotion History page). Data: /api/promo/journey* - one employee at a time.
 * Nothing is invented: unknown values read "Not Available"; "Present", invalid and duplicate rows are listed apart.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NA = '<span class="pj-na">Not Available</span>';
  const v = (x) => (x === null || x === undefined || x === '' ? NA : esc(x));
  const niceDate = (iso) => { const d = new Date(iso + 'T00:00:00Z'); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
  const S = { code: null, data: null, selected: null, seq: 0, searchSeq: 0, items: [], active: -1, built: false };

  async function get(url) {
    const r = await fetch(url); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'Unknown promotion endpoint' ? 'The server is running older code. Stop it (Ctrl+C), start it again, then reload.' : (j.error || 'HTTP ' + r.status));
    return j;
  }

  function build() {
    $('pjRoot').innerHTML = `<div class="pj-card">
      <div class="pj-top"><div class="pj-ttl"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="5" cy="18" r="2"/><path d="M7 18h4M14 18h5M9 14h6M15 14V5l5 2-5 2"/></svg><div><h4>Employee Promotion Journey</h4><p>Year-wise Grade Progression &amp; Promotion Flow</p></div></div>
        <div class="pj-search"><label for="pjQ">Search employee</label>
          <input id="pjQ" type="search" autocomplete="off" placeholder="Employee code or name" role="combobox" aria-expanded="false" aria-controls="pjList" />
          <ul id="pjList" class="pj-list" role="listbox" hidden></ul></div></div>
            <div id="pjLoad" class="pj-load" hidden>Loading promotion journey…</div>
      <div id="pjBody" class="pj-body"><div class="pj-empty">Search for an employee to see the promotion journey.</div></div>
      <div id="pjExtra"></div></div>`;
    const q = $('pjQ'); let t;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 180); });
    q.addEventListener('focus', () => { q.select(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!S.items.length) return; e.preventDefault(); S.active = (S.active + (e.key === 'ArrowDown' ? 1 : -1) + S.items.length) % S.items.length; drawList(); }
      else if (e.key === 'Enter') { e.preventDefault(); const pick = S.items[Math.max(0, S.active)]; if (pick && !$('pjList').hidden) choose(pick.code); }
      else if (e.key === 'Escape') closeList();
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.pj-search')) closeList(); });
    S.built = true;
  }

  async function search() {
    const text = $('pjQ').value.trim(), my = ++S.searchSeq;
    if (!text) { S.items = []; closeList(); return; }
    try {
      const d = await get('/api/promo/journey-search?q=' + encodeURIComponent(text));
      if (my !== S.searchSeq) return;
      S.items = d.results; S.active = d.results.length ? 0 : -1; drawList(true);
    } catch (e) { S.items = []; $('pjList').innerHTML = `<li class="pj-none">${esc(e.message)}</li>`; $('pjList').hidden = false; }
  }
  function drawList() {
    const list = $('pjList');
    list.innerHTML = S.items.length ? S.items.map((x, i) => `<li role="option" data-code="${esc(x.code)}" class="${i === S.active ? 'on' : ''}" aria-selected="${i === S.active}"><b>${esc(x.code)}</b> ${esc(x.name || '')} <small>${esc(x.dept || '')}</small></li>`).join('') : '<li class="pj-none">No employee matches.</li>';
    list.hidden = false; $('pjQ').setAttribute('aria-expanded', 'true');
    list.querySelectorAll('li[data-code]').forEach((li) => li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(li.dataset.code); }));
  }
  function closeList() { const l = $('pjList'); if (l) { l.hidden = true; $('pjQ').setAttribute('aria-expanded', 'false'); } }

  async function choose(code) {
    closeList(); S.searchSeq++;
    const my = ++S.seq;
    $('pjLoad').hidden = false;
    try {
      const [d] = await Promise.all([get('/api/promo/journey/' + encodeURIComponent(code)), loadScale()]);
      if (my !== S.seq) return;
      S.code = code; S.data = d; S.selected = null;
      $('pjQ').value = d.employee.code + ' – ' + (d.employee.name || ''); $('pjQ').blur();
      render();
    } catch (e) {
      if (my !== S.seq) return;
      $('pjBody').innerHTML = `<div class="pj-empty pj-err">Could not load the journey: ${esc(e.message)}</div>`; $('pjExtra').innerHTML = '';
    } finally { if (my === S.seq) $('pjLoad').hidden = true; }
  }

  const milestones = () => {
    const d = S.data;
    let k = 0;
    return [{ kind: 'join', year: d.joining.year, sub: d.joining.date ? niceDate(d.joining.date) : 'Date Not Available', grade: d.joining.grade, seq: 'Joining', caption: 'Joining (DOP)' },
      ...d.events.map((e, i) => {
        // only a grade increase is numbered as a promotion; other records are named for what they are
        const what = e.change === 'Grade increase' ? 'Promotion ' + (++k) : e.change === 'First recorded grade' ? 'First recorded grade' : e.change === 'Grade decrease' ? 'Grade Decrease – review' : e.change === 'No grade change' ? 'No grade change' : e.change;
        return { kind: e.latest ? 'latest' : 'mid', year: e.year, sub: e.date ? 'Promotion Date' : 'Financial Year', grade: e.grade, seq: what, caption: what, event: e, index: i + 1, down: e.change === 'Grade decrease' };
      })];
  };

  // ---------------------------------------------------------------- chart (SVG). Nothing is invented: only recorded grades are plotted.
  let GRADES = null; // the configured grade scale (Grades table), loaded once
  async function loadScale() { if (GRADES) return; try { const j = await get('/api/grades'); GRADES = [...new Set((j.grades || []).filter((g) => g.is_active !== 0).map((g) => Number(g.grade_value)).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b); } catch { GRADES = []; } }
  const fyStart = (s) => { const m = /^(\d{4})/.exec(String(s ?? '')); return m ? Number(m[1]) : null; };
  // the DOP date is placed in its financial year (April - March)
  const joinFy = (d) => { if (!d.joining.date) return null; const t = new Date(d.joining.date + 'T00:00:00Z'); return Number.isNaN(t.getTime()) ? null : (t.getUTCMonth() < 3 ? t.getUTCFullYear() - 1 : t.getUTCFullYear()); };
  const yrs = (n) => n + (n === 1 ? ' year' : ' years');

  /** the facts every part of the display is built from, so the chart and the summary can never disagree */
  function analyse(d) {
    const recs = [];
    d.events.forEach((e, i) => { const x = fyStart(e.year), g = e.grade === null || e.grade === '' ? NaN : Number(e.grade); if (x !== null && Number.isFinite(g)) recs.push({ i: i + 1, x, g, e }); });
    recs.sort((a, b) => a.x - b.x || a.i - b.i);
    let k = 0; recs.forEach((r) => { if (r.e.change === 'Grade increase') r.k = ++k; });
    const pairs = [];
    for (let n = 1; n < recs.length; n++) { const a = recs[n - 1], b = recs[n]; pairs.push({ a, b, same: a.g === b.g, up: b.g > a.g, down: b.g < a.g, span: b.x - a.x }); }
    // verified no-promotion: the grade is the same at both ends of the period (two recorded years with an unchanged grade)
    const verified = pairs.filter((p) => p.same && p.span > 0);
    const longest = verified.reduce((m, p) => (!m || p.span > m.span ? p : m), null);
    const promos = recs.filter((r) => r.e.change === 'Grade increase');
    const between = promos.map((r, n) => (n ? { from: promos[n - 1], to: r, years: r.x - promos[n - 1].x } : null)).filter(Boolean);
    const first = recs[0] || null, latest = recs.length ? recs[recs.length - 1] : null;
    return { recs, pairs, verified, longest, promos, between, first, latest, jx: joinFy(d), skipped: d.events.length - recs.length };
  }

  function chart(d, A) {
    const W = 640, L = 40, Rm = 12, plotTop = 10, plotH = 250, NA = 30, axisH = 58, n0 = A.recs.length;
    if (!n0) return '';
    const xs = A.recs.map((r) => r.x); if (A.jx !== null) xs.push(A.jx);
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x1 === x0) { x0 -= 1; x1 += 1; }
    const cols = x1 - x0 + 1, colW = (W - L - Rm) / cols, px = (x) => L + (x - x0 + 0.5) * colW;
    // grade scale: the configured grades around the employee's recorded range, one step of margin each side
    const gs = A.recs.map((r) => r.g), gmin = Math.min(...gs), gmax = Math.max(...gs);
    let scale = (GRADES && GRADES.length ? GRADES : []).slice();
    if (scale.length < 2) { scale = []; for (let g = Math.floor(gmin * 10) / 10; g <= gmax + 1e-9; g += 0.1) scale.push(Math.round(g * 10) / 10); }
    let lo = 0, hi = scale.length - 1; scale.forEach((g, i) => { if (g <= gmin + 1e-9) lo = i; });  for (let i = scale.length - 1; i >= 0; i--) if (scale[i] >= gmax - 1e-9) hi = i;
    lo = Math.max(0, lo - 1); hi = Math.min(scale.length - 1, hi + 1);
    let ticks = scale.slice(lo, hi + 1); if (ticks.length < 2) ticks = [gmin - 0.1, gmax + 0.1].map((g) => Math.round(g * 10) / 10);
    const tMin = ticks[0], tMax = ticks[ticks.length - 1], gh = plotH - NA - 8;
    const py = (g) => plotTop + ((tMax - g) / (tMax - tMin)) * gh, naY = plotTop + plotH - 12, baseY = plotTop + plotH - NA + 2;
    const f = (v) => v.toFixed(1), gl = (g) => (Math.round(g * 100) / 100).toFixed(1);
    const dense = cols > 18;
    let out = '';
    // grid
    out += ticks.map((t) => `<line class="pj-gl" x1="${L}" x2="${W - Rm}" y1="${f(py(t))}" y2="${f(py(t))}"/><text class="pj-yt" x="${L - 7}" y="${f(py(t) + 3.5)}">${gl(t)}</text>`).join('');
    out += `<text class="pj-yt" x="${L - 7}" y="${naY + 3.5}">NA</text><line class="pj-gl" x1="${L}" x2="${W - Rm}" y1="${naY}" y2="${naY}" stroke-dasharray="2 3"/>`;
    let xt = ''; for (let x = x0; x <= x1; x++) xt += `<line class="pj-gv" x1="${f(px(x))}" x2="${f(px(x))}" y1="${plotTop}" y2="${plotTop + plotH}"/><text class="pj-xt" ${dense ? `transform="rotate(-60 ${f(px(x))} ${plotTop + plotH + 12})" text-anchor="end"` : 'text-anchor="middle"'} x="${f(px(x))}" y="${plotTop + plotH + 14}">${x}</text>`;
    out += xt;
    out += `<line class="pj-ax" x1="${L}" x2="${W - Rm}" y1="${plotTop + plotH}" y2="${plotTop + plotH}"/><line class="pj-ax" x1="${L}" x2="${L}" y1="${plotTop}" y2="${plotTop + plotH}"/>`;
    out += `<text class="pj-at" x="${(L + W - Rm) / 2}" y="${plotTop + plotH + (dense ? 52 : 38)}" text-anchor="middle">Financial Year (starting year: 2005 = FY 2005-06)</text><text class="pj-at" transform="rotate(-90 12 ${plotTop + plotH / 2})" x="12" y="${plotTop + plotH / 2}" text-anchor="middle">Grade</text>`;
    // periods: verified no promotion (hatched grey) and missing history (dotted amber)
    let bands = '', labels = '';
    A.pairs.forEach((p) => {
      const xa = px(p.a.x), xb = px(p.b.x), w = xb - xa;
      if (p.same && p.span > 0) {
        bands += `<rect class="pj-b-ok" x="${f(xa)}" y="${plotTop}" width="${f(w)}" height="${plotH - 0}"><title>No promotion, verified: grade ${gl(p.a.g)} in FY ${esc(p.a.e.year)} and still ${gl(p.b.g)} in FY ${esc(p.b.e.year)} (${yrs(p.span)})</title></rect>`;
        if (w >= 58) labels += `<text class="pj-bl" x="${f((xa + xb) / 2)}" y="${plotTop + plotH - 34}" text-anchor="middle">No Promotion</text><text class="pj-bl s" x="${f((xa + xb) / 2)}" y="${plotTop + plotH - 23}" text-anchor="middle">(${esc(p.a.e.year)} – ${esc(p.b.e.year)})</text>`;
      } else if (p.span > 1) {
        bands += `<rect class="pj-b-gap" x="${f(xa)}" y="${plotTop}" width="${f(w)}" height="${plotH}"><title>Insufficient historical data between FY ${esc(p.a.e.year)} (grade ${gl(p.a.g)}) and FY ${esc(p.b.e.year)} (grade ${gl(p.b.g)}): no record exists for the years in between</title></rect>`;
        if (w >= 92) labels += `<text class="pj-bl gap" x="${f((xa + xb) / 2)}" y="${plotTop + plotH - 23}" text-anchor="middle">Insufficient historical data</text>`;
      }
    });
    if (A.jx !== null && A.first && A.first.x - A.jx > 0) { const xa = px(A.jx), xb = px(A.first.x); bands += `<rect class="pj-b-gap" x="${f(xa)}" y="${plotTop}" width="${f(xb - xa)}" height="${plotH}"><title>Insufficient historical data from joining (FY ${A.jx}) to the first recorded grade (FY ${esc(A.first.e.year)})</title></rect>`; if (xb - xa >= 92) labels += `<text class="pj-bl gap" x="${f((xa + xb) / 2)}" y="${plotTop + plotH - 23}" text-anchor="middle">Insufficient historical data</text>`; }
    out += bands;
    // progression line and the soft area under it
    const pts = A.recs.map((r) => `${f(px(r.x))},${f(py(r.g))}`);
    out += `<polygon class="pj-area" points="${f(px(A.recs[0].x))},${f(baseY)} ${pts.join(' ')} ${f(px(A.recs[n0 - 1].x))},${f(baseY)}"/>`;
    A.pairs.forEach((p) => { out += `<line class="pj-ln ${p.down ? 'down' : ''}" x1="${f(px(p.a.x))}" y1="${f(py(p.a.g))}" x2="${f(px(p.b.x))}" y2="${f(py(p.b.g))}"/>`; });
    if (A.jx !== null) out += `<line class="pj-ln dash" x1="${f(px(A.jx))}" y1="${naY}" x2="${f(px(A.first.x))}" y2="${f(py(A.first.g))}"/>`;
    out += labels;
    // markers + callouts
    const items = [];
    if (A.jx !== null) items.push({ cx: px(A.jx), cy: naY, i: 0, kind: 'join', lines: [String(d.joining.year ?? A.jx), 'Joining', 'Grade: NA'], tip: `Joining (DOP ${d.joining.date ? niceDate(d.joining.date) : ''}); grade at joining is not recorded` });
    A.recs.forEach((r) => {
      const latest = r === A.latest, kind = latest ? 'latest' : r.e.change === 'Grade increase' ? 'promo' : r.e.change === 'Grade decrease' ? 'down' : r.e.change === 'First recorded grade' ? 'first' : 'same';
      const lab = latest ? '(Latest)' : kind === 'promo' ? `(Promotion ${r.k})` : kind === 'first' ? '(First Recorded)' : kind === 'down' ? '(Grade decrease)' : '';
      items.push({ cx: px(r.x), cy: py(r.g), i: r.i, kind, lines: lab ? [r.e.year, 'Grade ' + gl(r.g), lab] : null, tip: `FY ${r.e.year} · grade ${gl(r.g)} · ${r.e.change}${r.e.previousGrade ? ` (from ${r.e.previousGrade})` : ''}` });
    });
    const bw = 68, bh = 38, placed = []; let minTop = 1e9, callouts = '', marks = '';
    const clash = (x, y) => placed.some((q) => x < q.x + bw + 4 && x + bw + 4 > q.x && y < q.y + bh + 4 && y + bh + 4 > q.y) || items.some((o) => o.cx > x - 6 && o.cx < x + bw + 6 && o.cy > y - 6 && o.cy < y + bh + 12); // other boxes, and other markers
    items.slice().sort((a, b) => a.cx - b.cx).forEach((it) => {
      if (it.lines) {
        const bx = Math.min(Math.max(it.cx - bw / 2, 2), W - 2 - bw); let lv = 0, by = it.cy - 16 - bh;
        while (lv < 8 && clash(bx, by)) { lv++; by = it.cy - 16 - bh - lv * (bh + 5); }
        placed.push({ x: bx, y: by }); minTop = Math.min(minTop, by);
        callouts += `<g class="pj-co ${it.kind}" data-i="${it.i}"><rect x="${f(bx)}" y="${f(by)}" width="${bw}" height="${bh}" rx="9"/>${lv ? `<line x1="${f(it.cx)}" y1="${f(by + bh)}" x2="${f(it.cx)}" y2="${f(it.cy - 8)}" class="ld"/>` : ''}<path d="M${f(it.cx - 5)} ${f(by + bh)}L${f(it.cx)} ${f(by + bh + 7)}L${f(it.cx + 5)} ${f(by + bh)}Z"/>` +
          it.lines.map((t, n) => `<text x="${f(bx + bw / 2)}" y="${f(by + 13 + n * 11.5)}" class="${n === 0 ? 'a' : n === 1 ? 'b' : 'c'}">${esc(t)}</text>`).join('') + '</g>';
      }
    });
    items.forEach((it) => { marks += `<g class="pj-mk ${it.kind}" data-i="${it.i}" tabindex="0" role="button" aria-label="${esc(it.tip)}"><title>${esc(it.tip)}</title><circle cx="${f(it.cx)}" cy="${f(it.cy)}" r="${it.kind === 'same' ? 4.5 : it.kind === 'latest' ? 7.5 : 6.5}"/></g>`; });
    out += callouts + marks;
    const pad = Math.max(0, 6 - (minTop === 1e9 ? 0 : minTop)), H = plotTop + plotH + axisH + pad;
    return `<svg class="pj-svg" viewBox="0 0 ${W} ${f(H)}" role="group" aria-label="Grade progression by financial year"><defs>
      <pattern id="pjHatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#EEF3F8"/><line x1="0" y1="0" x2="0" y2="7" stroke="#C5D3E0" stroke-width="2"/></pattern>
      <pattern id="pjDots" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#FFFCF3"/><circle cx="4" cy="4" r="0.8" fill="#EBCB86"/></pattern>
      <linearGradient id="pjFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2F80ED" stop-opacity="0.22"/><stop offset="1" stop-color="#2F80ED" stop-opacity="0.03"/></linearGradient></defs><g transform="translate(0 ${f(pad)})">${out}</g></svg>`;
  }

  function summary(d, A) {
    const gl = (g) => (Math.round(g * 100) / 100).toFixed(1);
    const item = (cls, label, big, small) => `<div class="pj-sum-i ${cls}"><span class="pj-sum-ic" aria-hidden="true"></span><div><small>${label}</small><b>${big}</b>${small ? `<em>${small}</em>` : ''}</div></div>`;
    const na = '<span class="pj-na">Not Available</span>';
    return `<aside class="pj-sum"><h5>Journey Summary</h5>
      ${item('a', 'Total Promotions', String(A.promos.length), A.promos.length ? 'grade increases recorded' : 'no grade increase recorded')}
      ${item('b', 'First Recorded Grade', A.first ? `${gl(A.first.g)} <small class="in">(${esc(A.first.e.year)})</small>` : na, '')}
      ${item('c', 'Latest Grade', A.latest ? `${gl(A.latest.g)} <small class="in">(${esc(A.latest.e.year)})</small>` : na, '')}
      ${item('d', 'Longest Verified No-Promotion Period', A.longest ? `${yrs(A.longest.span)}` : 'None verified', A.longest ? `FY ${esc(A.longest.a.e.year)} – ${esc(A.longest.b.e.year)}, grade ${gl(A.longest.a.g)}` : 'needs two records with the same grade')}
    </aside>`;
  }

  function gapStrip(A) {
    if (!A.recs.length) return '';
    const first = A.first && A.promos.length ? `<li><span>First record → Promotion 1</span><b>${yrs(A.promos[0].x - A.first.x)}</b></li>` : '';
    const chips = A.between.map((b) => `<li><span>Promotion ${b.from.k} → ${b.to.k} <small>(${esc(b.from.e.year)} → ${esc(b.to.e.year)})</small></span><b>${yrs(b.years)}</b></li>`).join('');
    const skipped = A.skipped ? `<p class="pj-hint">${A.skipped} record(s) without a usable grade or year are not plotted (see the notes below).</p>` : '';
    return `<div class="pj-gaps"><h5>Years between promotions</h5>${first || chips ? `<ul>${first}${chips}</ul>` : '<p class="pj-hint">Fewer than two promotions are recorded, so no interval can be measured.</p>'}${skipped}</div>`;
  }

  function render() {
    const d = S.data, e = d.employee, A = analyse(d);
    const fact = (k, val) => `<div><dt>${k}</dt><dd>${val}</dd></div>`;
    $('pjBody').innerHTML = `<aside class="pj-emp">
        <div class="pj-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg></div>
        <strong class="pj-name">${v(e.name)}</strong>
        <dl>${fact('Emp. Code', v(e.code))}${fact('Department', v(e.department))}${fact('Current Grade', v(e.currentGrade))}${fact('DOJ <small>(DOP)</small>', e.dateOfJoining ? esc(niceDate(e.dateOfJoining)) : NA)}</dl>
        <p class="pj-note">${esc(e.joiningNote)}. Current Grade is from Employee Master.</p>
      </aside>
      <div class="pj-mid">
        <div class="pj-legend"><span><i class="join"></i>Joining</span><span><i class="mid"></i>Promotion (Grade Increase)</span><span><i class="latest"></i>Latest Recorded</span><span><i class="same"></i>No Promotion (Grade Unchanged)</span><span><i class="gap"></i>Insufficient historical data</span></div>
        ${A.recs.length ? `<div class="pj-chartwrap">${chart(d, A)}</div>${gapStrip(A)}` : '<div class="pj-msg">No promotion history available for this employee.</div>'}
        <div id="pjDetail" class="pj-detail" hidden></div>
      </div>${summary(d, A)}`;
    $('pjBody').querySelectorAll('.pj-mk[data-i], .pj-co[data-i]').forEach((b) => { b.addEventListener('click', () => select(Number(b.dataset.i))); b.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(Number(b.dataset.i)); } }); });
    document.dispatchEvent(new CustomEvent('journey:loaded', { detail: d }));
    $('pjExtra').innerHTML = (d.discrepancies.length ? `<div class="pj-warn"><b>Data discrepancy – please check</b><ul>${d.discrepancies.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '')
      + (d.excluded.length ? `<details class="pj-excl"><summary>${d.excluded.length} source record(s) not counted or shown on the timeline</summary><table><thead><tr><th>Source row</th><th>increment_date</th><th>grade</th><th>Why</th></tr></thead><tbody>${d.excluded.map((x) => `<tr><td>${esc(x.source.row)}</td><td>${v(String(x.source.increment_date ?? '').trim())}</td><td>${v(x.source.grade)}</td><td>${esc(x.reason)}</td></tr>`).join('')}</tbody></table></details>` : '');
  }

  function select(i) {
    S.selected = S.selected === i ? null : i;
    $('pjBody').querySelectorAll('.pj-mk').forEach((g) => g.classList.toggle('sel', S.selected !== null && Number(g.dataset.i) === S.selected));
    const box = $('pjDetail');
    if (S.selected === null) { box.hidden = true; return; }
    const d = S.data, m = milestones()[i], ev = m.event;
    const row = (k, val) => `<div><dt>${k}</dt><dd>${val}</dd></div>`;
    box.innerHTML = `<div class="pj-dhead"><b>${esc(ev ? (ev.latest ? 'Latest recorded promotion' : 'Promotion record') : 'Joining milestone')}</b><button type="button" id="pjClose" aria-label="Close">×</button></div><dl>
      ${row('Employee Code', v(d.employee.code))}${row('Employee Name', v(d.employee.name))}
      ${ev ? row(ev.date ? 'Promotion Date' : 'Financial Year', esc(ev.year)) : row('Date of Joining (DOP)', d.joining.date ? esc(niceDate(d.joining.date)) : 'Date Not Available')}
      ${row('Sequence', ev ? `${esc(m.seq)} <small>record ${m.index} of ${d.events.length}</small>` : 'Joining')}
      ${row('Grade recorded', ev ? v(ev.grade) : NA)}
      ${row('Previous Grade', ev && ev.previousGrade ? `${esc(ev.previousGrade)} <small>(${esc(ev.previousYear)})</small>` : '<span class="pj-na">Previous Grade Not Available</span>')}
      ${ev ? row('Change', esc(ev.change)) : row('Note', esc(d.joining.gradeNote))}
      ${row('Source', ev ? `${v(ev.source.file)} · row ${esc(ev.source.row)} · increment_date “${esc(String(ev.source.increment_date).trim())}”, grade “${esc(ev.source.grade)}”` : `Employee Master · row ${v(d.employee.masterSourceRow)}`)}
      ${ev && ev.flags.length ? row('Check', ev.flags.map(esc).join('<br>')) : ''}</dl>`;
    box.hidden = false;
    $('pjClose').addEventListener('click', () => select(S.selected));
  }

  async function open() {
    if (!$('pjRoot')) return;
    if (!S.built) build();
    if (S.code) return choose(S.code); // refresh the same employee when the page is reopened
    return null;
  }

  window.openPromotionJourney = (code) => { if (!S.built) build(); return choose(code); };

  const dashboard = window.loadPromoDashboard;
  window.loadPromoDashboard = window.loadPromotionHistory = function () { open(); return dashboard.apply(this, arguments); };
})();
