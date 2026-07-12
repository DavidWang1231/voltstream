import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { setImmediate as waitForImmediate } from 'node:timers/promises';
import { createApp } from './app.js';
import { EventHub } from './event-hub.js';
import { MetricsCollector } from './metrics.js';
import {
  DEFAULT_TOPIC_PREFIX, EmbeddedMqttBroker, MqttFleetPublisher, MqttTelemetrySubscriber,
} from './mqtt-transport.js';
import { PersistentTelemetryStore } from './persistent-store.js';
import { MotorFleetSimulator } from './simulator.js';

const config = {
  port: Number(process.env.PORT) || 3000,
  deviceCount: Math.max(1, Math.min(Number(process.env.DEVICE_COUNT) || 50, 1000)),
  simulatorEnabled: process.env.SIMULATOR_ENABLED !== 'false',
  intervalMs: Math.max(250, Number(process.env.SAMPLE_INTERVAL_MS) || 1000),
  dbPath: process.env.DB_PATH || 'data/voltstream.db',
  persistIntervalMs: Math.max(1000, Number(process.env.PERSIST_INTERVAL_MS) || 5000),
  retentionHours: Math.max(1, Number(process.env.RETENTION_HOURS) || 24),
  transportMode: process.env.TRANSPORT_MODE === 'direct' ? 'direct' : 'mqtt',
  mqttHost: process.env.MQTT_HOST || '127.0.0.1',
  mqttPort: Number(process.env.MQTT_PORT) || (process.env.MQTT_TLS_CERT ? 8883 : 1883),
  mqttUrl: process.env.MQTT_URL || null,
  mqttUsername: process.env.MQTT_USERNAME || null,
  mqttPassword: process.env.MQTT_PASSWORD || null,
  mqttTlsKeyPath: process.env.MQTT_TLS_KEY || null,
  mqttTlsCertPath: process.env.MQTT_TLS_CERT || null,
  mqttTlsCaPath: process.env.MQTT_TLS_CA || null,
  mqttTlsServername: process.env.MQTT_TLS_SERVERNAME || null,
  apiToken: process.env.API_TOKEN || null,
  topicPrefix: process.env.MQTT_TOPIC_PREFIX || DEFAULT_TOPIC_PREFIX,
};

