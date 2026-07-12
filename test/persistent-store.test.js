import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PersistentTelemetryStore } from '../src/persistent-store.js';
import { MotorFleetSimulator } from '../src/simulator.js';

test('persists telemetry and alerts across store restarts', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'voltstream-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'telemetry.db');
  const now = Date.now();
  const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5, now: () => now });
  simulator.injectFault('motor-001', 'overcurrent');

  const first = new PersistentTelemetryStore({ dbPath, persistIntervalMs: 0 });
  first.addSample(simulator.sampleAll()[0]);
  assert.deepEqual(first.stats(), { telemetryRows: 1, alertRows: 1, unacknowledgedAlerts: 1 });
  const originalAlert = first.getAlerts()[0];
  first.acknowledgeAlert(originalAlert.id, {
    acknowledgedBy: 'test operator', acknowledgedAt: '2026-01-01T01:02:03.000Z',
  });
  first.close();

  const second = new PersistentTelemetryStore({ dbPath, persistIntervalMs: 0 });
  assert.equal(second.getHistory('motor-001').length, 1);
  assert.equal(second.getDevice('motor-001').status, 'critical');
  assert.equal(second.getAlerts()[0].code, 'overcurrent');
  assert.equal(second.getAlerts()[0].acknowledged, true);
  assert.equal(second.getAlerts()[0].acknowledgedBy, 'test operator');
  assert.equal(second.getAlerts()[0].acknowledgedAt, '2026-01-01T01:02:03.000Z');
  assert.equal(second.stats().unacknowledgedAlerts, 0);
  second.close();
});
