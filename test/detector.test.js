import assert from 'node:assert/strict';
import test from 'node:test';
import { detectFaults } from '../src/detector.js';

function sample(overrides = {}) {
  return {
    deviceId: 'motor-001', ratedCurrent: 20,
    voltage: { a: 347, b: 347, c: 347 }, current: { a: 14, b: 14, c: 14 },
    temperature: 60, vibration: 1.5, ...overrides,
  };
}

test('healthy telemetry produces no alerts', () => {
  assert.deepEqual(detectFaults(sample()), []);
});

test('phase loss takes precedence over current imbalance', () => {
  const alerts = detectFaults(sample({ current: { a: 15, b: 15, c: 0.5 } }));
  assert.deepEqual(alerts.map((item) => item.code), ['phase_loss']);
  assert.equal(alerts[0].severity, 'critical');
});

test('detects independent electrical and mechanical faults', () => {
  const alerts = detectFaults(sample({
    voltage: { a: 347, b: 270, c: 347 }, temperature: 91, vibration: 6.2,
  }));
  assert.deepEqual(alerts.map((item) => item.code), ['voltage_imbalance', 'overtemperature', 'high_vibration']);
});

test('detects sustained overcurrent', () => {
  const alerts = detectFaults(sample({ current: { a: 31, b: 30, c: 29 } }));
  assert.equal(alerts[0].code, 'overcurrent');
});
