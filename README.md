# homelab-status

Public, read-only status page for my homelab.

![Status page](docs/desktop.png)

- Overall state at a glance, details on demand
- Host telemetry for the Proxmox node and the monitoring Pi: temperature, CPU, memory, storage, backups, SMART
- Services grouped by area with a 60-minute timeline, response time and 24 h availability
- Per-service inspector: response-time chart, time cursor (mouse, touch, keyboard), raw samples
- Search (`/`), incidents-only filter, light/dark theme, respects `prefers-reduced-motion`

## Architecture

```
Gatus (Raspberry Pi)     ─►  feed/feed.py  ─►  status.json ──┐
Proxmox host collector   ─►  wyse-health.json ───────────────┼─►  nginx  ─►  web/ (static)
Pi itself (/proc, /sys)  ─►  feed/feed.py  ─►  pi-health.json ┘
```

- **`web/`** Plain HTML, CSS and ES modules. No framework, no build step, no runtime dependencies.
- **`feed/feed.py`** Polls the local Gatus API every 30 s and writes a minimal, sanitized `status.json`. Only name, group, timestamp, up/down and latency are published. Hostnames, URLs and error messages never leave the box, enforced by a test. Python stdlib only, runs as a hardened systemd unit (`DynamicUser`, `ProtectSystem=strict`, 64 MB memory cap).
- **`feed/nginx-status.conf`** Serves the page and the JSON. The Gatus API is not exposed.

### Data integrity

The page only shows what was actually measured:

- No fresh sample for 3 minutes means **unknown**, not up.
- Gaps in charts are missing data and are not interpolated.
- On fetch errors the last known data stays visible with a warning. No current state is claimed.

## Run locally

```sh
python3 demo/serve.py
# → http://127.0.0.1:8000/status/home
```

`demo/` contains a real (trimmed) capture. The dev server shifts all timestamps to now so the page treats them as fresh.

## Tests

```sh
cd web  && node --test *.test.mjs              # 28 tests: data model, windows, charts, health parsing
cd feed && python3 -m unittest test_feed -v    # feed format, ordering, no internal data leaked
```

## Deploy

1. Set up [Gatus](https://github.com/TwiN/gatus) with grouped endpoints. Names ending in ` · INT` / ` · EXT` are merged into one service.
2. Copy `feed/feed.py` to `/opt/status-feed/` and install `feed/status-feed.service`. Configure via `GATUS_URL`, `GATUS_CONFIG`, `WYSE_HEALTH_URL`, `OUT_DIR`, `DNS_PROBE_NAME`.
3. Put `web/` in `/var/www/status/_status-ui/` and enable `feed/nginx-status.conf`.

The Proxmox host collector (`wyse-health.json`) is not part of this repo. Without it the host panel shows "no fresh data".

## How it was built

Built AI-first: I defined requirements, design and constraints, and reviewed the results; the code was written with AI coding agents (Claude, Codex). The UI text is German.

## License

MIT
