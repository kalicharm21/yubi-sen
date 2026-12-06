import type { Instrument, MandateVersion, SimulationStatus } from '../../shared/types/domain.ts';
import type {
  AiActivityResponse,
  AiClientReviewResponse,
  AiHealthResponse,
  AuditEventsResponse,
  ClientListItem,
  ClientPortfolioResponse,
  ComplianceOverviewResponse,
  InstrumentPricingResponse,
  LiquidityOverviewResponse,
  OptimiseResponse,
  OrderListItem,
  OrderSubmitResponse,
  PortfolioSummaryResponse,
  RiskOverviewResponse,
  SimulationEventsResponse,
  StressTestResponse,
} from '../types/api.ts';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly data?: unknown;

  constructor(message: string, status: number, code: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errObj = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiClientError(
      errObj?.message || `HTTP ${res.status} error`,
      res.status,
      errObj?.code || 'HTTP_ERROR',
      parsed,
    );
  }

  return parsed as T;
}

export const apiClient = {
  getSummary: () => requestJson<PortfolioSummaryResponse>('/api/v1/portfolios/summary'),

  getClients: (params?: { search?: string; archetype?: string; minRating?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.archetype) qs.set('archetype', params.archetype);
    if (params?.minRating) qs.set('minRating', params.minRating);
    qs.set('limit', '100');
    return requestJson<{ total: number; clients: ClientListItem[] }>(`/api/v1/clients?${qs.toString()}`);
  },

  getClientPortfolio: (clientId: string) =>
    requestJson<ClientPortfolioResponse>(`/api/v1/clients/${encodeURIComponent(clientId)}/portfolio`),

  getClientMandate: (clientId: string) =>
    requestJson<{ activeMandate: MandateVersion; history: MandateVersion[] }>(
      `/api/v1/clients/${encodeURIComponent(clientId)}/mandate`,
    ),

  updateClientMandate: (
    clientId: string,
    payload: {
      allowedAssetClasses: string[];
      minCreditRating: string;
      maxIssuerExposure: number;
      maxSectorExposure: number;
      minDuration: number;
      maxDuration: number;
      minLiquidityScore: number;
      minCashReservePct: number;
      maxConcentration: number;
      excludedIssuers?: string[];
    },
  ) =>
    requestJson<{ newMandate: MandateVersion; invalidatedOrderCount: number }>(
      `/api/v1/clients/${encodeURIComponent(clientId)}/mandate`,
      { method: 'PUT', body: JSON.stringify(payload) },
    ),

  optimiseClient: (clientId: string, executeTrades: boolean) =>
    requestJson<OptimiseResponse>(`/api/v1/clients/${encodeURIComponent(clientId)}/optimise`, {
      method: 'POST',
      body: JSON.stringify({ executeTrades }),
    }),

  getInstruments: (params?: { search?: string; type?: string; sector?: string; rating?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.type) qs.set('type', params.type);
    if (params?.sector) qs.set('sector', params.sector);
    if (params?.rating) qs.set('rating', params.rating);
    if (params?.status) qs.set('status', params.status);
    return requestJson<{ total: number; instruments: Instrument[] }>(`/api/v1/instruments?${qs.toString()}`);
  },

  getInstrumentPricing: (instrumentId: string) =>
    requestJson<InstrumentPricingResponse>(`/api/v1/instruments/${encodeURIComponent(instrumentId)}/pricing`),

  getRiskOverview: () => requestJson<RiskOverviewResponse>('/api/v1/risk/overview'),

  runStressTest: (payload: { scenarioType: string; clientId?: string }) =>
    requestJson<StressTestResponse>('/api/v1/risk/stress-test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getLiquidityOverview: () => requestJson<LiquidityOverviewResponse>('/api/v1/liquidity/overview'),

  getComplianceOverview: () => requestJson<ComplianceOverviewResponse>('/api/v1/compliance/overview'),

  getOrders: (params?: { clientId?: string; status?: string; side?: string }) => {
    const qs = new URLSearchParams();
    if (params?.clientId) qs.set('clientId', params.clientId);
    if (params?.status) qs.set('status', params.status);
    if (params?.side) qs.set('side', params.side);
    qs.set('limit', '200');
    return requestJson<{ total: number; orders: OrderListItem[] }>(`/api/v1/orders?${qs.toString()}`);
  },

  submitOrder: async (payload: {
    clientId: string;
    instrumentId: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    limitPrice?: number | null;
    idempotencyKey?: string;
    executeImmediately?: boolean;
  }): Promise<{ status: number; data: OrderSubmitResponse }> => {
    const res = await fetch('/api/v1/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as OrderSubmitResponse;
    if (!res.ok && res.status !== 422) {
      throw new ApiClientError('Order submission failed', res.status, 'ORDER_ERROR', data);
    }
    return { status: res.status, data };
  },

  getSimulationStatus: () =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/status'),

  startSimulation: (daysPerTick = 5) =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/start', {
      method: 'POST',
      body: JSON.stringify({ daysPerTick }),
    }),

  pauseSimulation: () =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/pause', {
      method: 'POST',
    }),

  resumeSimulation: () =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/resume', {
      method: 'POST',
    }),

  resetSimulation: (seed?: number) =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/reset', {
      method: 'POST',
      body: JSON.stringify(seed ? { seed } : {}),
    }),

  stepSimulation: (days: number) =>
    requestJson<{ summary: Record<string, unknown>; status: SimulationStatus }>('/api/v1/simulation/step', {
      method: 'POST',
      body: JSON.stringify({ days, autoRebalance: true }),
    }),

  getSimulationEvents: () => requestJson<SimulationEventsResponse>('/api/v1/simulation/events'),

  setSafeHalt: (active: boolean, reason?: string) =>
    requestJson<SimulationStatus & { backgroundLoopActive: boolean }>('/api/v1/simulation/safe-halt', {
      method: 'POST',
      body: JSON.stringify({ active, reason }),
    }),

  getAuditEvents: (clientId?: string) => {
    const qs = new URLSearchParams({ limit: '150' });
    if (clientId) qs.set('clientId', clientId);
    return requestJson<AuditEventsResponse>(`/api/v1/audit/events?${qs.toString()}`);
  },

  getAiHealth: (probe = false) =>
    requestJson<AiHealthResponse>(`/api/v1/ai/health${probe ? '?probe=true' : ''}`),

  getAiActivity: (clientId?: string) => {
    const qs = new URLSearchParams({ limit: '100' });
    if (clientId) qs.set('clientId', clientId);
    return requestJson<AiActivityResponse>(`/api/v1/ai/activity?${qs.toString()}`);
  },

  reviewClientWithAgents: (clientId: string, executeProposals = false) =>
    requestJson<AiClientReviewResponse>(`/api/v1/ai/review-client/${encodeURIComponent(clientId)}`, {
      method: 'POST',
      body: JSON.stringify({ triggerEvent: 'MANUAL_CLIENT_REVIEW', executeProposals }),
    }),
};
