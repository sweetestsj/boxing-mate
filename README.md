# Boxing Mate

Real-time on-device voice boxing coach PWA with optional server-side LLM cornerman breakdowns.

## Development

```bash
npm install
cp .env.example .env # optional: add LLM (GEMINI_API_KEY / OPENAI_API_KEY) and TTS (LOCAL_TTS_URL / ELEVENLABS_API_KEY / OPENAI_API_KEY)
```

### Mac mini + Tailscale Option B (Vite HMR + API Proxy on Port `5852`)

Run the API backend on `127.0.0.1:5853` and Vite dev server on `127.0.0.1:5852` (proxies `/api/*` to `:5853`), then expose `5852` over Tailscale HTTPS so mobile Safari/Chrome get camera & Web Speech permissions:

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
