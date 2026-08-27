'use strict';

/**
 * metricsHandler — GET /admin/metrics
 *
 * Returns a full telemetry snapshot from all ATS sub-components:
 *   - HealthMonitor: p99 latency, event loop lag, slope, health state
 *   - ScoringEngine: current weights, shed threshold, per-endpoint EMA costs
 *   - AdmissionController: allow/shed/audit/total counts, shed rate
 *   - AuditLane: token bucket state, rejection rate
 *   - PolicyOrchestrator: Redis status, update/broadcast counts, active policy
 *
 * This endpoint feeds the observability dashboard (Day 4).
 * It is also the data source for alerting systems and Grafana integration.
 */
function getMetrics(trafficGuard, orchestrator) {
  return (req, res) => {
    const guardSnap = trafficGuard.getSnapshot();
    const orchSnap = orchestrator ? orchestrator.getSnapshot() : null;

    res.json({
      timestamp: new Date().toISOString(),
      health: guardSnap.health,
      scoring: guardSnap.scoring,
      admission: guardSnap.admission,
      auditLane: guardSnap.auditLane,
      autopilot: trafficGuard.getAutopilotSnapshot(),
      policy: orchSnap
        ? {
            redisAvailable: orchSnap.redisAvailable,
            updateCount: orchSnap.updateCount,
            broadcastCount: orchSnap.broadcastCount,
            failedValidationCount: orchSnap.failedValidationCount,
            activePolicy: orchSnap.activePolicy,
          }
        : null,
    });
  };
}

module.exports = { getMetrics };