async function main() {
  if (config.apiToken && config.apiToken.length < 16) {
    throw new Error('API_TOKEN must be at least 16 characters');
  }
  const mqttTls = loadMqttTls(config);
  const store = new PersistentTelemetryStore({
    dbPath: config.dbPath, persistIntervalMs: config.persistIntervalMs,
    retentionHours: config.retentionHours,
  });
  const simulator = new MotorFleetSimulator({ count: config.deviceCount });
  const hub = new EventHub();
  const metrics = new MetricsCollector();
  let broker = null;
  let subscriber = null;
  let publisher = null;
  let mqttUrl = null;

  if (config.transportMode === 'mqtt') {
    const useEmbeddedBroker = !config.mqttUrl;
    if (useEmbeddedBroker) {
      broker = await new EmbeddedMqttBroker({
        host: config.mqttHost, port: config.mqttPort,
        username: config.mqttUsername, password: config.mqttPassword,
        tls: mqttTls.server,
      }).start();
      mqttUrl = broker.url;
    } else {
      mqttUrl = config.mqttUrl;
    }
    subscriber = await new MqttTelemetrySubscriber({
      url: mqttUrl, topicPrefix: config.topicPrefix,
      username: config.mqttUsername, password: config.mqttPassword,
      ca: mqttTls.ca, servername: config.mqttTlsServername,
      onSample: (sample, endToEndLatencyMs) => {
        store.addSample(sample);
        metrics.recordBatch(1, Math.max(0, endToEndLatencyMs));
      },
    }).start();
    if (config.simulatorEnabled) {
      publisher = await new MqttFleetPublisher({
        url: mqttUrl, topicPrefix: config.topicPrefix,
        username: config.mqttUsername, password: config.mqttPassword,
        ca: mqttTls.ca, servername: config.mqttTlsServername,
      }).start();
    }
  }

  const getSystemStats = () => ({
    transportMode: config.transportMode,
    mqtt: config.transportMode === 'mqtt' ? {
      url: safeBrokerUrl(mqttUrl), topicPrefix: config.topicPrefix,
      authentication: { enabled: mqttAuthenticationEnabled(mqttUrl, config.mqttUsername) },
      encryption: { tls: mqttUrl?.startsWith('mqtts:') ?? false },
      broker: broker?.stats() ?? { embedded: false },
      subscriber: subscriber?.stats(),
      publisher: publisher?.stats() ?? { connected: null, published: 0, external: true },
    } : null,
    api: { writeProtectionEnabled: Boolean(config.apiToken) },
    simulation: { enabled: config.simulatorEnabled },
  });

  let tickRunning = false;
  async function tick() {
    if (tickRunning) return;
    tickRunning = true;
    try {
      if (config.simulatorEnabled) {
        const samples = simulator.sampleAll();
        if (config.transportMode === 'mqtt') {
          await publisher.publishBatch(samples);
          await waitForImmediate();
        } else {
          const startedAt = performance.now();
          samples.forEach((sample) => store.addSample(sample));
          metrics.recordBatch(samples.length, performance.now() - startedAt);
        }
      }
      store.sweepOffline();
      const database = store.stats();
      hub.publish('telemetry', {
        timestamp: new Date().toISOString(), devices: store.listDevices(),
        metrics: metrics.snapshot({ streamClients: hub.size, ...database, ...getSystemStats() }),
      });
    } catch (error) {
      console.error(`Telemetry tick failed: ${error.message}`);
    } finally {
      tickRunning = false;
    }
  }

  await tick();
  const timer = setInterval(() => void tick(), config.intervalMs);
  timer.unref();

  const server = createServer(createApp({
    store, simulator, hub, metrics, getSystemStats, apiToken: config.apiToken,
  }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, () => {
      server.off('error', reject);
      resolve();
    });
  });

  console.log(`VoltStream running at http://localhost:${config.port}`);
  console.log(config.simulatorEnabled
    ? `Simulating ${config.deviceCount} motors every ${config.intervalMs} ms`
    : 'Built-in simulator disabled; waiting for external MQTT publishers');
  console.log(`Transport: ${config.transportMode}${mqttUrl ? ` (${safeBrokerUrl(mqttUrl)})` : ''}`);
  if (config.transportMode === 'mqtt') {
    console.log(`MQTT authentication: ${mqttAuthenticationEnabled(mqttUrl, config.mqttUsername) ? 'username/password enabled' : 'disabled (local development)'}`);
    console.log(`MQTT encryption: ${mqttUrl.startsWith('mqtts:') ? 'TLS enabled' : 'disabled (local development)'}`);
  }
  console.log(`API write protection: ${config.apiToken ? 'bearer token enabled' : 'disabled (local development)'}`);
  console.log(`Persisting snapshots to ${config.dbPath} every ${config.persistIntervalMs} ms`);

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received; shutting down.`);
    clearInterval(timer);
    await new Promise((resolve) => server.close(resolve));
    await publisher?.stop();
    await subscriber?.stop();
    await broker?.stop();
    store.close();
  }

  process.on('SIGINT', () => void shutdown('SIGINT').then(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown('SIGTERM').then(() => process.exit(0)));
}

function safeBrokerUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  url.username = '';
  url.password = '';
  return url.toString().replace(/\/$/, '');
}

function mqttAuthenticationEnabled(value, configuredUsername) {
  if (configuredUsername) return true;
  try {
    return Boolean(new URL(value).username);
  } catch {
    return false;
  }
}

function loadMqttTls({ mqttTlsKeyPath, mqttTlsCertPath, mqttTlsCaPath, mqttUrl }) {
  if (Boolean(mqttTlsKeyPath) !== Boolean(mqttTlsCertPath)) {
    throw new Error('MQTT_TLS_KEY and MQTT_TLS_CERT must be configured together');
  }
  if (mqttUrl?.startsWith('mqtts:') && !mqttTlsCaPath) {
    return { server: null, ca: null };
  }
  if (!mqttTlsCertPath) {
    return { server: null, ca: mqttTlsCaPath ? readFileSync(mqttTlsCaPath) : null };
  }
  const cert = readFileSync(mqttTlsCertPath);
  return {
    server: { key: readFileSync(mqttTlsKeyPath), cert },
    ca: readFileSync(mqttTlsCaPath || mqttTlsCertPath),
  };
}

main().catch((error) => {
  console.error(`VoltStream failed to start: ${error.stack ?? error.message}`);
  process.exit(1);
});
