# Testing & Verification Guide

Yubi Sentinel uses **Vitest** across unit, integration, edge-case, invariant/property, security, concurrency, and adversarial simulation directories, **Playwright** (live Chromium end-to-end verification across all 13 dashboard pages), and deterministic CLI **evaluation & invariant verifiers** (`src/simulation/cli/evaluate.ts` and `src/simulation/cli/verify-invariants.ts`).

---

## 1. Automated Test Suite Summary (All 8 `tests/` Directories)

| Suite | File | Scope |
| --- | --- | --- |
| **Bond Pricing Unit Tests** | `tests/unit/bond-pricing.test.ts` | Day-count (`ACT/365`, `30/360`, `ACT/ACT`), zero-coupon & coupon bonds, YTM Newton-Raphson inversion, duration/convexity/DV01 monotonicity, precomputed accrued parity |
| **Core Engine Unit Tests** | `tests/unit/engines.test.ts` | Portfolio valuation accounting, constrained optimiser feasibility, 8 risk stress scenarios, liquidity ladder & LCR, 13-rule compliance blocking |
| **AI & Multi-Agent Unit Tests** | `tests/unit/ai-and-agents.test.ts` | Role permission boundaries (`assertAgentPermission`), malformed AI JSON fallback via Zod, transient 429 retry backoff, 5-agent orchestrator & supply coordination, prompt injection fencing & `gsk_*` secret redaction |
| **Frontend Component Tests** | `tests/unit/frontend.test.tsx` | INR formatters, UI primitives (`Card`, `KpiStat`, `StatusLabel`, `EmptyState`), `DashboardLayout` 13-item navigation (`Agent Activity` included), `OverviewPage` SSR markup |
| **Simulation & Offline API Integration** | `tests/integration/lifecycle-and-api.test.ts` | Step-size trajectory invariance (`30d` vs `3x10d`), full Express REST lifecycle (`400`/`422`/`201`/`200`) with `GROQ_API_KEY` removed |
| **AI REST API & `SAFE_HALT` Integration** | `tests/integration/ai-api-and-safehalt.test.ts` | `/api/v1/ai/health` key isolation, `/api/v1/ai/review-client/:id` persistence & `/api/v1/ai/activity`, `SAFE_HALT` blocking orders (`RULE_13_SYSTEM_SAFE_HALT`) and simulation progression |
| **Gated Live Groq Integration** | `tests/integration/live-groq.test.ts` | Real Groq `models.list()`, live agent JSON invocation, token non-zero check (executes when `GROQ_API_KEY` is configured and `GROQ_ENABLED=true`, skips cleanly otherwise) |
| **Boundary & Edge-Case Tests** | `tests/edge-cases/edge-cases.test.ts` | Selling zero holdings, buying `MATURED` bonds, `RULE_09_DATA_FRESHNESS` stale data blocking, maturities/downgrades/withdrawals resilience, oversized cash-reserve breaches |
| **Empirical & Property Invariants** | `tests/invariants/empirical-invariants.test.ts` | `fast-check` randomized bond pricing monotonicity, 180-day multi-regime run + orchestrator + `SAFE_HALT` + double-entry ledger, cash reconciliation, hash chain, agent auditability |
| **Security & Input Hardening** | `tests/security/security.test.ts` | SQL injection attempts, disallowed CORS origin rejection, `GROQ_API_KEY` & `gsk_` non-leakage across `/api/v1/ai/health` and logs, prompt-injection stripping & strict Zod validation |
| **Concurrency & Idempotency** | `tests/concurrency/execution.test.ts` | Duplicate `idempotency_key` replay without double-debit, optimistic `state_version` race rejection, mandate update stale-order invalidation, balanced double-entry ledger, hash chain |
| **Unseen Cohort & Adversarial Simulation** | `tests/simulation/generalization-and-adversarial.test.ts` | Dynamic unseen 5-instrument / 15-client cohort seeding (`seedDatabase`), 340-day tightening, credit-stress, and downgrade adversarial simulation with zero breaches |
| **End-to-End Browser Suite** | `tests/e2e/dashboard.spec.ts` | Live Chromium navigation across all 13 pages, zero console/page/HTTP-500 errors, `BALANCED` ledger & `VERIFIED` hash chain, stress test, order submission, and 5-agent review trigger |

---

## 2. Running the Tests & Evaluation

```bash
# TypeScript strict typecheck (tsc --noEmit)
npm run lint

# Run all Vitest suites across unit, integration, edge-cases, invariants, security, concurrency, simulation
npm test

# Run isolated 730-day deterministic competition evaluation (writes ./data/eval/evaluation-report.json)
make run

# Run end-to-end Playwright suite (requires app listening on http://127.0.0.1:3000)
npm run test:e2e
```

---

## 3. Financial Invariant Verification (`src/simulation/cli/verify-invariants.ts`)

After seeding or simulating, verify database-wide consistency across all accounts:

```bash
npm run verify-invariants
```

Checks enforced:
1. `exactly50Clients`: `COUNT(clients) === 50` (for standard competition database)
2. `exactly50Mandates`: `COUNT(mandates) === 50`
3. `zeroNegativeCashAccounts`: No `available_cash`, `reserved_cash`, or `total_cash < -0.001`
4. `zeroNegativeHoldings`: No `holdings.quantity < 0`
5. `doubleEntryLedgerBalanced`: `ABS(SUM(debit) - SUM(credit)) <= 0.01` for every `tx_group_id`
6. `cashAccountsReconciledWithLedger`: Every client's `cash_accounts.total_cash` matches `SUM(debit - credit)` across `CASH` ledger entries within `0.05`
7. `cashAvailablePlusReservedEqualsTotal`: `available_cash + reserved_cash === total_cash` for all accounts
8. `portfoliosReconciledWithHoldings`: Every portfolio's `invested_value` and `accrued_interest_total` match the sum of its `holdings`
9. `zeroComplianceBreachesInExecutions`: Zero `EXECUTED` orders have any failed compliance rule
10. `zeroDuplicateIdempotencyKeys`: Zero duplicate `idempotency_key` records in `orders`
11. `auditHashChainValid`: Complete SHA-256 chain validation from genesis to latest `audit_events` row
12. `zeroFabricatedAiTokensInFallback`: Zero `FALLBACK` rows in `ai_invocations` report positive token usage
13. `zeroOrphanAgentRecommendations`: Every `agent_recommendations.invocation_id` maps to a recorded `ai_invocations` entry
14. `zeroSafeHaltViolations`: Zero orders execute while `SAFE_HALT` is active
