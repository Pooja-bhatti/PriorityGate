'use strict';

/**
 * TelemetryStreamer — Streams real-time metrics to the observability dashboard
 * via Server-Sent Events (SSE).
 *
 * Why SSE over WebSocket?
 *   - Unidirectional (server → client) fits our use case perfectly
 *   - Native browser support via EventSource (no library needed)
 *   - Automatic reconnection built into the protocol
 *   - Works through HTTP proxies and load balancers without upgrade negotiation
 *
 * Usage:
 *   const streamer = new TelemetryStreamer({ metricsAggregator });
 *   app.get('/admin/stream', (req, res) => streamer.handleSSE(req, res));
 *   streamer.start();
 */

const pino = require('pino');
const logger = pino({ level: process.env.ATS_LOG_LEVEL || 'info' });

class TelemetryStreamer {
  /**
   * @param {Object} opts
   * @param {Object} opts.metricsAggregator - MetricsAggregator instance
   * @param {number} [opts.intervalMs=1000] - Push interval in milliseconds
   */
  constructor(opts = {}) {
    this._aggregator = opts.metricsAggregator || null;
    this._intervalMs = opts.intervalMs || 1000;

    /** @type {Set<import('http').ServerResponse>} Active SSE connections */
    this._clients = new Set();

    /** @type {number|null} */
    this._timer = null;

    this._eventId = 0;
  }

  /**
   * Handle an incoming SSE connection.
   * Sets up the response headers for SSE and registers the client.
   *
   * @param {import('http').IncomingMessage} req
   * @param {import('http').ServerResponse} res
   */
  handleSSE(req, res) {
    // SSE response headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // Disable Nginx buffering
    });

    // Send initial connection event
    this._sendEvent(res, 'connected', {
      message: 'ATS telemetry stream connected',
      intervalMs: this._intervalMs,
      timestamp: Date.now(),
    });

    this._clients.add(res);

    logger.info({
      event: 'telemetry_client_connected',
      clientCount: this._clients.size,
    });

    // Cleanup on disconnect
    req.on('close', () => {
      this._clients.delete(res);
      logger.info({
        event: 'telemetry_client_disconnected',
        clientCount: this._clients.size,
      });
    });
  }

  /**
   * Send an SSE event to a single client.
   * @param {import('http').ServerResponse} res
   * @param {string} eventType
   * @param {Object} data
   */
  _sendEvent(res, eventType, data) {
    try {
      res.write(`id: ${++this._eventId}\n`);
      res.write(`event: ${eventType}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch {
      // Client already disconnected — remove silently
      this._clients.delete(res);
    }
  }

  /**
   * Broadcast a metrics snapshot to all connected clients.
   */
  _broadcast() {
    if (this._clients.size === 0) return;
    if (!this._aggregator) return;

    const snapshot = this._aggregator.collect();

    for (const client of this._clients) {
      this._sendEvent(client, 'metrics', snapshot);
    }
  }

  /**
   * Start the periodic broadcast timer.
   */
  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this._broadcast(), this._intervalMs);
    if (this._timer.unref) this._timer.unref();

    logger.info({
      event: 'telemetry_streamer_started',
      intervalMs: this._intervalMs,
    });
  }

  /**
   * Stop the periodic broadcast and close all client connections.
   */
  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }

    // Close all SSE connections gracefully
    for (const client of this._clients) {
      try {
        this._sendEvent(client, 'shutdown', { message: 'Server shutting down' });
        client.end();
      } catch {
        // ignore
      }
    }
    this._clients.clear();

    logger.info({ event: 'telemetry_streamer_stopped' });
  }

  /**
   * Get the current number of connected clients.
   * @returns {number}
   */
  getClientCount() {
    return this._clients.size;
  }
}

module.exports = { TelemetryStreamer };
