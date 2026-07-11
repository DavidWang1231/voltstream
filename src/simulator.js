import { detectFaults } from './detector.js';

export const FAULT_TYPES = ['overcurrent', 'phase_loss', 'imbalance', 'bearing_wear', 'sensor_drift', 'disconnect'];

export class MotorFleetSimulator {
  constructor({ count = 50, random = Math.random, now = () => Date.now() } = {}) {
    this.random = random;
    this.now = now;
    this.motors = Array.from({ length: count }, (_, index) => ({
      id: `motor-${String(index + 1).padStart(3, '0')}`,
      ratedCurrent: 14 + (index % 8),
      baseTemperature: 48 + (index % 7),
      phase: this.random() * Math.PI * 2,
      fault: null,
    }));
  }

  injectFault(deviceId, type, durationSeconds = 30) {
    if (!FAULT_TYPES.includes(type)) throw new Error(`Unsupported fault type: ${type}`);
    const motor = this.motors.find((item) => item.id === deviceId);
    if (!motor) throw new Error(`Unknown device: ${deviceId}`);
    motor.fault = { type, expiresAt: this.now() + Math.max(5, Math.min(durationSeconds, 300)) * 1000 };
    return motor.fault;
  }

  clearFault(deviceId) {
    const motor = this.motors.find((item) => item.id === deviceId);
    if (!motor) throw new Error(`Unknown device: ${deviceId}`);
    const cleared = motor.fault !== null;
    motor.fault = null;
    return cleared;
  }

  sampleAll() {
    return this.motors.map((motor) => this.sample(motor)).filter(Boolean);
  }

  sample(motor) {
    if (motor.fault && motor.fault.expiresAt <= this.now()) motor.fault = null;
    if (motor.fault?.type === 'disconnect') return null;
    motor.phase += 0.07;
    const load = 0.68 + 0.14 * Math.sin(motor.phase);
    const noise = (scale) => (this.random() - 0.5) * scale;
    const sample = {
      deviceId: motor.id,
      timestamp: new Date(this.now()).toISOString(),
      ratedCurrent: motor.ratedCurrent,
      voltage: { a: 347 + noise(3), b: 347 + noise(3), c: 347 + noise(3) },
      current: {
        a: motor.ratedCurrent * load + noise(0.3),
        b: motor.ratedCurrent * load + noise(0.3),
        c: motor.ratedCurrent * load + noise(0.3),
      },
      powerFactor: 0.88 + noise(0.025),
      temperature: motor.baseTemperature + load * 12 + noise(1.2),
      vibration: 1.1 + load * 0.7 + noise(0.15),
      injectedFault: motor.fault?.type ?? null,
    };
    this.applyFault(sample, motor.fault?.type);
    sample.activePowerKw = this.activePower(sample);
    sample.alerts = detectFaults(sample);
    return roundSample(sample);
  }

  applyFault(sample, type) {
    if (type === 'overcurrent') {
      for (const phase of ['a', 'b', 'c']) {
        sample.current[phase] = Math.max(sample.current[phase] * 2.05, sample.ratedCurrent * 1.6);
      }
      sample.temperature += 22;
    } else if (type === 'phase_loss') {
      sample.current.c *= 0.04;
      sample.temperature += 13;
    } else if (type === 'imbalance') {
      sample.current.a *= 1.55;
      sample.current.c *= 0.62;
    } else if (type === 'bearing_wear') {
      sample.vibration += 5.2;
      sample.temperature += 16;
    } else if (type === 'sensor_drift') {
      sample.voltage.b *= 0.78;
    }
  }

  activePower(sample) {
    const lineVoltage = 600;
    const averageCurrent = (sample.current.a + sample.current.b + sample.current.c) / 3;
    return Math.sqrt(3) * lineVoltage * averageCurrent * sample.powerFactor / 1000;
  }
}

function roundSample(sample) {
  const round = (value, digits = 2) => Number(value.toFixed(digits));
  for (const group of [sample.voltage, sample.current]) {
    for (const phase of Object.keys(group)) group[phase] = round(group[phase]);
  }
  sample.powerFactor = round(sample.powerFactor, 3);
  sample.temperature = round(sample.temperature);
  sample.vibration = round(sample.vibration);
  sample.activePowerKw = round(sample.activePowerKw);
  return sample;
}
