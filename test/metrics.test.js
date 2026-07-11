import assert from 'node:assert/strict';
import test from 'node:test';
import { MetricsCollector } from '../src/metrics.js';

test('reports throughput and latency percentiles', () => {
  let now = 0;
  const metrics = new MetricsCollector({ now: () => now });
  for (const duration of [1, 2, 3, 4, 10]) {
    now += 1000;
    metrics.recordBatch(50, duration);
  }
  const snapshot = metrics.snapshot({ streamClients: 2 });
  assert.equal(snapshot.samplesProcessed, 250);
  assert.equal(snapshot.batchLatencyMs.p50, 3);
  assert.equal(snapshot.batchLatencyMs.p95, 10);
  assert.equal(snapshot.sampleRate, 62.5);
  assert.equal(snapshot.streamClients, 2);
});
