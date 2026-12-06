import {
  CREDIT_RATING_ANNUAL_VOL,
  CREDIT_RATING_RANK,
} from '../../shared/constants/financial.ts';
import type { Instrument, PortfolioSnapshot } from '../../shared/types/domain.ts';
import { computeInterestRateSensitivity, type BondSpec } from '../bond-pricing/bond-pricing-engine.ts';
import type { PortfolioValuationSnapshot } from '../portfolio-valuation/portfolio-valuation-engine.ts';

export interface RiskMetrics {
  clientId: string;
  portfolioId: string;
  totalNav: number;
  parametricAnnualVolPct: number;
  historicalAnnualVolPct: number;
  var95Daily: number;
  var99Daily: number;
  cvar95Daily: number;
  cvar99Daily: number;
  portfolioDuration: number;
  dv01Total: number;
  weightedCreditRank: number;
  subInvestmentGradePct: number;
  maxIssuerConcentrationPct: number;
  maxSectorConcentrationPct: number;
  issuerHhi: number;
  maxDrawdownPct: number;
}

export type StressScenarioType =
  | 'RATE_HIKE_100BPS'
  | 'RATE_HIKE_200BPS'
  | 'RATE_CUT_100BPS'
  | 'ISSUER_DOWNGRADE'
  | 'CREDIT_SPREAD_WIDENING'
  | 'LIQUIDITY_DETERIORATION'
  | 'MARKET_PRICE_SHOCK'
  | 'CLIENT_WITHDRAWAL_15PCT';

export interface StressScenarioImpact {
  scenarioType: StressScenarioType;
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
}

export function computePortfolioRiskMetrics(
  valuation: PortfolioValuationSnapshot,
  snapshots: PortfolioSnapshot[],
): RiskMetrics {
  const holdings = valuation.holdings;
  const nav = valuation.totalNav > 0 ? valuation.totalNav : 1;

  // Parametric covariance-based portfolio variance
  let variance = 0;
  let dv01Total = 0;
  let weightedCreditRank = 0;
  let subInvestmentGradePct = 0;

  const vols = holdings.map((h) => {
    const creditVol = CREDIT_RATING_ANNUAL_VOL[h.creditRating];
    const rateVol = h.modifiedDuration * 0.0085;
    return Math.sqrt(creditVol * creditVol + rateVol * rateVol);
  });

  for (let i = 0; i < holdings.length; i++) {
    const wi = (holdings[i].marketValue + holdings[i].accruedInterestTotal) / nav;
    dv01Total += holdings[i].modifiedDuration * holdings[i].marketValue * 0.0001;
    const rank = CREDIT_RATING_RANK[holdings[i].creditRating];
    weightedCreditRank += wi * rank;
    if (rank > CREDIT_RATING_RANK['BBB-']) {
      subInvestmentGradePct += wi * 100;
    }

    for (let j = 0; j < holdings.length; j++) {
      const wj = (holdings[j].marketValue + holdings[j].accruedInterestTotal) / nav;
      const corr =
        i === j
          ? 1.0
          : Math.min(
              0.85,
              (holdings[i].sector === holdings[j].sector ? 0.25 : 0) +
                (0.45 * Math.min(holdings[i].modifiedDuration, holdings[j].modifiedDuration)) /
                  Math.max(1, Math.max(holdings[i].modifiedDuration, holdings[j].modifiedDuration)),
            );
      variance += wi * wj * vols[i] * vols[j] * corr;
    }
  }

  const parametricAnnualVol = Math.sqrt(Math.max(0, variance));
  const dailyVol = parametricAnnualVol / Math.sqrt(252);

  // Historical volatility from snapshots if >= 5 observations exist
  let historicalAnnualVol = parametricAnnualVol;
  let maxDrawdownPct = valuation.maxDrawdownPct;
  if (snapshots.length >= 5) {
    const sorted = [...snapshots].sort((a, b) => a.simDay - b.simDay);
    const returns: number[] = [];
    let peak = sorted[0].nav;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].nav > peak) peak = sorted[i].nav;
      if (peak > 0) {
        const dd = ((peak - sorted[i].nav) / peak) * 100;
        if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (i > 0 && sorted[i - 1].nav > 0) {
        returns.push((sorted[i].nav - sorted[i - 1].nav) / sorted[i - 1].nav);
      }
    }
    if (returns.length >= 2) {
      const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
      const sampleVar =
        returns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / (returns.length - 1);
      historicalAnnualVol = Math.sqrt(Math.max(0, sampleVar) * 252);
    }
  }

  // Normal parametric VaR & CVaR (1-day)
  // z_0.95 = 1.64485, phi(z_0.95)/0.05 = 2.0627
  // z_0.99 = 2.32635, phi(z_0.99)/0.01 = 2.6652
  const var95Daily = nav * dailyVol * 1.64485;
  const var99Daily = nav * dailyVol * 2.32635;
  const cvar95Daily = nav * dailyVol * 2.0627;
  const cvar99Daily = nav * dailyVol * 2.6652;

  const issuerWeights = Object.values(valuation.issuerExposure);
  const sectorWeights = Object.values(valuation.sectorExposure);
  const maxIssuerConcentrationPct =
    issuerWeights.length > 0 ? Math.max(...issuerWeights) * 100 : 0;
  const maxSectorConcentrationPct =
    sectorWeights.length > 0 ? Math.max(...sectorWeights) * 100 : 0;
  const issuerHhi = issuerWeights.reduce((acc, w) => acc + w * w * 10000, 0);

  return {
    clientId: valuation.clientId,
    portfolioId: valuation.portfolioId,
    totalNav: valuation.totalNav,
    parametricAnnualVolPct: parametricAnnualVol * 100,
    historicalAnnualVolPct: historicalAnnualVol * 100,
    var95Daily,
    var99Daily,
    cvar95Daily,
    cvar99Daily,
    portfolioDuration: valuation.portfolioDuration,
    dv01Total,
    weightedCreditRank,
    subInvestmentGradePct,
    maxIssuerConcentrationPct,
    maxSectorConcentrationPct,
    issuerHhi,
    maxDrawdownPct,
  };
}

