import { performance } from 'node:perf_hooks';

export class MetricsCollector {
  constructor({ now = () => performance.now(), windowSize = 300 } = {}) {
    this.now = now;
    this.startedAt = this.now();
    this.windowSize = windowSize;
    this.samplesProcessed = 0;
    this.batchesProcessed = 0;
    this.durations = [];
    this.recentBatches = [];
  }

  recordBatch(sampleCount, durationMs) {
    const at = this.now();
    this.samplesProcessed += sampleCount;
    this.batchesProcessed += 1;
    this.durations.push(durationMs);
    if (this.durations.length > this.windowSize) this.durations.shift();
    this.recentBatches.push({ at, sampleCount });
    const cutoff = at - 60_000;
    this.recentBatches = this.recentBatches.filter((item) => item.at >= cutoff);
  }

  snapshot(extra = {}) {
    const now = this.now();
    const durations = [...this.durations].sort((a, b) => a - b);
    const first = this.recentBatches[0]?.at ?? now;
    const elapsedSeconds = Math.max(1, (now - first) / 1000);
    const recentSamples = this.recentBatches.reduce((sum, item) => sum + item.sampleCount, 0);
    return {
      uptimeSeconds: Math.round((now - this.startedAt) / 1000),
      samplesProcessed: this.samplesProcessed,
      batchesProcessed: this.batchesProcessed,
      sampleRate: round(recentSamples / elapsedSeconds),
      batchLatencyMs: {
        p50: percentile(durations, 0.5), p95: percentile(durations, 0.95), p99: percentile(durations, 0.99),
      },
      ...extra,
    };
  }
}

function percentile(values, quantile) {
  if (!values.length) return 0;
  const index = Math.min(values.length - 1, Math.ceil(values.length * quantile) - 1);
  return round(values[index]);
}

function round(value) {
  return Number(value.toFixed(2));
}
