import type Database from 'better-sqlite3';
import { groqProvider, type GroqCompletionTransport } from '../ai/groq-provider.ts';
import {
  assertAgentPermission,
  LiquidityRecoveryOutputSchema,
  type AgentClientContext,
} from './types.ts';

export async function runLiquidityRecoveryAgent(
  db: Database.Database | undefined,
  ctx: AgentClientContext,
  transportOverride?: GroqCompletionTransport,
) {
  assertAgentPermission('LIQUIDITY_RECOVERY_AGENT', 'READ_LIQUIDITY_METRICS');
  assertAgentPermission('LIQUIDITY_RECOVERY_AGENT', 'PROPOSE_LIQUIDITY_ACTION');

  const nav = Math.max(1, ctx.portfolio.totalMarketValue);
  const cashRatio = ctx.availableCash / nav;
  const instById = new Map(ctx.instruments.map((i) => [i.instrumentId, i]));

  return groqProvider.invokeStructuredJson({
    db,
    agentName: 'LIQUIDITY_RECOVERY_AGENT',
    triggerEvent: ctx.triggerEvent,
    clientId: ctx.client.clientId,
    simDay: ctx.simDay,
    systemPrompt: [
      'You are the Liquidity & Cash Recovery Agent for Yubi Sentinel.',
      'Assess available cash vs minCashReservePct and LCR. Only propose SELL orders for actually held instruments if cash is below floor.',
      'Return JSON matching: { liquidityStatus: "AMPLE"|"WATCH"|"DEFICIT", recommendedAction: "NONE"|"PRESERVE_CASH"|"RAISE_LIQUIDITY"|"DEPLOY_SHORT_END", liquidityTrades: [{ instrumentId, side, quantity, rationale }], summary: string }.',
    ].join(' '),
    userContext: {
      clientId: ctx.client.clientId,
      availableCash: Number(ctx.availableCash.toFixed(2)),
      nav: Number(nav.toFixed(2)),
      cashPct: Number((cashRatio * 100).toFixed(2)),
      minCashReservePct: Number((ctx.mandate.minCashReservePct * 100).toFixed(2)),
      minLiquidityScore: ctx.mandate.minLiquidityScore,
      portfolioLiquidityScore: Number(ctx.portfolio.portfolioLiquidityScore.toFixed(2)),
      liquidityCoverageRatio: Number(ctx.liquidityMetrics.liquidityCoverageRatio.toFixed(2)),
      holdings: ctx.holdings.map((h) => ({
        instrumentId: h.instrumentId,
        quantity: h.quantity,
        liquidityScore: instById.get(h.instrumentId)?.liquidityScore ?? 70,
        cleanPrice: h.currentMarketPrice,
      })),
    },
    schema: LiquidityRecoveryOutputSchema,
    fallback: () => {
      if (cashRatio < ctx.mandate.minCashReservePct - 0.005 && ctx.holdings.length > 0) {
        const deficit = (ctx.mandate.minCashReservePct + 0.01) * nav - ctx.availableCash;
        const mostLiquidHolding = [...ctx.holdings].sort(
          (a, b) =>
            (instById.get(b.instrumentId)?.liquidityScore ?? 0) -
            (instById.get(a.instrumentId)?.liquidityScore ?? 0),
        )[0];
        const qty = Math.min(
          mostLiquidHolding.quantity,
          Math.max(1, Math.ceil(deficit / Math.max(100, mostLiquidHolding.currentMarketPrice))),
        );
        return {
          liquidityStatus: 'DEFICIT' as const,
          recommendedAction: 'RAISE_LIQUIDITY' as const,
          liquidityTrades: [
            {
              instrumentId: mostLiquidHolding.instrumentId,
              side: 'SELL' as const,
              quantity: qty,
              rationale: `Restore cash buffer above ${(ctx.mandate.minCashReservePct * 100).toFixed(1)}% mandate reserve floor.`,
            },
          ],
          summary: `Cash ratio ${(cashRatio * 100).toFixed(2)}% below mandate floor ${(ctx.mandate.minCashReservePct * 100).toFixed(2)}%; sell ${qty} ${mostLiquidHolding.instrumentId} to replenish liquidity.`,
        };
      }

      if (cashRatio > ctx.mandate.minCashReservePct + 0.12) {
        return {
          liquidityStatus: 'AMPLE' as const,
          recommendedAction: 'DEPLOY_SHORT_END' as const,
          liquidityTrades: [],
          summary: `Cash reserve ${(cashRatio * 100).toFixed(2)}% exceeds floor by >12%; eligible for short-duration T-Bill/CP deployment via strategy.`,
        };
      }

      return {
        liquidityStatus: ctx.liquidityMetrics.liquidityCoverageRatio < 1.2 ? ('WATCH' as const) : ('AMPLE' as const),
        recommendedAction: 'NONE' as const,
        liquidityTrades: [],
        summary: `Liquidity reserve (${(cashRatio * 100).toFixed(2)}%) and LCR (${ctx.liquidityMetrics.liquidityCoverageRatio.toFixed(2)}x) are healthy.`,
      };
    },
    transportOverride,
  });
}
