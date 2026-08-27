/**
 * spikeLoad.js — k6 scenario: 10x traffic spike.
 *
 * Simulates a sudden 10x spike (e.g., Hacker News / Reddit effect).
 * Unlike the thundering herd (gradual ramp), this spike hits instantly
 * to test how quickly ATS transitions from HEALTHY → DEGRADED → CRITICAL
 * and begins shedding low-priority traffic.
 *
 * Run:
 *   k6 run tests/load/scenarios/spikeLoad.js
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import encoding from 'k6/encoding';
import { Rate } from 'k6/metrics';

const shedRate = new Rate('ats_shed_rate');

export const options = {
  scenarios: {
    spike: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 50 },   // Normal baseline
        { duration: '5s',  target: 500 },  // INSTANT 10x spike
        { duration: '30s', target: 500 },  // Hold spike
        { duration: '10s', target: 50 },   // Drop back
        { duration: '20s', target: 50 },   // Recovery observation
        { duration: '10s', target: 0 },    // Cool down
      ],
    },
  },
  thresholds: {
    'http_req_duration{endpoint:checkout}': ['p(99)<100'],
    'http_req_failed': ['rate<0.05'],
    'ats_shed_rate': ['value<0.70'], // up to 70% shed rate acceptable during 10x spike
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

function makeToken(tier) {
  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    sub: `k6-spike-${__VU}`,
    tier: tier,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const headerB64 = encoding.b64encode(header, 'urlsafe').replace(/=+$/, '');
  const payloadB64 = encoding.b64encode(payload, 'urlsafe').replace(/=+$/, '');
  return `${headerB64}.${payloadB64}.dGVzdC1zaWduYXR1cmU`;
}

export default function () {
  // Heavy mix of low-priority traffic (simulates bot/scraper flood)
  const roll = Math.random();
  let endpoint, tier;

  if (roll < 0.10) {
    endpoint = '/checkout'; tier = 'premium';
  } else if (roll < 0.25) {
    endpoint = '/search'; tier = 'standard';
  } else if (roll < 0.50) {
    endpoint = '/analytics'; tier = 'guest';
  } else {
    endpoint = '/browse'; tier = 'guest';
  }

  const headers = { 'Authorization': `Bearer ${makeToken(tier)}` };

  // 10% of traffic is unauthenticated (bot-like)
  if (Math.random() < 0.10) {
    delete headers['Authorization'];
  }

  const res = http.get(`${BASE_URL}${endpoint}`, {
    headers,
    tags: { endpoint: endpoint.replace('/', '') },
  });

  shedRate.add(res.status === 429);

  check(res, {
    'response is valid': (r) => [200, 429, 503].includes(r.status),
  });

  sleep(0.05 + Math.random() * 0.1);
}
