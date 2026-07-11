import { createServer } from 'node:http';
import { createApp } from './app.js';
import { EventHub } from './event-hub.js';
import { MotorFleetSimulator } from './simulator.js';
import { TelemetryStore } from './store.js';

const port = Number(process.env.PORT) || 3000;
const deviceCount = Math.max(1, Math.min(Number(process.env.DEVICE_COUNT) || 50, 1000));
const intervalMs = Math.max(250, Number(process.env.SAMPLE_INTERVAL_MS) || 1000);
const store = new TelemetryStore();
const simulator = new MotorFleetSimulator({ count: deviceCount });
const hub = new EventHub();

function tick() {
  const updated = simulator.sampleAll().map((sample) => store.addSample(sample));
  hub.publish('telemetry', { timestamp: new Date().toISOString(), devices: updated });
}

tick();
const timer = setInterval(tick, intervalMs);
timer.unref();

const server = createServer(createApp({ store, simulator, hub }));
server.listen(port, () => {
  console.log(`VoltStream running at http://localhost:${port}`);
  console.log(`Simulating ${deviceCount} motors every ${intervalMs} ms`);
});

function shutdown(signal) {
  console.log(`\n${signal} received; shutting down.`);
  clearInterval(timer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
