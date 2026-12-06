import type Database from 'better-sqlite3';
import { Router, type Request, type Response } from 'express';
import {
  AiReviewClientRequestSchema,
  ClientFilterSchema,
  CreateOrderSchema,
  InstrumentFilterSchema,
  OptimiseRequestSchema,
  OrderFilterSchema,
  SafeHaltRequestSchema,
  SimulationResetSchema,
  SimulationStartSchema,
  SimulationStepSchema,
  StressTestRequestSchema,
  UpdateMandateSchema,
} from '../shared/schemas/api.ts';
import type { Instrument, PortfolioSnapshot } from '../shared/types/domain.ts';
import { orchestrateClientAgentReview } from '../agents/agent-orchestrator.ts';
import { AGENT_ROLE_POLICIES } from '../agents/types.ts';
import { groqProvider } from '../ai/groq-provider.ts';
import { appendAuditEvent, verifyAuditHashChain } from '../audit/audit-service.ts';
import {
  getActiveMandate,
  getMandateHistory,
  updateClientMandateVersion,
} from '../server/domain/mandates/mandate-engine.ts';
import { generateCouponSchedule, priceBondFromMarketPrice } from '../engines/bond-pricing/bond-pricing-engine.ts';
import {
  mapCashAccountRow,
  mapClientRow,
  mapHoldingRow,
  mapInstrumentRow,
  mapOrderRow,
  mapPortfolioRow,
  submitAndProcessOrder,
} from '../engines/execution/execution-engine.ts';
import { analyzePortfolioLiquidity } from '../engines/liquidity/liquidity-engine.ts';
import { optimisePortfolio } from '../engines/portfolio-optimisation/portfolio-optimisation-engine.ts';
import { evaluatePortfolioValuation } from '../engines/portfolio-valuation/portfolio-valuation-engine.ts';
import { computePortfolioRiskMetrics, runStressScenario } from '../engines/risk/risk-engine.ts';
import { NotFoundError, ValidationError } from '../server/shared/errors.ts';
import {
  advanceSimulationDays,
  getSimulationStatus,
  resetSimulation,
  setSimulationSafeHalt,
} from '../simulation/scheduler/simulation-engine.ts';

function parseOrThrow<T>(schema: { safeParse: (d: unknown) => { success: boolean; data?: T; error?: { issues: unknown[] } } }, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationError('Request validation failed', result.error?.issues);
  }
  return result.data!;
}

function mapSnapshotRow(row: Record<string, unknown>): PortfolioSnapshot {
  return {
    snapshotId: String(row.snapshot_id),
    clientId: String(row.client_id),
    portfolioId: String(row.portfolio_id),
    simDay: Number(row.sim_day),
    asOfDate: String(row.as_of_date),
    nav: Number(row.nav),
    cashBalance: Number(row.cash_balance),
    investedValue: Number(row.invested_value),
    portfolioDuration: Number(row.portfolio_duration),
    var95: Number(row.var_95),
    cvar95: Number(row.cvar_95),
    drawdownPct: Number(row.drawdown_pct),
  };
}

function buildInstrumentsMap(db: Database.Database): Map<string, Instrument> {
  const rows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
  const map = new Map<string, Instrument>();
  for (const r of rows) {
    const inst = mapInstrumentRow(r);
    map.set(inst.instrumentId, inst);
  }
  return map;
}

export interface SimulationController {
  start: (daysPerTick?: number) => void;
  pause: () => void;
  resume: () => void;
  isRunning: () => boolean;
}

export function createSimulationController(db: Database.Database): SimulationController {
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let stepSize = 5;

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    running = false;
  };

  const startLoop = (daysPerTick = 5) => {
    const preStatus = getSimulationStatus(db);
    if (preStatus.status === 'SAFE_HALT') {
      return;
    }
    stepSize = Math.max(1, Math.min(30, daysPerTick));
    if (running) return;
    running = true;
    db.prepare("UPDATE simulation_runs SET status = 'RUNNING', updated_at = ? WHERE run_id = (SELECT run_id FROM simulation_runs ORDER BY rowid DESC LIMIT 1)").run(
      new Date().toISOString(),
    );

    timer = setInterval(() => {
      try {
        const status = getSimulationStatus(db);
        if (status.status === 'SAFE_HALT') {
          stopTimer();
          return;
        }
        if (status.currentDay >= status.totalDays) {
          stopTimer();
          db.prepare("UPDATE simulation_runs SET status = 'COMPLETED', updated_at = ? WHERE run_id = ?").run(
            new Date().toISOString(),
            status.runId,
          );
          return;
        }
        advanceSimulationDays(db, stepSize, { autoRebalance: true });
        const after = getSimulationStatus(db);
        if (after.currentDay < after.totalDays && running && after.status !== 'SAFE_HALT') {
          db.prepare("UPDATE simulation_runs SET status = 'RUNNING' WHERE run_id = ?").run(after.runId);
        } else if (after.currentDay >= after.totalDays || after.status === 'SAFE_HALT') {
          stopTimer();
        }
      } catch (err) {
        console.error('Simulation background tick error:', err);
        stopTimer();
      }
    }, 350);
  };

  return {
    start: (daysPerTick = 5) => startLoop(daysPerTick),
    pause: () => {
      stopTimer();
      const st = getSimulationStatus(db);
      if (st.status !== 'SAFE_HALT' && st.currentDay < st.totalDays) {
        db.prepare("UPDATE simulation_runs SET status = 'PAUSED', updated_at = ? WHERE run_id = ?").run(
          new Date().toISOString(),
          st.runId,
        );
      }
    },
    resume: () => startLoop(stepSize),
    isRunning: () => running,
  };
}

