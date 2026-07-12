import assert from 'node:assert/strict';
import test from 'node:test';
import { connectAsync } from 'mqtt';
import {
  EmbeddedMqttBroker, MqttFleetPublisher, MqttTelemetrySubscriber, normalizeTelemetry,
} from '../src/mqtt-transport.js';
import { MotorFleetSimulator } from '../src/simulator.js';

test('moves telemetry through a real QoS 1 MQTT publish/subscribe path', async () => {
  const credentials = { username: 'voltstream-test', password: 'correct-horse-battery-staple' };
  const broker = await new EmbeddedMqttBroker({ port: 0, ...credentials }).start();
  let receivedResolve;
  const receivedPromise = new Promise((resolve) => { receivedResolve = resolve; });
  const subscriber = new MqttTelemetrySubscriber({
    url: broker.url,
    ...credentials,
    onSample: (sample, latencyMs) => receivedResolve({ sample, latencyMs }),
  });
  const publisher = new MqttFleetPublisher({ url: broker.url, ...credentials });

  try {
    await subscriber.start();
    await publisher.start();
    const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5 });
    await publisher.publishBatch(simulator.sampleAll());
    const { sample, latencyMs } = await Promise.race([
      receivedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('MQTT message timeout')), 2000)),
    ]);

    assert.equal(sample.deviceId, 'motor-001');
    assert.equal(sample.alerts.length, 0);
    assert.ok(latencyMs >= 0);
    assert.equal(subscriber.stats().received, 1);
    assert.equal(publisher.stats().published, 1);
    await waitFor(() => broker.stats().messagesReceived === 1);
    assert.equal(broker.stats().messagesReceived, 1);
    assert.equal(broker.stats().connectedClients, 2);
    assert.equal(broker.stats().authRequired, true);
    assert.equal(subscriber.stats().authenticated, true);
    assert.equal(publisher.stats().authenticated, true);
  } finally {
    await publisher.stop();
    await subscriber.stop();
    await broker.stop();
  }
});

test('rejects invalid MQTT credentials', async () => {
  const broker = await new EmbeddedMqttBroker({
    port: 0, username: 'voltstream-test', password: 'correct-password',
  }).start();
  try {
    await assert.rejects(connectAsync(broker.url, {
      clientId: 'unauthorized-device', username: 'voltstream-test', password: 'wrong-password',
      reconnectPeriod: 0, connectTimeout: 500, protocolVersion: 4,
    }), /Bad username or password|Not authorized/);
    assert.equal(broker.stats().connectedClients, 0);
  } finally {
    await broker.stop();
  }
});

test('requires MQTT username and password to be configured together', () => {
  assert.throws(() => new EmbeddedMqttBroker({ username: 'device-only' }), /configured together/);
  assert.throws(() => new MqttFleetPublisher({ url: 'mqtt://localhost:1883', password: 'password-only' }), /configured together/);
});

async function waitFor(predicate, timeoutMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('validates telemetry schema and finite measurements', () => {
  const simulator = new MotorFleetSimulator({ count: 1, random: () => 0.5 });
  const sample = simulator.sampleAll()[0];
  assert.equal(normalizeTelemetry({ ...sample, schemaVersion: 1 }).deviceId, 'motor-001');
  assert.throws(() => normalizeTelemetry({ ...sample, schemaVersion: 2 }), /schema version/);
  assert.throws(() => normalizeTelemetry({ ...sample, schemaVersion: 1, temperature: Number.NaN }), /non-finite/);
});
