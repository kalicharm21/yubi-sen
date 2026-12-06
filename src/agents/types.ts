import { z } from 'zod';
import { ORDER_SIDES } from '../shared/constants/financial.ts';
import type {
  AgentName,
  Client,
  Holding,
  Instrument,
  MandateVersion,
  Portfolio,
} from '../shared/types/domain.ts';

export type AgentPermission =
  | 'READ_CLIENT_MANDATE'
  | 'READ_PORTFOLIO_HOLDINGS'
  | 'READ_MARKET_UNIVERSE'
  | 'READ_RISK_METRICS'
  | 'READ_LIQUIDITY_METRICS'
  | 'PROPOSE_MANDATE_INTERPRETATION'
  | 'PROPOSE_TRADE_ORDERS'
  | 'PROPOSE_RISK_MITIGATION'
  | 'PROPOSE_LIQUIDITY_ACTION'
  | 'CHALLENGE_OR_VETO_PROPOSAL';

export interface AgentRolePolicy {
  agentName: AgentName;
  title: string;
  description: string;
  allowedPermissions: readonly AgentPermission[];
  forbiddenCapabilities: readonly string[];
}

export const AGENT_ROLE_POLICIES: Record<AgentName, AgentRolePolicy> = {
  MANDATE_INTELLIGENCE_AGENT: {
    agentName: 'MANDATE_INTELLIGENCE_AGENT',
    title: 'Mandate Intelligence Agent',
    description: 'Interprets client policy bounds, excluded issuers, and suitability criteria.',
    allowedPermissions: ['READ_CLIENT_MANDATE', 'READ_PORTFOLIO_HOLDINGS', 'PROPOSE_MANDATE_INTERPRETATION'],
    forbiddenCapabilities: ['EXECUTE_ORDER', 'MUTATE_LEDGER', 'MODIFY_CASH', 'BYPASS_COMPLIANCE'],
  },
  INVESTMENT_STRATEGY_AGENT: {
    agentName: 'INVESTMENT_STRATEGY_AGENT',
    title: 'Investment Strategy Agent',
    description: 'Proposes fixed-income rebalancing trades grounded in deterministic optimiser targets.',
    allowedPermissions: [
      'READ_CLIENT_MANDATE',
      'READ_PORTFOLIO_HOLDINGS',
      'READ_MARKET_UNIVERSE',
      'PROPOSE_TRADE_ORDERS',
    ],
    forbiddenCapabilities: ['EXECUTE_ORDER', 'MUTATE_LEDGER', 'MODIFY_CASH', 'BYPASS_COMPLIANCE'],
  },
  CREDIT_RISK_INTELLIGENCE_AGENT: {
    agentName: 'CREDIT_RISK_INTELLIGENCE_AGENT',
    title: 'Credit & Risk Intelligence Agent',
    description: 'Assesses credit rating deterioration, concentration, VaR/DV01, and recommends risk trims.',
    allowedPermissions: ['READ_CLIENT_MANDATE', 'READ_PORTFOLIO_HOLDINGS', 'READ_RISK_METRICS', 'PROPOSE_RISK_MITIGATION'],
    forbiddenCapabilities: ['EXECUTE_ORDER', 'MUTATE_LEDGER', 'MODIFY_CASH', 'BYPASS_COMPLIANCE'],
  },
  LIQUIDITY_RECOVERY_AGENT: {
    agentName: 'LIQUIDITY_RECOVERY_AGENT',
    title: 'Liquidity & Cash Recovery Agent',
    description: 'Monitors cash reserves, LCR, maturity ladder coverage, and recommends cash-buffer trades.',
    allowedPermissions: ['READ_CLIENT_MANDATE', 'READ_PORTFOLIO_HOLDINGS', 'READ_LIQUIDITY_METRICS', 'PROPOSE_LIQUIDITY_ACTION'],
    forbiddenCapabilities: ['EXECUTE_ORDER', 'MUTATE_LEDGER', 'MODIFY_CASH', 'BYPASS_COMPLIANCE'],
  },
  INDEPENDENT_REVIEW_AGENT: {
    agentName: 'INDEPENDENT_REVIEW_AGENT',
    title: 'Independent Governance Review Agent',
    description: 'Uses GROQ_REVIEW_MODEL to independently challenge or veto agent proposals before compliance.',
    allowedPermissions: [
      'READ_CLIENT_MANDATE',
      'READ_PORTFOLIO_HOLDINGS',
      'READ_RISK_METRICS',
      'CHALLENGE_OR_VETO_PROPOSAL',
    ],
    forbiddenCapabilities: ['EXECUTE_ORDER', 'MUTATE_LEDGER', 'MODIFY_CASH', 'BYPASS_COMPLIANCE'],
  },
};

