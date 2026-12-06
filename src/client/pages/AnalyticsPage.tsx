import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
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
import type { ClientListItem, PortfolioSummaryResponse } from '../types/api.ts';

export function AnalyticsPage({
  summary,
  clients,
  loading,
  error,
  onRetry,
}: {
  summary: PortfolioSummaryResponse | null;
  clients: ClientListItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading && !summary) return <LoadingState message="Computing portfolio analytics..." />;
  if (error && !summary) return <ErrorState message={error} onRetry={onRetry} />;
  if (!summary) return null;

  const sectorData = Object.entries(summary.sectorAllocation)
    .map(([sector, val]) => ({
      sector,
      valueCr: Number((val / 1e7).toFixed(2)),
      pct: summary.totalInvested > 0 ? Number(((val / summary.totalInvested) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.pct - a.pct);

  const scatterData = clients.map((c) => ({
    name: `${c.clientId} (${c.archetype})`,
    duration: Number(c.portfolioDuration.toFixed(2)),
    returnPct: Number(c.navReturnPct.toFixed(3)),
    aumCr: Number((c.totalMarketValue / 1e7).toFixed(2)),
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">Portfolio Performance & Exposure Analytics</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          PnL attribution, sector exposure, and duration-return dispersion across all 50 accounts
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat label="Invested Fixed Income" value={formatInr(summary.totalInvested, true)} />
        <KpiStat label="Accrued Interest" value={formatInr(summary.totalAccrued, true)} />
        <KpiStat
          label="Unrealised PnL"
          value={formatInr(summary.totalUnrealisedPnl, true)}
          tone={summary.totalUnrealisedPnl >= 0 ? 'positive' : 'negative'}
        />
        <KpiStat
          label="Realised PnL"
          value={formatInr(summary.totalRealisedPnl, true)}
          tone={summary.totalRealisedPnl >= 0 ? 'positive' : 'negative'}
        />
        <KpiStat
          label="Coupon Income / Fees"
          value={formatInr(summary.totalCouponIncome, true)}
          subtext={`Tx Costs: ${formatInr(summary.totalTransactionCosts, true)}`}
          tone="positive"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Sector Concentration (% of Invested Portfolio)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sectorData} layout="vertical" margin={{ left: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis type="number" tick={{ fontSize: 11 }} unit="%" />
                  <YAxis type="category" dataKey="sector" tick={{ fontSize: 11 }} width={125} />
                  <Tooltip formatter={(val) => [`${Number(val).toFixed(2)}%`, 'Weight']} />
                  <Bar dataKey="pct" fill="#0b192c" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Duration vs Total Return Dispersion (50 Accounts)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 10, right: 20, bottom: 10, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    type="number"
                    dataKey="duration"
                    name="Duration"
                    unit="y"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="returnPct"
                    name="Return"
                    unit="%"
                    tick={{ fontSize: 11 }}
                  />
                  <ZAxis type="number" dataKey="aumCr" range={[40, 220]} name="AUM (Cr)" />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    formatter={(val, name) => [String(val), String(name)]}
                  />
                  <Scatter name="Client Accounts" data={scatterData} fill="#1e40af" />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Top & Bottom Performing Accounts</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="text-left px-4 py-2.5">Client</th>
                  <th className="text-left px-4 py-2.5">Archetype</th>
                  <th className="text-right px-4 py-2.5">NAV</th>
                  <th className="text-right px-4 py-2.5">Duration</th>
                  <th className="text-right px-4 py-2.5">Coupons Earned</th>
                  <th className="text-right px-4 py-2.5">Unrealised PnL</th>
                  <th className="text-right px-4 py-2.5">Max Drawdown</th>
                  <th className="text-right px-4 py-2.5">Return</th>
                </tr>
              </thead>
              <tbody>
                {[...clients]
                  .sort((a, b) => b.navReturnPct - a.navReturnPct)
                  .slice(0, 15)
                  .map((c) => (
                    <tr key={c.clientId} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-medium text-[#0b192c]">
                        {c.clientId} · {c.name}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{c.archetype}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatInr(c.totalMarketValue, true)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{c.portfolioDuration.toFixed(2)}y</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatInr(c.couponIncomeTotal)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatInr(c.unrealisedPnl)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatPct(c.maxDrawdownPct)}</td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono-tabular font-semibold ${
                          c.navReturnPct >= 0 ? 'text-[#15803d]' : 'text-red-700'
                        }`}
                      >
                        {c.navReturnPct >= 0 ? '+' : ''}
                        {formatPct(c.navReturnPct)}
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
