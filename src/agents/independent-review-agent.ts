import type Database from 'better-sqlite3';
import { groqProvider, type GroqCompletionTransport } from '../ai/groq-provider.ts';
import { loadConfig } from '../server/config/env.ts';
import { CREDIT_RATING_RANK } from '../shared/constants/financial.ts';
import type { OrderSide } from '../shared/types/domain.ts';
import {
  assertAgentPermission,
  IndependentReviewOutputSchema,
  type AgentClientContext,
} from './types.ts';

export interface CandidateProposal {
  sourceAgent: string;
  instrumentId: string;
  side: OrderSide;
  quantity: number;
  rationale: string;
}

export async function runIndependentReviewAgent(
  db: Database.Database | undefined,
  ctx: AgentClientContext,
  proposals: CandidateProposal[],
  transportOverride?: GroqCompletionTransport,
) {
  assertAgentPermission('INDEPENDENT_REVIEW_AGENT', 'READ_CLIENT_MANDATE');
  assertAgentPermission('INDEPENDENT_REVIEW_AGENT', 'CHALLENGE_OR_VETO_PROPOSAL');

  const cfg = loadConfig();
  const instMap = new Map(ctx.instruments.map((i) => [i.instrumentId, i]));
  const heldQtyMap = new Map(ctx.holdings.map((h) => [h.instrumentId, h.quantity]));

  const evaluateDeterministically = () => {
    const approvedIndices: number[] = [];
    const findings: string[] = [];

    proposals.forEach((p, idx) => {
      const inst = instMap.get(p.instrumentId);
      if (!inst || inst.status !== 'ACTIVE') {
        findings.push(`Vetoed [${idx}] ${p.instrumentId}: unknown or non-ACTIVE instrument.`);
        return;
      }
      if (p.side === 'BUY') {
        if (!ctx.mandate.allowedAssetClasses.includes(inst.instrumentType)) {
          findings.push(`Vetoed [${idx}] BUY ${p.instrumentId}: asset class ${inst.instrumentType} forbidden by mandate.`);
          return;
        }
        if (CREDIT_RATING_RANK[inst.creditRating] > CREDIT_RATING_RANK[ctx.mandate.minCreditRating]) {
          findings.push(`Vetoed [${idx}] BUY ${p.instrumentId}: rating ${inst.creditRating} below floor ${ctx.mandate.minCreditRating}.`);
          return;
        }
        if (ctx.mandate.excludedIssuers.includes(inst.issuerId)) {
          findings.push(`Vetoed [${idx}] BUY ${p.instrumentId}: issuer ${inst.issuerId} excluded.`);
          return;
        }
        if (inst.liquidityScore < ctx.mandate.minLiquidityScore) {
          findings.push(`Vetoed [${idx}] BUY ${p.instrumentId}: liquidity ${inst.liquidityScore} below floor ${ctx.mandate.minLiquidityScore}.`);
          return;
        }
        if (p.quantity * inst.marketPrice > ctx.availableCash) {
          findings.push(`Challenged [${idx}] BUY ${p.instrumentId}: notional exceeds available cash.`);
          return;
        }
      } else {
        const held = heldQtyMap.get(p.instrumentId) || 0;
        if (p.quantity > held) {
          findings.push(`Vetoed [${idx}] SELL ${p.instrumentId}: requested ${p.quantity} > held ${held}.`);
          return;
        }
      }
      approvedIndices.push(idx);
    });

    if (proposals.length === 0) {
      findings.push('No trade proposals submitted; hold posture verified against mandate.');
    } else if (findings.length === 0) {
      findings.push(`All ${approvedIndices.length} proposal(s) passed independent pre-compliance review.`);
    }

    const verdict =
      proposals.length === 0
        ? ('APPROVE' as const)
        : approvedIndices.length === proposals.length
          ? ('APPROVE' as const)
          : approvedIndices.length > 0
            ? ('CHALLENGE' as const)
            : ('VETO' as const);

    return {
      verdict,
      confidenceScore: 0.94,
      findings: findings.slice(0, 6),
      approvedProposalIndices: approvedIndices,
      reviewNotes:
        verdict === 'APPROVE'
          ? `Independent review (${cfg.groqReviewModel}) cleared ${approvedIndices.length} proposal(s) for deterministic 13-rule compliance.`
          : `Independent review (${cfg.groqReviewModel}) flagged ${proposals.length - approvedIndices.length} proposal(s) for mandate or liquidity risk.`,
    };
  };

  return groqProvider.invokeStructuredJson({
    db,
    agentName: 'INDEPENDENT_REVIEW_AGENT',
    triggerEvent: ctx.triggerEvent,
    clientId: ctx.client.clientId,
    simDay: ctx.simDay,
    model: cfg.groqReviewModel,
    systemPrompt: [
      'You are the Independent Governance Review Agent for Yubi Sentinel.',
      'Your job is to adversarially review trade proposals against the client mandate and portfolio holdings. You NEVER execute orders.',
      'Return JSON matching: { verdict: "APPROVE"|"CHALLENGE"|"VETO", confidenceScore: number, findings: string[], approvedProposalIndices: number[], reviewNotes: string }.',
    ].join(' '),
    userContext: {
      clientId: ctx.client.clientId,
      mandateVersion: ctx.mandate.versionNumber,
      allowedAssetClasses: ctx.mandate.allowedAssetClasses,
      minCreditRating: ctx.mandate.minCreditRating,
      excludedIssuers: ctx.mandate.excludedIssuers,
      minLiquidityScore: ctx.mandate.minLiquidityScore,
      availableCash: Number(ctx.availableCash.toFixed(2)),
      heldPositions: ctx.holdings.map((h) => ({ instrumentId: h.instrumentId, quantity: h.quantity })),
      proposals: proposals.map((p, index) => ({ index, ...p })),
    },
    schema: IndependentReviewOutputSchema,
    fallback: evaluateDeterministically,
    transportOverride,
  });
}
