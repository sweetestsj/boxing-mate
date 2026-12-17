# Boxing Mate

Real-time on-device voice boxing coach PWA with optional server-side LLM cornerman breakdowns.

## Quick Start — Mac mini + Tailscale Funnel (Docker Compose)

Clone into `~/projects`, build & start Boxing Mate on `127.0.0.1:5852`, and expose it under `/boxing-mate` on your shared Tailscale Funnel HTTPS port (`443`) so mobile Safari/Chrome get camera and Web Speech permissions alongside any other apps on the same Mac mini:

```bash
mkdir -p ~/projects && cd ~/projects
git clone https://github.com/sweetestsj/boxing-mate.git
cd boxing-mate
cp .env.example .env # optional: add LLM (GEMINI_API_KEY / OPENAI_API_KEY) and TTS (LOCAL_TTS_URL / ELEVENLABS_API_KEY / OPENAI_API_KEY)
docker compose up -d --build
tailscale funnel --bg --set-path /boxing-mate 5852
```

Then open `https://<mac-mini>.ts.net/boxing-mate/` on your phone (or `http://127.0.0.1:5852/boxing-mate/` directly on the Mac mini).

- **Tailscale `--set-path` & Direct Localhost Compatibility**: `tailscale funnel --bg --set-path /boxing-mate 5852` (or `tailscale serve --bg --set-path /boxing-mate 5852` for tailnet-only private HTTPS) strips `/boxing-mate` before forwarding to `127.0.0.1:5852`, whereas direct localhost access (`http://127.0.0.1:5852/boxing-mate/`) keeps `/boxing-mate`. The Node server cleanly handles BOTH `/boxing-mate/*` and already-stripped `/*` routes with zero redirect loops, and keeps `GET /api/health` + `GET /boxing-mate/api/health` returning `200 OK` (preserving Docker `HEALTHCHECK`).
- Works out of the box even without a `.env` file (`env_file` is `required: false`).
- Multi-stage `node:22-alpine` image runs as non-root `node` with zero runtime `node_modules`, built-in `/api/health` Docker `HEALTHCHECK`, and `restart: unless-stopped`.
- Container listens on `HOST=0.0.0.0:5852` internally while publishing `127.0.0.1:5852:5852` on the Mac mini host so only localhost / Tailscale can reach it.
- **Root Mounting Override (Optional)**: Set `BASE_PATH=/` and `VITE_BASE_PATH=/` if you ever want to serve Boxing Mate at `/` instead of `/boxing-mate/`.
- **Free Unlimited Local Neural TTS (`kokoro` profile)**: Start the bundled Kokoro TTS container on `127.0.0.1:8880` alongside Boxing Mate for \$0 unlimited HD coaching voices (`Championship Hype`, `Iron Viper`, `Philly Cornerman`, `Ring Professor`, `No-Mercy Drill`, `Flow Counterpuncher`):
  ```bash
  docker compose --profile kokoro up -d
  ```
  Then set `LOCAL_TTS_URL=http://kokoro-tts:8880/v1/audio/speech` in `.env` (or `http://127.0.0.1:8880/v1/audio/speech` when running natively without Docker). Short live cues (`<= 160` chars) are also LRU-cached on the server to minimize latency and stretch ElevenLabs Free tier limits.

### Docker Compose Dev Mode (Option B Live Reload on Port `5852`)

Use the optional `dev` profile (`boxing-mate-api-dev` + `boxing-mate-web-dev`) to run Vite HMR on `127.0.0.1:5852/boxing-mate/` proxying both `/boxing-mate/api/*` and `/api/*` to the Node API server (`boxing-mate-api-dev:5853`):

```bash
# Stop the default production container first if running on port 5852
docker compose down
docker compose --profile dev up --build boxing-mate-web-dev
tailscale funnel --bg --set-path /boxing-mate 5852
```

> Note: Pass `boxing-mate-web-dev` (or `boxing-mate-api-dev boxing-mate-web-dev`) with `--profile dev` so Docker Compose starts only the `dev` profile services via `depends_on` without starting the default `boxing-mate` production service on the same host port `5852`.

## Native Development (Without Docker)

```bash
npm install
cp .env.example .env # optional: add LLM (GEMINI_API_KEY / OPENAI_API_KEY) and TTS (LOCAL_TTS_URL / ELEVENLABS_API_KEY / OPENAI_API_KEY)
```

### Mac mini + Tailscale Option B (Vite HMR + API Proxy on Port `5852`)

Run the API backend on `127.0.0.1:5853` and Vite dev server on `127.0.0.1:5852` (serves `/boxing-mate/` and proxies `/boxing-mate/api/*` and `/api/*` to `:5853`), then expose `/boxing-mate` over Tailscale Funnel HTTPS:

```bash
# Terminal 1 — Node API server on 127.0.0.1:5853
npm run dev:server

# Terminal 2 — Vite dev server on 127.0.0.1:5852 (base /boxing-mate/, allowedHosts: ['.ts.net'])
npm run dev

# Terminal 3 (or background) — expose via Tailscale Funnel HTTPS
tailscale funnel --bg --set-path /boxing-mate 5852
```

### Production Single-Process Server (Port `5852`)

Build both the frontend bundle (`dist/`) and zero-dependency Node server (`dist-server/`), then serve both static PWA assets and API routes (`/boxing-mate/*` and stripped `/*`) from `127.0.0.1:5852`:

```bash
npm run build
npm start
tailscale funnel --bg --set-path /boxing-mate 5852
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
