import { describe, expect, it } from 'vitest';
import { appendAuditEvent, verifyAuditHashChain } from '../../src/audit/audit-service.ts';
import { coordinateProposedOrders } from '../../src/coordination/portfolio-coordinator/coordinator-service.ts';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import {
  computePolicyHash,
  getActiveMandate,
  updateClientMandateVersion,
} from '../../src/server/domain/mandates/mandate-engine.ts';
import { evaluateOrderCompliance } from '../../src/engines/compliance/compliance-engine.ts';
import {
  mapCashAccountRow,
  mapClientRow,
  mapHoldingRow,
  mapInstrumentRow,
  mapPortfolioRow,
  submitAndProcessOrder,
} from '../../src/engines/execution/execution-engine.ts';
import { analyzePortfolioLiquidity } from '../../src/engines/liquidity/liquidity-engine.ts';
import { optimisePortfolio } from '../../src/engines/portfolio-optimisation/portfolio-optimisation-engine.ts';
import { evaluatePortfolioValuation } from '../../src/engines/portfolio-valuation/portfolio-valuation-engine.ts';
import {
  computePortfolioRiskMetrics,
  runStressScenario,
  type StressScenarioType,
} from '../../src/engines/risk/risk-engine.ts';
import type { Instrument, PortfolioSnapshot } from '../../src/shared/types/domain.ts';

function loadClientContext(db: ReturnType<typeof createDatabase>, clientId = 'CLI-001') {
  const client = mapClientRow(db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId) as Record<string, unknown>);
  const portfolio = mapPortfolioRow(db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(clientId) as Record<string, unknown>);
  const cashAccount = mapCashAccountRow(db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(clientId) as Record<string, unknown>);
  const holdings = (db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<string, unknown>[]).map(mapHoldingRow);
  const instRows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
  const instrumentsById = new Map<string, Instrument>();
  for (const r of instRows) {
    const inst = mapInstrumentRow(r);
    instrumentsById.set(inst.instrumentId, inst);
  }
  const mandate = getActiveMandate(db, clientId);
  return { client, portfolio, cashAccount, holdings, instrumentsById, mandate };
}

