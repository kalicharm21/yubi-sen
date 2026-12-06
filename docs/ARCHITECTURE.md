# Yubi Sentinel Architecture

Yubi Sentinel follows a **modular monolith architecture** built with TypeScript, Express, better-sqlite3 (SQLite WAL), `groq-sdk`, and React 19 + Vite. All deterministic financial mathematics, compliance enforcement, order locking, and ledger postings execute independently of any LLM.

---

## 1. Repository Layout

```text
src/
  shared/
    constants/financial.ts       # Credit rating ranks, 5 archetypes, sectors, transaction cost bps
    schemas/api.ts               # Zod validation schemas for all REST inputs
    types/domain.ts              # Shared TypeScript interfaces for API, engines & AI records
  server/
    index.ts                     # Express app factory (`createApp`) & unified Vite/static server
    config/env.ts                # Zod-validated environment, Groq & simulation defaults
    middleware/security.ts       # Helmet, CORS allowlist, rate limiter (600 req/min), error handler
    domain/mandates/             # Versioned mandate management & stale-order invalidation
  api/
    routes.ts                    # All `/api/v1/*` endpoints, AI health/activity/review & SAFE_HALT control
  database/
    connection.ts                # SQLite WAL setup & 20-table schema DDL
    seed-data.ts                 # Parameterized Day-0 generator (default 50 clients, 24 issuers, 40 bonds)
  engines/
    bond-pricing/                # Dirty/clean price, accrued interest, cached coupon schedules, YTM, DV01
    portfolio-valuation/         # Authoritative mark-to-market NAV, duration, liquidity, unrealised PnL
    portfolio-optimisation/      # Constraint-projected fixed-income allocation optimiser
    risk/                        # VaR/CVaR (95%), DV01, HHI concentration, 8 deterministic stress tests
    liquidity/                   # Maturity ladder buckets, LCR, 30–730d cashflow forecast
    compliance/                  # Independent 13-rule pre-trade & systemic SAFE_HALT validation gate
    execution/                   # Atomic transaction execution, optimistic locking, double-entry ledger
  coordination/
    portfolio-coordinator/       # Priority/pro-rata allocation across supply-constrained bonds
  simulation/
    scheduler/simulation-engine.ts # Multi-day deterministic cycle + SAFE_HALT enforcement
    cli/                         # `seed.ts`, `run-simulation.ts`, `verify-invariants.ts`, `benchmark.ts`, `evaluate.ts`
  audit/
    audit-service.ts             # SHA-256 tamper-evident hash chain builder & verifier
  ai/
    groq-provider.ts             # Official `groq-sdk` provider, retries, Zod guard, sanitizer, secret redactor
  agents/
    types.ts                     # Agent role permission matrix & strict Zod output schemas
    mandate-intelligence-agent.ts
    investment-strategy-agent.ts
    credit-risk-intelligence-agent.ts
    liquidity-recovery-agent.ts
    independent-review-agent.ts  # Uses `GROQ_REVIEW_MODEL` to approve, challenge, or veto proposals
    agent-orchestrator.ts        # Coordinates all 5 agents & persists recommendations/invocations
  client/
    components/ui/Primitives.tsx # Reusable institutional UI primitives & INR formatters
    layouts/DashboardLayout.tsx  # Responsive 13-page sidebar & sticky telemetry header
    services/api-client.ts       # Typed fetch client for `/api/v1/*`
    pages/                       # 13 real-data dashboard pages including Agent Activity Centre
```

---

## 2. Deterministic Execution & AI Governance Boundary

```text
[5 Specialized Groq Agents (Read-Only + Proposal-Only)]
                   |
                   v (Zod Schema + Prompt Sanitization + Independent Review Agent)
   [Cross-Client Coordinator (Supply Capacity Check)]
                   |
                   v
[13-Rule Independent Compliance Engine] ---> (ANY FAIL / SAFE_HALT) ---> [REJECTED + Audit + 422 HTTP]
                   |
              (ALL PASS)
                   v
    [SQLite IMMEDIATE Transaction Lock]
       |-- Update holdings & avg_cost_basis
       |-- Update cash_accounts (reserved/available/total)
       |-- Increment portfolios.state_version (optimistic lock)
       |-- Decrement instruments.available_supply (capacity lock)
       |-- Write balanced ledger_entries (SUM(debit) == SUM(credit))
       '-- Append SHA-256 hash-chained audit_events row
```

### The 13 Mandatory Compliance Rules (`src/engines/compliance/compliance-engine.ts`)

1. `RULE_01_SUITABILITY` — Instrument asset class & maturity horizon compatible with client mandate.
2. `RULE_02_CREDIT_ELIGIBILITY` — Instrument rating `>= minCreditRating` and inside `allowedRatings`.
3. `RULE_03_ISSUER_CONCENTRATION` — Post-trade issuer & single-instrument weights within mandate limits and issuer not excluded.
4. `RULE_04_SECTOR_CONCENTRATION` — Post-trade sector weight within mandate limits.
5. `RULE_05_DURATION_LIMIT` — Post-trade modified duration inside mandate band or moving monotonically toward it.
6. `RULE_06_CASH_AVAILABILITY` — Sufficient `availableCash` & `minCashReservePct` on BUY; sufficient `holdings.quantity` on SELL.
7. `RULE_07_LIQUIDITY_REQUIREMENT` — Instrument and portfolio liquidity `>= minLiquidityScore`.
8. `RULE_08_INSTRUMENT_VALIDITY` — `status === 'ACTIVE'`, unmatured, positive price, adequate `availableSupply`.
9. `RULE_09_DATA_FRESHNESS` — Valuation `dataAsOfDay` within 1 day of current simulation day.
10. `RULE_10_MANDATE_VERSION` — Order pinned to active `mandate_versions.version_number`.
11. `RULE_11_PORTFOLIO_STATE_VERSION` — Order pinned to current `portfolios.state_version`.
12. `RULE_12_DUPLICATE_ORDER` — Unique `idempotency_key` blocks double execution.
13. `RULE_13_SYSTEM_SAFE_HALT` — Unconditionally blocks all executions when `simulation_runs.status === 'SAFE_HALT'`.
