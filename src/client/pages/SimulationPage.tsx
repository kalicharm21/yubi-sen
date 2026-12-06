import { useEffect, useState } from 'react';
import type { SimulationStatus } from '../../shared/types/domain.ts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  Input,
  KpiStat,
  LoadingState,
  StatusLabel,
  SuccessBanner,
  formatInr,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { SimulationEventsResponse } from '../types/api.ts';

export function SimulationPage({
  onSimulationUpdated,
}: {
  onSimulationUpdated: () => void;
}) {
  const [status, setStatus] = useState<(SimulationStatus & { backgroundLoopActive: boolean }) | null>(null);
  const [events, setEvents] = useState<SimulationEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [seedInput, setSeedInput] = useState('20260101');

  const loadAll = async () => {
    setError(null);
    try {
      const [st, ev] = await Promise.all([
        apiClient.getSimulationStatus(),
        apiClient.getSimulationEvents(),
      ]);
      setStatus(st);
      setEvents(ev);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load simulation status');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  // Poll gently while background simulation loop is active
  useEffect(() => {
    if (!status?.backgroundLoopActive) return;
    const id = setInterval(() => {
      void loadAll();
      onSimulationUpdated();
    }, 1500);
    return () => clearInterval(id);
  }, [status?.backgroundLoopActive]);

  const runAction = async (fn: () => Promise<void>, message: string) => {
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      await fn();
      setBanner(message);
      await loadAll();
      onSimulationUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation command failed');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !status) return <LoadingState message="Loading 730-day simulation scheduler..." />;
  if (error && !status) return <ErrorState message={error} onRetry={loadAll} />;
  if (!status) return null;

  const pct = status.totalDays > 0 ? Math.min(100, (status.currentDay / status.totalDays) * 100) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0b192c]">730-Day Simulation Control Centre</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Reproducible deterministic event scheduler · Rate regimes, coupons, maturities, rebalancing, and coordination
        </p>
      </div>

      {banner ? <SuccessBanner message={banner} /> : null}
      {error ? <ErrorState message={error} onRetry={loadAll} /> : null}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiStat
          label="Simulation Progress"
          value={`Day ${status.currentDay} / ${status.totalDays}`}
          subtext={`${pct.toFixed(1)}% · ${status.currentDate}`}
        />
        <KpiStat label="Engine Status" value={status.status} subtext={`Seed: ${status.seed}`} />
        <KpiStat label="Benchmark Rate" value={`${(status.benchmarkRate * 100).toFixed(2)}%`} subtext={status.marketRegime} />
        <KpiStat label="Total AUM" value={formatInr(status.totalAum, true)} />
        <KpiStat
          label="Executed Breaches"
          value={String(status.complianceBreaches)}
          subtext={`Last step: ${status.lastStepMs.toFixed(1)} ms`}
          tone={status.complianceBreaches === 0 ? 'positive' : 'negative'}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Scheduler Controls</CardTitle>
          <StatusLabel status={status.backgroundLoopActive ? 'RUNNING' : status.status} />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-[#1e40af] transition-all" style={{ width: `${pct}%` }} />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!status.backgroundLoopActive ? (
              <Button
                variant="primary"
                size="sm"
                disabled={busy || status.currentDay >= status.totalDays || status.status === 'SAFE_HALT'}
                onClick={() =>
                  runAction(async () => {
                    await apiClient.startSimulation(5);
                  }, 'Background simulation started (5 days/tick).')
                }
              >
                {status.currentDay > 0 ? 'Resume' : 'Start'} Auto-Run
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    await apiClient.pauseSimulation();
                  }, 'Simulation paused.')
                }
              >
                Pause
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              disabled={busy || status.currentDay >= status.totalDays}
              onClick={() =>
                runAction(async () => {
                  await apiClient.stepSimulation(1);
                }, 'Advanced simulation by 1 day.')
              }
            >
              Step +1 Day
            </Button>

            <Button
              variant="secondary"
              size="sm"
              disabled={busy || status.currentDay >= status.totalDays}
              onClick={() =>
                runAction(async () => {
                  await apiClient.stepSimulation(15);
                }, 'Advanced simulation by 15 days.')
              }
            >
              Step +15 Days
            </Button>

            <Button
              variant="secondary"
              size="sm"
              disabled={busy || status.currentDay >= status.totalDays}
              onClick={() =>
                runAction(async () => {
                  await apiClient.stepSimulation(60);
                }, 'Advanced simulation by 60 days.')
              }
            >
              Step +60 Days
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={busy || status.currentDay >= status.totalDays}
              onClick={() =>
                runAction(async () => {
                  await apiClient.stepSimulation(status.totalDays - status.currentDay);
                }, 'Completed remaining simulation days to Day 730.')
              }
            >
              Run to Day 730
            </Button>

            <div className="flex items-center gap-2 ml-auto">
              <Input
                type="number"
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value)}
                className="w-28"
                aria-label="Simulation seed"
              />
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    await apiClient.resetSimulation(Number(seedInput) || 20260101);
                  }, `Reset simulation to Day 0 with seed ${seedInput}.`)
                }
              >
                Reset (Seed)
              </Button>
              <Button
                variant={status.status === 'SAFE_HALT' ? 'secondary' : 'outline'}
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    async () => {
                      await apiClient.setSafeHalt(status.status !== 'SAFE_HALT');
                    },
                    status.status === 'SAFE_HALT'
                      ? 'Systemic SAFE_HALT cleared; normal operations resumed.'
                      : 'Systemic SAFE_HALT engaged; all order executions halted.',
                  )
                }
              >
                {status.status === 'SAFE_HALT' ? 'Clear SAFE_HALT' : 'Engage SAFE_HALT'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Macro & Credit Market Events ({events?.marketEvents.length ?? 0})</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {events && events.marketEvents.length > 0 ? (
                events.marketEvents.map((ev) => (
                  <div key={ev.eventId} className="px-5 py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#0b192c]">{ev.title}</span>
                      <span className="font-mono-tabular text-slate-500">
                        D{ev.simDay} · {ev.eventDate}
                      </span>
                    </div>
                    <p className="text-slate-600">{ev.description}</p>
                    <p className="text-slate-500">{ev.impactSummary}</p>
                  </div>
                ))
              ) : (
                <div className="p-6 text-xs text-slate-500 text-center">
                  Advance simulation past Day 45 to observe issuances, rate shifts, and credit events.
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Cross-Client Coordination Decisions ({events?.coordinationDecisions.length ?? 0})</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {events && events.coordinationDecisions.length > 0 ? (
                events.coordinationDecisions.map((cd) => (
                  <div key={cd.decisionId} className="px-5 py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono-tabular font-semibold text-[#0b192c]">
                        D{cd.simDay} · {cd.instrumentId}
                      </span>
                      <StatusLabel
                        status={cd.capacityConstrained ? 'PRO-RATA SCALED' : 'FULL FILL'}
                        variant={cd.capacityConstrained ? 'warning' : 'success'}
                      />
                    </div>
                    <p className="text-slate-600">{cd.explanation}</p>
                    <div className="text-[11px] font-mono-tabular text-slate-500">
                      Demand: {cd.totalDemandQty} · Capacity: {cd.availableLiquidityQty} · Clients:{' '}
                      {cd.allocations.length}
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-6 text-xs text-slate-500 text-center">
                  No multi-client demand contention events logged yet.
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
