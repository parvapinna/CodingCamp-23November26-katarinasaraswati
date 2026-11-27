/* ═══════════════════════════════════════════════════════════
   BudgetViz — js/app.js
   Includes all chart rendering (canvas) and app logic.
   No external dependencies. Data stored in LocalStorage.
   ═══════════════════════════════════════════════════════════ */

'use strict';

/* ══════════════════════════════════════════════════════════
   SECTION 1 — CHART UTILITIES
   Pure-canvas helpers shared by both chart renderers.
   ══════════════════════════════════════════════════════════ */

/** Read a CSS custom property from :root at runtime. */
function cssVar(name) {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name).trim();
}

/**
 * Lighten a #rrggbb hex colour by mixing it toward white.
 * amount: 0 (unchanged) → 1 (white). Falls back gracefully for non-hex values.
 */
function lighten(color, amount) {
  if (!color || !color.startsWith('#')) return color;
  const num = parseInt(color.replace('#', ''), 16);
  const r   = (num >> 16) & 0xff;
  const g   = (num >>  8) & 0xff;
  const b   =  num        & 0xff;
  const mix = v => Math.round(v + (255 - v) * amount);
  return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
}

/** Compact Indonesian Rupiah label for axes and tooltips. */
function compactRp(n) {
  if (n >= 1_000_000_000) return 'Rp ' + (n / 1_000_000_000).toFixed(1) + 'M';
  if (n >= 1_000_000)     return 'Rp ' + (n / 1_000_000).toFixed(1) + 'jt';
  if (n >= 1_000)         return 'Rp ' + (n / 1_000).toFixed(0) + 'rb';
  return 'Rp ' + n;
}

/**
 * Replace a canvas with a fresh clone to clear all previous event listeners.
 * Returns the new canvas element.
 */
function freshCanvas(canvasId) {
  const old = document.getElementById(canvasId);
  if (!old) return null;
  const clone = old.cloneNode(false);
  clone.id    = canvasId;
  old.parentNode.replaceChild(clone, old);
  return clone;
}

/**
 * Size a canvas for the device pixel ratio and return a scaled 2D context
 * so all drawing coordinates use CSS pixels.
 */
function prepareCanvas(canvas, w, h) {
  const dpr        = window.devicePixelRatio || 1;
  canvas.width     = w * dpr;
  canvas.height    = h * dpr;
  canvas.style.width  = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  return ctx;
}

/** Draw a rounded-rectangle path (caller must call fill/stroke). */
function roundRect(ctx, x, y, w, h, r) {
  if (h <= 0) { ctx.beginPath(); return; }
  r = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y,     x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h,     x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y,         x + r, y);
  ctx.closePath();
}

/**
 * Choose a readable Y-axis step size for a given max value and tick count.
 * e.g. niceStep(850000, 4) → 250000
 */
function niceStep(maxVal, ticks) {
  if (maxVal <= 0) return 1;
  const rough = maxVal / ticks;
  const mag   = Math.pow(10, Math.floor(Math.log10(rough)));
  const frac  = rough / mag;
  const nice  = frac < 1.5 ? 1 : frac < 3.5 ? 2 : frac < 7.5 ? 5 : 10;
  return nice * mag;
}

/* ══════════════════════════════════════════════════════════
   SECTION 2 — PIE / DONUT CHART
   ══════════════════════════════════════════════════════════ */

/**
 * drawPieChart(canvasId, labels, values, colors)
 *
 * Renders an animated donut chart:
 *  - Ease-out cubic sweep animation (~680 ms)
 *  - Percentage labels on slices ≥ 5 %
 *  - Centre shows total; hovering a slice shows its label + value
 *  - Mouse and touch hover support
 *  - Empty-state ring when total is 0
 */
