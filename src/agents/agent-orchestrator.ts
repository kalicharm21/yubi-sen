import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { GroqCompletionTransport } from '../ai/groq-provider.ts';
import { appendAuditEvent } from '../audit/audit-service.ts';
import { coordinateProposedOrders } from '../coordination/portfolio-coordinator/coordinator-service.ts';
import {
  mapCashAccountRow,
  mapClientRow,
  mapHoldingRow,
  mapInstrumentRow,
  mapPortfolioRow,
  submitAndProcessOrder,
} from '../engines/execution/execution-engine.ts';
import { analyzePortfolioLiquidity } from '../engines/liquidity/liquidity-engine.ts';
import { evaluatePortfolioValuation } from '../engines/portfolio-valuation/portfolio-valuation-engine.ts';
import { computePortfolioRiskMetrics } from '../engines/risk/risk-engine.ts';
import { getActiveMandate } from '../server/domain/mandates/mandate-engine.ts';
import { NotFoundError } from '../server/shared/errors.ts';
import type { AgentName, Instrument, OrderSide, PortfolioSnapshot } from '../shared/types/domain.ts';
import { runCreditRiskIntelligenceAgent } from './credit-risk-intelligence-agent.ts';
import { runIndependentReviewAgent, type CandidateProposal } from './independent-review-agent.ts';
import { runInvestmentStrategyAgent } from './investment-strategy-agent.ts';
import { runLiquidityRecoveryAgent } from './liquidity-recovery-agent.ts';
import { runMandateIntelligenceAgent } from './mandate-intelligence-agent.ts';
import type { AgentClientContext } from './types.ts';

export interface OrchestratedReviewResult {
  clientId: string;
  simDay: number;
  triggerEvent: string;
  mandateAgent: Awaited<ReturnType<typeof runMandateIntelligenceAgent>>;
  strategyAgent: Awaited<ReturnType<typeof runInvestmentStrategyAgent>>;
  creditRiskAgent: Awaited<ReturnType<typeof runCreditRiskIntelligenceAgent>>;
  liquidityAgent: Awaited<ReturnType<typeof runLiquidityRecoveryAgent>>;
  reviewAgent: Awaited<ReturnType<typeof runIndependentReviewAgent>>;
  recommendationsPersisted: number;
  ordersSubmitted: number;
  ordersExecuted: number;
  ordersRejected: number;
}

