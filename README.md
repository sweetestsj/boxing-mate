# Boxing Mate

Real-time on-device voice boxing coach PWA with optional server-side LLM cornerman breakdowns.

## Quick Start — Mac mini + Tailscale (Docker Compose)

Run Boxing Mate on `127.0.0.1:5852` with a single command and expose it over Tailscale HTTPS so mobile Safari/Chrome get camera and Web Speech permissions:

```bash
cp .env.example .env # optional: add LLM (GEMINI_API_KEY / OPENAI_API_KEY) and TTS (LOCAL_TTS_URL / ELEVENLABS_API_KEY / OPENAI_API_KEY)
docker compose up -d --build
tailscale serve --bg 5852
```

- Works out of the box even without a `.env` file (`env_file` is `required: false`).
- Multi-stage `node:22-alpine` image runs as non-root `node` with zero runtime `node_modules`, built-in `/api/health` Docker `HEALTHCHECK`, and `restart: unless-stopped`.
- Container listens on `HOST=0.0.0.0:5852` internally while publishing `127.0.0.1:5852:5852` on the Mac mini host so only localhost / Tailscale Serve can reach it.
- **Local Mac mini TTS**: `docker-compose.yml` maps `host.docker.internal:host-gateway`. To reach a Kokoro/Piper/OpenAI-compatible TTS server running on the Mac mini host, set `LOCAL_TTS_URL=http://host.docker.internal:8880/v1/audio/speech` in `.env`.

### Docker Compose Dev Mode (Option B Live Reload on Port `5852`)

Use the optional `dev` profile (`boxing-mate-api-dev` + `boxing-mate-web-dev`) to run Vite HMR on `127.0.0.1:5852` proxying `/api/*` to the Node API server (`boxing-mate-api-dev:5853`):

```bash
# Stop the default production container first if running on port 5852
docker compose down
docker compose --profile dev up --build boxing-mate-web-dev
tailscale serve --bg 5852
```

> Note: Pass `boxing-mate-web-dev` (or `boxing-mate-api-dev boxing-mate-web-dev`) with `--profile dev` so Docker Compose starts only the `dev` profile services via `depends_on` without starting the default `boxing-mate` production service on the same host port `5852`.

## Native Development (Without Docker)

```bash
npm install
cp .env.example .env # optional: add LLM (GEMINI_API_KEY / OPENAI_API_KEY) and TTS (LOCAL_TTS_URL / ELEVENLABS_API_KEY / OPENAI_API_KEY)
```

### Mac mini + Tailscale Option B (Vite HMR + API Proxy on Port `5852`)

Run the API backend on `127.0.0.1:5853` and Vite dev server on `127.0.0.1:5852` (proxies `/api/*` to `:5853`), then expose `5852` over Tailscale HTTPS:

```bash
# Terminal 1 — Node API server on 127.0.0.1:5853
npm run dev:server

# Terminal 2 — Vite dev server on 127.0.0.1:5852 (allowedHosts: ['.ts.net'])
npm run dev

# Terminal 3 (or background) — expose via Tailscale HTTPS
tailscale serve --bg 5852
```

### Production Single-Process Server (Port `5852`)

Build both the frontend bundle (`dist/`) and zero-dependency Node server (`dist-server/`), then serve both static PWA assets and `/api/*` from `127.0.0.1:5852`:

```bash
npm run build
npm start
tailscale serve --bg 5852
```

### Preview Mode

```bash
npm run preview
```

## Verification

```bash
npm run typecheck
npm test
npx vitest run src/core/__tests__ --environment node
npm run build
```

## Documentation

- [Architecture](docs/architecture.md)
- [Testing Guide](docs/TESTING.md)
