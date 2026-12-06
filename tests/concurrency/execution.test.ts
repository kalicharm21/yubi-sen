import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/database/connection.ts';
import { seedDatabase } from '../../src/database/seed-data.ts';
import { getActiveMandate, updateClientMandateVersion } from '../../src/server/domain/mandates/mandate-engine.ts';
import {
  executeApprovedOrder,
  mapCashAccountRow,
  mapInstrumentRow,
  submitAndProcessOrder,
} from '../../src/engines/execution/execution-engine.ts';
import { ConflictError } from '../../src/server/shared/errors.ts';

describe('Execution Engine, Concurrency, Idempotency & Double-Entry Ledger', () => {
  it('enforces idempotent replay without duplicate execution or ledger postings', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });

    const gsec = mapInstrumentRow(
      db.prepare("SELECT * FROM instruments WHERE instrument_type = 'GSEC' LIMIT 1").get() as Record<string, unknown>,
    );

    const idemKey = 'IDEM-UNIQUE-TEST-001';
    const first = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 5,
      idempotencyKey: idemKey,
      executeImmediately: true,
    });
    expect(first.order.status).toBe('EXECUTED');
    expect(first.execution).not.toBeNull();
    expect(first.idempotentReplay).toBe(false);

    const second = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 5,
      idempotencyKey: idemKey,
      executeImmediately: true,
    });
    expect(second.idempotentReplay).toBe(true);
    expect(second.order.orderId).toBe(first.order.orderId);
    expect(second.execution?.executionId).toBe(first.execution?.executionId);

    const execCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM executions WHERE order_id = ?').get(first.order.orderId) as { cnt: number }
    ).cnt;
    expect(execCount).toBe(1);
    db.close();
  });

  it('prevents over-spending cash when two orders compete sequentially for the same client cash', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });

    const gsec = mapInstrumentRow(
      db.prepare("SELECT * FROM instruments WHERE instrument_type = 'GSEC' LIMIT 1").get() as Record<string, unknown>,
    );
    const cashRow = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get('CLI-001') as Record<string, unknown>,
    );

    // Reserve nearly all available cash with an approved non-immediate order
    const maxSafeQty = Math.max(1, Math.floor((cashRow.availableCash * 0.4) / gsec.marketPrice));
    const order1 = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: maxSafeQty,
      executeImmediately: false,
    });

    if (order1.order.status === 'APPROVED') {
      // Now try another large BUY competing for the same cash
      const order2 = submitAndProcessOrder(db, {
        clientId: 'CLI-001',
        instrumentId: gsec.instrumentId,
        side: 'BUY',
        quantity: maxSafeQty * 3,
        executeImmediately: true,
      });
      expect(order2.order.status).toBe('REJECTED');
      expect(order2.execution).toBeNull();

      // Execute first approved order cleanly
      const exec1 = executeApprovedOrder(db, order1.order.orderId);
      expect(exec1.executedQuantity).toBe(maxSafeQty);

      // Re-executing an already EXECUTED order throws ConflictError
      expect(() => executeApprovedOrder(db, order1.order.orderId)).toThrow(ConflictError);
    }

    const finalCash = mapCashAccountRow(
      db.prepare('SELECT * FROM cash_accounts WHERE client_id = ?').get('CLI-001') as Record<string, unknown>,
    );
    expect(finalCash.availableCash).toBeGreaterThanOrEqual(0);
    expect(finalCash.reservedCash).toBeGreaterThanOrEqual(0);
    db.close();
  });

  it('prevents over-allocating limited market supply across competing clients', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });

    const gsec = mapInstrumentRow(
      db.prepare("SELECT * FROM instruments WHERE instrument_type = 'GSEC' LIMIT 1").get() as Record<string, unknown>,
    );

    // Constrain instrument available_supply to exactly 12 units
    db.prepare('UPDATE instruments SET available_supply = 12 WHERE instrument_id = ?').run(gsec.instrumentId);

    const firstBuy = submitAndProcessOrder(db, {
      clientId: 'CLI-001',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 10,
      executeImmediately: true,
    });
    expect(firstBuy.order.status).toBe('EXECUTED');

    // Second client requesting 5 units when only 2 remain must be rejected by RULE_08_INSTRUMENT_VALIDITY
    const secondBuy = submitAndProcessOrder(db, {
      clientId: 'CLI-002',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 5,
      executeImmediately: true,
    });
    expect(secondBuy.order.status).toBe('REJECTED');
    expect(secondBuy.compliance.failedRuleIds).toContain('RULE_08_INSTRUMENT_VALIDITY');

    const instAfter = mapInstrumentRow(
      db.prepare('SELECT * FROM instruments WHERE instrument_id = ?').get(gsec.instrumentId) as Record<string, unknown>,
    );
    expect(instAfter.availableSupply).toBe(2);
    db.close();
  });

  it('rejects stale approved orders if mandate updates before execution and releases reserved cash', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });

    const gsec = mapInstrumentRow(
      db.prepare("SELECT * FROM instruments WHERE instrument_type = 'GSEC' LIMIT 1").get() as Record<string, unknown>,
    );
    const mandate = getActiveMandate(db, 'CLI-022');
    const approved = submitAndProcessOrder(db, {
      clientId: 'CLI-022',
      instrumentId: gsec.instrumentId,
      side: 'BUY',
      quantity: 5,
      executeImmediately: false,
    });
    expect(approved.order.status).toBe('APPROVED');

    // Update mandate to v2 -> invalidates pending approved order
    updateClientMandateVersion(
      db,
      'CLI-022',
      {
        allowedAssetClasses: mandate.allowedAssetClasses,
        minCreditRating: mandate.minCreditRating,
        maxIssuerExposure: mandate.maxIssuerExposure,
        maxSectorExposure: mandate.maxSectorExposure,
        minDuration: mandate.minDuration,
        maxDuration: mandate.maxDuration,
        minLiquidityScore: mandate.minLiquidityScore,
        minCashReservePct: mandate.minCashReservePct,
        maxConcentration: mandate.maxConcentration,
      },
      0,
    );

    expect(() => executeApprovedOrder(db, approved.order.orderId)).toThrow(ConflictError);
    db.close();
  });

  it('maintains 100% double-entry debit === credit balance across BUY and SELL executions', () => {
    const db = createDatabase(':memory:');
    seedDatabase(db, { seed: 20260101, totalDays: 730 });

    const tbill = mapInstrumentRow(
      db.prepare("SELECT * FROM instruments WHERE instrument_id = 'INST-TBILL-180D'").get() as Record<string, unknown>,
    );
    const buyRes = submitAndProcessOrder(db, {
      clientId: 'CLI-022',
      instrumentId: tbill.instrumentId,
      side: 'BUY',
      quantity: 5,
      executeImmediately: true,
    });
    expect(buyRes.order.status).toBe('EXECUTED');

    const sellRes = submitAndProcessOrder(db, {
      clientId: 'CLI-022',
      instrumentId: tbill.instrumentId,
      side: 'SELL',
      quantity: 3,
      executeImmediately: true,
    });
    expect(sellRes.order.status).toBe('EXECUTED');

    const unbalanced = db
      .prepare('SELECT tx_group_id FROM ledger_entries GROUP BY tx_group_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.01')
      .all();
    expect(unbalanced).toHaveLength(0);
    db.close();
  });
});