export async function orchestrateClientAgentReview(
  db: Database.Database,
  options: {
    clientId: string;
    triggerEvent: string;
    simDay: number;
    asOfDate: string;
    executeProposals?: boolean;
    transportOverride?: GroqCompletionTransport;
  },
): Promise<OrchestratedReviewResult> {
  const clientRow = db
    .prepare('SELECT * FROM clients WHERE client_id = ?')
    .get(options.clientId) as Record<string, unknown> | undefined;
  if (!clientRow) {
    throw new NotFoundError(`Client not found: ${options.clientId}`);
  }
  const client = mapClientRow(clientRow);
  const mandate = getActiveMandate(db, client.clientId);
  const portfolio = mapPortfolioRow(
    db.prepare('SELECT * FROM portfolios WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
  );
  const cashAccount = mapCashAccountRow(
    db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get(client.clientId) as Record<string, unknown>,
  );
  const holdings = (
    db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?').all(portfolio.portfolioId) as Record<string, unknown>[]
  ).map(mapHoldingRow);

  const instRows = db.prepare('SELECT * FROM instruments ORDER BY instrument_id ASC').all() as Record<
    string,
    unknown
  >[];
  const instruments = instRows.map(mapInstrumentRow);
  const instrumentsById = new Map<string, Instrument>(instruments.map((i) => [i.instrumentId, i]));

  const valuation = evaluatePortfolioValuation({
    portfolio,
    cashAccount,
    holdings,
    instrumentsById,
    initialCapital: client.initialCapital,
    asOfDay: options.simDay,
    asOfDate: options.asOfDate,
  });
  const risk = computePortfolioRiskMetrics(valuation, [] as PortfolioSnapshot[]);
  const liq = analyzePortfolioLiquidity({
    valuation,
    instrumentsById,
    asOfDate: options.asOfDate,
  });

  const ctx: AgentClientContext = {
    client,
    mandate,
    portfolio,
    availableCash: cashAccount.availableCash,
    holdings,
    instruments,
    simDay: options.simDay,
    asOfDate: options.asOfDate,
    triggerEvent: options.triggerEvent,
    riskMetrics: {
      var95Daily: risk.var95Daily,
      cvar95Daily: risk.cvar95Daily,
      dv01Total: risk.dv01Total,
      maxIssuerConcentrationPct: risk.maxIssuerConcentrationPct,
      subInvestmentGradePct: risk.subInvestmentGradePct,
    },
    liquidityMetrics: {
      liquidityCoverageRatio: liq.liquidityCoverageRatio,
      highLiquidityAssetsValue: liq.highLiquidityAssetsValue,
    },
  };

  // Run the 4 specialized advisory agents in parallel (bounded inside groqProvider)
  const [mandateAgent, strategyAgent, creditRiskAgent, liquidityAgent] = await Promise.all([
    runMandateIntelligenceAgent(db, ctx, options.transportOverride),
    runInvestmentStrategyAgent(db, ctx, options.transportOverride),
    runCreditRiskIntelligenceAgent(db, ctx, options.transportOverride),
    runLiquidityRecoveryAgent(db, ctx, options.transportOverride),
  ]);

  // Aggregate candidate proposals (deduped by instrument + side)
  const candidates: Array<CandidateProposal & { invocationId: string; agentEnum: AgentName }> = [];
  const seenKey = new Set<string>();
  const pushCandidate = (
    agentEnum: AgentName,
    invocationId: string,
    trade: { instrumentId: string; side: OrderSide; quantity: number; rationale: string },
  ) => {
    if (!instrumentsById.has(trade.instrumentId)) return;
    const key = `${trade.side}:${trade.instrumentId}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    candidates.push({
      sourceAgent: agentEnum,
      agentEnum,
      invocationId,
      instrumentId: trade.instrumentId,
      side: trade.side,
      quantity: trade.quantity,
      rationale: trade.rationale,
    });
  };

  for (const t of creditRiskAgent.data.defensiveTrades) {
    pushCandidate('CREDIT_RISK_INTELLIGENCE_AGENT', creditRiskAgent.invocationId, t);
  }
  for (const t of liquidityAgent.data.liquidityTrades) {
    pushCandidate('LIQUIDITY_RECOVERY_AGENT', liquidityAgent.invocationId, t);
  }
  for (const t of strategyAgent.data.proposedTrades) {
    pushCandidate('INVESTMENT_STRATEGY_AGENT', strategyAgent.invocationId, t);
  }

  // Independent governance review agent (GROQ_REVIEW_MODEL)
  const reviewAgent = await runIndependentReviewAgent(db, ctx, candidates, options.transportOverride);
  const approvedSet = new Set(reviewAgent.data.approvedProposalIndices);

  const insertRecStmt = db.prepare(
    `INSERT INTO agent_recommendations (
      recommendation_id, invocation_id, agent_name, client_id, sim_day, instrument_id,
      side, quantity, rationale, review_status, review_notes, order_id, execution_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const now = new Date().toISOString();
  let recommendationsPersisted = 0;

  // Always record Mandate Intelligence advisory finding
  insertRecStmt.run(
    `REC-${uuidv4()}`,
    mandateAgent.invocationId,
    'MANDATE_INTELLIGENCE_AGENT',
    client.clientId,
    options.simDay,
    null,
    null,
    null,
    mandateAgent.data.summary,
    reviewAgent.data.verdict === 'VETO' ? 'CHALLENGED' : 'APPROVED',
    reviewAgent.data.reviewNotes,
    null,
    'ADVISORY_ONLY',
    now,
  );
  recommendationsPersisted++;

  const coordinatedInputs: Array<{
    recId: string;
    clientId: string;
    instrumentId: string;
    side: OrderSide;
    quantity: number;
    sourceAgent: AgentName;
  }> = [];

  candidates.forEach((cand, idx) => {
    const recId = `REC-${uuidv4()}`;
    const isApprovedByReview = reviewAgent.data.verdict !== 'VETO' && approvedSet.has(idx);
    const reviewStatus = isApprovedByReview
      ? 'APPROVED'
      : reviewAgent.data.verdict === 'VETO'
        ? 'VETOED'
        : 'CHALLENGED';

    insertRecStmt.run(
      recId,
      cand.invocationId,
      cand.agentEnum,
      client.clientId,
      options.simDay,
      cand.instrumentId,
      cand.side,
      cand.quantity,
      cand.rationale,
      reviewStatus,
      reviewAgent.data.reviewNotes,
      null,
      options.executeProposals && isApprovedByReview ? 'QUEUED' : 'PROPOSAL_ONLY',
      now,
    );
    recommendationsPersisted++;

    if (options.executeProposals && isApprovedByReview) {
      coordinatedInputs.push({
        recId,
        clientId: client.clientId,
        instrumentId: cand.instrumentId,
        side: cand.side,
        quantity: cand.quantity,
        sourceAgent: cand.agentEnum,
      });
    }
  });

  let ordersSubmitted = 0;
  let ordersExecuted = 0;
  let ordersRejected = 0;

  if (coordinatedInputs.length > 0) {
    const coord = coordinateProposedOrders(
      db,
      options.simDay,
      coordinatedInputs.map((c) => ({
        clientId: c.clientId,
        instrumentId: c.instrumentId,
        side: c.side,
        quantity: c.quantity,
      })),
      instrumentsById,
    );

    const updateRecOrderStmt = db.prepare(
      'UPDATE agent_recommendations SET order_id = ?, execution_status = ? WHERE recommendation_id = ?',
    );

    for (const ord of coord.approvedOrders) {
      const matched = coordinatedInputs.find(
        (c) => c.instrumentId === ord.instrumentId && c.side === ord.side,
      );
      const res = submitAndProcessOrder(db, {
        clientId: ord.clientId,
        instrumentId: ord.instrumentId,
        side: ord.side,
        quantity: ord.quantity,
        idempotencyKey: `AI-REV-D${options.simDay}-${ord.clientId}-${ord.side}-${ord.instrumentId}-${uuidv4().slice(0, 8)}`,
        executeImmediately: true,
        actorId: matched?.sourceAgent || 'AGENT_ORCHESTRATOR',
      });
      ordersSubmitted++;
      if (res.execution) {
        ordersExecuted++;
      } else {
        ordersRejected++;
      }
      if (matched) {
        updateRecOrderStmt.run(res.order.orderId, res.order.status, matched.recId);
      }
    }
  }

  appendAuditEvent(db, {
    simDay: options.simDay,
    actorType: 'COORDINATOR',
    actorId: 'MULTI_AGENT_ORCHESTRATOR',
    action: 'CLIENT_AGENT_REVIEW_COMPLETED',
    entityType: 'CLIENT',
    entityId: client.clientId,
    clientId: client.clientId,
    payload: {
      triggerEvent: options.triggerEvent,
      reviewVerdict: reviewAgent.data.verdict,
      candidatesCount: candidates.length,
      ordersSubmitted,
      ordersExecuted,
      ordersRejected,
    },
  });

  return {
    clientId: client.clientId,
    simDay: options.simDay,
    triggerEvent: options.triggerEvent,
    mandateAgent,
    strategyAgent,
    creditRiskAgent,
    liquidityAgent,
    reviewAgent,
    recommendationsPersisted,
    ordersSubmitted,
    ordersExecuted,
    ordersRejected,
  };
}
