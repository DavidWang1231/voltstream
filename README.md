# VoltStream

VoltStream is a real-time monitoring and fault-injection lab for a fleet of 600 V three-phase induction motors. It generates physically plausible electrical and mechanical telemetry, detects operating faults, and streams fleet health to an interactive browser dashboard.

The development setup runs as one command while preserving a production-style boundary between devices and the backend: simulated edge devices publish QoS 1 MQTT telemetry, an independent subscriber validates and processes it, SQLite persists downsampled history, and Server-Sent Events update the operations dashboard.

[Try the public interactive demo](https://voltstream-davidwang.wangjiacheng1231.chatgpt.site) · [Read the benchmark](docs/benchmark.md) · [Separated-process benchmark](docs/distributed-benchmark.md) · [MQTT integration guide](docs/mqtt.md)

> The public site is a browser-side portfolio demo. The repository contains the full MQTT broker, telemetry subscriber, SQLite pipeline, API, dashboard, benchmarks, and tests.

![VoltStream public portfolio demo](docs/voltstream-demo.jpg)

## Demo capabilities

- Simulates 50 independently loaded motors at 1 Hz.
- Generates phase voltage/current, active power, power factor, winding temperature, and vibration.
- Injects overcurrent, phase loss, current imbalance, bearing wear, voltage-sensor drift, and device disconnects.
- Detects critical and warning states with explainable engineering thresholds.
- Streams live fleet state to the browser using Server-Sent Events (SSE).
- Retains a bounded history per device and records alert transitions without flooding the log.
- Persists downsampled telemetry and alerts in SQLite using WAL mode and a 24-hour retention policy.
- Detects missing telemetry as an offline device condition.
- Reports live throughput and p50/p95/p99 processing latency.
- Makes the full pipeline visible in a System Diagnostics panel with transport, storage, SSE, and uptime health.
- Lets an operator acknowledge alerts and persists who confirmed them and when.
- Uses a real MQTT 3.1.1 publish/subscribe path with QoS 1 and automatic client reconnection.
- Starts a localhost-only Aedes broker by default or connects to an external broker through `MQTT_URL`.
- Optionally requires MQTT username/password authentication without exposing credentials in diagnostics.
- Supports verified MQTT TLS and bearer-token protection for operator write actions.

## Quick start

Requirements: Node.js 22 or newer.

```bash
git clone <repository-url>
cd voltstream
npm ci
npm start
```

Open [http://localhost:3000](http://localhost:3000), select a motor, then use **Fault Lab** to inject a controlled 30-second failure.

The dashboard shows two independent green connection indicators: the browser SSE stream and the MQTT device pipeline.

## Architecture

```mermaid
flowchart LR
    A["Motor simulator or ESP32"] -->|"QoS 1 publish"| B["MQTT broker"]
    B -->|"wildcard subscription"| C["Telemetry validator"]
    C --> D["Rule-based fault detector"]
    D --> E["Hot memory + SQLite WAL"]
    E --> F["REST API"]
    E --> G["SSE event hub"]
    F --> H["Operations dashboard"]
    G --> H
    H -->|"Controlled fault"| A
```

The code is split by responsibility so each MVP component can later be replaced independently:

| Component | Responsibility | Planned production evolution |
| --- | --- | --- |
| `simulator.js` | Motor model and controlled faults | ESP32/STM32 sensor firmware |
| `mqtt-transport.js` | Embedded broker, QoS 1 publisher, subscriber, validation | Authenticated TLS broker and per-device ACLs |
| `detector.js` | Explainable threshold detection | Statistical and ML anomaly ensemble |
| `store.js` | Bounded hot history and offline detection | Distributed cache if scale requires it |
| `persistent-store.js` | SQLite WAL time-series persistence | TimescaleDB with retention policies |
| `metrics.js` | Throughput and latency instrumentation | Prometheus/OpenTelemetry export |
| `event-hub.js` | Live browser SSE fan-out | Scalable browser gateway |
| `app.js` | REST/SSE/static HTTP interface | Authenticated service layer |
| `public/` | Responsive operations UI | Component-based production frontend |

## Electrical model

The simulator uses a Canadian industrial 600 V line-to-line supply (approximately 347 V phase-to-neutral). Each motor has a rated current and a slowly varying load. Estimated active power is:

```text
P = √3 × V_line × I_average × power_factor
```

Noise is added independently to each phase. Injected faults modify related signals together—for example, bearing wear raises both vibration and temperature, while a phase loss collapses one phase current. This makes the fault scenarios more meaningful than random outliers.

The model is educational and synthetic; it is not suitable for protecting real machinery.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/healthz` | Service and stream-client health |
| `GET` | `/api/devices` | Latest reading for every motor |
| `GET` | `/api/devices/:id/history?limit=60` | Recent readings for one motor |
| `GET` | `/api/alerts?limit=25` | Recent alert transitions |
| `GET` | `/api/metrics` | Throughput, latency, clients, and database row counts |
| `PATCH` | `/api/alerts/:id/acknowledgement` | Acknowledge an alert with operator metadata |
| `GET` | `/api/events` | Live SSE telemetry stream |
| `POST` | `/api/faults` | Inject a supported controlled fault |
| `DELETE` | `/api/faults/:id` | Stop an injected fault immediately |

Example:

```bash
curl -X POST http://localhost:3000/api/faults \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer your-operator-token' \
  -d '{"deviceId":"motor-001","type":"phase_loss","durationSeconds":30}'
```

When `API_TOKEN` is set, public reads remain available while fault injection, fault clearing, and alert acknowledgement require the bearer token. The browser asks for it only when an operator first performs a protected action and keeps it in session storage.

## Configuration

```bash
PORT=8080 DEVICE_COUNT=100 SAMPLE_INTERVAL_MS=500 npm start
```

| Variable | Default | Bounds |
| --- | ---: | ---: |
| `PORT` | `3000` | valid TCP port |
| `DEVICE_COUNT` | `50` | 1–1000 |
| `SIMULATOR_ENABLED` | `true` | set `false` when external publishers generate all telemetry |
| `SAMPLE_INTERVAL_MS` | `1000` | minimum 250 ms |
| `DB_PATH` | `data/voltstream.db` | writable SQLite path |
| `PERSIST_INTERVAL_MS` | `5000` | minimum 1000 ms in the server |
| `RETENTION_HOURS` | `24` | minimum 1 hour |
| `TRANSPORT_MODE` | `mqtt` | `mqtt` or debug-only `direct` |
| `MQTT_HOST` | `127.0.0.1` | embedded broker bind address |
| `MQTT_PORT` | `1883` | embedded broker TCP port |
| `MQTT_URL` | unset | external broker URL; disables embedded broker |
| `MQTT_TOPIC_PREFIX` | `voltstream/v1` | versioned topic root |
| `MQTT_USERNAME` | unset | MQTT username; must be paired with `MQTT_PASSWORD` |
| `MQTT_PASSWORD` | unset | MQTT password; keep it in an ignored `.env` file |
| `MQTT_TLS_KEY` | unset | embedded broker PEM private key path |
| `MQTT_TLS_CERT` | unset | embedded broker PEM certificate path; enables `mqtts://` |
| `MQTT_TLS_CA` | unset | trusted CA/certificate path for MQTT clients |
| `MQTT_TLS_SERVERNAME` | unset | optional certificate hostname override |
| `API_TOKEN` | unset | bearer token protecting write APIs; minimum 16 characters |

See [MQTT integration and telemetry schema](docs/mqtt.md) for the topic contract, external-device command, payload validation, and hardware path.

## Measured local benchmark

The included full-pipeline benchmark exercises QoS 1 publishers, the embedded broker, subscriber validation, fault detection, hot state, and downsampled SQLite persistence.

```bash
npm run benchmark -- --devices 1000 --publishers 8 --batch-size 100 --duration 5
```

For a more realistic process boundary, start the backend with `SIMULATOR_ENABLED=false` and run `npm run benchmark:publisher` in another terminal. See the [separated-process benchmark guide](docs/distributed-benchmark.md).

On an Apple M5 development machine, two 1,000-device runs processed more than **82,500 messages/second** with **100% observed delivery** and **36–37 ms p95 end-to-end latency**. These are short, single-process local measurements rather than production capacity claims. See the [methodology, repeated results, machine specification, and limitations](docs/benchmark.md).

## Quality checks

```bash
npm run check
npm test
```

The tests cover fault classification, fault expiry and recovery, bounded history, alert de-duplication, persistence across restarts, REST validation, static dashboard delivery, schema rejection, and a real local QoS 1 MQTT publish/subscribe path. GitHub Actions runs the same checks for every push and pull request.

## Roadmap

- [x] Real-time simulator, dashboard, explainable detector, and fault lab
- [x] Persist downsampled time series and alerts in SQLite WAL mode
- [x] Detect device disconnects and expose pipeline performance metrics
- [x] Add MQTT ingestion with device identity, QoS 1, validation, and automatic reconnection
- [x] Measure p50/p95/p99 end-to-end MQTT latency
- [x] Add alert acknowledgements and an operator-facing System Diagnostics panel
- [x] Add optional MQTT username/password authentication
- [x] Add verified MQTT TLS and bearer-token protection for operator writes
- [ ] Migrate the storage adapter to TimescaleDB
- [x] Run a reproducible high-load MQTT benchmark and publish measured results
- [ ] Add per-device MQTT topic authorization
- [x] Separate benchmark publishers and backend across processes with a TLS metrics report
- [ ] Repeat the separated benchmark across two physical hosts
- [ ] Train anomaly models against normal-only windows and compare against rules
- [ ] Connect an ESP32 plus current/temperature sensors
- [x] Deploy a public interactive portfolio demo
- [ ] Publish a short engineering report

## Safety and scope

All readings are synthetic. VoltStream is an educational portfolio project, not a safety-rated monitoring or motor-protection system. Never connect experimental circuits directly to mains or three-phase power.

## License

[MIT](LICENSE)
