export class TelemetryStore {
  constructor(historyLimit = 120) {
    this.historyLimit = historyLimit;
    this.devices = new Map();
    this.history = new Map();
    this.alerts = [];
  }

  addSample(sample) {
    const existing = this.devices.get(sample.deviceId);
    const next = {
      ...sample,
      status: sample.alerts.some((item) => item.severity === 'critical')
        ? 'critical'
        : sample.alerts.length ? 'warning' : 'healthy',
      alertCount: sample.alerts.length,
    };
    this.devices.set(sample.deviceId, next);

    const samples = this.history.get(sample.deviceId) ?? [];
    samples.push(next);
    if (samples.length > this.historyLimit) samples.shift();
    this.history.set(sample.deviceId, samples);

    for (const item of sample.alerts) {
      const key = `${sample.deviceId}:${item.code}`;
      const duplicate = existing?.alerts?.some((previous) => previous.code === item.code);
      if (!duplicate) {
        this.alerts.unshift({ ...item, id: `${key}:${sample.timestamp}`, deviceId: sample.deviceId, timestamp: sample.timestamp });
      }
    }
    this.alerts = this.alerts.slice(0, 100);
    return next;
  }

  listDevices() {
    return [...this.devices.values()].sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  }

  getDevice(deviceId) {
    return this.devices.get(deviceId);
  }

  getHistory(deviceId, limit = 60) {
    return (this.history.get(deviceId) ?? []).slice(-Math.min(limit, this.historyLimit));
  }

  getAlerts(limit = 25) {
    return this.alerts.slice(0, limit);
  }
}
