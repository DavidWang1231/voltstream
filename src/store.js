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
        this.alerts.unshift({
          ...item, id: `${key}:${sample.timestamp}`, deviceId: sample.deviceId, timestamp: sample.timestamp,
          acknowledged: false, acknowledgedAt: null, acknowledgedBy: null,
        });
      }
    }
    this.alerts = this.alerts.slice(0, 100);
    return next;
  }

  setInjectedFault(deviceId, type) {
    const device = this.devices.get(deviceId);
    if (device) this.devices.set(deviceId, { ...device, injectedFault: type });
  }

  clearInjectedFault(deviceId) {
    const device = this.devices.get(deviceId);
    if (device) this.devices.set(deviceId, { ...device, injectedFault: null });
  }

  sweepOffline(now = Date.now(), thresholdMs = 3500) {
    const newlyOffline = [];
    for (const [deviceId, device] of this.devices) {
      const stale = now - Date.parse(device.timestamp) > thresholdMs;
      if (!stale || device.status === 'offline') continue;
      const timestamp = new Date(now).toISOString();
      const item = {
        code: 'device_offline', severity: 'critical', title: 'Device offline',
        detail: `No telemetry received for more than ${(thresholdMs / 1000).toFixed(1)} seconds.`,
        id: `${deviceId}:device_offline:${timestamp}`, deviceId, timestamp,
        acknowledged: false, acknowledgedAt: null, acknowledgedBy: null,
      };
      this.devices.set(deviceId, { ...device, status: 'offline', alertCount: 1 });
      this.alerts.unshift(item);
      newlyOffline.push(item);
    }
    this.alerts = this.alerts.slice(0, 100);
    return newlyOffline;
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

  acknowledgeAlert(alertId, {
    acknowledgedBy = 'dashboard operator', acknowledgedAt = new Date().toISOString(),
  } = {}) {
    const index = this.alerts.findIndex((item) => item.id === alertId);
    if (index === -1) return null;
    if (this.alerts[index].acknowledged) return this.alerts[index];
    this.alerts[index] = {
      ...this.alerts[index], acknowledged: true, acknowledgedBy, acknowledgedAt,
    };
    return this.alerts[index];
  }
}
