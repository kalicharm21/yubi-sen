import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import {
  BASE_BENCHMARK_RATE,
  CREDIT_RATINGS,
  CREDIT_RATING_RANK,
  CREDIT_RATING_SPREAD_BPS,
  DEFAULT_SIMULATION_DAYS,
  DEFAULT_SIMULATION_SEED,
  DEFAULT_SIMULATION_START_DATE,
  type CreditRating,
} from '../../shared/constants/financial.ts';
import type {
  CashAccount,
  Client,
  Holding,
  Instrument,
  MandateVersion,
  Portfolio,
  PortfolioSnapshot,
  SimulationStatus,
} from '../../shared/types/domain.ts';
import { appendAuditEvent } from '../../audit/audit-service.ts';
import {
  coordinateProposedOrders,
  type ProposedCrossClientOrder,
} from '../../coordination/portfolio-coordinator/coordinator-service.ts';
import { seedDatabase } from '../../database/seed-data.ts';
import { getActiveMandate } from '../../server/domain/mandates/mandate-engine.ts';
import {
  computeMaturityProceeds,
  generateCouponSchedule,
  priceBondFromYield,
  type BondSpec,
} from '../../engines/bond-pricing/bond-pricing-engine.ts';
import {
  mapCashAccountRow,
  mapClientRow,
  mapHoldingRow,
  mapInstrumentRow,
  mapPortfolioRow,
  recordDoubleEntryLedger,
  submitAndProcessOrder,
} from '../../engines/execution/execution-engine.ts';
import { optimisePortfolio } from '../../engines/portfolio-optimisation/portfolio-optimisation-engine.ts';
import { evaluatePortfolioValuation } from '../../engines/portfolio-valuation/portfolio-valuation-engine.ts';
import { computePortfolioRiskMetrics } from '../../engines/risk/risk-engine.ts';
import { addDaysUTC, diffDaysUTC } from '../../server/shared/dates.ts';
import { SeededPRNG } from '../../server/shared/prng.ts';

export interface SimulationStepSummary {
  fromDay: number;
  toDay: number;
  daysAdvanced: number;
  couponsProcessed: number;
  maturitiesProcessed: number;
  withdrawalsProcessed: number;
  newInstrumentsIssued: number;
  ordersExecuted: number;
  ordersRejected: number;
  complianceBreaches: number;
  totalAum: number;
  benchmarkRate: number;
  marketRegime: string;
  elapsedMs: number;
}

export function getSimulationStatus(db: Database.Database): SimulationStatus {
  const row = db.prepare('SELECT * FROM simulation_runs ORDER BY rowid DESC LIMIT 1').get() as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    return {
      runId: 'UNINITIALIZED',
      seed: DEFAULT_SIMULATION_SEED,
      startDate: DEFAULT_SIMULATION_START_DATE,
      currentDay: 0,
      currentDate: DEFAULT_SIMULATION_START_DATE,
      totalDays: DEFAULT_SIMULATION_DAYS,
      status: 'IDLE',
      benchmarkRate: BASE_BENCHMARK_RATE,
      marketRegime: 'NORMAL',
      totalAum: 0,
      complianceBreaches: 0,
      lastStepMs: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }
  const currentDay = Number(row.current_day);
  const startDate = String(row.start_date);
  return {
    runId: String(row.run_id),
    seed: Number(row.seed),
    startDate,
    currentDay,
    currentDate: addDaysUTC(startDate, currentDay),
    totalDays: Number(row.total_days),
    status: String(row.status) as SimulationStatus['status'],
    benchmarkRate: Number(row.benchmark_rate),
    marketRegime: String(row.market_regime),
    totalAum: Number(row.total_aum),
    complianceBreaches: Number(row.compliance_breaches),
    lastStepMs: Number(row.last_step_ms),
    startedAt: String(row.started_at),
    updatedAt: String(row.updated_at),
  };
}

