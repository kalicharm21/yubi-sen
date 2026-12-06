# Troubleshooting Guide

Common environment, build, runtime, and browser-test issues and their exact fixes.

---

## 1. Port 3000 Conflict (`EADDRINUSE`) or Wrong Port in Dev vs Production

- **Symptom:** `listen EADDRINUSE: address already in use 0.0.0.0:8080` or dev server not reachable at `http://localhost:3000`.
- **Cause:** Some container runtimes inject `PORT=8080` into the environment.
- **Resolution:** `src/server/config/env.ts` prioritizes `SERVER_PORT`, and only reads `PORT` when `NODE_ENV=production`. In development (`npm run dev`), the server binds to port `3000` by default. Stop any stale listener or set `SERVER_PORT=3000`.

---

## 2. Vite HMR WebSocket Port Conflict (`24678`)

- **Symptom:** Vite fails startup with `Port 24678 is already in use` when running multiple Vite/test instances.
- **Resolution:** `src/server/index.ts` attaches Vite HMR directly to the existing Express `httpServer` (`hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer }`), eliminating standalone HMR port binding.

---

## 3. Clean `npm ci` Without Peer Dependency Flags

- **Symptom:** Historically, specifying a mismatched explicit `esbuild` devDependency caused peer conflicts with Vite 8.
- **Resolution:** `package.json` pins exact dependencies compatible with `vite@8.4.1` and Node `22.23.5`, and `package-lock.json` resolves cleanly with standard `npm ci` (no `--legacy-peer-deps` required).

---

## 4. `better-sqlite3` Native Compilation Failure

- **Symptom:** Error loading `better_sqlite3.node` (`MODULE_NOT_FOUND` or ELF/ABI mismatch after switching Node versions).
- **Resolution:**
  1. Ensure `python3`, `make`, and `g++` (or Xcode Command Line Tools on macOS / Build Tools on Windows) are installed.
  2. Rebuild native bindings:
     ```bash
     npm rebuild better-sqlite3
     ```

---

## 5. Playwright Chromium Binary Not Found (`test:e2e`)

- **Symptom:** `browserType.launch: Executable doesn't exist at .../chrome-headless-shell`.
- **Resolution:**
  - On a local developer workstation:
    ```bash
    npx playwright install chromium
    ```
  - Or point Playwright to a pre-installed headless binary via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chrome-headless-shell`. Ensure `npm run dev` (or `npm start`) is running on `http://127.0.0.1:3000` before executing `npm run test:e2e`.

---

## 6. Running Without `GROQ_API_KEY` or Live Groq Rate Limits

- **Symptom:** Verifying behavior when `GROQ_API_KEY` is unset, `GROQ_ENABLED=false`, or Groq returns HTTP `429`/`5xx`.
- **Behavior:** Expected and supported by design. All valuation, simulation, compliance, execution, ledger reconciliation, and dashboard views are 100% deterministic. The 5 agents log structured `FALLBACK` decisions in `ai_invocations` (`0` tokens, zero fabricated metrics) when Groq is unavailable, and `/api/v1/ai/health` reports `UNCONFIGURED` or `DISABLED` safely without leaking any key.
- **To enable live Groq reasoning:** Set `GROQ_API_KEY="gsk_..."` and `GROQ_ENABLED=true` in `.env` (server-side only; never use `VITE_GROQ_*`), then inspect `GET /api/v1/ai/health` or run `npm run test -- tests/integration/live-groq.test.ts`.

---

## 7. `SAFE_HALT` Circuit Breaker Blocks Orders or Simulation

- **Symptom:** Order submissions fail with `RULE_13_SYSTEM_SAFE_HALT` (`422`) or simulation step/start returns `SAFE_HALT`.
- **Resolution:** Inspect open alerts/compliance reasons on the **Simulation** or **Agent Activity** page, then call `POST /api/v1/simulation/safe-halt` with `{"engaged": false}` or click **Release SAFE_HALT** in the Simulation UI.

---

## 8. Stale Vite Dev Cache After Editing Frontend Files When `DISABLE_HMR=true`

- **Symptom:** Browser tests or page reloads reflect an older component version while `DISABLE_HMR=true` disables file watching.
- **Resolution:** Restart the dev server (`npm run dev`) so Vite middleware loads the updated module graph.
