import { v4 as uuidv4 } from 'uuid';
import {
  CREDIT_RATING_RANK,
  TRANSACTION_COST_BPS,
} from '../../shared/constants/financial.ts';
import type {
  CashAccount,
  Client,
  ComplianceCheckResult,
  Holding,
  Instrument,
  MandateVersion,
  OrderSide,
  Portfolio,
} from '../../shared/types/domain.ts';
import { diffDaysUTC } from '../../server/shared/dates.ts';
import { calculateAccruedInterest, type BondSpec } from '../bond-pricing/bond-pricing-engine.ts';

export interface ProposedOrderForCompliance {
  orderId: string | null;
  idempotencyKey: string;
  client: Client;
  mandate: MandateVersion;
  portfolio: Portfolio;
  cashAccount: CashAccount;
  holdings: Holding[];
  instrumentsById: Map<string, Instrument>;
  instrument: Instrument;
  side: OrderSide;
  quantity: number;
  orderMandateVersion: number;
  orderPortfolioStateVersion: number;
  simDay: number;
  asOfDate: string;
  dataAsOfDay: number;
  duplicateIdempotencyExists: boolean;
  simulationStatus?: string;
}

export interface ComplianceEvaluationReport {
  overallPassed: boolean;
  failedRuleIds: string[];
  checks: ComplianceCheckResult[];
  estimatedGrossAmount: number;
  estimatedTransactionCost: number;
  estimatedNetSettlement: number;
}

/**
 * Independent deterministic compliance validation engine.
 * Evaluates all 12 mandatory rules + single-instrument concentration.
 * Compliance failures unconditionally block order execution.
 */