export function createApiRouter(db: Database.Database, simController: SimulationController): Router {
  const router = Router();

  // 1. Health
  router.get('/health', (_req: Request, res: Response) => {
    const sim = getSimulationStatus(db);
    const clientCount = (db.prepare('SELECT COUNT(*) AS cnt FROM clients').get() as { cnt: number }).cnt;
    res.json({
      status: 'ok',
      service: 'yubi-sentinel',
      clientsCount: clientCount,
      simulationDay: sim.currentDay,
      simulationStatus: sim.status,
      timestamp: new Date().toISOString(),
    });
  });

  // 2. Clients list with search & filters
  router.get('/clients', (req: Request, res: Response) => {
    const q = parseOrThrow(ClientFilterSchema, req.query);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.archetype) {
      clauses.push('c.archetype = ?');
      params.push(q.archetype);
    }
    if (q.search) {
      clauses.push('(c.name LIKE ? OR c.client_id LIKE ? OR c.investment_objective LIKE ?)');
      const like = `%${q.search}%`;
      params.push(like, like, like);
    }
    if (q.minRating) {
      clauses.push('mv.min_credit_rating = ?');
      params.push(q.minRating);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT c.*, p.portfolio_id, p.total_market_value, p.invested_value, p.cash_balance,
                p.unrealised_pnl, p.realised_pnl, p.coupon_income_total, p.portfolio_duration,
                p.portfolio_liquidity_score, p.nav_return_pct, p.max_drawdown_pct,
                mv.min_credit_rating, mv.max_duration, mv.min_duration, mv.min_cash_reserve_pct,
                mv.max_issuer_exposure, mv.max_sector_exposure, mv.max_concentration
         FROM clients c
         JOIN portfolios p ON p.client_id = c.client_id
         JOIN mandates m ON m.client_id = c.client_id
         JOIN mandate_versions mv ON mv.mandate_id = m.mandate_id AND mv.version_number = m.active_version
         ${whereSql}
         ORDER BY c.client_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, q.limit, q.offset) as Record<string, unknown>[];

    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM clients c
         JOIN mandates m ON m.client_id = c.client_id
         JOIN mandate_versions mv ON mv.mandate_id = m.mandate_id AND mv.version_number = m.active_version
         ${whereSql}`,
      )
      .get(...params) as { cnt: number };

    res.json({
      total: totalRow.cnt,
      clients: rows.map((r) => ({
        clientId: String(r.client_id),
        name: String(r.name),
        archetype: String(r.archetype),
        investmentObjective: String(r.investment_objective),
        riskProfile: String(r.risk_profile),
        investmentHorizonYears: Number(r.investment_horizon_years),
        initialCapital: Number(r.initial_capital),
        rebalancingTolerance: Number(r.rebalancing_tolerance),
        currentMandateVersion: Number(r.current_mandate_version),
        portfolioId: String(r.portfolio_id),
        totalMarketValue: Number(r.total_market_value),
        investedValue: Number(r.invested_value),
        cashBalance: Number(r.cash_balance),
        unrealisedPnl: Number(r.unrealised_pnl),
        realisedPnl: Number(r.realised_pnl),
        couponIncomeTotal: Number(r.coupon_income_total),
        portfolioDuration: Number(r.portfolio_duration),
        portfolioLiquidityScore: Number(r.portfolio_liquidity_score),
        navReturnPct: Number(r.nav_return_pct),
        maxDrawdownPct: Number(r.max_drawdown_pct),
        minCreditRating: String(r.min_credit_rating),
        minDuration: Number(r.min_duration),
        maxDuration: Number(r.max_duration),
        minCashReservePct: Number(r.min_cash_reserve_pct),
        maxIssuerExposure: Number(r.max_issuer_exposure),
        maxSectorExposure: Number(r.max_sector_exposure),
        maxConcentration: Number(r.max_concentration),
      })),
    });
  });

  // 3. Single client detail
  router.get('/clients/:id', (req: Request, res: Response) => {
    const clientRow = db
      .prepare('SELECT * FROM clients WHERE client_id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!clientRow) {
      throw new NotFoundError(`Client ${req.params.id} not found`);
    }
    const client = mapClientRow(clientRow);
    const mandate = getActiveMandate(db, client.clientId);
    const portfolio = mapPortfolioRow(
      db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    const cashAccount = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    res.json({ client, mandate, portfolio, cashAccount });
  });

  // 4. Client authoritative portfolio view
  router.get('/clients/:id/portfolio', (req: Request, res: Response) => {
    const clientRow = db
      .prepare('SELECT * FROM clients WHERE client_id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!clientRow) {
      throw new NotFoundError(`Client ${req.params.id} not found`);
    }
    const client = mapClientRow(clientRow);
    const portfolio = mapPortfolioRow(
      db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    const cashAccount = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    const holdings = (
      db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
        string,
        unknown
      >[]
    ).map(mapHoldingRow);

    const instrumentsById = buildInstrumentsMap(db);
    const sim = getSimulationStatus(db);

    const valuation = evaluatePortfolioValuation({
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      initialCapital: client.initialCapital,
      asOfDay: sim.currentDay,
      asOfDate: sim.currentDate,
    });

    const snapshots = (
      db
        .prepare('SELECT * FROM portfolio_snapshots WHERE client_id = ? ORDER BY sim_day ASC')
        .all(client.clientId) as Record<string, unknown>[]
    ).map(mapSnapshotRow);

    const risk = computePortfolioRiskMetrics(valuation, snapshots);
    const liquidity = analyzePortfolioLiquidity({
      valuation,
      instrumentsById,
      asOfDate: sim.currentDate,
    });
    const mandate = getActiveMandate(db, client.clientId);

    res.json({
      client,
      mandate,
      valuation,
      risk,
      liquidity,
      snapshots,
    });
  });

  // 5. Client mandate & version history
  router.get('/clients/:id/mandate', (req: Request, res: Response) => {
    const clientRow = db
      .prepare('SELECT * FROM clients WHERE client_id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!clientRow) {
      throw new NotFoundError(`Client ${req.params.id} not found`);
    }
    const activeMandate = getActiveMandate(db, String(req.params.id));
    const history = getMandateHistory(db, String(req.params.id));
    res.json({ activeMandate, history });
  });

  // Update client mandate (creates new version + invalidates stale orders)
  router.put('/clients/:id/mandate', (req: Request, res: Response) => {
    const body = parseOrThrow(UpdateMandateSchema, req.body);
    const sim = getSimulationStatus(db);
    const result = updateClientMandateVersion(db, String(req.params.id), body, sim.currentDay, 'PORTFOLIO_MANAGER');
    res.json(result);
  });

  // Optimise client portfolio
  router.post('/clients/:id/optimise', (req: Request, res: Response) => {
    const body = parseOrThrow(OptimiseRequestSchema, { ...req.body, clientId: req.params.id });
    const clientRow = db
      .prepare('SELECT * FROM clients WHERE client_id = ?')
      .get(body.clientId) as Record<string, unknown> | undefined;
    if (!clientRow) {
      throw new NotFoundError(`Client ${body.clientId} not found`);
    }
    const client = mapClientRow(clientRow);
    const portfolio = mapPortfolioRow(
      db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    const cashAccount = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
    );
    const holdings = (
      db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
        string,
        unknown
      >[]
    ).map(mapHoldingRow);
    const instruments = (
      db.prepare('SELECT * FROM instruments ORDER BY instrument_id ASC').all() as Record<string, unknown>[]
    ).map(mapInstrumentRow);
    const mandate = getActiveMandate(db, client.clientId);

    const opt = optimisePortfolio({
      clientId: client.clientId,
      nav: portfolio.totalMarketValue,
      cashBalance: cashAccount.availableCash,
      mandate,
      currentHoldings: holdings,
      instruments,
      riskAversion: body.riskAversion,
      maxTurnoverPct: body.maxTurnoverPct,
    });

    const executions = [];
    if (body.executeTrades && opt.feasible) {
      for (const tr of opt.proposedTrades) {
        const execRes = submitAndProcessOrder(db, {
          clientId: client.clientId,
          instrumentId: tr.instrumentId,
          side: tr.side,
          quantity: tr.quantity,
          executeImmediately: true,
          actorId: 'OPTIMISER_API',
        });
        executions.push(execRes);
      }
    }

    res.json({ optimisation: opt, executions });
  });

  // 6. Instruments universe
  router.get('/instruments', (req: Request, res: Response) => {
    const q = parseOrThrow(InstrumentFilterSchema, req.query);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.type) {
      clauses.push('instrument_type = ?');
      params.push(q.type);
    }
    if (q.sector) {
      clauses.push('sector = ?');
      params.push(q.sector);
    }
    if (q.rating) {
      clauses.push('credit_rating = ?');
      params.push(q.rating);
    }
    if (q.status) {
      clauses.push('status = ?');
      params.push(q.status);
    }
    if (q.search) {
      clauses.push('(instrument_id LIKE ? OR issuer_name LIKE ? OR isin LIKE ?)');
      const like = `%${q.search}%`;
      params.push(like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT * FROM instruments ${whereSql} ORDER BY instrument_type, yield_to_maturity DESC`)
      .all(...params) as Record<string, unknown>[];

    res.json({
      total: rows.length,
      instruments: rows.map(mapInstrumentRow),
    });
  });

  // Instrument pricing & cashflow schedule inspection
  router.get('/instruments/:id/pricing', (req: Request, res: Response) => {
    const row = db
      .prepare('SELECT * FROM instruments WHERE instrument_id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new NotFoundError(`Instrument ${req.params.id} not found`);
    }
    const inst = mapInstrumentRow(row);
    const sim = getSimulationStatus(db);
    const spec = {
      instrumentId: inst.instrumentId,
      faceValue: inst.faceValue,
      couponRate: inst.couponRate,
      couponFrequency: inst.couponFrequency,
      issueDate: inst.issueDate,
      maturityDate: inst.maturityDate,
      paymentConvention: inst.paymentConvention,
    };
    const pricing =
      inst.status === 'MATURED'
        ? null
        : priceBondFromMarketPrice(spec, sim.currentDate, inst.marketPrice);
    const schedule = inst.status === 'MATURED' ? [] : generateCouponSchedule(spec, sim.currentDate);
    res.json({ instrument: inst, asOfDate: sim.currentDate, pricing, schedule });
  });

  // 7. Aggregate Portfolios Summary
  router.get('/portfolios/summary', (_req: Request, res: Response) => {
    const sim = getSimulationStatus(db);
    const clients = (db.prepare('SELECT * FROM clients').all() as Record<string, unknown>[]).map(mapClientRow);
    const portfolios = (db.prepare('SELECT * FROM portfolios').all() as Record<string, unknown>[]).map(mapPortfolioRow);

    const totalAum = portfolios.reduce((a, p) => a + p.totalMarketValue, 0);
    const totalInitialCapital = clients.reduce((a, c) => a + c.initialCapital, 0);
    const totalCash = portfolios.reduce((a, p) => a + p.cashBalance, 0);
    const totalInvested = portfolios.reduce((a, p) => a + p.investedValue, 0);
    const totalAccrued = portfolios.reduce((a, p) => a + p.accruedInterestTotal, 0);
    const totalUnrealisedPnl = portfolios.reduce((a, p) => a + p.unrealisedPnl, 0);
    const totalRealisedPnl = portfolios.reduce((a, p) => a + p.realisedPnl, 0);
    const totalCouponIncome = portfolios.reduce((a, p) => a + p.couponIncomeTotal, 0);
    const totalTransactionCosts = portfolios.reduce((a, p) => a + p.transactionCostsTotal, 0);

    const weightedDuration =
      totalAum > 0
        ? portfolios.reduce((a, p) => a + p.portfolioDuration * p.totalMarketValue, 0) / totalAum
        : 0;
    const weightedLiquidity =
      totalAum > 0
        ? portfolios.reduce((a, p) => a + p.portfolioLiquidityScore * p.totalMarketValue, 0) / totalAum
        : 0;

    // Asset class, credit quality, and sector distribution across all holdings
    const holdingJoinRows = db
      .prepare(
        `SELECT h.market_value, i.instrument_type, i.credit_rating, i.sector, c.archetype
         FROM holdings h
         JOIN instruments i ON i.instrument_id = h.instrument_id
         JOIN clients c ON c.client_id = h.client_id
         WHERE h.quantity > 0`,
      )
      .all() as Array<{
      market_value: number;
      instrument_type: string;
      credit_rating: string;
      sector: string;
      archetype: string;
    }>;

    const assetClassAllocation: Record<string, number> = { CASH: totalCash };
    const creditDistribution: Record<string, number> = {};
    const sectorAllocation: Record<string, number> = {};
    for (const row of holdingJoinRows) {
      assetClassAllocation[row.instrument_type] =
        (assetClassAllocation[row.instrument_type] || 0) + row.market_value;
      creditDistribution[row.credit_rating] =
        (creditDistribution[row.credit_rating] || 0) + row.market_value;
      sectorAllocation[row.sector] = (sectorAllocation[row.sector] || 0) + row.market_value;
    }

    // Archetype breakdown
    const archetypeBreakdown = db
      .prepare(
        `SELECT c.archetype, COUNT(*) AS client_count, SUM(p.total_market_value) AS aum,
                AVG(p.nav_return_pct) AS avg_return_pct, AVG(p.portfolio_duration) AS avg_duration
         FROM clients c
         JOIN portfolios p ON p.client_id = c.client_id
         GROUP BY c.archetype`,
      )
      .all();

    // Order stats
    const orderStatsRows = db
      .prepare('SELECT status, COUNT(*) AS cnt FROM orders GROUP BY status')
      .all() as Array<{ status: string; cnt: number }>;
    const orderCounts: Record<string, number> = {};
    for (const r of orderStatsRows) {
      orderCounts[r.status] = r.cnt;
    }

    // Aggregate NAV curve from snapshots
    const navHistory = db
      .prepare(
        `SELECT sim_day AS simDay, as_of_date AS asOfDate,
                SUM(nav) AS totalNav, SUM(cash_balance) AS totalCash, SUM(invested_value) AS totalInvested,
                AVG(portfolio_duration) AS avgDuration, AVG(drawdown_pct) AS avgDrawdownPct
         FROM portfolio_snapshots
         GROUP BY sim_day
         ORDER BY sim_day ASC`,
      )
      .all();

    res.json({
      totalClients: clients.length,
      totalAum,
      totalInitialCapital,
      totalCash,
      cashAllocationPct: totalAum > 0 ? (totalCash / totalAum) * 100 : 0,
      totalInvested,
      totalAccrued,
      totalUnrealisedPnl,
      totalRealisedPnl,
      totalCouponIncome,
      totalTransactionCosts,
      aggregateReturnPct:
        totalInitialCapital > 0 ? ((totalAum - totalInitialCapital) / totalInitialCapital) * 100 : 0,
      weightedDuration,
      weightedLiquidity,
      assetClassAllocation,
      creditDistribution,
      sectorAllocation,
      archetypeBreakdown,
      orderCounts: {
        pending: (orderCounts.DRAFT || 0) + (orderCounts.PROPOSED || 0) + (orderCounts.VALIDATING || 0) + (orderCounts.APPROVED || 0),
        executed: orderCounts.EXECUTED || 0,
        rejected: orderCounts.REJECTED || 0,
        expired: orderCounts.EXPIRED || 0,
      },
      navHistory,
      simulation: sim,
    });
  });

  // 8. Portfolio by ID
  router.get('/portfolios/:id', (req: Request, res: Response) => {
    const portRow = db
      .prepare('SELECT * FROM portfolios WHERE portfolio_id = ? OR client_id = ?')
      .get(req.params.id, req.params.id) as Record<string, unknown> | undefined;
    if (!portRow) {
      throw new NotFoundError(`Portfolio ${req.params.id} not found`);
    }
    const portfolio = mapPortfolioRow(portRow);
    const client = mapClientRow(
      db.prepare('SELECT * FROM clients WHERE client_id = ?').get(portfolio.clientId) as Record<string, unknown>,
    );
    const cashAccount = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE portfolio_id = ?').get(portfolio.portfolioId) as Record<
        string,
        unknown
      >,
    );
    const holdings = (
      db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
        string,
        unknown
      >[]
    ).map(mapHoldingRow);
    const sim = getSimulationStatus(db);
    const valuation = evaluatePortfolioValuation({
      portfolio,
      cashAccount,
      holdings,
      instrumentsById: buildInstrumentsMap(db),
      initialCapital: client.initialCapital,
      asOfDay: sim.currentDay,
      asOfDate: sim.currentDate,
    });
    res.json({ client, portfolio, valuation });
  });

  // 9. Risk Overview across all 50 accounts
  router.get('/risk/overview', (_req: Request, res: Response) => {
    const sim = getSimulationStatus(db);
    const instrumentsById = buildInstrumentsMap(db);
    const clients = (db.prepare('SELECT * FROM clients ORDER BY client_id ASC').all() as Record<string, unknown>[]).map(
      mapClientRow,
    );

    const perClientRisk = clients.map((client) => {
      const portfolio = mapPortfolioRow(
        db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const cashAccount = mapCashAccountRow(
        db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const holdings = (
        db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
          string,
          unknown
        >[]
      ).map(mapHoldingRow);
      const snapshots = (
        db
          .prepare('SELECT * FROM portfolio_snapshots WHERE client_id = ? ORDER BY sim_day DESC LIMIT 60')
          .all(client.clientId) as Record<string, unknown>[]
      ).map(mapSnapshotRow);

      const valuation = evaluatePortfolioValuation({
        portfolio,
        cashAccount,
        holdings,
        instrumentsById,
        initialCapital: client.initialCapital,
        asOfDay: sim.currentDay,
        asOfDate: sim.currentDate,
      });
      const metrics = computePortfolioRiskMetrics(valuation, snapshots);
      return {
        ...metrics,
        clientName: client.name,
        archetype: client.archetype,
      };
    });

    const totalAum = perClientRisk.reduce((a, r) => a + r.totalNav, 0);
    const totalVar95 = perClientRisk.reduce((a, r) => a + r.var95Daily, 0);
    const totalCvar95 = perClientRisk.reduce((a, r) => a + r.cvar95Daily, 0);
    const totalDv01 = perClientRisk.reduce((a, r) => a + r.dv01Total, 0);
    const avgVolPct =
      totalAum > 0
        ? perClientRisk.reduce((a, r) => a + r.parametricAnnualVolPct * r.totalNav, 0) / totalAum
        : 0;
    const worstDrawdownPct = Math.max(0, ...perClientRisk.map((r) => r.maxDrawdownPct));

    res.json({
      asOfDay: sim.currentDay,
      asOfDate: sim.currentDate,
      benchmarkRate: sim.benchmarkRate,
      marketRegime: sim.marketRegime,
      aggregate: {
        totalAum,
        totalVar95Daily: totalVar95,
        totalCvar95Daily: totalCvar95,
        totalDv01,
        weightedAnnualVolPct: avgVolPct,
        worstDrawdownPct,
      },
      clients: perClientRisk,
    });
  });

  // Stress test execution endpoint
  router.post('/risk/stress-test', (req: Request, res: Response) => {
    const body = parseOrThrow(StressTestRequestSchema, req.body);
    const sim = getSimulationStatus(db);
    const instrumentsById = buildInstrumentsMap(db);
    const clients = body.clientId
      ? [
          mapClientRow(
            db.prepare('SELECT * FROM clients WHERE client_id = ?').get(body.clientId) as Record<string, unknown>,
          ),
        ]
      : (db.prepare('SELECT * FROM clients ORDER BY client_id ASC').all() as Record<string, unknown>[]).map(
          mapClientRow,
        );

    if (clients.length === 0 || !clients[0]) {
      throw new NotFoundError(`Client ${body.clientId} not found`);
    }

    const impacts = clients.map((client) => {
      const portfolio = mapPortfolioRow(
        db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const cashAccount = mapCashAccountRow(
        db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const holdings = (
        db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
          string,
          unknown
        >[]
      ).map(mapHoldingRow);
      const valuation = evaluatePortfolioValuation({
        portfolio,
        cashAccount,
        holdings,
        instrumentsById,
        initialCapital: client.initialCapital,
        asOfDay: sim.currentDay,
        asOfDate: sim.currentDate,
      });

      return runStressScenario({
        scenarioType: body.scenarioType,
        valuation,
        instrumentsById,
        asOfDate: sim.currentDate,
        targetIssuerId: body.targetIssuerId,
        clientName: client.name,
      });
    });

    const totalBaseNav = impacts.reduce((a, i) => a + i.baseNav, 0);
    const totalPnlImpact = impacts.reduce((a, i) => a + i.pnlImpact, 0);

    appendAuditEvent(db, {
      simDay: sim.currentDay,
      actorType: 'API',
      actorId: 'RISK_OFFICER',
      action: 'STRESS_TEST_EXECUTED',
      entityType: 'RISK_SCENARIO',
      entityId: body.scenarioType,
      clientId: body.clientId ?? null,
      payload: {
        scenarioType: body.scenarioType,
        clientsEvaluated: impacts.length,
        totalPnlImpact,
      },
    });

    res.json({
      scenarioType: body.scenarioType,
      asOfDate: sim.currentDate,
      aggregate: {
        totalBaseNav,
        totalPnlImpact,
        totalPnlImpactPct: totalBaseNav > 0 ? (totalPnlImpact / totalBaseNav) * 100 : 0,
      },
      impacts,
    });
  });

  // 10. Liquidity Overview
  router.get('/liquidity/overview', (_req: Request, res: Response) => {
    const sim = getSimulationStatus(db);
    const instrumentsById = buildInstrumentsMap(db);
    const clients = (db.prepare('SELECT * FROM clients ORDER BY client_id ASC').all() as Record<string, unknown>[]).map(
      mapClientRow,
    );

    const perClient = clients.map((client) => {
      const portfolio = mapPortfolioRow(
        db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const cashAccount = mapCashAccountRow(
        db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
      );
      const holdings = (
        db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<
          string,
          unknown
        >[]
      ).map(mapHoldingRow);
      const valuation = evaluatePortfolioValuation({
        portfolio,
        cashAccount,
        holdings,
        instrumentsById,
        initialCapital: client.initialCapital,
        asOfDay: sim.currentDay,
        asOfDate: sim.currentDate,
      });
      const liq = analyzePortfolioLiquidity({
        valuation,
        instrumentsById,
        asOfDate: sim.currentDate,
      });
      return {
        ...liq,
        clientName: client.name,
        archetype: client.archetype,
      };
    });

    const ladderOrder = ['0-90d', '91-180d', '181-365d', '1-3Y', '3-5Y', '5Y+'] as const;
    const totalAum = perClient.reduce((a, c) => a + c.totalNav, 0);
    const aggregateLadder = ladderOrder.map((b) => {
      const mv = perClient.reduce((acc, c) => {
        const found = c.maturityLadder.find((m) => m.bucket === b);
        return acc + (found?.marketValue || 0);
      }, 0);
      return {
        bucket: b,
        marketValue: mv,
        weightPct: totalAum > 0 ? (mv / totalAum) * 100 : 0,
      };
    });

    const horizons = [30, 90, 180, 365, 730] as const;
    const aggregateForecast = horizons.map((hz) => ({
      horizonDays: hz,
      projectedCoupons: perClient.reduce(
        (acc, c) => acc + (c.cashFlowForecast.find((f) => f.horizonDays === hz)?.projectedCoupons || 0),
        0,
      ),
      projectedPrincipal: perClient.reduce(
        (acc, c) => acc + (c.cashFlowForecast.find((f) => f.horizonDays === hz)?.projectedPrincipal || 0),
        0,
      ),
      totalInflow: perClient.reduce(
        (acc, c) => acc + (c.cashFlowForecast.find((f) => f.horizonDays === hz)?.totalInflow || 0),
        0,
      ),
    }));

    res.json({
      asOfDay: sim.currentDay,
      asOfDate: sim.currentDate,
      aggregate: {
        totalCash: perClient.reduce((a, c) => a + c.cashBalance, 0),
        totalHighLiquidity: perClient.reduce((a, c) => a + c.highLiquidityAssetsValue, 0),
        totalMediumLiquidity: perClient.reduce((a, c) => a + c.mediumLiquidityAssetsValue, 0),
        totalLowLiquidity: perClient.reduce((a, c) => a + c.lowLiquidityAssetsValue, 0),
        avgLcr: perClient.reduce((a, c) => a + c.liquidityCoverageRatio, 0) / Math.max(1, perClient.length),
      },
      aggregateLadder,
      aggregateForecast,
      clients: perClient,
    });
  });

  // 11. Compliance Overview
  router.get('/compliance/overview', (_req: Request, res: Response) => {
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS total_checks,
                SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed_checks,
                SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) AS failed_checks
         FROM compliance_checks`,
      )
      .get() as { total_checks: number; passed_checks: number | null; failed_checks: number | null };

    const executedBreaches = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT o.order_id) AS breaches
           FROM orders o
           JOIN compliance_checks c ON c.order_id = o.order_id
           WHERE o.status = 'EXECUTED' AND c.passed = 0`,
        )
        .get() as { breaches: number }
    ).breaches;

    const byRule = db
      .prepare(
        `SELECT rule_id AS ruleId, rule_name AS ruleName,
                COUNT(*) AS total,
                SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed,
                SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) AS failed
         FROM compliance_checks
         GROUP BY rule_id, rule_name
         ORDER BY rule_id ASC`,
      )
      .all();

    const recentFailures = db
      .prepare(
        `SELECT cc.*, c.name AS client_name, o.instrument_id, o.side, o.quantity
         FROM compliance_checks cc
         JOIN clients c ON c.client_id = cc.client_id
         LEFT JOIN orders o ON o.order_id = cc.order_id
         WHERE cc.passed = 0
         ORDER BY cc.checked_at DESC
         LIMIT 50`,
      )
      .all();

    const recentChecks = db
      .prepare(
        `SELECT cc.*, c.name AS client_name
         FROM compliance_checks cc
         JOIN clients c ON c.client_id = cc.client_id
         ORDER BY cc.rowid DESC
         LIMIT 60`,
      )
      .all();

    res.json({
      totalChecks: totals.total_checks,
      passedChecks: totals.passed_checks || 0,
      failedChecks: totals.failed_checks || 0,
      executedComplianceBreaches: executedBreaches,
      byRule,
      recentFailures,
      recentChecks,
    });
  });

  // 12. Orders list & Order creation
  router.get('/orders', (req: Request, res: Response) => {
    const q = parseOrThrow(OrderFilterSchema, req.query);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.clientId) {
      clauses.push('o.client_id = ?');
      params.push(q.clientId);
    }
    if (q.status) {
      clauses.push('o.status = ?');
      params.push(q.status);
    }
    if (q.side) {
      clauses.push('o.side = ?');
      params.push(q.side);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT o.*, c.name AS client_name, i.issuer_name, i.instrument_type, i.credit_rating,
                e.execution_id, e.executed_price, e.transaction_cost, e.net_settlement_amount
         FROM orders o
         JOIN clients c ON c.client_id = o.client_id
         JOIN instruments i ON i.instrument_id = o.instrument_id
         LEFT JOIN executions e ON e.order_id = o.order_id
         ${whereSql}
         ORDER BY o.rowid DESC
         LIMIT ?`,
      )
      .all(...params, q.limit) as Record<string, unknown>[];

    res.json({
      total: rows.length,
      orders: rows.map((r) => ({
        ...mapOrderRow(r),
        clientName: String(r.client_name),
        issuerName: String(r.issuer_name),
        instrumentType: String(r.instrument_type),
        creditRating: String(r.credit_rating),
        executionId: r.execution_id ? String(r.execution_id) : null,
        executedPrice: r.executed_price !== null ? Number(r.executed_price) : null,
        transactionCost: r.transaction_cost !== null ? Number(r.transaction_cost) : null,
        netSettlementAmount: r.net_settlement_amount !== null ? Number(r.net_settlement_amount) : null,
      })),
    });
  });

  router.post('/orders', (req: Request, res: Response) => {
    const body = parseOrThrow(CreateOrderSchema, req.body);
    const headerIdem = req.header('Idempotency-Key');
    const result = submitAndProcessOrder(db, {
      ...body,
      idempotencyKey: body.idempotencyKey || headerIdem || undefined,
      actorId: 'REST_API',
    });
    const statusCode = result.order.status === 'REJECTED' ? 422 : result.idempotentReplay ? 200 : 201;
    res.status(statusCode).json(result);
  });

  // 13. Simulation endpoints
  router.get('/simulation/status', (_req: Request, res: Response) => {
    res.json({
      ...getSimulationStatus(db),
      backgroundLoopActive: simController.isRunning(),
    });
  });

  router.post('/simulation/start', (req: Request, res: Response) => {
    const body = parseOrThrow(SimulationStartSchema, req.body || {});
    if (body.seed !== undefined) {
      resetSimulation(db, body.seed);
    }
    simController.start(body.daysPerTick);
    res.json({
      ...getSimulationStatus(db),
      backgroundLoopActive: simController.isRunning(),
    });
  });

  router.post('/simulation/pause', (_req: Request, res: Response) => {
    simController.pause();
    res.json({
      ...getSimulationStatus(db),
      backgroundLoopActive: simController.isRunning(),
    });
  });

  router.post('/simulation/resume', (_req: Request, res: Response) => {
    simController.resume();
    res.json({
      ...getSimulationStatus(db),
      backgroundLoopActive: simController.isRunning(),
    });
  });

  router.post('/simulation/reset', (req: Request, res: Response) => {
    simController.pause();
    const body = parseOrThrow(SimulationResetSchema, req.body || {});
    const status = resetSimulation(db, body.seed);
    res.json({
      ...status,
      backgroundLoopActive: false,
    });
  });

  router.post('/simulation/step', (req: Request, res: Response) => {
    simController.pause();
    const body = parseOrThrow(SimulationStepSchema, req.body || {});
    const summary = advanceSimulationDays(db, body.days, { autoRebalance: body.autoRebalance });
    res.json({
      summary,
      status: getSimulationStatus(db),
    });
  });

  router.post('/simulation/safe-halt', (req: Request, res: Response) => {
    const body = parseOrThrow(SafeHaltRequestSchema, req.body || {});
    if (body.active) {
      simController.pause();
    }
    const status = setSimulationSafeHalt(db, body.active, body.reason, 'REST_API_OPERATOR');
    res.json({
      ...status,
      backgroundLoopActive: simController.isRunning(),
    });
  });

  router.get('/simulation/events', (_req: Request, res: Response) => {
    const marketEvents = db
      .prepare('SELECT * FROM market_events ORDER BY sim_day DESC, rowid DESC LIMIT 100')
      .all() as Record<string, unknown>[];
    const coordinationDecisions = db
      .prepare('SELECT * FROM coordination_decisions ORDER BY sim_day DESC, rowid DESC LIMIT 100')
      .all() as Record<string, unknown>[];

    res.json({
      marketEvents: marketEvents.map((e) => ({
        eventId: String(e.event_id),
        simDay: Number(e.sim_day),
        eventDate: String(e.event_date),
        eventType: String(e.event_type),
        title: String(e.title),
        description: String(e.description),
        payload: JSON.parse(String(e.payload_json)),
        impactSummary: String(e.impact_summary),
        createdAt: String(e.created_at),
      })),
      coordinationDecisions: coordinationDecisions.map((d) => ({
        decisionId: String(d.decision_id),
        simDay: Number(d.sim_day),
        instrumentId: String(d.instrument_id),
        totalDemandQty: Number(d.total_demand_qty),
        availableLiquidityQty: Number(d.available_liquidity_qty),
        capacityConstrained: Number(d.capacity_constrained) === 1,
        allocationPolicy: String(d.allocation_policy),
        allocations: JSON.parse(String(d.allocations_json)),
        explanation: String(d.explanation),
        createdAt: String(d.created_at),
      })),
    });
  });

  // 14. Audit & Double-Entry Ledger
  router.get('/audit/events', (req: Request, res: Response) => {
    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));

    const auditRows = clientId
      ? (db
          .prepare('SELECT * FROM audit_events WHERE client_id = ? ORDER BY rowid DESC LIMIT ?')
          .all(clientId, limit) as Record<string, unknown>[])
      : (db.prepare('SELECT * FROM audit_events ORDER BY rowid DESC LIMIT ?').all(limit) as Record<
          string,
          unknown
        >[]);

    const ledgerRows = clientId
      ? (db
          .prepare('SELECT * FROM ledger_entries WHERE client_id = ? ORDER BY rowid DESC LIMIT ?')
          .all(clientId, limit) as Record<string, unknown>[])
      : (db.prepare('SELECT * FROM ledger_entries ORDER BY rowid DESC LIMIT ?').all(limit) as Record<
          string,
          unknown
        >[]);

    const unbalancedGroups = db
      .prepare(
        `SELECT tx_group_id, SUM(debit) AS total_debit, SUM(credit) AS total_credit
         FROM ledger_entries
         GROUP BY tx_group_id
         HAVING ABS(SUM(debit) - SUM(credit)) > 0.01`,
      )
      .all();

    const ledgerTotals = db
      .prepare('SELECT COUNT(*) AS entry_count, SUM(debit) AS total_debits, SUM(credit) AS total_credits FROM ledger_entries')
      .get() as { entry_count: number; total_debits: number | null; total_credits: number | null };

    const hashChain = verifyAuditHashChain(db);

    res.json({
      hashChain,
      ledgerReconciliation: {
        balanced: unbalancedGroups.length === 0,
        unbalancedGroupsCount: unbalancedGroups.length,
        entryCount: ledgerTotals.entry_count,
        totalDebits: ledgerTotals.total_debits || 0,
        totalCredits: ledgerTotals.total_credits || 0,
      },
      auditEvents: auditRows.map((r) => ({
        eventId: String(r.event_id),
        simDay: Number(r.sim_day),
        actorType: String(r.actor_type),
        actorId: String(r.actor_id),
        action: String(r.action),
        entityType: String(r.entity_type),
        entityId: String(r.entity_id),
        clientId: r.client_id ? String(r.client_id) : null,
        payload: JSON.parse(String(r.payload_json)),
        prevHash: String(r.prev_hash),
        eventHash: String(r.event_hash),
        createdAt: String(r.created_at),
      })),
      ledgerEntries: ledgerRows.map((r) => ({
        entryId: String(r.entry_id),
        txGroupId: String(r.tx_group_id),
        clientId: String(r.client_id),
        portfolioId: String(r.portfolio_id),
        accountType: String(r.account_type),
        accountCode: String(r.account_code),
        debit: Number(r.debit),
        credit: Number(r.credit),
        currency: String(r.currency),
        referenceType: String(r.reference_type),
        referenceId: String(r.reference_id),
        description: String(r.description),
        simDay: Number(r.sim_day),
        createdAt: String(r.created_at),
      })),
    });
  });

  // 15. Groq AI Provider Health, Agent Activity & Multi-Agent Review Endpoints
  router.get('/ai/health', async (req: Request, res: Response, next) => {
    try {
      const liveProbe = req.query.probe === 'true';
      const health = await groqProvider.getHealthStatus(db, { liveProbe });
      res.json(health);
    } catch (err) {
      next(err);
    }
  });

  router.get('/ai/activity', (req: Request, res: Response) => {
    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));

    const invocationRows = clientId
      ? (db
          .prepare('SELECT * FROM ai_invocations WHERE client_id = ? ORDER BY rowid DESC LIMIT ?')
          .all(clientId, limit) as Record<string, unknown>[])
      : (db.prepare('SELECT * FROM ai_invocations ORDER BY rowid DESC LIMIT ?').all(limit) as Record<
          string,
          unknown
        >[]);

    const recRows = clientId
      ? (db
          .prepare('SELECT * FROM agent_recommendations WHERE client_id = ? ORDER BY rowid DESC LIMIT ?')
          .all(clientId, limit) as Record<string, unknown>[])
      : (db.prepare('SELECT * FROM agent_recommendations ORDER BY rowid DESC LIMIT ?').all(limit) as Record<
          string,
          unknown
        >[]);

    const totals = db
      .prepare(
        `SELECT COUNT(*) AS invocations,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
         FROM ai_invocations`,
      )
      .get() as { invocations: number; total_tokens: number; avg_latency_ms: number };

    res.json({
      summary: {
        totalInvocations: totals.invocations,
        totalTokens: totals.total_tokens,
        avgLatencyMs: Number((totals.avg_latency_ms || 0).toFixed(2)),
      },
      agentRoles: Object.values(AGENT_ROLE_POLICIES),
      invocations: invocationRows.map((r) => ({
        invocationId: String(r.invocation_id),
        agentName: String(r.agent_name),
        model: String(r.model),
        triggerEvent: String(r.trigger_event),
        clientId: r.client_id ? String(r.client_id) : null,
        simDay: Number(r.sim_day),
        status: String(r.status),
        promptTokens: Number(r.prompt_tokens),
        completionTokens: Number(r.completion_tokens),
        totalTokens: Number(r.total_tokens),
        latencyMs: Number(r.latency_ms),
        inputHash: String(r.input_hash),
        outputJson: r.output_json ? JSON.parse(String(r.output_json)) : null,
        errorMessage: r.error_message ? String(r.error_message) : null,
        createdAt: String(r.created_at),
      })),
      recommendations: recRows.map((r) => ({
        recommendationId: String(r.recommendation_id),
        invocationId: String(r.invocation_id),
        agentName: String(r.agent_name),
        clientId: String(r.client_id),
        simDay: Number(r.sim_day),
        instrumentId: r.instrument_id ? String(r.instrument_id) : null,
        side: r.side ? String(r.side) : null,
        quantity: r.quantity !== null ? Number(r.quantity) : null,
        rationale: String(r.rationale),
        reviewStatus: String(r.review_status),
        reviewNotes: r.review_notes ? String(r.review_notes) : null,
        orderId: r.order_id ? String(r.order_id) : null,
        executionStatus: r.execution_status ? String(r.execution_status) : null,
        createdAt: String(r.created_at),
      })),
    });
  });

  router.post('/ai/review-client/:id', async (req: Request, res: Response, next) => {
    try {
      const body = parseOrThrow(AiReviewClientRequestSchema, req.body || {});
      const sim = getSimulationStatus(db);
      const result = await orchestrateClientAgentReview(db, {
        clientId: String(req.params.id),
        triggerEvent: body.triggerEvent,
        simDay: sim.currentDay,
        asOfDate: sim.currentDate,
        executeProposals: body.executeProposals,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
