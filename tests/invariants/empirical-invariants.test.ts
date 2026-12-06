import { describe, expect, it } from 'vitest';
import { orchestrateClientAgentReview } from '../../src/agents/agent-orchestrator.ts';
import { verifyAuditHashChain } from '../../src/audit/audit-service.ts';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import {
  advanceSimulationDays,
  setSimulationSafeHalt,
} from '../../src/simulation/scheduler/simulation-engine.ts';

describe('Empirical System Invariants Across Portfolio, Compliance, Ledger, SAFE_HALT & AI Auditability', () => {
  it('maintains 100% accounting, compliance, hash-chain, and AI audit invariants over 180-day multi-regime run', async () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730, clientCount: 25 });

    const sim = advanceSimulationDays(db, 180, { autoRebalance: true });
    expect(sim.complianceBreaches).toBe(0);

    // Run multi-agent review on 3 sample clients (offline deterministic mode)
    await orchestrateClientAgentReview(db, {
      clientId: 'CLI-001',
      triggerEvent: 'SCHEDULED_COHORT_REVIEW',
      simDay: 180,
      asOfDate: '2026-06-30',
      executeProposals: true,
    });

    // Engage SAFE_HALT and ensure advanceSimulationDays executes zero orders
    setSimulationSafeHalt(db, true, 'Invariant SAFE_HALT verification');
    const haltedStep = advanceSimulationDays(db, 10, { autoRebalance: true });
    expect(haltedStep.daysAdvanced).toBe(0);
    expect(haltedStep.ordersExecuted).toBe(0);

    // 1. Ledger double-entry balance
    const unbalanced = db
      .prepare(
        `SELECT tx_group_id FROM ledger_entries GROUP BY tx_group_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.01`,
      )
      .all();
    expect(unbalanced).toHaveLength(0);

    // 2. Cash accounts vs CASH ledger reconciliation
    const cashMismatches = db
      .prepare(
        `SELECT ca.client_id
         FROM cash_accounts ca
         LEFT JOIN ledger_entries le ON le.client_id = ca.client_id
         GROUP BY ca.client_id
         HAVING ABS(ca.total_cash - COALESCE(SUM(CASE WHEN le.account_type = 'CASH' THEN le.debit - le.credit ELSE 0 END), 0)) > 0.05`,
      )
      .all();
    expect(cashMismatches).toHaveLength(0);

    // 3. Zero executed compliance breaches
    const breaches = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT o.order_id) AS cnt
           FROM orders o JOIN compliance_checks c ON c.order_id = o.order_id
           WHERE o.status = 'EXECUTED' AND c.passed = 0`,
        )
        .get() as { cnt: number }
    ).cnt;
    expect(breaches).toBe(0);

    // 4. Every AI recommendation maps to a real persisted ai_invocations row
    const orphanRecs = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM agent_recommendations r
           LEFT JOIN ai_invocations i ON i.invocation_id = r.invocation_id
           WHERE i.invocation_id IS NULL`,
        )
        .get() as { cnt: number }
    ).cnt;
    expect(orphanRecs).toBe(0);

    // 5. Cryptographic audit hash-chain integrity
    const hashChain = verifyAuditHashChain(db);
    expect(hashChain.valid).toBe(true);
    expect(hashChain.totalEvents).toBeGreaterThan(20);
    db.close();
  });
});