function drawPieChart(canvasId, labels, values, colors) {
  const SIZE  = 280;
  const cx    = SIZE / 2;
  const cy    = SIZE / 2;
  const OUTER = SIZE * 0.44;
  const INNER = SIZE * 0.26;

  const canvas = freshCanvas(canvasId);
  if (!canvas) return;
  const ctx    = prepareCanvas(canvas, SIZE, SIZE);
  const total  = values.reduce((s, v) => s + v, 0);

  // Empty state
  if (!total) {
    ctx.fillStyle = cssVar('--clr-border') || '#e2e8f0';
    ctx.beginPath();
    ctx.arc(cx, cy, OUTER, 0, Math.PI * 2);
    ctx.arc(cx, cy, INNER, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    ctx.fillStyle    = cssVar('--clr-text-muted') || '#94a3b8';
    ctx.font         = '600 13px sans-serif';
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('No data', cx, cy);
    return;
  }

  // Build slice descriptors
  const slices = [];
  let cursor = -Math.PI / 2; // 12 o'clock
  values.forEach((v, i) => {
    const pct = v / total;
    slices.push({
      label:      labels[i],
      value:      v,
      color:      colors[i] || '#6366f1',
      pct,
      startAngle: cursor,
      endAngle:   cursor + pct * Math.PI * 2,
    });
    cursor += pct * Math.PI * 2;
  });

  let progress   = 0;
  let hoveredIdx = -1;
  let rafId      = null;

  function draw() {
    ctx.clearRect(0, 0, SIZE, SIZE);

    slices.forEach((s, i) => {
      const end   = s.startAngle + (s.endAngle - s.startAngle) * progress;
      if (end <= s.startAngle) return;

      const isHov = i === hoveredIdx;
      const mid   = (s.startAngle + end) / 2;
      const off   = isHov ? 8 : 0;
      const ox    = Math.cos(mid) * off;
      const oy    = Math.sin(mid) * off;

      // Slice fill
      ctx.beginPath();
      ctx.moveTo(cx + ox, cy + oy);
      ctx.arc(cx + ox, cy + oy, OUTER, s.startAngle, end);
      ctx.arc(cx + ox, cy + oy, INNER, end, s.startAngle, true);
      ctx.closePath();
      ctx.fillStyle   = isHov ? lighten(s.color, 0.15) : s.color;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth   = 2;
      ctx.stroke();

      // Percentage label (shown on slices ≥ 5 % after animation ends)
      if (progress >= 1 && s.pct >= 0.05) {
        const lr = (OUTER + INNER) / 2;
        ctx.save();
        ctx.fillStyle    = '#fff';
        ctx.font         = `700 ${Math.round(SIZE * 0.046)}px sans-serif`;
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          (s.pct * 100).toFixed(0) + '%',
          cx + Math.cos(mid) * lr + ox,
          cy + Math.sin(mid) * lr + oy
        );
        ctx.restore();
      }
    });

    // Centre label
    if (progress >= 1) {
      const hov = hoveredIdx >= 0 ? slices[hoveredIdx] : null;
      ctx.save();
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle    = cssVar('--clr-text') || '#1e293b';
      ctx.font         = `700 ${Math.round(SIZE * 0.065)}px sans-serif`;
      ctx.fillText(compactRp(hov ? hov.value : total), cx, cy - 11);
      ctx.fillStyle = cssVar('--clr-text-muted') || '#64748b';
      ctx.font      = `500 ${Math.round(SIZE * 0.044)}px sans-serif`;
      const sub = hov
        ? (hov.label.length > 13 ? hov.label.slice(0, 12) + '…' : hov.label)
        : 'this month';
      ctx.fillText(sub, cx, cy + 13);
      ctx.restore();
    }
  }

  // Animation loop (ease-out cubic)
  function animate(ts) {
    if (!animate.t0) animate.t0 = ts;
    progress = 1 - Math.pow(1 - Math.min((ts - animate.t0) / 680, 1), 3);
    draw();
    if (progress < 1) rafId = requestAnimationFrame(animate);
    else { progress = 1; draw(); }
  }
  animate.t0 = null;
  rafId = requestAnimationFrame(animate);

  // Hit-test a point against the finished slices
  function hitTest(px, py) {
    const dx = px - cx;
    const dy = py - cy;
    const r  = Math.sqrt(dx * dx + dy * dy);
    if (r < INNER - 2 || r > OUTER + 12) return -1;
    const a = Math.atan2(dy, dx);
    return slices.findIndex(s => a >= s.startAngle && a < s.endAngle);
  }

  canvas.addEventListener('mousemove', e => {
    if (progress < 1) return;
    const rect = canvas.getBoundingClientRect();
    const idx  = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (idx !== hoveredIdx) { hoveredIdx = idx; draw(); }
  });

  canvas.addEventListener('mouseleave', () => {
    if (hoveredIdx !== -1) { hoveredIdx = -1; draw(); }
  });

  canvas.addEventListener('touchstart', e => {
    if (!e.touches.length) return;
    const rect = canvas.getBoundingClientRect();
    const t    = e.touches[0];
    const idx  = hitTest(t.clientX - rect.left, t.clientY - rect.top);
    if (idx !== hoveredIdx) { hoveredIdx = idx; draw(); }
  }, { passive: true });

  canvas.addEventListener('touchend', () => {
    setTimeout(() => { hoveredIdx = -1; draw(); }, 1000);
  }, { passive: true });
}

/* ══════════════════════════════════════════════════════════
   SECTION 3 — BAR CHART
   ══════════════════════════════════════════════════════════ */

