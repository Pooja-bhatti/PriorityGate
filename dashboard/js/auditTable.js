'use strict';

/**
 * auditTable.js — Manages the scrolling event log table in the dashboard.
 *
 * Shows the most recent admission decisions with action badges,
 * endpoint, user tier, and priority score.
 */

const ATS_AUDIT = (() => {
  const MAX_ROWS = 50;
  let tbody = null;
  let rowCount = 0;

  /** Track previous counters to detect new events */
  let prevAllowed = 0;
  let prevShed = 0;
  let prevAudited = 0;

  function init() {
    tbody = document.getElementById('audit-tbody');
  }

  /**
   * Process a metrics snapshot and append new events to the table.
   * @param {Object} snapshot
   */
  function update(snapshot) {
    if (!snapshot.admission) return;

    const admission = snapshot.admission;
    const allowed = admission.allowed || 0;
    const shed = admission.shed || 0;
    const audited = admission.audited || 0;

    // On first call, just set baseline
    if (rowCount === 0 && prevAllowed === 0 && prevShed === 0) {
      prevAllowed = allowed;
      prevShed = shed;
      prevAudited = audited;
      // Clear the "waiting" placeholder
      if (tbody.children.length === 1 && tbody.children[0].querySelector('td[colspan]')) {
        tbody.innerHTML = '';
      }
      return;
    }

    const newAllowed = allowed - prevAllowed;
    const newShed = shed - prevShed;
    const newAudited = audited - prevAudited;

    prevAllowed = allowed;
    prevShed = shed;
    prevAudited = audited;

    // Generate event rows for deltas
    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', { hour12: false });

    if (newShed > 0) {
      addRow(timeStr, 'shed', '—', '—', '< threshold', newShed);
    }
    if (newAudited > 0) {
      addRow(timeStr, 'audit', '—', 'guest', '—', newAudited);
    }
    if (newAllowed > 0) {
      addRow(timeStr, 'allow', '—', '—', '≥ threshold', newAllowed);
    }
  }

  /**
   * Add a row to the top of the audit table.
   */
  function addRow(time, action, endpoint, tier, score, count) {
    // Clear placeholder if present
    if (tbody.children.length === 1 && tbody.children[0].querySelector('td[colspan]')) {
      tbody.innerHTML = '';
    }

    const tr = document.createElement('tr');
    tr.style.animation = 'fadeIn 0.3s ease';

    const badgeClass = action === 'allow' ? 'badge--allow'
      : action === 'shed' ? 'badge--shed'
      : 'badge--audit';

    const label = count > 1 ? `${action.toUpperCase()} ×${count}` : action.toUpperCase();

    tr.innerHTML = `
      <td>${time}</td>
      <td><span class="badge ${badgeClass}">${label}</span></td>
      <td>${endpoint}</td>
      <td>${tier}</td>
      <td>${score}</td>
    `;

    // Insert at top
    tbody.insertBefore(tr, tbody.firstChild);
    rowCount++;

    // Trim old rows
    while (tbody.children.length > MAX_ROWS) {
      tbody.removeChild(tbody.lastChild);
      rowCount--;
    }
  }

  /**
   * Clear all rows.
   */
  function clear() {
    if (tbody) tbody.innerHTML = '';
    rowCount = 0;
    prevAllowed = 0;
    prevShed = 0;
    prevAudited = 0;
  }

  return { init, update, clear };
})();
