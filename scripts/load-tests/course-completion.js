import { check, sleep } from 'k6';
import http from 'k6/http';
import { Rate, Trend, Counter } from 'k6/metrics';

// Custom metrics for course completion and Stellar throughput validation
const completionErrorRate = new Rate('course_completion_error_rate');
const completionDuration = new Trend('course_completion_duration', true);
const stellarQueueDepth = new Trend('stellar_tx_queue_depth');
const stellarQueueMax = new Counter('stellar_tx_queue_max');
const queuedResponses = new Counter('course_completion_queued');

// Thresholds:
// - <1% error rate (acceptance criterion)
// - 95th percentile response time under 2s
// - Stellar transaction queue depth must stay bounded (graceful queueing)
export const options = {
  vus: 50,
  duration: '30s',
  thresholds: {
    // Acceptance criterion: <1% error rate across all requests
    course_completion_error_rate: ['rate<0.01'],
    // At least 50 simultaneous completions per second must be handled
    http_reqs: ['rate>=50'],
    // Response latency budget
    course_completion_duration: ['p(95)<2000'],
    // Stellar queue depth should remain bounded; excess requests queue gracefully
    stellar_tx_queue_depth: ['p(95)<100', 'max<500'],
    // No HTTP failures
    http_req_failed: ['rate<0.01'],
  },
};

const API_URL = __ENV.API_URL || 'http://localhost:3000';
const TEST_COURSE_ID = __ENV.TEST_COURSE_ID || 'load-test-course';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || 'test-api-key';

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${AUTH_TOKEN}`,
  };
}

// Fetch the current Stellar transaction queue depth from the API.
// Returns null if the endpoint is unavailable so the test can continue.
function fetchStellarQueueDepth() {
  const res = http.get(`${API_URL}/api/v1/stellar/queue/status`, {
    headers: authHeaders(),
    tags: { name: 'stellar_queue_status' },
  });

  if (res.status !== 200) {
    return null;
  }

  try {
    const body = res.json();
    // Support a few common response shapes for queue depth
    if (typeof body.queueDepth === 'number') return body.queueDepth;
    if (typeof body.pending === 'number') return body.pending;
    if (body.data && typeof body.data.queueDepth === 'number') return body.data.queueDepth;
    if (body.data && typeof body.data.pending === 'number') return body.data.pending;
    return null;
  } catch (e) {
    return null;
  }
}

function recordStellarQueueDepth() {
  const depth = fetchStellarQueueDepth();
  if (depth !== null) {
    stellarQueueDepth.add(depth);
    stellarQueueMax.add(depth);
    check(depth, {
      'stellar queue depth is bounded': (d) => d < 500,
    });
  }
}

export default function () {
  const payload = JSON.stringify({
    courseId: TEST_COURSE_ID,
    progress: 100,
  });

  const res = http.post(`${API_URL}/api/v1/progress`, payload, {
    headers: authHeaders(),
    tags: { name: 'course_completion' },
  });

  completionDuration.add(res.timings.duration);

  const ok = check(res, {
    'status is 200 or 202': (r) => [200, 202].includes(r.status),
  });

  completionErrorRate.add(!ok);

  // 202 Accepted indicates the request was queued for eventual Stellar processing
  if (res.status === 202) {
    queuedResponses.add(1);
  }

  // Sample the Stellar transaction queue depth during the test
  recordStellarQueueDepth();

  // Small think time to avoid hammering the endpoint beyond the target rate
  sleep(0.1);
}

export function handleSummary(data) {
  const metrics = data.metrics || {};
  const errorRate = metrics.course_completion_error_rate
    ? metrics.course_completion_error_rate.values.rate
    : null;
  const queueP95 = metrics.stellar_tx_queue_depth
    ? metrics.stellar_tx_queue_depth.values['p(95)']
    : null;
  const queueMax = metrics.stellar_tx_queue_depth
    ? metrics.stellar_tx_queue_depth.values.max
    : null;

  const summary = {
    scenario: 'course-completion',
    vus: options.vus,
    duration: options.duration,
    errorRate,
    stellarQueueDepthP95: queueP95,
    stellarQueueDepthMax: queueMax,
    queuedResponses: metrics.course_completion_queued
      ? metrics.course_completion_queued.values.count
      : 0,
    thresholdsPassed: Object.values(metrics).every(
      (m) => !m.thresholds || Object.values(m.thresholds).every((t) => t.ok)
    ),
  };

  return {
    stdout: `\nCourse completion load test summary:\n${JSON.stringify(summary, null, 2)}\n`,
    'scripts/load-tests/results/course-completion-summary.json': JSON.stringify(summary, null, 2),
  };
}