'use strict';

/**
 * app.js — ATS Admin Panel & Dashboard
 *
 * Modules:
 *   1. Navigation (sidebar page switching)
 *   2. Charts (Canvas 2D latency + admission charts)
 *   3. Dashboard (KPI cards, events table, policy summary)
 *   4. Policy Manager (form → POST /admin/policy)
 *   5. User Tiers (CRUD → POST /admin/policy with userTiers)
 *   6. Traffic Simulator (5 professional scenarios per TRAFFIC_SIMULATOR_TECHNICAL.md)
 *   7. Data Fetcher (polls /admin/metrics every second)
 */

const BASE_URL = window.location.origin || 'http://localhost:3000';
const API_KEY = new URLSearchParams(window.location.search).get('key') || 'test-key-123';

// ═══════════════════════════════════════════════════════════════
// 1. NAVIGATION
// ═══════════════════════════════════════════════════════════════

const PAGES = {
  dashboard: 'Live Dashboard',
  policy: 'Policy Manager',
  tiers: 'User Tiers',
  simulator: 'Traffic Simulator',
};

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const page = btn.dataset.page;
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById('page-' + page).classList.add('active');
    document.getElementById('page-title').textContent = PAGES[page];

    if (page === 'policy') loadPolicyForm();
    if (page === 'tiers') loadTiers();
  });
});

// ═══════════════════════════════════════════════════════════════
// 2. CHARTS (Canvas 2D)
// ═══════════════════════════════════════════════════════════════

const CHART_MAX = 60;
const chartData = { p99: [], allowed: [], shed: [], audited: [] };
let latencyCanvas, admissionCanvas;

function initCharts() {
  latencyCanvas = document.getElementById('latency-canvas');
  admissionCanvas = document.getElementById('admission-canvas');
  setupCanvas(latencyCanvas);
  setupCanvas(admissionCanvas);
  window.addEventListener('resize', () => {
    clearTimeout(window._resizeT);
    window._resizeT = setTimeout(() => {
      setupCanvas(latencyCanvas);
      setupCanvas(admissionCanvas);
      renderCharts();
    }, 200);
  });
}

function setupCanvas(c) {
  if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  const r = c.parentElement.getBoundingClientRect();
  c.width = r.width * dpr;
  c.height = r.height * dpr;
  c.getContext('2d').scale(dpr, dpr);
  c.style.width = r.width + 'px';
  c.style.height = r.height + 'px';
}

function pushChartData(snap) {
  chartData.p99.push(snap.health?.p99 || 0);
  if (chartData.p99.length > CHART_MAX) chartData.p99.shift();

  const a = snap.admission || {};
  chartData.allowed.push(a.allowed || 0);
  chartData.shed.push(a.shed || 0);
  chartData.audited.push(a.audited || 0);
  if (chartData.allowed.length > CHART_MAX) {
    chartData.allowed.shift();
    chartData.shed.shift();
    chartData.audited.shift();
  }
}

function renderCharts() {
  renderLatency();
  renderAdmission();
}

function renderLatency() {
  if (!latencyCanvas) return;
  const ctx = latencyCanvas.getContext('2d');
  const w = latencyCanvas.parentElement.getBoundingClientRect().width;
  const h = latencyCanvas.parentElement.getBoundingClientRect().height;
  const pad = { t: 10, r: 50, b: 20, l: 10 };
  ctx.clearRect(0, 0, w, h);
  const data = chartData.p99;
  if (data.length < 2) return;
  const maxVal = Math.max(250, Math.max(...data) * 1.3);
  const cW = w - pad.l - pad.r;
  const cH = h - pad.t - pad.b;

  // Grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.04)';
  ctx.lineWidth = 0.5;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (cH / 4) * i;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.font = '10px "JetBrains Mono"'; ctx.textAlign = 'left';
    ctx.fillText(Math.round(maxVal * (1 - i / 4)) + 'ms', w - pad.r + 4, y + 3);
  }

  // Threshold lines
  [{ v: 100, c: '#eab308', l: 'DEGRADED' }, { v: 200, c: '#ef4444', l: 'CRITICAL' }].forEach(t => {
    const y = pad.t + cH - (t.v / maxVal) * cH;
    if (y < pad.t || y > pad.t + cH) return;
    ctx.strokeStyle = t.c; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.setLineDash([]); ctx.fillStyle = t.c; ctx.font = '9px Inter'; ctx.textAlign = 'right';
    ctx.fillText(t.l, w - pad.r - 4, y - 4);
  });

  // Data line
  ctx.strokeStyle = '#00FFCC'; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.beginPath();
  data.forEach((v, i) => {
    const x = pad.l + (i / (CHART_MAX - 1)) * cW;
    const y = pad.t + cH - (v / maxVal) * cH;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Fill gradient
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, 'rgba(0,255,204,0.15)');
  grad.addColorStop(1, 'rgba(0,255,204,0)');
  ctx.lineTo(pad.l + ((data.length - 1) / (CHART_MAX - 1)) * cW, h - pad.b);
  ctx.lineTo(pad.l, h - pad.b);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
}

