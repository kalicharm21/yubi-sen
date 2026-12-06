import { describe, expect, it } from 'vitest';
import { orchestrateClientAgentReview } from '../../src/agents/agent-orchestrator.ts';
import { groqProvider } from '../../src/ai/groq-provider.ts';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import { loadConfig } from '../../src/server/config/env.ts';

const cfg = loadConfig();
const runLiveGroq = cfg.groqConfigured && cfg.groqEnabled;

describe('Live Groq API Verification (Gated on Real GROQ_API_KEY)', () => {
  it.skipIf(!runLiveGroq)(
    'verifies live Groq model catalog and executes real 5-agent client review with non-zero tokens',
    async () => {
      const models = await groqProvider.verifyAvailableModels(true);
      expect(models.error).toBeNull();
      expect(models.availableModels.length).toBeGreaterThan(0);
      expect(models.availableModels).toContain(cfg.groqModel);
      expect(models.availableModels).toContain(cfg.groqReviewModel);

      const db = createDatabase(':memory:');
      seedDatabase(db, { seed: 20260101, clientCount: 10 });

      const review = await orchestrateClientAgentReview(db, {
        clientId: 'CLI-001',
        triggerEvent: 'MANUAL_CLIENT_REVIEW',
        simDay: 0,
        asOfDate: '2026-01-01',
        executeProposals: false,
      });

      expect(review.mandateAgent.source).toBe('GROQ_AI');
      expect(review.reviewAgent.source).toBe('GROQ_AI');
      expect(review.mandateAgent.totalTokens).toBeGreaterThan(0);

      const health = await groqProvider.getHealthStatus(db, { liveProbe: false });
      expect(health.connectionStatus).toBe('CONNECTED');
      expect(health.successfulAiInvocations).toBeGreaterThanOrEqual(5);
      db.close();
    },
  );
});
