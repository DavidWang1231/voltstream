import assert from 'node:assert/strict';
import test from 'node:test';
import { TelemetryStore } from '../src/store.js';

const reading = (timestamp, alerts = []) => ({ deviceId: 'motor-001', timestamp, alerts });

test('keeps bounded history and derives device health', () => {
  const store = new TelemetryStore(2);
  store.addSample(reading('2026-01-01T00:00:00Z'));
  store.addSample(reading('2026-01-01T00:00:01Z'));
  store.addSample(reading('2026-01-01T00:00:02Z', [{ code: 'hot', severity: 'warning', title: 'Hot', detail: 'Hot' }]));
  assert.equal(store.getHistory('motor-001').length, 2);
  assert.equal(store.getDevice('motor-001').status, 'warning');
});

test('records only transitions into the same alert', () => {
  const store = new TelemetryStore();
  const hot = [{ code: 'hot', severity: 'critical', title: 'Hot', detail: 'Hot' }];
  store.addSample(reading('2026-01-01T00:00:00Z', hot));
  store.addSample(reading('2026-01-01T00:00:01Z', hot));
  store.addSample(reading('2026-01-01T00:00:02Z'));
  store.addSample(reading('2026-01-01T00:00:03Z', hot));
  assert.equal(store.getAlerts().length, 2);
});

test('marks stale devices offline once and recovers on new telemetry', () => {
  const store = new TelemetryStore();
  store.addSample(reading('2026-01-01T00:00:00.000Z'));
  assert.equal(store.sweepOffline(Date.parse('2026-01-01T00:00:04.000Z'), 3500).length, 1);
  assert.equal(store.getDevice('motor-001').status, 'offline');
  assert.equal(store.sweepOffline(Date.parse('2026-01-01T00:00:05.000Z'), 3500).length, 0);
  store.addSample(reading('2026-01-01T00:00:06.000Z'));
  assert.equal(store.getDevice('motor-001').status, 'healthy');
});

test('acknowledges an alert and preserves operator metadata', () => {
  const store = new TelemetryStore();
  store.addSample(reading('2026-01-01T00:00:00Z', [{ code: 'hot', severity: 'warning', title: 'Hot', detail: 'Hot' }]));
  const alert = store.getAlerts()[0];
  const updated = store.acknowledgeAlert(alert.id, {
    acknowledgedBy: 'David', acknowledgedAt: '2026-01-01T00:05:00Z',
  });
  assert.equal(updated.acknowledged, true);
  assert.equal(updated.acknowledgedBy, 'David');
  assert.equal(updated.acknowledgedAt, '2026-01-01T00:05:00Z');
  assert.equal(store.acknowledgeAlert('missing'), null);
});