function renderAdmission() {
  if (!admissionCanvas) return;
  const ctx = admissionCanvas.getContext('2d');
  const w = admissionCanvas.parentElement.getBoundingClientRect().width;
  const h = admissionCanvas.parentElement.getBoundingClientRect().height;
  const pad = { t: 10, r: 10, b: 28, l: 10 };
  ctx.clearRect(0, 0, w, h);
  const n = chartData.allowed.length;
  if (n < 2) return;
  const cW = w - pad.l - pad.r;
  const cH = h - pad.t - pad.b;

  const rates = { a: [], s: [], au: [] };
  for (let i = 1; i < n; i++) {
    rates.a.push(Math.max(0, chartData.allowed[i] - chartData.allowed[i - 1]));
    rates.s.push(Math.max(0, chartData.shed[i] - chartData.shed[i - 1]));
    rates.au.push(Math.max(0, chartData.audited[i] - chartData.audited[i - 1]));
  }
  if (rates.a.length === 0) return;
  const maxR = Math.max(1, ...rates.a.map((a, i) => a + rates.s[i] + rates.au[i]));
  const bW = Math.max(3, cW / CHART_MAX - 1);

  rates.a.forEach((_, i) => {
    const x = pad.l + (i / (CHART_MAX - 1)) * cW;
    let y = pad.t + cH;
    const aH = (rates.a[i] / maxR) * cH; ctx.fillStyle = 'rgba(0,204,51,0.6)'; ctx.fillRect(x, y - aH, bW, aH); y -= aH;
    const sH = (rates.s[i] / maxR) * cH; ctx.fillStyle = 'rgba(209,25,25,0.6)'; ctx.fillRect(x, y - sH, bW, sH); y -= sH;
    const auH = (rates.au[i] / maxR) * cH; ctx.fillStyle = 'rgba(234,179,8,0.6)'; ctx.fillRect(x, y - auH, bW, auH);
  });

  // Legend
  const ly = h - 6;
  let lx = pad.l;
  [{ c: 'rgba(0,204,51,0.6)', l: 'Allowed' }, { c: 'rgba(209,25,25,0.6)', l: 'Shed' }, { c: 'rgba(234,179,8,0.6)', l: 'Audited' }].forEach(leg => {
    ctx.fillStyle = leg.c; ctx.fillRect(lx, ly - 8, 10, 10);
    ctx.fillStyle = '#64748b'; ctx.font = '10px Inter'; ctx.textAlign = 'left';
    ctx.fillText(leg.l, lx + 14, ly); lx += ctx.measureText(leg.l).width + 28;
  });
}

// ═══════════════════════════════════════════════════════════════
// 3. DASHBOARD UPDATER
// ═══════════════════════════════════════════════════════════════

let prevAdmission = { allowed: 0, shed: 0, audited: 0 };
let eventCount = 0;

function updateDashboard(snap) {
  // Health state
  const state = snap.health?.state || 'UNKNOWN';
  document.getElementById('kpi-health-state').textContent = state;
  const dot = document.getElementById('health-dot');
  dot.className = 'health-dot ' + state.toLowerCase();
  const badge = document.getElementById('health-badge');
  badge.textContent = state;
  badge.className = 'health-badge ' + state.toLowerCase();

  // p99 Latency
  const p99 = snap.health?.p99 || 0;
  const p99El = document.getElementById('kpi-p99');
  p99El.textContent = p99.toFixed(1) + 'ms';
  p99El.className = 'kpi-value ' + (p99 > 200 ? 'kpi-red' : p99 > 100 ? 'kpi-yellow' : 'kpi-blue');
  document.getElementById('kpi-slope').textContent = 'Slope: ' + (snap.health?.slope || 0).toFixed(1) + ' ms/s';
  document.getElementById('kpi-health-detail').textContent = `EL lag: ${(snap.health?.eventLoopLag || 0).toFixed(0)}ms`;
  document.getElementById('latency-badge').textContent = p99.toFixed(1) + 'ms';

  // Admission
  const a = snap.admission || {};
  const total = a.total || 0, shed = a.shed || 0, allowed = a.allowed || 0, audited = a.audited || 0;
  const shedRate = total > 0 ? (shed / total * 100) : 0;
  const srEl = document.getElementById('kpi-shed-rate');
  srEl.textContent = shedRate.toFixed(1) + '%';
  srEl.className = 'kpi-value ' + (shedRate > 30 ? 'kpi-red' : shedRate > 10 ? 'kpi-yellow' : 'kpi-green');
  document.getElementById('kpi-shed-detail').textContent = `${shed} shed / ${total} total`;
  document.getElementById('kpi-total').textContent = total.toLocaleString();
  document.getElementById('kpi-requests-detail').textContent = `${allowed} ok / ${shed} shed / ${audited} audit`;

  const rps = (allowed - prevAdmission.allowed) + (shed - prevAdmission.shed) + (audited - prevAdmission.audited);
  document.getElementById('admission-badge').textContent = Math.max(0, rps) + '/s';

  // Events
  const newShed = shed - prevAdmission.shed;
  const newAllow = allowed - prevAdmission.allowed;
  const newAudit = audited - prevAdmission.audited;
  if (newShed > 0 || newAllow > 0 || newAudit > 0) {
    const now = new Date().toLocaleTimeString('en-US', { hour12: false });
    if (newShed > 0) addEvent(now, 'shed', `${newShed} request${newShed > 1 ? 's' : ''} shed`);
    if (newAudit > 0) addEvent(now, 'audit', `${newAudit} unauthenticated request${newAudit > 1 ? 's' : ''}`);
    if (newAllow > 0 && newShed > 0) addEvent(now, 'allow', `${newAllow} request${newAllow > 1 ? 's' : ''} allowed`);
  }
  prevAdmission = { allowed, shed, audited };

  // Policy mini-grid
  const p = snap.policy?.activePolicy || {};
  document.getElementById('mini-threshold').textContent = p.shedThreshold != null ? p.shedThreshold.toFixed(2) : '—';
  document.getElementById('mini-retry').textContent = p.retryAfterSeconds != null ? p.retryAfterSeconds + 's' : '—';
  document.getElementById('mini-audit').textContent = p.auditBandwidthLimit != null ? p.auditBandwidthLimit + '/s' : '—';
  const redis = snap.policy?.redisAvailable;
  const rEl = document.getElementById('mini-redis');
  rEl.textContent = redis ? 'Connected' : 'Standalone';
  rEl.style.color = redis ? '#22c55e' : '#eab308';
  document.getElementById('mini-updates').textContent = snap.policy?.updateCount || 0;
  if (p.userTiers) {
    document.getElementById('mini-tiers').textContent = Object.keys(p.userTiers).join(', ');
  }

  // Uptime
  if (snap.uptimeMs) {
    const s = Math.floor(snap.uptimeMs / 1000);
    const m = Math.floor(s / 60), h = Math.floor(m / 60);
    document.getElementById('uptime').textContent = 'Uptime: ' + (h > 0 ? h + 'h ' + (m % 60) + 'm' : m > 0 ? m + 'm ' + (s % 60) + 's' : s + 's');
  }
}

