import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { CLIENT_ARCHETYPES, CREDIT_RATINGS } from '../../shared/constants/financial.ts';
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
  formatInr,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { ClientListItem } from '../types/api.ts';

export function ClientsPage({
  onSelectClient,
}: {
  onSelectClient: (clientId: string) => void;
}) {
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [archetype, setArchetype] = useState('');
  const [minRating, setMinRating] = useState('');

  const loadClients = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getClients({
        search: search || undefined,
        archetype: archetype || undefined,
        minRating: minRating || undefined,
      });
      setClients(res.clients);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load client accounts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadClients();
  }, [archetype, minRating]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadClients();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">All 50 Independent Client Accounts</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Segregated fixed-income mandates, cash balances, holdings, and performance across five institutional archetypes
          </p>
        </div>
        <div className="text-xs font-mono-tabular text-slate-600">
          Showing {clients.length} accounts
        </div>
      </div>

      {/* Filters Bar */}
      <Card>
        <CardContent className="py-3.5">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by Client ID, name, or investment objective..."
                className="pl-8"
              />
            </div>
            <Select value={archetype} onChange={(e) => setArchetype(e.target.value)}>
              <option value="">All Archetypes</option>
              {CLIENT_ARCHETYPES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
            <Select value={minRating} onChange={(e) => setMinRating(e.target.value)}>
              <option value="">All Credit Floors</option>
              {CREDIT_RATINGS.slice(0, 10).map((r) => (
                <option key={r} value={r}>
                  Floor: {r}
                </option>
              ))}
            </Select>
            <Button type="submit" size="sm" variant="secondary">
              Search
            </Button>
            {(search || archetype || minRating) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch('');
                  setArchetype('');
                  setMinRating('');
                }}
              >
                Clear
              </Button>
            )}
          </form>
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Loading 50 client accounts..." />
      ) : error ? (
        <ErrorState message={error} onRetry={loadClients} />
      ) : clients.length === 0 ? (
        <EmptyState
          title="No matching client accounts"
          description="Adjust your search query or archetype filter to inspect client portfolios."
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Client Directory & Portfolio Valuation</CardTitle>
            <span className="text-xs text-slate-500">Click any client to inspect holdings & mandate</span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="text-left font-semibold px-4 py-2.5">Client</th>
                    <th className="text-left font-semibold px-4 py-2.5">Archetype</th>
                    <th className="text-right font-semibold px-4 py-2.5">Total NAV</th>
                    <th className="text-right font-semibold px-4 py-2.5">Cash %</th>
                    <th className="text-right font-semibold px-4 py-2.5">Duration</th>
                    <th className="text-right font-semibold px-4 py-2.5">Min Rating</th>
                    <th className="text-right font-semibold px-4 py-2.5">Liquidity</th>
                    <th className="text-right font-semibold px-4 py-2.5">Return</th>
                    <th className="text-right font-semibold px-4 py-2.5">Mandate</th>
                    <th className="text-right font-semibold px-4 py-2.5">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {clients.map((c) => {
                    const cashPct = c.totalMarketValue > 0 ? (c.cashBalance / c.totalMarketValue) * 100 : 0;
                    return (
                      <tr key={c.clientId} className="border-b border-slate-100 hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-[#0b192c]">{c.name}</div>
                          <div className="text-[11px] font-mono-tabular text-slate-500">{c.clientId}</div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{c.archetype}</td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular font-medium text-[#0b192c]">
                          {formatInr(c.totalMarketValue, true)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular">{formatPct(cashPct, 1)}</td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular">
                          {c.portfolioDuration.toFixed(2)}y{' '}
                          <span className="text-slate-400">
                            [{c.minDuration.toFixed(1)}–{c.maxDuration.toFixed(1)}]
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular">{c.minCreditRating}</td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular">
                          {c.portfolioLiquidityScore.toFixed(1)}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono-tabular font-medium ${
                            c.navReturnPct >= 0 ? 'text-[#15803d]' : 'text-red-700'
                          }`}
                        >
                          {c.navReturnPct >= 0 ? '+' : ''}
                          {c.navReturnPct.toFixed(2)}%
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-600">
                          v{c.currentMandateVersion}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button size="sm" variant="outline" onClick={() => onSelectClient(c.clientId)}>
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
