import fs from 'fs';
import path from 'path';
import { orchestrateClientAgentReview } from '../../agents/agent-orchestrator.ts';
import { groqProvider } from '../../ai/groq-provider.ts';
import { verifyAuditHashChain } from '../../audit/audit-service.ts';
import { createDatabase } from '../../database/connection.ts';
import { seedDatabase } from '../../database/seed-data.ts';
import { loadConfig } from '../../server/config/env.ts';
import { advanceSimulationDays, getSimulationStatus } from '../scheduler/simulation-engine.ts';

async function main() {
  const tStart = performance.now();
  const cfg = loadConfig();
  const evalDbPath = path.resolve(
    process.cwd(),
    process.env.EVAL_DATABASE_PATH || './data/eval/yubi-sentinel-eval.db',
  );
  const reportPath = path.resolve(process.cwd(), './data/eval/evaluation-report.json');

  // Remove any previous isolated evaluation DB artifacts
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${evalDbPath}${suffix}`;
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }

  const db = createDatabase(evalDbPath);
  try {
    const seedSummary = seedDatabase(db, {
      seed: cfg.simulationSeed,
      startDate: cfg.simulationStartDate,
      totalDays: cfg.simulationDays,
      clientCount: 50,
    });

    const simResult = advanceSimulationDays(db, cfg.simulationDays, { autoRebalance: true });
    const simStatus = getSimulationStatus(db);

    // Run representative multi-agent cohort review (live Groq if enabled & configured, else offline deterministic)
    const sampleClients = ['CLI-001', 'CLI-011', 'CLI-021', 'CLI-031', 'CLI-041'];
    for (const cid of sampleClients) {
      await orchestrateClientAgentReview(db, {
        clientId: cid,
        triggerEvent: 'SCHEDULED_COHORT_REVIEW',
        simDay: simStatus.currentDay,
        asOfDate: simStatus.currentDate,
        executeProposals: false,
      });
    }

    const aiHealth = await groqProvider.getHealthStatus(db, {
      liveProbe: cfg.groqConfigured && cfg.groqEnabled,
    });

    const clientCount = (db.prepare('SELECT COUNT(*) AS cnt FROM clients').get() as { cnt: number }).cnt;
    const mandateCount = (db.prepare('SELECT COUNT(*) AS cnt FROM mandates').get() as { cnt: number }).cnt;
    const negativeCash = (
      db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM cash_accounts WHERE available_cash < -0.001 OR reserved_cash < -0.001 OR total_cash < -0.001',
        )
        .get() as { cnt: number }
    ).cnt;
    const negativeHoldings = (
      db.prepare('SELECT COUNT(*) AS cnt FROM holdings WHERE quantity < 0').get() as { cnt: number }
    ).cnt;
    const unbalancedLedger = db
      .prepare(
        `SELECT tx_group_id FROM ledger_entries GROUP BY tx_group_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.01`,
      )
      .all();
    const complianceBreaches = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT o.order_id) AS cnt
           FROM orders o JOIN compliance_checks c ON c.order_id = o.order_id
           WHERE o.status = 'EXECUTED' AND c.passed = 0`,
        )
        .get() as { cnt: number }
    ).cnt;
    const duplicateIdem = db
      .prepare('SELECT idempotency_key FROM orders GROUP BY idempotency_key HAVING COUNT(*) > 1')
      .all();
    const cashVsLedgerMismatches = db
      .prepare(
        `SELECT ca.client_id
         FROM cash_accounts ca
         LEFT JOIN ledger_entries le ON le.client_id = ca.client_id
         GROUP BY ca.client_id
         HAVING ABS(ca.total_cash - COALESCE(SUM(CASE WHEN le.account_type = 'CASH' THEN le.debit - le.credit ELSE 0 END), 0)) > 0.05`,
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
    const orphanRecommendations = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM agent_recommendations r
           LEFT JOIN ai_invocations i ON i.invocation_id = r.invocation_id
           WHERE i.invocation_id IS NULL`,
        )
        .get() as { cnt: number }
    ).cnt;

    const hashChain = verifyAuditHashChain(db);
    const ordersExecuted = (
      db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'EXECUTED'").get() as { cnt: number }
    ).cnt;
    const ordersRejected = (
      db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'REJECTED'").get() as { cnt: number }
    ).cnt;
    const totalChecks = (
      db.prepare('SELECT COUNT(*) AS cnt FROM compliance_checks').get() as { cnt: number }
    ).cnt;

    const elapsedMs = Number((performance.now() - tStart).toFixed(2));
    const invariants = {
      exactly50Clients: clientCount === 50,
      exactly50Mandates: mandateCount === 50,
      completed730Days: simStatus.currentDay === cfg.simulationDays && simStatus.status === 'COMPLETED',
      zeroNegativeCashAccounts: negativeCash === 0,
      zeroNegativeHoldings: negativeHoldings === 0,
      doubleEntryLedgerBalanced: unbalancedLedger.length === 0,
      cashAccountsReconciledWithLedger: cashVsLedgerMismatches.length === 0,
      cashAvailablePlusReservedEqualsTotal: cashIdentityViolations === 0,
      portfoliosReconciledWithHoldings: portfolioHoldingsMismatches.length === 0,
      zeroComplianceBreachesInExecutions: complianceBreaches === 0,
      zeroDuplicateIdempotencyKeys: duplicateIdem.length === 0,
      auditHashChainValid: hashChain.valid,
      agentAuditabilityValid: orphanRecommendations === 0,
      completedWithin180Seconds: elapsedMs < 180_000,
    };

    const report = {
      evaluatedAt: new Date().toISOString(),
      mode: aiHealth.enabled ? 'LIVE_GROQ_AI' : 'OFFLINE_DETERMINISTIC',
      isolatedDatabasePath: evalDbPath,
      seed: seedSummary.seed,
      simulationDays: simStatus.currentDay,
      runtimeMs: elapsedMs,
      simulationStepMs: simResult.elapsedMs,
      totalAum: Number(simStatus.totalAum.toFixed(2)),
      ordersExecuted,
      ordersRejected,
      totalComplianceChecks: totalChecks,
      auditEvents: hashChain.totalEvents,
      aiHealth: {
        provider: aiHealth.provider,
        configured: aiHealth.configured,
        enabled: aiHealth.enabled,
        model: aiHealth.model,
        reviewModel: aiHealth.reviewModel,
        connectionStatus: aiHealth.connectionStatus,
        totalInvocations: aiHealth.totalInvocations,
        successfulAiInvocations: aiHealth.successfulAiInvocations,
        fallbackInvocations: aiHealth.fallbackInvocations,
      },
      invariants,
    };

    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    const allPassed = Object.values(invariants).every(Boolean);
    if (!allPassed) {
      console.error('EVALUATION FAILED: One or more invariants returned false.');
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Evaluation crashed:', err);
  process.exit(1);
});