function addEvent(time, type, details) {
  const tbody = document.getElementById('events-tbody');
  if (eventCount === 0) tbody.innerHTML = '';
  const tr = document.createElement('tr');
  tr.style.animation = 'fadeIn 0.2s ease';
  const badgeClass = type === 'allow' ? 'badge--allow' : type === 'shed' ? 'badge--shed' : 'badge--audit';
  tr.innerHTML = `<td>${time}</td><td><span class="badge ${badgeClass}">${type.toUpperCase()}</span></td><td>${details}</td>`;
  tbody.insertBefore(tr, tbody.firstChild);
  eventCount++;
  while (tbody.children.length > 50) tbody.removeChild(tbody.lastChild);
}

document.getElementById('clear-events-btn').addEventListener('click', () => {
  document.getElementById('events-tbody').innerHTML = '<tr><td colspan="3" class="events-empty">Events cleared</td></tr>';
  eventCount = 0;
});

// ═══════════════════════════════════════════════════════════════
// 4. POLICY MANAGER
// ═══════════════════════════════════════════════════════════════

const shedSlider = document.getElementById('input-shed-threshold');
const shedDisplay = document.getElementById('shed-threshold-display');
shedSlider.addEventListener('input', () => { shedDisplay.textContent = parseFloat(shedSlider.value).toFixed(2); });

['weight-tier', 'weight-criticality', 'weight-cost'].forEach(id => {
  document.getElementById(id).addEventListener('input', updateWeightSum);
});

function updateWeightSum() {
  const sum = parseFloat(document.getElementById('weight-tier').value || 0)
    + parseFloat(document.getElementById('weight-criticality').value || 0)
    + parseFloat(document.getElementById('weight-cost').value || 0);
  const el = document.getElementById('weight-sum-display');
  el.textContent = sum.toFixed(1);
  el.style.color = Math.abs(sum - 1.0) < 0.01 ? '#22c55e' : '#ef4444';
}

function loadPolicyForm() {
  fetch(BASE_URL + '/admin/policy', { headers: { 'X-Admin-Key': API_KEY } })
    .then(r => r.json())
    .then(data => {
      const p = data.policy || {};
      shedSlider.value = p.shedThreshold || 0.3;
      shedDisplay.textContent = (p.shedThreshold || 0.3).toFixed(2);
      document.getElementById('input-retry-after').value = p.retryAfterSeconds || 5;
      document.getElementById('input-audit-bandwidth').value = p.auditBandwidthLimit || 10;
      if (p.weights) {
        document.getElementById('weight-tier').value = p.weights.userTier || 0.5;
        document.getElementById('weight-criticality').value = p.weights.taskCriticality || 0.3;
        document.getElementById('weight-cost').value = p.weights.endpointCost || 0.2;
      }
      updateWeightSum();
    })
    .catch(() => {});
}

