'use strict';

/**
 * auditHandler — GET /admin/audit
 *
 * Returns telemetry from the Audit Lane — the isolation channel for
 * unauthenticated traffic. Useful for monitoring guest/bot traffic patterns.
 */
function getAuditSnapshot(trafficGuard) {
  return (req, res) => {
    const snap = trafficGuard.getSnapshot();
    res.json({
      timestamp: new Date().toISOString(),
      auditLane: snap.auditLane,
    });
  };
}

module.exports = { getAuditSnapshot };
