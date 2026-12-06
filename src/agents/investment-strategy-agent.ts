import type Database from 'better-sqlite3';
import { groqProvider, type GroqCompletionTransport } from '../ai/groq-provider.ts';
import { optimisePortfolio } from '../engines/portfolio-optimisation/portfolio-optimisation-engine.ts';
import { CREDIT_RATING_RANK } from '../shared/constants/financial.ts';
import {
  assertAgentPermission,
  InvestmentStrategyOutputSchema,
  type AgentClientContext,
} from './types.ts';

export async function runInvestmentStrategyAgent(
  db: Database.Database | undefined,
  ctx: AgentClientContext,
  transportOverride?: GroqCompletionTransport,
) {
  assertAgentPermission('INVESTMENT_STRATEGY_AGENT', 'READ_CLIENT_MANDATE');
  assertAgentPermission('INVESTMENT_STRATEGY_AGENT', 'READ_MARKET_UNIVERSE');
  assertAgentPermission('INVESTMENT_STRATEGY_AGENT', 'PROPOSE_TRADE_ORDERS');

  const eligibleUniverse = ctx.instruments
    .filter(
      (i) =>
        i.status === 'ACTIVE' &&
        ctx.mandate.allowedAssetClasses.includes(i.instrumentType) &&
        CREDIT_RATING_RANK[i.creditRating] <= CREDIT_RATING_RANK[ctx.mandate.minCreditRating] &&
        !ctx.mandate.excludedIssuers.includes(i.issuerId) &&
        i.liquidityScore >= ctx.mandate.minLiquidityScore,
    )
    .slice(0, 14)
    .map((i) => ({
      instrumentId: i.instrumentId,
      type: i.instrumentType,
      rating: i.creditRating,
      sector: i.sector,
      cleanPrice: i.marketPrice,
      ytm: Number(i.yieldToMaturity.toFixed(4)),
      duration: i.modifiedDuration,
      liquidity: i.liquidityScore,
      supply: i.availableSupply,
    }));

  const buildDeterministicPlan = () => {
    const opt = optimisePortfolio({
      clientId: ctx.client.clientId,
      nav: ctx.portfolio.totalMarketValue,
      cashBalance: ctx.availableCash,
      mandate: ctx.mandate,
      currentHoldings: ctx.holdings,
      instruments: ctx.instruments,
      riskAversion:
        ctx.client.archetype === 'Conservative' || ctx.client.archetype === 'Liquidity-focused'
          ? 5.0
          : 2.5,
      maxTurnoverPct: 0.25,
    });

    const trades = opt.feasible
      ? opt.proposedTrades.slice(0, 3).map((t) => ({
          instrumentId: t.instrumentId,
          side: t.side,
          quantity: t.quantity,
          rationale: `Optimiser target weight ${(t.targetWeight * 100).toFixed(1)}% vs current ${(t.currentWeight * 100).toFixed(1)}%.`,
        }))
      : [];

    const cashRatio = ctx.portfolio.totalMarketValue > 0 ? ctx.availableCash / ctx.portfolio.totalMarketValue : 1;
    const stance =
      trades.length === 0
        ? ('HOLD' as const)
        : cashRatio > ctx.mandate.minCashReservePct + 0.04
          ? ('DEPLOY_EXCESS_CASH' as const)
          : ('REBALANCE_DURATION' as const);

    return {
      strategyStance: stance,
      proposedTrades: trades,
      rationale:
        trades.length > 0
          ? `Deterministic portfolio optimiser proposed ${trades.length} mandate-aligned rebalancing trade(s).`
          : `Holdings remain near optimiser target allocation under mandate v${ctx.mandate.versionNumber}.`,
    };
  };

  return groqProvider.invokeStructuredJson({
    db,
    agentName: 'INVESTMENT_STRATEGY_AGENT',
    triggerEvent: ctx.triggerEvent,
    clientId: ctx.client.clientId,
    simDay: ctx.simDay,
    systemPrompt: [
      'You are the Investment Strategy Agent for Yubi Sentinel.',
      'Propose fixed-income trades strictly from the eligibleInstruments list provided in the payload. Never invent instrument IDs.',
      'You MUST return a single JSON object with ALL THREE required keys: "strategyStance" ("HOLD"|"REBALANCE_DURATION"|"DEPLOY_EXCESS_CASH"|"DEFENSIVE_ROTATION"), "proposedTrades" (array of { "instrumentId": string, "side": "BUY"|"SELL", "quantity": number, "rationale": string }), and top-level "rationale" (non-empty string explaining the strategy stance).',
    ].join(' '),
    userContext: {
      clientId: ctx.client.clientId,
      archetype: ctx.client.archetype,
      nav: Number(ctx.portfolio.totalMarketValue.toFixed(2)),
      availableCash: Number(ctx.availableCash.toFixed(2)),
      minCashReservePct: ctx.mandate.minCashReservePct,
      portfolioDuration: Number(ctx.portfolio.portfolioDuration.toFixed(3)),
      durationBand: [ctx.mandate.minDuration, ctx.mandate.maxDuration],
      holdings: ctx.holdings.map((h) => ({
        instrumentId: h.instrumentId,
        quantity: h.quantity,
        marketValue: Number(h.marketValue.toFixed(2)),
      })),
      eligibleInstruments: eligibleUniverse,
    },
    schema: InvestmentStrategyOutputSchema,
    fallback: buildDeterministicPlan,
    transportOverride,
  });
}
