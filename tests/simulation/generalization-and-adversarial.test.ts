import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase, type InstrumentBlueprint } from '../../src/database/seed-data.ts';
import { advanceSimulationDays } from '../../src/simulation/scheduler/simulation-engine.ts';

describe('Out-of-Sample Generalization & Adversarial Stress Simulations', () => {
  it('generalizes cleanly to unseen client counts, unseen seed, and custom instrument universes', () => {
    const db = createDatabase(':memory:');
    const customInstruments: InstrumentBlueprint[] = [
      {
        instrumentId: 'INST-CUSTOM-GSEC-1Y',
        isin: 'IN9999000011',
        issuerId: 'ISS-GOI',
        instrumentType: 'GSEC',
        faceValue: 1000,
        couponRate: 0.069,
        couponFrequency: 2,
        issueOffsetDays: -60,
        maturityDays: 365,
        liquidityScore: 98,
        availableSupply: 200000,
        paymentConvention: 'ACT/365',
      },
      {
        instrumentId: 'INST-CUSTOM-GSEC-4Y',
        isin: 'IN9999000029',
        issuerId: 'ISS-GOI',
        instrumentType: 'GSEC',
        faceValue: 1000,
        couponRate: 0.0725,
        couponFrequency: 2,
        issueOffsetDays: -90,
        maturityDays: 1460,
        liquidityScore: 95,
        availableSupply: 200000,
        paymentConvention: 'ACT/365',
      },
      {
        instrumentId: 'INST-CUSTOM-CP-180D',
        isin: 'IN9999000037',
        issuerId: 'ISS-HDFC',
        instrumentType: 'COMMERCIAL_PAPER',
        faceValue: 1000,
        couponRate: 0.0,
        couponFrequency: 0,
        issueOffsetDays: -15,
        maturityDays: 180,
        liquidityScore: 94,
        availableSupply: 180000,
        paymentConvention: 'ACT/360',
      },
      {
        instrumentId: 'INST-CUSTOM-CB-3Y',
        isin: 'IN9999000045',
        issuerId: 'ISS-RELIANCE',
        instrumentType: 'CORPORATE_BOND',
        faceValue: 1000,
        couponRate: 0.078,
        couponFrequency: 1,
        issueOffsetDays: -45,
        maturityDays: 1095,
        liquidityScore: 88,
        availableSupply: 150000,
        paymentConvention: 'ACT/365',
      },
      {
        instrumentId: 'INST-CUSTOM-NCD-2Y',
        isin: 'IN9999000052',
        issuerId: 'ISS-BAJFIN',
        instrumentType: 'NCD',
        faceValue: 1000,
        couponRate: 0.084,
        couponFrequency: 4,
        issueOffsetDays: -30,
        maturityDays: 730,
        liquidityScore: 82,
        availableSupply: 140000,
        paymentConvention: 'ACT/365',
      },
    ];

    const seeded = seedDatabase(db, {
      seed: 98765432,
      clientCount: 15,
      totalDays: 120,
      customInstruments,
    });
    expect(seeded.clientsCount).toBe(15);
    expect(seeded.instrumentsCount).toBe(5);
    expect(seeded.initialOrdersExecuted).toBeGreaterThan(0);

    const sim = advanceSimulationDays(db, 120, { autoRebalance: true });
    expect(sim.toDay).toBe(120);
    expect(sim.complianceBreaches).toBe(0);

    const clientRows = db.prepare('SELECT COUNT(*) AS cnt FROM clients').get() as { cnt: number };
    expect(clientRows.cnt).toBe(15);
    db.close();
  });

  it('navigates rate tightening, credit stress, and issuer downgrade episodes with zero compliance breaches', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260777, clientCount: 20, totalDays: 360 });

    // Crosses Day 90 (RATE_HIKE), Day 240 (CREDIT_STRESS), Day 310 (ISSUER_DOWNGRADE)
    const sim = advanceSimulationDays(db, 340, { autoRebalance: true });
    expect(sim.toDay).toBe(340);
    expect(sim.complianceBreaches).toBe(0);

    const events = db.prepare('SELECT event_type FROM market_events').all() as Array<{ event_type: string }>;
    const types = new Set(events.map((e) => e.event_type));
    expect(types.has('RATE_HIKE')).toBe(true);
    expect(types.has('CREDIT_EVENT')).toBe(true);
    expect(types.has('ISSUER_DOWNGRADE')).toBe(true);
    db.close();
  });
});
