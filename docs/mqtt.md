# MQTT integration and authentication

VoltStream v0.3 separates device simulation from monitoring with an MQTT 3.1.1 publish/subscribe boundary. The default development setup starts an Aedes broker on `127.0.0.1:1883`; production-style deployments can set `MQTT_URL` to use Mosquitto, EMQX, HiveMQ, or another compatible broker.

## Topic convention

```text
voltstream/v1/devices/{deviceId}/telemetry
```

The backend subscribes to:

```text
voltstream/v1/devices/+/telemetry
```

Telemetry is published at QoS 1. The topic device identifier must match the identifier in the JSON payload.

## Version 1 payload

```json
{
  "schemaVersion": 1,
  "deviceId": "external-motor-001",
  "timestamp": "2026-07-11T04:00:00.000Z",
  "ratedCurrent": 18,
  "voltage": { "a": 347.1, "b": 346.8, "c": 347.3 },
  "current": { "a": 12.4, "b": 12.2, "c": 12.3 },
  "powerFactor": 0.89,
  "temperature": 61.2,
  "vibration": 1.58,
  "activePowerKw": 11.39,
  "injectedFault": null
}
```

The backend rejects malformed JSON, unsupported schema versions, invalid device identifiers, topic/payload identity mismatches, invalid timestamps, and non-finite measurements. Fault alerts are calculated by the backend rather than trusted from the device.

## Username/password authentication

Local development remains one-command by default. To require credentials on the embedded broker, configure both values:

```bash
MQTT_USERNAME=voltstream \
MQTT_PASSWORD='replace-with-a-long-random-password' \
npm start
```

The backend subscriber and built-in simulator authenticate automatically with the same environment variables. An invalid client is rejected before it can publish telemetry. Never commit real credentials; `.env` is ignored by Git.

## Verified TLS for local development

Generate a localhost-only self-signed certificate, then start the embedded broker on `mqtts://127.0.0.1:8883`:

```bash
npm run certs:dev

MQTT_USERNAME=voltstream \
MQTT_PASSWORD='replace-with-a-long-random-password' \
MQTT_TLS_KEY=certs/dev/server-key.pem \
MQTT_TLS_CERT=certs/dev/server-cert.pem \
MQTT_TLS_CA=certs/dev/server-cert.pem \
API_TOKEN='replace-with-a-long-random-operator-token' \
npm start
```

The generated PEM files are ignored by Git. Clients keep certificate verification enabled and explicitly trust the development certificate; the implementation never uses `rejectUnauthorized: false`.

## Run an external simulated device

Start VoltStream in one terminal, then run this in another:

```bash
npm run device -- --id external-motor-001 --url mqtt://127.0.0.1:1883
```

When authentication is enabled, pass credentials through environment variables:

```bash
MQTT_USERNAME=voltstream \
MQTT_PASSWORD='replace-with-a-long-random-password' \
npm run device -- --id external-motor-001 --url mqtt://127.0.0.1:1883
```

The device script also accepts `--username` and `--password`, but environment variables are preferred because command-line arguments may be visible in process listings.

For the TLS broker, use `mqtts://` and provide the CA path:

```bash
MQTT_USERNAME=voltstream \
MQTT_PASSWORD='replace-with-a-long-random-password' \
MQTT_TLS_CA=certs/dev/server-cert.pem \
npm run device -- --id external-motor-001 --url mqtts://127.0.0.1:8883
```

The new device will appear in the fleet table after its first message. Stop it with `Ctrl+C`; after 3.5 seconds VoltStream will mark it offline.

## Use an external broker

```bash
MQTT_URL=mqtt://username:password@broker.example.com:1883 npm start
```

Credentials are never returned by `/api/metrics`; the URL is redacted before it is exposed to the dashboard.

## Hardware path

An ESP32 or STM32 gateway only needs to:

1. sample voltage/current/temperature/vibration sensors;
2. construct the version 1 JSON payload;
3. publish it to the device-specific topic at a fixed cadence;
4. use a unique client ID and broker credentials.

The embedded broker is a development convenience and binds to localhost by default. Real devices should use an authenticated broker with TLS and per-device topic authorization.
