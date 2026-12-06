# Yubi Sentinel — Competition Submission Summary

## 1. Problem & Solution Overview
Yubi Sentinel solves **Problem 5 (Autonomous Portfolio Management System)** by engineering a deterministic fixed-income portfolio management platform governing **50 independent institutional client accounts** across a reproducible **730-day simulation** with **zero executed compliance breaches**. Financial mathematics, compliance enforcement, and atomic double-entry settlement run deterministically inside SQLite WAL, while five role-restricted **Groq AI agents** provide upstream advisory intelligence and independent governance review.

## 2. Core Architectural Innovation
Yubi Sentinel separates **untrusted advisory intelligence** from **authoritative deterministic execution**:
1. **Deterministic Quantitative Core:** Bond pricing (`ACT/365`, `ACT/360`, `30/360`), cached coupon schedules, Newton-Raphson YTM, mark-to-market NAV, constraint-projected optimisation, 95%/99% VaR/CVaR, 8 stress tests, liquidity LCR, and cross-client supply coordination.
2. **13-Rule Independent Compliance Gate + `SAFE_HALT`:** Every order—human, optimiser, or AI-proposed—must pass 13 hard rules including systemic `RULE_13_SYSTEM_SAFE_HALT` before touching cash or holdings.
3. **Five-Agent Groq Governance (`groq-sdk`):** `MANDATE_INTELLIGENCE_AGENT`, `INVESTMENT_STRATEGY_AGENT`, `CREDIT_RISK_INTELLIGENCE_AGENT`, `LIQUIDITY_RECOVERY_AGENT` (`llama-3.3-70b-versatile`), and adversarial `INDEPENDENT_REVIEW_AGENT` (`llama-3.1-8b-instant`) operate read-only with strict Zod output validation and deterministic offline fallbacks.

## 3. Verified Quantitative & Simulation Results (`make run`, `seed=20260101`)
- **Total Evaluation Runtime:** **14.44 s** (including TypeScript check, Vite production build, 730-day 50-account simulation, 5-client agent cohort review, and full invariant check; target `< 180 s`).
- **Portfolio Growth:** **INR 1,225,632,610.49 -> INR 1,306,296,133.58** (+6.58% across tightening, credit stress, easing, and issuer downgrade regimes).
- **Execution Discipline:** **1,659** orders executed, **769** unsuitable/constrained orders blocked pre-trade across **31,564+** compliance checks, **0 executed compliance breaches**.
- **Accounting & Audit Parity:** 100% balanced double-entry ledger, 100% cash-to-ledger reconciliation across all 50 accounts, and **2,435+** valid SHA-256 hash-chained audit events.

## 4. Reproducibility & Verification Commands
```bash
npm ci           # Clean pinned install (zero peer conflicts)
make run         # Build + isolated 730-day evaluation + invariant verification -> data/eval/evaluation-report.json
npm test         # Unit, integration, edge-case, invariant, security, concurrency & simulation suites
npm run test:e2e # Headless Chromium walk of all 13 UI pages
```

## 5. Key Engineering Controls
- **Concurrency & Idempotency:** SQLite `IMMEDIATE` transactions, `portfolios.state_version` optimistic locking, mandate-version pinning, and `idempotency_key` deduplication.
- **Security & Secret Hygiene:** Server-side `GROQ_API_KEY` only (redacted from error payloads, absent from frontend/logs), prompt-injection scrubbing and `<UNTRUSTED_PORTFOLIO_DATA>` fencing, CORS allowlists, Helmet headers, and parameterized queries.
- **Generalization:** `seedDatabase` supports arbitrary client cohorts (`clientCount`) and custom bond universes without degrading default `seed=20260101` determinism.

## 6. Known Environment Caveats
- Live Groq API completions (`tests/integration/live-groq.test.ts`) require supplying a valid `GROQ_API_KEY` at runtime; offline verification confirms deterministic fallbacks and schema rejection paths without fabricating token metrics.
- Containerized `docker build` was not executed directly inside the sandbox due to absence of a Docker daemon, though pinned `Dockerfile` (`node:22.23.5-bookworm-slim`) and clean `npm ci` + `npm run build` are verified.

---

## 7. AI Assistance Audit Log

- **Tools Used:** AI coding engine inside Google AI Studio Build (code generation, refactoring, debugging, test authoring, and documentation drafting).
- **Human / Engineering Ownership & Oversight:** Every generated domain engine, compliance invariant, SQL schema, API contract, and test assertion was verified directly by executing `tsc --noEmit`, `vite build`, `vitest`, Playwright Chromium E2E, and CLI evaluation scripts against SQLite WAL outputs.
- **Strict Grounding Policy:** No external LLM API keys were invented; offline deterministic runs are reported with `0` tokens and `FALLBACK` status rather than fabricated AI metrics, and unexecuted live-network/Docker checks are explicitly marked `NOT VERIFIED`.
- **Runtime AI Boundary:** Application runtime uses `groq-sdk` exclusively on the Express backend (`src/ai/groq-provider.ts`), isolated from deterministic accounting, compliance, and settlement engines.