function recordMarketEvent(
  db: Database.Database,
  simDay: number,
  eventDate: string,
  eventType: string,
  title: string,
  description: string,
  payload: Record<string, unknown>,
  impactSummary: string,
): void {
  db.prepare(
    `INSERT INTO market_events (
      event_id, sim_day, event_date, event_type, title, description, payload_json, impact_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `EVT-${uuidv4()}`,
    simDay,
    eventDate,
    eventType,
    title,
    description,
    JSON.stringify(payload),
    impactSummary,
    new Date().toISOString(),
  );
}

/**
 * Advances the deterministic event-driven simulation by `days` simulated days (up to totalDays=730).
 * Every day processes:
 *  1. Seeded interest-rate & credit-spread evolution + full bond repricing
 *  2. Scheduled coupon payments across all 50 accounts
 *  3. Bond maturities & redemption proceeds
 *  4. Periodic new bond issuances
 *  5. Deterministic client withdrawal events (funded cleanly without negative cash)
 *  6. Periodic portfolio optimisation + cross-client coordination + 12-rule compliance execution
 *  7. Daily authoritative portfolio valuation & risk snapshots
 */
export function advanceSimulationDays(
  db: Database.Database,
  daysToAdvance = 1,
  options?: { autoRebalance?: boolean },
): SimulationStepSummary {
  const tStart = performance.now();
  const autoRebalance = options?.autoRebalance ?? true;
  const simStatus = getSimulationStatus(db);
  const startDay = simStatus.currentDay;
  const remaining = Math.max(0, simStatus.totalDays - startDay);
  const steps = Math.min(remaining, Math.max(0, daysToAdvance));

  let couponsProcessed = 0;
  let maturitiesProcessed = 0;
  let withdrawalsProcessed = 0;
  let newInstrumentsIssued = 0;
  let ordersExecuted = 0;
  let ordersRejected = 0;

  let currentBenchmarkRate = simStatus.benchmarkRate;
  let currentRegime = simStatus.marketRegime;

  if (simStatus.status === 'SAFE_HALT' || steps === 0) {
    return {
      fromDay: startDay,
      toDay: startDay,
      daysAdvanced: 0,
      couponsProcessed: 0,
      maturitiesProcessed: 0,
      withdrawalsProcessed: 0,
      newInstrumentsIssued: 0,
      ordersExecuted: 0,
      ordersRejected: 0,
      complianceBreaches: simStatus.complianceBreaches,
      totalAum: simStatus.totalAum,
      benchmarkRate: currentBenchmarkRate,
      marketRegime: currentRegime,
      elapsedMs: 0,
    };
  }

  const clients = (db.prepare('SELECT * FROM clients ORDER BY client_id ASC').all() as Record<string, unknown>[]).map(
    mapClientRow,
  );
  const mandatesByClient = new Map<string, MandateVersion>();
  for (const c of clients) {
    mandatesByClient.set(c.clientId, getActiveMandate(db, c.clientId));
  }

  // Hoist prepared statements outside daily and 50-client loops
  const updateSimDayStmt = db.prepare(
    'UPDATE simulation_runs SET current_day = ?, updated_at = ? WHERE run_id = ?',
  );
  const selectIssuerStmt = db.prepare('SELECT * FROM issuers WHERE issuer_id = ?');
  const updateIssuerRatingStmt = db.prepare(
    'UPDATE issuers SET credit_rating = ?, outlook = ? WHERE issuer_id = ?',
  );
  const updateInstRatingStmt = db.prepare(
    'UPDATE instruments SET credit_rating = ? WHERE issuer_id = ? AND status = ?',
  );
  const insertNewInstStmt = db.prepare(
    `INSERT INTO instruments (
      instrument_id, isin, issuer_id, issuer_name, instrument_type, sector, face_value, coupon_rate,
      coupon_frequency, issue_date, maturity_date, market_price, yield_to_maturity, credit_rating,
      modified_duration, macaulay_duration, convexity, liquidity_score, available_supply, status,
      payment_convention, currency, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 180000, 'ACTIVE', ?, 'INR', ?)`,
  );
  const selectAllInstStmt = db.prepare('SELECT * FROM instruments');
  const updateInstMaturedStmt = db.prepare(
    "UPDATE instruments SET status = 'MATURED', market_price = ?, modified_duration = 0, macaulay_duration = 0, updated_at = ? WHERE instrument_id = ?",
  );
  const updateInstStmt = db.prepare(
    `UPDATE instruments
     SET market_price = ?, yield_to_maturity = ?, modified_duration = ?, macaulay_duration = ?,
         convexity = ?, liquidity_score = ?, updated_at = ?
     WHERE instrument_id = ?`,
  );
  const insertMdStmt = db.prepare(
    `INSERT OR REPLACE INTO market_data (
      sim_day, as_of_date, instrument_id, clean_price, dirty_price, accrued_interest, ytm,
      benchmark_rate, credit_spread_bps, liquidity_score
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectHoldingsByInstStmt = db.prepare(
    'SELECT * FROM holdings WHERE instrument_id = ? AND quantity > 0',
  );
  const creditCashStmt = db.prepare(
    `UPDATE cash_accounts
     SET available_cash = available_cash + ?, total_cash = total_cash + ?, updated_at = ?
     WHERE client_id = ?`,
  );
  const creditPortCouponStmt = db.prepare(
    `UPDATE portfolios
     SET coupon_income_total = coupon_income_total + ?, state_version = state_version + 1, updated_at = ?
     WHERE portfolio_id = ?`,
  );
  const settleMaturedPortStmt = db.prepare(
    `UPDATE portfolios
     SET realised_pnl = realised_pnl + ?, coupon_income_total = coupon_income_total + ?,
         state_version = state_version + 1, updated_at = ?
     WHERE portfolio_id = ?`,
  );
  const deleteHoldingStmt = db.prepare('DELETE FROM holdings WHERE holding_id = ?');
  const selectCashByClientStmt = db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?');
  const selectPortByClientStmt = db.prepare('SELECT * FROM portfolios WHERE client_id = ?');
  const debitCashStmt = db.prepare(
    `UPDATE cash_accounts
     SET available_cash = available_cash - ?, total_cash = total_cash - ?, updated_at = ?
     WHERE client_id = ?`,
  );
  const withdrawPortStmt = db.prepare(
    `UPDATE portfolios
     SET cash_balance = cash_balance - ?, total_market_value = total_market_value - ?,
         state_version = state_version + 1, updated_at = ?
     WHERE portfolio_id = ?`,
  );
  const selectHoldingsByPortStmt = db.prepare('SELECT * FROM holdings WHERE portfolio_id = ?');
  const updateHoldingMtmStmt = db.prepare(
    `UPDATE holdings
     SET current_market_price = ?, market_value = ?, accrued_interest = ?, unrealised_pnl = ?, updated_at = ?
     WHERE holding_id = ?`,
  );
  const updatePortfolioMtmStmt = db.prepare(
    `UPDATE portfolios
     SET total_market_value = ?, invested_value = ?, cash_balance = ?, accrued_interest_total = ?,
         unrealised_pnl = ?, portfolio_duration = ?, portfolio_liquidity_score = ?,
         nav_return_pct = ?, max_drawdown_pct = ?, peak_nav = ?, as_of_day = ?, updated_at = ?
     WHERE portfolio_id = ?`,
  );
  const snapStmt = db.prepare(
    `INSERT OR REPLACE INTO portfolio_snapshots (
      snapshot_id, client_id, portfolio_id, sim_day, as_of_date, nav, cash_balance,
      invested_value, portfolio_duration, var_95, cvar_95, drawdown_pct
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const runSingleDay = (offset: number) => {
    const simDay = startDay + offset;
    const asOfDate = addDaysUTC(simStatus.startDate, simDay);
    const rng = new SeededPRNG((simStatus.seed * 1009 + simDay * 7919) >>> 0);
    const now = new Date().toISOString();

    // Update simulation_runs current_day early so any orders executed inside this day see simDay
    updateSimDayStmt.run(simDay, now, simStatus.runId);

    // 1. Macro regime & benchmark interest rate evolution (Vasicek mean-reverting process)
    const prevRate = currentBenchmarkRate;
    const meanRev = 0.015 * (BASE_BENCHMARK_RATE - currentBenchmarkRate);
    let rateShock = rng.normal() * 0.00028; // ~2.8 bps daily std

    // Scheduled/seeded macro regime shifts across the 2-year horizon
    if (simDay === 90) {
      currentRegime = 'TIGHTENING';
      rateShock += 0.0025;
      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'RATE_HIKE',
        'Central Bank Monetary Policy Tightening (+25 bps)',
        'Policy committee raised benchmark repo rate by 25 bps to contain inflation expectations.',
        { rateDeltaBps: 25, regime: currentRegime },
        'Short-to-medium yields repriced higher; duration-heavy portfolios experienced MTM tightening.',
      );
    } else if (simDay === 240) {
      currentRegime = 'CREDIT_STRESS';
      rateShock += 0.0015;
      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'CREDIT_EVENT',
        'Corporate Credit Spread Widening Episode',
        'Sub-AA corporate credit spreads widened by 30-55 bps following sector refinancing pressure.',
        { spreadWideningBps: 40, regime: currentRegime },
        'Non-sovereign corporate and NCD spreads widened; G-Secs outperformed on flight-to-quality.',
      );
    } else if (simDay === 420) {
      currentRegime = 'EASING';
      rateShock -= 0.003;
      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'RATE_CUT',
        'Central Bank Policy Pivot (-30 bps)',
        'Policy rate eased by 30 bps as inflation stabilized inside target corridor.',
        { rateDeltaBps: -30, regime: currentRegime },
        'Bond clean prices appreciated across intermediate and long-duration G-Sec & AAA holdings.',
      );
    } else if (simDay === 580) {
      currentRegime = 'NORMAL';
      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'REGIME_NORMALIZATION',
        'Credit & Liquidity Conditions Normalized',
        'Market liquidity depth and corporate spreads reverted toward long-term averages.',
        { regime: currentRegime },
        'Liquidity scores and credit spreads stabilized.',
      );
    }

    currentBenchmarkRate = Math.min(0.11, Math.max(0.035, prevRate + meanRev + rateShock));

    // Occasional single-issuer credit event (e.g. day 310 & day 510)
    if (simDay === 310 || simDay === 510) {
      const targetIssuerId = simDay === 310 ? 'ISS-PIRAMAL' : 'ISS-TATAPWR';
      const issRow = selectIssuerStmt.get(targetIssuerId) as
        | { credit_rating: CreditRating; name: string }
        | undefined;
      if (issRow) {
        const curRank = CREDIT_RATING_RANK[issRow.credit_rating];
        const nextRating = CREDIT_RATINGS[Math.min(CREDIT_RATINGS.length - 2, curRank)]; // 1-notch downgrade
        updateIssuerRatingStmt.run(nextRating, 'Negative', targetIssuerId);
        updateInstRatingStmt.run(nextRating, targetIssuerId, 'ACTIVE');
        recordMarketEvent(
          db,
          simDay,
          asOfDate,
          'ISSUER_DOWNGRADE',
          `Credit Rating Action: ${issRow.name} Downgraded to ${nextRating}`,
          `${issRow.name} downgraded from ${issRow.credit_rating} to ${nextRating} with Negative outlook.`,
          { issuerId: targetIssuerId, previousRating: issRow.credit_rating, newRating: nextRating },
          'Mandate-aware rebalancing evaluates holdings for compliance eligibility.',
        );
      }
    }

    // 2. Periodically issue fresh short/medium instruments every 45 days to maintain market supply
    if (simDay % 45 === 0) {
      const templates = [
        { issuerId: 'ISS-GOI', type: 'GSEC', coupon: 0.0, freq: 0, days: 180, liq: 99, conv: 'ACT/365' },
        { issuerId: 'ISS-HDFC', type: 'COMMERCIAL_PAPER', coupon: 0.0, freq: 0, days: 120, liq: 95, conv: 'ACT/360' },
        { issuerId: 'ISS-REC', type: 'CORPORATE_BOND', coupon: Number((currentBenchmarkRate + 0.0085).toFixed(4)), freq: 2, days: 1095, liq: 86, conv: 'ACT/365' },
        { issuerId: 'ISS-BAJFIN', type: 'NCD', coupon: Number((currentBenchmarkRate + 0.0145).toFixed(4)), freq: 2, days: 900, liq: 81, conv: 'ACT/365' },
      ] as const;
      const tpl = templates[(simDay / 45) % templates.length];
      const issuer = selectIssuerStmt.get(tpl.issuerId) as {
        issuer_id: string;
        name: string;
        sector: string;
        credit_rating: CreditRating;
      };
      const newInstId = `INST-NEW-D${simDay}`;
      const matDate = addDaysUTC(asOfDate, tpl.days);
      const ytm = currentBenchmarkRate + CREDIT_RATING_SPREAD_BPS[issuer.credit_rating] / 10000;
      const priced = priceBondFromYield(
        {
          instrumentId: newInstId,
          faceValue: 1000,
          couponRate: tpl.coupon,
          couponFrequency: tpl.freq,
          issueDate: asOfDate,
          maturityDate: matDate,
          paymentConvention: tpl.conv,
        },
        asOfDate,
        ytm,
      );
      insertNewInstStmt.run(
        newInstId,
        `INNEW${String(simDay).padStart(7, '0')}`,
        issuer.issuer_id,
        issuer.name,
        tpl.type,
        issuer.sector,
        tpl.coupon,
        tpl.freq,
        asOfDate,
        matDate,
        Number(priced.cleanPrice.toFixed(4)),
        Number(ytm.toFixed(6)),
        issuer.credit_rating,
        Number(priced.modifiedDuration.toFixed(4)),
        Number(priced.macaulayDuration.toFixed(4)),
        Number(priced.convexity.toFixed(4)),
        tpl.liq,
        tpl.conv,
        now,
      );
      newInstrumentsIssued++;
      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'NEW_ISSUANCE',
        `Primary Market Issuance: ${newInstId} (${issuer.name})`,
        `New ${tpl.type} maturing ${matDate} launched at ${(ytm * 100).toFixed(2)}% YTM.`,
        { instrumentId: newInstId, issuerId: issuer.issuer_id, ytm },
        'Added fresh investable supply for mandate rebalancing.',
      );
    }

    // 3. Reprice all ACTIVE instruments & process Maturities and Coupon Payments
    const allInstRows = selectAllInstStmt.all() as Record<string, unknown>[];
    const instrumentsById = new Map<string, Instrument>();
    const accruedPerUnitByInst = new Map<string, number>();
    const activeInstList: Instrument[] = [];
    const maturedInstrumentIds: string[] = [];
    const couponPaymentInstrumentIds: Array<{ instrument: Instrument; couponPerUnit: number }> = [];
    const prevDate = addDaysUTC(asOfDate, -1);

    for (const r of allInstRows) {
      const inst = mapInstrumentRow(r);
      if (inst.status !== 'ACTIVE') {
        instrumentsById.set(inst.instrumentId, inst);
        continue;
      }

      const daysLeft = diffDaysUTC(asOfDate, inst.maturityDate);
      const spec: BondSpec = {
        instrumentId: inst.instrumentId,
        faceValue: inst.faceValue,
        couponRate: inst.couponRate,
        couponFrequency: inst.couponFrequency,
        issueDate: inst.issueDate,
        maturityDate: inst.maturityDate,
        paymentConvention: inst.paymentConvention,
      };

      if (daysLeft <= 0) {
        // Instrument matured today!
        updateInstMaturedStmt.run(inst.faceValue, now, inst.instrumentId);
        inst.status = 'MATURED';
        inst.marketPrice = inst.faceValue;
        inst.modifiedDuration = 0;
        instrumentsById.set(inst.instrumentId, inst);
        accruedPerUnitByInst.set(inst.instrumentId, 0);
        maturedInstrumentIds.push(inst.instrumentId);
        continue;
      }

      // Check if today is a scheduled coupon payment date (comparing against yesterday's schedule)
      if (inst.couponFrequency > 0 && inst.couponRate > 0) {
        if (diffDaysUTC(inst.issueDate, prevDate) >= 0) {
          const schedulePrev = generateCouponSchedule(spec, prevDate);
          if (schedulePrev.length > 0 && schedulePrev[0].paymentDate === asOfDate) {
            couponPaymentInstrumentIds.push({
              instrument: inst,
              couponPerUnit: schedulePrev[0].couponAmount,
            });
          }
        }
      }

      // Evolve yield & liquidity deterministically
      const baseSpread = CREDIT_RATING_SPREAD_BPS[inst.creditRating];
      const regimeSpreadAdj =
        currentRegime === 'CREDIT_STRESS' && inst.sector !== 'Sovereign'
          ? 45
          : currentRegime === 'TIGHTENING' && inst.sector !== 'Sovereign'
            ? 12
            : 0;
      const idioNoiseBps = rng.normal() * 1.8;
      const yearsLeft = Math.max(0.02, daysLeft / 365);
      const termPremium = 0.002 * Math.sqrt(yearsLeft);
      const newYtm = Math.max(
        0.02,
        currentBenchmarkRate + termPremium + (baseSpread + regimeSpreadAdj + idioNoiseBps) / 10000,
      );
      const liqShock = currentRegime === 'CREDIT_STRESS' ? -4 : 0;
      const newLiq = Math.min(99, Math.max(40, inst.liquidityScore + liqShock * 0.05 + rng.range(-0.3, 0.3)));

      const priced = priceBondFromYield(spec, asOfDate, newYtm);

      const cleanRounded = Number(priced.cleanPrice.toFixed(4));
      const ytmRounded = Number(newYtm.toFixed(6));
      const modDurRounded = Number(priced.modifiedDuration.toFixed(4));
      const macDurRounded = Number(priced.macaulayDuration.toFixed(4));
      const convRounded = Number(priced.convexity.toFixed(4));
      const liqRounded = Number(newLiq.toFixed(2));

      updateInstStmt.run(
        cleanRounded,
        ytmRounded,
        modDurRounded,
        macDurRounded,
        convRounded,
        liqRounded,
        now,
        inst.instrumentId,
      );

      // Store daily market_data for all active instruments
      insertMdStmt.run(
        simDay,
        asOfDate,
        inst.instrumentId,
        cleanRounded,
        Number(priced.dirtyPrice.toFixed(4)),
        Number(priced.accruedInterest.toFixed(4)),
        ytmRounded,
        Number(currentBenchmarkRate.toFixed(6)),
        baseSpread + regimeSpreadAdj,
        liqRounded,
      );

      inst.marketPrice = cleanRounded;
      inst.yieldToMaturity = ytmRounded;
      inst.modifiedDuration = modDurRounded;
      inst.macaulayDuration = macDurRounded;
      inst.convexity = convRounded;
      inst.liquidityScore = liqRounded;
      instrumentsById.set(inst.instrumentId, inst);
      accruedPerUnitByInst.set(inst.instrumentId, priced.accruedInterest);
      activeInstList.push(inst);
    }

    // 4. Process Coupon Payments for all client holdings
    for (const { instrument, couponPerUnit } of couponPaymentInstrumentIds) {
      const affectedHoldings = selectHoldingsByInstStmt.all(instrument.instrumentId) as Record<
        string,
        unknown
      >[];

      for (const hr of affectedHoldings) {
        const h = mapHoldingRow(hr);
        const couponCash = h.quantity * couponPerUnit;
        if (couponCash <= 0) continue;

        creditCashStmt.run(couponCash, couponCash, now, h.clientId);
        creditPortCouponStmt.run(couponCash, now, h.portfolioId);

        recordDoubleEntryLedger(db, `TX-CPN-${simDay}-${h.clientId}-${instrument.instrumentId}`, [
          {
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'CASH',
            accountCode: 'CASH_SETTLEMENT',
            debit: couponCash,
            credit: 0,
            referenceType: 'COUPON_PAYMENT',
            referenceId: instrument.instrumentId,
            description: `Coupon received for ${h.quantity} units of ${instrument.instrumentId}`,
            simDay,
          },
          {
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'INCOME',
            accountCode: 'COUPON_INTEREST_INCOME',
            debit: 0,
            credit: couponCash,
            referenceType: 'COUPON_PAYMENT',
            referenceId: instrument.instrumentId,
            description: `Coupon income earned on ${instrument.instrumentId}`,
            simDay,
          },
        ]);
        couponsProcessed++;
      }
    }

    // 5. Process Bond Maturities across all client holdings
    for (const instId of maturedInstrumentIds) {
      const inst = instrumentsById.get(instId)!;
      const affectedHoldings = selectHoldingsByInstStmt.all(instId) as Record<string, unknown>[];

      for (const hr of affectedHoldings) {
        const h = mapHoldingRow(hr);
        const proceeds = computeMaturityProceeds(
          {
            instrumentId: inst.instrumentId,
            faceValue: inst.faceValue,
            couponRate: inst.couponRate,
            couponFrequency: inst.couponFrequency,
            issueDate: inst.issueDate,
            maturityDate: inst.maturityDate,
            paymentConvention: inst.paymentConvention,
          },
          h.quantity,
          asOfDate,
        );

        const principalGain = proceeds.principalProceeds - h.totalCostBasis;

        creditCashStmt.run(proceeds.totalProceeds, proceeds.totalProceeds, now, h.clientId);
        settleMaturedPortStmt.run(principalGain, proceeds.finalCouponProceeds, now, h.portfolioId);
        deleteHoldingStmt.run(h.holdingId);

        const ledgerEntries: Parameters<typeof recordDoubleEntryLedger>[2] = [
          {
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'CASH',
            accountCode: 'CASH_SETTLEMENT',
            debit: proceeds.totalProceeds,
            credit: 0,
            referenceType: 'MATURITY_REDEMPTION',
            referenceId: instId,
            description: `Maturity redemption (${h.quantity} units of ${instId})`,
            simDay,
          },
          {
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'ASSET',
            accountCode: `BOND:${instId}`,
            debit: 0,
            credit: h.totalCostBasis,
            referenceType: 'MATURITY_REDEMPTION',
            referenceId: instId,
            description: `Derecognize matured bond cost basis (${instId})`,
            simDay,
          },
        ];

        if (proceeds.finalCouponProceeds > 0) {
          ledgerEntries.push({
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'INCOME',
            accountCode: 'COUPON_INTEREST_INCOME',
            debit: 0,
            credit: proceeds.finalCouponProceeds,
            referenceType: 'MATURITY_REDEMPTION',
            referenceId: instId,
            description: `Final maturity coupon on ${instId}`,
            simDay,
          });
        }

        if (principalGain >= 0) {
          ledgerEntries.push({
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'INCOME',
            accountCode: 'REALISED_MATURITY_GAIN',
            debit: 0,
            credit: principalGain,
            referenceType: 'MATURITY_REDEMPTION',
            referenceId: instId,
            description: `Discount-to-par accretion gain at maturity (${instId})`,
            simDay,
          });
        } else {
          ledgerEntries.push({
            clientId: h.clientId,
            portfolioId: h.portfolioId,
            accountType: 'EXPENSE',
            accountCode: 'REALISED_MATURITY_LOSS',
            debit: Math.abs(principalGain),
            credit: 0,
            referenceType: 'MATURITY_REDEMPTION',
            referenceId: instId,
            description: `Premium amortization loss at maturity (${instId})`,
            simDay,
          });
        }

        recordDoubleEntryLedger(db, `TX-MAT-${simDay}-${h.clientId}-${instId}`, ledgerEntries);
        maturitiesProcessed++;
      }

      recordMarketEvent(
        db,
        simDay,
        asOfDate,
        'BOND_MATURITY',
        `Instrument Matured: ${instId}`,
        `${inst.issuerName} ${instId} redeemed at par (${inst.faceValue} INR).`,
        { instrumentId: instId, holdingsSettled: affectedHoldings.length },
        'Principal & final coupon settled to client cash accounts.',
      );
    }

    // 6. Deterministic Client Withdrawals (every ~35 days, 1 selected client withdraws 3-5% of available cash)
    if (simDay % 35 === 0) {
      const targetClient = clients[(simDay / 35) % clients.length];
      const cashAcct = mapCashAccountRow(
        selectCashByClientStmt.get(targetClient.clientId) as Record<string, unknown>,
      );
      const port = mapPortfolioRow(
        selectPortByClientStmt.get(targetClient.clientId) as Record<string, unknown>,
      );

      const desiredWithdrawal = Math.round(port.totalMarketValue * 0.03);
      // Strictly capped at availableCash to preserve non-negative cash invariant
      const actualWithdrawal = Math.min(desiredWithdrawal, Math.floor(cashAcct.availableCash * 0.5));
      if (actualWithdrawal >= 1000) {
        debitCashStmt.run(actualWithdrawal, actualWithdrawal, now, targetClient.clientId);
        withdrawPortStmt.run(actualWithdrawal, actualWithdrawal, now, port.portfolioId);

        recordDoubleEntryLedger(db, `TX-WDR-${simDay}-${targetClient.clientId}`, [
          {
            clientId: targetClient.clientId,
            portfolioId: port.portfolioId,
            accountType: 'EQUITY',
            accountCode: 'CLIENT_CAPITAL_REDEMPTION',
            debit: actualWithdrawal,
            credit: 0,
            referenceType: 'CLIENT_WITHDRAWAL',
            referenceId: targetClient.clientId,
            description: `Scheduled client cash withdrawal (${targetClient.name})`,
            simDay,
          },
          {
            clientId: targetClient.clientId,
            portfolioId: port.portfolioId,
            accountType: 'CASH',
            accountCode: 'CASH_SETTLEMENT',
            debit: 0,
            credit: actualWithdrawal,
            referenceType: 'CLIENT_WITHDRAWAL',
            referenceId: targetClient.clientId,
            description: `Cash payout for client withdrawal`,
            simDay,
          },
        ]);
        withdrawalsProcessed++;
      }
    }

    // 7. Revalue all 50 portfolios & check Rebalancing Triggers every 15 days (or on maturity/credit events)
    const rebalanceTriggerDay =
      autoRebalance && (simDay % 15 === 0 || maturedInstrumentIds.length > 0 || simDay === 311 || simDay === 511);

    const proposedOrders: ProposedCrossClientOrder[] = [];
    const step7Valuations = new Map<string, ReturnType<typeof evaluatePortfolioValuation>>();

    for (const client of clients) {
      const portfolio = mapPortfolioRow(
        selectPortByClientStmt.get(client.clientId) as Record<string, unknown>,
      );
      const cashAccount = mapCashAccountRow(
        selectCashByClientStmt.get(client.clientId) as Record<string, unknown>,
      );
      const holdings = (
        selectHoldingsByPortStmt.all(portfolio.portfolioId) as Record<string, unknown>[]
      ).map(mapHoldingRow);

      const valuation = evaluatePortfolioValuation({
        portfolio,
        cashAccount,
        holdings,
        instrumentsById,
        initialCapital: client.initialCapital,
        asOfDay: simDay,
        asOfDate,
        precomputedAccruedByInst: accruedPerUnitByInst,
      });
      step7Valuations.set(client.clientId, valuation);

      // Update holdings MTM
      for (const hd of valuation.holdings) {
        updateHoldingMtmStmt.run(
          hd.currentCleanPrice,
          hd.marketValue,
          hd.accruedInterestTotal,
          hd.unrealisedPnl,
          now,
          hd.holdingId,
        );
      }

      // Update portfolio MTM
      updatePortfolioMtmStmt.run(
        valuation.totalNav,
        valuation.investedValue,
        valuation.cashBalance,
        valuation.accruedInterestTotal,
        valuation.unrealisedPnl,
        valuation.portfolioDuration,
        valuation.portfolioLiquidityScore,
        valuation.navReturnPct,
        valuation.maxDrawdownPct,
        valuation.peakNav,
        simDay,
        now,
        portfolio.portfolioId,
      );

      // Queue rebalancing optimization if triggered and client has drift / excess cash / rating breach
      if (rebalanceTriggerDay) {
        const mandate = mandatesByClient.get(client.clientId)!;
        const cashRatio = valuation.cashAllocationPct / 100;
        const excessCash = cashRatio > mandate.minCashReservePct + client.rebalancingTolerance;
        const durationDrift =
          valuation.portfolioDuration < mandate.minDuration - 0.1 ||
          valuation.portfolioDuration > mandate.maxDuration + 0.1;
        const downgradedHolding = valuation.holdings.some(
          (h) => CREDIT_RATING_RANK[h.creditRating] > CREDIT_RATING_RANK[mandate.minCreditRating],
        );

        if (excessCash || durationDrift || downgradedHolding) {
          // Sell any downgraded ineligible holdings first
          for (const h of valuation.holdings) {
            if (CREDIT_RATING_RANK[h.creditRating] > CREDIT_RATING_RANK[mandate.minCreditRating]) {
              proposedOrders.push({
                clientId: client.clientId,
                instrumentId: h.instrumentId,
                side: 'SELL',
                quantity: h.quantity,
              });
            }
          }

          const opt = optimisePortfolio({
            clientId: client.clientId,
            nav: valuation.totalNav,
            cashBalance: valuation.cashBalance,
            mandate,
            currentHoldings: holdings,
            instruments: activeInstList,
            riskAversion: client.archetype === 'Conservative' || client.archetype === 'Liquidity-focused' ? 5.0 : 2.5,
            maxTurnoverPct: 0.25,
          });
          if (opt.feasible) {
            for (const tr of opt.proposedTrades.slice(0, 4)) {
              proposedOrders.push({
                clientId: client.clientId,
                instrumentId: tr.instrumentId,
                side: tr.side,
                quantity: tr.quantity,
              });
            }
          }
        }
      }
    }

    // 8. Cross-client coordination & compliant execution
    const modifiedClientIds = new Set<string>();
    if (proposedOrders.length > 0) {
      const coordinated = coordinateProposedOrders(db, simDay, proposedOrders, instrumentsById);
      for (const order of coordinated.approvedOrders) {
        const res = submitAndProcessOrder(db, {
          clientId: order.clientId,
          instrumentId: order.instrumentId,
          side: order.side,
          quantity: order.quantity,
          idempotencyKey: `SIM-D${simDay}-${order.clientId}-${order.side}-${order.instrumentId}`,
          executeImmediately: true,
          actorId: 'SIMULATION_REBALANCER',
        });
        if (res.execution) {
          ordersExecuted++;
          modifiedClientIds.add(order.clientId);
        } else {
          ordersRejected++;
        }
      }
    }

    // 9. Persist daily portfolio snapshots for all 50 clients (after trades)
    for (const client of clients) {
      let valuation = step7Valuations.get(client.clientId)!;
      if (modifiedClientIds.has(client.clientId)) {
        const portfolio = mapPortfolioRow(
          selectPortByClientStmt.get(client.clientId) as Record<string, unknown>,
        );
        const cashAccount = mapCashAccountRow(
          selectCashByClientStmt.get(client.clientId) as Record<string, unknown>,
        );
        const holdings = (
          selectHoldingsByPortStmt.all(portfolio.portfolioId) as Record<string, unknown>[]
        ).map(mapHoldingRow);

        valuation = evaluatePortfolioValuation({
          portfolio,
          cashAccount,
          holdings,
          instrumentsById,
          initialCapital: client.initialCapital,
          asOfDay: simDay,
          asOfDate,
          precomputedAccruedByInst: accruedPerUnitByInst,
        });
      }

      // Fast parametric VaR/CVaR snapshot
      const risk = computePortfolioRiskMetrics(valuation, [] as PortfolioSnapshot[]);

      snapStmt.run(
        `SNP-${client.clientId}-${simDay}`,
        client.clientId,
        valuation.portfolioId,
        simDay,
        asOfDate,
        valuation.totalNav,
        valuation.cashBalance,
        valuation.investedValue,
        valuation.portfolioDuration,
        risk.var95Daily,
        risk.cvar95Daily,
        valuation.maxDrawdownPct,
      );
    }
  };

  // Batch days in atomic transactions of up to 100 days to eliminate 730 disk fsync stalls
  const TX_CHUNK_DAYS = 100;
  for (let chunkStart = 1; chunkStart <= steps; chunkStart += TX_CHUNK_DAYS) {
    const chunkEnd = Math.min(steps, chunkStart + TX_CHUNK_DAYS - 1);
    const chunkTx = db.transaction(() => {
      for (let offset = chunkStart; offset <= chunkEnd; offset++) {
        runSingleDay(offset);
      }
    });
    chunkTx.immediate();
  }

  const endDay = startDay + steps;
  const elapsedMs = performance.now() - tStart;
  const aumRow = db.prepare('SELECT COALESCE(SUM(total_market_value), 0) AS total_aum FROM portfolios').get() as {
    total_aum: number;
  };

  // Check if any EXECUTED order ever bypassed compliance (should be 0)
  const breachRow = db
    .prepare(
      `SELECT COUNT(DISTINCT o.order_id) AS breaches
       FROM orders o
       JOIN compliance_checks c ON c.order_id = o.order_id
       WHERE o.status = 'EXECUTED' AND c.passed = 0`,
    )
    .get() as { breaches: number };

  const newStatus = endDay >= simStatus.totalDays ? 'COMPLETED' : 'PAUSED';
  db.prepare(
    `UPDATE simulation_runs
     SET current_day = ?, status = ?, benchmark_rate = ?, market_regime = ?, total_aum = ?,
         compliance_breaches = ?, last_step_ms = ?, updated_at = ?
     WHERE run_id = ?`,
  ).run(
    endDay,
    newStatus,
    currentBenchmarkRate,
    currentRegime,
    aumRow.total_aum,
    breachRow.breaches,
    Number(elapsedMs.toFixed(2)),
    new Date().toISOString(),
    simStatus.runId,
  );

  appendAuditEvent(db, {
    simDay: endDay,
    actorType: 'SIMULATION',
    actorId: 'SIMULATION_SCHEDULER',
    action: 'SIMULATION_ADVANCED',
    entityType: 'SIMULATION',
    entityId: simStatus.runId,
    payload: {
      fromDay: startDay,
      toDay: endDay,
      couponsProcessed,
      maturitiesProcessed,
      withdrawalsProcessed,
      ordersExecuted,
      ordersRejected,
      totalAum: aumRow.total_aum,
      elapsedMs: Number(elapsedMs.toFixed(2)),
    },
  });

  return {
    fromDay: startDay,
    toDay: endDay,
    daysAdvanced: steps,
    couponsProcessed,
    maturitiesProcessed,
    withdrawalsProcessed,
    newInstrumentsIssued,
    ordersExecuted,
    ordersRejected,
    complianceBreaches: breachRow.breaches,
    totalAum: aumRow.total_aum,
    benchmarkRate: currentBenchmarkRate,
    marketRegime: currentRegime,
    elapsedMs: Number(elapsedMs.toFixed(2)),
  };
}

export function setSimulationSafeHalt(
  db: Database.Database,
  active: boolean,
  reason = 'Systemic risk circuit breaker',
  actorId = 'RISK_OPERATOR',
): SimulationStatus {
  const sim = getSimulationStatus(db);
  if (sim.runId === 'UNINITIALIZED') {
    return sim;
  }
  const nextStatus = active
    ? 'SAFE_HALT'
    : sim.currentDay >= sim.totalDays
      ? 'COMPLETED'
      : 'PAUSED';
  const now = new Date().toISOString();

  db.prepare('UPDATE simulation_runs SET status = ?, updated_at = ? WHERE run_id = ?').run(
    nextStatus,
    now,
    sim.runId,
  );

  appendAuditEvent(db, {
    simDay: sim.currentDay,
    actorType: 'SYSTEM',
    actorId,
    action: active ? 'SAFE_HALT_ACTIVATED' : 'SAFE_HALT_CLEARED',
    entityType: 'SIMULATION',
    entityId: sim.runId,
    payload: { previousStatus: sim.status, nextStatus, reason },
  });

  return getSimulationStatus(db);
}

export function resetSimulation(db: Database.Database, seed?: number): SimulationStatus {
  const s = seed ?? DEFAULT_SIMULATION_SEED;
  seedDatabase(db, { seed: s });
  return getSimulationStatus(db);
}
