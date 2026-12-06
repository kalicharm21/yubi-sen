import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';

export interface AppendAuditEventInput {
  simDay: number;
  actorType: 'SYSTEM' | 'ENGINE' | 'API' | 'COORDINATOR' | 'SIMULATION';
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  clientId?: string | null;
  payload: Record<string, unknown>;
}

export function appendAuditEvent(db: Database.Database, input: AppendAuditEventInput): string {
  const lastRow = db
    .prepare('SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1')
    .get() as { event_hash: string } | undefined;

  const prevHash = lastRow?.event_hash || 'GENESIS_00000000000000000000000000000000';
  const eventId = `AUD-${uuidv4()}`;
  const createdAt = new Date().toISOString();
  const payloadJson = JSON.stringify(input.payload);

  const eventHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${eventId}|${input.simDay}|${input.action}|${input.entityId}|${payloadJson}`)
    .digest('hex');

  db.prepare(
    `INSERT INTO audit_events (
      event_id, sim_day, actor_type, actor_id, action, entity_type, entity_id, client_id, payload_json, prev_hash, event_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    eventId,
    input.simDay,
    input.actorType,
    input.actorId,
    input.action,
    input.entityType,
    input.entityId,
    input.clientId ?? null,
    payloadJson,
    prevHash,
    eventHash,
    createdAt,
  );

  return eventId;
}

export function verifyAuditHashChain(db: Database.Database): { valid: boolean; totalEvents: number; brokenAtEventId?: string } {
  const rows = db
    .prepare(
      'SELECT event_id, sim_day, action, entity_id, payload_json, prev_hash, event_hash FROM audit_events ORDER BY rowid ASC',
    )
    .all() as Array<{
    event_id: string;
    sim_day: number;
    action: string;
    entity_id: string;
    payload_json: string;
    prev_hash: string;
    event_hash: string;
  }>;

  let expectedPrev = 'GENESIS_00000000000000000000000000000000';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, totalEvents: rows.length, brokenAtEventId: row.event_id };
    }
    const recomputed = crypto
      .createHash('sha256')
      .update(`${row.prev_hash}|${row.event_id}|${row.sim_day}|${row.action}|${row.entity_id}|${row.payload_json}`)
      .digest('hex');
    if (recomputed !== row.event_hash) {
      return { valid: false, totalEvents: rows.length, brokenAtEventId: row.event_id };
    }
    expectedPrev = row.event_hash;
  }

  return { valid: true, totalEvents: rows.length };
}
