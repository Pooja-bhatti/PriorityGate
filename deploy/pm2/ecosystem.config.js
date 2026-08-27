/**
 * PM2 Ecosystem Configuration for Adaptive Traffic Sentinel.
 *
 * Usage:
 *   pm2 start deploy/pm2/ecosystem.config.js
 *   pm2 start deploy/pm2/ecosystem.config.js --env production
 *   pm2 scale ats 4    # Scale to 4 instances (tests cluster sync)
 *
 * PM2 manages process lifecycle, restarts on crash, and provides
 * built-in clustering via Node.js cluster module.
 */

module.exports = {
  apps: [
    {
      name: 'ats',
      script: 'src/index.js',
      cwd: '../../',

      // Cluster mode — one instance per CPU core
      instances: 'max',
      exec_mode: 'cluster',

      // Restart policy
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 1000,

      // Memory limit — restart if exceeded (leak protection)
      max_memory_restart: '512M',

      // Logging
      log_date_format: 'YYYY-MM-DD HH:mm:ss.SSS',
      error_file: 'logs/ats-error.log',
      out_file: 'logs/ats-out.log',
      merge_logs: true,

      // Graceful shutdown
      kill_timeout: 5000,
      listen_timeout: 10000,

      // Watch mode (development only)
      watch: false,
      ignore_watch: ['node_modules', 'logs', 'tests', 'dashboard'],

      // Environment variables
      env: {
        NODE_ENV: 'development',
        ATS_PORT: 3000,
        ATS_LOG_LEVEL: 'debug',
      },
      env_production: {
        NODE_ENV: 'production',
        ATS_PORT: 3000,
        ATS_LOG_LEVEL: 'info',
        ATS_SHED_THRESHOLD: 0.3,
        ATS_DEGRADED_LATENCY: 100,
        ATS_CRITICAL_LATENCY: 200,
      },
    },
  ],
};