/**
 * drawBarChart(canvasId, labels, values, color)
 *
 * Renders an animated vertical bar chart:
 *  - Bars grow from baseline with ease-out cubic animation (~600 ms)
 *  - Gridlines with auto-scaled Y-axis ticks
 *  - Compact value labels above bars (after animation)
 *  - Hover: bar lightens + tooltip with label and value
 *  - Width adapts to the parent card's current CSS width
 */
function drawBarChart(canvasId, labels, values, color) {
  const canvas = freshCanvas(canvasId);
  if (!canvas) return;

  // Fill the parent card width responsively
  const parentW = canvas.parentElement
    ? canvas.parentElement.clientWidth - 48
    : 500;
  const W = Math.max(parentW, 260);
  const H = 240;

  const PAD_T  = 24;
  const PAD_B  = 44;
  const PAD_L  = 68;
  const PAD_R  = 16;
  const chartW = W - PAD_L - PAD_R;
  const chartH = H - PAD_T - PAD_B;

  const ctx = prepareCanvas(canvas, W, H);

  // Resolve CSS custom-property colour tokens
  const resolvedColor = color.startsWith('var(')
    ? (cssVar(color.slice(4, -1)) || '#4f46e5')
    : color;

  // Y-axis ticks
  const maxVal   = Math.max(...values, 1);
  const tickStep = niceStep(maxVal, 4);
  const ticks    = [];
  for (let v = 0; v <= maxVal + tickStep && ticks.length <= 5; v += tickStep) {
    ticks.push(v);
  }
  const yScale  = ticks[ticks.length - 1] || 1;
  const barGap  = chartW / labels.length;
  const barW    = barGap * 0.55;

  function yPos(v) {
    return PAD_T + chartH - (v / yScale) * chartH;
  }

  let progress   = 0;
  let hoveredIdx = -1;
  let rafId      = null;

  function draw() {
    ctx.clearRect(0, 0, W, H);

    const textColor   = cssVar('--clr-text')      || '#1e293b';
    const mutedColor  = cssVar('--clr-text-muted') || '#64748b';
    const borderColor = cssVar('--clr-border')     || '#e2e8f0';

    // Gridlines and Y labels
    ticks.forEach(t => {
      const y = yPos(t);
      ctx.strokeStyle = borderColor;
      ctx.lineWidth   = 1;
      ctx.beginPath();
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(PAD_L + chartW, y);
      ctx.stroke();
      ctx.fillStyle    = mutedColor;
      ctx.font         = '500 11px sans-serif';
      ctx.textAlign    = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(compactRp(t), PAD_L - 6, y);
    });

    // Baseline
    ctx.strokeStyle = borderColor;
    ctx.lineWidth   = 1.5;
    ctx.beginPath();
    ctx.moveTo(PAD_L, PAD_T + chartH);
    ctx.lineTo(PAD_L + chartW, PAD_T + chartH);
    ctx.stroke();

    // Bars
    values.forEach((v, i) => {
      const barH  = (v / yScale) * chartH * progress;
      const x     = PAD_L + i * barGap + (barGap - barW) / 2;
      const y     = PAD_T + chartH - barH;
      const isHov = i === hoveredIdx;

      if (barH > 0) {
        const grad = ctx.createLinearGradient(x, y, x, PAD_T + chartH);
        grad.addColorStop(0, isHov ? lighten(resolvedColor, 0.2) : resolvedColor);
        grad.addColorStop(1, isHov ? lighten(resolvedColor, 0.4) : lighten(resolvedColor, 0.28));
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = borderColor;
      }

      roundRect(ctx, x, y, barW, Math.max(barH, 0), Math.min(4, barW / 2));
      ctx.fill();

      // X label
      ctx.fillStyle    = mutedColor;
      ctx.font         = '500 11px sans-serif';
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(labels[i], x + barW / 2, PAD_T + chartH + 7);

      // Value label above bar (only after animation)
      if (progress >= 1 && v > 0) {
        ctx.fillStyle    = isHov ? textColor : mutedColor;
        ctx.font         = '600 10px sans-serif';
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(compactRp(v), x + barW / 2, y - 3);
      }
    });

    // Hover tooltip
    if (progress >= 1 && hoveredIdx >= 0) {
      const i   = hoveredIdx;
      const x   = PAD_L + i * barGap + (barGap - barW) / 2 + barW / 2;
      const barH = (values[i] / yScale) * chartH;
      const txt  = `${labels[i]}: ${compactRp(values[i])}`;
      const pad  = 8;

      ctx.font       = '600 11px sans-serif';
      const tw  = ctx.measureText(txt).width;
      const bw  = tw + pad * 2;
      const bh  = 22;
      let   bx  = Math.max(PAD_L, Math.min(x - bw / 2, W - PAD_R - bw));
      const by  = Math.max(PAD_T, PAD_T + chartH - barH - 28);

      ctx.fillStyle = textColor;
      roundRect(ctx, bx, by, bw, bh, 4);
      ctx.fill();
      ctx.fillStyle    = '#fff';
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, bx + bw / 2, by + bh / 2);
    }
  }

  // Animation loop (ease-out cubic)
  function animate(ts) {
    if (!animate.t0) animate.t0 = ts;
    progress = 1 - Math.pow(1 - Math.min((ts - animate.t0) / 600, 1), 3);
    draw();
    if (progress < 1) rafId = requestAnimationFrame(animate);
    else { progress = 1; draw(); }
  }
  animate.t0 = null;
  rafId = requestAnimationFrame(animate);

  canvas.addEventListener('mousemove', e => {
    if (progress < 1) return;
    const rect = canvas.getBoundingClientRect();
    const mx   = e.clientX - rect.left;
    const my   = e.clientY - rect.top;
    let found  = -1;
    values.forEach((v, i) => {
      const x  = PAD_L + i * barGap + (barGap - barW) / 2;
      const bH = (v / yScale) * chartH;
      if (mx >= x && mx <= x + barW && my >= PAD_T + chartH - bH && my <= PAD_T + chartH) {
        found = i;
      }
    });
    if (found !== hoveredIdx) { hoveredIdx = found; draw(); }
  });

  canvas.addEventListener('mouseleave', () => {
    if (hoveredIdx !== -1) { hoveredIdx = -1; draw(); }
  });
}

