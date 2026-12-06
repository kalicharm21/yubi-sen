import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import { createApp } from '../../src/server/index.ts';
import { advanceSimulationDays } from '../../src/simulation/scheduler/simulation-engine.ts';

describe('Simulation Regression & Full REST API Integration', () => {
  it('reproduces identical simulation trajectories for identical seeds regardless of step chunking', () => {
    const dbA = createDatabase(':memory:');
    seedDatabase(dbA, { seed: 20260101, totalDays: 730 });
    const runA = advanceSimulationDays(dbA, 30, { autoRebalance: true });

    const dbB = createDatabase(':memory:');
    seedDatabase(dbB, { seed: 20260101, totalDays: 730 });
    const step1 = advanceSimulationDays(dbB, 10, { autoRebalance: true });
    const step2 = advanceSimulationDays(dbB, 10, { autoRebalance: true });
    const step3 = advanceSimulationDays(dbB, 10, { autoRebalance: true });

    expect(step3.totalAum).toBeCloseTo(runA.totalAum, 6);
    expect(step3.benchmarkRate).toBeCloseTo(runA.benchmarkRate, 8);
    expect(step1.couponsProcessed + step2.couponsProcessed + step3.couponsProcessed).toBe(
      runA.couponsProcessed,
    );
    expect(step1.ordersExecuted + step2.ordersExecuted + step3.ordersExecuted).toBe(
      runA.ordersExecuted,
    );
    expect(runA.complianceBreaches).toBe(0);

    dbA.close();
    dbB.close();
  });

  describe('Express REST API Integration (Deterministic Offline Operation — No LLM Keys)', () => {
    let server: http.Server;
    let baseUrl: string;
    let db: ReturnType<typeof createDatabase>;
    let prevGroq: string | undefined;

    beforeAll(async () => {
      prevGroq = process.env.GROQ_API_KEY;
      delete process.env.GROQ_API_KEY;

      db = createDatabase(':memory:');
      const { app } = createApp({ db, autoSeed: true });
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
    });

    it('serves health, summary, 50 clients, instruments, risk, liquidity, compliance, and audit endpoints', async () => {
      const health = await fetch(`${baseUrl}/api/v1/health`).then((r) => r.json());
      expect(health.status).toBe('ok');
      expect(health.clientsCount).toBe(50);

      const summary = await fetch(`${baseUrl}/api/v1/portfolios/summary`).then((r) => r.json());
      expect(summary.totalClients).toBe(50);
      expect(summary.totalAum).toBeGreaterThan(1e9);

      const clientsRes = await fetch(`${baseUrl}/api/v1/clients?limit=100`).then((r) => r.json());
      expect(clientsRes.clients).toHaveLength(50);

      const detail = await fetch(`${baseUrl}/api/v1/clients/CLI-001/portfolio`).then((r) => r.json());
      expect(detail.client.clientId).toBe('CLI-001');
      expect(detail.valuation.holdings.length).toBeGreaterThan(0);

      const instruments = await fetch(`${baseUrl}/api/v1/instruments`).then((r) => r.json());
      expect(instruments.instruments.length).toBeGreaterThanOrEqual(40);
      const firstInstId = instruments.instruments[0].instrumentId;

      const pricing = await fetch(`${baseUrl}/api/v1/instruments/${firstInstId}/pricing`).then((r) => r.json());
      expect(pricing.pricing.dirtyPrice).toBeGreaterThan(0);

      const risk = await fetch(`${baseUrl}/api/v1/risk/overview`).then((r) => r.json());
      expect(risk.clients).toHaveLength(50);

      const stress = await fetch(`${baseUrl}/api/v1/risk/stress-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenarioType: 'RATE_HIKE_100BPS', clientId: 'CLI-022' }),
      }).then((r) => r.json());
      expect(stress.impacts).toHaveLength(1);
      expect(stress.impacts[0].pnlImpact).toBeLessThan(0);

      const liquidity = await fetch(`${baseUrl}/api/v1/liquidity/overview`).then((r) => r.json());
      expect(liquidity.clients).toHaveLength(50);

      const compliance = await fetch(`${baseUrl}/api/v1/compliance/overview`).then((r) => r.json());
      expect(compliance.executedComplianceBreaches).toBe(0);

      const audit = await fetch(`${baseUrl}/api/v1/audit/events`).then((r) => r.json());
      expect(audit.hashChain.valid).toBe(true);
      expect(audit.ledgerReconciliation.balanced).toBe(true);
    });

    it('validates Zod schemas (400), blocks unsuitable orders (422), executes valid orders (201), and steps simulation', async () => {
      // Invalid payload -> 400
      const badOrder = await fetch(`${baseUrl}/api/v1/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'CLI-001', instrumentId: 'BAD', side: 'BUY', quantity: -5 }),
      });
      expect(badOrder.status).toBe(400);

      // Unsuitable NCD for Conservative client -> 422 REJECTED
      const instruments = await fetch(`${baseUrl}/api/v1/instruments?type=NCD`).then((r) => r.json());
      const ncdId = instruments.instruments[0].instrumentId;
      const blocked = await fetch(`${baseUrl}/api/v1/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'CLI-001',
          instrumentId: ncdId,
          side: 'BUY',
          quantity: 10,
          executeImmediately: true,
        }),
      });
      expect(blocked.status).toBe(422);
      const blockedBody = await blocked.json();
      expect(blockedBody.order.status).toBe('REJECTED');

      // Valid T-Bill BUY for CLI-022 -> 201 EXECUTED
      const gsecId = 'INST-TBILL-180D';
      const idemKey = 'API-IDEM-001';
      const executed = await fetch(`${baseUrl}/api/v1/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'CLI-022',
          instrumentId: gsecId,
          side: 'BUY',
          quantity: 2,
          idempotencyKey: idemKey,
          executeImmediately: true,
        }),
      });
      expect(executed.status).toBe(201);

      // Idempotent replay -> 200
      const replay = await fetch(`${baseUrl}/api/v1/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'CLI-022',
          instrumentId: gsecId,
          side: 'BUY',
          quantity: 2,
          idempotencyKey: idemKey,
          executeImmediately: true,
        }),
      });
      expect(replay.status).toBe(200);
      const replayBody = await replay.json();
      expect(replayBody.idempotentReplay).toBe(true);

      // Step simulation by 15 days
      const stepRes = await fetch(`${baseUrl}/api/v1/simulation/step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: 15, autoRebalance: true }),
      }).then((r) => r.json());
      expect(stepRes.status.currentDay).toBe(15);
      expect(stepRes.summary.complianceBreaches).toBe(0);
    });
  });
});
