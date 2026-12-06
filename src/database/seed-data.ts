import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import {
  BASE_BENCHMARK_RATE,
  CLIENT_ARCHETYPES,
  CREDIT_RATING_SPREAD_BPS,
  DEFAULT_SIMULATION_SEED,
  DEFAULT_SIMULATION_START_DATE,
  type ClientArchetype,
  type CreditRating,
  type DayCountConvention,
  type InstrumentType,
  type Sector,
} from '../shared/constants/financial.ts';
import type { Holding, Instrument, MandateVersion } from '../shared/types/domain.ts';
import { appendAuditEvent } from '../audit/audit-service.ts';
import { computePolicyHash, deriveAllowedRatings } from '../server/domain/mandates/mandate-engine.ts';
import { priceBondFromYield, type BondSpec } from '../engines/bond-pricing/bond-pricing-engine.ts';
import {
  mapInstrumentRow,
  recordDoubleEntryLedger,
  submitAndProcessOrder,
} from '../engines/execution/execution-engine.ts';
import { optimisePortfolio } from '../engines/portfolio-optimisation/portfolio-optimisation-engine.ts';
import { addDaysUTC } from '../server/shared/dates.ts';
import { SeededPRNG } from '../server/shared/prng.ts';
import { resetAllTables } from './connection.ts';

interface IssuerSeed {
  issuerId: string;
  name: string;
  sector: Sector;
  creditRating: CreditRating;
  sovereignBacked: boolean;
}

