'use strict';

/**
 * stateRenderer.js — Updates the dashboard KPI cards and policy display
 * from incoming metrics snapshots.
 */

const ATS_STATE = (() => {
  /** DOM element cache */
  const els = {};

  function init() {
    els.healthState = document.getElementById('health-state');
    els.healthDot = document.getElementById('health-dot');
    els.healthDetail = document.getElementById('health-detail');
    els.p99Value = document.getElementById('p99-value');
    els.p99Slope = document.getElementById('p99-slope');
    els.shedValue = document.getElementById('shed-value');
    els.shedDetail = document.getElementById('shed-detail');
    els.throughputValue = document.getElementById('throughput-value');
    els.throughputDetail = document.getElementById('throughput-detail');
    els.policyThreshold = document.getElementById('policy-threshold');
    els.policyRetry = document.getElementById('policy-retry');
    els.policyAuditBw = document.getElementById('policy-audit-bw');
    els.policyRedis = document.getElementById('policy-redis');
    els.policyUpdates = document.getElementById('policy-updates');
    els.policyTiers = document.getElementById('policy-tiers');
    els.uptime = document.getElementById('uptime');
  }

  /**
   * Update all dashboard elements from a metrics snapshot.
   * @param {Object} snapshot — from MetricsAggregator.snapshot()
   */
  function update(snapshot) {
    updateHealth(snapshot.health);
    updateAdmission(snapshot.admission);
    updatePolicy(snapshot.policy);
    updateUptime(snapshot.uptimeMs);
  }

  function updateHealth(health) {
    if (!health) return;

    const state = health.state || 'UNKNOWN';
    els.healthState.textContent = state;

    // Update dot class
    els.healthDot.className = 'health-dot';
    if (state === 'HEALTHY') els.healthDot.classList.add('healthy');
    else if (state === 'DEGRADED') els.healthDot.classList.add('degraded');
    else if (state === 'CRITICAL') els.healthDot.classList.add('critical');

    // p99 value with color coding
    const p99 = typeof health.p99 === 'number' ? health.p99 : parseFloat(health.p99) || 0;
    els.p99Value.textContent = p99.toFixed(1) + 'ms';
    els.p99Value.className = 'card__value';
    if (p99 > 200) els.p99Value.classList.add('value-red');
    else if (p99 > 100) els.p99Value.classList.add('value-yellow');
    else els.p99Value.classList.add('value-blue');

    // Slope
    const slope = typeof health.slope === 'number' ? health.slope : parseFloat(health.slope) || 0;
    els.p99Slope.textContent = `Slope: ${slope.toFixed(2)} ms/sample`;

    // Health detail
    const lag = health.eventLoopLag || 0;
    els.healthDetail.textContent = `EL lag: ${lag.toFixed(1)}ms | p99: ${p99.toFixed(1)}ms`;
  }

  function updateAdmission(admission) {
    if (!admission) return;

    const allowed = admission.allowed || 0;
    const shed = admission.shed || 0;
    const audited = admission.audited || 0;
    const total = admission.total || (allowed + shed + audited);
    const shedRate = admission.shedRate != null ? admission.shedRate : (total > 0 ? shed / total : 0);

    // Shed rate with color
    const pct = (shedRate * 100).toFixed(1);
    els.shedValue.textContent = pct + '%';
    els.shedValue.className = 'card__value';
    if (shedRate > 0.3) els.shedValue.classList.add('value-red');
    else if (shedRate > 0.1) els.shedValue.classList.add('value-yellow');
    else els.shedValue.classList.add('value-green');

    els.shedDetail.textContent = `${shed} shed / ${total} total`;

    // Throughput
    els.throughputValue.textContent = total.toLocaleString();
    els.throughputDetail.textContent = `${allowed} allowed / ${shed} shed / ${audited} audited`;
  }

  function updatePolicy(policy) {
    if (!policy) return;

    const p = policy.policy || policy;
    els.policyThreshold.textContent = p.shedThreshold != null ? p.shedThreshold.toFixed(2) : '—';
    els.policyRetry.textContent = p.retryAfterSeconds != null ? p.retryAfterSeconds + 's' : '—';
    els.policyAuditBw.textContent = p.auditBandwidthLimit != null ? p.auditBandwidthLimit + ' req/s' : '—';

    // Redis status
    const redisUp = policy.redisAvailable === true;
    els.policyRedis.textContent = redisUp ? 'Connected' : 'Standalone';
    els.policyRedis.style.color = redisUp ? '#22c55e' : '#eab308';

    // Update count
    els.policyUpdates.textContent = policy.updateCount != null ? policy.updateCount : '—';

    // User tiers
    if (p.userTiers) {
      const tierStr = Object.entries(p.userTiers)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      els.policyTiers.textContent = tierStr;
    }
  }

  function updateUptime(ms) {
    if (ms == null) return;
    const secs = Math.floor(ms / 1000);
    const mins = Math.floor(secs / 60);
    const hrs = Math.floor(mins / 60);

    let str;
    if (hrs > 0) str = `${hrs}h ${mins % 60}m`;
    else if (mins > 0) str = `${mins}m ${secs % 60}s`;
    else str = `${secs}s`;

    els.uptime.textContent = `Uptime: ${str}`;
  }

  return { init, update };
})();
