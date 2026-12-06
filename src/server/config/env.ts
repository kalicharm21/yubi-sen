import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ quiet: true });

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  SERVER_PORT: z.string().optional(),
  PORT: z.string().optional(),
  CORS_ORIGIN: z.string().optional(),
  APP_URL: z.string().optional(),
  DATABASE_PATH: z.string().default('./data/generated/yubi-sentinel.db'),
  SIMULATION_SEED: z.coerce.number().int().positive().default(20260101),
  SIMULATION_START_DATE: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .default('2026-01-01'),
  SIMULATION_DAYS: z.coerce.number().int().positive().default(730),
  GROQ_API_KEY: z.string().optional(),
  GROQ_ENABLED: z.string().optional(),
  GROQ_MODEL: z.string().min(1).default('openai/gpt-oss-20b'),
  GROQ_REVIEW_MODEL: z.string().min(1).default('openai/gpt-oss-20b'),
});

export interface AppConfig {
  port: number;
  nodeEnv: string;
  corsOrigin: string;
  databasePath: string;
  simulationSeed: number;
  simulationStartDate: string;
  simulationDays: number;
  transactionCostBps: number;
  groqApiKey: string | undefined;
  groqConfigured: boolean;
  groqEnabled: boolean;
  groqModel: string;
  groqReviewModel: string;
}

function getCliPortArg(): string | undefined {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  const eqArg = process.argv.find((a) => a.startsWith('--port='));
  return eqArg ? eqArg.split('=')[1] : undefined;
}

function sanitizeGroqKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_GROQ_API_KEY' || trimmed === 'your_groq_api_key_here') {
    return undefined;
  }
  return trimmed;
}

function parseBoolEnv(raw: string | undefined, defaultVal: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultVal;
  const norm = raw.trim().toLowerCase();
  if (['false', '0', 'no', 'off', 'disabled'].includes(norm)) return false;
  if (['true', '1', 'yes', 'on', 'enabled'].includes(norm)) return true;
  return defaultVal;
}

export function loadConfig(): AppConfig {
  const parsed = EnvSchema.safeParse(process.env);
  const env = parsed.success
    ? parsed.data
    : {
        NODE_ENV: process.env.NODE_ENV || 'development',
        SERVER_PORT: process.env.SERVER_PORT,
        PORT: process.env.PORT,
        CORS_ORIGIN: process.env.CORS_ORIGIN,
        APP_URL: process.env.APP_URL,
        DATABASE_PATH: process.env.DATABASE_PATH || './data/generated/yubi-sentinel.db',
        SIMULATION_SEED: Number(process.env.SIMULATION_SEED || 20260101),
        SIMULATION_START_DATE: process.env.SIMULATION_START_DATE || '2026-01-01',
        SIMULATION_DAYS: Number(process.env.SIMULATION_DAYS || 730),
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GROQ_ENABLED: process.env.GROQ_ENABLED,
        GROQ_MODEL: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
        GROQ_REVIEW_MODEL: process.env.GROQ_REVIEW_MODEL || 'openai/gpt-oss-20b',
      };

  const rawPort =
    getCliPortArg() ||
    env.SERVER_PORT ||
    (env.NODE_ENV === 'production' ? env.PORT : undefined) ||
    '3000';
  const port = Number(rawPort);
  const corsOrigin = env.CORS_ORIGIN || env.APP_URL || 'http://localhost:3000';
  const dbPathRaw = env.DATABASE_PATH || './data/generated/yubi-sentinel.db';
  const databasePath =
    dbPathRaw === ':memory:' ? ':memory:' : path.resolve(process.cwd(), dbPathRaw);

  const groqApiKey = sanitizeGroqKey(env.GROQ_API_KEY);
  const groqConfigured = Boolean(groqApiKey);
  const groqEnabled = parseBoolEnv(env.GROQ_ENABLED, true) && groqConfigured;

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    nodeEnv: env.NODE_ENV,
    corsOrigin,
    databasePath,
    simulationSeed:
      Number.isFinite(env.SIMULATION_SEED) && env.SIMULATION_SEED > 0
        ? env.SIMULATION_SEED
        : 20260101,
    simulationStartDate: env.SIMULATION_START_DATE || '2026-01-01',
    simulationDays:
      Number.isFinite(env.SIMULATION_DAYS) && env.SIMULATION_DAYS > 0 ? env.SIMULATION_DAYS : 730,
    transactionCostBps: 5,
    groqApiKey,
    groqConfigured,
    groqEnabled,
    groqModel: env.GROQ_MODEL.trim() || 'openai/gpt-oss-20b',
    groqReviewModel: env.GROQ_REVIEW_MODEL.trim() || 'openai/gpt-oss-20b',
  };
}

export const config = loadConfig();