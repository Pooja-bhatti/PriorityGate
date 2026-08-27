'use strict';

/**
 * charts.js — Canvas-based time-series charts for the ATS dashboard.
 *
 * Two charts:
 *   1. Latency Trend — Rolling p99 line chart with threshold overlays
 *   2. Admission Decisions — Stacked area chart (allowed/shed/audited)
 *
 * Uses raw Canvas 2D API — no chart libraries needed.
 */

const ATS_CHARTS = (() => {
  const MAX_POINTS = 60; // 60 seconds of data
  const COLORS = {
    p99: '#3b82f6',
    p50: '#64748b',
    degradedLine: '#eab308',
    criticalLine: '#ef4444',
    allowed: 'rgba(34, 197, 94, 0.6)',
    shed: 'rgba(239, 68, 68, 0.6)',
    audited: 'rgba(234, 179, 8, 0.6)',
    grid: 'rgba(255, 255, 255, 0.05)',
    text: '#64748b',
  };

  /** Rolling data buffers */
  const latencyData = { p99: [], timestamps: [] };
  const admissionData = { allowed: [], shed: [], audited: [], timestamps: [] };

  /** Canvas references (set on init) */
  let latencyCanvas = null;
  let admissionCanvas = null;
  let latencyCtx = null;
  let admissionCtx = null;

  /** Thresholds for overlay lines */
  let degradedLatency = 100;
  let criticalLatency = 200;

  /**
   * Initialize chart canvases with proper DPI scaling.
   */
  function init(latencyEl, admissionEl, opts = {}) {
    latencyCanvas = latencyEl;
    admissionCanvas = admissionEl;
    degradedLatency = opts.degradedLatency || 100;
    criticalLatency = opts.criticalLatency || 200;

    setupCanvas(latencyCanvas);
    setupCanvas(admissionCanvas);
  }

  function setupCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    return ctx;
  }

  /**
   * Push a new metrics snapshot into the chart buffers.
   */
  function pushData(snapshot) {
    const now = Date.now();

    // Latency data
    const p99 = snapshot.health?.p99 || 0;
    latencyData.p99.push(p99);
    latencyData.timestamps.push(now);
    if (latencyData.p99.length > MAX_POINTS) {
      latencyData.p99.shift();
      latencyData.timestamps.shift();
    }

    // Admission data
    const admission = snapshot.admission || {};
    admissionData.allowed.push(admission.allowed || 0);
    admissionData.shed.push(admission.shed || 0);
    admissionData.audited.push(admission.audited || 0);
    admissionData.timestamps.push(now);
    if (admissionData.allowed.length > MAX_POINTS) {
      admissionData.allowed.shift();
      admissionData.shed.shift();
      admissionData.audited.shift();
      admissionData.timestamps.shift();
    }
  }

  /**
   * Render both charts.
   */
  function render() {
    renderLatencyChart();
    renderAdmissionChart();
  }

  function renderLatencyChart() {
    if (!latencyCanvas) return;
    const ctx = latencyCanvas.getContext('2d');
    const w = latencyCanvas.getBoundingClientRect().width;
    const h = latencyCanvas.getBoundingClientRect().height;
    const pad = { top: 10, right: 50, bottom: 25, left: 10 };

    ctx.clearRect(0, 0, w, h);

    const data = latencyData.p99;
    if (data.length < 2) return;

    const maxVal = Math.max(criticalLatency * 1.3, Math.max(...data) * 1.2, 50);
    const chartW = w - pad.left - pad.right;
    const chartH = h - pad.top - pad.bottom;

    // Grid lines
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 0.5;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (chartH / 4) * i;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();

      // Y-axis labels
      const val = Math.round(maxVal * (1 - i / 4));
      ctx.fillStyle = COLORS.text;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(val + 'ms', w - pad.right + 4, y + 3);
    }

    // Threshold overlay lines
    drawThresholdLine(ctx, degradedLatency, maxVal, pad, chartH, w, COLORS.degradedLine, 'DEGRADED');
    drawThresholdLine(ctx, criticalLatency, maxVal, pad, chartH, w, COLORS.criticalLine, 'CRITICAL');

    // p99 line
    ctx.strokeStyle = COLORS.p99;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();

    for (let i = 0; i < data.length; i++) {
      const x = pad.left + (i / (MAX_POINTS - 1)) * chartW;
      const y = pad.top + chartH - (data[i] / maxVal) * chartH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Gradient fill under line
    const gradient = ctx.createLinearGradient(0, pad.top, 0, h - pad.bottom);
    gradient.addColorStop(0, 'rgba(59, 130, 246, 0.2)');
    gradient.addColorStop(1, 'rgba(59, 130, 246, 0)');

    ctx.lineTo(pad.left + ((data.length - 1) / (MAX_POINTS - 1)) * chartW, h - pad.bottom);
    ctx.lineTo(pad.left, h - pad.bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  }

  function drawThresholdLine(ctx, value, maxVal, pad, chartH, w, color, label) {
    const y = pad.top + chartH - (value / maxVal) * chartH;
    if (y < pad.top || y > pad.top + chartH) return;

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = color;
    ctx.font = '9px "Inter", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(label, w - pad.right - 4, y - 4);
  }

  function renderAdmissionChart() {
    if (!admissionCanvas) return;
    const ctx = admissionCanvas.getContext('2d');
    const w = admissionCanvas.getBoundingClientRect().width;
    const h = admissionCanvas.getBoundingClientRect().height;
    const pad = { top: 10, right: 10, bottom: 30, left: 10 };

    ctx.clearRect(0, 0, w, h);

    const data = admissionData;
    if (data.allowed.length < 2) return;

    const chartW = w - pad.left - pad.right;
    const chartH = h - pad.top - pad.bottom;
    const n = data.allowed.length;

    // Calculate deltas (per-second rates)
    const rates = { allowed: [], shed: [], audited: [] };
    for (let i = 1; i < n; i++) {
      rates.allowed.push(Math.max(0, data.allowed[i] - data.allowed[i - 1]));
      rates.shed.push(Math.max(0, data.shed[i] - data.shed[i - 1]));
      rates.audited.push(Math.max(0, data.audited[i] - data.audited[i - 1]));
    }

    if (rates.allowed.length === 0) return;

    const maxRate = Math.max(1, ...rates.allowed.map((a, i) => a + rates.shed[i] + rates.audited[i]));
    const barW = Math.max(2, chartW / MAX_POINTS - 1);

    // Draw stacked bars
    for (let i = 0; i < rates.allowed.length; i++) {
      const x = pad.left + (i / (MAX_POINTS - 1)) * chartW;
      const total = rates.allowed[i] + rates.shed[i] + rates.audited[i];
      if (total === 0) continue;

      let y = pad.top + chartH;

      // Allowed (green)
      const allowH = (rates.allowed[i] / maxRate) * chartH;
      ctx.fillStyle = COLORS.allowed;
      ctx.fillRect(x, y - allowH, barW, allowH);
      y -= allowH;

      // Shed (red)
      const shedH = (rates.shed[i] / maxRate) * chartH;
      ctx.fillStyle = COLORS.shed;
      ctx.fillRect(x, y - shedH, barW, shedH);
      y -= shedH;

      // Audited (yellow)
      const auditH = (rates.audited[i] / maxRate) * chartH;
      ctx.fillStyle = COLORS.audited;
      ctx.fillRect(x, y - auditH, barW, auditH);
    }

    // Legend
    const legendY = h - 8;
    const legends = [
      { color: COLORS.allowed, label: 'Allowed' },
      { color: COLORS.shed, label: 'Shed' },
      { color: COLORS.audited, label: 'Audited' },
    ];
    let legendX = pad.left;
    ctx.font = '10px "Inter", sans-serif';
    for (const leg of legends) {
      ctx.fillStyle = leg.color;
      ctx.fillRect(legendX, legendY - 8, 10, 10);
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'left';
      ctx.fillText(leg.label, legendX + 14, legendY);
      legendX += ctx.measureText(leg.label).width + 28;
    }
  }

  /**
   * Handle window resize — re-setup canvases.
   */
  function handleResize() {
    if (latencyCanvas) setupCanvas(latencyCanvas);
    if (admissionCanvas) setupCanvas(admissionCanvas);
    render();
  }

  window.addEventListener('resize', () => {
    clearTimeout(window._atsResizeTimer);
    window._atsResizeTimer = setTimeout(handleResize, 150);
  });

  return { init, pushData, render };
})();