document.getElementById('policy-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const feedback = document.getElementById('policy-feedback');
  try {
    const body = {
      shedThreshold: parseFloat(shedSlider.value),
      retryAfterSeconds: parseInt(document.getElementById('input-retry-after').value),
      auditBandwidthLimit: parseInt(document.getElementById('input-audit-bandwidth').value),
      weights: {
        userTier: parseFloat(document.getElementById('weight-tier').value),
        taskCriticality: parseFloat(document.getElementById('weight-criticality').value),
        endpointCost: parseFloat(document.getElementById('weight-cost').value),
      },
    };
    const res = await fetch(BASE_URL + '/admin/policy', {
      method: 'POST',
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (res.ok) {
      feedback.className = 'form-feedback success';
      feedback.textContent = '✅ Policy updated successfully!';
    } else {
      feedback.className = 'form-feedback error';
      feedback.textContent = '❌ ' + (data.message || 'Failed to update policy');
    }
  } catch (err) {
    feedback.className = 'form-feedback error';
    feedback.textContent = '❌ Error: ' + err.message;
  }
  setTimeout(() => { feedback.className = 'form-feedback'; }, 5000);
});

document.getElementById('reset-policy-btn').addEventListener('click', async () => {
  if (!confirm('Reset policy to safe defaults? This cannot be undone.')) return;
  const feedback = document.getElementById('policy-feedback');
  try {
    const res = await fetch(BASE_URL + '/admin/policy/reset', {
      method: 'POST',
      headers: { 'X-Admin-Key': API_KEY },
    });
    if (res.ok) {
      feedback.className = 'form-feedback success';
      feedback.textContent = '✅ Policy reset to safe defaults.';
      loadPolicyForm();
    }
  } catch (err) {
    feedback.className = 'form-feedback error';
    feedback.textContent = '❌ Error: ' + err.message;
  }
  setTimeout(() => { feedback.className = 'form-feedback'; }, 5000);
});

// ═══════════════════════════════════════════════════════════════
// 5. USER TIERS CRUD
// ═══════════════════════════════════════════════════════════════

let currentTiers = {};

function loadTiers() {
  fetch(BASE_URL + '/admin/policy', { headers: { 'X-Admin-Key': API_KEY } })
    .then(r => r.json())
    .then(data => {
      currentTiers = data.policy?.userTiers || { premium: 1.0, standard: 0.5, guest: 0.1 };
      renderTiers();
    })
    .catch(() => {});
}

function renderTiers() {
  const list = document.getElementById('tiers-list');
  list.innerHTML = '';
  Object.entries(currentTiers).sort((a, b) => b[1] - a[1]).forEach(([name, priority]) => {
    const row = document.createElement('div');
    row.className = 'tier-row';
    const color = priority >= 0.8 ? '#22c55e' : priority >= 0.4 ? '#3b82f6' : priority >= 0.2 ? '#eab308' : '#ef4444';
    row.innerHTML = `
      <div>
        <input type="text" class="form-input tier-name-input" value="${name}" data-original="${name}" placeholder="Tier name">
        <div class="tier-priority-bar"><div class="tier-priority-fill" style="width:${priority * 100}%;background:${color}"></div></div>
      </div>
      <input type="number" class="form-input" value="${priority}" min="0" max="1" step="0.05" data-tier="${name}">
      <button class="tier-delete-btn" data-tier="${name}" title="Delete tier">✕</button>
    `;
    list.appendChild(row);
  });

  list.querySelectorAll('.tier-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tier = btn.dataset.tier;
      if (Object.keys(currentTiers).length <= 1) { alert('Cannot delete the last tier!'); return; }
      if (confirm(`Delete tier "${tier}"?`)) {
        delete currentTiers[tier];
        renderTiers();
      }
    });
  });
}

document.getElementById('add-tier-btn').addEventListener('click', () => {
  const name = prompt('Enter new tier name (e.g., "elite", "bot", "enterprise"):');
  if (!name || name.trim() === '') return;
  const clean = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (currentTiers[clean]) { alert('Tier "' + clean + '" already exists!'); return; }
  const priority = parseFloat(prompt('Priority value (0.0 to 1.0).\nHigher = more important:', '0.5'));
  if (isNaN(priority) || priority < 0 || priority > 1) { alert('Priority must be between 0.0 and 1.0'); return; }
  currentTiers[clean] = priority;
  renderTiers();
});

document.getElementById('save-tiers-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('tiers-feedback');
  const rows = document.querySelectorAll('.tier-row');
  const newTiers = {};
  let valid = true;
  rows.forEach(row => {
    const nameInput = row.querySelector('.tier-name-input');
    const valInput = row.querySelector('input[type="number"]');
    const name = nameInput.value.trim().toLowerCase();
    const val = parseFloat(valInput.value);
    if (!name || isNaN(val) || val < 0 || val > 1) { valid = false; return; }
    newTiers[name] = val;
  });
  if (!valid) { feedback.className = 'form-feedback error'; feedback.textContent = '❌ Invalid tier values'; return; }

  try {
    const res = await fetch(BASE_URL + '/admin/policy', {
      method: 'POST',
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userTiers: newTiers }),
    });
    const data = await res.json();
    if (res.ok) {
      feedback.className = 'form-feedback success';
      feedback.textContent = '✅ Tiers saved! ' + Object.keys(newTiers).length + ' tiers active.';
      currentTiers = newTiers;
    } else {
      feedback.className = 'form-feedback error';
      feedback.textContent = '❌ ' + (data.message || 'Failed');
    }
  } catch (err) {
    feedback.className = 'form-feedback error';
    feedback.textContent = '❌ ' + err.message;
  }
  setTimeout(() => { feedback.className = 'form-feedback'; }, 5000);
});

