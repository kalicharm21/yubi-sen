import type { Instrument } from '../../shared/types/domain.ts';
import { diffDaysUTC } from '../../server/shared/dates.ts';
import { generateCouponSchedule, type BondSpec } from '../bond-pricing/bond-pricing-engine.ts';
import type { PortfolioValuationSnapshot } from '../portfolio-valuation/portfolio-valuation-engine.ts';

export interface MaturityBucket {
  bucket: '0-90d' | '91-180d' | '181-365d' | '1-3Y' | '3-5Y' | '5Y+';
  marketValue: number;
  weightPct: number;
  instrumentCount: number;
}

export interface CashFlowForecastBucket {
  horizonDays: 30 | 90 | 180 | 365 | 730;
  projectedCoupons: number;
  projectedPrincipal: number;
  totalInflow: number;
}

export interface LiquidityAnalysis {
  clientId: string;
  totalNav: number;
  cashBalance: number;
  availableCash: number;
  reservedCash: number;
  cashPct: number;
  highLiquidityAssetsValue: number; // score >= 80
  mediumLiquidityAssetsValue: number; // 50..79
  lowLiquidityAssetsValue: number; // < 50
  portfolioLiquidityScore: number;
  liquidityCoverageRatio: number; // (Cash + High Liq * 0.95) / (15% NAV 30d stress outflow)
  maturityLadder: MaturityBucket[];
  cashFlowForecast: CashFlowForecastBucket[];
}

export function analyzePortfolioLiquidity(params: {
  valuation: PortfolioValuationSnapshot;
  instrumentsById: Map<string, Instrument>;
  asOfDate: string;
}): LiquidityAnalysis {
  const { valuation, instrumentsById, asOfDate } = params;
  const nav = valuation.totalNav > 0 ? valuation.totalNav : 1;

  let highLiq = 0;
  let medLiq = 0;
  let lowLiq = 0;

  const bucketMap: Record<MaturityBucket['bucket'], { value: number; count: number }> = {
    '0-90d': { value: 0, count: 0 },
    '91-180d': { value: 0, count: 0 },
    '181-365d': { value: 0, count: 0 },
    '1-3Y': { value: 0, count: 0 },
    '3-5Y': { value: 0, count: 0 },
    '5Y+': { value: 0, count: 0 },
  };

  const horizons: Array<30 | 90 | 180 | 365 | 730> = [30, 90, 180, 365, 730];
  const forecastMap: Record<number, { coupons: number; principal: number }> = {
    30: { coupons: 0, principal: 0 },
    90: { coupons: 0, principal: 0 },
    180: { coupons: 0, principal: 0 },
    365: { coupons: 0, principal: 0 },
    730: { coupons: 0, principal: 0 },
  };

  for (const h of valuation.holdings) {
    if (h.liquidityScore >= 80) highLiq += h.marketValue;
    else if (h.liquidityScore >= 50) medLiq += h.marketValue;
    else lowLiq += h.marketValue;

    const daysToMat = Math.max(0, diffDaysUTC(asOfDate, h.maturityDate));
    let bucketKey: MaturityBucket['bucket'] = '5Y+';
    if (daysToMat <= 90) bucketKey = '0-90d';
    else if (daysToMat <= 180) bucketKey = '91-180d';
    else if (daysToMat <= 365) bucketKey = '181-365d';
    else if (daysToMat <= 1095) bucketKey = '1-3Y';
    else if (daysToMat <= 1825) bucketKey = '3-5Y';

    bucketMap[bucketKey].value += h.marketValue;
    bucketMap[bucketKey].count += 1;

    const inst = instrumentsById.get(h.instrumentId);
    if (inst && inst.status === 'ACTIVE' && daysToMat > 0) {
      const spec: BondSpec = {
        instrumentId: inst.instrumentId,
        faceValue: inst.faceValue,
        couponRate: inst.couponRate,
        couponFrequency: inst.couponFrequency,
        issueDate: inst.issueDate,
        maturityDate: inst.maturityDate,
        paymentConvention: inst.paymentConvention,
      };
      const schedule = generateCouponSchedule(spec, asOfDate);
      for (const cf of schedule) {
        const cfDays = diffDaysUTC(asOfDate, cf.paymentDate);
        for (const hz of horizons) {
          if (cfDays > 0 && cfDays <= hz) {
            forecastMap[hz].coupons += cf.couponAmount * h.quantity;
            forecastMap[hz].principal += cf.principalAmount * h.quantity;
          }
        }
      }
    }
  }

  const thirtyDayStressOutflow = Math.max(1, nav * 0.15);
  const liquidityCoverageRatio =
    (valuation.availableCash + highLiq * 0.95 + medLiq * 0.7) / thirtyDayStressOutflow;

  const maturityLadder: MaturityBucket[] = (Object.keys(bucketMap) as MaturityBucket['bucket'][]).map(
    (bucket) => ({
      bucket,
      marketValue: bucketMap[bucket].value,
      weightPct: (bucketMap[bucket].value / nav) * 100,
      instrumentCount: bucketMap[bucket].count,
    }),
  );

  const cashFlowForecast: CashFlowForecastBucket[] = horizons.map((horizonDays) => ({
    horizonDays,
    projectedCoupons: forecastMap[horizonDays].coupons,
    projectedPrincipal: forecastMap[horizonDays].principal,
    totalInflow: forecastMap[horizonDays].coupons + forecastMap[horizonDays].principal,
  }));

  return {
    clientId: valuation.clientId,
    totalNav: valuation.totalNav,
    cashBalance: valuation.cashBalance,
    availableCash: valuation.availableCash,
    reservedCash: valuation.reservedCash,
    cashPct: valuation.cashAllocationPct,
    highLiquidityAssetsValue: highLiq,
    mediumLiquidityAssetsValue: medLiq,
    lowLiquidityAssetsValue: lowLiq,
    portfolioLiquidityScore: valuation.portfolioLiquidityScore,
    liquidityCoverageRatio,
    maturityLadder,
    cashFlowForecast,
  };
}
