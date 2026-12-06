import type {
  ClientArchetype,
  CreditRating,
  DayCountConvention,
  InstrumentStatus,
  InstrumentType,
  OrderSide,
  OrderStatus,
  Sector,
} from '../constants/financial.ts';

export type {
  ClientArchetype,
  CreditRating,
  DayCountConvention,
  InstrumentStatus,
  InstrumentType,
  OrderSide,
  OrderStatus,
  Sector,
};

export interface Client {
  clientId: string;
  name: string;
  archetype: ClientArchetype;
  investmentObjective: string;
  riskProfile: string;
  investmentHorizonYears: number;
  initialCapital: number;
  rebalancingTolerance: number;
  currentMandateVersion: number;
  createdAt: string;
}

export interface MandateVersion {
  versionId: string;
  mandateId: string;
  clientId: string;
  versionNumber: number;
  allowedAssetClasses: InstrumentType[];
  allowedRatings: CreditRating[];
  minCreditRating: CreditRating;
  maxIssuerExposure: number;
  maxSectorExposure: number;
  sectorLimits: Record<string, number>;
  excludedIssuers: string[];
  minDuration: number;
  maxDuration: number;
  minLiquidityScore: number;
  minCashReservePct: number;
  maxConcentration: number;
  investmentHorizonYears: number;
  targetAllocation: Record<InstrumentType, number>;
  policyHash: string;
  createdAt: string;
}

export interface Issuer {
  issuerId: string;
  name: string;
  sector: Sector;
  creditRating: CreditRating;
  sovereignBacked: boolean;
  outlook: 'Stable' | 'Positive' | 'Negative';
}

export interface Instrument {
  instrumentId: string;
  isin: string;
  issuerId: string;
  issuerName: string;
  instrumentType: InstrumentType;
  sector: Sector;
  faceValue: number;
  couponRate: number;
  couponFrequency: 0 | 1 | 2 | 4 | 12;
  issueDate: string;
  maturityDate: string;
  marketPrice: number;
  yieldToMaturity: number;
  creditRating: CreditRating;
  modifiedDuration: number;
  macaulayDuration: number;
  convexity: number;
  liquidityScore: number;
  availableSupply: number;
  status: InstrumentStatus;
  paymentConvention: DayCountConvention;
  currency: string;
  updatedAt: string;
}

export interface Holding {
  holdingId: string;
  portfolioId: string;
  clientId: string;
  instrumentId: string;
  quantity: number;
  avgCostPrice: number;
  totalCostBasis: number;
  currentMarketPrice: number;
  marketValue: number;
  accruedInterest: number;
  unrealisedPnl: number;
  updatedAt: string;
}

export interface CashAccount {
  accountId: string;
  clientId: string;
  portfolioId: string;
  currency: string;
  availableCash: number;
  reservedCash: number;
  totalCash: number;
  updatedAt: string;
}

export interface Portfolio {
  portfolioId: string;
  clientId: string;
  stateVersion: number;
  totalMarketValue: number;
  investedValue: number;
  cashBalance: number;
  accruedInterestTotal: number;
  unrealisedPnl: number;
  realisedPnl: number;
  couponIncomeTotal: number;
  transactionCostsTotal: number;
  portfolioDuration: number;
  portfolioLiquidityScore: number;
  navReturnPct: number;
  maxDrawdownPct: number;
  peakNav: number;
  asOfDay: number;
  updatedAt: string;
}

