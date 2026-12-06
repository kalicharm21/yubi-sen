import type { DayCountConvention } from '../../shared/constants/financial.ts';

interface ParsedIsoMeta {
  ms: number;
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

const ISO_CACHE_MAX = 20_000;
const isoMetaCache = new Map<string, ParsedIsoMeta>();

function parseIsoMetaUTC(isoDate: string): ParsedIsoMeta {
  const key = isoDate.trim();
  const cached = isoMetaCache.get(key);
  if (cached) {
    return cached;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) {
    throw new Error(`Invalid ISO date string: ${isoDate}`);
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, monthIdx, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== monthIdx ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`Calendar-invalid ISO date: ${isoDate}`);
  }

  const meta: ParsedIsoMeta = {
    ms: dt.getTime(),
    year,
    month: monthIdx + 1,
    day,
  };
  if (isoMetaCache.size >= ISO_CACHE_MAX) {
    const firstKey = isoMetaCache.keys().next().value;
    if (firstKey !== undefined) {
      isoMetaCache.delete(firstKey);
    }
  }
  isoMetaCache.set(key, meta);
  return meta;
}

export function parseIsoDateUTC(isoDate: string): Date {
  const meta = parseIsoMetaUTC(isoDate);
  return new Date(meta.ms);
}

export function formatIsoDateUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysUTC(isoDate: string, days: number): string {
  const meta = parseIsoMetaUTC(isoDate);
  const dt = new Date(meta.ms + days * 86_400_000);
  return formatIsoDateUTC(dt);
}

export function addMonthsUTC(isoDate: string, months: number): string {
  const meta = parseIsoMetaUTC(isoDate);
  const dt = new Date(meta.ms);
  const day = meta.day;
  dt.setUTCDate(1);
  dt.setUTCMonth(dt.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(day, lastDay));
  return formatIsoDateUTC(dt);
}

export function diffDaysUTC(startIso: string, endIso: string): number {
  const d1 = parseIsoMetaUTC(startIso).ms;
  const d2 = parseIsoMetaUTC(endIso).ms;
  return Math.round((d2 - d1) / 86_400_000);
}

/**
 * Computes day count fraction between startIso and endIso under explicit conventions.
 * Documented conventions:
 * - ACT/365: actual calendar days / 365
 * - ACT/360: actual calendar days / 360
 * - 30/360: 30E/360 Eurobond convention (360*(Y2-Y1) + 30*(M2-M1) + (min(D2,30)-min(D1,30))) / 360
 */
export function dayCountFraction(
  startIso: string,
  endIso: string,
  convention: DayCountConvention = 'ACT/365',
): number {
  const m1 = parseIsoMetaUTC(startIso);
  const m2 = parseIsoMetaUTC(endIso);
  if (m2.ms <= m1.ms) {
    return 0;
  }

  if (convention === 'ACT/365') {
    return Math.round((m2.ms - m1.ms) / 86_400_000) / 365;
  }
  if (convention === 'ACT/360') {
    return Math.round((m2.ms - m1.ms) / 86_400_000) / 360;
  }
  // 30/360 (30E/360)
  const day1 = Math.min(m1.day, 30);
  const day2 = Math.min(m2.day, 30);
  const days360 = 360 * (m2.year - m1.year) + 30 * (m2.month - m1.month) + (day2 - day1);
  return Math.max(0, days360 / 360);
}
