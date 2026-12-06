# Yubi Sentinel — Autonomous Fixed-Income Portfolio Management System
**Submitted by:** Ishaan Mittal (`23BAI10462`) — Vellore Institute of Technology, Bhopal

Yubi Sentinel is a competition-grade, mandate-driven autonomous fixed-income portfolio management platform built for the **Yubi Engineering Campus Challenge (Problem 5)**. It manages **50 independent institutional client accounts** across a reproducible **730-day (two-year) horizon** with **zero executed compliance breaches**, a double-entry financial ledger, a tamper-evident SHA-256 audit chain, systemic `SAFE_HALT` circuit-breaker enforcement, and a five-agent advisory system powered exclusively by **Groq (`groq-sdk`)**.

> **Central Engineering Principle:** All bond pricing, accrued interest, portfolio valuation, optimisation, risk/liquidity analytics, 13-rule compliance validation, `SAFE_HALT` circuit breaking, and atomic settlement are **100% deterministic and execute with zero dependency on external LLMs**.

---

## Table of Contents

1. [Problem Statement & Core Design](#1-problem-statement--core-design)
2. [Architecture & Repository Layout](#2-architecture--repository-layout)
3. [One-Command Evaluation (`make run`)](#3-one-command-evaluation-make-run)
4. [Quick Start & Clean Installation](#4-quick-start--clean-installation)
5. [Environment Configuration (Groq AI Only)](#5-environment-configuration-groq-ai-only)
6. [Client Archetypes & Versioned Mandates](#6-client-archetypes--versioned-mandates)
7. [Fixed-Income Quantitative Engines](#7-fixed-income-quantitative-engines)
8. [Compliance Engine & Systemic `SAFE_HALT`](#8-compliance-engine--systemic-safe_halt)
9. [Cross-Client Coordination & Atomic Execution](#9-cross-client-coordination--atomic-execution)
10. [Five-Agent Groq AI Governance Layer](#10-five-agent-groq-ai-governance-layer)
11. [Database Schema (20 Tables)](#11-database-schema-20-tables)
12. [REST API Reference](#12-rest-api-reference)
13. [13-Page Institutional Dashboard](#13-13-page-institutional-dashboard)
14. [730-Day Simulation Lifecycle](#14-730-day-simulation-lifecycle)
15. [Verified Benchmark & Simulation Metrics](#15-verified-benchmark--simulation-metrics)
16. [Automated Testing Across 8 Suites](#16-automated-testing-across-8-suites)
17. [Security & Prompt-Injection Hardening](#17-security--prompt-injection-hardening)
18. [Docker Deployment](#18-docker-deployment)
19. [Documentation Index & Troubleshooting](#19-documentation-index--troubleshooting)

---

## 1. Problem Statement & Core Design

- **Mandate-First Governance:** Every account (`CLI-001`..`CLI-050`) carries an immutable, SHA-256 hashed `mandate_versions` record governing allowed asset classes, credit floor, issuer/sector/single-holding concentration, duration corridor, liquidity floor, cash reserve ratio, and excluded issuers.
- **Deterministic Core, Advisory AI:** Groq-powered agents interpret mandates, propose rebalancing trades, flag credit deterioration, guard cash liquidity, and conduct independent review—but **never** touch database balances or bypass compliance. Every proposal flows through Zod validation, cross-client coordination, and the deterministic 13-rule compliance gate (`evaluateOrderCompliance`).

---

## 2. Architecture & Repository Layout

```text
yubi-sentinel/
├── Makefile                    # Single-command `make run`, `make run-ai`, `make build`, `make test`
├── Dockerfile                  # Pinned Node 22.23.5 production image (`npm ci`)
├── docker-compose.yml          # Containerized runtime + persistent SQLite volume
├── package.json                # Exact pinned dependencies (no ^ ranges, no Gemini runtime)
├── package-lock.json           # Deterministic lockfile
├── README.md                   # Complete engineering documentation
├── SUBMISSION.md               # Concise competition summary & AI Assistance Audit Log
├── docs/                       # Architecture, API, DB, Testing, Performance, Readiness Report
├── src/
│   ├── shared/                 # Financial constants, Zod API schemas, domain TypeScript types
│   ├── server/                 # Express app (`index.ts`), entrypoint (`server.ts`), Zod env config, security middleware, mandates
│   ├── api/                    # Versioned REST router (`/api/v1/*`) & simulation loop controller
│   ├── database/               # SQLite WAL DDL (`connection.ts`) & parameterized seeding (`seed-data.ts`)
│   ├── engines/                # Bond pricing, valuation, optimisation, risk, liquidity, compliance, execution
│   ├── coordination/           # Multi-client constrained-supply pro-rata allocator
│   ├── simulation/             # 730-day deterministic scheduler + CLI tools (`seed`, `evaluate`, `verify-invariants`)
│   ├── audit/                  # Append-only SHA-256 hash-chained audit trail
│   ├── ai/                     # Shared `groq-sdk` provider, retries, Zod guard, secret redaction, input sanitizer
│   ├── agents/                 # 5 role-restricted agents + event-driven orchestrator
│   └── client/                 # 13-page React 19 + Tailwind CSS + Recharts institutional SPA
└── tests/
    ├── unit/                   # Bond pricing, engines, AI provider & 5 agents, frontend SSR
    ├── integration/            # Offline REST API, SAFE_HALT, and gated live-Groq integration
    ├── edge-cases/             # Zero holdings, matured bonds, stale data, cash boundaries
    ├── invariants/             # fast-check property tests & empirical ledger/compliance/AI invariants
    ├── security/               # SQLi, CORS, secret non-exposure, prompt injection defense
    ├── concurrency/            # Idempotency replay, optimistic state_version, supply races
    ├── simulation/             # Seed reproducibility, unseen cohorts, adversarial regimes
    └── e2e/                    # Playwright headless Chromium walk of all 13 UI pages
```

---

## 3. One-Command Evaluation (`make run`)

Run the clean build, isolated 730-day evaluation database (`./data/eval/yubi-sentinel-eval.db`), multi-agent cohort check, and full invariant suite with one command:

```bash
make run
```

- Builds production bundle (`tsc --noEmit` + `vite build`).
- Executes `src/simulation/cli/evaluate.ts` against an isolated database (`./data/eval/yubi-sentinel-eval.db`, keeping `./data/generated/` untouched).
- Emits `./data/eval/evaluation-report.json` and exits non-zero if any invariant fails or runtime exceeds 180 seconds.
- To evaluate with live Groq inference enabled (`GROQ_API_KEY` required): `make run-ai`.

---

## 4. Quick Start & Clean Installation

Prerequisites: **Node.js `22.23.5`** (or `20+` LTS), **npm `10.x`**, `python3`/`make`/`g++` for `better-sqlite3`.

```bash
npm ci
npm run lint
npm run build
npm run demo     # Seeds Day 0, runs 730 days on ./data/generated/yubi-sentinel.db, verifies invariants
npm run dev      # Unified Express API + Vite React SPA on http://localhost:3000
```

---

## 5. Environment Configuration (Groq AI Only)

All Groq requests execute strictly server-side; `GROQ_API_KEY` is never exposed to React or `VITE_*` variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | *(optional)* | Server-side Groq API secret (blank/unset runs offline deterministic mode) |
| `GROQ_ENABLED` | `true` | Enables Groq calls when `GROQ_API_KEY` is configured |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Primary reasoning model for Mandate, Strategy, Risk & Liquidity agents |
| `GROQ_REVIEW_MODEL` | `openai/gpt-oss-20b` | Independent review model for `INDEPENDENT_REVIEW_AGENT` |
| `SERVER_PORT` | `3000` | HTTP server port |
| `DATABASE_PATH` | `./data/generated/yubi-sentinel.db` | SQLite WAL database path |
| `SIMULATION_SEED` | `20260101` | Deterministic PRNG seed |
| `SIMULATION_DAYS` | `730` | Simulation horizon length |

---

## 6. Client Archetypes & Versioned Mandates

- **50 Accounts (`CLI-001`..`CLI-050`, 10 per archetype):** `Conservative`, `Income-focused`, `Balanced`, `Growth-oriented`, and `Liquidity-focused`.
- `seedDatabase` also supports custom `clientCount` and `customInstruments` for out-of-sample generalization testing while preserving identical results for default `seed=20260101`.
- Mandate updates (`PUT /api/v1/clients/:id/mandate`) append a new immutable `mandate_versions` row with updated `policy_hash` and automatically expire open orders pinned to older mandate versions.

---

## 7. Fixed-Income Quantitative Engines

- **Bond Pricing (`src/engines/bond-pricing/`):** `ACT/365`, `ACT/360`, `30/360` accrued interest, backward-aligned coupon schedule caching, clean/dirty price, Newton-Raphson YTM with bisection fallback, Macaulay/modified duration, convexity, and DV01.
- **Portfolio Valuation (`src/engines/portfolio-valuation/`):** Daily mark-to-market NAV, unrealised/realised PnL, weighted duration, yield, liquidity, and drawdown tracking.
- **Portfolio Optimiser (`src/engines/portfolio-optimisation/`):** Constraint-projected allocation optimiser balancing yield, duration target, credit risk aversion, and turnover caps.
- **Risk & Liquidity (`src/engines/risk/`, `src/engines/liquidity/`):** Parametric & historical 95%/99% VaR/CVaR, DV01, issuer HHI, 8 deterministic stress scenarios, maturity ladder (`0-90d`..`5Y+`), LCR, and 30–730 day cashflow forecasts.

---

## 8. Compliance Engine & Systemic `SAFE_HALT`

`evaluateOrderCompliance` enforces **13 deterministic pre-trade rules** before any fill settles:
1. `RULE_01_SUITABILITY` · 2. `RULE_02_CREDIT_ELIGIBILITY` · 3. `RULE_03_ISSUER_CONCENTRATION` · 4. `RULE_04_SECTOR_CONCENTRATION` · 5. `RULE_05_DURATION_LIMIT` · 6. `RULE_06_CASH_AVAILABILITY` · 7. `RULE_07_LIQUIDITY_REQUIREMENT` · 8. `RULE_08_INSTRUMENT_VALIDITY` · 9. `RULE_09_DATA_FRESHNESS` · 10. `RULE_10_MANDATE_VERSION` · 11. `RULE_11_PORTFOLIO_STATE_VERSION` · 12. `RULE_12_DUPLICATE_ORDER` · 13. **`RULE_13_SYSTEM_SAFE_HALT`** (blocks all orders and simulation steps whenever `simulation_runs.status === 'SAFE_HALT'`).

---

## 9. Cross-Client Coordination & Atomic Execution

- `coordinateProposedOrders` resolves supply contention across clients fairly using priority-weighted pro-rata scaling and records `coordination_decisions`.
- `submitAndProcessOrder` runs inside SQLite `IMMEDIATE` transactions (`better-sqlite3`), enforces `idempotency_key` deduplication, posts balanced double-entry journals (`SUM(debit) === SUM(credit)`), increments `portfolios.state_version`, and appends SHA-256 hash-chained `audit_events`.

---

## 10. Five-Agent Groq AI Governance Layer

Five specialized agents (`src/agents/`) operate strictly upstream of coordination and compliance via `src/ai/groq-provider.ts` (`groq-sdk`):
1. `MANDATE_INTELLIGENCE_AGENT` — mandate interpretation & drift classification.
2. `INVESTMENT_STRATEGY_AGENT` — eligible-universe trade proposals.
3. `CREDIT_RISK_INTELLIGENCE_AGENT` — rating-floor & concentration alerts.
4. `LIQUIDITY_RECOVERY_AGENT` — cash-reserve & LCR protection proposals.
5. `INDEPENDENT_REVIEW_AGENT` (`GROQ_REVIEW_MODEL`) — adversarial pre-compliance `APPROVE` / `CHALLENGE` / `VETO` gate.

Every invocation and recommendation is persisted to `ai_invocations` and `agent_recommendations` with exact token counts, latency, input hash, and schema validation status. When Groq is disabled or unconfigured, deterministic fallbacks execute cleanly with zero fabricated tokens.

---

## 11. Database Schema (20 Tables)

SQLite WAL schema (`src/database/connection.ts`): `clients`, `mandates`, `mandate_versions`, `issuers`, `instruments`, `market_data`, `portfolios`, `holdings`, `cash_accounts`, `orders`, `executions`, `ledger_entries`, `market_events`, `simulation_runs`, `compliance_checks`, `audit_events`, `coordination_decisions`, `portfolio_snapshots`, `ai_invocations`, `agent_recommendations`. See [docs/DATABASE_SCHEMA.md](./docs/DATABASE_SCHEMA.md).

---

## 12. REST API Reference

Core endpoints under `/api/v1`:
- Portfolios & Clients: `/health`, `/clients`, `/clients/:id`, `/clients/:id/portfolio`, `/clients/:id/mandate`, `/clients/:id/optimise`, `/portfolios/summary`, `/portfolios/:id`
- Instruments, Risk, Liquidity & Compliance: `/instruments`, `/instruments/:id/pricing`, `/risk/overview`, `/risk/stress-test`, `/liquidity/overview`, `/compliance/overview`
- Orders, Simulation & Audit: `/orders`, `/simulation/status`, `/simulation/start`, `/simulation/pause`, `/simulation/resume`, `/simulation/reset`, `/simulation/step`, `/simulation/safe-halt`, `/simulation/events`, `/audit/events`
- Groq AI & Multi-Agent Governance: `/ai/health` *(never exposes secrets)*, `/ai/activity`, `/ai/review-client/:id`

See [docs/API_DOCUMENTATION.md](./docs/API_DOCUMENTATION.md).

---

## 13. 13-Page Institutional Dashboard

Built in React 19 + Tailwind CSS + Recharts (`src/client/`): Overview, All 50 Clients, Client Portfolio Detail, Investment Mandates, Instruments Universe, Portfolio Analytics, Risk Monitoring & Stress Testing, Liquidity Monitoring, Compliance Audit, Order Management, Simulation Centre (including `SAFE_HALT` circuit breaker), Agent Activity Centre, and Audit & Double-Entry Ledger.

---

## 14. 730-Day Simulation Lifecycle

Across `day = 1..730`, `advanceSimulationDays` evolves a Vasicek mean-reverting rate curve, shifts across `NORMAL`, `TIGHTENING` (Day 90), `CREDIT_STRESS` (Day 240), `EASING` (Day 420), and normalization (Day 580), applies single-issuer credit downgrades (Days 310 & 510), launches primary issuances every 45 days, settles scheduled coupons and maturities, funds client withdrawals without negative cash, rebalances every 15 days via cross-client coordination, and stores daily NAV/VaR/CVaR snapshots.

---

## 15. Verified Benchmark & Simulation Metrics

Measured via isolated evaluation (`npx tsx src/simulation/cli/evaluate.ts`, `seed=20260101`, 730 days, isolated SQLite DB, `LIVE_GROQ_AI` mode with `openai/gpt-oss-20b`):

| Metric | Verified Result |
| --- | --- |
| Isolated Evaluation Runtime (`evaluate.ts`, 730 days + 25 live Groq calls + invariants) | **36.50 s** (SLA `< 180 s`) |
| Seed + Day-730 AUM | **INR 1,225,632,610.49 -> INR 1,306,296,133.58** (+6.58%) |
| Orders Executed / Rejected Pre-Trade | **1,659 executed / 769 rejected** |
| Executed Compliance Breaches | **0** (across 31,564 rule evaluations) |
| Live Groq AI Invocations / Fallbacks | **25 invocations / 0 fallbacks** |
| Ledger & Cash Reconciliation | **Balanced** across all `tx_group_id`s & all 50 accounts |
| Audit Hash Chain | **2,435 SHA-256 events** verified intact |
---

## 16. Automated Testing Across 8 Suites

```bash
npm test         # Runs unit, integration, edge-cases, invariants, security, concurrency, simulation
npm run test:e2e # Runs Playwright Chromium browser suite across all 13 UI pages
```

Live Groq integration (`tests/integration/live-groq.test.ts`) is strictly gated on a real `GROQ_API_KEY` and skips cleanly when absent without fabricating API results. See [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md).

---

## 17. Security & Prompt-Injection Hardening

- Server-side `GROQ_API_KEY` isolation (never passed to browser/Vite/logs; secret patterns `gsk_*` redacted from errors).
- `helmet`, origin allowlist CORS, Express rate limiting (`600/min`), parameterized SQLite queries, and strict Zod request/response parsing.
- Prompt injection defense: suspicious directives scrubbed from untrusted telemetry and fenced inside `<UNTRUSTED_PORTFOLIO_DATA>` delimiters; malformed LLM JSON rejected by Zod and reverted to deterministic fallback.

---

## 18. Docker Deployment

```bash
docker compose up --build -d
curl -s http://localhost:3000/api/v1/health
```

`Dockerfile` pins `node:22.23.5-bookworm-slim` and installs cleanly via `npm ci`.

---

## 19. Documentation Index & Troubleshooting

- [SUBMISSION.md](./SUBMISSION.md) · [docs/GETTING_STARTED.md](./docs/GETTING_STARTED.md) · [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- [docs/API_DOCUMENTATION.md](./docs/API_DOCUMENTATION.md) · [docs/DATABASE_SCHEMA.md](./docs/DATABASE_SCHEMA.md) · [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md)
- [docs/PERFORMANCE_REPORT.md](./docs/PERFORMANCE_REPORT.md) · [docs/TROUBLESHOOTING.md](./docs/TROUBLESHOOTING.md) · [docs/COMPETITION_READINESS_REPORT.md](./docs/COMPETITION_READINESS_REPORT.md)
