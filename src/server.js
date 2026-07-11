import { createServer } from 'node:http';
import { createApp } from './app.js';
import { EventHub } from './event-hub.js';
import { MetricsCollector } from './metrics.js';
import { PersistentTelemetryStore } from './persistent-store.js';
import { MotorFleetSimulator } from './simulator.js';
import { performance } from 'node:perf_hooks';

const port = Number(process.env.PORT) || 3000;
const deviceCount = Math.max(1, Math.min(Number(process.env.DEVICE_COUNT) || 50, 1000));
const intervalMs = Math.max(250, Number(process.env.SAMPLE_INTERVAL_MS) || 1000);
const dbPath = process.env.DB_PATH || 'data/voltstream.db';
const persistIntervalMs = Math.max(1000, Number(process.env.PERSIST_INTERVAL_MS) || 5000);
const retentionHours = Math.max(1, Number(process.env.RETENTION_HOURS) || 24);
const store = new PersistentTelemetryStore({ dbPath, persistIntervalMs, retentionHours });
const simulator = new MotorFleetSimulator({ count: deviceCount });
const hub = new EventHub();
const metrics = new MetricsCollector();

function tick() {
  const startedAt = performance.now();
  const samples = simulator.sampleAll();
  samples.forEach((sample) => store.addSample(sample));
  store.sweepOffline();
  metrics.recordBatch(samples.length, performance.now() - startedAt);
  const database = store.stats();
  hub.publish('telemetry', {
    timestamp: new Date().toISOString(), devices: store.listDevices(),
    metrics: metrics.snapshot({ streamClients: hub.size, ...database }),
  });
}

tick();
const timer = setInterval(tick, intervalMs);
timer.unref();

const server = createServer(createApp({ store, simulator, hub, metrics }));
server.listen(port, () => {
  console.log(`VoltStream running at http://localhost:${port}`);
  console.log(`Simulating ${deviceCount} motors every ${intervalMs} ms`);
  console.log(`Persisting snapshots to ${dbPath} every ${persistIntervalMs} ms`);
});

function shutdown(signal) {
  console.log(`\n${signal} received; shutting down.`);
  clearInterval(timer);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
