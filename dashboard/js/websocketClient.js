'use strict';

/**
 * websocketClient.js — SSE (Server-Sent Events) client for the ATS dashboard.
 *
 * Connects to the /admin/stream SSE endpoint and dispatches incoming
 * metrics snapshots to the chart, state renderer, and audit table modules.
 *
 * Falls back to polling /admin/metrics if SSE is unavailable.
 */

const ATS_CLIENT = (() => {
  const DEFAULT_BASE_URL = window.location.origin || 'http://localhost:3000';
  const POLL_INTERVAL = 1000; // ms
  const RECONNECT_DELAY = 3000; // ms

  let baseUrl = DEFAULT_BASE_URL;
  let eventSource = null;
  let pollTimer = null;
  let connected = false;
  let apiKey = '';

  /** DOM elements */
  let connDot = null;
  let connLabel = null;

  /**
   * Initialize the client and all dashboard modules.
   * @param {Object} opts
   * @param {string} [opts.baseUrl] — Server base URL
   * @param {string} [opts.apiKey] — X-Admin-Key for authenticated endpoints
   */
  function init(opts = {}) {
    baseUrl = opts.baseUrl || DEFAULT_BASE_URL;
    apiKey = opts.apiKey || '';

    connDot = document.getElementById('connection-dot');
    connLabel = document.getElementById('connection-label');

    // Initialize sub-modules
    ATS_CHARTS.init(
      document.getElementById('latency-canvas'),
      document.getElementById('admission-canvas')
    );
    ATS_STATE.init();
    ATS_AUDIT.init();

    // Try SSE first, fall back to polling
    connectSSE();
  }

  /**
   * Connect via Server-Sent Events.
   */
  function connectSSE() {
    const streamUrl = baseUrl + '/admin/stream';

    try {
      eventSource = new EventSource(streamUrl);

      eventSource.addEventListener('connected', (e) => {
        setConnected(true);
        console.log('[ATS] SSE connected:', JSON.parse(e.data));
      });

      eventSource.addEventListener('metrics', (e) => {
        try {
          const snapshot = JSON.parse(e.data);
          handleSnapshot(snapshot);
        } catch (err) {
          console.warn('[ATS] Failed to parse metrics:', err);
        }
      });

      eventSource.addEventListener('shutdown', () => {
        console.log('[ATS] Server shutting down');
        setConnected(false);
      });

      eventSource.onerror = () => {
        // SSE failed — fall back to polling
        console.warn('[ATS] SSE connection failed, falling back to polling');
        eventSource.close();
        eventSource = null;
        setConnected(false);
        startPolling();
      };
    } catch {
      // EventSource not supported or URL invalid
      console.warn('[ATS] SSE not available, using polling');
      startPolling();
    }
  }

  /**
   * Fallback: poll /admin/metrics at POLL_INTERVAL.
   */
  function startPolling() {
    if (pollTimer) return;

    async function poll() {
      try {
        const headers = {};
        if (apiKey) headers['X-Admin-Key'] = apiKey;

        const res = await fetch(baseUrl + '/admin/metrics', { headers });
        if (res.ok) {
          const data = await res.json();
          // Wrap in snapshot format if needed
          const snapshot = data.health ? data : { health: data.health, admission: data.admission, policy: data.policy };
          handleSnapshot(snapshot);
          setConnected(true);
        } else {
          setConnected(false);
        }
      } catch {
        setConnected(false);
      }
    }

    poll(); // Initial fetch
    pollTimer = setInterval(poll, POLL_INTERVAL);
  }

  /**
   * Stop polling.
   */
  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /**
   * Handle an incoming metrics snapshot — dispatch to all modules.
   */
  function handleSnapshot(snapshot) {
    ATS_CHARTS.pushData(snapshot);
    ATS_CHARTS.render();
    ATS_STATE.update(snapshot);
    ATS_AUDIT.update(snapshot);
  }

  /**
   * Update the connection status indicator.
   */
  function setConnected(isConnected) {
    connected = isConnected;
    if (connDot) {
      connDot.className = isConnected ? 'connection-dot' : 'connection-dot disconnected';
    }
    if (connLabel) {
      connLabel.textContent = isConnected ? 'Connected' : 'Disconnected';
    }
  }

  /**
   * Disconnect and clean up.
   */
  function disconnect() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    stopPolling();
    setConnected(false);
  }

  // Auto-initialize when DOM is ready
  document.addEventListener('DOMContentLoaded', () => {
    // Read config from URL params
    const params = new URLSearchParams(window.location.search);
    init({
      baseUrl: params.get('url') || DEFAULT_BASE_URL,
      apiKey: params.get('key') || '',
    });
  });

  return { init, disconnect };
})();
