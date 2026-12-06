import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  KpiStat,
  LoadingState,
  Select,
  StatusLabel,
  SuccessBanner,
  formatInr,
  formatInrExact,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { ClientListItem, ClientPortfolioResponse, OptimiseResponse } from '../types/api.ts';

export function ClientDetailPage({
  selectedClientId,
  onSelectClient,
  clients,
}: {
  selectedClientId: string;
  onSelectClient: (id: string) => void;
  clients: ClientListItem[];
}) {
  const [data, setData] = useState<ClientPortfolioResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [optResult, setOptResult] = useState<OptimiseResponse | null>(null);
  const [optLoading, setOptLoading] = useState(false);
  const [optMessage, setOptMessage] = useState<string | null>(null);

  const loadDetail = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getClientPortfolio(id);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load client portfolio');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setOptResult(null);
    setOptMessage(null);
    void loadDetail(selectedClientId);
  }, [selectedClientId]);

  const handleOptimise = async (executeTrades: boolean) => {
    setOptLoading(true);
    setOptMessage(null);
    try {
      const res = await apiClient.optimiseClient(selectedClientId, executeTrades);
      setOptResult(res);
      if (executeTrades) {
        const executedCount = res.executions.filter((e) => e.execution !== null).length;
        setOptMessage(`Rebalance completed: ${executedCount} of ${res.executions.length} proposed orders executed.`);
        await loadDetail(selectedClientId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Optimisation failed');
    } finally {
      setOptLoading(false);
    }
  };

  if (loading && !data) return <LoadingState message={`Loading portfolio for ${selectedClientId}...`} />;
  if (error && !data) return <ErrorState message={error} onRetry={() => loadDetail(selectedClientId)} />;
  if (!data) return <EmptyState title="Client not found" description="Select a client account from the dropdown." />;

  const { client, mandate, valuation, risk, snapshots } = data;
  const navSeries = snapshots.map((s) => ({
    day: `D${s.simDay}`,
    navL: Number((s.nav / 1e5).toFixed(2)),
    cashL: Number((s.cashBalance / 1e5).toFixed(2)),
  }));

  const sectorChartData = Object.entries(valuation.sectorExposure).map(([sector, weight]) => ({
    sector,
    pct: Number((weight * 100).toFixed(2)),
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">
            {client.name} <span className="font-mono-tabular text-slate-500 text-base">({client.clientId})</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {client.archetype} · {client.riskProfile} Risk · {client.investmentHorizonYears}Y Horizon ·
            Mandate v{mandate.versionNumber} · State v{valuation.stateVersion}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={selectedClientId} onChange={(e) => onSelectClient(e.target.value)}>
            {clients.map((c) => (
              <option key={c.clientId} value={c.clientId}>
                {c.clientId} — {c.name} ({c.archetype})
              </option>
            ))}
          </Select>
          <Button size="sm" variant="outline" onClick={() => handleOptimise(false)} disabled={optLoading}>
            Preview Optimiser
          </Button>
          <Button size="sm" variant="secondary" onClick={() => handleOptimise(true)} disabled={optLoading}>
            Execute Rebalance
          </Button>
        </div>
      </div>

      {optMessage ? <SuccessBanner message={optMessage} /> : null}

      {/* Valuation KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat
          label="Total Portfolio NAV"
          value={formatInr(valuation.totalNav)}
          subtext={`Initial: ${formatInr(valuation.initialCapital)}`}
        />
        <KpiStat
          label="Cash Balance"
          value={formatInr(valuation.cashBalance)}
          subtext={`Avail: ${formatInr(valuation.availableCash)} (${formatPct(valuation.cashAllocationPct, 1)})`}
        />
        <KpiStat
          label="Total Return"
          value={`${valuation.navReturnPct >= 0 ? '+' : ''}${formatPct(valuation.navReturnPct)}`}
          subtext={`Coupons: ${formatInr(valuation.couponIncomeTotal)}`}
          tone={valuation.navReturnPct >= 0 ? 'positive' : 'negative'}
        />
        <KpiStat
          label="Modified Duration"
          value={`${valuation.portfolioDuration.toFixed(2)} yrs`}
          subtext={`Band: [${mandate.minDuration.toFixed(1)}, ${mandate.maxDuration.toFixed(1)}] yrs`}
        />
        <KpiStat
          label="1-Day VaR (95%)"
          value={formatInr(risk.var95Daily)}
          subtext={`CVaR95: ${formatInr(risk.cvar95Daily)} · DD ${risk.maxDrawdownPct.toFixed(2)}%`}
        />
      </div>

      {/* Optimiser Preview Panel if invoked */}
      {optResult ? (
        <Card>
          <CardHeader>
            <CardTitle>Quantitative Constrained Optimiser Output</CardTitle>
            <StatusLabel status={optResult.optimisation.feasible ? 'FEASIBLE' : 'INFEASIBLE'} variant={optResult.optimisation.feasible ? 'success' : 'error'} />
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="text-slate-700">
              <strong>Algorithm:</strong> {optResult.optimisation.algorithm} ·{' '}
              <strong>Iterations:</strong> {optResult.optimisation.iterations} ·{' '}
              <strong>Expected Return:</strong> {formatPct(optResult.optimisation.expectedPortfolioReturn * 100)} ·{' '}
              <strong>Expected Duration:</strong> {optResult.optimisation.expectedDuration.toFixed(2)}y ·{' '}
              <strong>Expected Cash:</strong> {formatPct(optResult.optimisation.expectedCashWeight * 100)}
            </div>
            <p className="text-slate-600">{optResult.optimisation.explanation}</p>
            {optResult.optimisation.proposedTrades.length > 0 ? (
              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="text-left px-3 py-2">Instrument</th>
                      <th className="text-left px-3 py-2">Side</th>
                      <th className="text-right px-3 py-2">Quantity</th>
                      <th className="text-right px-3 py-2">Current Wt</th>
                      <th className="text-right px-3 py-2">Target Wt</th>
                      <th className="text-right px-3 py-2">Est. Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {optResult.optimisation.proposedTrades.map((tr) => (
                      <tr key={`${tr.side}-${tr.instrumentId}`} className="border-b border-slate-100">
                        <td className="px-3 py-2 font-mono-tabular">{tr.instrumentId}</td>
                        <td className="px-3 py-2 font-semibold">{tr.side}</td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{tr.quantity}</td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{formatPct(tr.currentWeight * 100)}</td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{formatPct(tr.targetWeight * 100)}</td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{formatInr(tr.estimatedAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-slate-500">Portfolio is within rebalancing tolerances; no trades required.</div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Client NAV History (₹ Lakhs)</CardTitle>
            <span className="text-xs text-slate-500 font-mono-tabular">{navSeries.length} snapshots</span>
          </CardHeader>
          <CardContent>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={navSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} domain={['auto', 'auto']} />
                  <Tooltip
                    formatter={(val) => [`₹${Number(val).toFixed(2)} L`, '']}
                    contentStyle={{ fontSize: 12 }}
                  />
                  <Area type="monotone" dataKey="navL" name="Total NAV" stroke="#0b192c" fill="#dbeafe" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sector Exposure (%)</CardTitle>
            <span className="text-xs text-slate-500 font-mono-tabular">
              Max allowed: {formatPct(mandate.maxSectorExposure * 100, 0)}
            </span>
          </CardHeader>
          <CardContent>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sectorChartData} layout="vertical" margin={{ left: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis type="number" tick={{ fontSize: 11 }} unit="%" />
                  <YAxis type="category" dataKey="sector" tick={{ fontSize: 10 }} width={110} />
                  <Tooltip formatter={(val) => [`${Number(val).toFixed(2)}%`, 'Exposure']} />
                  <Bar dataKey="pct" fill="#1e40af" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Authoritative Holdings Table */}
      <Card>
        <CardHeader>
          <CardTitle>Portfolio Holdings ({valuation.holdings.length} positions)</CardTitle>
          <span className="text-xs text-slate-500 font-mono-tabular">
            Unrealised PnL: {formatInrExact(valuation.unrealisedPnl)} · Realised PnL: {formatInrExact(valuation.realisedPnl)}
          </span>
        </CardHeader>
        <CardContent className="p-0">
          {valuation.holdings.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              100% cash portfolio — no active bond holdings.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="text-left font-semibold px-4 py-2.5">Instrument</th>
                    <th className="text-left font-semibold px-4 py-2.5">Issuer & Sector</th>
                    <th className="text-center font-semibold px-4 py-2.5">Rating</th>
                    <th className="text-right font-semibold px-4 py-2.5">Qty</th>
                    <th className="text-right font-semibold px-4 py-2.5">Avg Cost</th>
                    <th className="text-right font-semibold px-4 py-2.5">Clean Price</th>
                    <th className="text-right font-semibold px-4 py-2.5">Market Value</th>
                    <th className="text-right font-semibold px-4 py-2.5">Accrued</th>
                    <th className="text-right font-semibold px-4 py-2.5">Weight</th>
                    <th className="text-right font-semibold px-4 py-2.5">Dur / YTM</th>
                    <th className="text-right font-semibold px-4 py-2.5">Unrealised PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {valuation.holdings.map((h) => (
                    <tr key={h.holdingId} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-mono-tabular font-semibold text-[#0b192c]">{h.instrumentId}</div>
                        <div className="text-[11px] text-slate-500">{h.isin} · {h.instrumentType}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="text-[#0b192c]">{h.issuerName}</div>
                        <div className="text-[11px] text-slate-500">{h.sector}</div>
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono-tabular font-semibold">{h.creditRating}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{h.quantity.toLocaleString()}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{h.avgCostPrice.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{h.currentCleanPrice.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular font-medium">{formatInr(h.marketValue)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatInr(h.accruedInterestTotal)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatPct(h.weightPct)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">
                        {h.modifiedDuration.toFixed(2)}y / {formatPct(h.yieldToMaturity * 100)}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono-tabular font-medium ${
                          h.unrealisedPnl >= 0 ? 'text-[#15803d]' : 'text-red-700'
                        }`}
                      >
                        {formatInrExact(h.unrealisedPnl)}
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
