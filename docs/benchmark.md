# MQTT full-pipeline benchmark

Benchmark date: 2026-07-11

VoltStream includes a reproducible local benchmark that measures the complete in-process telemetry path:

```text
parallel QoS 1 publishers
  → Aedes MQTT broker
  → wildcard subscriber
  → JSON/schema/topic identity validation
  → rule-based fault detection
  → bounded hot store
  → downsampled SQLite WAL persistence
```

## Reproduce

```bash
npm ci
npm run benchmark -- --devices 500 --publishers 4 --batch-size 50 --duration 5
npm run benchmark -- --devices 1000 --publishers 8 --batch-size 100 --duration 5
```

Each run creates an isolated broker and temporary SQLite database, waits for QoS 1 acknowledgements, drains received messages, prints a JSON report, and removes its temporary data.

## Test machine

| Property | Value |
| --- | --- |
| CPU | Apple M5, 10 logical CPUs |
| Memory | 16 GiB |
| OS | macOS / Darwin 25.5.0, arm64 |
| Node.js | v26.4.0 |
| MQTT | 3.1.1, QoS 1 |
| Persistence | SQLite WAL, 5-second per-device downsampling |

## Results

| Devices | Publishers | Sent / received | Delivery | Processed rate | p50 | p95 | p99 | Max | RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 500 | 4 | 404,050 / 404,050 | 100% | 80,108 msg/s | 34 ms | 52 ms | 62 ms | 85 ms | 362 MiB |
| 1,000 | 8 | 414,400 / 414,400 | 100% | 82,580 msg/s | 20 ms | 37 ms | 45 ms | 52 ms | 515 MiB |
| 1,000 | 8 | 415,800 / 415,800 | 100% | 82,859 msg/s | 20 ms | 36 ms | 48 ms | 53 ms | 517 MiB |

The repeated 1,000-device profile processed more than 82,500 messages per second with 100% observed delivery and 36–37 ms p95 end-to-end latency during the five-second local runs. All 1,000 unique devices reached the hot store and produced a persisted SQLite snapshot.

## Interpretation

- Delivery was complete in all published formal runs; the subscriber rejected zero payloads.
- The two 1,000-device runs produced similar throughput and p95 latency, which reduces the likelihood that the headline result is a one-off measurement.
- Larger batches improved amortization compared with the 500-device profile, so device count alone should not be interpreted as the cause of lower latency.
- Memory rose to approximately 517 MiB in the 1,000-device run because the benchmark retains latency observations and bounded per-device history for reporting.

## Limitations

These are short, local engineering measurements—not production capacity claims.

- Publishers, broker, subscriber, detection, and storage run in one Node.js process on one machine.
- There is no real network delay, TLS, authentication, or broker cluster.
- End-to-end timestamps use millisecond wall-clock resolution.
- SQLite is downsampled per device rather than receiving every MQTT message.
- The five-second duration does not reveal long-running thermal, memory, or retention behavior.

Future benchmark work should separate publishers and backend into different processes or hosts, add TLS and authentication, run for at least 30 minutes, export CPU profiles, and compare the embedded broker with Mosquitto or EMQX.

## Resume-ready statement

> Built a QoS 1 MQTT telemetry pipeline for 1,000 simulated industrial devices; processed 415,800 messages in a five-second local stress test at 82.9k msg/s with 100% observed delivery and 36 ms p95 latency, including validation, fault detection, hot-state updates, and downsampled SQLite persistence.