export interface Order {
  orderId: string;
  idempotencyKey: string;
  clientId: string;
  portfolioId: string;
  instrumentId: string;
  side: OrderSide;
  quantity: number;
  limitPrice: number | null;
  expectedAmount: number;
  status: OrderStatus;
  mandateVersion: number;
  portfolioStateVersion: number;
  createdDay: number;
  expiresDay: number;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Execution {
  executionId: string;
  orderId: string;
  clientId: string;
  portfolioId: string;
  instrumentId: string;
  side: OrderSide;
  executedQuantity: number;
  executedPrice: number;
  accruedInterest: number;
  grossAmount: number;
  transactionCost: number;
  netSettlementAmount: number;
  realisedPnl: number;
  executedDay: number;
  executedAt: string;
}

export interface LedgerEntry {
  entryId: string;
  txGroupId: string;
  clientId: string;
  portfolioId: string;
  accountType: 'ASSET' | 'CASH' | 'INCOME' | 'EXPENSE' | 'EQUITY';
  accountCode: string;
  debit: number;
  credit: number;
  currency: string;
  referenceType: string;
  referenceId: string;
  description: string;
  simDay: number;
  createdAt: string;
}

export interface ComplianceCheckResult {
  checkId: string;
  orderId: string | null;
  clientId: string;
  ruleId: string;
  ruleName: string;
  passed: boolean;
  actualValue: string;
  limitValue: string;
  explanation: string;
  policyVersion: number;
  simDay: number;
  checkedAt: string;
}

export interface AuditEvent {
  eventId: string;
  simDay: number;
  actorType: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  clientId: string | null;
  payload: Record<string, unknown>;
  prevHash: string;
  eventHash: string;
  createdAt: string;
}

export interface MarketEvent {
  eventId: string;
  simDay: number;
  eventDate: string;
  eventType: string;
  title: string;
  description: string;
  payload: Record<string, unknown>;
  impactSummary: string;
  createdAt: string;
}

export interface SimulationStatus {
  runId: string;
  seed: number;
  startDate: string;
  currentDay: number;
  currentDate: string;
  totalDays: number;
  status: 'IDLE' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'SAFE_HALT';
  benchmarkRate: number;
  marketRegime: string;
  totalAum: number;
  complianceBreaches: number;
  lastStepMs: number;
  startedAt: string;
  updatedAt: string;
}

export interface CoordinationAllocation {
  clientId: string;
  orderId: string;
  requestedQty: number;
  allocatedQty: number;
  rationale: string;
}

export interface CoordinationDecision {
  decisionId: string;
  simDay: number;
  instrumentId: string;
  totalDemandQty: number;
  availableLiquidityQty: number;
  capacityConstrained: boolean;
  allocationPolicy: string;
  allocations: CoordinationAllocation[];
  explanation: string;
  createdAt: string;
}

export interface PortfolioSnapshot {
  snapshotId: string;
  clientId: string;
  portfolioId: string;
  simDay: number;
  asOfDate: string;
  nav: number;
  cashBalance: number;
  investedValue: number;
  portfolioDuration: number;
  var95: number;
  cvar95: number;
  drawdownPct: number;
}

export type AgentName =
  | 'MANDATE_INTELLIGENCE_AGENT'
  | 'INVESTMENT_STRATEGY_AGENT'
  | 'CREDIT_RISK_INTELLIGENCE_AGENT'
  | 'LIQUIDITY_RECOVERY_AGENT'
  | 'INDEPENDENT_REVIEW_AGENT';

export interface AiInvocationRecord {
  invocationId: string;
  agentName: AgentName;
  model: string;
  triggerEvent: string;
  clientId: string | null;
  simDay: number;
  status: 'SUCCESS' | 'FALLBACK' | 'FAILED' | 'REJECTED_SCHEMA';
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  inputHash: string;
  outputJson: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface AgentRecommendationRecord {
  recommendationId: string;
  invocationId: string;
  agentName: AgentName;
  clientId: string;
  simDay: number;
  instrumentId: string | null;
  side: OrderSide | null;
  quantity: number | null;
  rationale: string;
  reviewStatus: 'PENDING' | 'APPROVED' | 'CHALLENGED' | 'VETOED';
  reviewNotes: string | null;
  orderId: string | null;
  executionStatus: string | null;
  createdAt: string;
}

export interface GroqHealthStatus {
  provider: 'groq';
  configured: boolean;
  enabled: boolean;
  model: string;
  reviewModel: string;
  connectionStatus: 'CONNECTED' | 'DISABLED' | 'UNCONFIGURED' | 'DEGRADED' | 'READY_UNVERIFIED';
  lastSuccessfulRequestAt: string | null;
  lastError: string | null;
  availableModels: string[];
  modelVerified: boolean;
  reviewModelVerified: boolean;
  totalInvocations: number;
  successfulAiInvocations: number;
  fallbackInvocations: number;
  failedInvocations: number;
}

