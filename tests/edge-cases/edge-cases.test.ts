import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import { submitAndProcessOrder } from '../../src/engines/execution/execution-engine.ts';
import { advanceSimulationDays } from '../../src/simulation/scheduler/simulation-engine.ts';

describe('Financial Edge Cases & Boundary Conditions', () => {
  it('blocks SELL orders on zero holdings cleanly with RULE_06_CASH_AVAILABILITY', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, clientCount: 10 });

    // Remove all holdings for CLI-001 to simulate zero-holding cash account
    db.prepare('DELETE FROM holdings WHERE client_id = ?').run('CLI-001');

    const res = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: 'INST-TBILL-180D',
      side: 'SELL',
      quantity: 10,
      executeImmediately: true,
    });

    expect(res.order.status).toBe('REJECTED');
    expect(res.execution).toBeNull();
    expect(res.compliance.failedRuleIds).toContain('RULE_06_CASH_AVAILABILITY');
    db.close();
  });

  it('rejects orders against MATURED instruments and blocks stale market pricing (RULE_09_DATA_FRESHNESS)', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, clientCount: 10 });

    // Mark T-Bill as MATURED
    db.prepare("UPDATE instruments SET status = 'MATURED' WHERE instrument_id = 'INST-TBILL-180D'").run();
    const maturedRes = submitAndProcessOrder(db, {
      clientId: 'CLI-002',
      instrumentId: 'INST-TBILL-180D',
      side: 'BUY',
      quantity: 2,
      executeImmediately: true,
    });
    expect(maturedRes.order.status).toBe('REJECTED');
    expect(maturedRes.compliance.failedRuleIds).toContain('RULE_08_INSTRUMENT_VALIDITY');

    // Simulate stale portfolio valuation day (portfolio as_of_day lagging simulation current_day by 5 days)
    db.prepare('UPDATE simulation_runs SET current_day = 5').run();
    const staleRes = submitAndProcessOrder(db, {
      clientId: 'CLI-002',
      instrumentId: 'INST-GSEC-2026B',
      side: 'BUY',
      quantity: 2,
      executeImmediately: true,
    });
    expect(staleRes.order.status).toBe('REJECTED');
    expect(staleRes.compliance.failedRuleIds).toContain('RULE_09_DATA_FRESHNESS');
    db.close();
  });

  it('handles bond maturities, issuer downgrades mid-hold, and scheduled withdrawals without negative cash or breaches', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, clientCount: 15 });

    // Advance past Day 70-155 (CP maturities + withdrawals) and past Day 310 (Piramal downgrade)
    const step = advanceSimulationDays(db, 320, { autoRebalance: true });
    expect(step.maturitiesProcessed).toBeGreaterThan(0);
    expect(step.withdrawalsProcessed).toBeGreaterThan(0);
    expect(step.couponsProcessed).toBeGreaterThan(0);
    expect(step.complianceBreaches).toBe(0);

    const negCash = (
      db.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts WHERE available_cash < -0.001').get() as {
        cnt: number;
      }
    ).cnt;
    expect(negCash).toBe(0);
    db.close();
  });

  it('blocks BUY trades exceeding available cash or breaching minimum cash reserve floor', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, clientCount: 5 });

    const oversized = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: 'INST-GSEC-2026B',
      side: 'BUY',
      quantity: 500_000,
      executeImmediately: true,
    });
    expect(oversized.order.status).toBe('REJECTED');
    expect(oversized.compliance.failedRuleIds).toContain('RULE_06_CASH_AVAILABILITY');
    db.close();
  });
});
