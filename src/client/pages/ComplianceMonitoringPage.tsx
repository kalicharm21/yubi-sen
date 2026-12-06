import { useEffect, useState } from 'react';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  KpiStat,
  LoadingState,
  StatusLabel,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { ComplianceOverviewResponse } from '../types/api.ts';

export function ComplianceMonitoringPage() {
  const [data, setData] = useState<ComplianceOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCompliance = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getComplianceOverview();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load compliance data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCompliance();
  }, []);

  if (loading && !data) return <LoadingState message="Loading independent compliance audit..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadCompliance} />;
  if (!data) return null;

  const passRate = data.totalChecks > 0 ? (data.passedChecks / data.totalChecks) * 100 : 100;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">Independent Compliance Engine Monitoring</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          12 deterministic pre-trade & execution rules enforced atomically; failures unconditionally block settlement
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiStat label="Total Rule Evaluations" value={data.totalChecks.toLocaleString()} />
        <KpiStat label="Passed Checks" value={data.passedChecks.toLocaleString()} subtext={formatPct(passRate)} tone="positive" />
        <KpiStat
          label="Blocked Violations"
          value={data.failedChecks.toLocaleString()}
          subtext="Prevented prior to execution"
        />
        <KpiStat
          label="Executed Compliance Breaches"
          value={String(data.executedComplianceBreaches)}
          subtext="Zero-breach execution invariant"
          tone={data.executedComplianceBreaches === 0 ? 'positive' : 'negative'}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Rule-by-Rule Compliance Scorecard (12 Mandatory Rules)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="text-left px-4 py-2.5">Rule ID</th>
                  <th className="text-left px-4 py-2.5">Rule Name</th>
                  <th className="text-right px-4 py-2.5">Total Evaluations</th>
                  <th className="text-right px-4 py-2.5">Passed</th>
                  <th className="text-right px-4 py-2.5">Blocked (Fail)</th>
                  <th className="text-right px-4 py-2.5">Pass Rate</th>
                </tr>
              </thead>
              <tbody>
                {data.byRule.map((r) => {
                  const rate = r.total > 0 ? (r.passed / r.total) * 100 : 100;
                  return (
                    <tr key={`${r.ruleId}-${r.ruleName}`} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono-tabular font-semibold text-[#0b192c]">{r.ruleId}</td>
                      <td className="px-4 py-2.5 text-slate-700">{r.ruleName}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{r.total.toLocaleString()}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-[#15803d]">
                        {r.passed.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-red-700">
                        {r.failed.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{formatPct(rate)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent Blocked Compliance Violations ({data.recentFailures.length})</CardTitle>
          <span className="text-xs text-slate-500">Orders rejected before execution</span>
        </CardHeader>
        <CardContent className="p-0">
          {data.recentFailures.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">No compliance rejections recorded yet.</div>
          ) : (
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 sticky top-0">
                    <th className="text-left px-4 py-2">Day</th>
                    <th className="text-left px-4 py-2">Client</th>
                    <th className="text-left px-4 py-2">Order</th>
                    <th className="text-left px-4 py-2">Rule</th>
                    <th className="text-left px-4 py-2">Actual vs Limit</th>
                    <th className="text-left px-4 py-2">Explanation</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentFailures.map((f) => (
                    <tr key={f.check_id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono-tabular">D{f.sim_day}</td>
                      <td className="px-4 py-2 font-medium">
                        {f.client_id} · {f.client_name}
                      </td>
                      <td className="px-4 py-2 font-mono-tabular">
                        {f.side} {f.quantity} {f.instrument_id}
                      </td>
                      <td className="px-4 py-2">
                        <StatusLabel status={f.rule_id} variant="error" />
                      </td>
                      <td className="px-4 py-2 font-mono-tabular text-slate-600">
                        {f.actual_value} / {f.limit_value}
                      </td>
                      <td className="px-4 py-2 text-slate-700">{f.explanation}</td>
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
