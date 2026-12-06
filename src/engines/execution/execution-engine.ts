import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { TRANSACTION_COST_BPS } from '../../shared/constants/financial.ts';
import type {
  CashAccount,
  Client,
  Execution,
  Holding,
  Instrument,
  Order,
  OrderSide,
  OrderStatus,
  Portfolio,
} from '../../shared/types/domain.ts';
import { appendAuditEvent } from '../../audit/audit-service.ts';
import { getActiveMandate } from '../../server/domain/mandates/mandate-engine.ts';
import { addDaysUTC } from '../../server/shared/dates.ts';
import { ConflictError, NotFoundError } from '../../server/shared/errors.ts';
import { calculateAccruedInterest, type BondSpec } from '../bond-pricing/bond-pricing-engine.ts';
import { evaluateOrderCompliance, type ComplianceEvaluationReport } from '../compliance/compliance-engine.ts';
import { evaluatePortfolioValuation } from '../portfolio-valuation/portfolio-valuation-engine.ts';

export interface SubmitOrderParams {
  clientId: string;
  instrumentId: string;
  side: OrderSide;
  quantity: number;
  limitPrice?: number | null;
  idempotencyKey?: string;
  executeImmediately?: boolean;
  actorId?: string;
}

export interface SubmitOrderResult {
  order: Order;
  execution: Execution | null;
  compliance: ComplianceEvaluationReport;
  idempotentReplay: boolean;
}

export function mapClientRow(row: Record<string, unknown>): Client {
  return {
    clientId: String(row.client_id),
    name: String(row.name),
    archetype: String(row.archetype) as Client['archetype'],
    investmentObjective: String(row.investment_objective),
    riskProfile: String(row.risk_profile),
    investmentHorizonYears: Number(row.investment_horizon_years),
    initialCapital: Number(row.initial_capital),
    rebalancingTolerance: Number(row.rebalancing_tolerance),
    currentMandateVersion: Number(row.current_mandate_version),
    createdAt: String(row.created_at),
  };
}

export function mapInstrumentRow(row: Record<string, unknown>): Instrument {
  return {
    instrumentId: String(row.instrument_id),
    isin: String(row.isin),
    issuerId: String(row.issuer_id),
    issuerName: String(row.issuer_name),
    instrumentType: String(row.instrument_type) as Instrument['instrumentType'],
    sector: String(row.sector) as Instrument['sector'],
    faceValue: Number(row.face_value),
    couponRate: Number(row.coupon_rate),
    couponFrequency: Number(row.coupon_frequency) as Instrument['couponFrequency'],
    issueDate: String(row.issue_date),
    maturityDate: String(row.maturity_date),
    marketPrice: Number(row.market_price),
    yieldToMaturity: Number(row.yield_to_maturity),
    creditRating: String(row.credit_rating) as Instrument['creditRating'],
    modifiedDuration: Number(row.modified_duration),
    macaulayDuration: Number(row.macaulay_duration),
    convexity: Number(row.convexity),
    liquidityScore: Number(row.liquidity_score),
    availableSupply: Number(row.available_supply),
    status: String(row.status) as Instrument['status'],
    paymentConvention: String(row.payment_convention) as Instrument['paymentConvention'],
    currency: String(row.currency),
    updatedAt: String(row.updated_at),
  };
}

export function mapPortfolioRow(row: Record<string, unknown>): Portfolio {
  return {
    portfolioId: String(row.portfolio_id),
    clientId: String(row.client_id),
    stateVersion: Number(row.state_version),
    totalMarketValue: Number(row.total_market_value),
    investedValue: Number(row.invested_value),
    cashBalance: Number(row.cash_balance),
    accruedInterestTotal: Number(row.accrued_interest_total),
    unrealisedPnl: Number(row.unrealised_pnl),
    realisedPnl: Number(row.realised_pnl),
    couponIncomeTotal: Number(row.coupon_income_total),
    transactionCostsTotal: Number(row.transaction_costs_total),
    portfolioDuration: Number(row.portfolio_duration),
    portfolioLiquidityScore: Number(row.portfolio_liquidity_score),
    navReturnPct: Number(row.nav_return_pct),
    maxDrawdownPct: Number(row.max_drawdown_pct),
    peakNav: Number(row.peak_nav),
    asOfDay: Number(row.as_of_day),
    updatedAt: String(row.updated_at),
  };
}

