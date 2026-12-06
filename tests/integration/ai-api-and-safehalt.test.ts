import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/database/connection.ts';
import { createApp } from '../../src/server/index.ts';

describe('AI Health/Activity Endpoints & SAFE_HALT Circuit Breaker Integration', () => {
  let server: http.Server;
  let baseUrl: string;
  let db: ReturnType<typeof createDatabase>;
  let prevGroqKey: string | undefined;

  beforeAll(async () => {
    prevGroqKey = process.env.GROQ_API_KEY;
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
    if (prevGroqKey !== undefined) {
      process.env.GROQ_API_KEY = prevGroqKey;
    }
  });

  it('reports Groq health cleanly without ever exposing secret API key fields', async () => {
    const healthRes = await fetch(`${baseUrl}/api/v1/ai/health`);
    expect(healthRes.status).toBe(200);
    const bodyText = await healthRes.text();
    const health = JSON.parse(bodyText) as Record<string, unknown>;

    expect(health.provider).toBe('groq');
    expect(health.configured).toBe(false);
    expect(health.enabled).toBe(false);
    expect(health.connectionStatus).toBe('UNCONFIGURED');
    expect(health.model).toBe('openai/gpt-oss-20b');
    expect(health.reviewModel).toBe('openai/gpt-oss-20b');
    expect(bodyText.toLowerCase()).not.toContain('gsk_');
    expect(health).not.toHaveProperty('apiKey');
    expect(health).not.toHaveProperty('groqApiKey');
  });

  it('runs deterministic 5-agent client review offline and persists invocation and recommendation logs', async () => {
    const reviewRes = await fetch(`${baseUrl}/api/v1/ai/review-client/CLI-001`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ triggerEvent: 'MANUAL_CLIENT_REVIEW', executeProposals: false }),
    });
    expect(reviewRes.status).toBe(200);
    const reviewBody = await reviewRes.json();
    expect(reviewBody.clientId).toBe('CLI-001');
    expect(reviewBody.recommendationsPersisted).toBeGreaterThanOrEqual(1);

    const activity = await fetch(`${baseUrl}/api/v1/ai/activity`).then((r) => r.json());
    expect(activity.agentRoles).toHaveLength(5);
    expect(activity.invocations.length).toBeGreaterThanOrEqual(5);
    expect(activity.recommendations.length).toBeGreaterThanOrEqual(1);
    expect(activity.summary.totalTokens).toBe(0);
    expect(activity.invocations.every((inv: { status: string }) => inv.status === 'FALLBACK')).toBe(true);
  });

  it('enforces systemic SAFE_HALT circuit breaker blocking both orders and simulation advance', async () => {
    const haltRes = await fetch(`${baseUrl}/api/v1/simulation/safe-halt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: true, reason: 'Integration test systemic pause' }),
    });
    expect(haltRes.status).toBe(200);
    const haltBody = await haltRes.json();
    expect(haltBody.status).toBe('SAFE_HALT');

    // Attempt order during SAFE_HALT -> must be REJECTED (422) by RULE_13_SYSTEM_SAFE_HALT
    const orderRes = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: 'CLI-022',
        instrumentId: 'INST-TBILL-180D',
        side: 'BUY',
        quantity: 2,
        executeImmediately: true,
      }),
    });
    expect(orderRes.status).toBe(422);
    const orderBody = await orderRes.json();
    expect(orderBody.order.status).toBe('REJECTED');
    expect(orderBody.compliance.failedRuleIds).toContain('RULE_13_SYSTEM_SAFE_HALT');

    // Attempt step during SAFE_HALT -> 0 days advanced
    const stepRes = await fetch(`${baseUrl}/api/v1/simulation/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 5 }),
    }).then((r) => r.json());
    expect(stepRes.summary.daysAdvanced).toBe(0);
    expect(stepRes.status.status).toBe('SAFE_HALT');

    // Clear SAFE_HALT -> orders & simulation work again
    const clearRes = await fetch(`${baseUrl}/api/v1/simulation/safe-halt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: false, reason: 'Circuit breaker cleared' }),
    }).then((r) => r.json());
    expect(clearRes.status).toBe('PAUSED');
  });
});
