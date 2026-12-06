import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  archetype TEXT NOT NULL,
  investment_objective TEXT NOT NULL,
  risk_profile TEXT NOT NULL,
  investment_horizon_years INTEGER NOT NULL CHECK (investment_horizon_years > 0),
  initial_capital REAL NOT NULL CHECK (initial_capital > 0),
  rebalancing_tolerance REAL NOT NULL CHECK (rebalancing_tolerance >= 0),
  current_mandate_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandates (
  mandate_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE REFERENCES clients(client_id) ON DELETE CASCADE,
  active_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandate_versions (
  version_id TEXT PRIMARY KEY,
  mandate_id TEXT NOT NULL REFERENCES mandates(mandate_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  allowed_asset_classes_json TEXT NOT NULL,
  allowed_ratings_json TEXT NOT NULL,
  min_credit_rating TEXT NOT NULL,
  max_issuer_exposure REAL NOT NULL,
  max_sector_exposure REAL NOT NULL,
  sector_limits_json TEXT NOT NULL,
  excluded_issuers_json TEXT NOT NULL,
  min_duration REAL NOT NULL,
  max_duration REAL NOT NULL,
  min_liquidity_score REAL NOT NULL,
  min_cash_reserve_pct REAL NOT NULL,
  max_concentration REAL NOT NULL,
  investment_horizon_years INTEGER NOT NULL,
  target_allocation_json TEXT NOT NULL,
  policy_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(mandate_id, version_number)
);

CREATE TABLE IF NOT EXISTS issuers (
  issuer_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sector TEXT NOT NULL,
  credit_rating TEXT NOT NULL,
  sovereign_backed INTEGER NOT NULL DEFAULT 0,
  outlook TEXT NOT NULL DEFAULT 'Stable',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instruments (
  instrument_id TEXT PRIMARY KEY,
  isin TEXT NOT NULL UNIQUE,
  issuer_id TEXT NOT NULL REFERENCES issuers(issuer_id),
  issuer_name TEXT NOT NULL,
  instrument_type TEXT NOT NULL,
  sector TEXT NOT NULL,
  face_value REAL NOT NULL CHECK (face_value > 0),
  coupon_rate REAL NOT NULL CHECK (coupon_rate >= 0),
  coupon_frequency INTEGER NOT NULL CHECK (coupon_frequency IN (0, 1, 2, 4, 12)),
  issue_date TEXT NOT NULL,
  maturity_date TEXT NOT NULL,
  market_price REAL NOT NULL CHECK (market_price >= 0),
  yield_to_maturity REAL NOT NULL,
  credit_rating TEXT NOT NULL,
  modified_duration REAL NOT NULL,
  macaulay_duration REAL NOT NULL,
  convexity REAL NOT NULL,
  liquidity_score REAL NOT NULL CHECK (liquidity_score >= 0 AND liquidity_score <= 100),
  available_supply INTEGER NOT NULL DEFAULT 50000 CHECK (available_supply >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  payment_convention TEXT NOT NULL DEFAULT 'ACT/365',
  currency TEXT NOT NULL DEFAULT 'INR',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_data (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sim_day INTEGER NOT NULL,
  as_of_date TEXT NOT NULL,
  instrument_id TEXT NOT NULL REFERENCES instruments(instrument_id) ON DELETE CASCADE,
  clean_price REAL NOT NULL,
  dirty_price REAL NOT NULL,
  accrued_interest REAL NOT NULL,
  ytm REAL NOT NULL,
  benchmark_rate REAL NOT NULL,
  credit_spread_bps REAL NOT NULL,
  liquidity_score REAL NOT NULL,
  UNIQUE(sim_day, instrument_id)
);

CREATE TABLE IF NOT EXISTS portfolios (
  portfolio_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE REFERENCES clients(client_id) ON DELETE CASCADE,
  state_version INTEGER NOT NULL DEFAULT 1,
  total_market_value REAL NOT NULL,
  invested_value REAL NOT NULL,
  cash_balance REAL NOT NULL CHECK (cash_balance >= 0),
  accrued_interest_total REAL NOT NULL DEFAULT 0,
  unrealised_pnl REAL NOT NULL DEFAULT 0,
  realised_pnl REAL NOT NULL DEFAULT 0,
  coupon_income_total REAL NOT NULL DEFAULT 0,
  transaction_costs_total REAL NOT NULL DEFAULT 0,
  portfolio_duration REAL NOT NULL DEFAULT 0,
  portfolio_liquidity_score REAL NOT NULL DEFAULT 100,
  nav_return_pct REAL NOT NULL DEFAULT 0,
  max_drawdown_pct REAL NOT NULL DEFAULT 0,
  peak_nav REAL NOT NULL,
  as_of_day INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS holdings (
  holding_id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(portfolio_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
  instrument_id TEXT NOT NULL REFERENCES instruments(instrument_id),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  avg_cost_price REAL NOT NULL CHECK (avg_cost_price >= 0),
  total_cost_basis REAL NOT NULL CHECK (total_cost_basis >= 0),
  current_market_price REAL NOT NULL,
  market_value REAL NOT NULL,
  accrued_interest REAL NOT NULL DEFAULT 0,
  unrealised_pnl REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(portfolio_id, instrument_id)
);

CREATE TABLE IF NOT EXISTS cash_accounts (
  account_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE REFERENCES clients(client_id) ON DELETE CASCADE,
  portfolio_id TEXT NOT NULL UNIQUE REFERENCES portfolios(portfolio_id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT 'INR',
  available_cash REAL NOT NULL CHECK (available_cash >= -0.0001),
  reserved_cash REAL NOT NULL DEFAULT 0 CHECK (reserved_cash >= -0.0001),
  total_cash REAL NOT NULL CHECK (total_cash >= -0.0001),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  portfolio_id TEXT NOT NULL REFERENCES portfolios(portfolio_id),
  instrument_id TEXT NOT NULL REFERENCES instruments(instrument_id),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  limit_price REAL,
  expected_amount REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PROPOSED', 'VALIDATING', 'APPROVED', 'EXECUTED', 'REJECTED', 'CANCELLED', 'EXPIRED')),
  mandate_version INTEGER NOT NULL,
  portfolio_state_version INTEGER NOT NULL,
  created_day INTEGER NOT NULL,
  expires_day INTEGER NOT NULL,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS executions (
  execution_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(order_id),
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  portfolio_id TEXT NOT NULL REFERENCES portfolios(portfolio_id),
  instrument_id TEXT NOT NULL REFERENCES instruments(instrument_id),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  executed_quantity INTEGER NOT NULL CHECK (executed_quantity > 0),
  executed_price REAL NOT NULL,
  accrued_interest REAL NOT NULL,
  gross_amount REAL NOT NULL,
  transaction_cost REAL NOT NULL,
  net_settlement_amount REAL NOT NULL,
  realised_pnl REAL NOT NULL DEFAULT 0,
  executed_day INTEGER NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  entry_id TEXT PRIMARY KEY,
  tx_group_id TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  portfolio_id TEXT NOT NULL REFERENCES portfolios(portfolio_id),
  account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'CASH', 'INCOME', 'EXPENSE', 'EQUITY')),
  account_code TEXT NOT NULL,
  debit REAL NOT NULL CHECK (debit >= 0),
  credit REAL NOT NULL CHECK (credit >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  sim_day INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_events (
  event_id TEXT PRIMARY KEY,
  sim_day INTEGER NOT NULL,
  event_date TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  impact_summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS simulation_runs (
  run_id TEXT PRIMARY KEY,
  seed INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  current_day INTEGER NOT NULL DEFAULT 0,
  total_days INTEGER NOT NULL DEFAULT 730,
  status TEXT NOT NULL DEFAULT 'IDLE',
  benchmark_rate REAL NOT NULL,
  market_regime TEXT NOT NULL DEFAULT 'NORMAL',
  total_aum REAL NOT NULL DEFAULT 0,
  compliance_breaches INTEGER NOT NULL DEFAULT 0,
  last_step_ms REAL NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS compliance_checks (
  check_id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(order_id),
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
  actual_value TEXT NOT NULL,
  limit_value TEXT NOT NULL,
  explanation TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  sim_day INTEGER NOT NULL,
  checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  event_id TEXT PRIMARY KEY,
  sim_day INTEGER NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  client_id TEXT,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coordination_decisions (
  decision_id TEXT PRIMARY KEY,
  sim_day INTEGER NOT NULL,
  instrument_id TEXT NOT NULL REFERENCES instruments(instrument_id),
  total_demand_qty INTEGER NOT NULL,
  available_liquidity_qty INTEGER NOT NULL,
  capacity_constrained INTEGER NOT NULL CHECK (capacity_constrained IN (0, 1)),
  allocation_policy TEXT NOT NULL,
  allocations_json TEXT NOT NULL,
  explanation TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(portfolio_id) ON DELETE CASCADE,
  sim_day INTEGER NOT NULL,
  as_of_date TEXT NOT NULL,
  nav REAL NOT NULL,
  cash_balance REAL NOT NULL,
  invested_value REAL NOT NULL,
  portfolio_duration REAL NOT NULL,
  var_95 REAL NOT NULL,
  cvar_95 REAL NOT NULL,
  drawdown_pct REAL NOT NULL,
  UNIQUE(client_id, sim_day)
);

CREATE TABLE IF NOT EXISTS ai_invocations (
  invocation_id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  model TEXT NOT NULL,
  trigger_event TEXT NOT NULL,
  client_id TEXT,
  sim_day INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'FALLBACK', 'FAILED', 'REJECTED_SCHEMA')),
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms REAL NOT NULL DEFAULT 0,
  input_hash TEXT NOT NULL,
  output_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_recommendations (
  recommendation_id TEXT PRIMARY KEY,
  invocation_id TEXT NOT NULL REFERENCES ai_invocations(invocation_id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
  sim_day INTEGER NOT NULL,
  instrument_id TEXT,
  side TEXT CHECK (side IN ('BUY', 'SELL')),
  quantity INTEGER,
  rationale TEXT NOT NULL,
  review_status TEXT NOT NULL CHECK (review_status IN ('PENDING', 'APPROVED', 'CHALLENGED', 'VETOED')),
  review_notes TEXT,
  order_id TEXT,
  execution_status TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_clients_archetype ON clients(archetype);
CREATE INDEX IF NOT EXISTS idx_mandate_versions_client ON mandate_versions(client_id, version_number);
CREATE INDEX IF NOT EXISTS idx_instruments_type_sector ON instruments(instrument_type, sector, credit_rating);
CREATE INDEX IF NOT EXISTS idx_market_data_day_inst ON market_data(sim_day, instrument_id);
CREATE INDEX IF NOT EXISTS idx_holdings_client ON holdings(client_id);
CREATE INDEX IF NOT EXISTS idx_holdings_portfolio ON holdings(portfolio_id);
CREATE INDEX IF NOT EXISTS idx_orders_client_status ON orders(client_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_day ON orders(created_day);
CREATE INDEX IF NOT EXISTS idx_executions_client_day ON executions(client_id, executed_day);
CREATE INDEX IF NOT EXISTS idx_ledger_tx_group ON ledger_entries(tx_group_id);
CREATE INDEX IF NOT EXISTS idx_ledger_client_day ON ledger_entries(client_id, sim_day);
CREATE INDEX IF NOT EXISTS idx_compliance_order ON compliance_checks(order_id);
CREATE INDEX IF NOT EXISTS idx_compliance_client_passed ON compliance_checks(client_id, passed);
CREATE INDEX IF NOT EXISTS idx_audit_day_client ON audit_events(sim_day, client_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_client_day ON portfolio_snapshots(client_id, sim_day);
CREATE INDEX IF NOT EXISTS idx_ai_invocations_day_agent ON ai_invocations(sim_day, agent_name);
CREATE INDEX IF NOT EXISTS idx_agent_recs_client ON agent_recommendations(client_id, sim_day);
`;

export function createDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -32000');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA_SQL);
  return db;
}

export function resetAllTables(db: Database.Database): void {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    DELETE FROM agent_recommendations;
    DELETE FROM ai_invocations;
    DELETE FROM portfolio_snapshots;
    DELETE FROM coordination_decisions;
    DELETE FROM audit_events;
    DELETE FROM compliance_checks;
    DELETE FROM simulation_runs;
    DELETE FROM market_events;
    DELETE FROM ledger_entries;
    DELETE FROM executions;
    DELETE FROM orders;
    DELETE FROM cash_accounts;
    DELETE FROM holdings;
    DELETE FROM portfolios;
    DELETE FROM market_data;
    DELETE FROM instruments;
    DELETE FROM issuers;
    DELETE FROM mandate_versions;
    DELETE FROM mandates;
    DELETE FROM clients;
    PRAGMA foreign_keys = ON;
  `);
}
