# Yubi Sentinel — Phase 2 Integration & Deterministic Safety Boundary Report

**Purpose:** Document how Yubi Sentinel supports autonomous multi-agent decision workflows in Phase 2 while preserving **100% deterministic financial safety, compliance enforcement, and offline resilience**.

---

## 1. Current Implementation Scope & Honesty Statement

The current codebase implements the **complete deterministic foundation and REST API surface** without invoking any external LLM (`@google/genai` or Groq) during portfolio valuation, optimisation, simulation, compliance checking, or order settlement.

No decorative AI chatboxes, fake agent logs, or LLM-dependent execution paths exist in the application.

---

## 2. Deterministic Safety Boundary for Multi-Agent Extensions

Yubi Sentinel enforces a strict architectural separation between **Advisory / Proposal Generation** (where Phase 2 multi-agent planners such as Portfolio Strategy, Risk, Liquidity, Research, and Coordination agents operate) and **Authoritative Execution**:

1. **Zero Direct Ledger or Portfolio Mutation:** Agents interact exclusively via the versioned REST API (`POST /api/v1/clients/:id/optimise`, `POST /api/v1/orders`, `POST /api/v1/risk/stress-test`) or internal service contracts (`submitAndProcessOrder`).
2. **Schema Hardening (`src/shared/schemas/api.ts`):** Every external or agent-supplied trade proposal passes strict Zod schema validation (`CreateOrderSchema`), rejecting malformed JSON, negative quantities, or invalid sides with HTTP `400`.
3. **Unconditional 12-Rule Compliance Gate (`src/server/engines/compliance/compliance-engine.ts`):** Regardless of whether an order originates from a human operator, the deterministic optimiser, or an autonomous LLM agent, **all 12 compliance rules** execute atomically inside the database transaction. Any failure forces `status = 'REJECTED'` (`HTTP 422`), logs all 12 rule evaluations, and prevents settlement.
4. **Optimistic Concurrency & Mandate Pinning:** Concurrent multi-agent proposals targeting the same client are serialized by SQLite `IMMEDIATE` transactions and guarded by `portfolios.state_version` (`RULE_11`) and `mandates.active_version` (`RULE_10`), preventing stale-state double allocation.
5. **Cross-Client Capacity Coordination (`src/server/coordination/cross-client-coordinator.ts`):** Competing BUY proposals across the 50 accounts for supply-constrained bonds are deterministically rationed via priority and proportional allocation, recording explicit `coordination_decisions` rows.

---

## 3. Graceful Degradation When Groq / External LLMs Are Unavailable

- `GROQ_API_KEY` and `GEMINI_API_KEY` are **optional** configuration values (`docs/GETTING_STARTED.md`).
- When neither key is configured, or if external inference endpoints time out or return malformed output:
  - The 730-day simulation scheduler continues operating on deterministic quantitative `optimisePortfolio` + `cross-client-coordinator` proposals.
  - All 25+ REST endpoints and all 12 React dashboard pages remain 100% operational.
  - Verified explicitly in `tests/integration/lifecycle-and-api.test.ts` (which deletes both `GROQ_API_KEY` and `GEMINI_API_KEY` prior to booting Express and executing API + simulation assertions).
