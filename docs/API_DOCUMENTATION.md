# Yubi Sentinel REST API Documentation

Base URL: `/api/v1`  
Content-Type: `application/json`  
Rate limit: `600` requests per minute per IP (`apiRateLimiter`).

---

## Summary of Endpoints

| Method | Path | Description | Success Code |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | Service status, client count, simulation day & state | `200` |
| `GET` | `/api/v1/clients` | Search & filter client accounts with portfolio & mandate fields | `200` |
| `GET` | `/api/v1/clients/:id` | Single client profile, active mandate, portfolio, and cash account | `200` |
| `GET` | `/api/v1/clients/:id/portfolio` | Authoritative holdings valuation, risk metrics, liquidity & NAV snapshots | `200` |
| `GET` | `/api/v1/clients/:id/mandate` | Active mandate version and immutable policy version history | `200` |
| `PUT` | `/api/v1/clients/:id/mandate` | Create a new mandate version & invalidate open stale-version orders | `200` |
| `POST` | `/api/v1/clients/:id/optimise` | Compute constrained optimal target portfolio (optionally execute trades) | `200` |
| `GET` | `/api/v1/instruments` | Filter fixed-income universe by type, sector, rating, status, or search | `200` |
| `GET` | `/api/v1/instruments/:id/pricing` | Dirty/clean price, accrued interest, YTM, duration & coupon schedule | `200` |
| `GET` | `/api/v1/portfolios/summary` | Firm-wide AUM, cash, asset/credit/sector weights, archetype stats & NAV curve | `200` |
| `GET` | `/api/v1/portfolios/:id` | Authoritative valuation for portfolio or client ID | `200` |
| `GET` | `/api/v1/risk/overview` | Aggregate & per-client VaR (95%), CVaR (95%), DV01, volatility & drawdown | `200` |
| `POST` | `/api/v1/risk/stress-test` | Run 1 of 8 deterministic macro/credit/liquidity shock scenarios | `200` |
| `GET` | `/api/v1/liquidity/overview` | Aggregate & per-client maturity ladder, LCR, and 30–730d cashflow forecast | `200` |
| `GET` | `/api/v1/compliance/overview` | Compliance check counts, 13-rule scorecard, violations & executed breaches | `200` |
| `GET` | `/api/v1/orders` | Query order blotter by `clientId`, `status`, `side`, and `limit` | `200` |
| `POST` | `/api/v1/orders` | Submit trade through 13-rule compliance gate & atomic SQLite settlement | `201` / `200` / `422` |
| `GET` | `/api/v1/simulation/status` | Current simulation run state (`IDLE`/`RUNNING`/`PAUSED`/`COMPLETED`/`SAFE_HALT`), day, date, regime, rate & AUM | `200` |
| `POST` | `/api/v1/simulation/start` | Start background simulation loop (`daysPerTick`, optional `seed`); blocked when `SAFE_HALT` is engaged | `200` / `423` |
| `POST` | `/api/v1/simulation/pause` | Pause background simulation loop | `200` |
| `POST` | `/api/v1/simulation/resume` | Resume background simulation loop; blocked when `SAFE_HALT` is engaged | `200` / `423` |
| `POST` | `/api/v1/simulation/reset` | Re-seed database to Day 0 with optional new deterministic seed | `200` |
| `POST` | `/api/v1/simulation/step` | Synchronously advance `days` (`1..730`) with optional `autoRebalance`; blocked when `SAFE_HALT` is engaged | `200` |
| `POST` | `/api/v1/simulation/safe-halt` | Engage or release the systemic `SAFE_HALT` emergency circuit breaker | `200` |
| `GET` | `/api/v1/simulation/events` | Market events & multi-client supply coordination decisions | `200` |
| `GET` | `/api/v1/audit/events` | Hash-chain verification, ledger reconciliation & latest journal/audit rows | `200` |
| `GET` | `/api/v1/ai/health` | Groq provider diagnostics (`configured`, `enabled`, `models`, `connectionStatus`, `lastSuccessAt`) without exposing any key | `200` |
| `GET` | `/api/v1/ai/activity` | Persisted `ai_invocations` telemetry and `agent_recommendations` history | `200` |
| `POST` | `/api/v1/ai/review-client/:id` | Trigger the 5-agent supervisory cycle for a client (`optional proposeTrades`) routed through `coordinateProposedOrders` and 13-rule compliance | `200` |

---

## Key Request & Response Details

### `GET /api/v1/clients`
Query parameters: `search` (max 120 chars), `archetype`, `minRating`, `limit` (`1..100`, default `50`), `offset` (`>=0`).

