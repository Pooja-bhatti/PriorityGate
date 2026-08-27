'use strict';

const pino = require('pino');

/**
 * Application-wide asynchronous logger using pino.
 *
 * In production, pino writes logs asynchronously using a worker thread
 * (pino.destination with sync: false) so that logging never blocks the
 * event loop — critical for a middleware that processes every request.
 *
 * In development, logs are pretty-printed to stdout synchronously.
 */

const isProduction = process.env.NODE_ENV === 'production';

const logger = pino({
  level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
  ...(isProduction
    ? {}
    : {
        transport: {
          target: 'pino/file',
          options: { destination: 1 }, // stdout
        },
      }),
}, isProduction
  ? pino.destination({ sync: false }) // async I/O in production
  : undefined
);

module.exports = logger;
