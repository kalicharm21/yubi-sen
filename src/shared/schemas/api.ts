import { z } from 'zod';
import {
  CLIENT_ARCHETYPES,
  CREDIT_RATINGS,
  INSTRUMENT_TYPES,
  ORDER_SIDES,
  ORDER_STATUSES,
  SECTORS,
} from '../constants/financial.ts';

export const CreateOrderSchema = z.object({
  clientId: z.string().min(3).max(64),
  instrumentId: z.string().min(3).max(64),
  side: z.enum(ORDER_SIDES),
  quantity: z.number().int().positive().max(1_000_000),
  limitPrice: z.number().positive().finite().nullable().optional(),
  idempotencyKey: z.string().min(6).max(128).optional(),
  executeImmediately: z.boolean().optional().default(true),
});

export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export const ClientFilterSchema = z.object({
  search: z.string().max(120).optional(),
  archetype: z.enum(CLIENT_ARCHETYPES).optional(),
  minRating: z.enum(CREDIT_RATINGS).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export const InstrumentFilterSchema = z.object({
  search: z.string().max(120).optional(),
  type: z.enum(INSTRUMENT_TYPES).optional(),
  sector: z.enum(SECTORS).optional(),
  rating: z.enum(CREDIT_RATINGS).optional(),
  status: z.enum(['ACTIVE', 'MATURED', 'SUSPENDED', 'DEFAULTED']).optional(),
});

export const OrderFilterSchema = z.object({
  clientId: z.string().optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  side: z.enum(ORDER_SIDES).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100),
});

export const SimulationStepSchema = z.object({
  days: z.number().int().min(1).max(730).optional().default(1),
  autoRebalance: z.boolean().optional().default(true),
});

export const SimulationStartSchema = z.object({
  seed: z.number().int().positive().optional(),
  daysPerTick: z.number().int().min(1).max(30).optional().default(5),
});

export const SimulationResetSchema = z.object({
  seed: z.number().int().positive().optional(),
});

export const UpdateMandateSchema = z.object({
  allowedAssetClasses: z.array(z.enum(INSTRUMENT_TYPES)).min(1),
  minCreditRating: z.enum(CREDIT_RATINGS),
  maxIssuerExposure: z.number().min(0.02).max(1),
  maxSectorExposure: z.number().min(0.05).max(1),
  minDuration: z.number().min(0).max(20),
  maxDuration: z.number().min(0.1).max(30),
  minLiquidityScore: z.number().min(0).max(100),
  minCashReservePct: z.number().min(0.01).max(0.8),
  maxConcentration: z.number().min(0.02).max(1),
  excludedIssuers: z.array(z.string()).optional(),
});

export const StressTestRequestSchema = z.object({
  clientId: z.string().optional(),
  scenarioType: z.enum([
    'RATE_HIKE_100BPS',
    'RATE_HIKE_200BPS',
    'RATE_CUT_100BPS',
    'ISSUER_DOWNGRADE',
    'CREDIT_SPREAD_WIDENING',
    'LIQUIDITY_DETERIORATION',
    'MARKET_PRICE_SHOCK',
    'CLIENT_WITHDRAWAL_15PCT',
  ]),
  targetIssuerId: z.string().optional(),
});

export const OptimiseRequestSchema = z.object({
  clientId: z.string().min(3),
  riskAversion: z.number().min(0.1).max(20).optional().default(3.0),
  maxTurnoverPct: z.number().min(0.05).max(1.0).optional().default(0.35),
  executeTrades: z.boolean().optional().default(false),
});

export const SafeHaltRequestSchema = z.object({
  active: z.boolean(),
  reason: z.string().min(3).max(240).optional().default('Operator systemic risk circuit breaker'),
});

export const AiReviewClientRequestSchema = z.object({
  triggerEvent: z
    .enum(['MANUAL_CLIENT_REVIEW', 'CREDIT_DOWNGRADE', 'LIQUIDITY_STRESS', 'SCHEDULED_COHORT_REVIEW'])
    .optional()
    .default('MANUAL_CLIENT_REVIEW'),
  executeProposals: z.boolean().optional().default(false),
});

