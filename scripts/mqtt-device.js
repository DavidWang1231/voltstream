import { MqttFleetPublisher } from '../src/mqtt-transport.js';
import { MotorFleetSimulator } from '../src/simulator.js';
import { readFileSync } from 'node:fs';

const options = parseArgs(process.argv.slice(2));
const publisher = await new MqttFleetPublisher({
  url: options.url, topicPrefix: options.topicPrefix, clientId: `edge-${options.id}`,
  username: options.username, password: options.password,
  ca: options.caPath ? readFileSync(options.caPath) : null,
}).start();
const simulator = new MotorFleetSimulator({ count: 1 });

console.log(`External device ${options.id} publishing to ${options.url}`);
async function publish() {
  const sample = simulator.sampleAll()[0];
  sample.deviceId = options.id;
  await publisher.publishBatch([sample]);
  console.log(`${sample.timestamp} ${sample.deviceId} ${sample.activePowerKw.toFixed(1)} kW`);
}

await publish();
const timer = setInterval(() => void publish(), options.intervalMs);

async function shutdown() {
  clearInterval(timer);
  await publisher.stop();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

function parseArgs(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    if (args[index]?.startsWith('--')) values.set(args[index].slice(2), args[index + 1]);
  }
  const intervalMs = Math.max(250, Number(values.get('interval')) || 1000);
  return {
    id: values.get('id') || 'external-motor-001',
    url: values.get('url') || 'mqtt://127.0.0.1:1883',
    topicPrefix: values.get('topic-prefix') || 'voltstream/v1',
    username: values.get('username') || process.env.MQTT_USERNAME || null,
    password: values.get('password') || process.env.MQTT_PASSWORD || null,
    caPath: values.get('ca') || process.env.MQTT_TLS_CA || null,
    intervalMs,
  };
}
