# Getting Started with Yubi Sentinel

This guide covers everything required to install, configure, seed, run, test, and package Yubi Sentinel from a clean environment.

---

## 1. Prerequisites

| Tool | Recommended Version | Purpose |
| --- | --- | --- |
| **Node.js** | `22.23.5` (or `20+` LTS) | Backend runtime (`tsx server.ts`) and Vite frontend build |
| **npm** | `10.x` | Deterministic dependency installation via `package-lock.json` |
| **GNU Make** | `4.x` | Single-command evaluation (`make run`) |
| **C/C++ Build Tools** | `python3`, `make`, `g++` | Native compilation of `better-sqlite3` when needed |
| **Docker & Docker Compose** | `24.x` / `v2` *(optional)* | Containerized production deployment |

---

## 2. Clean Installation

```bash
# Install exact pinned dependencies cleanly (no --legacy-peer-deps required)
npm ci

# Verify TypeScript compilation
npm run lint
```

---

## 3. Environment Variables

Copy `.env.example` to `.env` when running locally (optional—safe defaults apply automatically):

```bash
cp .env.example .env
```

| Variable | Default | Description |
| --- | --- | --- |
| `GROQ_API_KEY` | *(unset)* | Optional server-side Groq API secret. Leave unset for offline deterministic execution. |
| `GROQ_ENABLED` | `true` | Enables Groq calls when `GROQ_API_KEY` is configured (`false` forces deterministic fallback). |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | Primary reasoning model for Mandate, Strategy, Risk, and Liquidity agents. |
| `GROQ_REVIEW_MODEL` | `llama-3.1-8b-instant` | Independent review model for `INDEPENDENT_REVIEW_AGENT`. |
| `SERVER_PORT` / `PORT` | `3000` | HTTP port (`SERVER_PORT` takes priority). |
| `NODE_ENV` | `development` | `development` mounts Vite SPA middleware; `production` serves `dist/`. |
| `CORS_ORIGIN` | `http://localhost:3000` | Allowed browser origins. |
| `DATABASE_PATH` | `./data/generated/yubi-sentinel.db` | SQLite WAL file path (`:memory:` supported in tests). |
| `SIMULATION_SEED` | `20260101` | Deterministic PRNG seed for market regimes, yields, and events. |
| `SIMULATION_START_DATE` | `2026-01-01` | ISO start date (`YYYY-MM-DD`) for Day 0. |
| `SIMULATION_DAYS` | `730` | Two-year simulation horizon length. |

> **Security Note:** Never put `GROQ_API_KEY` into `VITE_*` variables or frontend source files. All Groq SDK requests run exclusively on the Express backend.

---

## 4. One-Command Competition Evaluation (`make run`)

```bash
# Offline deterministic evaluation + TypeScript check + production build + isolated 730-day verification
make run
```

This creates an isolated evaluation database at `./data/eval/yubi-sentinel-eval.db`, writes `./data/eval/evaluation-report.json`, and exits non-zero if any financial, compliance, ledger, or audit invariant fails.

To run the same evaluation with live Groq API inference enabled:

```bash
export GROQ_API_KEY="gsk_..."
make run-ai
```

---

## 5. Interactive Server & 730-Day Demo Workflow

```bash
# Seed ./data/generated/yubi-sentinel.db, run 730 simulation days, and verify invariants
npm run demo

# Start unified Express API + 13-page React SPA on http://localhost:3000
npm run dev
```

For production builds serving static assets from `dist/`:

```bash
npm run build
NODE_ENV=production npm start
```

Verify server & AI provider health:

```bash
curl -s http://localhost:3000/api/v1/health
curl -s http://localhost:3000/api/v1/ai/health
```

---

## 6. Automated Testing

```bash
# Run unit, integration, edge-case, invariant, security, concurrency & simulation tests
npm test

# Run Playwright Chromium E2E across all 13 UI pages (with server listening on port 3000)
npx playwright install chromium
npm run test:e2e
```

---

## 7. Docker & Docker Compose

```bash
docker compose up --build -d
curl -s http://localhost:3000/api/v1/health
docker compose down
```
