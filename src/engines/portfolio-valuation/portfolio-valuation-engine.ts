import type { CreditRating, InstrumentType, Sector } from '../../shared/constants/financial.ts';
import type { CashAccount, Holding, Instrument, Portfolio } from '../../shared/types/domain.ts';
import { calculateAccruedInterest, type BondSpec } from '../bond-pricing/bond-pricing-engine.ts';

export interface HoldingValuationDetail {
  holdingId: string;
  instrumentId: string;
  isin: string;
  issuerId: string;
  issuerName: string;
  instrumentType: InstrumentType;
  sector: Sector;
  creditRating: CreditRating;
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

export interface PortfolioValuationSnapshot {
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
  holdings: HoldingValuationDetail[];
  assetClassBreakdown: Record<string, number>;
  issuerExposure: Record<string, number>;
  sectorExposure: Record<string, number>;
  creditRatingDistribution: Record<string, number>;
}

/**
 * Authoritative deterministic portfolio valuation computed strictly from
 * persisted portfolio, holdings, cash_account, and instrument states.
 */
export function evaluatePortfolioValuation(params: {
  portfolio: Portfolio;
  cashAccount: CashAccount;
  holdings: Holding[];
  instrumentsById: Map<string, Instrument>;
  initialCapital: number;
  asOfDay: number;
  asOfDate: string;
  precomputedAccruedByInst?: Map<string, number>;
}): PortfolioValuationSnapshot {
  const {
    portfolio,
    cashAccount,
    holdings,
    instrumentsById,
    initialCapital,
    asOfDay,
    asOfDate,
    precomputedAccruedByInst,
  } = params;

  let investedValue = 0;
  let accruedInterestTotal = 0;
  let unrealisedPnlTotal = 0;

  const preliminaryHoldings: Omit<HoldingValuationDetail, 'weightPct'>[] = [];

  for (const h of holdings) {
    if (h.quantity <= 0) continue;
    const inst = instrumentsById.get(h.instrumentId);
    if (!inst) continue;

    const isMatured = inst.status === 'MATURED';
    let accruedPerUnit = 0;
    if (!isMatured) {
      const cachedAccrued = precomputedAccruedByInst?.get(inst.instrumentId);
      if (cachedAccrued !== undefined) {
        accruedPerUnit = cachedAccrued;
      } else {
        const spec: BondSpec = {
          instrumentId: inst.instrumentId,
          faceValue: inst.faceValue,
          couponRate: inst.couponRate,
          couponFrequency: inst.couponFrequency,
          issueDate: inst.issueDate,
          maturityDate: inst.maturityDate,
          paymentConvention: inst.paymentConvention,
        };
        accruedPerUnit = calculateAccruedInterest(spec, asOfDate);
      }
    }
    const cleanPrice = inst.marketPrice;
    const dirtyPrice = cleanPrice + accruedPerUnit;
    const marketValue = h.quantity * cleanPrice;
    const accruedForHolding = h.quantity * accruedPerUnit;
    const unrealisedPnl = marketValue - h.totalCostBasis;

    investedValue += marketValue;
    accruedInterestTotal += accruedForHolding;
    unrealisedPnlTotal += unrealisedPnl;

    preliminaryHoldings.push({
      holdingId: h.holdingId,
      instrumentId: inst.instrumentId,
      isin: inst.isin,
      issuerId: inst.issuerId,
      issuerName: inst.issuerName,
      instrumentType: inst.instrumentType,
      sector: inst.sector,
      creditRating: inst.creditRating,
      quantity: h.quantity,
      avgCostPrice: h.avgCostPrice,
      currentCleanPrice: cleanPrice,
      accruedInterestPerUnit: accruedPerUnit,
      dirtyPrice,
      marketValue,
      accruedInterestTotal: accruedForHolding,
      totalCostBasis: h.totalCostBasis,
      unrealisedPnl,
      modifiedDuration: inst.modifiedDuration,
      yieldToMaturity: inst.yieldToMaturity,
      liquidityScore: inst.liquidityScore,
      maturityDate: inst.maturityDate,
    });
  }

  const totalCash = cashAccount.totalCash;
  const totalNav = totalCash + investedValue + accruedInterestTotal;
  const safeNav = totalNav > 0 ? totalNav : 1;

  const assetClassBreakdown: Record<string, number> = {};
  const issuerExposure: Record<string, number> = {};
  const sectorExposure: Record<string, number> = {};
  const creditRatingDistribution: Record<string, number> = {};

  let weightedDuration = 0;
  let weightedYield = 0;
  let weightedLiquidity = (totalCash / safeNav) * 100; // Cash has 100 liquidity score

  const detailedHoldings: HoldingValuationDetail[] = preliminaryHoldings.map((item) => {
    const grossHoldingVal = item.marketValue + item.accruedInterestTotal;
    const weight = grossHoldingVal / safeNav;

    assetClassBreakdown[item.instrumentType] =
      (assetClassBreakdown[item.instrumentType] || 0) + weight;
    issuerExposure[item.issuerId] = (issuerExposure[item.issuerId] || 0) + weight;
    sectorExposure[item.sector] = (sectorExposure[item.sector] || 0) + weight;
    creditRatingDistribution[item.creditRating] =
      (creditRatingDistribution[item.creditRating] || 0) + weight;

    weightedDuration += weight * item.modifiedDuration;
    weightedYield += weight * item.yieldToMaturity;
    weightedLiquidity += weight * item.liquidityScore;

    return {
      ...item,
      weightPct: weight * 100,
    };
  });

  const cashAllocationPct = (totalCash / safeNav) * 100;
  const peakNav = Math.max(portfolio.peakNav, totalNav, initialCapital);
  const drawdownFromPeak = peakNav > 0 ? ((peakNav - totalNav) / peakNav) * 100 : 0;
  const maxDrawdownPct = Math.max(portfolio.maxDrawdownPct, drawdownFromPeak);
  const navReturnPct = initialCapital > 0 ? ((totalNav - initialCapital) / initialCapital) * 100 : 0;

  return {
    portfolioId: portfolio.portfolioId,
    clientId: portfolio.clientId,
    asOfDay,
    asOfDate,
    stateVersion: portfolio.stateVersion,
    initialCapital,
    cashBalance: totalCash,
    availableCash: cashAccount.availableCash,
    reservedCash: cashAccount.reservedCash,
    investedValue,
    accruedInterestTotal,
    totalNav,
    unrealisedPnl: unrealisedPnlTotal,
    realisedPnl: portfolio.realisedPnl,
    couponIncomeTotal: portfolio.couponIncomeTotal,
    transactionCostsTotal: portfolio.transactionCostsTotal,
    navReturnPct,
    maxDrawdownPct,
    peakNav,
    portfolioDuration: weightedDuration,
    portfolioYield: weightedYield,
    portfolioLiquidityScore: Math.min(100, Math.max(0, weightedLiquidity)),
    cashAllocationPct,
    holdings: detailedHoldings.sort((a, b) => b.marketValue - a.marketValue),
    assetClassBreakdown,
    issuerExposure,
    sectorExposure,
    creditRatingDistribution,
  };
}