// ═══════════════════════════════════════════════════════════════
// 6. TRAFFIC SIMULATOR (per TRAFFIC_SIMULATOR_TECHNICAL.md)
// ═══════════════════════════════════════════════════════════════

let simTimer = null;
let activeScenario = null;
let breakdownGroup = 'tier'; // 'tier', 'endpoint', or 'matrix'

// Per-scenario stats tracking (the local state matrix from the spec)
let simStats = {
  byTier: {},
  byEndpoint: {},
  byMatrix: {},   // Keyed by "tier → endpoint"
  totals: { sent: 0, allowed: 0, shed: 0 },
};

function resetSimStats() {
  simStats = {
    byTier: {},
    byEndpoint: {},
    byMatrix: {},
    totals: { sent: 0, allowed: 0, shed: 0 },
  };
}

// Custom builder rules state
let customRules = [
  { tier: 'premium', endpoint: '/api/v1/query', rps: 50 },
  { tier: 'guest', endpoint: '/api/v1/transactions', rps: 100 },
];

// Multiple timers for custom builder (one per rule)
let simTimers = [];

// ─── Scenario Configuration (per spec) ──────────────────────

const SCENARIOS = {
  steady: {
    label: 'Steady State',
    rps: 20,
    latencyInject: 0,
    targeted: {},
    endpoints: ['/api/v1/transactions', '/api/v1/query', '/api/v1/telemetry'],
    tiers: ['premium', 'standard', 'guest'],
    explainer: 'What to watch for: The system stays HEALTHY. All traffic flows smoothly (100% success) because load is low.',
  },
  spike: {
    label: 'Global Traffic Spike',
    rps: 120,
    latencyInject: 100,
    targeted: {},
    endpoints: ['/api/v1/transactions', '/api/v1/query', '/api/v1/query', '/api/v1/telemetry', '/api/v1/telemetry', '/api/v1/background-sync'],
    tiers: ['guest', 'guest', 'guest', 'standard', 'standard', 'premium'],
    explainer: 'What to watch for: p99 Latency spikes! The system goes into DEGRADED state. Watch the Matrix: Guest traffic gets aggressively shed (red), while Premium traffic survives.',
  },
  targeted: {
    label: 'Targeted Endpoint Degradation',
    rps: 150,
    latencyInject: 0,
    targeted: { '/api/v1/query': 300 },  // 300ms on /query ONLY
    endpoints: ['/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/query', '/api/v1/transactions'],
    tiers: ['guest', 'standard', 'premium'],
    explainer: 'What to watch for: Only the /query endpoint lags. ATS isolates the problem. It sheds low-tier traffic hitting /query, but allows traffic to /transactions to continue normally.',
  },
  ddos: {
    label: 'Unauthenticated Flood (DDoS)',
    rps: 300,
    latencyInject: 0,
    targeted: {},
    endpoints: ['/api/v1/transactions', '/api/v1/query', '/api/v1/telemetry', '/api/v1/auth'],
    tiers: [null, null, null, null, null, null, null, null, 'premium', 'standard'], // mostly null = no token
    explainer: 'What to watch for: A massive spike of traffic without tokens. ATS instantly drops it based on Audit Bandwidth limits. Authenticated users (Premium/Standard) are completely unaffected.',
  },
  cooldown: {
    label: 'Hysteresis Cooldown',
    rps: 5,
    latencyInject: 0,
    targeted: {},
    endpoints: ['/api/v1/transactions', '/api/v1/query'],
    tiers: ['premium', 'standard'],
    explainer: 'What to watch for: After a spike, traffic drops. Watch the "Autopilot" active threshold in the Policy Manager slowly tick back down to its baseline (safe recovery curve).',
  },
};

// ─── JWT Token Generator (for simulated user tiers) ──────────

