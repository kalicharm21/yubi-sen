import type { DayCountConvention } from '../../shared/constants/financial.ts';
import { addMonthsUTC, dayCountFraction, diffDaysUTC, parseIsoDateUTC } from '../../server/shared/dates.ts';
import { ValidationError } from '../../server/shared/errors.ts';

export interface BondSpec {
  instrumentId: string;
  faceValue: number;
  couponRate: number; // annual decimal, e.g. 0.075 for 7.5%
  couponFrequency: 0 | 1 | 2 | 4 | 12;
  issueDate: string; // YYYY-MM-DD
  maturityDate: string; // YYYY-MM-DD
  paymentConvention: DayCountConvention;
}

export interface CouponCashFlow {
  periodIndex: number;
  paymentDate: string;
  accrualStartDate: string;
  accrualEndDate: string;
  couponAmount: number;
  principalAmount: number;
  totalCashFlow: number;
  yearFractionFromSettlement: number;
  isStubPeriod: boolean;
}

export interface BondPricingOutput {
  instrumentId: string;
  settlementDate: string;
  isMatured: boolean;
  cleanPrice: number;
  dirtyPrice: number;
  accruedInterest: number;
  yieldToMaturity: number;
  macaulayDuration: number;
  modifiedDuration: number;
  convexity: number;
  dv01: number;
  presentValue: number;
  remainingCashFlows: CouponCashFlow[];
}

export function validateBondSpec(spec: BondSpec, settlementDate: string): void {
  if (!Number.isFinite(spec.faceValue) || spec.faceValue <= 0) {
    throw new ValidationError(`Invalid faceValue for ${spec.instrumentId}: ${spec.faceValue}`);
  }
  if (!Number.isFinite(spec.couponRate) || spec.couponRate < 0 || spec.couponRate > 1.0) {
    throw new ValidationError(`Invalid couponRate for ${spec.instrumentId}: ${spec.couponRate}`);
  }
  if (![0, 1, 2, 4, 12].includes(spec.couponFrequency)) {
    throw new ValidationError(`Invalid couponFrequency for ${spec.instrumentId}: ${spec.couponFrequency}`);
  }
  if (spec.couponFrequency === 0 && spec.couponRate > 0) {
    throw new ValidationError(`Zero-coupon bond ${spec.instrumentId} cannot have positive couponRate`);
  }
  parseIsoDateUTC(spec.issueDate);
  parseIsoDateUTC(spec.maturityDate);
  parseIsoDateUTC(settlementDate);

  if (diffDaysUTC(spec.issueDate, spec.maturityDate) <= 0) {
    throw new ValidationError(`maturityDate (${spec.maturityDate}) must be strictly after issueDate (${spec.issueDate})`);
  }
  if (diffDaysUTC(spec.issueDate, settlementDate) < 0) {
    throw new ValidationError(`settlementDate (${settlementDate}) cannot precede issueDate (${spec.issueDate})`);
  }
}

interface StaticCouponPeriod {
  periodIndex: number;
  paymentDate: string;
  accrualStartDate: string;
  accrualEndDate: string;
  couponAmount: number;
  principalAmount: number;
  totalCashFlow: number;
  isStubPeriod: boolean;
  fullPeriodFraction: number;
}

const STATIC_SCHEDULE_CACHE_MAX = 5_000;
const staticScheduleCache = new Map<string, StaticCouponPeriod[]>();

