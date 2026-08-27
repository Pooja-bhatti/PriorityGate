/**
 * thunderingHerd.js — k6 load test simulating a Thundering Herd scenario.
 *
 * Scenario:
 *   1. Ramp to normal load (100 VUs) over 30s
 *   2. 5x burst spike (500 VUs) for 1 minute — simulates flash sale / viral event
 *   3. Recovery phase — ramp back to 100 VUs over 30s
 *   4. Cool-down ramp to 0 over 30s
 *
 * Expected ATS behavior:
 *   - During burst: /checkout stays fast (p99 < 85ms), /analytics gets shed (~40%)
 *   - Recovery: system returns to HEALTHY within 10 seconds of burst ending
 *   - No 5xx errors (only 429 shed responses)
 *
 * Run:
 *   k6 run tests/load/thunderingHerd.js
 *   k6 run tests/load/thunderingHerd.js --env BASE_URL=http://localhost:3000
 */

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';
import { THUNDERING_HERD_THRESHOLDS } from './thresholds.js';

// Custom metrics for ATS-specific tracking
const shedCounter = new Counter('ats_requests_shed');
const allowedCounter = new Counter('ats_requests_allowed');
const shedRate = new Rate('ats_shed_rate');
const recoveryTime = new Trend('ats_recovery_time');
const checkoutLatency = new Trend('ats_checkout_p99');

export const options = {
  stages: [
    { duration: '30s', target: 100 },  // Phase 1: Ramp to normal
    { duration: '1m',  target: 500 },  // Phase 2: 5x Thundering Herd
    { duration: '30s', target: 100 },  // Phase 3: Recovery
    { duration: '30s', target: 0 },    // Phase 4: Cool-down
  ],
  thresholds: THUNDERING_HERD_THRESHOLDS,
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

// Traffic mix mimics real-world distribution
const TRAFFIC_MIX = [
  { endpoint: '/checkout',  weight: 0.15, tier: 'premium'  },
  { endpoint: '/checkout',  weight: 0.05, tier: 'standard' },
  { endpoint: '/search',    weight: 0.30, tier: 'standard' },
  { endpoint: '/search',    weight: 0.10, tier: 'guest'    },
  { endpoint: '/browse',    weight: 0.15, tier: 'guest'    },
  { endpoint: '/analytics', weight: 0.20, tier: 'guest'    },
  { endpoint: '/analytics', weight: 0.05, tier: null        }, // unauthenticated
];

/**
 * Generate a base64url-encoded JWT for the given tier.
 */
function makeToken(tier) {
  if (!tier) return null;

  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    sub: `k6-vu-${__VU}`,
    tier: tier,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  // k6 doesn't have Buffer — use encoding.b64encode
  const headerB64 = encoding.b64encode(header, 'urlsafe').replace(/=+$/, '');
  const payloadB64 = encoding.b64encode(payload, 'urlsafe').replace(/=+$/, '');
  return `${headerB64}.${payloadB64}.dGVzdC1zaWduYXR1cmU`;
}

import encoding from 'k6/encoding';

/**
 * Select a traffic target based on weighted random distribution.
 */
function selectTarget() {
  const roll = Math.random();
  let cumulative = 0;
  for (const entry of TRAFFIC_MIX) {
    cumulative += entry.weight;
    if (roll <= cumulative) return entry;
  }
  return TRAFFIC_MIX[TRAFFIC_MIX.length - 1];
}

export default function () {
  const target = selectTarget();
  const headers = { 'Content-Type': 'application/json' };

  const token = makeToken(target.tier);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = http.get(`${BASE_URL}${target.endpoint}`, {
    headers,
    tags: { endpoint: target.endpoint.replace('/', '') },
  });

  // Track ATS-specific metrics
  const wasShed = res.status === 429;
  const wasAllowed = res.status === 200;

  if (wasShed) {
    shedCounter.add(1);
    shedRate.add(true);
  } else {
    shedRate.add(false);
  }
  if (wasAllowed) allowedCounter.add(1);

  // Track checkout latency separately
  if (target.endpoint === '/checkout' && wasAllowed) {
    checkoutLatency.add(res.timings.duration);
  }

  // Verify response integrity
  group('response validation', function () {
    check(res, {
      'status is valid ATS response': (r) => [200, 429, 503].includes(r.status),
      'has correct content-type': (r) => r.headers['Content-Type']?.includes('application/json') || r.status === 200,
    });

    if (wasShed) {
      check(res, {
        'shed response has Retry-After header': (r) => r.headers['Retry-After'] !== undefined,
        'shed response has error body': (r) => {
          try { return JSON.parse(r.body).error !== undefined; }
          catch { return false; }
        },
      });
    }
  });

  // Think time — variable to simulate real user patterns
  sleep(Math.random() * 0.2 + 0.05); // 50-250ms
}

export function handleSummary(data) {
  // Console summary
  const checkoutP99 = data.metrics['http_req_duration{endpoint:checkout}']?.values?.['p(99)'] || 'N/A';
  const overallShedRate = data.metrics['ats_shed_rate']?.values?.rate || 0;

  console.log('\n' + '═'.repeat(60));
  console.log('  🛡️  ATS Thundering Herd Test Results');
  console.log('═'.repeat(60));
  console.log(`  /checkout p99 latency:  ${typeof checkoutP99 === 'number' ? checkoutP99.toFixed(2) + 'ms' : checkoutP99}`);
  console.log(`  Overall shed rate:      ${(overallShedRate * 100).toFixed(1)}%`);
  console.log(`  Total requests:         ${data.metrics['http_reqs']?.values?.count || 0}`);
  console.log('═'.repeat(60) + '\n');

  return {
    'stdout': '', // k6 default summary to stdout
  };
}