function makeTestToken(tier) {
  if (!tier) return null;
  const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const p = btoa(JSON.stringify({
    sub: 'sim-' + tier,
    tier,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return h + '.' + p + '.c2lnbmF0dXJl';
}

// ─── Simulator Start/Stop ────────────────────────────────────

function startSimulator(scenario) {
  if (simTimer) stopSimulator(true);
  activeScenario = scenario;
  const config = SCENARIOS[scenario];
  if (!config) return;

  resetSimStats();

  // Highlight active button
  document.querySelectorAll('.sim-btn').forEach(b => b.classList.remove('active'));
  document.querySelector(`[data-scenario="${scenario}"]`).classList.add('active');
  document.getElementById('sim-stop-btn').disabled = false;
  document.getElementById('sim-status').textContent = '▶ ' + config.label;
  document.getElementById('sim-status').style.color =
    scenario === 'targeted' || scenario === 'ddos' ? '#ef4444' :
    scenario === 'spike' ? '#eab308' : '#22c55e';

  // Show UX explainer
  const explainerEl = document.getElementById('scenario-explainer');
  if (config.explainer) {
    explainerEl.textContent = config.explainer;
    explainerEl.style.display = 'block';
  } else {
    explainerEl.style.display = 'none';
  }

  simLog(`🚀 Started: ${config.label} (${config.rps} req/s)`);

  // Inject latency via admin endpoint
  fetch(BASE_URL + '/admin/simulate-latency', {
    method: 'POST',
    headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ latencyMs: config.latencyInject, targeted: config.targeted }),
  }).catch(() => {});

  if (config.latencyInject > 0) simLog(`⚡ Global latency injection: ${config.latencyInject}ms`);
  if (Object.keys(config.targeted).length > 0) {
    Object.entries(config.targeted).forEach(([ep, ms]) => {
      simLog(`🎯 Targeted latency: ${ep} → ${ms}ms`);
    });
  }

  const interval = Math.max(10, Math.floor(1000 / config.rps));

  simTimer = setInterval(async () => {
    const tier = config.tiers[Math.floor(Math.random() * config.tiers.length)];
    const endpoint = config.endpoints[Math.floor(Math.random() * config.endpoints.length)];
    const tierLabel = tier || 'unauthenticated';
    const headers = {};
    const token = makeTestToken(tier);
    if (token) headers['Authorization'] = 'Bearer ' + token;

    // Initialize tracking buckets
    if (!simStats.byTier[tierLabel]) simStats.byTier[tierLabel] = { sent: 0, allowed: 0, shed: 0 };
    if (!simStats.byEndpoint[endpoint]) simStats.byEndpoint[endpoint] = { sent: 0, allowed: 0, shed: 0 };

    try {
      const res = await fetch(BASE_URL + endpoint, { headers });
      simStats.totals.sent++;
      simStats.byTier[tierLabel].sent++;
      simStats.byEndpoint[endpoint].sent++;

      // Matrix tracking (tier → endpoint)
      const matrixKey = tierLabel + ' ➔ ' + endpoint;
      if (!simStats.byMatrix[matrixKey]) simStats.byMatrix[matrixKey] = { sent: 0, allowed: 0, shed: 0 };
      simStats.byMatrix[matrixKey].sent++;

      if (res.status === 200) {
        simStats.totals.allowed++;
        simStats.byTier[tierLabel].allowed++;
        simStats.byEndpoint[endpoint].allowed++;
        simStats.byMatrix[matrixKey].allowed++;
      } else if (res.status === 429) {
        simStats.totals.shed++;
        simStats.byTier[tierLabel].shed++;
        simStats.byEndpoint[endpoint].shed++;
        simStats.byMatrix[matrixKey].shed++;
      }
    } catch {
      // network error — ignore
    }
  }, interval);

  // Start breakdown table rendering loop
  startBreakdownRenderer();
}

function stopSimulator(switching) {
  if (simTimer) { clearInterval(simTimer); simTimer = null; }
  // Stop all custom builder timers too
  simTimers.forEach(t => clearInterval(t));
  simTimers = [];
  if (breakdownRenderTimer) { clearInterval(breakdownRenderTimer); breakdownRenderTimer = null; }
  activeScenario = null;

  document.querySelectorAll('.sim-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('sim-stop-btn').disabled = true;
  document.getElementById('sim-status').textContent = '⏸ Stopped';
  document.getElementById('sim-status').style.color = '';
  document.getElementById('scenario-explainer').style.display = 'none';

  // Reset latency injection
  fetch(BASE_URL + '/admin/simulate-latency', {
    method: 'POST',
    headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ latencyMs: 0, targeted: {} }),
  }).catch(() => {});

  if (!switching) simLog('⏹ Simulator stopped');
}

// ─── Breakdown Table Rendering ───────────────────────────────

let breakdownRenderTimer = null;

function startBreakdownRenderer() {
  if (breakdownRenderTimer) clearInterval(breakdownRenderTimer);
  renderBreakdown();
  breakdownRenderTimer = setInterval(renderBreakdown, 500);
}

function renderBreakdown() {
  const tbody = document.getElementById('breakdown-tbody');
  let data;
  if (breakdownGroup === 'tier') data = simStats.byTier;
  else if (breakdownGroup === 'endpoint') data = simStats.byEndpoint;
  else data = simStats.byMatrix;

  const entries = Object.entries(data).sort((a, b) => {
    const aPct = a[1].sent > 0 ? (a[1].allowed / a[1].sent) : 0;
    const bPct = b[1].sent > 0 ? (b[1].allowed / b[1].sent) : 0;
    return bPct - aPct; // highest success rate first
  });

  if (entries.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="events-empty">Waiting for data...</td></tr>';
    return;
  }

  tbody.innerHTML = entries.map(([name, stats]) => {
    const pct = stats.sent > 0 ? ((stats.allowed / stats.sent) * 100) : 0;
    const pctClass = pct >= 80 ? 'success-high' : pct >= 40 ? 'success-mid' : 'success-low';
    let icon = '';
    if (breakdownGroup === 'tier') {
      icon = name === 'premium' ? '👑 ' : name === 'standard' ? '👤 ' : name === 'guest' ? '👻 ' : name === 'unauthenticated' ? '🤖 ' : '🏷️ ';
    } else if (breakdownGroup === 'matrix') {
      // Matrix rows already contain tier ➔ endpoint, add tier icon
      const tier = name.split(' ➔ ')[0];
      icon = tier === 'premium' ? '👑 ' : tier === 'standard' ? '👤 ' : tier === 'guest' ? '👻 ' : tier === 'unauthenticated' ? '🤖 ' : '🏷️ ';
    }
    return `<tr>
      <td>${icon}${name}</td>
      <td>${stats.sent}</td>
      <td>${stats.allowed}</td>
      <td>${stats.shed}</td>
      <td class="${pctClass}">${pct.toFixed(1)}%</td>
    </tr>`;
  }).join('');

  // Update summary
  document.getElementById('sim-total-sent').textContent = simStats.totals.sent.toLocaleString();
  document.getElementById('sim-total-allowed').textContent = simStats.totals.allowed.toLocaleString();
  document.getElementById('sim-total-shed').textContent = simStats.totals.shed.toLocaleString();
  const overallPct = simStats.totals.sent > 0 ? ((simStats.totals.allowed / simStats.totals.sent) * 100).toFixed(1) + '%' : '—';
  document.getElementById('sim-total-success').textContent = overallPct;
}

