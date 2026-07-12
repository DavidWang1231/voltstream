import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { MqttFleetPublisher } from '../src/mqtt-transport.js';
import { MotorFleetSimulator } from '../src/simulator.js';

const options = parseArgs(process.argv.slice(2));
const ca = options.caPath ? readFileSync(options.caPath) : null;
const before = await getJson(options.metricsUrl);
const publishers = Array.from({ length: options.publishers }, (_, index) => new MqttFleetPublisher({
  url: options.url, topicPrefix: options.topicPrefix,
  clientId: `voltstream-load-publisher-${index + 1}`,
  username: options.username, password: options.password, ca,
  servername: options.servername,
}));
const templates = new MotorFleetSimulator({ count: options.devices }).sampleAll();
let sent = 0;
const startedAt = performance.now();

try {
  await Promise.all(publishers.map((publisher) => publisher.start()));
  const deadline = performance.now() + options.durationSeconds * 1000;
  await Promise.all(publishers.map((publisher, publisherIndex) => runPublisher({
    publisher, publisherIndex, templates, deadline,
  })));
  const publishFinishedAt = performance.now();
  const drainDeadline = performance.now() + options.drainTimeoutMs;
  let after = await getJson(options.metricsUrl);
  while (processedDelta(before, after) < sent && performance.now() < drainDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    after = await getJson(options.metricsUrl);
  }

  const processed = processedDelta(before, after);
  const publishSeconds = Math.max(0.001, (publishFinishedAt - startedAt) / 1000);
  const report = {
    benchmark: 'VoltStream separated-process MQTT benchmark',
    generatedAt: new Date().toISOString(),
    senderProcessId: process.pid,
    config: {
      devices: options.devices, publishers: options.publishers,
      batchSize: options.batchSize, durationSeconds: options.durationSeconds,
      broker: redactUrl(options.url), metricsUrl: options.metricsUrl,
      tls: options.url.startsWith('mqtts:'), qos: 1,
    },
    result: {
      sent, processed,
      deliveryPercent: round(sent ? processed / sent * 100 : 0, 4),
      publishRateMessagesPerSecond: round(sent / publishSeconds),
      backendReportedSampleRate: after.sampleRate,
      backendLatencyMs: after.batchLatencyMs,
      persistedTelemetryRowsDelta: Math.max(0, (after.telemetryRows ?? 0) - (before.telemetryRows ?? 0)),
      backendUptimeSeconds: after.uptimeSeconds,
      mqttTls: after.mqtt?.encryption?.tls ?? false,
      mqttAuthenticated: after.mqtt?.authentication?.enabled ?? false,
    },
  };
  console.log(JSON.stringify(report, null, 2));
  if (processed < sent) process.exitCode = 1;
} finally {
  await Promise.all(publishers.map((publisher) => publisher.stop()));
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
    url: values.get('url') || process.env.MQTT_URL || 'mqtt://127.0.0.1:1883',
    metricsUrl: values.get('metrics-url') || 'http://127.0.0.1:3000/api/metrics',
    topicPrefix: values.get('topic-prefix') || process.env.MQTT_TOPIC_PREFIX || 'voltstream/v1',
    username: values.get('username') || process.env.MQTT_USERNAME || null,
    password: values.get('password') || process.env.MQTT_PASSWORD || null,
    caPath: values.get('ca') || process.env.MQTT_TLS_CA || null,
    servername: values.get('servername') || process.env.MQTT_TLS_SERVERNAME || null,
    devices: boundedInteger(values.get('devices'), 500, 1, 5000),
    publishers: boundedInteger(values.get('publishers'), 4, 1, 32),
    batchSize: boundedInteger(values.get('batch-size'), 50, 1, 1000),
    durationSeconds: boundedNumber(values.get('duration'), 5, 0.2, 120),
    drainTimeoutMs: boundedInteger(values.get('drain-timeout'), 10000, 100, 60000),
  };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Metrics request failed: ${response.status}`);
  return response.json();
}

function processedDelta(before, after) {
  return Math.max(0, (after.samplesProcessed ?? 0) - (before.samplesProcessed ?? 0));
}

function redactUrl(value) {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  return url.toString().replace(/\/$/, '');
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}
