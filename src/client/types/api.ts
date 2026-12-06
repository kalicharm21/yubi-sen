import type {
  AgentRecommendationRecord,
  AiInvocationRecord,
  AuditEvent,
  Client,
  ComplianceCheckResult,
  CoordinationDecision,
  Execution,
  GroqHealthStatus,
  Instrument,
  LedgerEntry,
  MandateVersion,
  MarketEvent,
  Order,
  PortfolioSnapshot,
  SimulationStatus,
} from '../../shared/types/domain.ts';

export type NavPageId =
  | 'overview'
  | 'clients'
  | 'client-detail'
  | 'mandates'
  | 'instruments'
  | 'analytics'
  | 'risk'
  | 'liquidity'
  | 'compliance'
  | 'orders'
  | 'simulation'
  | 'agents'
  | 'audit';

export interface ClientListItem {
  clientId: string;
  name: string;
  archetype: string;
  investmentObjective: string;
  riskProfile: string;
  investmentHorizonYears: number;
  initialCapital: number;
  rebalancingTolerance: number;
  currentMandateVersion: number;
  portfolioId: string;
  totalMarketValue: number;
  investedValue: number;
  cashBalance: number;
  unrealisedPnl: number;
  realisedPnl: number;
  couponIncomeTotal: number;
  portfolioDuration: number;
  portfolioLiquidityScore: number;
  navReturnPct: number;
  maxDrawdownPct: number;
  minCreditRating: string;
  minDuration: number;
  maxDuration: number;
  minCashReservePct: number;
  maxIssuerExposure: number;
  maxSectorExposure: number;
  maxConcentration: number;
}

export interface PortfolioSummaryResponse {
  totalClients: number;
  totalAum: number;
  totalInitialCapital: number;
  totalCash: number;
  cashAllocationPct: number;
  totalInvested: number;
  totalAccrued: number;
  totalUnrealisedPnl: number;
  totalRealisedPnl: number;
  totalCouponIncome: number;
  totalTransactionCosts: number;
  aggregateReturnPct: number;
  weightedDuration: number;
  weightedLiquidity: number;
  assetClassAllocation: Record<string, number>;
  creditDistribution: Record<string, number>;
  sectorAllocation: Record<string, number>;
  archetypeBreakdown: Array<{
    archetype: string;
    client_count: number;
    aum: number;
    avg_return_pct: number;
    avg_duration: number;
  }>;
  orderCounts: {
    pending: number;
    executed: number;
    rejected: number;
    expired: number;
  };
  navHistory: Array<{
    simDay: number;
    asOfDate: string;
    totalNav: number;
    totalCash: number;
    totalInvested: number;
    avgDuration: number;
    avgDrawdownPct: number;
  }>;
  simulation: SimulationStatus;
}

export interface HoldingValuationItem {
  holdingId: string;
  instrumentId: string;
  isin: string;
  issuerId: string;
  issuerName: string;
  instrumentType: string;
  sector: string;
  creditRating: string;
  quantity: number;
  avgCostPrice: number;
  currentCleanPrice: number;
  accruedInterestPerUnit: number;
  dirtyPrice: number;
  marketValue: number;
  accruedInterestTotal: number;
  totalCostBasis: number;
  unrealisedPnl: number;
  weightPct: number;
  modifiedDuration: number;
  yieldToMaturity: number;
  liquidityScore: number;
  maturityDate: string;
}