// ─── Toggle: Group by Tier / Group by Endpoint ───────────────

document.querySelectorAll('#breakdown-toggle .toggle-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#breakdown-toggle .toggle-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    breakdownGroup = btn.dataset.group;
    renderBreakdown();
  });
});

// ─── Simulation Log ──────────────────────────────────────────

function simLog(msg) {
  const log = document.getElementById('sim-log');
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  log.textContent = `[${time}] ${msg}\n` + log.textContent;
  if (log.textContent.length > 5000) log.textContent = log.textContent.slice(0, 5000);
}

// ─── Event Listeners ─────────────────────────────────────────

document.querySelectorAll('.sim-btn').forEach(btn => {
  btn.addEventListener('click', () => startSimulator(btn.dataset.scenario));
});
document.getElementById('sim-stop-btn').addEventListener('click', () => stopSimulator(false));

// ═══════════════════════════════════════════════════════════════
// 8. AUTOPILOT UI
// ═══════════════════════════════════════════════════════════════

let autopilotEnabled = false;

document.getElementById('autopilot-toggle').addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  try {
    const res = await fetch(BASE_URL + '/admin/autopilot', {
      method: 'POST',
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    const data = await res.json();
    autopilotEnabled = data.enabled;
    updateAutopilotUI(data);
  } catch (err) {
    e.target.checked = !enabled; // revert on error
  }
});

function updateAutopilotUI(apData) {
  if (!apData) return;
  const statusEl = document.getElementById('autopilot-status');
  const labelEl = document.getElementById('autopilot-label');
  const slider = document.getElementById('input-shed-threshold');

  autopilotEnabled = apData.enabled;

  if (apData.enabled) {
    statusEl.style.display = 'block';
    labelEl.textContent = 'Enabled — Self-Healing Active';
    labelEl.style.color = '#22c55e';
    slider.disabled = true;
    slider.style.opacity = '0.4';
    document.getElementById('autopilot-value').textContent = apData.activeThreshold.toFixed(2);
    document.getElementById('autopilot-baseline').textContent = apData.baselineThreshold.toFixed(2);
    document.getElementById('autopilot-adjustments').textContent = apData.adjustmentCount;
    document.getElementById('autopilot-action').textContent = apData.lastAction;
  } else {
    statusEl.style.display = 'none';
    labelEl.textContent = 'Disabled';
    labelEl.style.color = '';
    slider.disabled = false;
    slider.style.opacity = '1';
  }
}

// ═══════════════════════════════════════════════════════════════
// 9. CUSTOM SCENARIO BUILDER
// ═══════════════════════════════════════════════════════════════

function renderCustomRules() {
  const list = document.getElementById('custom-rules-list');
  if (customRules.length === 0) {
    list.innerHTML = '<div style="color:var(--text-muted);font-size:0.82rem;padding:0.5rem 0;">No rules yet — add one below.</div>';
    return;
  }
  list.innerHTML = customRules.map((rule, i) => {
    const tierIcon = rule.tier === 'premium' ? '👑' : rule.tier === 'standard' ? '👤' : rule.tier === 'guest' ? '👻' : '🤖';
    return `<div class="custom-rule-row">
      <span class="custom-rule-tier">${tierIcon} ${rule.tier}</span>
      <span class="custom-rule-endpoint">${rule.endpoint}</span>
      <span class="custom-rule-rps">${rule.rps} RPS</span>
      <button class="custom-rule-delete" data-index="${i}" title="Remove rule">✕</button>
    </div>`;
  }).join('');

  list.querySelectorAll('.custom-rule-delete').forEach(btn => {
    btn.addEventListener('click', () => {
      customRules.splice(parseInt(btn.dataset.index), 1);
      renderCustomRules();
    });
  });
}

// Show/hide custom builder panel
document.getElementById('sim-custom').addEventListener('click', () => {
  const panel = document.getElementById('custom-builder');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  if (panel.style.display === 'block') renderCustomRules();
});

// Add rule
document.getElementById('custom-add-rule-btn').addEventListener('click', () => {
  const tier = document.getElementById('custom-tier-select').value;
  const endpoint = document.getElementById('custom-endpoint-select').value;
  const rps = parseInt(document.getElementById('custom-rps-input').value) || 50;
  customRules.push({ tier, endpoint, rps: Math.max(1, Math.min(500, rps)) });
  renderCustomRules();
});

