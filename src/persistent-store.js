import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TelemetryStore } from './store.js';

export class PersistentTelemetryStore extends TelemetryStore {
  constructor({
    dbPath = 'data/voltstream.db', historyLimit = 120,
    persistIntervalMs = 5000, retentionHours = 24,
  } = {}) {
    super(historyLimit);
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.persistIntervalMs = persistIntervalMs;
    this.retentionHours = retentionHours;
    this.lastPersistedAt = new Map();
    this.samplesPersisted = 0;
    this.configure();
    this.prepareStatements();
    this.prune();
    this.hydrate();
  }

  configure() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        rated_current REAL NOT NULL,
        voltage_a REAL NOT NULL, voltage_b REAL NOT NULL, voltage_c REAL NOT NULL,
        current_a REAL NOT NULL, current_b REAL NOT NULL, current_c REAL NOT NULL,
        power_factor REAL NOT NULL, temperature REAL NOT NULL,
        vibration REAL NOT NULL, active_power_kw REAL NOT NULL,
        status TEXT NOT NULL, injected_fault TEXT, alerts_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
        ON telemetry(device_id, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_telemetry_time ON telemetry(timestamp);
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        code TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_alerts_time ON alerts(timestamp DESC);
    `);
    const alertColumns = new Set(this.db.prepare('PRAGMA table_info(alerts)').all().map((row) => row.name));
    if (!alertColumns.has('acknowledged_at')) this.db.exec('ALTER TABLE alerts ADD COLUMN acknowledged_at TEXT');
    if (!alertColumns.has('acknowledged_by')) this.db.exec('ALTER TABLE alerts ADD COLUMN acknowledged_by TEXT');
  }

  prepareStatements() {
    this.insertTelemetry = this.db.prepare(`
      INSERT INTO telemetry (
        device_id, timestamp, rated_current,
        voltage_a, voltage_b, voltage_c, current_a, current_b, current_c,
        power_factor, temperature, vibration, active_power_kw,
        status, injected_fault, alerts_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.insertAlert = this.db.prepare(`
      INSERT OR IGNORE INTO alerts
        (id, device_id, code, severity, title, detail, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.updateAlertAcknowledgement = this.db.prepare(`
      UPDATE alerts
      SET acknowledged = 1, acknowledged_at = ?, acknowledged_by = ?
      WHERE id = ?
    `);
  }

  addSample(sample) {
    const previousAlertIds = new Set(this.alerts.map((item) => item.id));
    const next = super.addSample(sample);
    this.persistAlerts(this.alerts.filter((item) => !previousAlertIds.has(item.id)));

    const timestampMs = Date.parse(sample.timestamp);
    const last = this.lastPersistedAt.get(sample.deviceId) ?? 0;
    if (timestampMs - last >= this.persistIntervalMs) {
      this.insertTelemetry.run(
        next.deviceId, next.timestamp, next.ratedCurrent,
        next.voltage.a, next.voltage.b, next.voltage.c,
        next.current.a, next.current.b, next.current.c,
        next.powerFactor, next.temperature, next.vibration, next.activePowerKw,
        next.status, next.injectedFault, JSON.stringify(next.alerts),
      );
      this.lastPersistedAt.set(sample.deviceId, timestampMs);
      this.samplesPersisted += 1;
      if (this.samplesPersisted % 5000 === 0) this.prune();
    }
    return next;
  }

  sweepOffline(now = Date.now(), thresholdMs = 3500) {
    const alerts = super.sweepOffline(now, thresholdMs);
    this.persistAlerts(alerts);
    return alerts;
  }

  persistAlerts(alerts) {
    for (const item of alerts) {
      this.insertAlert.run(item.id, item.deviceId, item.code, item.severity, item.title, item.detail, item.timestamp);
    }
  }

  acknowledgeAlert(alertId, acknowledgement = {}) {
    const alert = super.acknowledgeAlert(alertId, acknowledgement);
    if (!alert) return null;
    this.updateAlertAcknowledgement.run(alert.acknowledgedAt, alert.acknowledgedBy, alert.id);
    return alert;
  }

  prune(now = Date.now()) {
    const cutoff = new Date(now - this.retentionHours * 60 * 60 * 1000).toISOString();
    this.db.prepare('DELETE FROM telemetry WHERE timestamp < ?').run(cutoff);
  }

  hydrate() {
    const rows = this.db.prepare(`
      SELECT * FROM (
        SELECT telemetry.*, ROW_NUMBER() OVER (
          PARTITION BY device_id ORDER BY id DESC
        ) AS row_number
        FROM telemetry
      ) WHERE row_number <= ? ORDER BY id
    `).all(this.historyLimit);

    for (const row of rows) {
      const sample = rowToSample(row);
      const samples = this.history.get(sample.deviceId) ?? [];
      samples.push(sample);
      this.history.set(sample.deviceId, samples);
      this.devices.set(sample.deviceId, sample);
      this.lastPersistedAt.set(sample.deviceId, Date.parse(sample.timestamp));
    }
    this.alerts = this.db.prepare('SELECT * FROM alerts ORDER BY timestamp DESC LIMIT 100').all()
      .map((row) => ({
        id: row.id, deviceId: row.device_id, code: row.code, severity: row.severity,
        title: row.title, detail: row.detail, timestamp: row.timestamp,
        acknowledged: Boolean(row.acknowledged),
        acknowledgedAt: row.acknowledged_at, acknowledgedBy: row.acknowledged_by,
      }));
  }

  stats() {
    const row = this.db.prepare('SELECT COUNT(*) AS telemetry_count FROM telemetry').get();
    const alerts = this.db.prepare(`
      SELECT COUNT(*) AS alert_count,
        SUM(CASE WHEN acknowledged = 0 THEN 1 ELSE 0 END) AS unacknowledged_count
      FROM alerts
    `).get();
    return {
      telemetryRows: Number(row.telemetry_count), alertRows: Number(alerts.alert_count),
      unacknowledgedAlerts: Number(alerts.unacknowledged_count ?? 0),
    };
  }

  close() {
    this.db.close();
  }
}

function rowToSample(row) {
  const alerts = JSON.parse(row.alerts_json);
  return {
    deviceId: row.device_id, timestamp: row.timestamp, ratedCurrent: row.rated_current,
    voltage: { a: row.voltage_a, b: row.voltage_b, c: row.voltage_c },
    current: { a: row.current_a, b: row.current_b, c: row.current_c },
    powerFactor: row.power_factor, temperature: row.temperature,
    vibration: row.vibration, activePowerKw: row.active_power_kw,
    status: row.status, injectedFault: row.injected_fault,
    alerts, alertCount: alerts.length,
  };
}