export interface ClientPortfolioResponse {
  client: Client;
  mandate: MandateVersion;
  valuation: {
    portfolioId: string;
    clientId: string;
    asOfDay: number;
    asOfDate: string;
    stateVersion: number;
    initialCapital: number;
    cashBalance: number;
    availableCash: number;
    reservedCash: number;
    investedValue: number;
    accruedInterestTotal: number;
    totalNav: number;
    unrealisedPnl: number;
    realisedPnl: number;
    couponIncomeTotal: number;
    transactionCostsTotal: number;
    navReturnPct: number;
    maxDrawdownPct: number;
    peakNav: number;
    portfolioDuration: number;
    portfolioYield: number;
    portfolioLiquidityScore: number;
    cashAllocationPct: number;
    holdings: HoldingValuationItem[];
    assetClassBreakdown: Record<string, number>;
    issuerExposure: Record<string, number>;
    sectorExposure: Record<string, number>;
    creditRatingDistribution: Record<string, number>;
  };
  risk: {
    parametricAnnualVolPct: number;
    historicalAnnualVolPct: number;
    var95Daily: number;
    var99Daily: number;
    cvar95Daily: number;
    cvar99Daily: number;
    dv01Total: number;
    weightedCreditRank: number;
    subInvestmentGradePct: number;
    maxIssuerConcentrationPct: number;
    maxSectorConcentrationPct: number;
    issuerHhi: number;
    maxDrawdownPct: number;
  };
  liquidity: {
    liquidityCoverageRatio: number;
    highLiquidityAssetsValue: number;
    mediumLiquidityAssetsValue: number;
    lowLiquidityAssetsValue: number;
    maturityLadder: Array<{ bucket: string; marketValue: number; weightPct: number; instrumentCount: number }>;
    cashFlowForecast: Array<{
      horizonDays: number;
      projectedCoupons: number;
      projectedPrincipal: number;
      totalInflow: number;
    }>;
  };
  snapshots: PortfolioSnapshot[];
}

export interface RiskOverviewResponse {
  asOfDay: number;
  asOfDate: string;
  benchmarkRate: number;
  marketRegime: string;
  aggregate: {
    totalAum: number;
    totalVar95Daily: number;
    totalCvar95Daily: number;
    totalDv01: number;
    weightedAnnualVolPct: number;
    worstDrawdownPct: number;
  };
  clients: Array<{
    clientId: string;
    clientName: string;
    archetype: string;
    totalNav: number;
    parametricAnnualVolPct: number;
    historicalAnnualVolPct: number;
    var95Daily: number;
    cvar95Daily: number;
    portfolioDuration: number;
    dv01Total: number;
    maxIssuerConcentrationPct: number;
    maxSectorConcentrationPct: number;
    issuerHhi: number;
    maxDrawdownPct: number;
  }>;
}

export interface StressTestResponse {
  scenarioType: string;
  asOfDate: string;
  aggregate: {
    totalBaseNav: number;
    totalPnlImpact: number;
    totalPnlImpactPct: number;
  };
  impacts: Array<{
    scenarioType: string;
    label: string;
    clientId: string;
    clientName?: string;
    baseNav: number;
    stressedNav: number;
    pnlImpact: number;
    pnlImpactPct: number;
    postStressCashBalance: number;
    liquidityCoveragePostStress: number;
    traceDetails: string;
  }>;
}

export interface LiquidityOverviewResponse {
  asOfDay: number;
  asOfDate: string;
  aggregate: {
    totalCash: number;
    totalHighLiquidity: number;
    totalMediumLiquidity: number;
    totalLowLiquidity: number;
    avgLcr: number;
  };
  aggregateLadder: Array<{ bucket: string; marketValue: number; weightPct: number }>;
  aggregateForecast: Array<{
    horizonDays: number;
    projectedCoupons: number;
    projectedPrincipal: number;
    totalInflow: number;
  }>;
  clients: Array<{
    clientId: string;
    clientName: string;
    archetype: string;
    totalNav: number;
    cashBalance: number;
    cashPct: number;
    portfolioLiquidityScore: number;
    liquidityCoverageRatio: number;
    highLiquidityAssetsValue: number;
    mediumLiquidityAssetsValue: number;
    lowLiquidityAssetsValue: number;
  }>;
}

