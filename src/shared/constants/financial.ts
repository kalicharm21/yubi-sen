export const CREDIT_RATINGS = [
  'AAA',
  'AA+',
  'AA',
  'AA-',
  'A+',
  'A',
  'A-',
  'BBB+',
  'BBB',
  'BBB-',
  'BB+',
  'BB',
  'D',
] as const;

export type CreditRating = (typeof CREDIT_RATINGS)[number];

export const CREDIT_RATING_RANK: Record<CreditRating, number> = {
  AAA: 1,
  'AA+': 2,
  AA: 3,
  'AA-': 4,
  'A+': 5,
  A: 6,
  'A-': 7,
  'BBB+': 8,
  BBB: 9,
  'BBB-': 10,
  'BB+': 11,
  BB: 12,
  D: 13,
};

export const CREDIT_RATING_SPREAD_BPS: Record<CreditRating, number> = {
  AAA: 35,
  'AA+': 55,
  AA: 75,
  'AA-': 95,
  'A+': 125,
  A: 155,
  'A-': 190,
  'BBB+': 235,
  BBB: 285,
  'BBB-': 350,
  'BB+': 480,
  BB: 620,
  D: 1500,
};

export const CREDIT_RATING_ANNUAL_VOL: Record<CreditRating, number> = {
  AAA: 0.025,
  'AA+': 0.030,
  AA: 0.036,
  'AA-': 0.042,
  'A+': 0.050,
  A: 0.058,
  'A-': 0.068,
  'BBB+': 0.080,
  BBB: 0.095,
  'BBB-': 0.115,
  'BB+': 0.145,
  BB: 0.180,
  D: 0.350,
};

export const INSTRUMENT_TYPES = [
  'GSEC',
  'CORPORATE_BOND',
  'NCD',
  'COMMERCIAL_PAPER',
] as const;

export type InstrumentType = (typeof INSTRUMENT_TYPES)[number];

export const SECTORS = [
  'Sovereign',
  'Banking & Finance',
  'Infrastructure',
  'Energy & Utilities',
  'Manufacturing',
  'Telecom & Tech',
  'Healthcare',
] as const;

export type Sector = (typeof SECTORS)[number];

export const DAY_COUNT_CONVENTIONS = ['ACT/365', 'ACT/360', '30/360'] as const;
export type DayCountConvention = (typeof DAY_COUNT_CONVENTIONS)[number];

export const CLIENT_ARCHETYPES = [
  'Conservative',
  'Income-focused',
  'Balanced',
  'Growth-oriented',
  'Liquidity-focused',
] as const;

export type ClientArchetype = (typeof CLIENT_ARCHETYPES)[number];

export const ORDER_STATUSES = [
  'DRAFT',
  'PROPOSED',
  'VALIDATING',
  'APPROVED',
  'EXECUTED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_SIDES = ['BUY', 'SELL'] as const;
export type OrderSide = (typeof ORDER_SIDES)[number];

export const INSTRUMENT_STATUSES = ['ACTIVE', 'MATURED', 'SUSPENDED', 'DEFAULTED'] as const;
export type InstrumentStatus = (typeof INSTRUMENT_STATUSES)[number];

export const TRANSACTION_COST_BPS = 5; // 5 bps = 0.05%
export const DEFAULT_SIMULATION_DAYS = 730;
export const DEFAULT_SIMULATION_SEED = 20260101;
export const DEFAULT_SIMULATION_START_DATE = '2026-01-01';
export const TOTAL_CLIENT_COUNT = 50;
export const BASE_BENCHMARK_RATE = 0.065; // 6.50%
