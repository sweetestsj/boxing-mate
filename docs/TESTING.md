# Boxing Mate Testing Guide

## Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Run TypeScript strict type-checking (`tsc --noEmit`) with `noUnusedLocals` and `noUnusedParameters` |
| `npm test` | Run all unit and component tests once (`vitest run`) |
| `npm run test:watch` | Run Vitest in interactive watch mode |
| `npm run build` | Run typecheck and build production bundle (`tsc --noEmit && vite build`) |
| `npm run dev` | Start Vite local development server |
| `npm run preview` | Preview built production bundle locally |

## Test Layers

1. **Core Pure Unit Tests (`src/core/__tests__/`)**
   - Test pure domain logic (`settings.ts`, `types.ts`, and upcoming heuristics, scheduler, timer, voice, and summary modules).
   - Must not require DOM globals, `window`, or real wall-clock timers.
   - Use explicit, deterministic inputs and fake `StorageLike` / adapter implementations.

2. **UI & Runtime Integration Tests (`src/__tests__/`, `src/components/__tests__/`, `src/runtime/__tests__/`)**
   - Executed in Vitest with `jsdom` environment configured in `vite.config.ts` and `src/test/setup.ts`.
   - Uses `@testing-library/react` and `@testing-library/jest-dom` matchers with deterministic `cleanup()` in `afterEach`.
   - Browser hardware APIs (camera `MediaStream`, MediaPipe WASM, Web Speech `speechSynthesis`, Web Audio) are stubbed only at the `src/runtime/` adapter boundary—never inside `src/core/`.

## Determinism & Hygiene Rules

- **No core mocking**: Never mock `src/core/` modules when testing core logic or UI integration.
- **Injectable clocks & time**: Pass explicit `timestampMs` values or injectable clock callbacks rather than calling `Date.now()` or real `setTimeout` sleeps in core logic.
- **Adversarial & boundary coverage**: Settings and parser tests must explicitly cover `null`/`undefined`, wrong types, `NaN`/`Infinity`, out-of-range values, legacy schema migration, dangerous URL schemes, storage exceptions, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- **Clean state between tests**: Clear `localStorage` or per-test fakes in `beforeEach` and rely on `afterEach(cleanup)` in `src/test/setup.ts`.

## Continuous Integration

`.github/workflows/ci.yml` runs on every `push` to `main` and every `pull_request` using Node.js 22:

1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. `npm run build`
