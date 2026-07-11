# VoltStream

VoltStream is a real-time monitoring and fault-injection lab for a fleet of 600 V three-phase induction motors. It generates physically plausible electrical and mechanical telemetry, detects operating faults, and streams fleet health to an interactive browser dashboard.

The MVP is intentionally dependency-free: one Node.js process provides the simulator, detection engine, in-memory time-series store, REST API, Server-Sent Events stream, and web application.

## Demo capabilities

- Simulates 50 independently loaded motors at 1 Hz.
- Generates phase voltage/current, active power, power factor, winding temperature, and vibration.
- Injects overcurrent, phase loss, current imbalance, bearing wear, and voltage-sensor drift.
- Detects critical and warning states with explainable engineering thresholds.
- Streams live fleet state to the browser using Server-Sent Events (SSE).
- Retains a bounded history per device and records alert transitions without flooding the log.
- Persists downsampled telemetry and alerts in SQLite using WAL mode and a 24-hour retention policy.
- Detects missing telemetry as an offline device condition.
- Reports live throughput and p50/p95/p99 processing latency.
- Runs without accounts, API keys, paid services, or third-party packages.

## Quick start

Requirements: Node.js 22 or newer.

```bash
git clone <repository-url>
cd voltstream
npm start
```

Open [http://localhost:3000](http://localhost:3000), select a motor, then use **Fault Lab** to inject a controlled 30-second failure.

No `npm install` is required because the MVP uses only Node.js built-in modules.

## Architecture

```mermaid
flowchart LR
    A["Three-phase motor simulator"] -->|"50 samples/s"| B["Telemetry store"]
    A --> C["Rule-based fault detector"]
    C --> B
    B --> D["REST API"]
    B --> E["SSE event hub"]
    D --> F["Operations dashboard"]
    E --> F
    F -->|"Fault injection"| A
```

The code is split by responsibility so each MVP component can later be replaced independently:

| Component | Responsibility | Planned production evolution |
| --- | --- | --- |
| `simulator.js` | Motor model and controlled faults | ESP32/STM32 edge agent over MQTT |
| `detector.js` | Explainable threshold detection | Statistical and ML anomaly ensemble |
| `store.js` | Bounded hot history and offline detection | Distributed cache if scale requires it |
| `persistent-store.js` | SQLite WAL time-series persistence | TimescaleDB with retention policies |
| `metrics.js` | Throughput and latency instrumentation | Prometheus/OpenTelemetry export |
| `event-hub.js` | Live SSE fan-out | MQTT/Kafka plus scalable gateway |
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
| `GET` | `/api/events` | Live SSE telemetry stream |
| `POST` | `/api/faults` | Inject a supported controlled fault |
| `DELETE` | `/api/faults/:id` | Stop an injected fault immediately |

Example:

```bash
curl -X POST http://localhost:3000/api/faults \
  -H 'content-type: application/json' \
  -d '{"deviceId":"motor-001","type":"phase_loss","durationSeconds":30}'
```

## Configuration

```bash
PORT=8080 DEVICE_COUNT=100 SAMPLE_INTERVAL_MS=500 npm start
```

| Variable | Default | Bounds |
| --- | ---: | ---: |
| `PORT` | `3000` | valid TCP port |
| `DEVICE_COUNT` | `50` | 1–1000 |
| `SAMPLE_INTERVAL_MS` | `1000` | minimum 250 ms |
| `DB_PATH` | `data/voltstream.db` | writable SQLite path |
| `PERSIST_INTERVAL_MS` | `5000` | minimum 1000 ms in the server |
| `RETENTION_HOURS` | `24` | minimum 1 hour |

## Quality checks

```bash
npm run check
npm test
```

The tests cover fault classification, fault expiry and recovery, bounded history, alert de-duplication, REST validation, and static dashboard delivery. GitHub Actions runs the same checks for every push and pull request.

## Roadmap

- [x] Real-time simulator, dashboard, explainable detector, and fault lab
- [x] Persist downsampled time series and alerts in SQLite WAL mode
- [x] Detect device disconnects and expose pipeline performance metrics
- [ ] Add alert acknowledgements and migrate the storage adapter to TimescaleDB
- [ ] Add MQTT ingestion with device identity and offline detection
- [ ] Benchmark throughput and p95/p99 end-to-end latency
- [ ] Train anomaly models against normal-only windows and compare against rules
- [ ] Connect an ESP32 plus current/temperature sensors
- [ ] Deploy a public read-only demo and publish a short engineering report

## Safety and scope

All readings are synthetic. VoltStream is an educational portfolio project, not a safety-rated monitoring or motor-protection system. Never connect experimental circuits directly to mains or three-phase power.

## License

[MIT](LICENSE)