function getStaticCouponPeriods(spec: BondSpec): StaticCouponPeriod[] {
  const key = `${spec.faceValue}|${spec.couponRate}|${spec.couponFrequency}|${spec.issueDate}|${spec.maturityDate}|${spec.paymentConvention}`;
  const cached = staticScheduleCache.get(key);
  if (cached) {
    return cached;
  }

  let periods: StaticCouponPeriod[];
  if (spec.couponFrequency === 0) {
    periods = [
      {
        periodIndex: 1,
        paymentDate: spec.maturityDate,
        accrualStartDate: spec.issueDate,
        accrualEndDate: spec.maturityDate,
        couponAmount: 0,
        principalAmount: spec.faceValue,
        totalCashFlow: spec.faceValue,
        isStubPeriod: false,
        fullPeriodFraction: dayCountFraction(spec.issueDate, spec.maturityDate, spec.paymentConvention),
      },
    ];
  } else {
    const monthsStep = 12 / spec.couponFrequency;
    const dates: string[] = [spec.maturityDate];
    let cursor = spec.maturityDate;
    let guard = 0;

    while (diffDaysUTC(spec.issueDate, cursor) > 0 && guard < 1200) {
      guard++;
      const prev = addMonthsUTC(cursor, -monthsStep);
      if (diffDaysUTC(spec.issueDate, prev) <= 0) {
        dates.push(spec.issueDate);
        break;
      }
      dates.push(prev);
      cursor = prev;
    }

    dates.reverse(); // ascending: [issueDate, cp1, cp2, ..., maturityDate]
    const regularPeriodYears = 1 / spec.couponFrequency;
    const expectedNominalDays = Math.round(365.25 / spec.couponFrequency);
    periods = [];

    for (let i = 1; i < dates.length; i++) {
      const start = dates[i - 1];
      const end = dates[i];
      const isLast = i === dates.length - 1;
      const periodDays = diffDaysUTC(start, end);
      const isStub = Math.abs(periodDays - expectedNominalDays) > 7;

      const accrualFactor = isStub
        ? dayCountFraction(start, end, spec.paymentConvention)
        : regularPeriodYears;

      const couponAmount = spec.faceValue * spec.couponRate * accrualFactor;
      const principalAmount = isLast ? spec.faceValue : 0;

      periods.push({
        periodIndex: i,
        paymentDate: end,
        accrualStartDate: start,
        accrualEndDate: end,
        couponAmount,
        principalAmount,
        totalCashFlow: couponAmount + principalAmount,
        isStubPeriod: isStub,
        fullPeriodFraction: dayCountFraction(start, end, spec.paymentConvention),
      });
    }
  }

  if (staticScheduleCache.size >= STATIC_SCHEDULE_CACHE_MAX) {
    const firstKey = staticScheduleCache.keys().next().value;
    if (firstKey !== undefined) {
      staticScheduleCache.delete(firstKey);
    }
  }
  staticScheduleCache.set(key, periods);
  return periods;
}

/**
 * Generates backward-aligned coupon schedule from maturityDate back to issueDate
 * so irregular first stub periods are accurately represented.
 */
export function generateCouponSchedule(spec: BondSpec, settlementDate: string): CouponCashFlow[] {
  validateBondSpec(spec, settlementDate);

  const isMatured = diffDaysUTC(settlementDate, spec.maturityDate) <= 0;
  if (isMatured) {
    return [];
  }

  const periods = getStaticCouponPeriods(spec);
  if (spec.couponFrequency === 0) {
    const p = periods[0];
    return [
      {
        periodIndex: p.periodIndex,
        paymentDate: p.paymentDate,
        accrualStartDate: p.accrualStartDate,
        accrualEndDate: p.accrualEndDate,
        couponAmount: p.couponAmount,
        principalAmount: p.principalAmount,
        totalCashFlow: p.totalCashFlow,
        yearFractionFromSettlement: dayCountFraction(settlementDate, p.paymentDate, spec.paymentConvention),
        isStubPeriod: p.isStubPeriod,
      },
    ];
  }

  const flows: CouponCashFlow[] = [];
  for (const p of periods) {
    if (diffDaysUTC(settlementDate, p.accrualEndDate) > 0) {
      flows.push({
        periodIndex: p.periodIndex,
        paymentDate: p.paymentDate,
        accrualStartDate: p.accrualStartDate,
        accrualEndDate: p.accrualEndDate,
        couponAmount: p.couponAmount,
        principalAmount: p.principalAmount,
        totalCashFlow: p.totalCashFlow,
        yearFractionFromSettlement: dayCountFraction(settlementDate, p.accrualEndDate, spec.paymentConvention),
        isStubPeriod: p.isStubPeriod,
      });
    }
  }

  return flows;
}

/**
 * Computes accrued interest as of settlementDate using explicit day-count convention.
 */
export function calculateAccruedInterest(spec: BondSpec, settlementDate: string): number {
  validateBondSpec(spec, settlementDate);
  if (spec.couponFrequency === 0 || spec.couponRate === 0) {
    return 0;
  }
  if (diffDaysUTC(settlementDate, spec.maturityDate) <= 0) {
    return 0;
  }

  const periods = getStaticCouponPeriods(spec);
  let currentPeriod: StaticCouponPeriod | undefined;
  for (const p of periods) {
    if (diffDaysUTC(settlementDate, p.accrualEndDate) > 0) {
      currentPeriod = p;
      break;
    }
  }

  if (!currentPeriod) {
    return 0;
  }

  if (diffDaysUTC(currentPeriod.accrualStartDate, settlementDate) <= 0) {
    return 0;
  }

  if (currentPeriod.fullPeriodFraction <= 0) {
    return 0;
  }

  const accruedFraction = dayCountFraction(
    currentPeriod.accrualStartDate,
    settlementDate,
    spec.paymentConvention,
  );

  const ratio = Math.min(1, Math.max(0, accruedFraction / currentPeriod.fullPeriodFraction));
  return currentPeriod.couponAmount * ratio;
}

/**
 * Computes Present Value (Dirty Price) of all future cash flows given annualized YTM.
 */
