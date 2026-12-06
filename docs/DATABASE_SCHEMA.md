# Yubi Sentinel Database Schema

Yubi Sentinel persists all authoritative state in **SQLite (WAL mode)** with foreign keys enforced (`PRAGMA foreign_keys = ON`, `synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -32000`). The schema consists of **20 tables** and **19 secondary indexes** defined in `src/database/connection.ts`.

---

## Entity-Relationship Overview

```text
clients (50) ──┬── 1:1 ── mandates ── 1:N ── mandate_versions (immutable policy snapshots)
               ├── 1:1 ── portfolios ── 1:N ── holdings ── N:1 ── instruments ── N:1 ── issuers
               ├── 1:1 ── cash_accounts
               ├── 1:N ── orders ── 0..1 ── executions
               ├── 1:N ── compliance_checks (13 rules per evaluated order)
               ├── 1:N ── ledger_entries (double-entry tx_group_id postings)
               ├── 1:N ── portfolio_snapshots (daily NAV, VaR, CVaR, duration)
               └── 1:N ── agent_recommendations ── N:1 ── ai_invocations

simulation_runs | market_data | market_events | coordination_decisions | audit_events (SHA-256 chain)
```

---

## Table Reference (20 Tables)

### 1. Client, Mandate & Portfolio State
1. **`clients`**: Core client master (`client_id` PK, `name`, `archetype`, `investment_objective`, `risk_profile`, `investment_horizon_years CHECK (>0)`, `initial_capital CHECK (>0)`, `rebalancing_tolerance`, `current_mandate_version`).
2. **`mandates`**: Pointer from `client_id` (`UNIQUE`) to `active_version`.
3. **`mandate_versions`**: Immutable policy snapshots (`UNIQUE(mandate_id, version_number)`), storing `allowed_asset_classes_json`, `allowed_ratings_json`, `min_credit_rating`, `max_issuer_exposure`, `max_sector_exposure`, `sector_limits_json`, `excluded_issuers_json`, duration band (`min_duration`, `max_duration`), `min_liquidity_score`, `min_cash_reserve_pct`, `max_concentration`, `target_allocation_json`, and SHA-256 `policy_hash`.
4. **`portfolios`**: Authoritative valuation & optimistic concurrency version (`state_version`), `total_market_value`, `invested_value`, `cash_balance CHECK (>=0)`, `accrued_interest_total`, `unrealised_pnl`, `realised_pnl`, `coupon_income_total`, `transaction_costs_total`, `portfolio_duration`, `portfolio_liquidity_score`, `nav_return_pct`, `max_drawdown_pct`, `peak_nav`, `as_of_day`.
5. **`holdings`**: Security positions (`UNIQUE(portfolio_id, instrument_id)`), `quantity CHECK (>=0)`, `avg_cost_price`, `total_cost_basis`, `current_market_price`, `market_value`, `accrued_interest`, `unrealised_pnl`.
6. **`cash_accounts`**: Segregated cash balances (`available_cash`, `reserved_cash`, `total_cash`, each guarded by `CHECK (>= -0.0001)`).

### 2. Fixed-Income Market Universe
7. **`issuers`**: Credit entities (`issuer_id` PK, `name`, `sector`, `credit_rating`, `sovereign_backed`, `outlook`).
8. **`instruments`**: Bonds & T-Bills (`instrument_id` PK, `isin UNIQUE`, `issuer_id` FK, `instrument_type`, `sector`, `face_value`, `coupon_rate`, `coupon_frequency CHECK IN (0,1,2,4,12)`, `issue_date`, `maturity_date`, `market_price`, `yield_to_maturity`, `credit_rating`, `modified_duration`, `macaulay_duration`, `convexity`, `liquidity_score CHECK (0..100)`, `available_supply CHECK (>=0)`, `status`, `payment_convention`).
9. **`market_data`**: Daily simulated pricing timeseries (`UNIQUE(sim_day, instrument_id)`), storing `clean_price`, `dirty_price`, `accrued_interest`, `ytm`, `benchmark_rate`, `credit_spread_bps`, `liquidity_score`.

### 3. Order Lifecycle, Compliance & Double-Entry Accounting
10. **`orders`**: Order book (`order_id` PK, `idempotency_key UNIQUE`, `side CHECK ('BUY','SELL')`, `quantity CHECK (>0)`, `status CHECK IN ('DRAFT','PROPOSED','VALIDATING','APPROVED','EXECUTED','REJECTED','CANCELLED','EXPIRED')`, `mandate_version`, `portfolio_state_version`, `created_day`, `expires_day`, `rejection_reason`).
11. **`executions`**: Executed fills (`order_id UNIQUE` FK), `executed_quantity`, `executed_price`, `accrued_interest`, `gross_amount`, `transaction_cost`, `net_settlement_amount`, `realised_pnl`, `executed_day`.
12. **`ledger_entries`**: Double-entry journal lines (`entry_id` PK, `tx_group_id`, `account_type CHECK IN ('ASSET','CASH','INCOME','EXPENSE','EQUITY')`, `account_code`, `debit CHECK (>=0)`, `credit CHECK (>=0)`, `reference_type`, `reference_id`, `sim_day`). Every `tx_group_id` satisfies `SUM(debit) = SUM(credit)`.
13. **`compliance_checks`**: One row per rule per evaluated order (`rule_id`, `rule_name`, `passed CHECK (0,1)`, `actual_value`, `limit_value`, `explanation`, `policy_version`, `sim_day`).

### 4. Simulation, Coordination & Cryptographic Audit
14. **`simulation_runs`**: Simulation metadata (`run_id` PK, `seed`, `start_date`, `current_day`, `total_days`, `status CHECK IN ('IDLE','RUNNING','PAUSED','COMPLETED','SAFE_HALT')`, `benchmark_rate`, `market_regime`, `total_aum`, `compliance_breaches`, `last_step_ms`).
15. **`market_events`**: Macro shocks, rate changes, primary bond issuances, downgrades, and client withdrawal events.
16. **`coordination_decisions`**: Multi-client capacity allocation records (`instrument_id`, `total_demand_qty`, `available_liquidity_qty`, `capacity_constrained`, `allocation_policy`, `allocations_json`).
17. **`audit_events`**: Append-only SHA-256 hash chain (`event_id` PK, `sim_day`, `actor_type`, `actor_id`, `action`, `entity_type`, `entity_id`, `client_id`, `payload_json`, `prev_hash`, `event_hash`).
18. **`portfolio_snapshots`**: Daily historical valuation & risk series (`UNIQUE(client_id, sim_day)`).

### 5. Multi-Agent AI Telemetry & Recommendations
19. **`ai_invocations`**: Persisted Groq SDK and offline fallback execution records (`invocation_id` PK, `agent_name`, `client_id`, `sim_day`, `provider`, `model`, `execution_mode CHECK IN ('GROQ_LIVE','FALLBACK')`, `status CHECK IN ('SUCCESS','FAILED','FALLBACK')`, `latency_ms`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_hash`, `response_json`, `error_message`, `created_at`). Zero tokens are fabricated when running in `FALLBACK`.
20. **`agent_recommendations`**: Structured outputs produced by the 5 specialized agents (`recommendation_id` PK, `invocation_id` FK, `agent_name`, `client_id`, `sim_day`, `recommendation_type`, `summary`, `confidence`, `proposed_orders_json`, `approved_by_review CHECK IN (0,1)`, `review_verdict`, `execution_status`, `created_at`).
