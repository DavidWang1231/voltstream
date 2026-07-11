import assert from 'node:assert/strict';
import test from 'node:test';
import { MotorFleetSimulator } from '../src/simulator.js';

test('simulates the configured fleet with valid three-phase telemetry', () => {
  const simulator = new MotorFleetSimulator({ count: 3, random: () => 0.5, now: () => 1_700_000_000_000 });
  const samples = simulator.sampleAll();
  assert.equal(samples.length, 3);
  assert.equal(samples[0].deviceId, 'motor-001');
  assert.equal(samples[2].deviceId, 'motor-003');
  assert.ok(samples.every((item) => item.voltage.a > 300 && item.activePowerKw > 0));
});

test('injected phase loss is observable and detected', () => {
  let now = 1_700_000_000_000;
  const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5, now: () => now });
  simulator.injectFault('motor-001', 'phase_loss', 30);
  const failed = simulator.sampleAll()[0];
  assert.equal(failed.injectedFault, 'phase_loss');
  assert.ok(failed.current.c < 1);
  assert.ok(failed.alerts.some((item) => item.code === 'phase_loss'));

  now += 31_000;
  const recovered = simulator.sampleAll()[0];
  assert.equal(recovered.injectedFault, null);
  assert.equal(recovered.alerts.length, 0);
});

test('rejects unknown devices and fault types', () => {
  const simulator = new MotorFleetSimulator({ count: 1 });
  assert.throws(() => simulator.injectFault('motor-999', 'overcurrent'), /Unknown device/);
  assert.throws(() => simulator.injectFault('motor-001', 'magic'), /Unsupported fault/);
});

test('every supported fault produces a matching engineering alert', () => {
  const expectations = {
    overcurrent: 'overcurrent', phase_loss: 'phase_loss', imbalance: 'current_imbalance',
    bearing_wear: 'high_vibration', sensor_drift: 'voltage_imbalance',
  };
  for (const [fault, alertCode] of Object.entries(expectations)) {
    const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5 });
    simulator.injectFault('motor-001', fault);
    const reading = simulator.sampleAll()[0];
    assert.ok(reading.alerts.some((item) => item.code === alertCode), `${fault} should trigger ${alertCode}`);
  }
});

test('manually clears an injected fault before its expiry', () => {
  const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5 });
  simulator.injectFault('motor-001', 'overcurrent', 300);
  assert.equal(simulator.clearFault('motor-001'), true);
  const recovered = simulator.sampleAll()[0];
  assert.equal(recovered.injectedFault, null);
  assert.equal(recovered.alerts.length, 0);
  assert.equal(simulator.clearFault('motor-001'), false);
});

test('a disconnected device stops producing telemetry until cleared', () => {
  const simulator = new MotorFleetSimulator({ count: 2, random: () => 0.5 });
  simulator.injectFault('motor-001', 'disconnect', 300);
  assert.deepEqual(simulator.sampleAll().map((item) => item.deviceId), ['motor-002']);
  simulator.clearFault('motor-001');
  assert.equal(simulator.sampleAll().length, 2);
});
