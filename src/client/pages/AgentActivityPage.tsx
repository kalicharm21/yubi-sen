import { useEffect, useState } from 'react';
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
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { AiActivityResponse, AiHealthResponse, ClientListItem } from '../types/api.ts';

export function AgentActivityPage({
  clients,
  onPortfolioChanged,
}: {
  clients: ClientListItem[];
  onPortfolioChanged: () => void;
}) {
  const [health, setHealth] = useState<AiHealthResponse | null>(null);
  const [activity, setActivity] = useState<AiActivityResponse | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<string>('CLI-001');
  const [executeProposals, setExecuteProposals] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadData = async (probe = false) => {
    setError(null);
    try {
      const [h, act] = await Promise.all([apiClient.getAiHealth(probe), apiClient.getAiActivity()]);
      setHealth(h);
      setActivity(act);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI provider activity');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(false);
  }, []);

  const handleRunReview = async () => {
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiClient.reviewClientWithAgents(selectedClientId, executeProposals);
      setBanner(
        `Completed 5-agent review for ${res.clientId} (Review verdict: ${res.reviewAgent.data.verdict}, ${res.recommendationsPersisted} recommendation(s) persisted, ${res.ordersExecuted} executed / ${res.ordersRejected} rejected).`,
      );
      await loadData(false);
      if (executeProposals && res.ordersExecuted > 0) {
        onPortfolioChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Multi-agent review failed');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !health) {
    return <LoadingState message="Loading Groq provider health and multi-agent activity logs..." />;
  }
  if (error && !health) {
    return <ErrorState message={error} onRetry={() => void loadData(false)} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">Multi-Agent Governance & Groq AI Activity</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Five role-restricted advisory agents powered exclusively by Groq SDK · Deterministic compliance retains execution authority
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void loadData(true)}>
            Verify Groq Connection
          </Button>
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} /> : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData(false)} /> : null}

      {health ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <KpiStat
            label="Groq Provider Status"
            value={health.connectionStatus}
            subtext={`Configured: ${health.configured ? 'Yes' : 'No'} · Enabled: ${health.enabled ? 'Yes' : 'No'}`}
            tone={health.connectionStatus === 'CONNECTED' ? 'positive' : 'accent'}
          />
          <KpiStat
            label="Primary & Review Models"
            value={health.model}
            subtext={`Review: ${health.reviewModel}`}
          />
          <KpiStat
            label="Total Invocations"
            value={String(health.totalInvocations)}
            subtext={`Groq AI: ${health.successfulAiInvocations} · Fallback: ${health.fallbackInvocations}`}
          />
          <KpiStat
            label="Persisted Tokens Used"
            value={String(activity?.summary.totalTokens ?? 0)}
            subtext={`Avg latency: ${(activity?.summary.avgLatencyMs ?? 0).toFixed(1)} ms`}
          />
          <KpiStat
            label="Last Successful Request"
            value={health.lastSuccessfulRequestAt ? health.lastSuccessfulRequestAt.slice(11, 19) + ' UTC' : 'None yet'}
            subtext={health.lastError ? health.lastError.slice(0, 48) : 'Zero active provider faults'}
          />
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Run On-Demand 5-Agent Client Review</CardTitle>
          <StatusLabel
            status={health?.enabled ? 'GROQ LIVE + DETERMINISTIC FALLBACK' : 'OFFLINE DETERMINISTIC MODE'}
            variant={health?.enabled ? 'info' : 'neutral'}
          />
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Select
            value={selectedClientId}
            onChange={(e) => setSelectedClientId(e.target.value)}
            aria-label="Select client for multi-agent review"
            className="min-w-60"
          >
            {(clients.length > 0 ? clients : [{ clientId: 'CLI-001', name: 'Aarav Endowment', archetype: 'Conservative' }]).map(
              (c) => (
                <option key={c.clientId} value={c.clientId}>
                  {c.clientId} — {c.name} ({c.archetype})
                </option>
              ),
            )}
          </Select>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={executeProposals}
              onChange={(e) => setExecuteProposals(e.target.checked)}
            />
            Submit approved proposals to Compliance & Execution Engine
          </label>

          <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleRunReview()}>
            {busy ? 'Running 5 Agents...' : 'Run 5-Agent Review'}
          </Button>
        </CardContent>
      </Card>

      {activity ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Agent Role & Permission Boundaries ({activity.agentRoles.length} Agents)</CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Agent</th>
                    <th className="px-4 py-2.5 font-semibold">Scope</th>
                    <th className="px-4 py-2.5 font-semibold">Allowed Permissions</th>
                    <th className="px-4 py-2.5 font-semibold">Strictly Forbidden</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activity.agentRoles.map((role) => (
                    <tr key={role.agentName} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-[#0b192c] whitespace-nowrap">{role.title}</td>
                      <td className="px-4 py-2.5 text-slate-600">{role.description}</td>
                      <td className="px-4 py-2.5 font-mono-tabular text-[11px] text-[#1e40af]">
                        {role.allowedPermissions.join(', ')}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tabular text-[11px] text-red-700">
                        {role.forbiddenCapabilities.join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle>Persisted Agent Recommendations ({activity.recommendations.length})</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {activity.recommendations.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No Agent Recommendations Logged Yet"
                      description="Trigger a 5-agent client review above to inspect structured proposals, governance review verdicts, and downstream compliance outcomes."
                    />
                  </div>
                ) : (
                  <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                    {activity.recommendations.map((rec) => (
                      <div key={rec.recommendationId} className="px-5 py-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0b192c]">
                            {rec.clientId} · {rec.agentName}
                          </span>
                          <StatusLabel
                            status={rec.reviewStatus}
                            variant={
                              rec.reviewStatus === 'APPROVED'
                                ? 'success'
                                : rec.reviewStatus === 'VETOED'
                                  ? 'error'
                                  : 'warning'
                            }
                          />
                        </div>
                        {rec.instrumentId ? (
                          <div className="font-mono-tabular text-[11px] text-[#1e40af]">
                            Proposal: {rec.side} {rec.quantity} × {rec.instrumentId} · Status:{' '}
                            {rec.executionStatus ?? 'PROPOSAL_ONLY'}
                          </div>
                        ) : null}
                        <p className="text-slate-600">{rec.rationale}</p>
                        {rec.reviewNotes ? (
                          <p className="text-[11px] text-slate-500">Review: {rec.reviewNotes}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Persisted AI Invocation Telemetry ({activity.invocations.length})</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {activity.invocations.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No AI Invocations Recorded Yet"
                      description="Invocation telemetry captures real Groq token counts, latency, input hashes, and fallback outcomes without fabricating AI metrics."
                    />
                  </div>
                ) : (
                  <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                    {activity.invocations.map((inv) => (
                      <div key={inv.invocationId} className="px-5 py-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0b192c]">
                            {inv.agentName} ({inv.clientId ?? 'SYSTEM'})
                          </span>
                          <StatusLabel
                            status={inv.status}
                            variant={
                              inv.status === 'SUCCESS'
                                ? 'success'
                                : inv.status === 'FALLBACK'
                                  ? 'neutral'
                                  : 'error'
                            }
                          />
                        </div>
                        <div className="font-mono-tabular text-[11px] text-slate-500">
                          Model: {inv.model} · Tokens: {inv.totalTokens} ({inv.promptTokens}/{inv.completionTokens}) ·{' '}
                          {inv.latencyMs.toFixed(1)} ms
                        </div>
                        {inv.errorMessage ? (
                          <div className="text-[11px] text-amber-700">{inv.errorMessage}</div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
