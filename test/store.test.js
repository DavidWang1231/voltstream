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