/**
 * Deterministic shock scenario evaluator producing traceable per-holding impact.
 */
export function runStressScenario(params: {
  scenarioType: StressScenarioType;
  valuation: PortfolioValuationSnapshot;
  instrumentsById: Map<string, Instrument>;
  asOfDate: string;
  targetIssuerId?: string;
  clientName?: string;
}): StressScenarioImpact {
  const { scenarioType, valuation, instrumentsById, asOfDate, targetIssuerId, clientName } = params;
  const baseNav = valuation.totalNav;
  let pnlImpact = 0;
  let postStressCash = valuation.cashBalance;
  let traceDetails = '';

  if (
    scenarioType === 'RATE_HIKE_100BPS' ||
    scenarioType === 'RATE_HIKE_200BPS' ||
    scenarioType === 'RATE_CUT_100BPS'
  ) {
    const shift =
      scenarioType === 'RATE_HIKE_100BPS'
        ? 0.01
        : scenarioType === 'RATE_HIKE_200BPS'
          ? 0.02
          : -0.01;
    let totalHoldingDelta = 0;
    for (const h of valuation.holdings) {
      const inst = instrumentsById.get(h.instrumentId);
      if (!inst || inst.status === 'MATURED') continue;
      const spec: BondSpec = {
        instrumentId: inst.instrumentId,
        faceValue: inst.faceValue,
        couponRate: inst.couponRate,
        couponFrequency: inst.couponFrequency,
        issueDate: inst.issueDate,
        maturityDate: inst.maturityDate,
        paymentConvention: inst.paymentConvention,
      };
      const sens = computeInterestRateSensitivity(spec, asOfDate, inst.yieldToMaturity, shift);
      totalHoldingDelta += h.quantity * (sens.shockedDirtyPrice - sens.baseDirtyPrice);
    }
    pnlImpact = totalHoldingDelta;
    traceDetails = `Full bond repricing under parallel curve shift of ${(shift * 10000).toFixed(0)} bps across ${valuation.holdings.length} holdings.`;
  } else if (scenarioType === 'ISSUER_DOWNGRADE') {
    // Two-notch downgrade on target issuer or largest non-sovereign issuer (+175bps spread shock)
    let chosenIssuer = targetIssuerId;
    if (!chosenIssuer) {
      const nonSov = valuation.holdings.filter((h) => h.sector !== 'Sovereign');
      if (nonSov.length > 0) {
        chosenIssuer = nonSov.sort((a, b) => b.marketValue - a.marketValue)[0].issuerId;
      }
    }
    let delta = 0;
    let affectedCount = 0;
    for (const h of valuation.holdings) {
      if (h.issuerId === chosenIssuer) {
        const inst = instrumentsById.get(h.instrumentId);
        if (!inst || inst.status === 'MATURED') continue;
        affectedCount++;
        const spec: BondSpec = {
          instrumentId: inst.instrumentId,
          faceValue: inst.faceValue,
          couponRate: inst.couponRate,
          couponFrequency: inst.couponFrequency,
          issueDate: inst.issueDate,
          maturityDate: inst.maturityDate,
          paymentConvention: inst.paymentConvention,
        };
        const sens = computeInterestRateSensitivity(spec, asOfDate, inst.yieldToMaturity, 0.0175);
        delta += h.quantity * (sens.shockedDirtyPrice - sens.baseDirtyPrice);
      }
    }
    pnlImpact = delta;
    traceDetails = chosenIssuer
      ? `Two-notch downgrade (+175 bps spread widening) on issuer ${chosenIssuer} affecting ${affectedCount} position(s).`
      : 'No non-sovereign issuer exposure held.';
  } else if (scenarioType === 'CREDIT_SPREAD_WIDENING') {
    // Rating-tiered spread shock: AAA +25bps, AA +65bps, A +120bps, BBB +200bps
    let delta = 0;
    for (const h of valuation.holdings) {
      const inst = instrumentsById.get(h.instrumentId);
      if (!inst || inst.status === 'MATURED') continue;
      const rank = CREDIT_RATING_RANK[inst.creditRating];
      const spreadShock = rank === 1 ? 0.0025 : rank <= 4 ? 0.0065 : rank <= 7 ? 0.012 : 0.02;
      const spec: BondSpec = {
        instrumentId: inst.instrumentId,
        faceValue: inst.faceValue,
        couponRate: inst.couponRate,
        couponFrequency: inst.couponFrequency,
        issueDate: inst.issueDate,
        maturityDate: inst.maturityDate,
        paymentConvention: inst.paymentConvention,
      };
      const sens = computeInterestRateSensitivity(spec, asOfDate, inst.yieldToMaturity, spreadShock);
      delta += h.quantity * (sens.shockedDirtyPrice - sens.baseDirtyPrice);
    }
    pnlImpact = delta;
    traceDetails = 'Tiered credit spread widening (+25 bps AAA, +65 bps AA, +120 bps A, +200 bps BBB).';
  } else if (scenarioType === 'LIQUIDITY_DETERIORATION') {
    // Illiquidity haircut: 0.5% on high-liquidity (>=80), 2.5% on medium (50-79), 6.0% on low (<50)
    let delta = 0;
    for (const h of valuation.holdings) {
      const haircut = h.liquidityScore >= 80 ? 0.005 : h.liquidityScore >= 50 ? 0.025 : 0.06;
      delta -= h.marketValue * haircut;
    }
    pnlImpact = delta;
    traceDetails = 'Bid-ask liquidity haircut applied across holdings by liquidity tier (0.5% / 2.5% / 6.0%).';
  } else if (scenarioType === 'MARKET_PRICE_SHOCK') {
    // Uniform -4.5% fixed-income market valuation dislocation
    pnlImpact = -valuation.investedValue * 0.045;
    traceDetails = 'Severe fixed-income market dislocation (-4.50% uniform mark-to-market shock on invested assets).';
  } else if (scenarioType === 'CLIENT_WITHDRAWAL_15PCT') {
    const withdrawal = baseNav * 0.15;
    const cashShortfall = Math.max(0, withdrawal - valuation.cashBalance);
    // Forced liquidation cost of 1.5% on any shortfall sold from holdings
    const liquidationSlippage = cashShortfall * 0.015;
    pnlImpact = -liquidationSlippage;
    postStressCash = Math.max(0, valuation.cashBalance - withdrawal);
    traceDetails = `15% client redemption (${withdrawal.toFixed(0)} INR). Cash shortfall ${cashShortfall.toFixed(
      0,
    )} INR incurs 1.5% forced liquidation cost.`;
  }

  const stressedNav = Math.max(0, baseNav + pnlImpact - (scenarioType === 'CLIENT_WITHDRAWAL_15PCT' ? baseNav * 0.15 : 0));
  const pnlImpactPct = baseNav > 0 ? (pnlImpact / baseNav) * 100 : 0;

  // Compute post-stress liquidity coverage ratio (Cash + 50% of >=70 liquidity bonds vs 10% outflow buffer)
  const liquidHoldingsValue = valuation.holdings
    .filter((h) => h.liquidityScore >= 70)
    .reduce((acc, h) => acc + h.marketValue * (scenarioType === 'LIQUIDITY_DETERIORATION' ? 0.65 : 0.9), 0);
  const stressBufferNeed = Math.max(1, baseNav * 0.1);
  const liquidityCoveragePostStress = (postStressCash + liquidHoldingsValue) / stressBufferNeed;

  const labels: Record<StressScenarioType, string> = {
    RATE_HIKE_100BPS: 'Parallel Rate Hike (+100 bps)',
    RATE_HIKE_200BPS: 'Severe Rate Hike (+200 bps)',
    RATE_CUT_100BPS: 'Parallel Rate Cut (-100 bps)',
    ISSUER_DOWNGRADE: 'Single-Issuer 2-Notch Downgrade',
    CREDIT_SPREAD_WIDENING: 'Tiered Credit Spread Widening',
    LIQUIDITY_DETERIORATION: 'Market Liquidity Deterioration',
    MARKET_PRICE_SHOCK: 'Market Price Shock (-4.5%)',
    CLIENT_WITHDRAWAL_15PCT: 'Client Redemption Shock (15% NAV)',
  };

  return {
    scenarioType,
    label: labels[scenarioType],
    clientId: valuation.clientId,
    clientName,
    baseNav,
    stressedNav,
    pnlImpact,
    pnlImpactPct,
    postStressCashBalance: postStressCash,
    liquidityCoveragePostStress,
    traceDetails,
  };
}
