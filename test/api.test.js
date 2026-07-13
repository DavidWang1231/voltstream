import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { EventHub } from '../src/event-hub.js';
import { MotorFleetSimulator } from '../src/simulator.js';
import { TelemetryStore } from '../src/store.js';

async function fixture({ apiToken = null } = {}) {
  const simulator = new MotorFleetSimulator({ count: 2, random: () => 0.5 });
  const store = new TelemetryStore();
  simulator.sampleAll().forEach((sample) => store.addSample(sample));
  const server = createServer(createApp({ store, simulator, hub: new EventHub(), apiToken }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    base: `http://127.0.0.1:${address.port}`, store, simulator,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('lists devices and returns bounded history', async (context) => {
  const app = await fixture(); context.after(app.close);
  const fleet = await fetch(`${app.base}/api/devices`).then((response) => response.json());
  assert.equal(fleet.devices.length, 2);
  const history = await fetch(`${app.base}/api/devices/motor-001/history?limit=1`).then((response) => response.json());
  assert.equal(history.samples.length, 1);
});

test('validates and accepts fault injection requests', async (context) => {
  const app = await fixture(); context.after(app.close);
  const accepted = await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: 'motor-001', type: 'bearing_wear' }),
  });
  assert.equal(accepted.status, 202);
  const rejected = await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: 'motor-001', type: 'unknown' }),
  });
  assert.equal(rejected.status, 400);
});

test('manually stops an active fault', async (context) => {
  const app = await fixture(); context.after(app.close);
  await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: 'motor-001', type: 'phase_loss', durationSeconds: 300 }),
  });
  const stopped = await fetch(`${app.base}/api/faults/motor-001`, { method: 'DELETE' });
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).cleared, true);
});

test('serves the dashboard and health endpoint', async (context) => {
  const app = await fixture(); context.after(app.close);
  const dashboard = await fetch(app.base).then((response) => response.text());
  assert.match(dashboard, /VoltStream/);
  assert.match(dashboard, /Average current/);
  assert.match(dashboard, /Left axis: average current/);
  const health = await fetch(`${app.base}/healthz`).then((response) => response.json());
  assert.equal(health.status, 'ok');
});

test('acknowledges an alert through the API', async (context) => {
  const app = await fixture(); context.after(app.close);
  app.simulator.injectFault('motor-001', 'overcurrent');
  app.store.addSample(app.simulator.sampleAll()[0]);
  const [alert] = app.store.getAlerts();

  const response = await fetch(`${app.base}/api/alerts/${encodeURIComponent(alert.id)}/acknowledgement`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ acknowledgedBy: 'David' }),
  });
  assert.equal(response.status, 200);
  const acknowledged = (await response.json()).alert;
  assert.equal(acknowledged.acknowledged, true);
  assert.equal(acknowledged.acknowledgedBy, 'David');
  assert.match(acknowledged.acknowledgedAt, /^\d{4}-\d{2}-\d{2}T/);

  const missing = await fetch(`${app.base}/api/alerts/missing/acknowledgement`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(missing.status, 404);
});

test('protects mutations with a bearer token while keeping reads public', async (context) => {
  const apiToken = 'test-operator-token-12345';
  const app = await fixture({ apiToken }); context.after(app.close);
  const payload = JSON.stringify({ deviceId: 'motor-001', type: 'bearing_wear' });

  const publicRead = await fetch(`${app.base}/api/devices`);
  assert.equal(publicRead.status, 200);
  const missing = await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: payload,
  });
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('www-authenticate'), /^Bearer/);
  const incorrect = await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' }, body: payload,
  });
  assert.equal(incorrect.status, 401);
  const accepted = await fetch(`${app.base}/api/faults`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: payload,
  });
  assert.equal(accepted.status, 202);
});
