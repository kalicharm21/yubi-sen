import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
  formatInr,
  formatPct,
} from '../components/ui/Primitives.tsx';
import type { NavPageId, PortfolioSummaryResponse } from '../types/api.ts';

const CHART_COLORS = ['#0b192c', '#1e40af', '#2563eb', '#15803d', '#0f766e', '#475569'];

export function OverviewPage({
  summary,
  loading,
  error,
  onRetry,
  onNavigate,
}: {
  summary: PortfolioSummaryResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate: (page: NavPageId) => void;
}) {
  if (loading && !summary) return <LoadingState message="Loading aggregate portfolio telemetry..." />;
  if (error && !summary) return <ErrorState message={error} onRetry={onRetry} />;
  if (!summary) {
    return (
      <EmptyState
        title="No portfolio data seeded"
        description="Initialize the 50 client accounts and fixed-income universe from the Simulation Centre."
        action={<Button onClick={() => onNavigate('simulation')}>Open Simulation Centre</Button>}
      />
    );
  }

  const simPct =
    summary.simulation.totalDays > 0
      ? Math.min(100, (summary.simulation.currentDay / summary.simulation.totalDays) * 100)
      : 0;

  const assetData = Object.entries(summary.assetClassAllocation).map(([name, value]) => ({
    name: name.replace('_', ' '),
    valueCr: Number((value / 1e7).toFixed(2)),
    pct: summary.totalAum > 0 ? Number(((value / summary.totalAum) * 100).toFixed(2)) : 0,
  }));

  const creditData = Object.entries(summary.creditDistribution).map(([rating, value]) => ({
    rating,
    valueCr: Number((value / 1e7).toFixed(2)),
    pct: summary.totalInvested > 0 ? Number(((value / summary.totalInvested) * 100).toFixed(2)) : 0,
  }));

  const navSeries = summary.navHistory.map((pt) => ({
    day: `D${pt.simDay}`,
    navCr: Number((pt.totalNav / 1e7).toFixed(2)),
    cashCr: Number((pt.totalCash / 1e7).toFixed(2)),
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">Institutional Portfolio Overview</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Authoritative aggregate state across {summary.totalClients} independent fixed-income accounts · Seed{' '}
            <span className="font-mono-tabular">{summary.simulation.seed}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => onNavigate('clients')}>
            Inspect 50 Clients
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('simulation')}>
            Simulation Controls
          </Button>
        </div>
      </div>

      {/* Primary KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat
          label="Total Assets Under Management"
          value={formatInr(summary.totalAum, true)}
          subtext={`Initial: ${formatInr(summary.totalInitialCapital, true)}`}
        />
        <KpiStat
          label="Client Accounts"
          value={String(summary.totalClients)}
          subtext="5 archetypes · 10 accounts each"
        />
        <KpiStat
          label="Aggregate Return"
          value={`${summary.aggregateReturnPct >= 0 ? '+' : ''}${formatPct(summary.aggregateReturnPct)}`}
          subtext={`Coupons: ${formatInr(summary.totalCouponIncome, true)}`}
          tone={summary.aggregateReturnPct >= 0 ? 'positive' : 'negative'}
        />
        <KpiStat
          label="Cash Allocation"
          value={formatPct(summary.cashAllocationPct)}
          subtext={`Cash: ${formatInr(summary.totalCash, true)}`}
        />
        <KpiStat
          label="Compliance & Execution"
          value={`${summary.orderCounts.executed} Executed`}
          subtext={`${summary.orderCounts.rejected} Rejected · ${summary.simulation.complianceBreaches} Breaches`}
          tone={summary.simulation.complianceBreaches === 0 ? 'positive' : 'negative'}
        />
      </div>

      {/* Simulation Progress Strip */}
      <Card>
        <CardContent className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-4 text-xs mb-2">
            <div className="font-semibold text-[#0b192c]">
              730-Day Simulation Horizon · Day {summary.simulation.currentDay} of {summary.simulation.totalDays}
            </div>
            <div className="text-slate-600 font-mono-tabular">
              As-Of {summary.simulation.currentDate} · Avg Duration {summary.weightedDuration.toFixed(2)}y · Avg
              Liquidity {summary.weightedLiquidity.toFixed(1)}/100
            </div>
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#1e40af] transition-all"
              style={{ width: `${simPct}%` }}
            />
          </div>
        </CardContent>
      </Card>

      {/* Main Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Aggregate NAV vs Cash Trajectory (₹ Cr)</CardTitle>
            <span className="text-xs text-slate-500 font-mono-tabular">{navSeries.length} daily observations</span>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full">
              {navSeries.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={navSeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#475569' }} domain={['auto', 'auto']} />
                    <Tooltip
                      formatter={(val) => [`₹${Number(val).toFixed(2)} Cr`, '']}
                      contentStyle={{ fontSize: 12, borderColor: '#cbd5e1' }}
                    />
                    <Area
                      type="monotone"
                      dataKey="navCr"
                      name="Total NAV"
                      stroke="#0b192c"
                      fill="#dbeafe"
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="cashCr"
                      name="Cash Balance"
                      stroke="#15803d"
                      fill="#dcfce7"
                      strokeWidth={1.5}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  Run simulation days to populate NAV trajectory.
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Credit-Quality Distribution (%)</CardTitle>
            <span className="text-xs text-slate-500">Invested Fixed Income</span>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={creditData} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} unit="%" />
                  <YAxis type="category" dataKey="rating" tick={{ fontSize: 11, fill: '#0b192c' }} width={48} />
                  <Tooltip
                    formatter={(val) => [`${Number(val).toFixed(2)}%`, 'Share']}
                    contentStyle={{ fontSize: 12, borderColor: '#cbd5e1' }}
                  />
                  <Bar dataKey="pct" radius={[0, 4, 4, 0]}>
                    {creditData.map((entry, idx) => (
                      <Cell key={entry.rating} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Archetype & Asset Class Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Asset Class Allocation</CardTitle>
            <span className="text-xs text-slate-500">Total AUM Breakdown</span>
          </CardHeader>
          <CardContent>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={assetData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} unit="%" />
                  <Tooltip
                    formatter={(val) => [`${Number(val).toFixed(2)}%`, 'AUM Weight']}
                    contentStyle={{ fontSize: 12, borderColor: '#cbd5e1' }}
                  />
                  <Bar dataKey="pct" fill="#1e40af" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Client Archetype Performance Summary</CardTitle>
            <span className="text-xs text-slate-500">5 Archetypes · 10 Accounts Each</span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="text-left font-semibold px-4 py-2.5">Archetype</th>
                    <th className="text-right font-semibold px-4 py-2.5">Accounts</th>
                    <th className="text-right font-semibold px-4 py-2.5">Total AUM</th>
                    <th className="text-right font-semibold px-4 py-2.5">Avg Duration</th>
                    <th className="text-right font-semibold px-4 py-2.5">Avg Return</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.archetypeBreakdown.map((row) => (
                    <tr key={row.archetype} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-medium text-[#0b192c]">{row.archetype}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{row.client_count}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatInr(row.aum, true)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{row.avg_duration.toFixed(2)}y</td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono-tabular font-medium ${
                          row.avg_return_pct >= 0 ? 'text-[#15803d]' : 'text-red-700'
                        }`}
                      >
                        {row.avg_return_pct >= 0 ? '+' : ''}
                        {row.avg_return_pct.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
