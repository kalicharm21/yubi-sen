import { describe, expect, it } from 'vitest';
import {
  calculateAccruedInterest,
  calculatePresentValueFromYield,
  computeInterestRateSensitivity,
  computeMaturityProceeds,
  generateCouponSchedule,
  priceBondFromMarketPrice,
  priceBondFromYield,
  solveYieldToMaturity,
  type BondSpec,
} from '../../src/engines/bond-pricing/bond-pricing-engine.ts';
import { evaluatePortfolioValuation } from '../../src/engines/portfolio-valuation/portfolio-valuation-engine.ts';
import { dayCountFraction, diffDaysUTC } from '../../src/server/shared/dates.ts';
import { ValidationError } from '../../src/server/shared/errors.ts';
import type { CashAccount, Holding, Instrument, Portfolio } from '../../src/shared/types/domain.ts';

const SEMI_BOND: BondSpec = {
  instrumentId: 'TEST-SEMI-10Y',
  faceValue: 1000,
  couponRate: 0.08,
  couponFrequency: 2,
  issueDate: '2024-01-15',
  maturityDate: '2034-01-15',
  paymentConvention: 'ACT/365',
};

const ZERO_COUPON: BondSpec = {
  instrumentId: 'TEST-ZERO-1Y',
  faceValue: 1000,
  couponRate: 0,
  couponFrequency: 0,
  issueDate: '2026-01-01',
  maturityDate: '2027-01-01',
  paymentConvention: 'ACT/365',
};