export function assertAgentPermission(agentName: AgentName, permission: AgentPermission): void {
  const policy = AGENT_ROLE_POLICIES[agentName];
  if (!policy.allowedPermissions.includes(permission)) {
    throw new Error(`Security boundary violation: ${agentName} lacks permission ${permission}`);
  }
}

export const TradeProposalSchema = z.object({
  instrumentId: z.string().min(3).max(64),
  side: z.enum(ORDER_SIDES),
  quantity: z.number().int().positive().max(250_000),
  rationale: z.string().min(5).max(400),
});

export const MandateIntelligenceOutputSchema = z.object({
  suitabilityStatus: z.enum(['ALIGNED', 'DRIFT_DETECTED', 'ACTION_REQUIRED']),
  keyGuardrails: z.array(z.string().min(3).max(200)).min(1).max(6),
  durationTargetMidpoint: z.number().min(0).max(20),
  summary: z.string().min(10).max(600),
});

export const InvestmentStrategyOutputSchema = z.object({
  strategyStance: z.enum(['HOLD', 'REBALANCE_DURATION', 'DEPLOY_EXCESS_CASH', 'DEFENSIVE_ROTATION']),
  proposedTrades: z.array(TradeProposalSchema).max(4),
  rationale: z.string().min(10).max(600),
});

export const CreditRiskOutputSchema = z.object({
  riskLevel: z.enum(['LOW', 'MODERATE', 'ELEVATED', 'CRITICAL']),
  flaggedInstruments: z.array(z.string().min(3).max(64)).max(10),
  defensiveTrades: z.array(TradeProposalSchema).max(3),
  assessment: z.string().min(10).max(600),
});

export const LiquidityRecoveryOutputSchema = z.object({
  liquidityStatus: z.enum(['AMPLE', 'WATCH', 'DEFICIT']),
  recommendedAction: z.enum(['NONE', 'PRESERVE_CASH', 'RAISE_LIQUIDITY', 'DEPLOY_SHORT_END']),
  liquidityTrades: z.array(TradeProposalSchema).max(3),
  summary: z.string().min(10).max(600),
});

export const IndependentReviewOutputSchema = z.object({
  verdict: z.enum(['APPROVE', 'CHALLENGE', 'VETO']),
  confidenceScore: z.number().min(0).max(1),
  findings: z.array(z.string().min(3).max(240)).min(1).max(6),
  approvedProposalIndices: z.array(z.number().int().min(0).max(20)).max(20),
  reviewNotes: z.string().min(10).max(600),
});

export interface AgentClientContext {
  client: Client;
  mandate: MandateVersion;
  portfolio: Portfolio;
  availableCash: number;
  holdings: Holding[];
  instruments: Instrument[];
  simDay: number;
  asOfDate: string;
  triggerEvent: string;
  riskMetrics: {
    var95Daily: number;
    cvar95Daily: number;
    dv01Total: number;
    maxIssuerConcentrationPct: number;
    subInvestmentGradePct: number;
  };
  liquidityMetrics: {
    liquidityCoverageRatio: number;
    highLiquidityAssetsValue: number;
  };
}
