import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EmbeddedMqttBroker, MqttFleetPublisher, MqttTelemetrySubscriber, normalizeTelemetry,
} from '../src/mqtt-transport.js';
import { MotorFleetSimulator } from '../src/simulator.js';

test('moves telemetry through a real QoS 1 MQTT publish/subscribe path', async () => {
  const broker = await new EmbeddedMqttBroker({ port: 0 }).start();
  let receivedResolve;
  const receivedPromise = new Promise((resolve) => { receivedResolve = resolve; });
  const subscriber = new MqttTelemetrySubscriber({
    url: broker.url,
    onSample: (sample, latencyMs) => receivedResolve({ sample, latencyMs }),
  });
  const publisher = new MqttFleetPublisher({ url: broker.url });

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
  } finally {
    await publisher.stop();
    await subscriber.stop();
    await broker.stop();
  }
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