describe('Bond Pricing & Cash Flow Engine', () => {
  it('generates backward-aligned coupon schedules including irregular stub periods', () => {
    const stubSpec: BondSpec = {
      instrumentId: 'TEST-STUB',
      faceValue: 1000,
      couponRate: 0.08,
      couponFrequency: 2,
      issueDate: '2025-11-01', // ~2.5 months before 2026-01-15
      maturityDate: '2028-01-15',
      paymentConvention: 'ACT/365',
    };
    const flows = generateCouponSchedule(stubSpec, '2025-12-01');
    expect(flows.length).toBe(5);
    expect(flows[0].paymentDate).toBe('2026-01-15');
    expect(flows[0].isStubPeriod).toBe(true);
    expect(flows[0].couponAmount).toBeLessThan(40);
    expect(flows[1].isStubPeriod).toBe(false);
    expect(flows[1].couponAmount).toBeCloseTo(40, 6);
    expect(flows[flows.length - 1].principalAmount).toBe(1000);
  });

  it('computes accrued interest across ACT/365, ACT/360, and 30/360 conventions', () => {
    const onCouponDate = calculateAccruedInterest(SEMI_BOND, '2026-01-15');
    expect(onCouponDate).toBeCloseTo(0, 6);

    const midPeriod = calculateAccruedInterest(SEMI_BOND, '2026-04-15');
    expect(midPeriod).toBeGreaterThan(19);
    expect(midPeriod).toBeLessThan(21);

    const fAct365 = dayCountFraction('2026-01-01', '2026-07-01', 'ACT/365');
    const fAct360 = dayCountFraction('2026-01-01', '2026-07-01', 'ACT/360');
    const f30360 = dayCountFraction('2026-01-01', '2026-07-01', '30/360');
    expect(diffDaysUTC('2026-01-01', '2026-07-01')).toBe(181);
    expect(fAct365).toBeCloseTo(181 / 365, 8);
    expect(fAct360).toBeCloseTo(181 / 360, 8);
    expect(f30360).toBeCloseTo(180 / 360, 8);
  });

  it('prices par bond near face value on coupon date and handles YTM round-trip', () => {
    const priced = priceBondFromYield(SEMI_BOND, '2026-01-15', 0.08);
    expect(priced.accruedInterest).toBeCloseTo(0, 6);
    expect(priced.cleanPrice).toBeCloseTo(1000, 0);
    expect(priced.dirtyPrice).toBeCloseTo(priced.cleanPrice, 6);
    expect(priced.modifiedDuration).toBeGreaterThan(5);
    expect(priced.convexity).toBeGreaterThan(20);
    expect(priced.dv01).toBeGreaterThan(0);

    const solvedYtm = solveYieldToMaturity(SEMI_BOND, '2026-03-10', priced.cleanPrice, 'CLEAN');
    const pricedAtDate = priceBondFromYield(SEMI_BOND, '2026-03-10', 0.08);
    const solvedExact = solveYieldToMaturity(SEMI_BOND, '2026-03-10', pricedAtDate.cleanPrice, 'CLEAN');
    expect(solvedExact).toBeCloseTo(0.08, 6);
    expect(solvedYtm).toBeGreaterThan(0.05);

    const fromMarket = priceBondFromMarketPrice(SEMI_BOND, '2026-03-10', pricedAtDate.cleanPrice);
    expect(fromMarket.yieldToMaturity).toBeCloseTo(0.08, 6);
    expect(fromMarket.dirtyPrice).toBeCloseTo(pricedAtDate.cleanPrice + fromMarket.accruedInterest, 6);
  });

  it('handles zero-coupon bonds, matured instruments, and interest-rate sensitivity', () => {
    const zeroFlows = generateCouponSchedule(ZERO_COUPON, '2026-04-01');
    expect(zeroFlows).toHaveLength(1);
    expect(zeroFlows[0].couponAmount).toBe(0);
    expect(calculateAccruedInterest(ZERO_COUPON, '2026-04-01')).toBe(0);

    const pv = calculatePresentValueFromYield(ZERO_COUPON, '2026-01-01', 0.07);
    expect(pv).toBeLessThan(1000);
    expect(pv).toBeGreaterThan(920);

    const sensUp = computeInterestRateSensitivity(SEMI_BOND, '2026-04-01', 0.075, 0.01);
    const sensDown = computeInterestRateSensitivity(SEMI_BOND, '2026-04-01', 0.075, -0.01);
    expect(sensUp.exactPnlPct).toBeLessThan(0);
    expect(sensDown.exactPnlPct).toBeGreaterThan(0);
    // Positive convexity: absolute gain on -100bps > absolute loss on +100bps
    expect(sensDown.exactPnlPct).toBeGreaterThan(Math.abs(sensUp.exactPnlPct));
    expect(Math.abs(sensUp.exactPnlPct - sensUp.durationApproxPnlPct)).toBeLessThan(0.002);

    const maturedPriced = priceBondFromYield(SEMI_BOND, '2034-01-15', 0.07);
    expect(maturedPriced.isMatured).toBe(true);
    expect(maturedPriced.cleanPrice).toBe(1000);
    expect(maturedPriced.remainingCashFlows).toHaveLength(0);

    const proceeds = computeMaturityProceeds(SEMI_BOND, 50, '2034-01-15');
    expect(proceeds.matured).toBe(true);
    expect(proceeds.principalProceeds).toBe(50000);
    expect(proceeds.finalCouponProceeds).toBe(2000);
    expect(proceeds.totalProceeds).toBe(52000);
  });

  it('rejects invalid bond inputs with ValidationError', () => {
    expect(() =>
      generateCouponSchedule({ ...SEMI_BOND, faceValue: -100 }, '2026-01-15'),
    ).toThrow(ValidationError);
    expect(() =>
      generateCouponSchedule({ ...ZERO_COUPON, couponRate: 0.05 }, '2026-02-01'),
    ).toThrow(ValidationError);
    expect(() =>
      generateCouponSchedule(SEMI_BOND, '2023-12-31'),
    ).toThrow(ValidationError);
    expect(() =>
      calculatePresentValueFromYield(SEMI_BOND, '2026-01-15', -1.5),
    ).toThrow(ValidationError);
  });

  it('produces identical portfolio valuation with and without precomputed accrued interest cache', () => {
    const inst: Instrument = {
      instrumentId: SEMI_BOND.instrumentId,
      isin: 'IN0000000001',
      issuerId: 'ISS-GOI',
      issuerName: 'Government of India',
      instrumentType: 'GSEC',
      sector: 'Sovereign',
      faceValue: SEMI_BOND.faceValue,
      couponRate: SEMI_BOND.couponRate,
      couponFrequency: SEMI_BOND.couponFrequency,
      issueDate: SEMI_BOND.issueDate,
      maturityDate: SEMI_BOND.maturityDate,
      marketPrice: 1020.5,
      yieldToMaturity: 0.076,
      creditRating: 'AAA',
      modifiedDuration: 5.8,
      macaulayDuration: 6.02,
      convexity: 42.1,
      liquidityScore: 98,
      availableSupply: 100000,
      status: 'ACTIVE',
      paymentConvention: SEMI_BOND.paymentConvention,
      currency: 'INR',
      updatedAt: '2026-04-15T00:00:00Z',
    };

    const portfolio: Portfolio = {
      portfolioId: 'PRT-1',
      clientId: 'CLT-1',
      stateVersion: 1,
      totalMarketValue: 1000000,
      investedValue: 510250,
      cashBalance: 489750,
      accruedInterestTotal: 0,
      unrealisedPnl: 0,
      realisedPnl: 0,
      couponIncomeTotal: 0,
      transactionCostsTotal: 0,
      portfolioDuration: 3,
      portfolioLiquidityScore: 98,
      navReturnPct: 0,
      maxDrawdownPct: 0,
      peakNav: 1000000,
      asOfDay: 104,
      updatedAt: '2026-04-15T00:00:00Z',
    };

    const cashAccount: CashAccount = {
      accountId: 'CSH-1',
      clientId: 'CLT-1',
      portfolioId: 'PRT-1',
      currency: 'INR',
      availableCash: 489750,
      reservedCash: 0,
      totalCash: 489750,
      updatedAt: '2026-04-15T00:00:00Z',
    };

    const holdings: Holding[] = [
      {
        holdingId: 'HLD-1',
        portfolioId: 'PRT-1',
        clientId: 'CLT-1',
        instrumentId: inst.instrumentId,
        quantity: 500,
        avgCostPrice: 1000,
        totalCostBasis: 500000,
        currentMarketPrice: 1020.5,
        marketValue: 510250,
        accruedInterest: 0,
        unrealisedPnl: 10250,
        updatedAt: '2026-04-15T00:00:00Z',
      },
    ];

    const instrumentsById = new Map([[inst.instrumentId, inst]]);
    const asOfDate = '2026-04-15';
    const precomputed = new Map([[inst.instrumentId, calculateAccruedInterest(SEMI_BOND, asOfDate)]]);

    const direct = evaluatePortfolioValuation({
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      initialCapital: 1000000,
      asOfDay: 104,
      asOfDate,
    });
    const cached = evaluatePortfolioValuation({
      portfolio,
      cashAccount,
      holdings,
      instrumentsById,
      initialCapital: 1000000,
      asOfDay: 104,
      asOfDate,
      precomputedAccruedByInst: precomputed,
    });

    expect(cached).toEqual(direct);
  });
});
