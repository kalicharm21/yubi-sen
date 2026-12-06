import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { coordinateProposedOrders } from '../../src/coordination/portfolio-coordinator/coordinator-service.ts';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import {
  calculateAccruedInterest,
  priceBondFromYield,
  type BondSpec,
} from '../../src/engines/bond-pricing/bond-pricing-engine.ts';
import { mapInstrumentRow } from '../../src/engines/execution/execution-engine.ts';
import { advanceSimulationDays } from '../../src/simulation/scheduler/simulation-engine.ts';
import type { Instrument } from '../../src/shared/types/domain.ts';

describe('Financial Invariants (Property-Based Tests)', () => {
  it('preserves positive PV, inverse price-yield monotonicity, and bounded accrued interest across random bonds', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 100, max: 10000, noNaN: true }),
        fc.double({ min: 0.01, max: 0.16, noNaN: true }),
        fc.constantFrom(1, 2, 4, 12) as fc.Arbitrary<1 | 2 | 4 | 12>,
        fc.integer({ min: 1, max: 15 }),
        fc.double({ min: 0.02, max: 0.15, noNaN: true }),
        fc.double({ min: 0.001, max: 0.05, noNaN: true }),
        (faceValue, couponRate, freq, years, baseYield, yieldDelta) => {
          const issueDate = '2025-01-01';
          const settlementDate = '2026-04-15';
          const maturityYear = 2026 + years;
          const spec: BondSpec = {
            instrumentId: 'PROP-BOND',
            faceValue,
            couponRate,
            couponFrequency: freq,
            issueDate,
            maturityDate: `${maturityYear}-01-01`,
            paymentConvention: 'ACT/365',
          };

          const lowYield = priceBondFromYield(spec, settlementDate, baseYield);
          const highYield = priceBondFromYield(spec, settlementDate, baseYield + yieldDelta);
          const accrued = calculateAccruedInterest(spec, settlementDate);

          expect(lowYield.dirtyPrice).toBeGreaterThan(0);
          expect(highYield.dirtyPrice).toBeGreaterThan(0);
          expect(highYield.dirtyPrice).toBeLessThan(lowYield.dirtyPrice);
          expect(lowYield.macaulayDuration).toBeGreaterThan(0);
          expect(lowYield.macaulayDuration).toBeLessThanOrEqual(years + 0.1);
          expect(accrued).toBeGreaterThanOrEqual(0);
          expect(accrued).toBeLessThanOrEqual(faceValue * (couponRate / freq) + 1e-6);
        },
      ),
      { numRuns: 60 },
    );
  });

  it('never exceeds instrument supply or allows negative allocations in cross-client coordination', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const instRows = db.prepare('SELECT * FROM instruments').all() as Record<string, unknown>[];
    const instrumentsById = new Map<string, Instrument>();
    for (const r of instRows) {
      const m = mapInstrumentRow(r);
      instrumentsById.set(m.instrumentId, m);
    }
    const inst = Array.from(instrumentsById.values())[0];

    fc.assert(
      fc.property(
        fc.integer({ min: 60, max: 5000 }),
        fc.array(fc.integer({ min: 1, max: 1200 }), { minLength: 2, maxLength: 12 }),
        (supply, quantities) => {
          inst.availableSupply = supply;
          const orders = quantities.map((q, idx) => ({
            clientId: `CLI-${String(idx + 1).padStart(3, '0')}`,
            instrumentId: inst.instrumentId,
            side: 'BUY' as const,
            quantity: q,
          }));
          const res = coordinateProposedOrders(db, 1, orders, instrumentsById);
          const sumAlloc = res.approvedOrders.reduce((acc, o) => acc + o.quantity, 0);
          expect(sumAlloc).toBeLessThanOrEqual(supply);
          for (let i = 0; i < res.approvedOrders.length; i++) {
            expect(res.approvedOrders[i].quantity).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 30 },
    );
    db.close();
  });

  it('maintains zero negative cash, zero negative holdings, balanced ledger, and zero compliance breaches across multi-day runs', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });
    const summary = advanceSimulationDays(db, 60, { autoRebalance: true });
    expect(summary.complianceBreaches).toBe(0);

    const negCash = (
      db.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts WHERE available_cash < -0.001 OR total_cash < -0.001').get() as {
        cnt: number;
      }
    ).cnt;
    const negHoldings = (
      db.prepare('SELECT COUNT(*) AS cnt FROM holdings WHERE quantity < 0').get() as { cnt: number }
    ).cnt;
    const unbalanced = db
      .prepare('SELECT tx_group_id FROM ledger_entries GROUP BY tx_group_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.01')
      .all();

    expect(negCash).toBe(0);
    expect(negHoldings).toBe(0);
    expect(unbalanced).toHaveLength(0);
    db.close();
  });
});
