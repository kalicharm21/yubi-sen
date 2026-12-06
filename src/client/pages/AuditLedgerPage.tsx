import { useEffect, useState } from 'react';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  KpiStat,
  LoadingState,
  Select,
  StatusLabel,
  formatInrExact,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { AuditEventsResponse, ClientListItem } from '../types/api.ts';

export function AuditLedgerPage({ clients }: { clients: ClientListItem[] }) {
  const [data, setData] = useState<AuditEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clientId, setClientId] = useState('');

  const loadAudit = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAuditEvents(clientId || undefined);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load audit & ledger records');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAudit();
  }, [clientId]);

  if (loading && !data) return <LoadingState message="Verifying double-entry ledger & hash chain..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadAudit} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">Double-Entry Financial Ledger & Audit Trail</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Cryptographic SHA-256 hash-chained audit events paired with balanced debit/credit journal postings
          </p>
        </div>
        <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">All Clients</option>
          {clients.map((c) => (
            <option key={c.clientId} value={c.clientId}>
              {c.clientId} — {c.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiStat
          label="Ledger Reconciliation"
          value={data.ledgerReconciliation.balanced ? 'BALANCED' : 'UNBALANCED'}
          subtext={`${data.ledgerReconciliation.unbalancedGroupsCount} unbalanced groups · ${data.ledgerReconciliation.entryCount.toLocaleString()} entries`}
          tone={data.ledgerReconciliation.balanced ? 'positive' : 'negative'}
        />
        <KpiStat
          label="Total Debits"
          value={formatInrExact(data.ledgerReconciliation.totalDebits)}
        />
        <KpiStat
          label="Total Credits"
          value={formatInrExact(data.ledgerReconciliation.totalCredits)}
        />
        <KpiStat
          label="Audit Hash Chain"
          value={data.hashChain.valid ? 'VERIFIED' : 'BROKEN'}
          subtext={`${data.hashChain.totalEvents.toLocaleString()} chained events`}
          tone={data.hashChain.valid ? 'positive' : 'negative'}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Double-Entry Journal Entries (Latest 150)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                  <th className="text-left px-4 py-2">Day</th>
                  <th className="text-left px-4 py-2">Client</th>
                  <th className="text-left px-4 py-2">Account Type / Code</th>
                  <th className="text-right px-4 py-2">Debit</th>
                  <th className="text-right px-4 py-2">Credit</th>
                  <th className="text-left px-4 py-2">Reference & Description</th>
                </tr>
              </thead>
              <tbody>
                {data.ledgerEntries.map((le) => (
                  <tr key={le.entryId} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="px-4 py-2 font-mono-tabular">D{le.simDay}</td>
                    <td className="px-4 py-2 font-mono-tabular">{le.clientId}</td>
                    <td className="px-4 py-2">
                      <span className="font-semibold text-[#0b192c]">{le.accountType}</span>{' '}
                      <span className="font-mono-tabular text-slate-500">· {le.accountCode}</span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono-tabular">
                      {le.debit > 0 ? formatInrExact(le.debit) : '—'}
                    </td>
                    <td className="px-4 py-2 text-right font-mono-tabular">
                      {le.credit > 0 ? formatInrExact(le.credit) : '—'}
                    </td>
                    <td className="px-4 py-2 text-slate-600">{le.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Hash-Chained Audit Log (Latest 150)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                  <th className="text-left px-4 py-2">Day</th>
                  <th className="text-left px-4 py-2">Actor</th>
                  <th className="text-left px-4 py-2">Action</th>
                  <th className="text-left px-4 py-2">Entity</th>
                  <th className="text-left px-4 py-2">Client</th>
                  <th className="text-left px-4 py-2">SHA-256 Event Hash</th>
                </tr>
              </thead>
              <tbody>
                {data.auditEvents.map((ev) => (
                  <tr key={ev.eventId} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="px-4 py-2 font-mono-tabular">D{ev.simDay}</td>
                    <td className="px-4 py-2 text-slate-700">{ev.actorId}</td>
                    <td className="px-4 py-2">
                      <StatusLabel
                        status={ev.action}
                        variant={ev.action.includes('REJECT') ? 'error' : 'info'}
                      />
                    </td>
                    <td className="px-4 py-2 font-mono-tabular text-slate-600">
                      {ev.entityType} · {ev.entityId.slice(0, 14)}
                    </td>
                    <td className="px-4 py-2 font-mono-tabular">{ev.clientId ?? 'SYSTEM'}</td>
                    <td className="px-4 py-2 font-mono-tabular text-slate-500">{ev.eventHash.slice(0, 20)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