export function calculatePresentValueFromYield(
  spec: BondSpec,
  settlementDate: string,
  yieldToMaturity: number,
): number {
  validateBondSpec(spec, settlementDate);
  if (!Number.isFinite(yieldToMaturity) || yieldToMaturity <= -0.99) {
    throw new ValidationError(`Invalid yieldToMaturity: ${yieldToMaturity}`);
  }

  if (diffDaysUTC(settlementDate, spec.maturityDate) <= 0) {
    return spec.faceValue;
  }

  const flows = generateCouponSchedule(spec, settlementDate);
  const compFreq = spec.couponFrequency === 0 ? 2 : spec.couponFrequency;

  let pv = 0;
  for (const cf of flows) {
    const t = cf.yearFractionFromSettlement;
    const discountFactor = Math.pow(1 + yieldToMaturity / compFreq, -compFreq * t);
    pv += cf.totalCashFlow * discountFactor;
  }
  return pv;
}

/**
 * Numerical root-finding for Yield to Maturity given Dirty Price (or Clean Price).
 * Uses safeguarded Newton-Raphson with bisection fallback on [-0.50, 2.00].
 */
export function solveYieldToMaturity(
  spec: BondSpec,
  settlementDate: string,
  targetPrice: number,
  priceType: 'CLEAN' | 'DIRTY' = 'CLEAN',
): number {
  validateBondSpec(spec, settlementDate);
  if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
    throw new ValidationError(`Invalid targetPrice: ${targetPrice}`);
  }

  if (diffDaysUTC(settlementDate, spec.maturityDate) <= 0) {
    return 0;
  }

  const accrued = calculateAccruedInterest(spec, settlementDate);
  const targetDirty = priceType === 'CLEAN' ? targetPrice + accrued : targetPrice;
  if (targetDirty <= 0) {
    throw new ValidationError(`Target dirty price must be positive, got ${targetDirty}`);
  }

  const flows = generateCouponSchedule(spec, settlementDate);
  const compFreq = spec.couponFrequency === 0 ? 2 : spec.couponFrequency;

  const f = (y: number): number => {
    let pv = 0;
    for (const cf of flows) {
      pv += cf.totalCashFlow * Math.pow(1 + y / compFreq, -compFreq * cf.yearFractionFromSettlement);
    }
    return pv - targetDirty;
  };

  const df = (y: number): number => {
    let deriv = 0;
    for (const cf of flows) {
      const t = cf.yearFractionFromSettlement;
      deriv +=
        -t * cf.totalCashFlow * Math.pow(1 + y / compFreq, -compFreq * t - 1);
    }
    return deriv;
  };

  let lo = -0.5;
  let hi = 2.0;
  let fLo = f(lo);
  let fHi = f(hi);

  // Expand upper bound if price is extremely distressed
  let expandCount = 0;
  while (fLo * fHi > 0 && expandCount < 10) {
    hi *= 2;
    fHi = f(hi);
    expandCount++;
  }

  let y = Math.max(0.005, spec.couponRate > 0 ? spec.couponRate : 0.06);
  if (y <= lo || y >= hi) {
    y = 0.06;
  }

  const tol = 1e-10;
  for (let iter = 0; iter < 100; iter++) {
    const val = f(y);
    if (Math.abs(val) < tol) {
      return y;
    }

    if (fLo * val <= 0) {
      hi = y;
      fHi = val;
    } else {
      lo = y;
      fLo = val;
    }

    const deriv = df(y);
    let nextY = Math.abs(deriv) > 1e-12 ? y - val / deriv : (lo + hi) / 2;

    if (!Number.isFinite(nextY) || nextY <= lo || nextY >= hi) {
      nextY = (lo + hi) / 2;
    }

    if (Math.abs(nextY - y) < tol) {
      return nextY;
    }
    y = nextY;
  }

  return (lo + hi) / 2;
}

/**
 * Full deterministic bond valuation & sensitivity calculation from Yield to Maturity.
 */
