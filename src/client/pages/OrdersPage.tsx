import { useEffect, useState } from 'react';
import type { Instrument } from '../../shared/types/domain.ts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Select,
  StatusLabel,
  SuccessBanner,
  formatInrExact,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { ClientListItem, OrderListItem, OrderSubmitResponse } from '../types/api.ts';

export function OrdersPage({
  clients,
  onOrderProcessed,
}: {
  clients: ClientListItem[];
  onOrderProcessed: () => void;
}) {
  const [orders, setOrders] = useState<OrderListItem[]>([]);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');

  // New Order Ticket state
  const [clientId, setClientId] = useState(clients[0]?.clientId ?? 'CLI-001');
  const [instrumentId, setInstrumentId] = useState('');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [quantity, setQuantity] = useState('25');
  const [limitPrice, setLimitPrice] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<OrderSubmitResponse | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [ordRes, instRes] = await Promise.all([
        apiClient.getOrders({ status: statusFilter || undefined }),
        apiClient.getInstruments({ status: 'ACTIVE' }),
      ]);
      setOrders(ordRes.orders);
      setInstruments(instRes.instruments);
      if (!instrumentId && instRes.instruments.length > 0) {
        setInstrumentId(instRes.instruments[0].instrumentId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [statusFilter]);

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSubmitResult(null);
    try {
      const res = await apiClient.submitOrder({
        clientId,
        instrumentId,
        side,
        quantity: Number(quantity),
        limitPrice: limitPrice ? Number(limitPrice) : null,
        idempotencyKey: idempotencyKey.trim() || undefined,
        executeImmediately: true,
      });
      setSubmitResult(res.data);
      await loadData();
      onOrderProcessed();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit order');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">Order Management & Transactional Execution</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Submit orders through atomic SQLite transactions with 12-rule compliance gating and idempotency protection
        </p>
      </div>

      {/* Order Ticket */}
      <Card>
        <CardHeader>
          <CardTitle>Submit Trade Order</CardTitle>
          <span className="text-xs text-slate-500">Enforces mandate & compliance before settlement</span>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSubmitOrder} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Client Account</label>
              <Select value={clientId} onChange={(e) => setClientId(e.target.value)} className="w-full">
                {clients.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.clientId} — {c.name} ({c.archetype})
                  </option>
                ))}
              </Select>
            </div>
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Instrument</label>
              <Select value={instrumentId} onChange={(e) => setInstrumentId(e.target.value)} className="w-full">
                {instruments.map((i) => (
                  <option key={i.instrumentId} value={i.instrumentId}>
                    {i.instrumentId} ({i.creditRating} · {i.marketPrice.toFixed(2)})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Side</label>
              <Select value={side} onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')} className="w-full">
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Quantity</label>
              <Input type="number" min="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Limit Price (Optional)</label>
              <Input
                type="number"
                step="0.01"
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                placeholder="Market"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Idempotency Key (Optional)</label>
              <Input
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                placeholder="Auto-generated UUID if blank"
              />
            </div>
            <div className="lg:col-span-3 flex justify-end">
              <Button type="submit" variant="primary" disabled={submitting || !instrumentId}>
                {submitting ? 'Validating & Executing…' : 'Submit Order'}
              </Button>
            </div>
          </form>

          {submitResult ? (
            <div className="pt-2 space-y-2">
              {submitResult.order.status === 'EXECUTED' ? (
                <SuccessBanner
                  message={`Order ${submitResult.order.orderId} EXECUTED (${submitResult.order.side} ${submitResult.order.quantity} ${submitResult.order.instrumentId})${
                    submitResult.idempotentReplay ? ' — Idempotent Replay' : ''
                  }. Settlement: ${formatInrExact(submitResult.execution?.netSettlementAmount ?? 0)}`}
                />
              ) : (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                  <div className="font-semibold">
                    Order {submitResult.order.orderId} {submitResult.order.status}
                  </div>
                  <div className="mt-1">{submitResult.order.rejectionReason}</div>
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Order Blotter */}
      <Card>
        <CardHeader>
          <CardTitle>Order Blotter ({orders.length} records)</CardTitle>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="EXECUTED">EXECUTED</option>
            <option value="REJECTED">REJECTED</option>
            <option value="APPROVED">APPROVED</option>
            <option value="EXPIRED">EXPIRED</option>
          </Select>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <LoadingState message="Loading order blotter..." />
          ) : error ? (
            <ErrorState message={error} onRetry={loadData} />
          ) : orders.length === 0 ? (
            <EmptyState title="No orders found" description="Submit a trade order or run simulation rebalancing." />
          ) : (
            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                    <th className="text-left px-4 py-2.5">Day</th>
                    <th className="text-left px-4 py-2.5">Order ID</th>
                    <th className="text-left px-4 py-2.5">Client</th>
                    <th className="text-left px-4 py-2.5">Instrument</th>
                    <th className="text-center px-4 py-2.5">Side</th>
                    <th className="text-right px-4 py-2.5">Qty</th>
                    <th className="text-right px-4 py-2.5">Exec Price</th>
                    <th className="text-right px-4 py-2.5">Settlement</th>
                    <th className="text-center px-4 py-2.5">Status</th>
                    <th className="text-left px-4 py-2.5">Notes / Rejection</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={o.orderId} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono-tabular">D{o.createdDay}</td>
                      <td className="px-4 py-2 font-mono-tabular text-[11px]">{o.orderId.slice(0, 14)}…</td>
                      <td className="px-4 py-2 font-medium">
                        {o.clientId} · {o.clientName}
                      </td>
                      <td className="px-4 py-2 font-mono-tabular">
                        {o.instrumentId} ({o.creditRating})
                      </td>
                      <td className="px-4 py-2 text-center font-semibold">{o.side}</td>
                      <td className="px-4 py-2 text-right font-mono-tabular">{o.quantity}</td>
                      <td className="px-4 py-2 text-right font-mono-tabular">
                        {o.executedPrice !== null ? o.executedPrice.toFixed(2) : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono-tabular">
                        {o.netSettlementAmount !== null ? formatInrExact(o.netSettlementAmount) : '—'}
                      </td>
                      <td className="px-4 py-2 text-center">
                        <StatusLabel status={o.status} />
                      </td>
                      <td className="px-4 py-2 text-slate-600 max-w-xs truncate" title={o.rejectionReason ?? ''}>
                        {o.rejectionReason ?? 'Compliant settlement'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
