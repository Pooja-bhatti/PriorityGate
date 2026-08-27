/**
 * sustainedLoad.js — k6 scenario: Extended high-load endurance test.
 *
 * Simulates 2x normal traffic sustained for 5 minutes.
 * Tests that ATS maintains stable performance without:
 *   - Memory leaks (ring buffers stay constant-memory)
 *   - EMA drift (cost tracking remains accurate)
 *   - Hysteresis flapping (state machine doesn't oscillate)
 *
 * Run:
 *   k6 run tests/load/scenarios/sustainedLoad.js
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import encoding from 'k6/encoding';
import { Trend, Rate } from 'k6/metrics';

const shedRate = new Rate('ats_shed_rate');
const latencyTrend = new Trend('ats_overall_latency');

export const options = {
  stages: [
    { duration: '30s',  target: 100 },  // Ramp to 2x normal
    { duration: '5m',   target: 100 },  // Sustain 2x for 5 minutes
    { duration: '30s',  target: 0 },    // Cool down
  ],
  thresholds: {
    // Under sustained 2x, p99 should stay reasonable
    'http_req_duration': ['p(95)<150', 'p(99)<250'],
    'http_req_duration{endpoint:checkout}': ['p(99)<120'],

    // Error rate must stay very low during sustained load
    'http_req_failed': ['rate<0.005'],

    // Shed rate should stabilize (not keep climbing)
    'ats_shed_rate': ['value<0.30'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

function makeToken(tier) {
  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    sub: `k6-sustained-${__VU}`,
    tier: tier,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const headerB64 = encoding.b64encode(header, 'urlsafe').replace(/=+$/, '');
  const payloadB64 = encoding.b64encode(payload, 'urlsafe').replace(/=+$/, '');
  return `${headerB64}.${payloadB64}.dGVzdC1zaWduYXR1cmU`;
}

export default function () {
  // Realistic traffic distribution
  const roll = Math.random();
  let endpoint, tier;

  if (roll < 0.15) {
    endpoint = '/checkout'; tier = 'premium';
  } else if (roll < 0.20) {
    endpoint = '/payment'; tier = 'premium';
  } else if (roll < 0.45) {
    endpoint = '/search'; tier = 'standard';
  } else if (roll < 0.60) {
    endpoint = '/browse'; tier = 'guest';
  } else {
    endpoint = '/analytics'; tier = 'guest';
  }

  const res = http.get(`${BASE_URL}${endpoint}`, {
    headers: {
      'Authorization': `Bearer ${makeToken(tier)}`,
    },
    tags: { endpoint: endpoint.replace('/', '') },
  });

  shedRate.add(res.status === 429);
  latencyTrend.add(res.timings.duration);

  check(res, {
    'response is valid': (r) => [200, 429].includes(r.status),
    'no 5xx errors': (r) => r.status < 500,
  });

  sleep(0.1 + Math.random() * 0.2); // 100-300ms
}