export function priceBondFromYield(
  spec: BondSpec,
  settlementDate: string,
  yieldToMaturity: number,
): BondPricingOutput {
  validateBondSpec(spec, settlementDate);
  if (!Number.isFinite(yieldToMaturity) || yieldToMaturity <= -0.99) {
    throw new ValidationError(`Invalid yieldToMaturity: ${yieldToMaturity}`);
  }

  const isMatured = diffDaysUTC(settlementDate, spec.maturityDate) <= 0;
  if (isMatured) {
    return {
      instrumentId: spec.instrumentId,
      settlementDate,
      isMatured: true,
      cleanPrice: spec.faceValue,
      dirtyPrice: spec.faceValue,
      accruedInterest: 0,
      yieldToMaturity: 0,
      macaulayDuration: 0,
      modifiedDuration: 0,
      convexity: 0,
      dv01: 0,
      presentValue: spec.faceValue,
      remainingCashFlows: [],
    };
  }

  const flows = generateCouponSchedule(spec, settlementDate);
  const accrued = calculateAccruedInterest(spec, settlementDate);
  const compFreq = spec.couponFrequency === 0 ? 2 : spec.couponFrequency;

  let dirtyPrice = 0;
  let weightedTime = 0;
  let convexitySum = 0;

  for (const cf of flows) {
    const t = cf.yearFractionFromSettlement;
    const base = 1 + yieldToMaturity / compFreq;
    const pv = cf.totalCashFlow * Math.pow(base, -compFreq * t);
    dirtyPrice += pv;
    weightedTime += t * pv;
    convexitySum += pv * t * (t + 1 / compFreq) / (base * base);
  }

  const cleanPrice = Math.max(0.01, dirtyPrice - accrued);
  const macaulayDuration = dirtyPrice > 0 ? weightedTime / dirtyPrice : 0;
  const modifiedDuration = macaulayDuration / (1 + yieldToMaturity / compFreq);
  const convexity = dirtyPrice > 0 ? convexitySum / dirtyPrice : 0;
  const dv01 = modifiedDuration * dirtyPrice * 0.0001;

  return {
    instrumentId: spec.instrumentId,
    settlementDate,
    isMatured: false,
    cleanPrice,
    dirtyPrice,
    accruedInterest: accrued,
    yieldToMaturity,
    macaulayDuration,
    modifiedDuration,
    convexity,
    dv01,
    presentValue: dirtyPrice,
    remainingCashFlows: flows,
  };
}

/**
 * Full bond metrics from Clean Market Price.
 */
export function priceBondFromMarketPrice(
  spec: BondSpec,
  settlementDate: string,
  cleanPrice: number,
): BondPricingOutput {
  if (!Number.isFinite(cleanPrice) || cleanPrice <= 0) {
    throw new ValidationError(`Invalid cleanPrice for ${spec.instrumentId}: ${cleanPrice}`);
  }
  const ytm = solveYieldToMaturity(spec, settlementDate, cleanPrice, 'CLEAN');
  const out = priceBondFromYield(spec, settlementDate, ytm);
  return {
    ...out,
    cleanPrice,
    dirtyPrice: cleanPrice + out.accruedInterest,
  };
}

/**
 * Calculates deterministic price impact of a parallel yield shift (deltaYield in decimal, e.g., +0.01 = +100bps)
 * using full repricing (exact) as well as duration-convexity approximation comparison.
 */
export function computeInterestRateSensitivity(
  spec: BondSpec,
  settlementDate: string,
  baseYtm: number,
  yieldShift: number,
): {
  baseDirtyPrice: number;
  shockedDirtyPrice: number;
  exactPnlPct: number;
  durationApproxPnlPct: number;
} {
  const base = priceBondFromYield(spec, settlementDate, baseYtm);
  const shocked = priceBondFromYield(spec, settlementDate, Math.max(-0.5, baseYtm + yieldShift));
  const exactPnlPct = base.dirtyPrice > 0 ? (shocked.dirtyPrice - base.dirtyPrice) / base.dirtyPrice : 0;
  const durationApproxPnlPct =
    -base.modifiedDuration * yieldShift + 0.5 * base.convexity * yieldShift * yieldShift;

  return {
    baseDirtyPrice: base.dirtyPrice,
    shockedDirtyPrice: shocked.dirtyPrice,
    exactPnlPct,
    durationApproxPnlPct,
  };
}

/**
 * Processes maturity redemption cash flow for a holding quantity.
 */
export function computeMaturityProceeds(
  spec: BondSpec,
  quantity: number,
  settlementDate: string,
): {
  matured: boolean;
  principalProceeds: number;
  finalCouponProceeds: number;
  totalProceeds: number;
} {
  validateBondSpec(spec, settlementDate);
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw new ValidationError(`Invalid quantity: ${quantity}`);
  }
  const matured = diffDaysUTC(settlementDate, spec.maturityDate) <= 0;
  if (!matured) {
    return {
      matured: false,
      principalProceeds: 0,
      finalCouponProceeds: 0,
      totalProceeds: 0,
    };
  }
  const finalCouponPerUnit =
    spec.couponFrequency === 0
      ? 0
      : spec.faceValue * (spec.couponRate / spec.couponFrequency);
  const principalProceeds = spec.faceValue * quantity;
  const finalCouponProceeds = finalCouponPerUnit * quantity;
  return {
    matured: true,
    principalProceeds,
    finalCouponProceeds,
    totalProceeds: principalProceeds + finalCouponProceeds,
  };
}
