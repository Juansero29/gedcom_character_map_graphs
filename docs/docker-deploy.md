# Deploying xray-companion with Docker

The xray-companion service runs as two Docker containers:

- **companion** — Node/Express server serving the graph website
- **https** — Caddy reverse proxy with DuckDNS TLS (port 3443)

## Prerequisites

- Docker and Docker Compose installed
- The repository cloned at `x-ray/`

## Build and run

From the `xray-companion` directory:

```bash
cd xray-companion
docker compose build
docker compose up -d
```

This builds both images and starts both containers in detached mode.

## What gets exposed

| Container | Port (host) | Internal port | Purpose |
|-----------|-------------|---------------|---------|
| companion | `COMPANION_HOST_PORT` (default `3010`) | `3000` | Graph website API + static files |
| https | `3443` | `443` | Caddy TLS reverse proxy |

The companion port is controlled by the `COMPANION_HOST_PORT` environment variable (default `3010`).

## Environment variables

Set these before running `docker compose up`:

| Variable | Default | Description |
|----------|---------|-------------|
| `COMPANION_HOST_PORT` | `3010` | Host port mapped to the companion container's 3000 |
| `COMPANION_TOKEN` | *(auto-generated)* | Live-companion bearer token. If unset, a random token is generated on first start and stored in `data/companion.json` |
| `PORT` | `3000` | Internal port the Express server listens on |
| `NODE_ENV` | `production` | Node environment |
| `KOREADER_ADB_SERIAL` | *(empty)* | ADB device serial for KOReader tablet import |

Example `.env`:

```env
COMPANION_HOST_PORT=3010
COMPANION_TOKEN=my-secret-token
KOREADER_ADB_SERIAL=ABC123DEF
```

Create it as `.env` in `xray-companion/` — `docker compose` picks it up automatically.

## Volumes

| Container | Host path | Container path | Purpose |
|-----------|-----------|----------------|---------|
| companion | `./data` | `/app/data` | Persists companion config (`companion.json`) and live sync state (`data/live/`) |
| companion | `./public/ged` | `/app/public/ged` | The demonstration library. Edits made on the website are written to these files, so they show up in git |

The `data/` directory is mounted so token state and live session data survive container recreation.

## Rebuilding after code changes

If you edit `public/graph.js`, `server.js`, or any other file, rebuild and restart:

```bash
docker compose build
docker compose up -d
```

The Dockerfile copies `public/` into the image, so frontend changes require a rebuild to take effect.

## Checking status

```bash
docker compose ps
docker compose logs -f companion
```

## Stopping

```bash
docker compose down
```

## Notes

- The `https` container builds Caddy with the DuckDNS DNS challenge plugin (`caddy/duckdns.env` provides credentials). It depends on `companion` being healthy.
- On first start, if `COMPANION_TOKEN` is not set, the companion generates a random token and persists it to `data/companion.json`. The token is printed (hidden) in the container logs.
- The healthcheck hits `http://127.0.0.1:3000/` to confirm the Express server is up.