/* ══════════════════════════════════════════════════════════
   SECTION 4 — CONSTANTS & STATE
   ══════════════════════════════════════════════════════════ */

const LS_EXPENSES = 'budgetviz_expenses';
const LS_SETTINGS = 'budgetviz_settings';

const CATEGORY_COLORS = [
  '#6366f1', '#06b6d4', '#10b981', '#f59e0b',
  '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6',
  '#f97316', '#64748b',
];

// Map from data-sort value to static column label (prevents arrow accumulation)
const SORT_LABELS = {
  date:     'Date',
  desc:     'Description',
  category: 'Category',
  amount:   'Amount',
};

const state = {
  expenses: [],       // [{ id, desc, amount, category, date, note }]
  settings: {
    categories: [],   // [{ name, budget }]  budget = 0 means unlimited
  },
  sort:   { field: 'date', dir: 'desc' },
  filter: { category: '', month: '', search: '' },
};

/* ══════════════════════════════════════════════════════════
   SECTION 5 — LOCAL STORAGE
   ══════════════════════════════════════════════════════════ */

function loadData() {
  try {
    const raw = localStorage.getItem(LS_EXPENSES);
    state.expenses = raw ? JSON.parse(raw) : [];
  } catch {
    state.expenses = [];
  }

  try {
    const raw    = localStorage.getItem(LS_SETTINGS);
    const parsed = raw ? JSON.parse(raw) : null;
    state.settings = (parsed && Array.isArray(parsed.categories))
      ? parsed
      : { categories: defaultCategories() };
  } catch {
    state.settings = { categories: defaultCategories() };
  }
}

function saveExpenses() {
  localStorage.setItem(LS_EXPENSES, JSON.stringify(state.expenses));
}

function saveSettings() {
  localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings));
}

function defaultCategories() {
  return [
    { name: 'Food & Drink',  budget: 0 },
    { name: 'Transport',     budget: 0 },
    { name: 'Shopping',      budget: 0 },
    { name: 'Entertainment', budget: 0 },
    { name: 'Health',        budget: 0 },
    { name: 'Utilities',     budget: 0 },
    { name: 'Other',         budget: 0 },
  ];
}

/* ══════════════════════════════════════════════════════════
   SECTION 6 — HELPERS
   ══════════════════════════════════════════════════════════ */

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function formatRp(n) {
  return 'Rp ' + Number(n).toLocaleString('id-ID');
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/** Returns the "YYYY-MM" prefix of an ISO date string. */
function monthOf(dateStr) {
  return dateStr ? dateStr.slice(0, 7) : '';
}

/** Returns an array of "YYYY-MM" strings for the last n months (oldest first). */
function lastNMonths(n) {
  const months = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    months.unshift(`${y}-${m}`);
    d.setMonth(d.getMonth() - 1);
  }
  return months;
}

function currentMonthISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Look up the colour assigned to a category by its index in the settings list. */
function categoryColor(name) {
  const idx = state.settings.categories.findIndex(c => c.name === name);
  return CATEGORY_COLORS[(idx >= 0 ? idx : 0) % CATEGORY_COLORS.length];
}

/** Escape a string for safe insertion into HTML text content. */
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escape a string for safe use inside an HTML attribute value. */
function escAttr(str) {
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ══════════════════════════════════════════════════════════
   SECTION 7 — DERIVED DATA
   ══════════════════════════════════════════════════════════ */

function expensesThisMonth() {
  const cm = currentMonthISO();
  return state.expenses.filter(e => monthOf(e.date) === cm);
}

function totalForMonth(monthStr) {
  return state.expenses
    .filter(e => monthOf(e.date) === monthStr)
    .reduce((s, e) => s + e.amount, 0);
}

/** Returns { categoryName: totalAmount } for a given list of expenses. */
function spendingByCategory(expenseList) {
  const map = {};
  expenseList.forEach(e => {
    map[e.category] = (map[e.category] || 0) + e.amount;
  });
  return map;
}

/** Apply current sort and filter settings to state.expenses. */
function filteredExpenses() {
  let list = [...state.expenses];

  if (state.filter.category) {
    list = list.filter(e => e.category === state.filter.category);
  }
  if (state.filter.month) {
    list = list.filter(e => monthOf(e.date) === state.filter.month);
  }
  if (state.filter.search) {
    const q = state.filter.search.toLowerCase();
    list = list.filter(e =>
      e.desc.toLowerCase().includes(q) ||
      e.category.toLowerCase().includes(q) ||
      (e.note || '').toLowerCase().includes(q)
    );
  }

  const { field, dir } = state.sort;
  list.sort((a, b) => {
    let av, bv;
    if      (field === 'amount')   { av = a.amount;             bv = b.amount; }
    else if (field === 'date')     { av = a.date;               bv = b.date; }
    else if (field === 'desc')     { av = a.desc.toLowerCase();     bv = b.desc.toLowerCase(); }
    else                           { av = a.category.toLowerCase(); bv = b.category.toLowerCase(); }
    if (av < bv) return dir === 'asc' ? -1 : 1;
    if (av > bv) return dir === 'asc' ?  1 : -1;
    return 0;
  });

  return list;
}

/* ══════════════════════════════════════════════════════════
   SECTION 8 — RENDER
   ══════════════════════════════════════════════════════════ */

function renderSummary() {
  const monthExpenses = expensesThisMonth();
  const totalSpent    = monthExpenses.reduce((s, e) => s + e.amount, 0);
  const totalBudget   = state.settings.categories
    .reduce((s, c) => s + (Number(c.budget) || 0), 0);
  const remaining = totalBudget > 0 ? totalBudget - totalSpent : null;

  document.getElementById('total-month').textContent = formatRp(totalSpent);
  document.getElementById('total-count').textContent =
    monthExpenses.length + (monthExpenses.length === 1 ? ' item' : ' items');

  const budgetEl    = document.getElementById('total-budget');
  const remainingEl = document.getElementById('total-remaining');

  if (totalBudget > 0) {
    budgetEl.textContent    = formatRp(totalBudget);
    remainingEl.textContent = formatRp(remaining);
    remainingEl.className   = 'summary-value ' + (remaining < 0 ? 'over-budget' : 'under-budget');
  } else {
    budgetEl.textContent    = '—';
    remainingEl.textContent = '—';
    remainingEl.className   = 'summary-value';
  }
}

function renderBudgetProgress() {
  const container  = document.getElementById('budget-progress-list');
  const monthExp   = expensesThisMonth();
  const byCategory = spendingByCategory(monthExp);
  const cats       = state.settings.categories;

  if (!cats.length) {
    container.innerHTML =
      '<p class="empty-hint">No categories configured yet. Open ⚙ Budget Settings to add some.</p>';
    return;
  }

  container.innerHTML = cats.map(cat => {
    const spent  = byCategory[cat.name] || 0;
    const budget = Number(cat.budget) || 0;
    const color  = categoryColor(cat.name);
    let pct = 0, fillClass = '', rightText = '';

    if (budget > 0) {
      pct       = Math.min((spent / budget) * 100, 100);
      fillClass = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';
      rightText = pct >= 100
        ? `<span class="over-label">+${formatRp(spent - budget)} over</span>`
        : `${formatRp(spent)} / ${formatRp(budget)}`;
    } else {
      rightText = `${formatRp(spent)} <span style="color:var(--clr-text-muted)">(no limit)</span>`;
    }

    return `
      <div class="progress-row">
        <div class="progress-label">
          <span class="cat-dot" style="background:${color}"></span>
          ${escHtml(cat.name)}
        </div>
        <div class="progress-track">
          <div class="progress-fill ${fillClass}"
               style="width:${pct.toFixed(1)}%; ${budget > 0 ? '' : 'background:' + color}">
          </div>
        </div>
        <div class="progress-text">${rightText}</div>
      </div>`;
  }).join('');
}

function renderCharts() {
  // Pie chart — spending this month by category
  const monthExp  = expensesThisMonth();
  const byCat     = spendingByCategory(monthExp);
  const catNames  = state.settings.categories.map(c => c.name);

  // Include any category that has spending but isn't in settings
  Object.keys(byCat).forEach(k => { if (!catNames.includes(k)) catNames.push(k); });

  const pieLabels = catNames.filter(c => byCat[c] > 0);
  const pieValues = pieLabels.map(c => byCat[c]);
  const pieColors = pieLabels.map(c => categoryColor(c));

  drawPieChart('chart-pie', pieLabels, pieValues, pieColors);
  renderLegend('legend-pie', pieLabels, pieValues, pieColors);

  // Bar chart — last 6 months totals
  const months    = lastNMonths(6);
  const barLabels = months.map(m => {
    const [y, mo] = m.split('-');
    return new Date(+y, +mo - 1, 1).toLocaleString('default', { month: 'short', year: '2-digit' });
  });
  const barValues = months.map(m => totalForMonth(m));

  drawBarChart('chart-bar', barLabels, barValues, 'var(--clr-primary)');
}

function renderLegend(containerId, labels, values, colors) {
  const total = values.reduce((s, v) => s + v, 0);
  const el    = document.getElementById(containerId);

  if (!labels.length) {
    el.innerHTML = '<span style="color:var(--clr-text-muted);font-size:.8rem">No data this month</span>';
    return;
  }

  el.innerHTML = labels.map((lbl, i) => {
    const pct = total > 0 ? ((values[i] / total) * 100).toFixed(1) : 0;
    return `<div class="legend-item">
      <span class="legend-dot" style="background:${colors[i]}"></span>
      <span>${escHtml(lbl)} (${pct}%)</span>
    </div>`;
  }).join('');
}

function renderTable() {
  const list  = filteredExpenses();
  const tbody = document.getElementById('expense-tbody');
  const noMsg = document.getElementById('no-expenses');

  if (!list.length) {
    tbody.innerHTML = '';
    noMsg.classList.remove('hidden');
    return;
  }
  noMsg.classList.add('hidden');

  tbody.innerHTML = list.map(e => {
    const color = categoryColor(e.category);
    return `<tr>
      <td>${formatDate(e.date)}</td>
      <td>
        <div>${escHtml(e.desc)}</div>
        ${e.note ? `<div class="td-note">${escHtml(e.note)}</div>` : ''}
      </td>
      <td><span class="badge" style="background:${color}">${escHtml(e.category)}</span></td>
      <td class="td-amount">${formatRp(e.amount)}</td>
      <td class="td-actions">
        <button class="btn btn-icon btn-edit"   data-id="${e.id}" title="Edit"   aria-label="Edit expense">✏️</button>
        <button class="btn btn-icon btn-delete" data-id="${e.id}" title="Delete" aria-label="Delete expense">🗑️</button>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('.btn-edit').forEach(btn =>
    btn.addEventListener('click', () => openEditModal(btn.dataset.id)));
  tbody.querySelectorAll('.btn-delete').forEach(btn =>
    btn.addEventListener('click', () => deleteExpense(btn.dataset.id)));
}

function formatDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function renderFilterOptions() {
  // Category filter dropdown
  const catSel  = document.getElementById('filter-category');
  const prevCat = catSel.value;
  catSel.innerHTML = '<option value="">All categories</option>' +
    state.settings.categories.map(c =>
      `<option value="${escAttr(c.name)}">${escHtml(c.name)}</option>`
    ).join('');
  catSel.value = prevCat;

  // Month filter dropdown — unique months from expenses, most recent first
  const monthSel  = document.getElementById('filter-month');
  const prevMonth = monthSel.value;
  const months    = [...new Set(state.expenses.map(e => monthOf(e.date)))]
    .filter(Boolean).sort().reverse();
  monthSel.innerHTML = '<option value="">All months</option>' +
    months.map(m => {
      const [y, mo] = m.split('-');
      const label   = new Date(+y, +mo - 1, 1)
        .toLocaleString('default', { month: 'long', year: 'numeric' });
      return `<option value="${m}">${label}</option>`;
    }).join('');
  monthSel.value = prevMonth;

  // Expense form category select
  const expCatSel  = document.getElementById('expense-category');
  const prevExpCat = expCatSel.value;
  expCatSel.innerHTML = state.settings.categories.map(c =>
    `<option value="${escAttr(c.name)}">${escHtml(c.name)}</option>`
  ).join('');
  if (prevExpCat) expCatSel.value = prevExpCat;
}

function renderSortHeaders() {
  document.querySelectorAll('#expense-table thead th[data-sort]').forEach(th => {
    const field = th.dataset.sort;
    const base  = SORT_LABELS[field] || field;
    if (field === state.sort.field) {
      th.textContent = base + ' ' + (state.sort.dir === 'asc' ? '↑' : '↓');
      th.setAttribute('aria-sort', state.sort.dir === 'asc' ? 'ascending' : 'descending');
    } else {
      th.textContent = base + ' ↕';
      th.setAttribute('aria-sort', 'none');
    }
  });
}

/** Full re-render of every UI section. */
function render() {
  renderFilterOptions();
  renderSortHeaders();
  renderSummary();
  renderBudgetProgress();
  renderCharts();
  renderTable();
}

/* ══════════════════════════════════════════════════════════
   SECTION 9 — EXPENSE CRUD
   ══════════════════════════════════════════════════════════ */

function addExpense(data) {
  state.expenses.push({ id: uid(), ...data });
  saveExpenses();
  render();
}

function updateExpense(id, data) {
  const idx = state.expenses.findIndex(e => e.id === id);
  if (idx === -1) return;
  state.expenses[idx] = { id, ...data };
  saveExpenses();
  render();
}

function deleteExpense(id) {
  if (!confirm('Delete this expense?')) return;
  state.expenses = state.expenses.filter(e => e.id !== id);
  saveExpenses();
  render();
}

/* ══════════════════════════════════════════════════════════
   SECTION 10 — EXPENSE MODAL
   ══════════════════════════════════════════════════════════ */

function openAddModal() {
  document.getElementById('expense-title').textContent      = 'Add Expense';
  document.getElementById('btn-submit-expense').textContent = 'Add';
  document.getElementById('expense-id').value     = '';
  document.getElementById('expense-desc').value   = '';
  document.getElementById('expense-amount').value = '';
  document.getElementById('expense-date').value   = todayISO();
  document.getElementById('expense-note').value   = '';
  document.getElementById('expense-error').classList.add('hidden');
  clearInvalid();
  document.getElementById('modal-expense').classList.remove('hidden');
  document.getElementById('expense-desc').focus();
}

function openEditModal(id) {
  const exp = state.expenses.find(e => e.id === id);
  if (!exp) return;

  document.getElementById('expense-title').textContent      = 'Edit Expense';
  document.getElementById('btn-submit-expense').textContent = 'Save';
  document.getElementById('expense-id').value      = exp.id;
  document.getElementById('expense-desc').value    = exp.desc;
  document.getElementById('expense-amount').value  = exp.amount;
  document.getElementById('expense-category').value = exp.category;
  document.getElementById('expense-date').value    = exp.date;
  document.getElementById('expense-note').value    = exp.note || '';
  document.getElementById('expense-error').classList.add('hidden');
  clearInvalid();
  document.getElementById('modal-expense').classList.remove('hidden');
  document.getElementById('expense-desc').focus();
}

function closeExpenseModal() {
  document.getElementById('modal-expense').classList.add('hidden');
}

function clearInvalid() {
  document.querySelectorAll('#form-expense .invalid')
    .forEach(el => el.classList.remove('invalid'));
}

/* ══════════════════════════════════════════════════════════
   SECTION 11 — SETTINGS MODAL
   ══════════════════════════════════════════════════════════ */

function openSettingsModal() {
  renderCategoryRows();
  document.getElementById('modal-settings').classList.remove('hidden');
}

function closeSettingsModal() {
  document.getElementById('modal-settings').classList.add('hidden');
}

function renderCategoryRows() {
  const container = document.getElementById('category-budget-rows');
  container.innerHTML = state.settings.categories.map((cat, i) => `
    <div class="category-row" data-index="${i}">
      <input type="text"   class="cat-name"   value="${escAttr(cat.name)}"
             placeholder="Category name" maxlength="40" aria-label="Category name" />
      <input type="number" class="cat-budget" value="${cat.budget || ''}"
             placeholder="Budget (IDR)" min="0" step="any" aria-label="Monthly budget" />
      <button type="button" class="btn btn-icon btn-delete btn-remove-cat"
              aria-label="Remove category">✕</button>
    </div>`).join('');

  container.querySelectorAll('.btn-remove-cat').forEach((btn, i) =>
    btn.addEventListener('click', () => removeCategory(i)));
}

function addCategoryRow() {
  state.settings.categories.push({ name: '', budget: 0 });
  renderCategoryRows();
  const rows = document.querySelectorAll('.category-row');
  const last = rows[rows.length - 1];
  if (last) last.querySelector('.cat-name').focus();
}

function removeCategory(idx) {
  state.settings.categories.splice(idx, 1);
  renderCategoryRows();
}

function saveSettingsFromForm() {
  const cats = [];
  document.querySelectorAll('.category-row').forEach(row => {
    const name   = row.querySelector('.cat-name').value.trim();
    const budget = parseFloat(row.querySelector('.cat-budget').value) || 0;
    if (name) cats.push({ name, budget });
  });
  state.settings.categories = cats;
  saveSettings();
  closeSettingsModal();
  render();
}

/* ══════════════════════════════════════════════════════════
   SECTION 12 — FORM VALIDATION
   ══════════════════════════════════════════════════════════ */

function validateExpenseForm() {
  clearInvalid();
  const errEl  = document.getElementById('expense-error');
  const desc   = document.getElementById('expense-desc');
  const amount = document.getElementById('expense-amount');
  const cat    = document.getElementById('expense-category');
  const date   = document.getElementById('expense-date');
  const errors = [];

  if (!desc.value.trim()) {
    errors.push('Description is required.');
    desc.classList.add('invalid');
  }
  if (!amount.value || isNaN(parseFloat(amount.value)) || parseFloat(amount.value) <= 0) {
    errors.push('Amount must be a positive number.');
    amount.classList.add('invalid');
  }
  if (!cat.value) {
    errors.push('Please select a category.');
    cat.classList.add('invalid');
  }
  if (!date.value) {
    errors.push('Date is required.');
    date.classList.add('invalid');
  }

  if (errors.length) {
    errEl.textContent = errors[0];
    errEl.classList.remove('hidden');
    return false;
  }
  errEl.classList.add('hidden');
  return true;
}

/* ══════════════════════════════════════════════════════════
   SECTION 13 — EVENT WIRING
   ══════════════════════════════════════════════════════════ */

function wireEvents() {
  // Modal open / close
  document.getElementById('btn-open-settings')
    .addEventListener('click', openSettingsModal);
  document.getElementById('btn-cancel-settings')
    .addEventListener('click', closeSettingsModal);
  document.getElementById('btn-add-expense')
    .addEventListener('click', openAddModal);
  document.getElementById('btn-cancel-expense')
    .addEventListener('click', closeExpenseModal);

  // Close modals on backdrop click
  document.getElementById('modal-settings').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeSettingsModal();
  });
  document.getElementById('modal-expense').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeExpenseModal();
  });

  // Close modals on Escape
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeSettingsModal(); closeExpenseModal(); }
  });

  // Settings form
  document.getElementById('btn-add-category')
    .addEventListener('click', addCategoryRow);
  document.getElementById('form-settings')
    .addEventListener('submit', e => { e.preventDefault(); saveSettingsFromForm(); });

  // Expense form
  document.getElementById('form-expense').addEventListener('submit', e => {
    e.preventDefault();
    if (!validateExpenseForm()) return;

    const id   = document.getElementById('expense-id').value;
    const data = {
      desc:     document.getElementById('expense-desc').value.trim(),
      amount:   parseFloat(document.getElementById('expense-amount').value),
      category: document.getElementById('expense-category').value,
      date:     document.getElementById('expense-date').value,
      note:     document.getElementById('expense-note').value.trim(),
    };

    if (id) updateExpense(id, data);
    else    addExpense(data);
    closeExpenseModal();
  });

  // Filter controls
  document.getElementById('filter-category').addEventListener('change', e => {
    state.filter.category = e.target.value;
    renderTable();
  });
  document.getElementById('filter-month').addEventListener('change', e => {
    state.filter.month = e.target.value;
    renderTable();
  });
  document.getElementById('filter-search').addEventListener('input', e => {
    state.filter.search = e.target.value.trim();
    renderTable();
  });

  // Sortable column headers
  document.querySelectorAll('#expense-table thead th[data-sort]').forEach(th => {
    function handleSort() {
      const field = th.dataset.sort;
      if (state.sort.field === field) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort.field = field;
        state.sort.dir   = (field === 'date' || field === 'amount') ? 'desc' : 'asc';
      }
      renderSortHeaders();
      renderTable();
    }
    th.addEventListener('click', handleSort);
    th.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSort(); }
    });
  });
}

/* ══════════════════════════════════════════════════════════
   SECTION 14 — BOOT
   ══════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', () => {
  loadData();
  wireEvents();
  render();
});