export function evaluateOrderCompliance(input: ProposedOrderForCompliance): ComplianceEvaluationReport {
  const {
    orderId,
    client,
    mandate,
    portfolio,
    cashAccount,
    holdings,
    instrumentsById,
    instrument,
    side,
    quantity,
    orderMandateVersion,
    orderPortfolioStateVersion,
    simDay,
    asOfDate,
    dataAsOfDay,
    duplicateIdempotencyExists,
    simulationStatus,
  } = input;

  const now = new Date().toISOString();
  const checks: ComplianceCheckResult[] = [];

  const pushCheck = (
    ruleId: string,
    ruleName: string,
    passed: boolean,
    actualValue: string,
    limitValue: string,
    explanation: string,
  ) => {
    checks.push({
      checkId: `CHK-${uuidv4()}`,
      orderId,
      clientId: client.clientId,
      ruleId,
      ruleName,
      passed,
      actualValue,
      limitValue,
      explanation,
      policyVersion: mandate.versionNumber,
      simDay,
      checkedAt: now,
    });
  };

  const spec: BondSpec = {
    instrumentId: instrument.instrumentId,
    faceValue: instrument.faceValue,
    couponRate: instrument.couponRate,
    couponFrequency: instrument.couponFrequency,
    issueDate: instrument.issueDate,
    maturityDate: instrument.maturityDate,
    paymentConvention: instrument.paymentConvention,
  };

  const accruedPerUnit =
    instrument.status === 'MATURED' ? 0 : calculateAccruedInterest(spec, asOfDate);
  const dirtyPrice = instrument.marketPrice + accruedPerUnit;
  const grossAmount = quantity * dirtyPrice;
  const transactionCost = grossAmount * (TRANSACTION_COST_BPS / 10000);
  const netSettlement = side === 'BUY' ? grossAmount + transactionCost : grossAmount - transactionCost;

  // Compute current & post-trade holdings snapshot
  const holdingQtyMap = new Map<string, number>();
  for (const h of holdings) {
    if (h.quantity > 0) {
      holdingQtyMap.set(h.instrumentId, h.quantity);
    }
  }
  const currentInstQty = holdingQtyMap.get(instrument.instrumentId) || 0;
  const postInstQty = side === 'BUY' ? currentInstQty + quantity : currentInstQty - quantity;
  if (postInstQty > 0) {
    holdingQtyMap.set(instrument.instrumentId, postInstQty);
  } else {
    holdingQtyMap.delete(instrument.instrumentId);
  }

  const postCash =
    side === 'BUY'
      ? cashAccount.availableCash - netSettlement
      : cashAccount.availableCash + netSettlement;

  let postInvestedGross = 0;
  const postIssuerValue = new Map<string, number>();
  const postSectorValue = new Map<string, number>();
  let postWeightedDurationNum = 0;
  let postWeightedLiquidityNum = Math.max(0, postCash) * 100;

  for (const [instId, qty] of holdingQtyMap.entries()) {
    const inst = instrumentsById.get(instId);
    if (!inst) continue;
    const instAccrued =
      inst.status === 'MATURED'
        ? 0
        : calculateAccruedInterest(
            {
              instrumentId: inst.instrumentId,
              faceValue: inst.faceValue,
              couponRate: inst.couponRate,
              couponFrequency: inst.couponFrequency,
              issueDate: inst.issueDate,
              maturityDate: inst.maturityDate,
              paymentConvention: inst.paymentConvention,
            },
            asOfDate,
          );
    const val = qty * (inst.marketPrice + instAccrued);
    postInvestedGross += val;
    postIssuerValue.set(inst.issuerId, (postIssuerValue.get(inst.issuerId) || 0) + val);
    postSectorValue.set(inst.sector, (postSectorValue.get(inst.sector) || 0) + val);
    postWeightedDurationNum += val * inst.modifiedDuration;
    postWeightedLiquidityNum += val * inst.liquidityScore;
  }

  const postNav = Math.max(1, postCash + cashAccount.reservedCash + postInvestedGross);
  const postDuration = postWeightedDurationNum / postNav;
  const postLiquidity = postWeightedLiquidityNum / postNav;
  const postIssuerRatio = (postIssuerValue.get(instrument.issuerId) || 0) / postNav;
  const postSectorRatio = (postSectorValue.get(instrument.sector) || 0) / postNav;
  const postInstRatio =
    ((holdingQtyMap.get(instrument.instrumentId) || 0) * dirtyPrice) / postNav;

  // 1. Client Suitability (asset class + horizon)
  const yearsToMaturity = Math.max(0, diffDaysUTC(asOfDate, instrument.maturityDate) / 365);
  const assetAllowed = mandate.allowedAssetClasses.includes(instrument.instrumentType);
  const horizonOk = side === 'SELL' || yearsToMaturity <= mandate.investmentHorizonYears + 5;
  pushCheck(
    'RULE_01_SUITABILITY',
    'Client Suitability & Asset Class',
    side === 'SELL' ? true : assetAllowed && horizonOk,
    `${instrument.instrumentType} (${yearsToMaturity.toFixed(1)}y maturity)`,
    `Allowed: [${mandate.allowedAssetClasses.join(', ')}], Max horizon: ${mandate.investmentHorizonYears + 5}y`,
    assetAllowed && horizonOk
      ? 'Instrument asset class and maturity horizon match client mandate.'
      : `Instrument ${instrument.instrumentType} (${yearsToMaturity.toFixed(1)}y) unsuitable for ${client.archetype} mandate.`,
  );

  // 2. Credit Eligibility
  const instRank = CREDIT_RATING_RANK[instrument.creditRating];
  const minRank = CREDIT_RATING_RANK[mandate.minCreditRating];
  const creditEligible =
    side === 'SELL' ||
    (instRank <= minRank && mandate.allowedRatings.includes(instrument.creditRating));
  pushCheck(
    'RULE_02_CREDIT_ELIGIBILITY',
    'Credit Rating Eligibility',
    creditEligible,
    instrument.creditRating,
    `>= ${mandate.minCreditRating}`,
    creditEligible
      ? `Rating ${instrument.creditRating} meets minimum floor ${mandate.minCreditRating}.`
      : `Rating ${instrument.creditRating} breaches minimum mandate floor ${mandate.minCreditRating}.`,
  );

  // 3. Issuer Concentration & Exclusion
  const issuerNotExcluded = side === 'SELL' || !mandate.excludedIssuers.includes(instrument.issuerId);
  const issuerLimitOk =
    side === 'SELL' || postIssuerRatio <= mandate.maxIssuerExposure + 1e-6;
  const concentrationLimitOk =
    side === 'SELL' || postInstRatio <= mandate.maxConcentration + 1e-6;
  pushCheck(
    'RULE_03_ISSUER_CONCENTRATION',
    'Issuer Exposure & Concentration Limit',
    issuerNotExcluded && issuerLimitOk && concentrationLimitOk,
    `Issuer ${(postIssuerRatio * 100).toFixed(2)}% / Holding ${(postInstRatio * 100).toFixed(2)}%`,
    `Issuer <= ${(mandate.maxIssuerExposure * 100).toFixed(2)}%, Single <= ${(mandate.maxConcentration * 100).toFixed(2)}%`,
    issuerNotExcluded && issuerLimitOk && concentrationLimitOk
      ? `Post-trade issuer and single-instrument concentrations are within limits.`
      : !issuerNotExcluded
        ? `Issuer ${instrument.issuerName} is on client exclusion list.`
        : `Post-trade issuer ${(postIssuerRatio * 100).toFixed(2)}% or holding ${(postInstRatio * 100).toFixed(2)}% exceeds mandate limit.`,
  );

  // 4. Sector Concentration
  const sectorCap = mandate.sectorLimits[instrument.sector] ?? mandate.maxSectorExposure;
  const sectorOk = side === 'SELL' || postSectorRatio <= sectorCap + 1e-6;
  pushCheck(
    'RULE_04_SECTOR_CONCENTRATION',
    'Sector Exposure Limit',
    sectorOk,
    `${instrument.sector}: ${(postSectorRatio * 100).toFixed(2)}%`,
    `<= ${(sectorCap * 100).toFixed(2)}%`,
    sectorOk
      ? `Post-trade ${instrument.sector} exposure (${(postSectorRatio * 100).toFixed(2)}%) within limit.`
      : `Post-trade ${instrument.sector} exposure (${(postSectorRatio * 100).toFixed(2)}%) exceeds ${(sectorCap * 100).toFixed(2)}% limit.`,
  );

  // 5. Duration Restrictions
  // Note: If building a portfolio up from 100% cash, allow BUY that moves duration *toward* [minDuration, maxDuration]
  const currentDuration = portfolio.portfolioDuration;
  const durationInBand =
    postDuration >= mandate.minDuration - 0.05 && postDuration <= mandate.maxDuration + 0.05;
  const movesTowardBand =
    (currentDuration < mandate.minDuration && postDuration >= currentDuration && postDuration <= mandate.maxDuration + 0.05) ||
    (currentDuration > mandate.maxDuration && postDuration <= currentDuration && postDuration >= mandate.minDuration - 0.05);
  const durationOk = durationInBand || movesTowardBand;
  pushCheck(
    'RULE_05_DURATION_LIMIT',
    'Portfolio Duration Band',
    durationOk,
    `${postDuration.toFixed(2)} yrs`,
    `[${mandate.minDuration.toFixed(2)}, ${mandate.maxDuration.toFixed(2)}] yrs`,
    durationOk
      ? `Post-trade modified duration (${postDuration.toFixed(2)}y) satisfies or moves toward mandate band.`
      : `Post-trade duration (${postDuration.toFixed(2)}y) breaches mandate band [${mandate.minDuration.toFixed(2)}, ${mandate.maxDuration.toFixed(2)}].`,
  );

  // 6. Cash Availability / Holding Availability
  const totalPostCashRatio = (postCash + cashAccount.reservedCash) / postNav;
  const hasCashOrInventory =
    side === 'BUY'
      ? cashAccount.availableCash >= netSettlement - 0.01 &&
        totalPostCashRatio >= mandate.minCashReservePct - 0.005
      : currentInstQty >= quantity;
  pushCheck(
    'RULE_06_CASH_AVAILABILITY',
    side === 'BUY' ? 'Cash & Reserve Availability' : 'Holding Quantity Availability',
    hasCashOrInventory,
    side === 'BUY'
      ? `Avail ${cashAccount.availableCash.toFixed(2)}, Post-cash ${(totalPostCashRatio * 100).toFixed(2)}%`
      : `Held ${currentInstQty} units`,
    side === 'BUY'
      ? `Need ${netSettlement.toFixed(2)}, Reserve >= ${(mandate.minCashReservePct * 100).toFixed(2)}%`
      : `Sell ${quantity} units`,
    hasCashOrInventory
      ? side === 'BUY'
        ? 'Sufficient unencumbered cash and post-trade cash reserve maintained.'
        : 'Sufficient settled holdings available to sell.'
      : side === 'BUY'
        ? `Insufficient cash (${cashAccount.availableCash.toFixed(2)}) or post-trade cash reserve (${(totalPostCashRatio * 100).toFixed(2)}%) below ${(mandate.minCashReservePct * 100).toFixed(2)}%.`
        : `Insufficient holdings: requested ${quantity}, held ${currentInstQty}.`,
  );

  // 7. Liquidity Requirements
  const instLiqOk = side === 'SELL' || instrument.liquidityScore >= mandate.minLiquidityScore;
  const portLiqOk = postLiquidity >= mandate.minLiquidityScore - 0.5;
  pushCheck(
    'RULE_07_LIQUIDITY_REQUIREMENT',
    'Instrument & Portfolio Liquidity Floor',
    instLiqOk && portLiqOk,
    `Inst ${instrument.liquidityScore.toFixed(1)} / Port ${postLiquidity.toFixed(1)}`,
    `>= ${mandate.minLiquidityScore.toFixed(1)}`,
    instLiqOk && portLiqOk
      ? `Liquidity score satisfies mandate floor (${mandate.minLiquidityScore}).`
      : `Instrument (${instrument.liquidityScore.toFixed(1)}) or portfolio (${postLiquidity.toFixed(1)}) below liquidity floor ${mandate.minLiquidityScore}.`,
  );

  // 8. Instrument Validity & Supply
  const notMatured = diffDaysUTC(asOfDate, instrument.maturityDate) > 0;
  const supplyOk = side === 'SELL' || instrument.availableSupply >= quantity;
  const instValid = instrument.status === 'ACTIVE' && notMatured && instrument.marketPrice > 0 && supplyOk;
  pushCheck(
    'RULE_08_INSTRUMENT_VALIDITY',
    'Instrument Status & Market Capacity',
    instValid,
    `Status ${instrument.status}, Supply ${instrument.availableSupply}, Price ${instrument.marketPrice.toFixed(2)}`,
    `ACTIVE, Supply >= ${side === 'BUY' ? quantity : 0}, Unmatured`,
    instValid
      ? 'Instrument is ACTIVE, unmatured, and has adequate market supply.'
      : `Instrument invalid or supply constrained (status=${instrument.status}, supply=${instrument.availableSupply}, qty=${quantity}).`,
  );

  // 9. Data Freshness
  const dataFresh = Math.abs(simDay - dataAsOfDay) <= 1;
  pushCheck(
    'RULE_09_DATA_FRESHNESS',
    'Market Data Freshness',
    dataFresh,
    `Day ${dataAsOfDay}`,
    `Current Day ${simDay}`,
    dataFresh
      ? `Market pricing data is current (day ${dataAsOfDay} vs sim day ${simDay}).`
      : `Stale market data: priced on day ${dataAsOfDay}, current simulation day is ${simDay}.`,
  );

  // 10. Mandate Version Validity
  const mandateVersionValid = orderMandateVersion === mandate.versionNumber;
  pushCheck(
    'RULE_10_MANDATE_VERSION',
    'Mandate Version Currency',
    mandateVersionValid,
    `Order v${orderMandateVersion}`,
    `Active v${mandate.versionNumber}`,
    mandateVersionValid
      ? `Order references current active mandate version v${mandate.versionNumber}.`
      : `Stale mandate version: order v${orderMandateVersion} != active v${mandate.versionNumber}.`,
  );

  // 11. Portfolio-State Version Validity
  const stateVersionValid = orderPortfolioStateVersion === portfolio.stateVersion;
  pushCheck(
    'RULE_11_PORTFOLIO_STATE_VERSION',
    'Portfolio Optimistic Concurrency Version',
    stateVersionValid,
    `Order state v${orderPortfolioStateVersion}`,
    `Current state v${portfolio.stateVersion}`,
    stateVersionValid
      ? `Order matches authoritative portfolio state version v${portfolio.stateVersion}.`
      : `Stale portfolio state version: order v${orderPortfolioStateVersion} != current v${portfolio.stateVersion}.`,
  );

  // 12. Duplicate Order Prevention
  const noDuplicate = !duplicateIdempotencyExists;
  pushCheck(
    'RULE_12_DUPLICATE_ORDER',
    'Idempotency & Duplicate Order Prevention',
    noDuplicate,
    duplicateIdempotencyExists ? 'Duplicate Key Detected' : 'Unique Key',
    'Unique Idempotency Key',
    noDuplicate
      ? 'Order idempotency key is unique.'
      : 'Duplicate order rejected via idempotency key constraint.',
  );

  // 13. Systemic SAFE_HALT Circuit Breaker
  const systemActive = simulationStatus !== 'SAFE_HALT';
  pushCheck(
    'RULE_13_SYSTEM_SAFE_HALT',
    'Systemic SAFE_HALT Circuit Breaker',
    systemActive,
    simulationStatus || 'NORMAL',
    'Status != SAFE_HALT',
    systemActive
      ? 'Platform trading circuit breaker is clear; order execution permitted.'
      : 'Order blocked: platform is in SAFE_HALT circuit-breaker state with all executions halted.',
  );

  const failedRuleIds = checks.filter((c) => !c.passed).map((c) => c.ruleId);

  return {
    overallPassed: failedRuleIds.length === 0,
    failedRuleIds,
    checks,
    estimatedGrossAmount: grossAmount,
    estimatedTransactionCost: transactionCost,
    estimatedNetSettlement: netSettlement,
  };
}
