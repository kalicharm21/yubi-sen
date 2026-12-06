import type Database from 'better-sqlite3';
import { groqProvider, type GroqCompletionTransport } from '../ai/groq-provider.ts';
import { CREDIT_RATING_RANK } from '../shared/constants/financial.ts';
import {
  assertAgentPermission,
  CreditRiskOutputSchema,
  type AgentClientContext,
} from './types.ts';

export async function runCreditRiskIntelligenceAgent(
  db: Database.Database | undefined,
  ctx: AgentClientContext,
  transportOverride?: GroqCompletionTransport,
) {
  assertAgentPermission('CREDIT_RISK_INTELLIGENCE_AGENT', 'READ_RISK_METRICS');
  assertAgentPermission('CREDIT_RISK_INTELLIGENCE_AGENT', 'PROPOSE_RISK_MITIGATION');

  const instById = new Map(ctx.instruments.map((i) => [i.instrumentId, i]));
  const downgradedOrExcluded = ctx.holdings.filter((h) => {
    const inst = instById.get(h.instrumentId);
    if (!inst) return false;
    return (
      CREDIT_RATING_RANK[inst.creditRating] > CREDIT_RATING_RANK[ctx.mandate.minCreditRating] ||
      ctx.mandate.excludedIssuers.includes(inst.issuerId)
    );
  });

  return groqProvider.invokeStructuredJson({
    db,
    agentName: 'CREDIT_RISK_INTELLIGENCE_AGENT',
    triggerEvent: ctx.triggerEvent,
    clientId: ctx.client.clientId,
    simDay: ctx.simDay,
    systemPrompt: [
      'You are the Credit & Risk Intelligence Agent for Yubi Sentinel.',
      'Assess credit downgrades, concentration risk, and VaR/DV01 exposure. Propose SELL trims only for held instruments breaching credit or risk limits.',
      'You MUST return a single JSON object with ALL FOUR required keys: "riskLevel" ("LOW"|"MODERATE"|"ELEVATED"|"CRITICAL"), "flaggedInstruments" (string[]), "defensiveTrades" (array of { "instrumentId": string, "side": "BUY"|"SELL", "quantity": number, "rationale": string }), and "assessment" (non-empty string).',
    ].join(' '),
    userContext: {
      clientId: ctx.client.clientId,
      minCreditRating: ctx.mandate.minCreditRating,
      maxIssuerExposure: ctx.mandate.maxIssuerExposure,
      riskMetrics: ctx.riskMetrics,
      holdings: ctx.holdings.map((h) => {
        const inst = instById.get(h.instrumentId);
        return {
          instrumentId: h.instrumentId,
          issuerId: inst?.issuerId ?? 'UNKNOWN',
          rating: inst?.creditRating ?? 'UNKNOWN',
          quantity: h.quantity,
          marketValue: Number(h.marketValue.toFixed(2)),
        };
      }),
    },
    schema: CreditRiskOutputSchema,
    fallback: () => {
      const flagged = downgradedOrExcluded.map((h) => h.instrumentId);
      const defensiveTrades = downgradedOrExcluded.slice(0, 3).map((h) => ({
        instrumentId: h.instrumentId,
        side: 'SELL' as const,
        quantity: h.quantity,
        rationale: `Exit ${h.instrumentId} due to mandate credit rating floor (${ctx.mandate.minCreditRating}) or issuer exclusion.`,
      }));
      const riskLevel =
        flagged.length > 0
          ? ('CRITICAL' as const)
          : ctx.riskMetrics.maxIssuerConcentrationPct > ctx.mandate.maxIssuerExposure * 95
            ? ('ELEVATED' as const)
            : ('LOW' as const);
      return {
        riskLevel,
        flaggedInstruments: flagged,
        defensiveTrades,
        assessment:
          flagged.length > 0
            ? `Identified ${flagged.length} holding(s) requiring defensive exit due to credit/exclusion breach.`
            : `Credit quality and issuer concentration (${ctx.riskMetrics.maxIssuerConcentrationPct.toFixed(1)}%) within risk tolerance.`,
      };
    },
    transportOverride,
  });
}
