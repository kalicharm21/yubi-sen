import fs from 'fs';
import path from 'path';
import { verifyAuditHashChain } from '../../audit/audit-service.ts';
import { config } from '../../server/config/env.ts';
import { createDatabase } from '../../database/connection.ts';
import { getSimulationStatus } from '../scheduler/simulation-engine.ts';

function main() {
  const db = createDatabase(config.databasePath);
  const sim = getSimulationStatus(db);

  const clientCount = (db.prepare('SELECT COUNT(*) AS cnt FROM clients').get() as { cnt: number }).cnt;
  const mandateCount = (db.prepare('SELECT COUNT(*) AS cnt FROM mandates').get() as { cnt: number }).cnt;
  const negativeCash = (
    db.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts WHERE available_cash < -0.001 OR reserved_cash < -0.001 OR total_cash < -0.001').get() as {
      cnt: number;
    }
  ).cnt;
  const negativeHoldings = (
    db.prepare('SELECT COUNT(*) AS cnt FROM holdings WHERE quantity < 0').get() as { cnt: number }
  ).cnt;
  const unbalancedLedger = db
    .prepare(
      `SELECT tx_group_id, SUM(debit) AS d, SUM(credit) AS c
       FROM ledger_entries
       GROUP BY tx_group_id
       HAVING ABS(SUM(debit) - SUM(credit)) > 0.01`,
    )
    .all();

  const complianceBreaches = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT o.order_id) AS cnt
         FROM orders o
         JOIN compliance_checks c ON c.order_id = o.order_id
         WHERE o.status = 'EXECUTED' AND c.passed = 0`,
      )
      .get() as { cnt: number }
  ).cnt;

  const duplicateIdem = db
    .prepare('SELECT idempotency_key, COUNT(*) AS cnt FROM orders GROUP BY idempotency_key HAVING COUNT(*) > 1')
    .all();

  const cashVsLedgerMismatches = db
    .prepare(
      `SELECT ca.client_id,
              ABS(ca.total_cash - COALESCE(SUM(CASE WHEN le.account_type = 'CASH' THEN le.debit - le.credit ELSE 0 END), 0)) AS diff
       FROM cash_accounts ca
       LEFT JOIN ledger_entries le ON le.client_id = ca.client_id
       GROUP BY ca.client_id
       HAVING diff > 0.05`,
    )
    .all();

  const cashIdentityViolations = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM cash_accounts WHERE ABS(total_cash - (available_cash + reserved_cash)) > 0.01')
      .get() as { cnt: number }
  ).cnt;

  const portfolioHoldingsMismatches = db
    .prepare(
      `SELECT p.client_id
       FROM portfolios p
       LEFT JOIN holdings h ON h.portfolio_id = p.portfolio_id
       GROUP BY p.portfolio_id
       HAVING ABS(p.invested_value - COALESCE(SUM(h.market_value), 0)) > 0.05
           OR ABS(p.accrued_interest_total - COALESCE(SUM(h.accrued_interest), 0)) > 0.05`,
    )
    .all();

  const hashChain = verifyAuditHashChain(db);

  const totalOrders = (db.prepare('SELECT COUNT(*) AS cnt FROM orders').get() as { cnt: number }).cnt;
  const executedOrders = (
    db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'EXECUTED'").get() as { cnt: number }
  ).cnt;
  const rejectedOrders = (
    db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'REJECTED'").get() as { cnt: number }
  ).cnt;
  const totalChecks = (db.prepare('SELECT COUNT(*) AS cnt FROM compliance_checks').get() as { cnt: number }).cnt;
  const coordinationDecisions = (
    db.prepare('SELECT COUNT(*) AS cnt FROM coordination_decisions').get() as { cnt: number }
  ).cnt;

  const report = {
    verifiedAt: new Date().toISOString(),
    simulationDay: sim.currentDay,
    simulationStatus: sim.status,
    seed: sim.seed,
    totalAum: Number(sim.totalAum.toFixed(2)),
    invariants: {
      exactly50Clients: clientCount === 50,
      exactly50Mandates: mandateCount === 50,
      zeroNegativeCashAccounts: negativeCash === 0,
      zeroNegativeHoldings: negativeHoldings === 0,
      doubleEntryLedgerBalanced: unbalancedLedger.length === 0,
      cashAccountsReconciledWithLedger: cashVsLedgerMismatches.length === 0,
      cashAvailablePlusReservedEqualsTotal: cashIdentityViolations === 0,
      portfoliosReconciledWithHoldings: portfolioHoldingsMismatches.length === 0,
      zeroComplianceBreachesInExecutions: complianceBreaches === 0,
      zeroDuplicateIdempotencyKeys: duplicateIdem.length === 0,
      auditHashChainValid: hashChain.valid,
    },
    counts: {
      clientCount,
      mandateCount,
      totalOrders,
      executedOrders,
      rejectedOrders,
      totalComplianceChecks: totalChecks,
      coordinationDecisions,
      auditEvents: hashChain.totalEvents,
    },
  };

  const outPath = path.resolve(process.cwd(), 'data/generated/demo-evaluation-report.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log('Invariant Verification Report:', JSON.stringify(report, null, 2));
  db.close();

  const allPassed = Object.values(report.invariants).every(Boolean);
  if (!allPassed) {
    console.error('FAILED: One or more financial invariants failed verification!');
    process.exit(1);
  }
}

main();
