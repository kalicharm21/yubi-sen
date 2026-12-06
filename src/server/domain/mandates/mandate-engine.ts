import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import {
  CREDIT_RATINGS,
  CREDIT_RATING_RANK,
  type CreditRating,
  type InstrumentType,
} from '../../../shared/constants/financial.ts';
import type { MandateVersion } from '../../../shared/types/domain.ts';
import { appendAuditEvent } from '../../../audit/audit-service.ts';
import { NotFoundError, ValidationError } from '../../shared/errors.ts';

export function computePolicyHash(policy: Omit<MandateVersion, 'versionId' | 'policyHash' | 'createdAt'>): string {
  const canonical = JSON.stringify({
    clientId: policy.clientId,
    versionNumber: policy.versionNumber,
    allowedAssetClasses: [...policy.allowedAssetClasses].sort(),
    allowedRatings: [...policy.allowedRatings].sort(),
    minCreditRating: policy.minCreditRating,
    maxIssuerExposure: policy.maxIssuerExposure,
    maxSectorExposure: policy.maxSectorExposure,
    sectorLimits: policy.sectorLimits,
    excludedIssuers: [...policy.excludedIssuers].sort(),
    minDuration: policy.minDuration,
    maxDuration: policy.maxDuration,
    minLiquidityScore: policy.minLiquidityScore,
    minCashReservePct: policy.minCashReservePct,
    maxConcentration: policy.maxConcentration,
    investmentHorizonYears: policy.investmentHorizonYears,
    targetAllocation: policy.targetAllocation,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function deriveAllowedRatings(minRating: CreditRating): CreditRating[] {
  const floorRank = CREDIT_RATING_RANK[minRating];
  return CREDIT_RATINGS.filter((r) => CREDIT_RATING_RANK[r] <= floorRank);
}

export function getActiveMandate(db: Database.Database, clientId: string): MandateVersion {
  const row = db
    .prepare(
      `SELECT mv.* FROM mandate_versions mv
       JOIN mandates m ON m.mandate_id = mv.mandate_id AND m.active_version = mv.version_number
       WHERE mv.client_id = ?`,
    )
    .get(clientId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new NotFoundError(`Active mandate not found for client ${clientId}`);
  }

  return mapMandateVersionRow(row);
}

export function getMandateHistory(db: Database.Database, clientId: string): MandateVersion[] {
  const rows = db
    .prepare('SELECT * FROM mandate_versions WHERE client_id = ? ORDER BY version_number DESC')
    .all(clientId) as Record<string, unknown>[];
  return rows.map(mapMandateVersionRow);
}

export function mapMandateVersionRow(row: Record<string, unknown>): MandateVersion {
  return {
    versionId: String(row.version_id),
    mandateId: String(row.mandate_id),
    clientId: String(row.client_id),
    versionNumber: Number(row.version_number),
    allowedAssetClasses: JSON.parse(String(row.allowed_asset_classes_json)) as InstrumentType[],
    allowedRatings: JSON.parse(String(row.allowed_ratings_json)) as CreditRating[],
    minCreditRating: String(row.min_credit_rating) as CreditRating,
    maxIssuerExposure: Number(row.max_issuer_exposure),
    maxSectorExposure: Number(row.max_sector_exposure),
    sectorLimits: JSON.parse(String(row.sector_limits_json)) as Record<string, number>,
    excludedIssuers: JSON.parse(String(row.excluded_issuers_json)) as string[],
    minDuration: Number(row.min_duration),
    maxDuration: Number(row.max_duration),
    minLiquidityScore: Number(row.min_liquidity_score),
    minCashReservePct: Number(row.min_cash_reserve_pct),
    maxConcentration: Number(row.max_concentration),
    investmentHorizonYears: Number(row.investment_horizon_years),
    targetAllocation: JSON.parse(String(row.target_allocation_json)) as Record<InstrumentType, number>,
    policyHash: String(row.policy_hash),
    createdAt: String(row.created_at),
  };
}

export interface UpdateMandateInput {
  allowedAssetClasses: InstrumentType[];
  minCreditRating: CreditRating;
  maxIssuerExposure: number;
  maxSectorExposure: number;
  minDuration: number;
  maxDuration: number;
  minLiquidityScore: number;
  minCashReservePct: number;
  maxConcentration: number;
  excludedIssuers?: string[];
}

/**
 * Updates a client's mandate by creating an immutable new version, updating the active pointer,
 * and atomically invalidating all stale non-terminal orders (DRAFT, PROPOSED, VALIDATING, APPROVED)
 * that referenced previous mandate versions.
 */
export function updateClientMandateVersion(
  db: Database.Database,
  clientId: string,
  input: UpdateMandateInput,
  simDay: number,
  actorId = 'API_ADMIN',
): { newMandate: MandateVersion; invalidatedOrderCount: number } {
  if (input.minDuration > input.maxDuration) {
    throw new ValidationError('minDuration cannot exceed maxDuration');
  }

  const runTx = db.transaction(() => {
    const current = getActiveMandate(db, clientId);
    const nextVersion = current.versionNumber + 1;
    const allowedRatings = deriveAllowedRatings(input.minCreditRating);
    const excludedIssuers = input.excludedIssuers ?? current.excludedIssuers;
    const versionId = `MV-${uuidv4()}`;
    const now = new Date().toISOString();

    const policyCore = {
      mandateId: current.mandateId,
      clientId,
      versionNumber: nextVersion,
      allowedAssetClasses: input.allowedAssetClasses,
      allowedRatings,
      minCreditRating: input.minCreditRating,
      maxIssuerExposure: input.maxIssuerExposure,
      maxSectorExposure: input.maxSectorExposure,
      sectorLimits: current.sectorLimits,
      excludedIssuers,
      minDuration: input.minDuration,
      maxDuration: input.maxDuration,
      minLiquidityScore: input.minLiquidityScore,
      minCashReservePct: input.minCashReservePct,
      maxConcentration: input.maxConcentration,
      investmentHorizonYears: current.investmentHorizonYears,
      targetAllocation: current.targetAllocation,
    };
    const policyHash = computePolicyHash(policyCore);

    db.prepare(
      `INSERT INTO mandate_versions (
        version_id, mandate_id, client_id, version_number, allowed_asset_classes_json, allowed_ratings_json,
        min_credit_rating, max_issuer_exposure, max_sector_exposure, sector_limits_json, excluded_issuers_json,
        min_duration, max_duration, min_liquidity_score, min_cash_reserve_pct, max_concentration,
        investment_horizon_years, target_allocation_json, policy_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      current.mandateId,
      clientId,
      nextVersion,
      JSON.stringify(input.allowedAssetClasses),
      JSON.stringify(allowedRatings),
      input.minCreditRating,
      input.maxIssuerExposure,
      input.maxSectorExposure,
      JSON.stringify(current.sectorLimits),
      JSON.stringify(excludedIssuers),
      input.minDuration,
      input.maxDuration,
      input.minLiquidityScore,
      input.minCashReservePct,
      input.maxConcentration,
      current.investmentHorizonYears,
      JSON.stringify(current.targetAllocation),
      policyHash,
      now,
    );

    db.prepare('UPDATE mandates SET active_version = ?, updated_at = ? WHERE mandate_id = ?').run(
      nextVersion,
      now,
      current.mandateId,
    );

    db.prepare('UPDATE clients SET current_mandate_version = ? WHERE client_id = ?').run(
      nextVersion,
      clientId,
    );

    // Invalidate stale pending/approved orders bound to older mandate versions
    const staleResult = db
      .prepare(
        `UPDATE orders
         SET status = 'EXPIRED',
             rejection_reason = 'Invalidated by mandate version update to v' || ?,
             updated_at = ?
         WHERE client_id = ?
           AND mandate_version < ?
           AND status IN ('DRAFT', 'PROPOSED', 'VALIDATING', 'APPROVED')`,
      )
      .run(nextVersion, now, clientId, nextVersion);

    appendAuditEvent(db, {
      simDay,
      actorType: 'API',
      actorId,
      action: 'MANDATE_VERSION_UPDATED',
      entityType: 'MANDATE',
      entityId: current.mandateId,
      clientId,
      payload: {
        previousVersion: current.versionNumber,
        newVersion: nextVersion,
        policyHash,
        invalidatedOrderCount: staleResult.changes,
      },
    });

    return {
      newMandate: {
        ...policyCore,
        versionId,
        policyHash,
        createdAt: now,
      },
      invalidatedOrderCount: staleResult.changes,
    };
  });

  return runTx();
}
