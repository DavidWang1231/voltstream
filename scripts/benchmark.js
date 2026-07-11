import { mkdtempSync, rmSync } from 'node:fs';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  EmbeddedMqttBroker, MqttFleetPublisher, MqttTelemetrySubscriber,
} from '../src/mqtt-transport.js';
import { PersistentTelemetryStore } from '../src/persistent-store.js';
import { MotorFleetSimulator } from '../src/simulator.js';

const options = parseArgs(process.argv.slice(2));
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'voltstream-benchmark-'));
const store = new PersistentTelemetryStore({
  dbPath: join(temporaryDirectory, 'benchmark.db'),
  persistIntervalMs: options.persistIntervalMs,
  retentionHours: 1,
});
const broker = await new EmbeddedMqttBroker({ port: 0 }).start();
const latencies = [];
let received = 0;
let firstReceivedAt = null;
let lastReceivedAt = null;

const subscriber = new MqttTelemetrySubscriber({
  url: broker.url,
  clientId: 'voltstream-benchmark-backend',
  onSample: (sample, latencyMs) => {
    const now = performance.now();
    if (firstReceivedAt === null) firstReceivedAt = now;
    lastReceivedAt = now;
    latencies.push(latencyMs);
    received += 1;
    store.addSample(sample);
  },
});
const publishers = Array.from({ length: options.publishers }, (_, index) => new MqttFleetPublisher({
  url: broker.url, clientId: `voltstream-bench-pub-${index + 1}`,
}));

let sent = 0;
let startedAt;
let publishFinishedAt;
try {
  await subscriber.start();
  await Promise.all(publishers.map((publisher) => publisher.start()));
  const simulator = new MotorFleetSimulator({ count: options.devices });
  const templates = simulator.sampleAll();
  const deadline = performance.now() + options.durationSeconds * 1000;
  startedAt = performance.now();

  await Promise.all(publishers.map((publisher, publisherIndex) => runPublisher({
    publisher, publisherIndex, templates, deadline,
  })));
  publishFinishedAt = performance.now();

  const drainDeadline = performance.now() + options.drainTimeoutMs;
  while (received < sent && performance.now() < drainDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const completedAt = lastReceivedAt ?? performance.now();
  const elapsedSeconds = Math.max(0.001, (completedAt - startedAt) / 1000);
  const publishSeconds = Math.max(0.001, (publishFinishedAt - startedAt) / 1000);
  const sortedLatencies = [...latencies].sort((a, b) => a - b);
  const database = store.stats();
  const memory = process.memoryUsage();
  const report = {
    benchmark: 'VoltStream MQTT full-pipeline benchmark',
    generatedAt: new Date().toISOString(),
    config: options,
    result: {
      sent, received, rejected: subscriber.stats().rejected,
      deliveryPercent: round(sent ? received / sent * 100 : 0, 4),
      publishRateMessagesPerSecond: round(sent / publishSeconds),
      processedRateMessagesPerSecond: round(received / elapsedSeconds),
      endToEndLatencyMs: {
        min: percentile(sortedLatencies, 0), p50: percentile(sortedLatencies, 0.5),
        p95: percentile(sortedLatencies, 0.95), p99: percentile(sortedLatencies, 0.99),
        max: percentile(sortedLatencies, 1),
      },
      uniqueDevices: store.listDevices().length,
      persistedTelemetryRows: database.telemetryRows,
      brokerMessages: broker.stats().messagesReceived,
      elapsedSeconds: round(elapsedSeconds, 3),
    },
    process: {
      rssMiB: round(memory.rss / 1024 / 1024),
      heapUsedMiB: round(memory.heapUsed / 1024 / 1024),
    },
    system: {
      node: process.version, platform: `${platform()} ${release()}`,
      architecture: process.arch, logicalCpus: availableParallelism(),
      cpuModel: cpus()[0]?.model ?? 'unknown', totalMemoryGiB: round(totalmem() / 1024 / 1024 / 1024),
    },
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await Promise.all(publishers.map((publisher) => publisher.stop()));
  await subscriber.stop();
  await broker.stop();
  store.close();
  rmSync(temporaryDirectory, { recursive: true, force: true });
}

async function runPublisher({ publisher, publisherIndex, templates, deadline }) {
  let cursor = publisherIndex;
  while (performance.now() < deadline) {
    const timestamp = new Date().toISOString();
    const batch = Array.from({ length: options.batchSize }, () => {
      const template = templates[cursor % templates.length];
      cursor += options.publishers;
      return { ...template, timestamp };
    });
    await publisher.publishBatch(batch);
    sent += batch.length;
  }
}

function parseArgs(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    if (args[index]?.startsWith('--')) values.set(args[index].slice(2), args[index + 1]);
  }
  return {
    devices: boundedInteger(values.get('devices'), 500, 1, 5000),
    publishers: boundedInteger(values.get('publishers'), 4, 1, 32),
    batchSize: boundedInteger(values.get('batch-size'), 50, 1, 1000),
    durationSeconds: boundedNumber(values.get('duration'), 5, 0.2, 120),
    drainTimeoutMs: boundedInteger(values.get('drain-timeout'), 10000, 100, 60000),
    persistIntervalMs: boundedInteger(values.get('persist-interval'), 5000, 1000, 60000),
    qos: 1,
  };
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function percentile(sortedValues, quantile) {
  if (!sortedValues.length) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(sortedValues.length * quantile) - 1));
  return round(sortedValues[index]);
}

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}
