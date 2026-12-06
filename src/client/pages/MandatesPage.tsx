import { useEffect, useState } from 'react';
import { CREDIT_RATINGS, INSTRUMENT_TYPES } from '../../shared/constants/financial.ts';
import type { MandateVersion } from '../../shared/types/domain.ts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  Input,
  LoadingState,
  Select,
  SuccessBanner,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { ClientListItem } from '../types/api.ts';

export function MandatesPage({
  clients,
  selectedClientId,
  onSelectClient,
}: {
  clients: ClientListItem[];
  selectedClientId: string;
  onSelectClient: (id: string) => void;
}) {
  const [activeMandate, setActiveMandate] = useState<MandateVersion | null>(null);
  const [history, setHistory] = useState<MandateVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Form fields bound to active mandate
  const [allowedAssetClasses, setAllowedAssetClasses] = useState<string[]>([]);
  const [minCreditRating, setMinCreditRating] = useState('AA');
  const [maxIssuerExposure, setMaxIssuerExposure] = useState('0.20');
  const [maxSectorExposure, setMaxSectorExposure] = useState('0.45');
  const [minDuration, setMinDuration] = useState('1.5');
  const [maxDuration, setMaxDuration] = useState('5.0');
  const [minLiquidityScore, setMinLiquidityScore] = useState('70');
  const [minCashReservePct, setMinCashReservePct] = useState('0.07');
  const [maxConcentration, setMaxConcentration] = useState('0.18');

  const loadMandate = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getClientMandate(id);
      setActiveMandate(res.activeMandate);
      setHistory(res.history);
      setAllowedAssetClasses(res.activeMandate.allowedAssetClasses);
      setMinCreditRating(res.activeMandate.minCreditRating);
      setMaxIssuerExposure(String(res.activeMandate.maxIssuerExposure));
      setMaxSectorExposure(String(res.activeMandate.maxSectorExposure));
      setMinDuration(String(res.activeMandate.minDuration));
      setMaxDuration(String(res.activeMandate.maxDuration));
      setMinLiquidityScore(String(res.activeMandate.minLiquidityScore));
      setMinCashReservePct(String(res.activeMandate.minCashReservePct));
      setMaxConcentration(String(res.activeMandate.maxConcentration));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load mandate');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setBanner(null);
    void loadMandate(selectedClientId);
  }, [selectedClientId]);

  const toggleAssetClass = (cls: string) => {
    setAllowedAssetClasses((prev) =>
      prev.includes(cls) ? prev.filter((x) => x !== cls) : [...prev, cls],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiClient.updateClientMandate(selectedClientId, {
        allowedAssetClasses,
        minCreditRating,
        maxIssuerExposure: Number(maxIssuerExposure),
        maxSectorExposure: Number(maxSectorExposure),
        minDuration: Number(minDuration),
        maxDuration: Number(maxDuration),
        minLiquidityScore: Number(minLiquidityScore),
        minCashReservePct: Number(minCashReservePct),
        maxConcentration: Number(maxConcentration),
      });
      setBanner(
        `Mandate updated to version v${res.newMandate.versionNumber} (policy hash ${res.newMandate.policyHash.slice(
          0,
          12,
        )}…). ${res.invalidatedOrderCount} stale pending order(s) invalidated.`,
      );
      await loadMandate(selectedClientId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mandate update failed');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !activeMandate) return <LoadingState message="Loading machine-readable mandate policy..." />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">Executable Investment Mandates</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Versioned, cryptographically hashed policy rules enforced on every trade. Updates invalidate stale approvals.
          </p>
        </div>
        <Select value={selectedClientId} onChange={(e) => onSelectClient(e.target.value)}>
          {clients.map((c) => (
            <option key={c.clientId} value={c.clientId}>
              {c.clientId} — {c.name} (v{c.currentMandateVersion})
            </option>
          ))}
        </Select>
      </div>

      {banner ? <SuccessBanner message={banner} /> : null}
      {error ? <ErrorState message={error} onRetry={() => loadMandate(selectedClientId)} /> : null}

      {activeMandate ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>
                Active Policy Configuration · {activeMandate.mandateId} (v{activeMandate.versionNumber})
              </CardTitle>
              <span className="text-xs font-mono-tabular text-slate-500">
                SHA-256: {activeMandate.policyHash.slice(0, 16)}…
              </span>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSave} className="space-y-4 text-xs">
                <div>
                  <label className="block font-semibold text-[#0b192c] mb-2">Allowed Asset Classes</label>
                  <div className="flex flex-wrap gap-3">
                    {INSTRUMENT_TYPES.map((cls) => (
                      <label key={cls} className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowedAssetClasses.includes(cls)}
                          onChange={() => toggleAssetClass(cls)}
                          className="rounded border-slate-300"
                        />
                        <span>{cls}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Minimum Credit Rating</label>
                    <Select
                      value={minCreditRating}
                      onChange={(e) => setMinCreditRating(e.target.value)}
                      className="w-full"
                    >
                      {CREDIT_RATINGS.slice(0, 11).map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Min Duration (yrs)</label>
                    <Input
                      type="number"
                      step="0.1"
                      value={minDuration}
                      onChange={(e) => setMinDuration(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Max Duration (yrs)</label>
                    <Input
                      type="number"
                      step="0.1"
                      value={maxDuration}
                      onChange={(e) => setMaxDuration(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Max Issuer Exposure (0–1)</label>
                    <Input
                      type="number"
                      step="0.01"
                      value={maxIssuerExposure}
                      onChange={(e) => setMaxIssuerExposure(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Max Sector Exposure (0–1)</label>
                    <Input
                      type="number"
                      step="0.01"
                      value={maxSectorExposure}
                      onChange={(e) => setMaxSectorExposure(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Max Single Concentration (0–1)</label>
                    <Input
                      type="number"
                      step="0.01"
                      value={maxConcentration}
                      onChange={(e) => setMaxConcentration(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Min Liquidity Score (0–100)</label>
                    <Input
                      type="number"
                      step="1"
                      value={minLiquidityScore}
                      onChange={(e) => setMinLiquidityScore(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Min Cash Reserve Ratio (0–1)</label>
                    <Input
                      type="number"
                      step="0.01"
                      value={minCashReservePct}
                      onChange={(e) => setMinCashReservePct(e.target.value)}
                    />
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <Button type="submit" variant="primary" disabled={saving || allowedAssetClasses.length === 0}>
                    {saving ? 'Creating New Version…' : 'Publish New Mandate Version'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Mandate Version History ({history.length})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {history.map((v) => (
                <div key={v.versionId} className="border border-slate-200 rounded-md p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0b192c]">Version v{v.versionNumber}</span>
                    <span className="font-mono-tabular text-slate-500">{v.minCreditRating}+</span>
                  </div>
                  <div className="text-slate-600 font-mono-tabular">
                    Dur [{v.minDuration.toFixed(1)}, {v.maxDuration.toFixed(1)}]y · Cash &ge;{' '}
                    {formatPct(v.minCashReservePct * 100, 1)}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400">
                    Hash: {v.policyHash.slice(0, 20)}…
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