### `PUT /api/v1/clients/:id/mandate`
Body (`UpdateMandateSchema`):
```json
{
  "allowedAssetClasses": ["GSEC", "TBILL", "CORPORATE_BOND"],
  "minCreditRating": "AA",
  "maxIssuerExposure": 0.2,
  "maxSectorExposure": 0.4,
  "minDuration": 1.0,
  "maxDuration": 5.0,
  "minLiquidityScore": 65,
  "minCashReservePct": 0.08,
  "maxConcentration": 0.2,
  "excludedIssuers": ["ISS-CORP-BETA"]
}
```
Creates a new `mandate_versions` row (`active_version + 1`), expires stale open orders (`RULE_10_MANDATE_VERSION`), and logs an `audit_events` entry.

### `POST /api/v1/orders`
Body (`CreateOrderSchema`) + optional header `Idempotency-Key`:
```json
{
  "clientId": "CLI-022",
  "instrumentId": "INST-TBILL-180D",
  "side": "BUY",
  "quantity": 10,
  "limitPrice": null,
  "idempotencyKey": "ORDER-KEY-12345",
  "executeImmediately": true
}
```
Response status semantics:
- `201 Created`: Passed all 13 compliance rules and executed/approved cleanly.
- `200 OK`: Idempotent replay (`idempotentReplay: true`) returning original stored order & execution without double-debiting.
- `422 Unprocessable Entity`: Blocked deterministically by compliance (`order.status === "REJECTED"`, `compliance.failedRuleIds` populated), including `RULE_13_SYSTEM_SAFE_HALT` when the circuit breaker is engaged.
- `400 Bad Request`: Zod schema validation failure (e.g., negative quantity or unknown side).

### `POST /api/v1/simulation/safe-halt`
Body (`SafeHaltRequestSchema`):
```json
{
  "engaged": true,
  "reason": "Credit spread anomaly detected across NBFC holdings"
}
```
When `engaged: true`, transitions `simulation_runs.status` to `SAFE_HALT`, blocks all simulation progression (`step`/`start`/`resume`), and rejects order executions via `RULE_13_SYSTEM_SAFE_HALT`. Setting `engaged: false` transitions status back to `PAUSED` and logs an `audit_events` entry.

### `POST /api/v1/ai/review-client/:id`
Body (`AiReviewClientRequestSchema`):
```json
{
  "proposeTrades": false
}
```
Runs the five role-restricted agents (`MANDATE_INTELLIGENCE`, `INVESTMENT_STRATEGY`, `CREDIT_RISK_INTELLIGENCE`, `LIQUIDITY_RECOVERY`, `INDEPENDENT_REVIEW`) using `groq-sdk` when configured or deterministic fallback when offline, logs every invocation in `ai_invocations` and `agent_recommendations`, and when `proposeTrades: true`, validates any proposed orders exclusively through `coordinateProposedOrders` and the 13-rule compliance gate.

### `GET /api/v1/ai/health`
Returns sanitized provider diagnostics (`configured`, `enabled`, `model`, `reviewModel`, `connectionStatus`, `lastSuccessAt`, `lastError`). Never returns `GROQ_API_KEY` or any substring/prefix of it.

### `POST /api/v1/risk/stress-test`
Body (`StressTestRequestSchema`):
```json
{
  "scenarioType": "RATE_HIKE_100BPS",
  "clientId": "CLI-022"
}
```
Supported `scenarioType` values:
`RATE_HIKE_100BPS`, `RATE_HIKE_200BPS`, `RATE_CUT_100BPS`, `ISSUER_DOWNGRADE`, `CREDIT_SPREAD_WIDENING`, `LIQUIDITY_DETERIORATION`, `MARKET_PRICE_SHOCK`, `CLIENT_WITHDRAWAL_15PCT`. Omit `clientId` to evaluate all client accounts simultaneously.

### `POST /api/v1/simulation/step`
Body (`SimulationStepSchema`):
```json
{
  "days": 30,
  "autoRebalance": true
}
```

---

## Error Format

All errors return structured JSON via `errorHandler`:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [...]
  }
}
```
Standard HTTP status codes used: `400` (`VALIDATION_ERROR`), `403` (`CORS_FORBIDDEN`), `404` (`NOT_FOUND`), `409` (`CONCURRENCY_CONFLICT`), `422` (compliance rejection on `/orders`), `423` (`SAFE_HALT_ACTIVE`), `429` (`RATE_LIMIT_EXCEEDED`), `500` (`INTERNAL_ERROR`).
