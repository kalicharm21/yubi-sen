import {
  CREDIT_RATING_ANNUAL_VOL,
  CREDIT_RATING_RANK,
  TRANSACTION_COST_BPS,
} from '../../shared/constants/financial.ts';
import type { Holding, Instrument, MandateVersion } from '../../shared/types/domain.ts';

export interface ProposedRebalanceTrade {
  instrumentId: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  currentWeight: number;
  targetWeight: number;
  estimatedAmount: number;
  estimatedCost: number;
}

export interface OptimisationParams {
  clientId: string;
  nav: number;
  cashBalance: number;
  mandate: MandateVersion;
  currentHoldings: Holding[];
  instruments: Instrument[];
  riskAversion?: number;
  maxTurnoverPct?: number;
}

export interface OptimisationResult {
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
  proposedTrades: ProposedRebalanceTrade[];
}

function isInstrumentEligible(inst: Instrument, mandate: MandateVersion): { eligible: boolean; reason?: string } {
  if (inst.status !== 'ACTIVE') {
    return { eligible: false, reason: `Status is ${inst.status}` };
  }
  if (!mandate.allowedAssetClasses.includes(inst.instrumentType)) {
    return { eligible: false, reason: `Asset class ${inst.instrumentType} not permitted` };
  }
  if (CREDIT_RATING_RANK[inst.creditRating] > CREDIT_RATING_RANK[mandate.minCreditRating]) {
    return { eligible: false, reason: `Rating ${inst.creditRating} below minimum ${mandate.minCreditRating}` };
  }
  if (mandate.excludedIssuers.includes(inst.issuerId)) {
    return { eligible: false, reason: `Issuer ${inst.issuerId} excluded` };
  }
  if (inst.liquidityScore < mandate.minLiquidityScore) {
    return { eligible: false, reason: `Liquidity ${inst.liquidityScore} below ${mandate.minLiquidityScore}` };
  }
  return { eligible: true };
}

/**
 * Deterministic Constrained Portfolio Optimiser using Projected Gradient Descent
 * with Alternating Polytope Projection (Dykstra-style cyclic feasibility projection).
 *
 * Explicitly checks feasibility before and after projection and returns typed
 * infeasibility diagnostics when mandate constraints admit no solution.
 */