export interface ComplianceOverviewResponse {
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  executedComplianceBreaches: number;
  byRule: Array<{
    ruleId: string;
    ruleName: string;
    total: number;
    passed: number;
    failed: number;
  }>;
  recentFailures: Array<{
    check_id: string;
    order_id: string | null;
    client_id: string;
    client_name: string;
    rule_id: string;
    rule_name: string;
    actual_value: string;
    limit_value: string;
    explanation: string;
    policy_version: number;
    sim_day: number;
    checked_at: string;
    instrument_id: string | null;
    side: string | null;
    quantity: number | null;
  }>;
  recentChecks: Array<{
    check_id: string;
    order_id: string | null;
    client_id: string;
    client_name: string;
    rule_id: string;
    rule_name: string;
    passed: number;
    actual_value: string;
    limit_value: string;
    explanation: string;
    sim_day: number;
  }>;
}

export interface OrderListItem extends Order {
  clientName: string;
  issuerName: string;
  instrumentType: string;
  creditRating: string;
  executionId: string | null;
  executedPrice: number | null;
  transactionCost: number | null;
  netSettlementAmount: number | null;
}

export interface OrderSubmitResponse {
  order: Order;
  execution: Execution | null;
  compliance: {
    overallPassed: boolean;
    failedRuleIds: string[];
    checks: ComplianceCheckResult[];
    estimatedGrossAmount: number;
    estimatedTransactionCost: number;
    estimatedNetSettlement: number;
  };
  idempotentReplay: boolean;
}

export interface InstrumentPricingResponse {
  instrument: Instrument;
  asOfDate: string;
  pricing: {
    cleanPrice: number;
    dirtyPrice: number;
    accruedInterest: number;
    yieldToMaturity: number;
    macaulayDuration: number;
    modifiedDuration: number;
    convexity: number;
    dv01: number;
  } | null;
  schedule: Array<{
    periodIndex: number;
    paymentDate: string;
    couponAmount: number;
    principalAmount: number;
    totalCashFlow: number;
    yearFractionFromSettlement: number;
    isStubPeriod: boolean;
  }>;
}

export interface SimulationEventsResponse {
  marketEvents: MarketEvent[];
  coordinationDecisions: CoordinationDecision[];
}

export interface AuditEventsResponse {
  hashChain: {
    valid: boolean;
    totalEvents: number;
    brokenAtEventId?: string;
  };
  ledgerReconciliation: {
    balanced: boolean;
    unbalancedGroupsCount: number;
    entryCount: number;
    totalDebits: number;
    totalCredits: number;
  };
  auditEvents: AuditEvent[];
  ledgerEntries: LedgerEntry[];
}

export interface OptimiseResponse {
  optimisation: {
    feasible: boolean;
    algorithm: string;
    converged: boolean;
    iterations: number;
    objectiveValue: number;
    expectedPortfolioReturn: number;
    expectedPortfolioVolatility: number;
    expectedTailRisk: number;
    expectedDuration: number;
    expectedCashWeight: number;
    estimatedTransactionCost: number;
    violatedConstraints: string[];
    explanation: string;
    targetWeights: Record<string, number>;
    proposedTrades: Array<{
      instrumentId: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      currentWeight: number;
      targetWeight: number;
      estimatedAmount: number;
      estimatedCost: number;
    }>;
  };
  executions: OrderSubmitResponse[];
}

export interface AiActivityResponse {
  summary: {
    totalInvocations: number;
    totalTokens: number;
    avgLatencyMs: number;
  };
  agentRoles: Array<{
    agentName: string;
    title: string;
    description: string;
    allowedPermissions: string[];
    forbiddenCapabilities: string[];
  }>;
  invocations: AiInvocationRecord[];
  recommendations: AgentRecommendationRecord[];
}

export type AiHealthResponse = GroqHealthStatus;

export interface AiClientReviewResponse {
  clientId: string;
  simDay: number;
  triggerEvent: string;
  recommendationsPersisted: number;
  ordersSubmitted: number;
  ordersExecuted: number;
  ordersRejected: number;
  reviewAgent: {
    source: string;
    status: string;
    model: string;
    data: {
      verdict: string;
      confidenceScore: number;
      findings: string[];
      reviewNotes: string;
    };
  };
}