describe('Core Quantitative, Compliance, Risk & Coordination Engines', () => {
  it('runs constrained optimisation with convergence and reports typed infeasibility diagnostics', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const ctx = loadClientContext(db, 'CLI-001');
    const valuation = evaluatePortfolioValuation({
      portfolio: ctx.portfolio,
      cashAccount: ctx.cashAccount,
      holdings: ctx.holdings,
      instrumentsById: ctx.instrumentsById,
      initialCapital: ctx.client.initialCapital,
      asOfDay: 0,
      asOfDate: '2026-01-01',
    });

    const opt = optimisePortfolio({
      clientId: ctx.client.clientId,
      nav: valuation.totalNav,
      cashBalance: valuation.cashBalance,
      mandate: ctx.mandate,
      currentHoldings: ctx.holdings,
      instruments: Array.from(ctx.instrumentsById.values()),
    });
    expect(opt.feasible).toBe(true);
    expect(opt.violatedConstraints).toHaveLength(0);
    expect(opt.expectedCashWeight).toBeGreaterThanOrEqual(ctx.mandate.minCashReservePct - 1e-3);

    // Impossible duration range must return typed infeasibility
    const infeasible = optimisePortfolio({
      clientId: ctx.client.clientId,
      nav: valuation.totalNav,
      cashBalance: valuation.cashBalance,
      mandate: { ...ctx.mandate, minDuration: 15, maxDuration: 5 },
      currentHoldings: ctx.holdings,
      instruments: Array.from(ctx.instrumentsById.values()),
    });
    expect(infeasible.feasible).toBe(false);
    expect(infeasible.violatedConstraints.length).toBeGreaterThan(0);
    expect(infeasible.proposedTrades).toHaveLength(0);
    db.close();
  });

  it('computes risk VaR/CVaR metrics and all 8 deterministic stress scenarios', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const ctx = loadClientContext(db, 'CLI-022');
    const valuation = evaluatePortfolioValuation({
      portfolio: ctx.portfolio,
      cashAccount: ctx.cashAccount,
      holdings: ctx.holdings,
      instrumentsById: ctx.instrumentsById,
      initialCapital: ctx.client.initialCapital,
      asOfDay: 0,
      asOfDate: '2026-01-01',
    });

    const metrics = computePortfolioRiskMetrics(valuation, [] as PortfolioSnapshot[]);
    expect(metrics.var95Daily).toBeGreaterThan(0);
    expect(metrics.var99Daily).toBeGreaterThan(metrics.var95Daily);
    expect(metrics.cvar95Daily).toBeGreaterThanOrEqual(metrics.var95Daily);
    expect(metrics.dv01Total).toBeGreaterThan(0);

    const scenarios: StressScenarioType[] = [
      'RATE_HIKE_100BPS',
      'RATE_HIKE_200BPS',
      'RATE_CUT_100BPS',
      'ISSUER_DOWNGRADE',
      'CREDIT_SPREAD_WIDENING',
      'LIQUIDITY_DETERIORATION',
      'MARKET_PRICE_SHOCK',
      'CLIENT_WITHDRAWAL_15PCT',
    ];
    for (const scenarioType of scenarios) {
      const impact = runStressScenario({
        scenarioType,
        valuation,
        instrumentsById: ctx.instrumentsById,
        asOfDate: '2026-01-01',
        clientName: ctx.client.name,
      });
      expect(Number.isFinite(impact.stressedNav)).toBe(true);
      expect(impact.traceDetails.length).toBeGreaterThan(10);
      if (scenarioType === 'RATE_HIKE_200BPS') {
        expect(impact.pnlImpact).toBeLessThan(0);
      }
      if (scenarioType === 'RATE_CUT_100BPS') {
        expect(impact.pnlImpact).toBeGreaterThan(0);
      }
    }
    db.close();
  });

  it('computes monotonic cash flow forecast and LCR in liquidity engine', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const ctx = loadClientContext(db, 'CLI-041');
    const valuation = evaluatePortfolioValuation({
      portfolio: ctx.portfolio,
      cashAccount: ctx.cashAccount,
      holdings: ctx.holdings,
      instrumentsById: ctx.instrumentsById,
      initialCapital: ctx.client.initialCapital,
      asOfDay: 0,
      asOfDate: '2026-01-01',
    });

    const liq = analyzePortfolioLiquidity({
      valuation,
      instrumentsById: ctx.instrumentsById,
      asOfDate: '2026-01-01',
    });
    expect(liq.liquidityCoverageRatio).toBeGreaterThan(1);
    const ladderSum = liq.maturityLadder.reduce((acc, b) => acc + b.marketValue, 0);
    expect(ladderSum).toBeCloseTo(valuation.investedValue, 2);
    for (let i = 1; i < liq.cashFlowForecast.length; i++) {
      expect(liq.cashFlowForecast[i].totalInflow).toBeGreaterThanOrEqual(
        liq.cashFlowForecast[i - 1].totalInflow,
      );
    }
    db.close();
  });

  it('enforces all compliance rules and blocks unsuitable or breaching orders', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const ctx = loadClientContext(db, 'CLI-001'); // Conservative: min AAA/AA+, no NCDs

    const ncdInst = Array.from(ctx.instrumentsById.values()).find((i) => i.instrumentType === 'NCD');
    expect(ncdInst).toBeDefined();

    // Unsuitable NCD / credit rating / concentration check
    const report = evaluateOrderCompliance({
      orderId: 'ORD-TEST-1',
      idempotencyKey: 'KEY-1',
      client: ctx.client,
      mandate: ctx.mandate,
      portfolio: ctx.portfolio,
      cashAccount: ctx.cashAccount,
      holdings: ctx.holdings,
      instrumentsById: ctx.instrumentsById,
      instrument: ncdInst!,
      side: 'BUY',
      quantity: 5000,
      orderMandateVersion: ctx.mandate.versionNumber - 1, // stale version
      orderPortfolioStateVersion: ctx.portfolio.stateVersion + 99, // stale state
      simDay: 5,
      asOfDate: '2026-01-06',
      dataAsOfDay: 0, // stale market data (>1 day diff)
      duplicateIdempotencyExists: true,
    });

    expect(report.overallPassed).toBe(false);
    expect(report.failedRuleIds).toContain('RULE_01_SUITABILITY');
    expect(report.failedRuleIds).toContain('RULE_06_CASH_AVAILABILITY');
    expect(report.failedRuleIds).toContain('RULE_09_DATA_FRESHNESS');
    expect(report.failedRuleIds).toContain('RULE_10_MANDATE_VERSION');
    expect(report.failedRuleIds).toContain('RULE_11_PORTFOLIO_STATE_VERSION');
    expect(report.failedRuleIds).toContain('RULE_12_DUPLICATE_ORDER');

    // Submitting via execution engine rejects unsuitable order at gate
    const apiBlocked = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: ncdInst!.instrumentId,
      side: 'BUY',
      quantity: 100,
      executeImmediately: true,
    });
    expect(apiBlocked.order.status).toBe('REJECTED');
    expect(apiBlocked.execution).toBeNull();
    expect(apiBlocked.compliance.failedRuleIds).toContain('RULE_01_SUITABILITY');
    db.close();
  });

  it('tracks immutable mandate versions, hashes deterministically, and invalidates stale approved orders', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const ctx = loadClientContext(db, 'CLI-011');
    const hash1 = computePolicyHash(ctx.mandate);
    const hash2 = computePolicyHash(ctx.mandate);
    expect(hash1).toBe(hash2);

    // Approve (but do not execute yet) a compliant G-Sec BUY order on mandate v1
    const gsec = Array.from(ctx.instrumentsById.values()).find((i) => i.instrumentType === 'GSEC')!;
    const approved = submitAndProcessOrder(db, {
      clientId: 'CLI-011',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 10,
      executeImmediately: false,
    });
    expect(approved.order.status).toBe('APPROVED');

    // Updating mandate must bump version and mark pending/approved v1 orders EXPIRED
    const updated = updateClientMandateVersion(
      db,
      'CLI-011',
      {
        allowedAssetClasses: ctx.mandate.allowedAssetClasses,
        minCreditRating: ctx.mandate.minCreditRating,
        maxIssuerExposure: ctx.mandate.maxIssuerExposure,
        maxSectorExposure: ctx.mandate.maxSectorExposure,
        minDuration: ctx.mandate.minDuration,
        maxDuration: ctx.mandate.maxDuration,
        minLiquidityScore: ctx.mandate.minLiquidityScore,
        minCashReservePct: ctx.mandate.minCashReservePct,
        maxConcentration: ctx.mandate.maxConcentration,
        excludedIssuers: ctx.mandate.excludedIssuers,
      },
      0,
      'TEST_SUITE',
    );
    expect(updated.newMandate.versionNumber).toBe(ctx.mandate.versionNumber + 1);
    expect(updated.invalidatedOrderCount).toBe(1);
    db.close();
  });

  it('allocates constrained instrument capacity fairly across clients and detects audit tampering', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const instRows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
    const instrumentsById = new Map<string, Instrument>();
    for (const r of instRows) {
      const m = mapInstrumentRow(r);
      instrumentsById.set(m.instrumentId, m);
    }

    const firstInst = Array.from(instrumentsById.values())[0];
    // Artificially constrain supply to 200 units
    firstInst.availableSupply = 200;
    const coord = coordinateProposedOrders(
      db,
      1,
      [
        { clientId: 'CLT-001', instrumentId: firstInst.instrumentId, side: 'BUY', quantity: 150 },
        { clientId: 'CLT-002', instrumentId: firstInst.instrumentId, side: 'BUY', quantity: 150 },
        { clientId: 'CLT-003', instrumentId: firstInst.instrumentId, side: 'BUY', quantity: 150 },
      ],
      instrumentsById,
    );
    expect(coord.decisions).toHaveLength(1);
    expect(coord.decisions[0].capacityConstrained).toBe(true);
    const totalAllocated = coord.approvedOrders.reduce((acc, o) => acc + o.quantity, 0);
    expect(totalAllocated).toBeLessThanOrEqual(200);
    expect(totalAllocated).toBeGreaterThan(0);

    // Verify audit hash chain before and after tampering
    appendAuditEvent(db, {
      simDay: 1,
      actorType: 'SYSTEM',
      actorId: 'TEST',
      action: 'TEST_EVENT',
      entityType: 'SYSTEM',
      entityId: 'SYS-1',
      payload: { ok: true },
    });
    expect(verifyAuditHashChain(db).valid).toBe(true);
    db.prepare("UPDATE audit_events SET payload_json = '{\"tampered\":true}' WHERE rowid = 1").run();
    expect(verifyAuditHashChain(db).valid).toBe(false);
    db.close();
  });
});
