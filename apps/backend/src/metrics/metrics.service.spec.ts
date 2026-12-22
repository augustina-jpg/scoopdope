import { register } from 'prom-client';
import { MetricsService } from './metrics.service';

/**
 * #1542 — the Stellar alert rules rely on these series existing on
 * /metrics: stellar_rpc_latency_seconds (histogram), stellar_transactions_total,
 * stellar_transactions_failed_total and stellar_rpc_up.
 */
describe('MetricsService — Stellar instrumentation', () => {
  let service: MetricsService;

  beforeAll(() => {
    jest.useFakeTimers();
    service = new MetricsService();
  });

  afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    register.clear();
  });

  it('exposes the Stellar RPC latency histogram and timeout counter', () => {
    expect(register.getSingleMetric('stellar_rpc_latency_seconds')).toBeDefined();
    expect(register.getSingleMetric('stellar_rpc_timeouts_total')).toBeDefined();
  });

  it('exposes Stellar transaction outcome counters used by the failure-rate alert', () => {
    expect(register.getSingleMetric('stellar_transactions_total')).toBeDefined();
    expect(register.getSingleMetric('stellar_transactions_failed_total')).toBeDefined();
  });

  it('exposes the Stellar RPC reachability gauge used by the unreachable alert', () => {
    expect(register.getSingleMetric('stellar_rpc_up')).toBeDefined();
  });

  it('records transaction attempts, failures, latency and endpoint status', async () => {
    service.incrementStellarTransaction('issue_credential');
    service.incrementStellarTransactionFailure('issue_credential');
    service.observeStellarRpcLatency('record_progress', 'success', 0.42);
    service.setStellarRpcUp('soroban', true);

    const output = await register.metrics();

    expect(output).toContain('stellar_transactions_total{operation="issue_credential"}');
    expect(output).toContain('stellar_transactions_failed_total{operation="issue_credential"}');
    expect(output).toContain('stellar_rpc_up{endpoint="soroban"} 1');
    expect(output).toContain('stellar_rpc_latency_seconds_bucket{le="0.5",method="record_progress",status="success"}');
  });
});
