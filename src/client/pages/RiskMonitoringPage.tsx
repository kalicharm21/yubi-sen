import { useEffect, useState } from 'react';
import {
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
  ErrorState,
  KpiStat,
  LoadingState,
  Select,
  formatInr,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { RiskOverviewResponse, StressTestResponse } from '../types/api.ts';

const SCENARIOS = [
  { id: 'RATE_HIKE_100BPS', label: 'Interest Rate Increase (+100 bps)' },
  { id: 'RATE_HIKE_200BPS', label: 'Severe Rate Hike (+200 bps)' },
  { id: 'RATE_CUT_100BPS', label: 'Interest Rate Decrease (-100 bps)' },
  { id: 'ISSUER_DOWNGRADE', label: 'Issuer Downgrade (2-Notch Spread Shock)' },
  { id: 'CREDIT_SPREAD_WIDENING', label: 'Credit Spread Widening (Tiered)' },
  { id: 'LIQUIDITY_DETERIORATION', label: 'Liquidity Deterioration Haircut' },
  { id: 'MARKET_PRICE_SHOCK', label: 'Market Price Shock (-4.5%)' },
  { id: 'CLIENT_WITHDRAWAL_15PCT', label: 'Client Withdrawal Shock (15% NAV)' },
];

export function RiskMonitoringPage() {
  const [data, setData] = useState<RiskOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [scenarioType, setScenarioType] = useState('RATE_HIKE_100BPS');
  const [targetClientId, setTargetClientId] = useState('');
  const [stressResult, setStressResult] = useState<StressTestResponse | null>(null);
  const [stressLoading, setStressLoading] = useState(false);

  const loadRisk = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getRiskOverview();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load risk metrics');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRisk();
  }, []);

  const handleRunStress = async () => {
    setStressLoading(true);
    try {
      const res = await apiClient.runStressTest({
        scenarioType,
        clientId: targetClientId || undefined,
      });
      setStressResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stress test failed');
    } finally {
      setStressLoading(false);
    }
  };

  if (loading && !data) return <LoadingState message="Computing VaR, CVaR, and concentration risk..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadRisk} />;
  if (!data) return null;

  const topVarChart = [...data.clients]
    .sort((a, b) => b.var95Daily - a.var95Daily)
    .slice(0, 12)
    .map((c) => ({
      clientId: c.clientId,
      var95: Math.round(c.var95Daily),
      cvar95: Math.round(c.cvar95Daily),
    }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">Risk Monitoring & Stress Testing</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Parametric & historical volatility, 1-day VaR/CVaR, DV01 interest-rate sensitivity, and deterministic shock evaluation
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat label="Aggregate 1D VaR (95%)" value={formatInr(data.aggregate.totalVar95Daily, true)} />
        <KpiStat label="Aggregate 1D CVaR (95%)" value={formatInr(data.aggregate.totalCvar95Daily, true)} />
        <KpiStat label="Total Portfolio DV01" value={formatInr(data.aggregate.totalDv01)} subtext="Per 1 bp rate move" />
        <KpiStat label="Weighted Annual Vol" value={formatPct(data.aggregate.weightedAnnualVolPct)} />
        <KpiStat
          label="Worst Client Drawdown"
          value={formatPct(data.aggregate.worstDrawdownPct)}
          tone={data.aggregate.worstDrawdownPct > 5 ? 'negative' : 'neutral'}
        />
      </div>

      {/* Deterministic Stress Testing Console */}
      <Card>
        <CardHeader>
          <CardTitle>Deterministic Stress Testing Console</CardTitle>
          <span className="text-xs text-slate-500">Full bond repricing & liquidity impact simulation</span>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={scenarioType} onChange={(e) => setScenarioType(e.target.value)} className="min-w-[260px]">
              {SCENARIOS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
            <Select value={targetClientId} onChange={(e) => setTargetClientId(e.target.value)}>
              <option value="">All 50 Clients (Firm-wide)</option>
              {data.clients.map((c) => (
                <option key={c.clientId} value={c.clientId}>
                  {c.clientId} — {c.clientName}
                </option>
              ))}
            </Select>
            <Button variant="secondary" size="sm" onClick={handleRunStress} disabled={stressLoading}>
              {stressLoading ? 'Evaluating Shock…' : 'Run Stress Scenario'}
            </Button>
          </div>

          {stressResult ? (
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="font-semibold text-[#0b192c]">
                  Scenario Impact ({stressResult.impacts.length} client account(s))
                </div>
                <div className="font-mono-tabular">
                  Aggregate PnL Impact:{' '}
                  <strong className={stressResult.aggregate.totalPnlImpact >= 0 ? 'text-[#15803d]' : 'text-red-700'}>
                    {formatInr(stressResult.aggregate.totalPnlImpact)} (
                    {formatPct(stressResult.aggregate.totalPnlImpactPct)})
                  </strong>
                </div>
              </div>
              <div className="max-h-60 overflow-y-auto border border-slate-200 rounded">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="text-left px-3 py-2">Client</th>
                      <th className="text-right px-3 py-2">Base NAV</th>
                      <th className="text-right px-3 py-2">Stressed NAV</th>
                      <th className="text-right px-3 py-2">PnL Impact</th>
                      <th className="text-right px-3 py-2">Impact %</th>
                      <th className="text-left px-3 py-2">Traceable Explanation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stressResult.impacts.slice(0, 20).map((imp) => (
                      <tr key={imp.clientId} className="border-b border-slate-100">
                        <td className="px-3 py-2 font-medium">
                          {imp.clientId} · {imp.clientName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{formatInr(imp.baseNav, true)}</td>
                        <td className="px-3 py-2 text-right font-mono-tabular">{formatInr(imp.stressedNav, true)}</td>
                        <td
                          className={`px-3 py-2 text-right font-mono-tabular font-medium ${
                            imp.pnlImpact >= 0 ? 'text-[#15803d]' : 'text-red-700'
                          }`}
                        >
                          {formatInr(imp.pnlImpact)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono-tabular ${
                            imp.pnlImpactPct >= 0 ? 'text-[#15803d]' : 'text-red-700'
                          }`}
                        >
                          {formatPct(imp.pnlImpactPct)}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{imp.traceDetails}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Top 12 Accounts by 1-Day VaR & CVaR (95%, INR)</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topVarChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="clientId" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip formatter={(val) => [formatInr(Number(val)), '']} />
                <Bar dataKey="var95" name="VaR 95%" fill="#1e40af" />
                <Bar dataKey="cvar95" name="CVaR 95%" fill="#0b192c" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Client Risk Matrix (All 50 Accounts)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                  <th className="text-left px-4 py-2.5">Client</th>
                  <th className="text-left px-4 py-2.5">Archetype</th>
                  <th className="text-right px-4 py-2.5">Annual Vol</th>
                  <th className="text-right px-4 py-2.5">VaR 95% (1D)</th>
                  <th className="text-right px-4 py-2.5">CVaR 95% (1D)</th>
                  <th className="text-right px-4 py-2.5">Duration</th>
                  <th className="text-right px-4 py-2.5">DV01</th>
                  <th className="text-right px-4 py-2.5">Max Issuer</th>
                  <th className="text-right px-4 py-2.5">Issuer HHI</th>
                  <th className="text-right px-4 py-2.5">Max DD</th>
                </tr>
              </thead>
              <tbody>
                {data.clients.map((c) => (
                  <tr key={c.clientId} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="px-4 py-2 font-medium text-[#0b192c]">
                      {c.clientId} · {c.clientName}
                    </td>
                    <td className="px-4 py-2 text-slate-600">{c.archetype}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatPct(c.parametricAnnualVolPct)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatInr(c.var95Daily)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatInr(c.cvar95Daily)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{c.portfolioDuration.toFixed(2)}y</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatInr(c.dv01Total)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">
                      {formatPct(c.maxIssuerConcentrationPct)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{c.issuerHhi.toFixed(0)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatPct(c.maxDrawdownPct)}</td>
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
