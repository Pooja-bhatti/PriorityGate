'use strict';

/**
 * healthHandler — GET /admin/health
 *
 * Returns the current ATS health state and the HealthMonitor snapshot.
 * This is a lightweight liveness + readiness probe used by:
 *   - Load balancers (is this instance alive?)
 *   - Dashboards (what is the current health state?)
 *   - Alerting systems (did we enter CRITICAL?)
 */
function getHealth(trafficGuard) {
  return (req, res) => {
    const snap = trafficGuard.getSnapshot();
    const healthState = snap.health.state;

    // Map health state to HTTP status code for load balancer probes
    // HEALTHY → 200, DEGRADED → 200 (still serving), CRITICAL → 503
    const statusCode = healthState === 'CRITICAL' ? 503 : 200;

    res.status(statusCode).json({
      state: healthState,
      health: snap.health,
      timestamp: new Date().toISOString(),
    });
  };
}

module.exports = { getHealth };
