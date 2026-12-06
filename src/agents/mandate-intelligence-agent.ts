import type Database from 'better-sqlite3';
import { groqProvider, type GroqCompletionTransport } from '../ai/groq-provider.ts';
import { CREDIT_RATING_RANK } from '../shared/constants/financial.ts';
import {
  assertAgentPermission,
  MandateIntelligenceOutputSchema,
  type AgentClientContext,
} from './types.ts';

export async function runMandateIntelligenceAgent(
  db: Database.Database | undefined,
  ctx: AgentClientContext,
  transportOverride?: GroqCompletionTransport,
) {
  assertAgentPermission('MANDATE_INTELLIGENCE_AGENT', 'READ_CLIENT_MANDATE');
  assertAgentPermission('MANDATE_INTELLIGENCE_AGENT', 'PROPOSE_MANDATE_INTERPRETATION');

  const instMap = new Map(ctx.instruments.map((i) => [i.instrumentId, i]));
  const cashPct = ctx.portfolio.totalMarketValue > 0 ? ctx.availableCash / ctx.portfolio.totalMarketValue : 1;
  const durationMid = Number(((ctx.mandate.minDuration + ctx.mandate.maxDuration) / 2).toFixed(2));
  const ratingBreaches = ctx.holdings.filter((h) => {
    const inst = instMap.get(h.instrumentId);
    return inst && CREDIT_RATING_RANK[inst.creditRating] > CREDIT_RATING_RANK[ctx.mandate.minCreditRating];
  });
  const durationOutOfBand =
    ctx.portfolio.portfolioDuration < ctx.mandate.minDuration - 0.1 ||
    ctx.portfolio.portfolioDuration > ctx.mandate.maxDuration + 0.1;

  return groqProvider.invokeStructuredJson({
    db,
    agentName: 'MANDATE_INTELLIGENCE_AGENT',
    triggerEvent: ctx.triggerEvent,
    clientId: ctx.client.clientId,
    simDay: ctx.simDay,
    systemPrompt: [
      'You are the Mandate Intelligence Agent for Yubi Sentinel.',
      'Your role is strictly advisory mandate interpretation. You CANNOT execute orders or bypass deterministic compliance.',
      'You MUST return a single JSON object with ALL FOUR required keys: "suitabilityStatus" ("ALIGNED"|"DRIFT_DETECTED"|"ACTION_REQUIRED"), "keyGuardrails" (non-empty string[]), "durationTargetMidpoint" (positive number), and "summary" (non-empty string).',
    ].join(' '),
    userContext: {
      clientId: ctx.client.clientId,
      clientName: ctx.client.name,
      archetype: ctx.client.archetype,
      objective: ctx.client.investmentObjective,
      mandateVersion: ctx.mandate.versionNumber,
      allowedAssetClasses: ctx.mandate.allowedAssetClasses,
      minCreditRating: ctx.mandate.minCreditRating,
      excludedIssuers: ctx.mandate.excludedIssuers,
      durationBand: [ctx.mandate.minDuration, ctx.mandate.maxDuration],
      minLiquidityScore: ctx.mandate.minLiquidityScore,
      minCashReservePct: ctx.mandate.minCashReservePct,
      currentDuration: Number(ctx.portfolio.portfolioDuration.toFixed(3)),
      currentCashPct: Number(cashPct.toFixed(4)),
      ratingBreachHoldingsCount: ratingBreaches.length,
    },
    schema: MandateIntelligenceOutputSchema,
    fallback: () => {
      const status: 'ALIGNED' | 'DRIFT_DETECTED' | 'ACTION_REQUIRED' =
        ratingBreaches.length > 0
          ? 'ACTION_REQUIRED'
          : durationOutOfBand || cashPct > ctx.mandate.minCashReservePct + ctx.client.rebalancingTolerance
            ? 'DRIFT_DETECTED'
            : 'ALIGNED';
      return {
        suitabilityStatus: status,
        keyGuardrails: [
          `Asset classes restricted to ${ctx.mandate.allowedAssetClasses.join(', ')}`,
          `Minimum credit floor ${ctx.mandate.minCreditRating} with max issuer exposure ${(ctx.mandate.maxIssuerExposure * 100).toFixed(1)}%`,
          `Modified duration band [${ctx.mandate.minDuration.toFixed(2)}, ${ctx.mandate.maxDuration.toFixed(2)}] years`,
          `Minimum cash reserve ${(ctx.mandate.minCashReservePct * 100).toFixed(1)}% and liquidity floor ${ctx.mandate.minLiquidityScore}`,
        ],
        durationTargetMidpoint: durationMid,
        summary:
          status === 'ALIGNED'
            ? `${ctx.client.name} (${ctx.client.archetype}) portfolio is aligned with mandate v${ctx.mandate.versionNumber}.`
            : `${ctx.client.name} shows ${status.toLowerCase().replace('_', ' ')} relative to mandate v${ctx.mandate.versionNumber} guardrails.`,
      };
    },
    transportOverride,
  });
}