const ISSUER_SEEDS: IssuerSeed[] = [
  { issuerId: 'ISS-GOI', name: 'Government of India', sector: 'Sovereign', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-NHAI', name: 'National Highways Authority of India', sector: 'Infrastructure', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-REC', name: 'REC Limited', sector: 'Infrastructure', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-PFC', name: 'Power Finance Corporation', sector: 'Energy & Utilities', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-SBI', name: 'State Bank of India', sector: 'Banking & Finance', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-HDFC', name: 'HDFC Bank Limited', sector: 'Banking & Finance', creditRating: 'AAA', sovereignBacked: false },
  { issuerId: 'ISS-ICICI', name: 'ICICI Bank Limited', sector: 'Banking & Finance', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-KOTAK', name: 'Kotak Mahindra Prime', sector: 'Banking & Finance', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-BAJFIN', name: 'Bajaj Finance Limited', sector: 'Banking & Finance', creditRating: 'AAA', sovereignBacked: false },
  { issuerId: 'ISS-NTPC', name: 'NTPC Limited', sector: 'Energy & Utilities', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-PGCIL', name: 'Power Grid Corporation', sector: 'Energy & Utilities', creditRating: 'AAA', sovereignBacked: true },
  { issuerId: 'ISS-TATAPWR', name: 'Tata Power Company', sector: 'Energy & Utilities', creditRating: 'AA', sovereignBacked: false },
  { issuerId: 'ISS-LTINFRA', name: 'L&T Infrastructure Finance', sector: 'Infrastructure', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-RELIANCE', name: 'Reliance Industries Limited', sector: 'Manufacturing', creditRating: 'AAA', sovereignBacked: false },
  { issuerId: 'ISS-TATASTEEL', name: 'Tata Steel Limited', sector: 'Manufacturing', creditRating: 'AA', sovereignBacked: false },
  { issuerId: 'ISS-HINDALCO', name: 'Hindalco Industries', sector: 'Manufacturing', creditRating: 'AA-', sovereignBacked: false },
  { issuerId: 'ISS-ULTRATECH', name: 'UltraTech Cement', sector: 'Manufacturing', creditRating: 'AAA', sovereignBacked: false },
  { issuerId: 'ISS-AIRTEL', name: 'Bharti Airtel Limited', sector: 'Telecom & Tech', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-WIPRO', name: 'Wipro Treasury Services', sector: 'Telecom & Tech', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-SUNPHARMA', name: 'Sun Pharma Treasury', sector: 'Healthcare', creditRating: 'AA+', sovereignBacked: false },
  { issuerId: 'ISS-APOLLO', name: 'Apollo Hospitals Enterprise', sector: 'Healthcare', creditRating: 'AA', sovereignBacked: false },
  { issuerId: 'ISS-PIRAMAL', name: 'Piramal Enterprises', sector: 'Banking & Finance', creditRating: 'A+', sovereignBacked: false },
  { issuerId: 'ISS-SHRIRAM', name: 'Shriram Finance Limited', sector: 'Banking & Finance', creditRating: 'AA-', sovereignBacked: false },
  { issuerId: 'ISS-JSW', name: 'JSW Energy Limited', sector: 'Energy & Utilities', creditRating: 'A+', sovereignBacked: false },
];

const CLIENT_PREFIXES = [
  'Aarav', 'Vihaan', 'Aditi', 'Nandini', 'Rohan', 'Kavya', 'Siddharth', 'Meera', 'Vikram', 'Ananya',
  'Meridian', 'Sahyadri', 'Deccan', 'Vindhya', 'Kaveri', 'Narmada', 'Gomti', 'Satluj', 'Chambal', 'Tapti',
  'Indus', 'Aravalli', 'Nilgiri', 'Malabar', 'Konkan', 'Coromandel', 'Saurashtra', 'Marwar', 'Kalinga', 'Magadha',
  'Pragati', 'Sankalp', 'Navodaya', 'Uday', 'Shikhar', 'Tarang', 'Aether', 'Crest', 'Vanguardia', 'Pinnacle',
  'Horizon', 'Summit', 'Zenith', 'Banyan', 'Lotus', 'Sterling', 'Harbor', 'Beacon', 'Citadel', 'Cornerstone',
];

const CLIENT_SUFFIXES: Record<ClientArchetype, string[]> = {
  Conservative: ['Endowment', 'Preservation Trust', 'Reserve Fund', 'Pension Foundation', 'Treasury Account'],
  'Income-focused': ['Income Fund', 'Yield Trust', 'Annuity Mandate', 'Distribution Pool', 'Dividend Reserve'],
  Balanced: ['Balanced Portfolio', 'Core Mandate', 'Multi-Term Fund', 'Strategic Account', 'Allocation Trust'],
  'Growth-oriented': ['Total Return Fund', 'Duration Alpha', 'Credit Growth Pool', 'Opportunistic Trust', 'Capital Builder'],
  'Liquidity-focused': ['Liquidity Reserve', 'Cash Management Pool', 'Working Capital Trust', 'Short-Term Treasury', 'Treasury Sweep'],
};

export interface InstrumentBlueprint {
  instrumentId: string;
  isin: string;
  issuerId: string;
  instrumentType: InstrumentType;
  faceValue: number;
  couponRate: number;
  couponFrequency: 0 | 1 | 2 | 4 | 12;
  issueOffsetDays: number;
  maturityDays: number;
  liquidityScore: number;
  availableSupply: number;
  paymentConvention: DayCountConvention;
}

function buildInstrumentBlueprints(): InstrumentBlueprint[] {
  return [
    // G-Secs (Sovereign, varied maturities 180d to 12y, semi-annual)
    { instrumentId: 'INST-GSEC-2026B', isin: 'IN0020240011', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0665, couponFrequency: 2, issueOffsetDays: -540, maturityDays: 240, liquidityScore: 98, availableSupply: 180000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2027A', isin: 'IN0020240029', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0685, couponFrequency: 2, issueOffsetDays: -365, maturityDays: 450, liquidityScore: 97, availableSupply: 200000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2028A', isin: 'IN0020240037', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0705, couponFrequency: 2, issueOffsetDays: -300, maturityDays: 820, liquidityScore: 96, availableSupply: 220000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2029A', isin: 'IN0020240045', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0718, couponFrequency: 2, issueOffsetDays: -240, maturityDays: 1210, liquidityScore: 95, availableSupply: 210000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2031A', isin: 'IN0020240052', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0726, couponFrequency: 2, issueOffsetDays: -180, maturityDays: 1920, liquidityScore: 94, availableSupply: 240000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2033A', isin: 'IN0020240060', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0734, couponFrequency: 2, issueOffsetDays: -120, maturityDays: 2650, liquidityScore: 92, availableSupply: 200000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-GSEC-2036A', isin: 'IN0020240078', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0742, couponFrequency: 2, issueOffsetDays: -90, maturityDays: 3650, liquidityScore: 90, availableSupply: 190000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-TBILL-180D', isin: 'IN0020250085', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -30, maturityDays: 150, liquidityScore: 99, availableSupply: 250000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-TBILL-364D', isin: 'IN0020250093', issuerId: 'ISS-GOI', instrumentType: 'GSEC', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -45, maturityDays: 319, liquidityScore: 99, availableSupply: 240000, paymentConvention: 'ACT/365' },

    // Corporate Bonds (Annual / Semi-Annual / Quarterly across sectors)
    { instrumentId: 'INST-CB-HDFC28', isin: 'INE040A08101', issuerId: 'ISS-HDFC', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0765, couponFrequency: 1, issueOffsetDays: -200, maturityDays: 890, liquidityScore: 88, availableSupply: 140000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-HDFC31', isin: 'INE040A08109', issuerId: 'ISS-HDFC', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0785, couponFrequency: 2, issueOffsetDays: -150, maturityDays: 1950, liquidityScore: 85, availableSupply: 130000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-SBI29', isin: 'INE062A08201', issuerId: 'ISS-SBI', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0755, couponFrequency: 1, issueOffsetDays: -210, maturityDays: 1120, liquidityScore: 90, availableSupply: 150000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-NHAI30', isin: 'INE906B07101', issuerId: 'ISS-NHAI', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0748, couponFrequency: 1, issueOffsetDays: -180, maturityDays: 1520, liquidityScore: 87, availableSupply: 140000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-REC28', isin: 'INE020B08101', issuerId: 'ISS-REC', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0760, couponFrequency: 1, issueOffsetDays: -260, maturityDays: 830, liquidityScore: 86, availableSupply: 135000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-PFC32', isin: 'INE134E08101', issuerId: 'ISS-PFC', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0772, couponFrequency: 2, issueOffsetDays: -110, maturityDays: 2240, liquidityScore: 84, availableSupply: 120000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-NTPC29', isin: 'INE733E07101', issuerId: 'ISS-NTPC', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0745, couponFrequency: 1, issueOffsetDays: -190, maturityDays: 1180, liquidityScore: 85, availableSupply: 125000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-PGCIL31', isin: 'INE752E07101', issuerId: 'ISS-PGCIL', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0752, couponFrequency: 1, issueOffsetDays: -140, maturityDays: 1840, liquidityScore: 83, availableSupply: 115000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-RELIANCE28', isin: 'INE002A08101', issuerId: 'ISS-RELIANCE', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0770, couponFrequency: 1, issueOffsetDays: -170, maturityDays: 920, liquidityScore: 89, availableSupply: 150000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-ULTRATECH29', isin: 'INE481G07101', issuerId: 'ISS-ULTRATECH', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0768, couponFrequency: 1, issueOffsetDays: -130, maturityDays: 1240, liquidityScore: 80, availableSupply: 100000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CB-ICICI30', isin: 'INE090A08101', issuerId: 'ISS-ICICI', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0805, couponFrequency: 2, issueOffsetDays: -160, maturityDays: 1460, liquidityScore: 84, availableSupply: 120000, paymentConvention: '30/360' },
    { instrumentId: 'INST-CB-AIRTEL29', isin: 'INE397D08101', issuerId: 'ISS-AIRTEL', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0815, couponFrequency: 1, issueOffsetDays: -120, maturityDays: 1095, liquidityScore: 81, availableSupply: 110000, paymentConvention: '30/360' },
    { instrumentId: 'INST-CB-SUNPHARMA28', isin: 'INE044A08101', issuerId: 'ISS-SUNPHARMA', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0795, couponFrequency: 1, issueOffsetDays: -100, maturityDays: 780, liquidityScore: 79, availableSupply: 95000, paymentConvention: '30/360' },
    { instrumentId: 'INST-CB-LTINFRA30', isin: 'INE691I07101', issuerId: 'ISS-LTINFRA', instrumentType: 'CORPORATE_BOND', faceValue: 1000, couponRate: 0.0820, couponFrequency: 2, issueOffsetDays: -140, maturityDays: 1580, liquidityScore: 77, availableSupply: 90000, paymentConvention: 'ACT/365' },

    // Non-Convertible Debentures (Higher coupon, quarterly/semi-annual/annual, varied ratings)
    { instrumentId: 'INST-NCD-BAJFIN27', isin: 'INE296A07101', issuerId: 'ISS-BAJFIN', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0810, couponFrequency: 4, issueOffsetDays: -180, maturityDays: 540, liquidityScore: 83, availableSupply: 130000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-BAJFIN29', isin: 'INE296A07109', issuerId: 'ISS-BAJFIN', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0835, couponFrequency: 2, issueOffsetDays: -90, maturityDays: 1150, liquidityScore: 80, availableSupply: 115000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-KOTAK28', isin: 'INE916D07101', issuerId: 'ISS-KOTAK', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0825, couponFrequency: 4, issueOffsetDays: -150, maturityDays: 710, liquidityScore: 78, availableSupply: 100000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-TATAPWR29', isin: 'INE245A08101', issuerId: 'ISS-TATAPWR', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0865, couponFrequency: 2, issueOffsetDays: -120, maturityDays: 1100, liquidityScore: 73, availableSupply: 85000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-TATASTEEL30', isin: 'INE081A08101', issuerId: 'ISS-TATASTEEL', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0880, couponFrequency: 1, issueOffsetDays: -110, maturityDays: 1490, liquidityScore: 71, availableSupply: 80000, paymentConvention: '30/360' },
    { instrumentId: 'INST-NCD-APOLLO28', isin: 'INE437A08101', issuerId: 'ISS-APOLLO', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0855, couponFrequency: 2, issueOffsetDays: -80, maturityDays: 880, liquidityScore: 72, availableSupply: 75000, paymentConvention: '30/360' },
    { instrumentId: 'INST-NCD-HINDALCO29', isin: 'INE038A08101', issuerId: 'ISS-HINDALCO', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0895, couponFrequency: 1, issueOffsetDays: -100, maturityDays: 1050, liquidityScore: 68, availableSupply: 70000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-SHRIRAM28', isin: 'INE721A07101', issuerId: 'ISS-SHRIRAM', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0920, couponFrequency: 4, issueOffsetDays: -90, maturityDays: 690, liquidityScore: 70, availableSupply: 85000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-PIRAMAL28', isin: 'INE140A07101', issuerId: 'ISS-PIRAMAL', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0975, couponFrequency: 4, issueOffsetDays: -60, maturityDays: 760, liquidityScore: 62, availableSupply: 65000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-NCD-JSW29', isin: 'INE121E07101', issuerId: 'ISS-JSW', instrumentType: 'NCD', faceValue: 1000, couponRate: 0.0940, couponFrequency: 2, issueOffsetDays: -75, maturityDays: 1020, liquidityScore: 64, availableSupply: 65000, paymentConvention: 'ACT/365' },

    // Commercial Paper (Short maturity 60d..300d, zero-coupon discounted, ACT/360 or ACT/365)
    { instrumentId: 'INST-CP-HDFC-90D', isin: 'INE040A14101', issuerId: 'ISS-HDFC', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -20, maturityDays: 70, liquidityScore: 95, availableSupply: 180000, paymentConvention: 'ACT/360' },
    { instrumentId: 'INST-CP-BAJFIN-120D', isin: 'INE296A14101', issuerId: 'ISS-BAJFIN', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -15, maturityDays: 105, liquidityScore: 93, availableSupply: 170000, paymentConvention: 'ACT/360' },
    { instrumentId: 'INST-CP-REC-180D', isin: 'INE020B14101', issuerId: 'ISS-REC', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -25, maturityDays: 155, liquidityScore: 94, availableSupply: 175000, paymentConvention: 'ACT/365' },
    { instrumentId: 'INST-CP-RELIANCE-210D', isin: 'INE002A14101', issuerId: 'ISS-RELIANCE', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -10, maturityDays: 200, liquidityScore: 92, availableSupply: 160000, paymentConvention: 'ACT/360' },
    { instrumentId: 'INST-CP-WIPRO-150D', isin: 'INE075A14101', issuerId: 'ISS-WIPRO', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -18, maturityDays: 132, liquidityScore: 89, availableSupply: 140000, paymentConvention: 'ACT/360' },
    { instrumentId: 'INST-CP-ICICI-270D', isin: 'INE090A14101', issuerId: 'ISS-ICICI', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -30, maturityDays: 240, liquidityScore: 90, availableSupply: 150000, paymentConvention: 'ACT/360' },
    { instrumentId: 'INST-CP-NTPC-90D', isin: 'INE733E14101', issuerId: 'ISS-NTPC', instrumentType: 'COMMERCIAL_PAPER', faceValue: 1000, couponRate: 0.0, couponFrequency: 0, issueOffsetDays: -12, maturityDays: 78, liquidityScore: 96, availableSupply: 190000, paymentConvention: 'ACT/365' },
  ];
}

function generateMandateForClient(
  archetype: ClientArchetype,
  indexInArchetype: number,
  rng: SeededPRNG,
): {
  objective: string;
  riskProfile: string;
  horizonYears: number;
  initialCapital: number;
  rebalancingTolerance: number;
  allowedAssetClasses: InstrumentType[];
  minCreditRating: CreditRating;
  maxIssuerExposure: number;
  maxSectorExposure: number;
  excludedIssuers: string[];
  minDuration: number;
  maxDuration: number;
  minLiquidityScore: number;
  minCashReservePct: number;
  maxConcentration: number;
  targetAllocation: Record<InstrumentType, number>;
} {
  const jitter = (base: number, delta: number, min: number, max: number) =>
    Number(Math.min(max, Math.max(min, base + rng.range(-delta, delta))).toFixed(3));

  switch (archetype) {
    case 'Conservative': {
      const minRatings: CreditRating[] = ['AAA', 'AA+', 'AAA', 'AA+', 'AA'];
      return {
        objective: 'Capital preservation with sovereign and prime-grade fixed income stability',
        riskProfile: 'Low',
        horizonYears: 3 + (indexInArchetype % 4),
        initialCapital: Math.round(rng.range(12, 35)) * 1_000_000,
        rebalancingTolerance: jitter(0.03, 0.01, 0.02, 0.05),
        allowedAssetClasses: ['GSEC', 'CORPORATE_BOND', 'COMMERCIAL_PAPER'],
        minCreditRating: minRatings[indexInArchetype % minRatings.length],
        maxIssuerExposure: jitter(0.22, 0.03, 0.16, 0.28),
        maxSectorExposure: jitter(0.55, 0.08, 0.40, 0.70),
        excludedIssuers: indexInArchetype % 3 === 0 ? ['ISS-PIRAMAL', 'ISS-JSW'] : [],
        minDuration: jitter(1.2, 0.3, 0.8, 1.8),
        maxDuration: jitter(3.6, 0.4, 2.8, 4.5),
        minLiquidityScore: Math.round(rng.range(78, 86)),
        minCashReservePct: jitter(0.10, 0.02, 0.06, 0.15),
        maxConcentration: jitter(0.18, 0.03, 0.12, 0.24),
        targetAllocation: {
          GSEC: 0.60,
          CORPORATE_BOND: 0.25,
          NCD: 0.0,
          COMMERCIAL_PAPER: 0.15,
        },
      };
    }
    case 'Income-focused': {
      const minRatings: CreditRating[] = ['AA', 'AA-', 'AA+', 'AA', 'A+'];
      return {
        objective: 'Consistent periodic coupon income with controlled credit diversification',
        riskProfile: 'Moderate',
        horizonYears: 4 + (indexInArchetype % 4),
        initialCapital: Math.round(rng.range(10, 30)) * 1_000_000,
        rebalancingTolerance: jitter(0.035, 0.01, 0.02, 0.06),
        allowedAssetClasses: ['GSEC', 'CORPORATE_BOND', 'NCD'],
        minCreditRating: minRatings[indexInArchetype % minRatings.length],
        maxIssuerExposure: jitter(0.20, 0.03, 0.15, 0.25),
        maxSectorExposure: jitter(0.45, 0.06, 0.35, 0.60),
        excludedIssuers: indexInArchetype % 4 === 0 ? ['ISS-PIRAMAL'] : [],
        minDuration: jitter(1.8, 0.3, 1.2, 2.4),
        maxDuration: jitter(4.8, 0.5, 3.8, 5.8),
        minLiquidityScore: Math.round(rng.range(64, 74)),
        minCashReservePct: jitter(0.06, 0.015, 0.04, 0.10),
        maxConcentration: jitter(0.16, 0.02, 0.12, 0.22),
        targetAllocation: {
          GSEC: 0.25,
          CORPORATE_BOND: 0.45,
          NCD: 0.30,
          COMMERCIAL_PAPER: 0.0,
        },
      };
    }
    case 'Balanced': {
      const minRatings: CreditRating[] = ['AA+', 'AA', 'AA-', 'AA'];
      return {
        objective: 'Balanced total return combining sovereign ballast and high-grade corporate carry',
        riskProfile: 'Moderate-Balanced',
        horizonYears: 5 + (indexInArchetype % 5),
        initialCapital: Math.round(rng.range(15, 42)) * 1_000_000,
        rebalancingTolerance: jitter(0.04, 0.01, 0.025, 0.06),
        allowedAssetClasses: ['GSEC', 'CORPORATE_BOND', 'NCD', 'COMMERCIAL_PAPER'],
        minCreditRating: minRatings[indexInArchetype % minRatings.length],
        maxIssuerExposure: jitter(0.20, 0.03, 0.14, 0.25),
        maxSectorExposure: jitter(0.45, 0.06, 0.35, 0.58),
        excludedIssuers: [],
        minDuration: jitter(2.0, 0.3, 1.4, 2.6),
        maxDuration: jitter(5.2, 0.6, 4.2, 6.2),
        minLiquidityScore: Math.round(rng.range(68, 76)),
        minCashReservePct: jitter(0.07, 0.015, 0.05, 0.11),
        maxConcentration: jitter(0.16, 0.025, 0.12, 0.22),
        targetAllocation: {
          GSEC: 0.35,
          CORPORATE_BOND: 0.35,
          NCD: 0.20,
          COMMERCIAL_PAPER: 0.10,
        },
      };
    }
    case 'Growth-oriented': {
      const minRatings: CreditRating[] = ['AA-', 'A+', 'AA', 'A+'];
      return {
        objective: 'Longer-duration total return and credit spread capture within institutional risk limits',
        riskProfile: 'Growth',
        horizonYears: 6 + (indexInArchetype % 5),
        initialCapital: Math.round(rng.range(18, 50)) * 1_000_000,
        rebalancingTolerance: jitter(0.045, 0.01, 0.03, 0.07),
        allowedAssetClasses: ['GSEC', 'CORPORATE_BOND', 'NCD'],
        minCreditRating: minRatings[indexInArchetype % minRatings.length],
        maxIssuerExposure: jitter(0.22, 0.03, 0.16, 0.28),
        maxSectorExposure: jitter(0.48, 0.06, 0.38, 0.60),
        excludedIssuers: [],
        minDuration: jitter(2.8, 0.4, 2.0, 3.5),
        maxDuration: jitter(7.2, 0.8, 6.0, 8.8),
        minLiquidityScore: Math.round(rng.range(60, 70)),
        minCashReservePct: jitter(0.05, 0.01, 0.03, 0.08),
        maxConcentration: jitter(0.18, 0.03, 0.14, 0.24),
        targetAllocation: {
          GSEC: 0.30,
          CORPORATE_BOND: 0.35,
          NCD: 0.35,
          COMMERCIAL_PAPER: 0.0,
        },
      };
    }
    case 'Liquidity-focused': {
      const minRatings: CreditRating[] = ['AAA', 'AA+', 'AA+', 'AA'];
      return {
        objective: 'Immediate capital liquidity, ultra-low duration volatility, and short-term yield',
        riskProfile: 'Ultra-Low',
        horizonYears: 1 + (indexInArchetype % 2),
        initialCapital: Math.round(rng.range(10, 28)) * 1_000_000,
        rebalancingTolerance: jitter(0.025, 0.008, 0.015, 0.045),
        allowedAssetClasses: ['GSEC', 'COMMERCIAL_PAPER'],
        minCreditRating: minRatings[indexInArchetype % minRatings.length],
        maxIssuerExposure: jitter(0.25, 0.04, 0.18, 0.32),
        maxSectorExposure: jitter(0.65, 0.08, 0.50, 0.80),
        excludedIssuers: [],
        minDuration: 0.1,
        maxDuration: jitter(1.1, 0.2, 0.7, 1.5),
        minLiquidityScore: Math.round(rng.range(85, 91)),
        minCashReservePct: jitter(0.20, 0.04, 0.14, 0.30),
        maxConcentration: jitter(0.22, 0.03, 0.16, 0.28),
        targetAllocation: {
          GSEC: 0.35,
          CORPORATE_BOND: 0.0,
          NCD: 0.0,
          COMMERCIAL_PAPER: 0.65,
        },
      };
    }
  }
}

export interface SeedSummary {
  issuersCount: number;
  instrumentsCount: number;
  clientsCount: number;
  initialOrdersExecuted: number;
  initialTotalAum: number;
  seed: number;
  startDate: string;
}

export function seedDatabase(
  db: Database.Database,
  options?: {
    seed?: number;
    startDate?: string;
    totalDays?: number;
    clientCount?: number;
    customInstruments?: InstrumentBlueprint[];
  },
): SeedSummary {
  const seed = options?.seed ?? DEFAULT_SIMULATION_SEED;
  const startDate = options?.startDate ?? DEFAULT_SIMULATION_START_DATE;
  const totalDays = options?.totalDays ?? 730;
  const targetClientCount = Math.max(1, options?.clientCount ?? 50);
  const rng = new SeededPRNG(seed);
  const now = new Date().toISOString();

  resetAllTables(db);

  const runId = `SIM-${uuidv4()}`;
  db.prepare(
    `INSERT INTO simulation_runs (
      run_id, seed, start_date, current_day, total_days, status, benchmark_rate, market_regime,
      total_aum, compliance_breaches, last_step_ms, started_at, updated_at
    ) VALUES (?, ?, ?, 0, ?, 'IDLE', ?, 'NORMAL', 0, 0, 0, ?, ?)`,
  ).run(runId, seed, startDate, totalDays, BASE_BENCHMARK_RATE, now, now);

  // 1. Insert Issuers
  const issuerStmt = db.prepare(
    'INSERT INTO issuers (issuer_id, name, sector, credit_rating, sovereign_backed, outlook, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const issuerMap = new Map<string, IssuerSeed>();
  for (const iss of ISSUER_SEEDS) {
    issuerMap.set(iss.issuerId, iss);
    issuerStmt.run(iss.issuerId, iss.name, iss.sector, iss.creditRating, iss.sovereignBacked ? 1 : 0, 'Stable', now);
  }

  // 2. Price & Insert Instruments
  const blueprints = options?.customInstruments ?? buildInstrumentBlueprints();
  const instStmt = db.prepare(
    `INSERT INTO instruments (
      instrument_id, isin, issuer_id, issuer_name, instrument_type, sector, face_value, coupon_rate,
      coupon_frequency, issue_date, maturity_date, market_price, yield_to_maturity, credit_rating,
      modified_duration, macaulay_duration, convexity, liquidity_score, available_supply, status,
      payment_convention, currency, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 'INR', ?)`,
  );
  const mdStmt = db.prepare(
    `INSERT INTO market_data (
      sim_day, as_of_date, instrument_id, clean_price, dirty_price, accrued_interest, ytm,
      benchmark_rate, credit_spread_bps, liquidity_score
    ) VALUES (0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const instrumentsById = new Map<string, Instrument>();

  for (const bp of blueprints) {
    const issuer = issuerMap.get(bp.issuerId)!;
    const issueDate = addDaysUTC(startDate, bp.issueOffsetDays);
    const maturityDate = addDaysUTC(startDate, bp.maturityDays);
    const spreadBps = CREDIT_RATING_SPREAD_BPS[issuer.creditRating];
    // Term premium: ~12bps per sqrt(years)
    const years = Math.max(0.15, bp.maturityDays / 365);
    const termPremium = 0.002 * Math.sqrt(years);
    const ytm = BASE_BENCHMARK_RATE + termPremium + spreadBps / 10000;

    const spec: BondSpec = {
      instrumentId: bp.instrumentId,
      faceValue: bp.faceValue,
      couponRate: bp.couponRate,
      couponFrequency: bp.couponFrequency,
      issueDate,
      maturityDate,
      paymentConvention: bp.paymentConvention,
    };
    const priced = priceBondFromYield(spec, startDate, ytm);

    instStmt.run(
      bp.instrumentId,
      bp.isin,
      issuer.issuerId,
      issuer.name,
      bp.instrumentType,
      issuer.sector,
      bp.faceValue,
      bp.couponRate,
      bp.couponFrequency,
      issueDate,
      maturityDate,
      Number(priced.cleanPrice.toFixed(4)),
      Number(ytm.toFixed(6)),
      issuer.creditRating,
      Number(priced.modifiedDuration.toFixed(4)),
      Number(priced.macaulayDuration.toFixed(4)),
      Number(priced.convexity.toFixed(4)),
      bp.liquidityScore,
      bp.availableSupply,
      bp.paymentConvention,
      now,
    );

    mdStmt.run(
      startDate,
      bp.instrumentId,
      Number(priced.cleanPrice.toFixed(4)),
      Number(priced.dirtyPrice.toFixed(4)),
      Number(priced.accruedInterest.toFixed(4)),
      Number(ytm.toFixed(6)),
      BASE_BENCHMARK_RATE,
      spreadBps,
      bp.liquidityScore,
    );

    const instRow = db
      .prepare('SELECT * FROM instruments WHERE instrument_id = ?')
      .get(bp.instrumentId) as Record<string, unknown>;
    instrumentsById.set(bp.instrumentId, mapInstrumentRow(instRow));
  }

  // 3. Create Clients (distributed cleanly across archetypes; default 50 = 10 per archetype), Mandates, Portfolios, Cash Accounts & Opening Capital Ledger
  const allInstruments = Array.from(instrumentsById.values());
  let clientCounter = 1;
  let initialOrdersExecuted = 0;

  const basePerArchetype = Math.floor(targetClientCount / CLIENT_ARCHETYPES.length);
  const remainderClients = targetClientCount % CLIENT_ARCHETYPES.length;

  for (let archIdx = 0; archIdx < CLIENT_ARCHETYPES.length; archIdx++) {
    const archetype = CLIENT_ARCHETYPES[archIdx];
    const suffixes = CLIENT_SUFFIXES[archetype];
    const countForArch = basePerArchetype + (archIdx < remainderClients ? 1 : 0);
    for (let j = 0; j < countForArch; j++) {
      const clientNum = clientCounter++;
      const clientId = `CLI-${String(clientNum).padStart(3, '0')}`;
      const prefix = CLIENT_PREFIXES[(clientNum - 1) % CLIENT_PREFIXES.length];
      const suffix = suffixes[j % suffixes.length];
      const cohortTag = clientNum > 50 ? ` #${clientNum}` : '';
      const name = `${prefix} ${suffix}${cohortTag}`;
      const mCfg = generateMandateForClient(archetype, j, rng);

      db.prepare(
        `INSERT INTO clients (
          client_id, name, archetype, investment_objective, risk_profile, investment_horizon_years,
          initial_capital, rebalancing_tolerance, current_mandate_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(
        clientId,
        name,
        archetype,
        mCfg.objective,
        mCfg.riskProfile,
        mCfg.horizonYears,
        mCfg.initialCapital,
        mCfg.rebalancingTolerance,
        now,
      );

      const mandateId = `MND-${String(clientNum).padStart(3, '0')}`;
      db.prepare(
        'INSERT INTO mandates (mandate_id, client_id, active_version, created_at, updated_at) VALUES (?, ?, 1, ?, ?)',
      ).run(mandateId, clientId, now, now);

      const allowedRatings = deriveAllowedRatings(mCfg.minCreditRating);
      const sectorLimits: Record<string, number> = {};
      const policyCore = {
        mandateId,
        clientId,
        versionNumber: 1,
        allowedAssetClasses: mCfg.allowedAssetClasses,
        allowedRatings,
        minCreditRating: mCfg.minCreditRating,
        maxIssuerExposure: mCfg.maxIssuerExposure,
        maxSectorExposure: mCfg.maxSectorExposure,
        sectorLimits,
        excludedIssuers: mCfg.excludedIssuers,
        minDuration: mCfg.minDuration,
        maxDuration: mCfg.maxDuration,
        minLiquidityScore: mCfg.minLiquidityScore,
        minCashReservePct: mCfg.minCashReservePct,
        maxConcentration: mCfg.maxConcentration,
        investmentHorizonYears: mCfg.horizonYears,
        targetAllocation: mCfg.targetAllocation,
      };
      const policyHash = computePolicyHash(policyCore);
      const versionId = `MV-${uuidv4()}`;

      db.prepare(
        `INSERT INTO mandate_versions (
          version_id, mandate_id, client_id, version_number, allowed_asset_classes_json, allowed_ratings_json,
          min_credit_rating, max_issuer_exposure, max_sector_exposure, sector_limits_json, excluded_issuers_json,
          min_duration, max_duration, min_liquidity_score, min_cash_reserve_pct, max_concentration,
          investment_horizon_years, target_allocation_json, policy_hash, created_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        versionId,
        mandateId,
        clientId,
        JSON.stringify(mCfg.allowedAssetClasses),
        JSON.stringify(allowedRatings),
        mCfg.minCreditRating,
        mCfg.maxIssuerExposure,
        mCfg.maxSectorExposure,
        JSON.stringify(sectorLimits),
        JSON.stringify(mCfg.excludedIssuers),
        mCfg.minDuration,
        mCfg.maxDuration,
        mCfg.minLiquidityScore,
        mCfg.minCashReservePct,
        mCfg.maxConcentration,
        mCfg.horizonYears,
        JSON.stringify(mCfg.targetAllocation),
        policyHash,
        now,
      );

      const portfolioId = `PRT-${String(clientNum).padStart(3, '0')}`;
      db.prepare(
        `INSERT INTO portfolios (
          portfolio_id, client_id, state_version, total_market_value, invested_value, cash_balance,
          accrued_interest_total, unrealised_pnl, realised_pnl, coupon_income_total, transaction_costs_total,
          portfolio_duration, portfolio_liquidity_score, nav_return_pct, max_drawdown_pct, peak_nav, as_of_day, updated_at
        ) VALUES (?, ?, 1, ?, 0, ?, 0, 0, 0, 0, 0, 0, 100, 0, 0, ?, 0, ?)`,
      ).run(portfolioId, clientId, mCfg.initialCapital, mCfg.initialCapital, mCfg.initialCapital, now);

      db.prepare(
        `INSERT INTO cash_accounts (
          account_id, client_id, portfolio_id, currency, available_cash, reserved_cash, total_cash, updated_at
        ) VALUES (?, ?, ?, 'INR', ?, 0, ?, ?)`,
      ).run(`CSH-${String(clientNum).padStart(3, '0')}`, clientId, portfolioId, mCfg.initialCapital, mCfg.initialCapital, now);

      // Opening equity double-entry posting
      recordDoubleEntryLedger(db, `TX-OPEN-${clientId}`, [
        {
          clientId,
          portfolioId,
          accountType: 'CASH',
          accountCode: 'CASH_SETTLEMENT',
          debit: mCfg.initialCapital,
          credit: 0,
          referenceType: 'CAPITAL_CONTRIBUTION',
          referenceId: clientId,
          description: `Initial client capital deposit for ${name}`,
          simDay: 0,
        },
        {
          clientId,
          portfolioId,
          accountType: 'EQUITY',
          accountCode: 'CLIENT_CAPITAL',
          debit: 0,
          credit: mCfg.initialCapital,
          referenceType: 'CAPITAL_CONTRIBUTION',
          referenceId: clientId,
          description: `Opening capital equity for ${name}`,
          simDay: 0,
        },
      ]);

      // Construct initial portfolio via the deterministic constrained optimiser + compliance execution engine
      const mandateObj: MandateVersion = {
        ...policyCore,
        versionId,
        policyHash,
        createdAt: now,
      };
      const opt = optimisePortfolio({
        clientId,
        nav: mCfg.initialCapital,
        cashBalance: mCfg.initialCapital,
        mandate: mandateObj,
        currentHoldings: [] as Holding[],
        instruments: allInstruments,
        riskAversion: archetype === 'Conservative' || archetype === 'Liquidity-focused' ? 5.0 : 2.5,
        maxTurnoverPct: 1.0,
      });

      if (opt.feasible) {
        for (const trade of opt.proposedTrades) {
          if (trade.side !== 'BUY') continue;
          const res = submitAndProcessOrder(db, {
            clientId,
            instrumentId: trade.instrumentId,
            side: 'BUY',
            quantity: trade.quantity,
            idempotencyKey: `SEED-${clientId}-${trade.instrumentId}`,
            executeImmediately: true,
            actorId: 'INITIAL_ALLOCATOR',
          });
          if (res.execution) {
            initialOrdersExecuted++;
          }
        }
      }

      // Record Day-0 portfolio snapshot
      const postPort = db
        .prepare('SELECT * FROM portfolios WHERE client_id = ?')
        .get(clientId) as Record<string, unknown>;
      db.prepare(
        `INSERT INTO portfolio_snapshots (
          snapshot_id, client_id, portfolio_id, sim_day, as_of_date, nav, cash_balance,
          invested_value, portfolio_duration, var_95, cvar_95, drawdown_pct
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 0, 0, 0)`,
      ).run(
        `SNP-${clientId}-0`,
        clientId,
        portfolioId,
        startDate,
        Number(postPort.total_market_value),
        Number(postPort.cash_balance),
        Number(postPort.invested_value),
        Number(postPort.portfolio_duration),
      );
    }
  }

  const aumRow = db.prepare('SELECT COALESCE(SUM(total_market_value), 0) AS total_aum FROM portfolios').get() as {
    total_aum: number;
  };

  db.prepare('UPDATE simulation_runs SET total_aum = ?, updated_at = ? WHERE run_id = ?').run(
    aumRow.total_aum,
    now,
    runId,
  );

  appendAuditEvent(db, {
    simDay: 0,
    actorType: 'SYSTEM',
    actorId: 'SEED_SERVICE',
    action: 'DATABASE_SEEDED',
    entityType: 'SIMULATION',
    entityId: runId,
    payload: {
      seed,
      startDate,
      clientsCount: targetClientCount,
      instrumentsCount: blueprints.length,
      initialOrdersExecuted,
      totalAum: aumRow.total_aum,
    },
  });

  return {
    issuersCount: ISSUER_SEEDS.length,
    instrumentsCount: blueprints.length,
    clientsCount: targetClientCount,
    initialOrdersExecuted,
    initialTotalAum: aumRow.total_aum,
    seed,
    startDate,
  };
}
