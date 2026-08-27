'use strict';

/**
 * Default scoring weights.
 * Exported separately so they can be overridden by policy hot-reloads
 * without touching the scoring engine logic.
 *
 * Priority Score = (w1 * UserTier) + (w2 * TaskCriticality) - (w3 * EndpointCost_EMA)
 */
module.exports = Object.freeze({
  userTier: 0.5,
  taskCriticality: 0.3,
  endpointCost: 0.2,
});