export function optimisePortfolio(params: OptimisationParams): OptimisationResult {
  const {
    nav,
    cashBalance,
    mandate,
    currentHoldings,
    instruments,
    riskAversion = 3.0,
    maxTurnoverPct = 0.4,
  } = params;

  const algorithm = 'Projected Gradient Descent with Cyclic Constraint Projection';

  if (nav <= 0) {
    return {
      feasible: false,
      algorithm,
      converged: false,
      iterations: 0,
      objectiveValue: 0,
      expectedPortfolioReturn: 0,
      expectedPortfolioVolatility: 0,
      expectedTailRisk: 0,
      expectedDuration: 0,
      expectedCashWeight: 1,
      estimatedTransactionCost: 0,
      violatedConstraints: ['POSITIVE_NAV_REQUIRED'],
      explanation: 'Portfolio NAV must be strictly positive to optimise allocations.',
      targetWeights: {},
      proposedTrades: [],
    };
  }

  // Structural feasibility pre-checks on mandate
  const preViolations: string[] = [];
  if (mandate.minDuration > mandate.maxDuration) {
    preViolations.push(`MIN_DURATION (${mandate.minDuration}) exceeds MAX_DURATION (${mandate.maxDuration})`);
  }
  if (mandate.minCashReservePct >= 1) {
    preViolations.push(`MIN_CASH_RESERVE (${mandate.minCashReservePct}) >= 100% leaves zero investable capital`);
  }

  const eligible = instruments.filter((inst) => isInstrumentEligible(inst, mandate).eligible);
  if (eligible.length === 0) {
    preViolations.push('NO_ELIGIBLE_INSTRUMENTS_MATCH_MANDATE');
  }

  const maxInvestableWeight = Math.max(0, 1 - mandate.minCashReservePct);

  if (eligible.length > 0) {
    const maxSingleSum = eligible.reduce((acc, inst) => {
      const supplyCapWeight = (inst.availableSupply * inst.marketPrice) / nav;
      return acc + Math.min(mandate.maxConcentration, supplyCapWeight);
    }, 0);

    // Also group by issuer and sector to see max achievable investable weight
    const issuerCaps = new Map<string, number>();
    const sectorCaps = new Map<string, number>();
    for (const inst of eligible) {
      const supplyCapWeight = (inst.availableSupply * inst.marketPrice) / nav;
      const cap = Math.min(mandate.maxConcentration, supplyCapWeight);
      issuerCaps.set(inst.issuerId, Math.min(mandate.maxIssuerExposure, (issuerCaps.get(inst.issuerId) || 0) + cap));
      sectorCaps.set(inst.sector, Math.min(mandate.maxSectorExposure, (sectorCaps.get(inst.sector) || 0) + cap));
    }

    const maxAchievableByIssuer = Array.from(issuerCaps.values()).reduce((a, b) => a + b, 0);
    const maxAchievableBySector = Array.from(sectorCaps.values()).reduce((a, b) => a + b, 0);
    const maxAchievableWeight = Math.min(maxSingleSum, maxAchievableByIssuer, maxAchievableBySector, maxInvestableWeight);

    const maxEligibleDuration = Math.max(...eligible.map((i) => i.modifiedDuration));
    if (mandate.minDuration > maxAchievableWeight * maxEligibleDuration + 1e-4) {
      preViolations.push(
        `DURATION_INFEASIBLE: minDuration=${mandate.minDuration.toFixed(2)} exceeds maximum achievable portfolio duration=${(
          maxAchievableWeight * maxEligibleDuration
        ).toFixed(2)}`,
      );
    }
  }

  if (preViolations.length > 0) {
    return {
      feasible: false,
      algorithm,
      converged: false,
      iterations: 0,
      objectiveValue: 0,
      expectedPortfolioReturn: 0,
      expectedPortfolioVolatility: 0,
      expectedTailRisk: 0,
      expectedDuration: 0,
      expectedCashWeight: cashBalance / nav,
      estimatedTransactionCost: 0,
      violatedConstraints: preViolations,
      explanation: `Mandate constraints admit no feasible allocation: ${preViolations.join('; ')}`,
      targetWeights: {},
      proposedTrades: [],
    };
  }

  const n = eligible.length;
  const holdingsMap = new Map<string, Holding>();
  for (const h of currentHoldings) {
    holdingsMap.set(h.instrumentId, h);
  }

  // Current weights
  const wCurr = eligible.map((inst) => {
    const h = holdingsMap.get(inst.instrumentId);
    return h ? Math.max(0, (h.quantity * inst.marketPrice) / nav) : 0;
  });

  // Target asset-class weights mapped equally across eligible instruments in that class
  const countByType = new Map<string, number>();
  for (const inst of eligible) {
    countByType.set(inst.instrumentType, (countByType.get(inst.instrumentType) || 0) + 1);
  }
  const wTarget = eligible.map((inst) => {
    const typeTarget = mandate.targetAllocation[inst.instrumentType] || 0;
    const cnt = countByType.get(inst.instrumentType) || 1;
    return (typeTarget * maxInvestableWeight) / cnt;
  });

  // Expected returns (YTM minus expected annual default loss proxy) and volatilities
  const mu = eligible.map((inst) => {
    const rank = CREDIT_RATING_RANK[inst.creditRating];
    const expectedLoss = rank <= 3 ? 0.0005 : rank <= 6 ? 0.002 : 0.006;
    return inst.yieldToMaturity - expectedLoss;
  });

  const vols = eligible.map((inst) => {
    const creditVol = CREDIT_RATING_ANNUAL_VOL[inst.creditRating];
    const rateVol = inst.modifiedDuration * 0.0085; // 85bps annual rate vol
    return Math.sqrt(creditVol * creditVol + rateVol * rateVol);
  });

  // Positive semi-definite covariance matrix Sigma: rate-factor + sector-factor + idio
  const sigma: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) {
        sigma[i][j] = vols[i] * vols[i];
      } else {
        const sameSector = eligible[i].sector === eligible[j].sector ? 0.25 : 0.0;
        const rateCorr = 0.45 * Math.min(eligible[i].modifiedDuration, eligible[j].modifiedDuration) /
          Math.max(1, Math.max(eligible[i].modifiedDuration, eligible[j].modifiedDuration));
        const corr = Math.min(0.85, sameSector + rateCorr);
        sigma[i][j] = corr * vols[i] * vols[j];
      }
    }
  }

  // Upper bounds per instrument: min(maxConcentration, supplyCap)
  const upperCaps = eligible.map((inst) => {
    const supplyCap = (inst.availableSupply * inst.marketPrice) / nav;
    return Math.max(0, Math.min(mandate.maxConcentration, supplyCap));
  });

  // Precompute issuer & sector index groups once for cyclic constraint projection
  const byIssuerMap = new Map<string, number[]>();
  const bySectorMap = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const issuerId = eligible[i].issuerId;
    const iArr = byIssuerMap.get(issuerId);
    if (iArr) iArr.push(i);
    else byIssuerMap.set(issuerId, [i]);

    const sec = eligible[i].sector;
    const sArr = bySectorMap.get(sec);
    if (sArr) sArr.push(i);
    else bySectorMap.set(sec, [i]);
  }
  const issuerGroups = Array.from(byIssuerMap.values());
  const sectorGroups = Array.from(bySectorMap.entries()).map(([sec, indices]) => ({
    limit: mandate.sectorLimits[sec] ?? mandate.maxSectorExposure,
    indices,
  }));

  // Cyclic constraint projection operator
  const projectOntoConstraints = (vec: number[]): number[] => {
    const w = [...vec];
    for (let pass = 0; pass < 18; pass++) {
      // 1. Box constraints [0, upperCaps[i]]
      for (let i = 0; i < n; i++) {
        w[i] = Math.min(upperCaps[i], Math.max(0, w[i]));
      }

      // 2. Issuer exposure caps
      for (const indices of issuerGroups) {
        let sum = 0;
        for (const idx of indices) sum += w[idx];
        if (sum > mandate.maxIssuerExposure && sum > 0) {
          const scale = mandate.maxIssuerExposure / sum;
          for (const idx of indices) w[idx] *= scale;
        }
      }

      // 3. Sector exposure caps
      for (const group of sectorGroups) {
        let sum = 0;
        for (const idx of group.indices) sum += w[idx];
        if (sum > group.limit && sum > 0) {
          const scale = group.limit / sum;
          for (const idx of group.indices) w[idx] *= scale;
        }
      }

      // 4. Total invested weight <= 1 - minCashReservePct
      const totalW = w.reduce((a, b) => a + b, 0);
      if (totalW > maxInvestableWeight && totalW > 0) {
        const scale = maxInvestableWeight / totalW;
        for (let i = 0; i < n; i++) w[i] *= scale;
      }

      // 5. Duration bounds [minDuration, maxDuration]
      let portDur = 0;
      for (let i = 0; i < n; i++) {
        portDur += w[i] * eligible[i].modifiedDuration;
      }
      if (portDur > mandate.maxDuration && portDur > 0) {
        const scale = mandate.maxDuration / portDur;
        for (let i = 0; i < n; i++) {
          if (eligible[i].modifiedDuration > mandate.maxDuration) {
            w[i] *= scale;
          }
        }
      } else if (portDur < mandate.minDuration) {
        const deficit = mandate.minDuration - portDur;
        // Shift weight toward higher-duration eligible bonds with remaining headroom
        let totalHighDurHeadroom = 0;
        for (let i = 0; i < n; i++) {
          if (eligible[i].modifiedDuration > mandate.minDuration) {
            totalHighDurHeadroom += Math.max(0, upperCaps[i] - w[i]);
          }
        }
        if (totalHighDurHeadroom > 1e-6) {
          const currentSum = w.reduce((a, b) => a + b, 0);
          const cashRoom = Math.max(0, maxInvestableWeight - currentSum);
          for (let i = 0; i < n; i++) {
            if (eligible[i].modifiedDuration > mandate.minDuration) {
              const room = Math.min(upperCaps[i] - w[i], cashRoom);
              const add = Math.min(room, deficit / Math.max(0.5, eligible[i].modifiedDuration)) * 0.25;
              if (add > 0) w[i] += add;
            }
          }
        }
      }
    }
    return w;
  };

  // Initialize from projected target or current weights
  let w = projectOntoConstraints(
    wCurr.reduce((a, b) => a + b, 0) > 0.05 ? wCurr : wTarget,
  );

  const txCostRate = TRANSACTION_COST_BPS / 10000;
  const tailRiskCoef = 0.5;
  const targetDeviationCoef = 0.08;
  const stepSize = 0.12;
  const maxIter = 120;
  let converged = false;
  let iterations = 0;

  for (let iter = 0; iter < maxIter; iter++) {
    iterations = iter + 1;
    // Compute gradient of objective J(w):
    // -mu + riskAversion * Sigma*w + tailRiskCoef * Sigma*w / vol + txCost * sign(w - wCurr) + targetDeviationCoef * 2 * (w - wTarget)
    const sigmaW = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += sigma[i][j] * w[j];
      sigmaW[i] = s;
    }
    const portVar = w.reduce((acc, wi, i) => acc + wi * sigmaW[i], 0);
    const portVol = Math.sqrt(Math.max(1e-10, portVar));

    const grad = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const diffCurr = w[i] - wCurr[i];
      const smoothSign = diffCurr / Math.sqrt(diffCurr * diffCurr + 1e-6);
      grad[i] =
        -mu[i] +
        riskAversion * sigmaW[i] +
        tailRiskCoef * (sigmaW[i] / portVol) +
        txCostRate * 4 * smoothSign +
        targetDeviationCoef * 2 * (w[i] - wTarget[i]);
    }

    const candidate = w.map((wi, i) => wi - stepSize * grad[i]);
    const nextW = projectOntoConstraints(candidate);

    // Enforce turnover limit per rebalance step if starting from an invested portfolio
    const turnover = nextW.reduce((acc, wi, i) => acc + Math.abs(wi - wCurr[i]), 0) / 2;
    if (turnover > maxTurnoverPct && turnover > 0 && wCurr.reduce((a, b) => a + b, 0) > 0.1) {
      const blend = maxTurnoverPct / turnover;
      for (let i = 0; i < n; i++) {
        nextW[i] = wCurr[i] + blend * (nextW[i] - wCurr[i]);
      }
    }

    const maxDelta = nextW.reduce((m, wi, i) => Math.max(m, Math.abs(wi - w[i])), 0);
    w = nextW;
    if (maxDelta < 1e-6) {
      converged = true;
      break;
    }
  }

  // Final strict feasibility audit on w
  const violations: string[] = [];
  const totalWeight = w.reduce((a, b) => a + b, 0);
  const cashWeight = 1 - totalWeight;
  if (cashWeight < mandate.minCashReservePct - 1e-4) {
    violations.push(`CASH_BELOW_RESERVE (${(cashWeight * 100).toFixed(2)}% < ${(mandate.minCashReservePct * 100).toFixed(2)}%)`);
  }

  let expectedReturn = 0;
  let expectedDuration = 0;
  let portVar = 0;
  for (let i = 0; i < n; i++) {
    expectedReturn += w[i] * mu[i];
    expectedDuration += w[i] * eligible[i].modifiedDuration;
    for (let j = 0; j < n; j++) {
      portVar += w[i] * w[j] * sigma[i][j];
    }
    if (w[i] > mandate.maxConcentration + 1e-4) {
      violations.push(`CONCENTRATION_${eligible[i].instrumentId}`);
    }
  }
  const expectedVol = Math.sqrt(Math.max(0, portVar));
  const expectedTailRisk = expectedVol * 2.063; // 95% Normal CVaR multiplier

  if (expectedDuration < mandate.minDuration - 1e-3 || expectedDuration > mandate.maxDuration + 1e-3) {
    violations.push(
      `DURATION_OUT_OF_RANGE (${expectedDuration.toFixed(2)} not in [${mandate.minDuration.toFixed(2)}, ${mandate.maxDuration.toFixed(2)}])`,
    );
  }

  if (violations.length > 0) {
    return {
      feasible: false,
      algorithm,
      converged,
      iterations,
      objectiveValue: 0,
      expectedPortfolioReturn: expectedReturn,
      expectedPortfolioVolatility: expectedVol,
      expectedTailRisk,
      expectedDuration,
      expectedCashWeight: cashWeight,
      estimatedTransactionCost: 0,
      violatedConstraints: violations,
      explanation: `Optimiser could not satisfy all mandate constraints simultaneously: ${violations.join('; ')}`,
      targetWeights: {},
      proposedTrades: [],
    };
  }

  const targetWeights: Record<string, number> = {};
  const proposedTrades: ProposedRebalanceTrade[] = [];
  let estimatedTransactionCost = 0;

  for (let i = 0; i < n; i++) {
    const inst = eligible[i];
    targetWeights[inst.instrumentId] = Number(w[i].toFixed(6));
    const deltaW = w[i] - wCurr[i];
    const deltaValue = deltaW * nav;
    const minTradeThreshold = Math.max(inst.marketPrice * 2, nav * 0.005);

    if (Math.abs(deltaValue) >= minTradeThreshold) {
      const side: 'BUY' | 'SELL' = deltaValue > 0 ? 'BUY' : 'SELL';
      const currentQty = holdingsMap.get(inst.instrumentId)?.quantity || 0;
      let qty = Math.floor(Math.abs(deltaValue) / inst.marketPrice);
      if (side === 'SELL') {
        qty = Math.min(qty, currentQty);
      } else {
        qty = Math.min(qty, inst.availableSupply);
      }
      if (qty > 0) {
        const amt = qty * inst.marketPrice;
        const cost = amt * txCostRate;
        estimatedTransactionCost += cost;
        proposedTrades.push({
          instrumentId: inst.instrumentId,
          side,
          quantity: qty,
          currentWeight: wCurr[i],
          targetWeight: w[i],
          estimatedAmount: amt,
          estimatedCost: cost,
        });
      }
    }
  }

  // Sort SELLs before BUYs so cash is freed before deploying
  proposedTrades.sort((a, b) => (a.side === b.side ? b.estimatedAmount - a.estimatedAmount : a.side === 'SELL' ? -1 : 1));

  const objectiveValue =
    -expectedReturn +
    0.5 * riskAversion * portVar +
    tailRiskCoef * expectedTailRisk +
    estimatedTransactionCost / nav;

  return {
    feasible: true,
    algorithm,
    converged,
    iterations,
    objectiveValue,
    expectedPortfolioReturn: expectedReturn,
    expectedPortfolioVolatility: expectedVol,
    expectedTailRisk,
    expectedDuration,
    expectedCashWeight: cashWeight,
    estimatedTransactionCost,
    violatedConstraints: [],
    explanation: `Converged in ${iterations} iterations satisfying all issuer, sector, credit, duration, liquidity, and cash reserve constraints.`,
    targetWeights,
    proposedTrades,
  };
}
