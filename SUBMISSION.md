# Yubi Sentinel — Autonomous Fixed-Income Portfolio Management System (Problem 5)

- **Candidate Name:** Ishaan Mittal
- **Institution & Registration Number:** Vellore Institute of Technology, Bhopal | `23BAI10462`
- **GitHub Repository:** `https://github.com/kalicharm21/yubi-sen`
- **Target Commit Hash:** `381d77b`

---

## 1. Problem Definition & Solution Overview
Institutional fixed-income desks govern multi-client bond portfolios bound by strict legal mandates (credit floors, issuer/sector caps, duration corridors, liquidity buffers, and excluded issuers) under shifting interest rates, credit downgrades, and client withdrawals. Yubi Sentinel solves **Problem 5 (Autonomous Portfolio Management System)** by managing **50 independent institutional accounts (`CLI-001`..`CLI-050`)** across a reproducible **730-day horizon** with **zero executed compliance breaches**, isolating untrusted AI advisory reasoning from deterministic financial mathematics and atomic SQLite WAL settlement.

---

## 2. Core Architecture & User Interface
1. **Deterministic Quantitative Core (`src/engines/`):** Computes bond pricing (`ACT/365`, `ACT/360`, `30/360`), cached coupon schedules, Newton-Raphson YTM with bisection fallback, mark-to-market NAV, constraint-projected portfolio optimisation, 95%/99% VaR/CVaR, 8 deterministic stress tests, LCR liquidity ladders, and pro-rata cross-client supply coordination (`src/coordination/`).
2. **13-Rule Independent Compliance Gate + `SAFE_HALT`:** Every order—human, optimiser, or AI-proposed—must pass 13 deterministic rules including systemic `RULE_13_SYSTEM_SAFE_HALT` before modifying cash or holdings.
3. **Five-Agent Groq Governance (`src/ai/groq-provider.ts`, `src/agents/`):** `MANDATE_INTELLIGENCE_AGENT`, `INVESTMENT_STRATEGY_AGENT`, `CREDIT_RISK_INTELLIGENCE_AGENT`, `LIQUIDITY_RECOVERY_AGENT`, and adversarial `INDEPENDENT_REVIEW_AGENT` execute exclusively via `groq-sdk` (`openai/gpt-oss-20b`) in read-only advisory mode with strict Zod output validation and deterministic offline fallbacks.
4. **13-Page Institutional Workbench (`src/client/`):** Built in React 19, Tailwind CSS, and Recharts covering Overview KPIs, 50 Clients, Portfolio Detail, Mandates, Instruments, Analytics, Risk Stress Testing, Liquidity, Compliance, Orders, Simulation Centre (`SAFE_HALT` control), Agent Activity Centre, and Double-Entry Audit Ledger.


---

## 3. Verified Quantitative & Simulation Results (`seed=20260101`, `LIVE_GROQ_AI`)
Executed via isolated evaluation (`npx tsx src/simulation/cli/evaluate.ts` against `./data/eval/yubi-sentinel-eval.db`):
- **Total Evaluation Runtime:** **36.50 s** (`19.17 s` 730-day simulation step + 25 live Groq agent calls + full invariant verification; well within the `< 180 s` limit).
- **Portfolio Growth:** **INR 1,225,632,610.49 -> INR 1,306,296,133.58** (+6.58% across tightening, credit stress, easing, and issuer downgrade regimes).
- **Execution & Compliance Discipline:** **1,659** orders executed, **769** unsuitable/constrained orders blocked pre-trade across **31,564** compliance checks, and **0 executed compliance breaches**.
- **AI & Ledger Integrity:** **25** live Groq invocations with **0 fallbacks**, balanced double-entry journals (`SUM(debit) === SUM(credit)`), full cash-to-ledger reconciliation across all 50 accounts, and **2,435** valid SHA-256 hash-chained audit events.

---

## 4. Reproducibility, Controls & Trade-Offs
- **Verification Commands:** `npm ci`, `npm run lint` (`tsc --noEmit`), `npm run build`, `npm test` (13/13 Vitest suites, 46/46 tests), `npm run test:e2e` (Playwright Chromium walk of all 13 pages), and `make run`.
- **Concurrency & Security:** SQLite `IMMEDIATE` transactions, `portfolios.state_version` optimistic locking, `idempotency_key` deduplication, server-side `GROQ_API_KEY` isolation with `gsk_*` redaction, and `<UNTRUSTED_PORTFOLIO_DATA>` prompt-injection fencing.
- **Architectural Trade-Off & Environment Note:** SQLite WAL provides serializable single-node transactions without external database infrastructure; scaling to 500+ concurrent desks would partition ledger writes onto PostgreSQL with async agent queues. Docker (`node:22.23.5-bookworm-slim` + `npm ci`) is configured in `Dockerfile` and was not executed locally due to absence of a local Docker daemon on Windows.

---

## 5. AI Assistance Audit Log
- **Tools & Runtime Boundary:** AI coding assistants were used during development for scaffolding, refactoring, test authoring, and documentation review, while runtime AI executes exclusively via `groq-sdk` (`openai/gpt-oss-20b`) on the Express backend (`src/ai/groq-provider.ts`), strictly isolated from deterministic pricing, compliance, and settlement engines.
- **Human Engineering Verification:** Deprecated Groq model defaults (`llama-3.3-70b-versatile` / `llama-3.1-8b-instant`) were diagnosed against Groq's `/v1/models` catalog and updated to `openai/gpt-oss-20b`; the server entrypoint was consolidated under `src/server/server.ts`; and all 14 evaluation invariants, 46 unit/integration/security tests, and 13 Playwright E2E views were directly executed and verified.