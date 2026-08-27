/**
 * normalLoad.js — k6 scenario: Steady-state traffic pattern.
 *
 * Simulates normal production traffic at a constant rate.
 * All requests should pass through (0% shedding) and latency
 * should remain well within SLA thresholds.
 *
 * Run:
 *   k6 run tests/load/scenarios/normalLoad.js
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import encoding from 'k6/encoding';
import { BASE_THRESHOLDS } from '../thresholds.js';

export const options = {
  stages: [
    { duration: '15s', target: 50 },   // Ramp up
    { duration: '2m',  target: 50 },   // Steady state
    { duration: '15s', target: 0 },    // Ramp down
  ],
  thresholds: {
    ...BASE_THRESHOLDS,
    // Under normal load, zero requests should be shed
    http_req_failed: ['rate<0.001'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

function makeToken(tier) {
  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    sub: `k6-normal-${__VU}`,
    tier: tier,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const headerB64 = encoding.b64encode(header, 'urlsafe').replace(/=+$/, '');
  const payloadB64 = encoding.b64encode(payload, 'urlsafe').replace(/=+$/, '');
  return `${headerB64}.${payloadB64}.dGVzdC1zaWduYXR1cmU`;
}

export default function () {
  const endpoints = ['/checkout', '/search', '/search', '/browse', '/analytics'];
  const tiers = ['premium', 'standard', 'standard', 'guest', 'guest'];
  const idx = Math.floor(Math.random() * endpoints.length);

  const res = http.get(`${BASE_URL}${endpoints[idx]}`, {
    headers: {
      'Authorization': `Bearer ${makeToken(tiers[idx])}`,
    },
    tags: { endpoint: endpoints[idx].replace('/', '') },
  });

  check(res, {
    'status is 200': (r) => r.status === 200,
  });

  sleep(0.2 + Math.random() * 0.3); // 200-500ms think time
}
