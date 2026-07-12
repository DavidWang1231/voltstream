import { timingSafeEqual } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { Aedes } from 'aedes';
import { connectAsync } from 'mqtt';
import { detectFaults } from './detector.js';

export const DEFAULT_TOPIC_PREFIX = 'voltstream/v1';

export class EmbeddedMqttBroker {
  constructor({
    host = '127.0.0.1', port = 1883, username = null, password = null, tls = null,
  } = {}) {
    validateCredentials(username, password);
    validateTls(tls);
    this.host = host;
    this.port = port;
    this.username = username;
    this.password = password;
    this.authRequired = Boolean(username);
    this.tls = tls;
    this.tlsEnabled = Boolean(tls);
    this.broker = null;
    this.server = null;
    this.messagesReceived = 0;
  }

  async start() {
    this.broker = await Aedes.createBroker(this.authRequired ? {
      authenticate: (_client, username, password, done) => {
        const valid = safeEqual(username, this.username) && safeEqual(password, this.password);
        if (valid) return done(null, true);
        const error = new Error('Bad username or password');
        error.returnCode = 4;
        return done(error, false);
      },
    } : {});
    this.server = this.tlsEnabled
      ? createTlsServer({ key: this.tls.key, cert: this.tls.cert, minVersion: 'TLSv1.2' }, this.broker.handle)
      : createNetServer(this.broker.handle);
    this.broker.on('publish', (packet, client) => {
      if (client && packet.topic.includes('/telemetry')) this.messagesReceived += 1;
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    const address = this.server.address();
    this.port = typeof address === 'object' && address ? address.port : this.port;
    return this;
  }

  get url() {
    return `${this.tlsEnabled ? 'mqtts' : 'mqtt'}://${this.host}:${this.port}`;
  }

  stats() {
    return {
      embedded: true,
      connectedClients: this.broker?.connectedClients ?? 0,
      messagesReceived: this.messagesReceived,
      authRequired: this.authRequired,
      tlsEnabled: this.tlsEnabled,
      host: this.host,
      port: this.port,
    };
  }

  async stop() {
    if (this.server?.listening) {
      await new Promise((resolve) => this.server.close(resolve));
    }
    if (this.broker && !this.broker.closed) await this.broker.close();
  }
}

export class MqttTelemetrySubscriber {
  constructor({
    url, topicPrefix = DEFAULT_TOPIC_PREFIX, onSample, clientId = 'voltstream-backend',
    username = null, password = null,
    ca = null, servername = null,
  }) {
    validateCredentials(username, password);
    this.url = url;
    this.topicPrefix = topicPrefix;
    this.onSample = onSample;
    this.clientId = clientId;
    this.username = username;
    this.password = password;
    this.ca = ca;
    this.servername = servername;
    this.client = null;
    this.received = 0;
    this.rejected = 0;
    this.lastMessageAt = null;
  }

  async start() {
    this.client = await connectAsync(this.url, {
      clientId: this.clientId, clean: true, reconnectPeriod: 1000, protocolVersion: 4,
      ...connectionCredentials(this.username, this.password),
      ...tlsConnectionOptions(this.url, this.ca, this.servername),
    });
    await this.client.subscribeAsync(`${this.topicPrefix}/devices/+/telemetry`, { qos: 1 });
    this.client.on('message', (topic, payload) => this.handleMessage(topic, payload));
    return this;
  }

  handleMessage(topic, payload) {
    try {
      const raw = JSON.parse(payload.toString('utf8'));
      const topicDeviceId = topic.split('/').at(-2);
      const sample = normalizeTelemetry(raw);
      if (sample.deviceId !== topicDeviceId) throw new Error('Topic device ID does not match payload');
      sample.alerts = detectFaults(sample);
      this.received += 1;
      this.lastMessageAt = new Date().toISOString();
      this.onSample(sample, Date.now() - Date.parse(sample.timestamp));
    } catch {
      this.rejected += 1;
    }
  }

  stats() {
    return {
      connected: Boolean(this.client?.connected), received: this.received,
      rejected: this.rejected, lastMessageAt: this.lastMessageAt,
      authenticated: Boolean(this.username || credentialsInUrl(this.url)),
      tls: this.url.startsWith('mqtts:'),
      subscription: `${this.topicPrefix}/devices/+/telemetry`,
    };
  }

  async stop() {
    if (this.client) await this.client.endAsync(true);
  }
}

export class MqttFleetPublisher {
  constructor({
    url, topicPrefix = DEFAULT_TOPIC_PREFIX, clientId = 'voltstream-simulator',
    username = null, password = null,
    ca = null, servername = null,
  }) {
    validateCredentials(username, password);
    this.url = url;
    this.topicPrefix = topicPrefix;
    this.clientId = clientId;
    this.username = username;
    this.password = password;
    this.ca = ca;
    this.servername = servername;
    this.client = null;
    this.published = 0;
  }

  async start() {
    this.client = await connectAsync(this.url, {
      clientId: this.clientId, clean: true, reconnectPeriod: 1000, protocolVersion: 4,
      ...connectionCredentials(this.username, this.password),
      ...tlsConnectionOptions(this.url, this.ca, this.servername),
    });
    return this;
  }

  async publishBatch(samples) {
    await Promise.all(samples.map(async (sample) => {
      const topic = `${this.topicPrefix}/devices/${sample.deviceId}/telemetry`;
      const payload = JSON.stringify({ ...sample, schemaVersion: 1, alerts: undefined });
      await this.client.publishAsync(topic, payload, { qos: 1, retain: false });
      this.published += 1;
    }));
  }

  stats() {
    return {
      connected: Boolean(this.client?.connected), published: this.published,
      authenticated: Boolean(this.username || credentialsInUrl(this.url)),
      tls: this.url.startsWith('mqtts:'),
    };
  }

  async stop() {
    if (this.client) await this.client.endAsync(true);
  }
}

function validateCredentials(username, password) {
  if (Boolean(username) !== Boolean(password)) {
    throw new Error('MQTT username and password must be configured together');
  }
}

function validateTls(tls) {
  if (tls && (!tls.key || !tls.cert)) {
    throw new Error('MQTT TLS key and certificate must be configured together');
  }
}

function connectionCredentials(username, password) {
  return username ? { username, password } : {};
}

function tlsConnectionOptions(url, ca, servername) {
  if (!url.startsWith('mqtts:')) return {};
  return {
    rejectUnauthorized: true,
    ...(ca ? { ca } : {}),
    ...(servername ? { servername } : {}),
  };
}

function credentialsInUrl(value) {
  try {
    return Boolean(new URL(value).username);
  } catch {
    return false;
  }
}

function safeEqual(actual, expected) {
  if (actual === undefined || actual === null || expected === undefined || expected === null) return false;
  const actualBuffer = Buffer.isBuffer(actual) ? actual : Buffer.from(String(actual));
  const expectedBuffer = Buffer.from(String(expected));
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

export function normalizeTelemetry(raw) {
  const requiredNumbers = [
    raw.ratedCurrent, raw.powerFactor, raw.temperature, raw.vibration, raw.activePowerKw,
    raw.voltage?.a, raw.voltage?.b, raw.voltage?.c,
    raw.current?.a, raw.current?.b, raw.current?.c,
  ];
  if (raw.schemaVersion !== 1) throw new Error('Unsupported telemetry schema version');
  if (typeof raw.deviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw.deviceId)) {
    throw new Error('Invalid device ID');
  }
  if (!Number.isFinite(Date.parse(raw.timestamp))) throw new Error('Invalid timestamp');
  if (!requiredNumbers.every(Number.isFinite)) throw new Error('Telemetry contains non-finite numbers');
  return {
    deviceId: raw.deviceId, timestamp: raw.timestamp, ratedCurrent: raw.ratedCurrent,
    voltage: { a: raw.voltage.a, b: raw.voltage.b, c: raw.voltage.c },
    current: { a: raw.current.a, b: raw.current.b, c: raw.current.c },
    powerFactor: raw.powerFactor, temperature: raw.temperature,
    vibration: raw.vibration, activePowerKw: raw.activePowerKw,
    injectedFault: raw.injectedFault ?? null, alerts: [],
  };
}
