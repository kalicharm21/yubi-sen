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
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  KpiStat,
  LoadingState,
  formatInr,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { LiquidityOverviewResponse } from '../types/api.ts';

export function LiquidityMonitoringPage() {
  const [data, setData] = useState<LiquidityOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLiquidity = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getLiquidityOverview();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load liquidity overview');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLiquidity();
  }, []);

  if (loading && !data) return <LoadingState message="Forecasting cash flows and maturity ladder..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadLiquidity} />;
  if (!data) return null;

  const ladderChart = data.aggregateLadder.map((b) => ({
    bucket: b.bucket,
    valueCr: Number((b.marketValue / 1e7).toFixed(2)),
    weightPct: Number(b.weightPct.toFixed(2)),
  }));

  const forecastChart = data.aggregateForecast.map((f) => ({
    horizon: `${f.horizonDays}d`,
    couponsCr: Number((f.projectedCoupons / 1e7).toFixed(2)),
    principalCr: Number((f.projectedPrincipal / 1e7).toFixed(2)),
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">Liquidity Monitoring & Cash-Flow Forecasting</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Liquidity coverage ratios, asset liquidity tiers, maturity ladder, and scheduled coupon + redemption inflows
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat label="Aggregate Cash Reserve" value={formatInr(data.aggregate.totalCash, true)} />
        <KpiStat
          label="High Liquidity Assets (>=80)"
          value={formatInr(data.aggregate.totalHighLiquidity, true)}
          tone="positive"
        />
        <KpiStat label="Medium Liquidity (50-79)" value={formatInr(data.aggregate.totalMediumLiquidity, true)} />
        <KpiStat label="Low Liquidity (<50)" value={formatInr(data.aggregate.totalLowLiquidity, true)} />
        <KpiStat
          label="Average LCR (30d Stress)"
          value={`${data.aggregate.avgLcr.toFixed(2)}x`}
          tone={data.aggregate.avgLcr >= 1.5 ? 'positive' : 'neutral'}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Aggregate Maturity Ladder (₹ Cr)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={ladderChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(val) => [`₹${Number(val).toFixed(2)} Cr`, 'Market Value']} />
                  <Bar dataKey="valueCr" fill="#0b192c" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Cumulative Cash-Flow Forecast (Coupons + Maturities, ₹ Cr)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={forecastChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="horizon" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(val) => [`₹${Number(val).toFixed(2)} Cr`, '']} />
                  <Bar dataKey="couponsCr" name="Projected Coupons" stackId="a" fill="#15803d" />
                  <Bar dataKey="principalCr" name="Maturing Principal" stackId="a" fill="#1e40af" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Per-Client Liquidity Coverage (50 Accounts)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                  <th className="text-left px-4 py-2.5">Client</th>
                  <th className="text-left px-4 py-2.5">Archetype</th>
                  <th className="text-right px-4 py-2.5">Cash Balance</th>
                  <th className="text-right px-4 py-2.5">Cash %</th>
                  <th className="text-right px-4 py-2.5">High Liq Assets</th>
                  <th className="text-right px-4 py-2.5">Med Liq Assets</th>
                  <th className="text-right px-4 py-2.5">Liq Score</th>
                  <th className="text-right px-4 py-2.5">LCR Ratio</th>
                </tr>
              </thead>
              <tbody>
                {data.clients.map((c) => (
                  <tr key={c.clientId} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="px-4 py-2 font-medium text-[#0b192c]">
                      {c.clientId} · {c.clientName}
                    </td>
                    <td className="px-4 py-2 text-slate-600">{c.archetype}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatInr(c.cashBalance, true)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{formatPct(c.cashPct, 1)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular">
                      {formatInr(c.highLiquidityAssetsValue, true)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono-tabular">
                      {formatInr(c.mediumLiquidityAssetsValue, true)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono-tabular">{c.portfolioLiquidityScore.toFixed(1)}</td>
                    <td className="px-4 py-2 text-right font-mono-tabular font-semibold text-[#15803d]">
                      {c.liquidityCoverageRatio.toFixed(2)}x
                    </td>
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
