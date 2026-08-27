/**
 * thresholds.js — k6 threshold definitions for ATS load tests.
 *
 * Thresholds define the pass/fail criteria for each load test scenario.
 * If any threshold is violated, the k6 run exits with a non-zero code,
 * making it suitable for CI/CD gating.
 */

export const BASE_THRESHOLDS = {
  // Overall error rate must stay below 1%
  http_req_failed: ['rate<0.01'],

  // p99 latency for revenue-critical endpoints
  'http_req_duration{endpoint:checkout}': ['p(99)<100'],
  'http_req_duration{endpoint:payment}': ['p(99)<100'],

  // p99 latency for search should stay under 200ms
  'http_req_duration{endpoint:search}': ['p(99)<200'],

  // Overall p95 latency under 150ms
  http_req_duration: ['p(95)<150'],
};

export const THUNDERING_HERD_THRESHOLDS = {
  ...BASE_THRESHOLDS,

  // During thundering herd, we allow higher error rate (shed responses = 429)
  http_req_failed: ['rate<0.05'],

  // But critical endpoints MUST stay fast
  'http_req_duration{endpoint:checkout}': ['p(99)<85'],

  // Shed rate should be reasonable (not shedding everything)
  'ats_shed_rate': ['value<0.60'],

  // Recovery time after burst
  'ats_recovery_time': ['value<10000'], // <10 seconds
};

export const SUSTAINED_THRESHOLDS = {
  ...BASE_THRESHOLDS,

  // Under sustained load, p99 tolerance is slightly relaxed
  'http_req_duration{endpoint:checkout}': ['p(99)<120'],

  // But error rate must remain very low
  http_req_failed: ['rate<0.005'],
};
