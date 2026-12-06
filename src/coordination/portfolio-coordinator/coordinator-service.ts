import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type {
  CoordinationAllocation,
  CoordinationDecision,
  Instrument,
  OrderSide,
} from '../../shared/types/domain.ts';
import { appendAuditEvent } from '../../audit/audit-service.ts';

export interface ProposedCrossClientOrder {
  clientId: string;
  instrumentId: string;
  side: OrderSide;
  quantity: number;
  urgencyScore?: number;
}

export interface CoordinatedOrderBatch {
  approvedOrders: ProposedCrossClientOrder[];
  decisions: CoordinationDecision[];
}

/**
 * Deterministic Cross-Client Portfolio Coordination Service.
 *
 * - Collects proposed orders across independent client portfolios.
 * - Identifies conflicting BUY demands against available market liquidity/capacity.
 * - Preserves strict client asset isolation (zero asset/cash pooling).
 * - Allocates scarce capacity deterministically via Pro-Rata Fair Share with
 *   largest-remainder rounding and lexicographical clientId tie-breaking.
 */
export function coordinateProposedOrders(
  db: Database.Database,
  simDay: number,
  proposedOrders: ProposedCrossClientOrder[],
  instrumentsById: Map<string, Instrument>,
): CoordinatedOrderBatch {
  const sellOrders = proposedOrders.filter((o) => o.side === 'SELL');
  const buyOrders = proposedOrders.filter((o) => o.side === 'BUY');

  // Group BUY orders by instrument
  const demandByInstrument = new Map<string, ProposedCrossClientOrder[]>();
  for (const order of buyOrders) {
    if (order.quantity <= 0) continue;
    const list = demandByInstrument.get(order.instrumentId) || [];
    list.push(order);
    demandByInstrument.set(order.instrumentId, list);
  }

  const approvedBuys: ProposedCrossClientOrder[] = [];
  const decisions: CoordinationDecision[] = [];
  const now = new Date().toISOString();

  const insertDecisionStmt = db.prepare(
    `INSERT INTO coordination_decisions (
      decision_id, sim_day, instrument_id, total_demand_qty, available_liquidity_qty,
      capacity_constrained, allocation_policy, allocations_json, explanation, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const [instrumentId, orders] of demandByInstrument.entries()) {
    const inst = instrumentsById.get(instrumentId);
    if (!inst || inst.status !== 'ACTIVE') continue;

    // Sort deterministically by clientId so allocation order is 100% reproducible
    const sortedOrders = [...orders].sort((a, b) => a.clientId.localeCompare(b.clientId));
    const totalDemandQty = sortedOrders.reduce((acc, o) => acc + o.quantity, 0);

    // Daily executable market capacity = min(availableSupply, liquidity-weighted daily depth)
    const dailyDepthCap = Math.max(
      50,
      Math.floor(inst.availableSupply * (0.15 + (inst.liquidityScore / 100) * 0.35)),
    );
    const availableCapacity = Math.min(inst.availableSupply, dailyDepthCap);
    const capacityConstrained = totalDemandQty > availableCapacity;

    const allocations: CoordinationAllocation[] = [];

    if (!capacityConstrained) {
      for (const o of sortedOrders) {
        approvedBuys.push(o);
        allocations.push({
          clientId: o.clientId,
          orderId: `PROP-${simDay}-${o.clientId}-${instrumentId}`,
          requestedQty: o.quantity,
          allocatedQty: o.quantity,
          rationale: 'Full fill: aggregate demand within instrument market capacity.',
        });
      }
    } else {
      // Pro-rata fair allocation with deterministic remainder distribution
      const exactShares = sortedOrders.map((o) => {
        const exact = (o.quantity / totalDemandQty) * availableCapacity;
        const floorQty = Math.floor(exact);
        return {
          order: o,
          floorQty,
          remainder: exact - floorQty,
        };
      });

      let allocatedSum = exactShares.reduce((acc, s) => acc + s.floorQty, 0);
      let remainingUnits = Math.max(0, availableCapacity - allocatedSum);

      const byRemainder = [...exactShares].sort((a, b) => {
        if (Math.abs(b.remainder - a.remainder) > 1e-9) {
          return b.remainder - a.remainder;
        }
        return a.order.clientId.localeCompare(b.order.clientId);
      });

      for (const item of byRemainder) {
        if (remainingUnits <= 0) break;
        if (item.floorQty < item.order.quantity) {
          item.floorQty += 1;
          remainingUnits -= 1;
        }
      }

      for (const item of exactShares) {
        if (item.floorQty > 0) {
          approvedBuys.push({
            ...item.order,
            quantity: item.floorQty,
          });
        }
        allocations.push({
          clientId: item.order.clientId,
          orderId: `PROP-${simDay}-${item.order.clientId}-${instrumentId}`,
          requestedQty: item.order.quantity,
          allocatedQty: item.floorQty,
          rationale:
            item.floorQty === item.order.quantity
              ? 'Filled in full under capacity allocation.'
              : `Pro-rata scaled to ${item.floorQty}/${item.order.quantity} units due to aggregate demand (${totalDemandQty}) exceeding daily market capacity (${availableCapacity}).`,
        });
      }
    }

    if (sortedOrders.length > 1 || capacityConstrained) {
      const decisionId = `CRD-${uuidv4()}`;
      const policy = 'PRO_RATA_FAIR_SHARE_DETERMINISTIC';
      const explanation = capacityConstrained
        ? `Conflicting demand across ${sortedOrders.length} clients for ${instrumentId}: ${totalDemandQty} units requested vs ${availableCapacity} units capacity. Allocated pro-rata with zero asset pooling.`
        : `Coordinated ${sortedOrders.length} concurrent client BUY orders for ${instrumentId} (${totalDemandQty} units <= ${availableCapacity} capacity).`;

      const decision: CoordinationDecision = {
        decisionId,
        simDay,
        instrumentId,
        totalDemandQty,
        availableLiquidityQty: availableCapacity,
        capacityConstrained,
        allocationPolicy: policy,
        allocations,
        explanation,
        createdAt: now,
      };
      decisions.push(decision);

      insertDecisionStmt.run(
        decisionId,
        simDay,
        instrumentId,
        totalDemandQty,
        availableCapacity,
        capacityConstrained ? 1 : 0,
        policy,
        JSON.stringify(allocations),
        explanation,
        now,
      );

      if (capacityConstrained) {
        appendAuditEvent(db, {
          simDay,
          actorType: 'COORDINATOR',
          actorId: 'PORTFOLIO_COORDINATOR',
          action: 'CAPACITY_ALLOCATION_APPLIED',
          entityType: 'INSTRUMENT',
          entityId: instrumentId,
          payload: {
            totalDemandQty,
            availableCapacity,
            clientCount: sortedOrders.length,
            decisionId,
          },
        });
      }
    }
  }

  return {
    approvedOrders: [...sellOrders, ...approvedBuys],
    decisions,
  };
}
