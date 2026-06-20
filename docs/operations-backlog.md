# Operations Backlog

## GitHub CLI Setup

Recommended Windows setup:

```powershell
winget install --id GitHub.cli
gh --version
gh auth login
gh auth status
```

Do not commit GitHub tokens, `.env` files, `GH_TOKEN`, credentials, or secrets.
Use browser/credential-manager auth or the local user environment only.

## Future Observability Baseline

BullMQ is not a durable audit log. PostgreSQL should hold only low-volume
business lifecycle events. High-volume runtime/debug logs should go to a log
drain later, preferably Grafana Loki / OpenTelemetry Collector rather than
OpenSearch by default or RAM-backed storage.

Minimum future metrics/logs:

- queue depth
- active jobs
- failed jobs
- stalled jobs
- retry count
- processing duration by step
- worker memory usage
- fallback count
- package generation failures
- viewer readiness failures