// Launch custom scenario
document.getElementById('custom-launch-btn').addEventListener('click', () => {
  if (customRules.length === 0) { alert('Add at least one traffic rule!'); return; }
  startCustomScenario();
});

// Update server load live from slider
document.getElementById('custom-latency-slider').addEventListener('input', (e) => {
  const ms = e.target.value;
  document.getElementById('custom-latency-display').textContent = ms;
  
  // Only push to server if the custom scenario is actually running
  if (activeScenario === 'custom') {
    fetch(BASE_URL + '/admin/simulate-latency', {
      method: 'POST',
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ latencyMs: parseInt(ms), targeted: {} }),
    }).catch(() => {});
  }
});

function startCustomScenario() {
  if (simTimer) stopSimulator(true);
  // Also stop any previous custom timers
  simTimers.forEach(t => clearInterval(t));
  simTimers = [];

  activeScenario = 'custom';
  resetSimStats();

  // Highlight custom button
  document.querySelectorAll('.sim-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('sim-custom').classList.add('active');
  document.getElementById('sim-stop-btn').disabled = false;
  document.getElementById('sim-status').textContent = '▶ Custom Scenario';
  document.getElementById('sim-status').style.color = '#a855f7';
  
  const explainerEl = document.getElementById('scenario-explainer');
  explainerEl.textContent = 'What to watch for: Use the server load slider below to manually inject latency and watch how your custom traffic rules are scored and shed in real-time.';
  explainerEl.style.display = 'block';

  simLog('🛠️ Custom Scenario started with ' + customRules.length + ' rule(s)');

  const initialLatency = parseInt(document.getElementById('custom-latency-slider').value) || 0;

  // Global latency injection based on slider
  fetch(BASE_URL + '/admin/simulate-latency', {
    method: 'POST',
    headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ latencyMs: initialLatency, targeted: {} }),
  }).catch(() => {});

  if (initialLatency > 0) simLog(`⚡ Custom latency injection: ${initialLatency}ms`);

  // Spawn one interval per rule, each at its target RPS
  customRules.forEach((rule, i) => {
    const interval = Math.max(10, Math.floor(1000 / rule.rps));
    simLog(`  Rule ${i + 1}: ${rule.tier} → ${rule.endpoint} @ ${rule.rps} RPS`);

    const timer = setInterval(async () => {
      const tier = rule.tier === 'unauthenticated' ? null : rule.tier;
      const tierLabel = tier || 'unauthenticated';
      const endpoint = rule.endpoint;
      const headers = {};
      const token = makeTestToken(tier);
      if (token) headers['Authorization'] = 'Bearer ' + token;

      if (!simStats.byTier[tierLabel]) simStats.byTier[tierLabel] = { sent: 0, allowed: 0, shed: 0 };
      if (!simStats.byEndpoint[endpoint]) simStats.byEndpoint[endpoint] = { sent: 0, allowed: 0, shed: 0 };
      const matrixKey = tierLabel + ' ➔ ' + endpoint;
      if (!simStats.byMatrix[matrixKey]) simStats.byMatrix[matrixKey] = { sent: 0, allowed: 0, shed: 0 };

      try {
        const res = await fetch(BASE_URL + endpoint, { headers });
        simStats.totals.sent++;
        simStats.byTier[tierLabel].sent++;
        simStats.byEndpoint[endpoint].sent++;
        simStats.byMatrix[matrixKey].sent++;

        if (res.status === 200) {
          simStats.totals.allowed++;
          simStats.byTier[tierLabel].allowed++;
          simStats.byEndpoint[endpoint].allowed++;
          simStats.byMatrix[matrixKey].allowed++;
        } else if (res.status === 429) {
          simStats.totals.shed++;
          simStats.byTier[tierLabel].shed++;
          simStats.byEndpoint[endpoint].shed++;
          simStats.byMatrix[matrixKey].shed++;
        }
      } catch {
        // network error — ignore
      }
    }, interval);

    simTimers.push(timer);
  });

  startBreakdownRenderer();
}

// ═══════════════════════════════════════════════════════════════
// 10. DATA FETCHER (polls /admin/metrics every 1000ms)
// ═══════════════════════════════════════════════════════════════

let connected = false;

async function fetchMetrics() {
  try {
    const res = await fetch(BASE_URL + '/admin/metrics', { headers: { 'X-Admin-Key': API_KEY } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!connected) {
      connected = true;
      document.getElementById('connection-dot').className = 'connection-dot';
      document.getElementById('connection-label').textContent = 'Connected';
    }
    pushChartData(data);
    renderCharts();
    updateDashboard(data);

    // Update autopilot UI from streamed data
    if (data.autopilot) {
      updateAutopilotUI(data.autopilot);
      document.getElementById('autopilot-toggle').checked = data.autopilot.enabled;
    }
  } catch {
    connected = false;
    document.getElementById('connection-dot').className = 'connection-dot disconnected';
    document.getElementById('connection-label').textContent = 'Disconnected';
  }
}

// ═══════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
  initCharts();
  fetchMetrics();
  setInterval(fetchMetrics, 1000);
});