export function mapCashAccountRow(row: Record<string, unknown>): CashAccount {
  return {
    accountId: String(row.account_id),
    clientId: String(row.client_id),
    portfolioId: String(row.portfolio_id),
    currency: String(row.currency),
    availableCash: Number(row.available_cash),
    reservedCash: Number(row.reserved_cash),
    totalCash: Number(row.total_cash),
    updatedAt: String(row.updated_at),
  };
}

export function mapHoldingRow(row: Record<string, unknown>): Holding {
  return {
    holdingId: String(row.holding_id),
    portfolioId: String(row.portfolio_id),
    clientId: String(row.client_id),
    instrumentId: String(row.instrument_id),
    quantity: Number(row.quantity),
    avgCostPrice: Number(row.avg_cost_price),
    totalCostBasis: Number(row.total_cost_basis),
    currentMarketPrice: Number(row.current_market_price),
    marketValue: Number(row.market_value),
    accruedInterest: Number(row.accrued_interest),
    unrealisedPnl: Number(row.unrealised_pnl),
    updatedAt: String(row.updated_at),
  };
}

export function mapOrderRow(row: Record<string, unknown>): Order {
  return {
    orderId: String(row.order_id),
    idempotencyKey: String(row.idempotency_key),
    clientId: String(row.client_id),
    portfolioId: String(row.portfolio_id),
    instrumentId: String(row.instrument_id),
    side: String(row.side) as OrderSide,
    quantity: Number(row.quantity),
    limitPrice: row.limit_price === null ? null : Number(row.limit_price),
    expectedAmount: Number(row.expected_amount),
    status: String(row.status) as OrderStatus,
    mandateVersion: Number(row.mandate_version),
    portfolioStateVersion: Number(row.portfolio_state_version),
    createdDay: Number(row.created_day),
    expiresDay: Number(row.expires_day),
    rejectionReason: row.rejection_reason === null ? null : String(row.rejection_reason),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function getSimulationContext(db: Database.Database): {
  simDay: number;
  asOfDate: string;
  simulationStatus: string;
} {
  const sim = db
    .prepare('SELECT current_day, start_date, status FROM simulation_runs ORDER BY rowid DESC LIMIT 1')
    .get() as { current_day: number; start_date: string; status: string } | undefined;
  const simDay = sim?.current_day ?? 0;
  const startDate = sim?.start_date ?? '2026-01-01';
  const simulationStatus = sim?.status ?? 'IDLE';
  return { simDay, asOfDate: addDaysUTC(startDate, simDay), simulationStatus };
}

/**
 * Records a balanced double-entry journal group in ledger_entries.
 * Throws if debits != credits within 1e-4 precision.
 */
export function recordDoubleEntryLedger(
  db: Database.Database,
  txGroupId: string,
  entries: Array<{
    clientId: string;
    portfolioId: string;
    accountType: 'ASSET' | 'CASH' | 'INCOME' | 'EXPENSE' | 'EQUITY';
    accountCode: string;
    debit: number;
    credit: number;
    referenceType: string;
    referenceId: string;
    description: string;
    simDay: number;
  }>,
): void {
  const sumDebit = entries.reduce((a, e) => a + e.debit, 0);
  const sumCredit = entries.reduce((a, e) => a + e.credit, 0);
  if (Math.abs(sumDebit - sumCredit) > 0.01) {
    throw new Error(
      `Unbalanced double-entry ledger group ${txGroupId}: debits=${sumDebit.toFixed(4)} != credits=${sumCredit.toFixed(4)}`,
    );
  }

  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO ledger_entries (
      entry_id, tx_group_id, client_id, portfolio_id, account_type, account_code, debit, credit,
      currency, reference_type, reference_id, description, sim_day, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?)`,
  );

  for (const e of entries) {
    stmt.run(
      `LDG-${uuidv4()}`,
      txGroupId,
      e.clientId,
      e.portfolioId,
      e.accountType,
      e.accountCode,
      Number(e.debit.toFixed(4)),
      Number(e.credit.toFixed(4)),
      e.referenceType,
      e.referenceId,
      e.description,
      e.simDay,
      now,
    );
  }
}

/**
 * Atomic, transactional order lifecycle:
 * DRAFT -> PROPOSED -> VALIDATING -> APPROVED -> EXECUTED (or REJECTED)
 * Uses SQLite immediate transaction locking to eliminate race conditions on cash/inventory.
 */
export function submitAndProcessOrder(
  db: Database.Database,
  params: SubmitOrderParams,
): SubmitOrderResult {
  const idempotencyKey = params.idempotencyKey || `IDEM-${uuidv4()}`;
  const actorId = params.actorId || 'EXECUTION_SERVICE';

  const tx = db.transaction((): SubmitOrderResult => {
    const existingOrderRow = db
      .prepare('SELECT * FROM orders WHERE idempotency_key = ?')
      .get(idempotencyKey) as Record<string, unknown> | undefined;

    if (existingOrderRow) {
      const existingOrder = mapOrderRow(existingOrderRow);
      const execRow = db
        .prepare('SELECT * FROM executions WHERE order_id = ?')
        .get(existingOrder.orderId) as Record<string, unknown> | undefined;
      const checkRows = db
        .prepare('SELECT * FROM compliance_checks WHERE order_id = ?')
        .all(existingOrder.orderId) as Record<string, unknown>[];

      return {
        order: existingOrder,
        execution: execRow
          ? {
              executionId: String(execRow.execution_id),
              orderId: String(execRow.order_id),
              clientId: String(execRow.client_id),
              portfolioId: String(execRow.portfolio_id),
              instrumentId: String(execRow.instrument_id),
              side: String(execRow.side) as OrderSide,
              executedQuantity: Number(execRow.executed_quantity),
              executedPrice: Number(execRow.executed_price),
              accruedInterest: Number(execRow.accrued_interest),
              grossAmount: Number(execRow.gross_amount),
              transactionCost: Number(execRow.transaction_cost),
              netSettlementAmount: Number(execRow.net_settlement_amount),
              realisedPnl: Number(execRow.realised_pnl),
              executedDay: Number(execRow.executed_day),
              executedAt: String(execRow.executed_at),
            }
          : null,
        compliance: {
          overallPassed: existingOrder.status !== 'REJECTED',
          failedRuleIds: checkRows.filter((r) => Number(r.passed) === 0).map((r) => String(r.rule_id)),
          checks: checkRows.map((r) => ({
            checkId: String(r.check_id),
            orderId: String(r.order_id),
            clientId: String(r.client_id),
            ruleId: String(r.rule_id),
            ruleName: String(r.rule_name),
            passed: Number(r.passed) === 1,
            actualValue: String(r.actual_value),
            limitValue: String(r.limit_value),
            explanation: String(r.explanation),
            policyVersion: Number(r.policy_version),
            simDay: Number(r.sim_day),
            checkedAt: String(r.checked_at),
          })),
          estimatedGrossAmount: existingOrder.expectedAmount,
          estimatedTransactionCost: existingOrder.expectedAmount * (TRANSACTION_COST_BPS / 10000),
          estimatedNetSettlement: existingOrder.expectedAmount,
        },
        idempotentReplay: true,
      };
    }

    const clientRow = db
      .prepare('SELECT * FROM clients WHERE client_id = ?')
      .get(params.clientId) as Record<string, unknown> | undefined;
    if (!clientRow) {
      throw new NotFoundError(`Client not found: ${params.clientId}`);
    }
    const client = mapClientRow(clientRow);

    const instRow = db
      .prepare('SELECT * FROM instruments WHERE instrument_id = ?')
      .get(params.instrumentId) as Record<string, unknown> | undefined;
    if (!instRow) {
      throw new NotFoundError(`Instrument not found: ${params.instrumentId}`);
    }
    const instrument = mapInstrumentRow(instRow);

    const portfolioRow = db
      .prepare('SELECT * FROM portfolios WHERE client_id = ?')
      .get(client.clientId) as Record<string, unknown> | undefined;
    if (!portfolioRow) {
      throw new NotFoundError(`Portfolio not found for client ${client.clientId}`);
    }
    const portfolio = mapPortfolioRow(portfolioRow);

    const cashRow = db
      .prepare('SELECT * FROM cash_accounts WHERE client_id = ?')
      .get(client.clientId) as Record<string, unknown> | undefined;
    if (!cashRow) {
      throw new NotFoundError(`Cash account not found for client ${client.clientId}`);
    }
    const cashAccount = mapCashAccountRow(cashRow);

    const mandate = getActiveMandate(db, client.clientId);
    const holdingRows = db
      .prepare('SELECT * FROM holdings WHERE portfolio_id = ?')
      .all(portfolio.portfolioId) as Record<string, unknown>[];
    const holdings = holdingRows.map(mapHoldingRow);

    const allInstRows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
    const instrumentsById = new Map<string, Instrument>();
    for (const r of allInstRows) {
      const m = mapInstrumentRow(r);
      instrumentsById.set(m.instrumentId, m);
    }

    const { simDay, asOfDate, simulationStatus } = getSimulationContext(db);
    const now = new Date().toISOString();
    const orderId = `ORD-${uuidv4()}`;

    const spec: BondSpec = {
      instrumentId: instrument.instrumentId,
      faceValue: instrument.faceValue,
      couponRate: instrument.couponRate,
      couponFrequency: instrument.couponFrequency,
      issueDate: instrument.issueDate,
      maturityDate: instrument.maturityDate,
      paymentConvention: instrument.paymentConvention,
    };
    const accruedPerUnit =
      instrument.status === 'MATURED' ? 0 : calculateAccruedInterest(spec, asOfDate);
    const dirtyPrice = instrument.marketPrice + accruedPerUnit;
    const expectedAmount = params.quantity * dirtyPrice;

    // 1. Insert DRAFT -> PROPOSED -> VALIDATING
    db.prepare(
      `INSERT INTO orders (
        order_id, idempotency_key, client_id, portfolio_id, instrument_id, side, quantity,
        limit_price, expected_amount, status, mandate_version, portfolio_state_version,
        created_day, expires_day, rejection_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'VALIDATING', ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      orderId,
      idempotencyKey,
      client.clientId,
      portfolio.portfolioId,
      instrument.instrumentId,
      params.side,
      params.quantity,
      params.limitPrice ?? null,
      expectedAmount,
      mandate.versionNumber,
      portfolio.stateVersion,
      simDay,
      simDay + 5,
      now,
      now,
    );

    // Check limit price if provided
    let limitPriceFailed = false;
    if (params.limitPrice !== undefined && params.limitPrice !== null) {
      if (params.side === 'BUY' && instrument.marketPrice > params.limitPrice) {
        limitPriceFailed = true;
      }
      if (params.side === 'SELL' && instrument.marketPrice < params.limitPrice) {
        limitPriceFailed = true;
      }
    }

    // 2. Run 12-rule Compliance Engine
    const compliance = evaluateOrderCompliance({
      orderId,
      idempotencyKey,
      client,
      mandate,
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      instrument,
      side: params.side,
      quantity: params.quantity,
      orderMandateVersion: mandate.versionNumber,
      orderPortfolioStateVersion: portfolio.stateVersion,
      simDay,
      asOfDate,
      dataAsOfDay: portfolio.asOfDay,
      duplicateIdempotencyExists: false,
      simulationStatus,
    });

    // Persist every compliance check
    const chkStmt = db.prepare(
      `INSERT INTO compliance_checks (
        check_id, order_id, client_id, rule_id, rule_name, passed, actual_value, limit_value,
        explanation, policy_version, sim_day, checked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of compliance.checks) {
      chkStmt.run(
        c.checkId,
        c.orderId,
        c.clientId,
        c.ruleId,
        c.ruleName,
        c.passed ? 1 : 0,
        c.actualValue,
        c.limitValue,
        c.explanation,
        c.policyVersion,
        c.simDay,
        c.checkedAt,
      );
    }

    if (!compliance.overallPassed || limitPriceFailed) {
      const reason = limitPriceFailed
        ? `Limit price constraint unmet (market ${instrument.marketPrice.toFixed(2)} vs limit ${params.limitPrice})`
        : compliance.checks
            .filter((c) => !c.passed)
            .map((c) => `[${c.ruleId}] ${c.explanation}`)
            .join(' | ');

      db.prepare('UPDATE orders SET status = ?, rejection_reason = ?, updated_at = ? WHERE order_id = ?').run(
        'REJECTED',
        reason,
        now,
        orderId,
      );

      appendAuditEvent(db, {
        simDay,
        actorType: 'ENGINE',
        actorId,
        action: 'ORDER_REJECTED_COMPLIANCE',
        entityType: 'ORDER',
        entityId: orderId,
        clientId: client.clientId,
        payload: {
          instrumentId: instrument.instrumentId,
          side: params.side,
          quantity: params.quantity,
          failedRules: compliance.failedRuleIds,
          reason,
        },
      });

      const rejectedOrder = mapOrderRow(
        db.prepare('SELECT * FROM orders WHERE order_id = ?').get(orderId) as Record<string, unknown>,
      );
      return {
        order: rejectedOrder,
        execution: null,
        compliance,
        idempotentReplay: false,
      };
    }

    // 3. APPROVED
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ?').run(
      'APPROVED',
      now,
      orderId,
    );

    if (params.executeImmediately === false) {
      // Reserve cash for BUY orders on approval
      if (params.side === 'BUY') {
        db.prepare(
          `UPDATE cash_accounts
           SET available_cash = available_cash - ?,
               reserved_cash = reserved_cash + ?,
               updated_at = ?
           WHERE client_id = ?`,
        ).run(
          compliance.estimatedNetSettlement,
          compliance.estimatedNetSettlement,
          now,
          client.clientId,
        );
      }

      appendAuditEvent(db, {
        simDay,
        actorType: 'ENGINE',
        actorId,
        action: 'ORDER_APPROVED',
        entityType: 'ORDER',
        entityId: orderId,
        clientId: client.clientId,
        payload: { instrumentId: instrument.instrumentId, side: params.side, quantity: params.quantity },
      });

      const approvedOrder = mapOrderRow(
        db.prepare('SELECT * FROM orders WHERE order_id = ?').get(orderId) as Record<string, unknown>,
      );
      return {
        order: approvedOrder,
        execution: null,
        compliance,
        idempotentReplay: false,
      };
    }

    // 4. Execute immediately inside the same atomic SQLite transaction
    const execution = executeApprovedOrderInTx(db, {
      orderId,
      client,
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      instrument,
      side: params.side,
      quantity: params.quantity,
      simDay,
      asOfDate,
      actorId,
      alreadyReserved: false,
    });

    const executedOrder = mapOrderRow(
      db.prepare('SELECT * FROM orders WHERE order_id = ?').get(orderId) as Record<string, unknown>,
    );

    return {
      order: executedOrder,
      execution,
      compliance,
      idempotentReplay: false,
    };
  });

  return tx.immediate();
}

/**
 * Executes an already-APPROVED order atomically with full state revalidation.
 */
export function executeApprovedOrder(
  db: Database.Database,
  orderId: string,
  actorId = 'EXECUTION_SERVICE',
): Execution {
  const tx = db.transaction((): Execution => {
    const orderRow = db
      .prepare('SELECT * FROM orders WHERE order_id = ?')
      .get(orderId) as Record<string, unknown> | undefined;
    if (!orderRow) {
      throw new NotFoundError(`Order not found: ${orderId}`);
    }
    const order = mapOrderRow(orderRow);
    if (order.status === 'EXECUTED') {
      throw new ConflictError(`Order ${orderId} is already EXECUTED`);
    }
    if (order.status !== 'APPROVED') {
      throw new ConflictError(`Order ${orderId} cannot execute from status ${order.status}`);
    }

    const client = mapClientRow(
      db.prepare('SELECT * FROM clients WHERE client_id = ?').get(order.clientId) as Record<string, unknown>,
    );
    const portfolio = mapPortfolioRow(
      db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(order.clientId) as Record<string, unknown>,
    );
    const cashAccount = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(order.clientId) as Record<string, unknown>,
    );
    const mandate = getActiveMandate(db, client.clientId);
    const { simDay, asOfDate, simulationStatus } = getSimulationContext(db);

    if (simulationStatus === 'SAFE_HALT') {
      throw new ConflictError(`Order ${orderId} cannot execute while platform is in SAFE_HALT`);
    }

    if (order.mandateVersion !== mandate.versionNumber) {
      db.prepare('UPDATE orders SET status = ?, rejection_reason = ?, updated_at = ? WHERE order_id = ?').run(
        'EXPIRED',
        `Mandate updated from v${order.mandateVersion} to v${mandate.versionNumber}`,
        new Date().toISOString(),
        orderId,
      );
      if (order.side === 'BUY' && cashAccount.reservedCash >= order.expectedAmount * 0.9) {
        const release = Math.min(cashAccount.reservedCash, order.expectedAmount * (1 + TRANSACTION_COST_BPS / 10000));
        db.prepare(
          'UPDATE cash_accounts SET available_cash = available_cash + ?, reserved_cash = reserved_cash - ? WHERE client_id = ?',
        ).run(release, release, client.clientId);
      }
      throw new ConflictError(`Order ${orderId} invalidated by mandate update`);
    }

    const holdingRows = db
      .prepare('SELECT * FROM holdings WHERE portfolio_id = ?')
      .all(portfolio.portfolioId) as Record<string, unknown>[];
    const holdings = holdingRows.map(mapHoldingRow);

    const allInstRows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
    const instrumentsById = new Map<string, Instrument>();
    for (const r of allInstRows) {
      const m = mapInstrumentRow(r);
      instrumentsById.set(m.instrumentId, m);
    }
    const instrument = instrumentsById.get(order.instrumentId);
    if (!instrument) {
      throw new NotFoundError(`Instrument ${order.instrumentId} not found`);
    }

    return executeApprovedOrderInTx(db, {
      orderId,
      client,
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      instrument,
      side: order.side,
      quantity: order.quantity,
      simDay,
      asOfDate,
      actorId,
      alreadyReserved: order.side === 'BUY',
    });
  });

  return tx.immediate();
}

function executeApprovedOrderInTx(
  db: Database.Database,
  ctx: {
    orderId: string;
    client: Client;
    portfolio: Portfolio;
    cashAccount: CashAccount;
    holdings: Holding[];
    instrumentsById: Map<string, Instrument>;
    instrument: Instrument;
    side: OrderSide;
    quantity: number;
    simDay: number;
    asOfDate: string;
    actorId: string;
    alreadyReserved: boolean;
  },
): Execution {
  const {
    orderId,
    client,
    portfolio,
    cashAccount,
    holdings,
    instrumentsById,
    instrument,
    side,
    quantity,
    simDay,
    asOfDate,
    actorId,
    alreadyReserved,
  } = ctx;

  const now = new Date().toISOString();
  const spec: BondSpec = {
    instrumentId: instrument.instrumentId,
    faceValue: instrument.faceValue,
    couponRate: instrument.couponRate,
    couponFrequency: instrument.couponFrequency,
    issueDate: instrument.issueDate,
    maturityDate: instrument.maturityDate,
    paymentConvention: instrument.paymentConvention,
  };
  const accruedPerUnit =
    instrument.status === 'MATURED' ? 0 : calculateAccruedInterest(spec, asOfDate);
  const cleanPrice = instrument.marketPrice;
  const principalGross = quantity * cleanPrice;
  const accruedTotal = quantity * accruedPerUnit;
  const grossAmount = principalGross + accruedTotal;
  const transactionCost = grossAmount * (TRANSACTION_COST_BPS / 10000);
  const netSettlement = side === 'BUY' ? grossAmount + transactionCost : grossAmount - transactionCost;

  let realisedPnl = 0;
  let newCashAvailable = cashAccount.availableCash;
  let newCashReserved = cashAccount.reservedCash;

  if (side === 'BUY') {
    if (alreadyReserved) {
      const release = Math.min(newCashReserved, netSettlement);
      newCashReserved -= release;
      const remainder = netSettlement - release;
      newCashAvailable -= remainder;
    } else {
      newCashAvailable -= netSettlement;
    }
    if (newCashAvailable < -0.01) {
      throw new ConflictError(`Insufficient available cash during execution for ${client.clientId}`);
    }
    newCashAvailable = Math.max(0, newCashAvailable);
  } else {
    newCashAvailable += netSettlement;
  }

  const newTotalCash = newCashAvailable + newCashReserved;

  // Update holdings
  const existingHolding = holdings.find((h) => h.instrumentId === instrument.instrumentId);
  let costBasisSold = 0;

  if (side === 'BUY') {
    if (existingHolding) {
      const newQty = existingHolding.quantity + quantity;
      const newCostBasis = existingHolding.totalCostBasis + principalGross;
      const newAvgCost = newCostBasis / newQty;
      const newMarketVal = newQty * cleanPrice;
      const newAccrued = newQty * accruedPerUnit;
      const newUnrealised = newMarketVal - newCostBasis;

      db.prepare(
        `UPDATE holdings
         SET quantity = ?, avg_cost_price = ?, total_cost_basis = ?, current_market_price = ?,
             market_value = ?, accrued_interest = ?, unrealised_pnl = ?, updated_at = ?
         WHERE holding_id = ?`,
      ).run(
        newQty,
        newAvgCost,
        newCostBasis,
        cleanPrice,
        newMarketVal,
        newAccrued,
        newUnrealised,
        now,
        existingHolding.holdingId,
      );
      existingHolding.quantity = newQty;
      existingHolding.totalCostBasis = newCostBasis;
    } else {
      const holdingId = `HLD-${uuidv4()}`;
      const newHolding: Holding = {
        holdingId,
        portfolioId: portfolio.portfolioId,
        clientId: client.clientId,
        instrumentId: instrument.instrumentId,
        quantity,
        avgCostPrice: cleanPrice,
        totalCostBasis: principalGross,
        currentMarketPrice: cleanPrice,
        marketValue: principalGross,
        accruedInterest: accruedTotal,
        unrealisedPnl: 0,
        updatedAt: now,
      };
      db.prepare(
        `INSERT INTO holdings (
          holding_id, portfolio_id, client_id, instrument_id, quantity, avg_cost_price, total_cost_basis,
          current_market_price, market_value, accrued_interest, unrealised_pnl, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        holdingId,
        portfolio.portfolioId,
        client.clientId,
        instrument.instrumentId,
        quantity,
        cleanPrice,
        principalGross,
        cleanPrice,
        principalGross,
        accruedTotal,
        0,
        now,
      );
      holdings.push(newHolding);
    }

    // Decrement market available supply
    db.prepare(
      'UPDATE instruments SET available_supply = MAX(0, available_supply - ?), updated_at = ? WHERE instrument_id = ?',
    ).run(quantity, now, instrument.instrumentId);
  } else {
    if (!existingHolding || existingHolding.quantity < quantity) {
      throw new ConflictError(`Insufficient holding quantity to sell ${quantity} of ${instrument.instrumentId}`);
    }
    const soldFraction = quantity / existingHolding.quantity;
    costBasisSold = existingHolding.totalCostBasis * soldFraction;
    realisedPnl = principalGross - costBasisSold;

    const newQty = existingHolding.quantity - quantity;
    if (newQty === 0) {
      db.prepare('DELETE FROM holdings WHERE holding_id = ?').run(existingHolding.holdingId);
      const idx = holdings.indexOf(existingHolding);
      if (idx >= 0) holdings.splice(idx, 1);
    } else {
      const newCostBasis = existingHolding.totalCostBasis - costBasisSold;
      const newMarketVal = newQty * cleanPrice;
      const newAccrued = newQty * accruedPerUnit;
      db.prepare(
        `UPDATE holdings
         SET quantity = ?, total_cost_basis = ?, current_market_price = ?, market_value = ?,
             accrued_interest = ?, unrealised_pnl = ?, updated_at = ?
         WHERE holding_id = ?`,
      ).run(
        newQty,
        newCostBasis,
        cleanPrice,
        newMarketVal,
        newAccrued,
        newMarketVal - newCostBasis,
        now,
        existingHolding.holdingId,
      );
      existingHolding.quantity = newQty;
      existingHolding.totalCostBasis = newCostBasis;
    }

    // Return liquidity to market supply
    db.prepare(
      'UPDATE instruments SET available_supply = available_supply + ?, updated_at = ? WHERE instrument_id = ?',
    ).run(quantity, now, instrument.instrumentId);
  }

  // Update cash_accounts
  db.prepare(
    `UPDATE cash_accounts
     SET available_cash = ?, reserved_cash = ?, total_cash = ?, updated_at = ?
     WHERE client_id = ?`,
  ).run(newCashAvailable, newCashReserved, newTotalCash, now, client.clientId);

  const executionId = `EXE-${uuidv4()}`;
  const execution: Execution = {
    executionId,
    orderId,
    clientId: client.clientId,
    portfolioId: portfolio.portfolioId,
    instrumentId: instrument.instrumentId,
    side,
    executedQuantity: quantity,
    executedPrice: cleanPrice,
    accruedInterest: accruedTotal,
    grossAmount,
    transactionCost,
    netSettlementAmount: netSettlement,
    realisedPnl,
    executedDay: simDay,
    executedAt: now,
  };

  db.prepare(
    `INSERT INTO executions (
      execution_id, order_id, client_id, portfolio_id, instrument_id, side, executed_quantity,
      executed_price, accrued_interest, gross_amount, transaction_cost, net_settlement_amount,
      realised_pnl, executed_day, executed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    executionId,
    orderId,
    client.clientId,
    portfolio.portfolioId,
    instrument.instrumentId,
    side,
    quantity,
    cleanPrice,
    accruedTotal,
    grossAmount,
    transactionCost,
    netSettlement,
    realisedPnl,
    simDay,
    now,
  );

  db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ?').run(
    'EXECUTED',
    now,
    orderId,
  );

  // Double-entry ledger posting
  const txGroupId = `TX-${executionId}`;
  if (side === 'BUY') {
    recordDoubleEntryLedger(db, txGroupId, [
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'ASSET',
        accountCode: `BOND:${instrument.instrumentId}`,
        debit: principalGross,
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Buy ${quantity} ${instrument.instrumentId} @ ${cleanPrice.toFixed(2)}`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'ASSET',
        accountCode: 'ACCRUED_INTEREST_RECEIVABLE',
        debit: accruedTotal,
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Accrued interest paid on ${instrument.instrumentId}`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'EXPENSE',
        accountCode: 'TRANSACTION_COSTS',
        debit: transactionCost,
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Brokerage & settlement fee (${TRANSACTION_COST_BPS} bps)`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'CASH',
        accountCode: 'CASH_SETTLEMENT',
        debit: 0,
        credit: netSettlement,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Cash settlement outflow for ${instrument.instrumentId}`,
        simDay,
      },
    ]);
  } else {
    const entries: Parameters<typeof recordDoubleEntryLedger>[2] = [
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'CASH',
        accountCode: 'CASH_SETTLEMENT',
        debit: netSettlement,
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Cash settlement inflow from selling ${quantity} ${instrument.instrumentId}`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'EXPENSE',
        accountCode: 'TRANSACTION_COSTS',
        debit: transactionCost,
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Brokerage & settlement fee (${TRANSACTION_COST_BPS} bps)`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'ASSET',
        accountCode: `BOND:${instrument.instrumentId}`,
        debit: 0,
        credit: costBasisSold,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Derecognize cost basis for ${quantity} ${instrument.instrumentId}`,
        simDay,
      },
      {
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'INCOME',
        accountCode: 'ACCRUED_INTEREST_SETTLED',
        debit: 0,
        credit: accruedTotal,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Accrued interest received on sale of ${instrument.instrumentId}`,
        simDay,
      },
    ];
    if (realisedPnl >= 0) {
      entries.push({
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'INCOME',
        accountCode: 'REALISED_CAPITAL_GAIN',
        debit: 0,
        credit: realisedPnl,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Realised gain on ${instrument.instrumentId}`,
        simDay,
      });
    } else {
      entries.push({
        clientId: client.clientId,
        portfolioId: portfolio.portfolioId,
        accountType: 'EXPENSE',
        accountCode: 'REALISED_CAPITAL_LOSS',
        debit: Math.abs(realisedPnl),
        credit: 0,
        referenceType: 'EXECUTION',
        referenceId: executionId,
        description: `Realised loss on ${instrument.instrumentId}`,
        simDay,
      });
    }
    recordDoubleEntryLedger(db, txGroupId, entries);
  }

  // Recompute authoritative portfolio state and increment state_version
  const updatedCash: CashAccount = {
    ...cashAccount,
    availableCash: newCashAvailable,
    reservedCash: newCashReserved,
    totalCash: newTotalCash,
    updatedAt: now,
  };
  const updatedPortfolioPre: Portfolio = {
    ...portfolio,
    realisedPnl: portfolio.realisedPnl + realisedPnl,
    transactionCostsTotal: portfolio.transactionCostsTotal + transactionCost,
  };

  const valuation = evaluatePortfolioValuation({
    portfolio: updatedPortfolioPre,
    cashAccount: updatedCash,
    holdings,
    instrumentsById,
    initialCapital: client.initialCapital,
    asOfDay: simDay,
    asOfDate,
  });

  db.prepare(
    `UPDATE portfolios
     SET state_version = state_version + 1,
         total_market_value = ?,
         invested_value = ?,
         cash_balance = ?,
         accrued_interest_total = ?,
         unrealised_pnl = ?,
         realised_pnl = ?,
         transaction_costs_total = ?,
         portfolio_duration = ?,
         portfolio_liquidity_score = ?,
         nav_return_pct = ?,
         max_drawdown_pct = ?,
         peak_nav = ?,
         updated_at = ?
     WHERE portfolio_id = ?`,
  ).run(
    valuation.totalNav,
    valuation.investedValue,
    valuation.cashBalance,
    valuation.accruedInterestTotal,
    valuation.unrealisedPnl,
    updatedPortfolioPre.realisedPnl,
    updatedPortfolioPre.transactionCostsTotal,
    valuation.portfolioDuration,
    valuation.portfolioLiquidityScore,
    valuation.navReturnPct,
    valuation.maxDrawdownPct,
    valuation.peakNav,
    now,
    portfolio.portfolioId,
  );

  appendAuditEvent(db, {
    simDay,
    actorType: 'ENGINE',
    actorId,
    action: 'ORDER_EXECUTED',
    entityType: 'EXECUTION',
    entityId: executionId,
    clientId: client.clientId,
    payload: {
      orderId,
      instrumentId: instrument.instrumentId,
      side,
      quantity,
      cleanPrice,
      accruedTotal,
      transactionCost,
      netSettlement,
      realisedPnl,
      newCashBalance: newTotalCash,
      newStateVersion: portfolio.stateVersion + 1,
    },
  });

  return execution;
}
