# Separated-process benchmark

This benchmark runs VoltStream's backend and load publishers in different operating-system processes. It avoids the original single-process benchmark's shared event loop and lets the publisher connect over a real TCP or TLS socket.

## 1. Generate development certificates

```bash
npm run certs:dev
```

## 2. Start the backend without its built-in simulator

Terminal A:

```bash
SIMULATOR_ENABLED=false \
MQTT_USERNAME=voltstream-benchmark \
MQTT_PASSWORD='replace-with-a-long-random-password' \
MQTT_TLS_KEY=certs/dev/server-key.pem \
MQTT_TLS_CERT=certs/dev/server-cert.pem \
MQTT_TLS_CA=certs/dev/server-cert.pem \
npm start
```

The backend hosts the TLS broker, subscribes to device telemetry, detects faults, persists downsampled data, serves the API, and exposes `/api/metrics`. It does not generate telemetry in this mode.

## 3. Run publishers in another process

Terminal B:

```bash
MQTT_USERNAME=voltstream-benchmark \
MQTT_PASSWORD='replace-with-a-long-random-password' \
MQTT_TLS_CA=certs/dev/server-cert.pem \
npm run benchmark:publisher -- \
  --url mqtts://127.0.0.1:8883 \
  --devices 500 \
  --publishers 4 \
  --batch-size 50 \
  --duration 5
```

The command prints a JSON report containing sent and processed messages, delivery percentage, sender publish rate, backend-reported sample rate, p50/p95/p99 latency, persistence delta, TLS status, and authentication status. It exits with a failure status if the backend has not processed every sent message before the drain timeout.

## Measured loopback result

A five-second run on July 12, 2026 used two Node.js processes on one development machine, 500 simulated devices, four publishers, QoS 1, username/password authentication, and verified TLS:

| Metric | Result |
| --- | ---: |
| Sent / processed | 41,200 / 41,200 |
| Observed delivery | 100% |
| Sender publish rate | 8,140.05 messages/s |
| Backend reported rate | 8,001.83 samples/s |
| p50 / p95 / p99 latency | 49 / 54 / 75 ms |
| Persisted downsampled rows | 500 |

The exact machine-readable output is committed as [`benchmark-separated-result.json`](benchmark-separated-result.json). This is stronger evidence than the original single-process test, but the loopback network still excludes physical network latency and packet loss.

## Optional two-host test

Run Terminal A on the backend machine with `MQTT_HOST=0.0.0.0`. Run Terminal B on a second trusted lab machine and replace `127.0.0.1` with the backend's hostname. Generate a certificate whose subject alternative name matches that hostname, restrict firewall access, and never expose the development broker directly to the public internet.

This short benchmark is a reproducible engineering experiment, not a production capacity guarantee. Longer runs should record both machines' CPU, memory, network characteristics, and broker configuration.
