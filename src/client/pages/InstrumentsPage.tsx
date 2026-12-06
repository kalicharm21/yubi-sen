import { useEffect, useState } from 'react';
import { CREDIT_RATINGS, INSTRUMENT_TYPES, SECTORS } from '../../shared/constants/financial.ts';
import type { Instrument } from '../../shared/types/domain.ts';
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
  StatusLabel,
  formatPct,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api-client.ts';
import type { InstrumentPricingResponse } from '../types/api.ts';

export function InstrumentsPage() {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [sector, setSector] = useState('');
  const [rating, setRating] = useState('');
  const [pricingDetail, setPricingDetail] = useState<InstrumentPricingResponse | null>(null);
  const [pricingLoading, setPricingLoading] = useState(false);

  const loadInstruments = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getInstruments({
        search: search || undefined,
        type: type || undefined,
        sector: sector || undefined,
        rating: rating || undefined,
      });
      setInstruments(res.instruments);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load instruments');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInstruments();
  }, [type, sector, rating]);

  const inspectPricing = async (instrumentId: string) => {
    setPricingLoading(true);
    try {
      const res = await apiClient.getInstrumentPricing(instrumentId);
      setPricingDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to price bond');
    } finally {
      setPricingLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b192c]">Fixed-Income Instrument Universe</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Government securities, corporate bonds, NCDs, and commercial paper priced via deterministic cash-flow schedules
          </p>
        </div>
        <span className="text-xs font-mono-tabular text-slate-600">{instruments.length} instruments</span>
      </div>

      <Card>
        <CardContent className="py-3.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadInstruments();
            }}
            className="flex flex-wrap items-center gap-3"
          >
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ISIN, Instrument ID, or Issuer…"
              className="flex-1 min-w-[200px]"
            />
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">All Types</option>
              {INSTRUMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
            <Select value={sector} onChange={(e) => setSector(e.target.value)}>
              <option value="">All Sectors</option>
              {SECTORS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Select value={rating} onChange={(e) => setRating(e.target.value)}>
              <option value="">All Ratings</option>
              {CREDIT_RATINGS.slice(0, 11).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        </CardContent>
      </Card>

      {pricingDetail ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Bond Pricing & Coupon Cash-Flow Schedule · {pricingDetail.instrument.instrumentId}
            </CardTitle>
            <Button size="sm" variant="outline" onClick={() => setPricingDetail(null)}>
              Close Inspector
            </Button>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            {pricingLoading ? (
              <div>Calculating schedule…</div>
            ) : pricingDetail.pricing ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">Clean Price</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.cleanPrice.toFixed(4)}
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">Dirty Price</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.dirtyPrice.toFixed(4)}
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">Accrued Int.</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.accruedInterest.toFixed(4)}
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">YTM</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {formatPct(pricingDetail.pricing.yieldToMaturity * 100)}
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">Mod Duration</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.modifiedDuration.toFixed(3)}y
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">Convexity</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.convexity.toFixed(2)}
                    </div>
                  </div>
                  <div className="p-3 border border-slate-200 rounded">
                    <div className="text-slate-500">DV01 / unit</div>
                    <div className="font-mono-tabular font-semibold text-sm mt-0.5">
                      {pricingDetail.pricing.dv01.toFixed(4)}
                    </div>
                  </div>
                </div>
                <div className="max-h-52 overflow-y-auto border border-slate-200 rounded">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="text-left px-3 py-2">#</th>
                        <th className="text-left px-3 py-2">Payment Date</th>
                        <th className="text-right px-3 py-2">Year Frac</th>
                        <th className="text-right px-3 py-2">Coupon</th>
                        <th className="text-right px-3 py-2">Principal</th>
                        <th className="text-right px-3 py-2">Total Flow</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricingDetail.schedule.map((cf) => (
                        <tr key={cf.periodIndex} className="border-b border-slate-100">
                          <td className="px-3 py-1.5 font-mono-tabular">{cf.periodIndex}</td>
                          <td className="px-3 py-1.5 font-mono-tabular">{cf.paymentDate}</td>
                          <td className="px-3 py-1.5 text-right font-mono-tabular">
                            {cf.yearFractionFromSettlement.toFixed(4)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono-tabular">{cf.couponAmount.toFixed(2)}</td>
                          <td className="px-3 py-1.5 text-right font-mono-tabular">{cf.principalAmount.toFixed(2)}</td>
                          <td className="px-3 py-1.5 text-right font-mono-tabular font-semibold">
                            {cf.totalCashFlow.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="text-slate-500">Instrument has matured; no future cash flows remain.</div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {loading ? (
        <LoadingState message="Loading instrument universe..." />
      ) : error ? (
        <ErrorState message={error} onRetry={loadInstruments} />
      ) : instruments.length === 0 ? (
        <EmptyState title="No instruments match filter" description="Broaden your type, sector, or rating filters." />
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="text-left font-semibold px-4 py-2.5">Instrument</th>
                    <th className="text-left font-semibold px-4 py-2.5">Issuer & Sector</th>
                    <th className="text-center font-semibold px-4 py-2.5">Rating</th>
                    <th className="text-right font-semibold px-4 py-2.5">Coupon / Freq</th>
                    <th className="text-right font-semibold px-4 py-2.5">Clean Price</th>
                    <th className="text-right font-semibold px-4 py-2.5">YTM</th>
                    <th className="text-right font-semibold px-4 py-2.5">Mod Dur</th>
                    <th className="text-right font-semibold px-4 py-2.5">Liq Score</th>
                    <th className="text-right font-semibold px-4 py-2.5">Maturity</th>
                    <th className="text-right font-semibold px-4 py-2.5">Supply</th>
                    <th className="text-center font-semibold px-4 py-2.5">Status</th>
                    <th className="text-right font-semibold px-4 py-2.5">Cashflows</th>
                  </tr>
                </thead>
                <tbody>
                  {instruments.map((inst) => (
                    <tr key={inst.instrumentId} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-mono-tabular font-semibold text-[#0b192c]">{inst.instrumentId}</div>
                        <div className="text-[11px] text-slate-500">
                          {inst.isin} · {inst.instrumentType}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="text-[#0b192c]">{inst.issuerName}</div>
                        <div className="text-[11px] text-slate-500">
                          {inst.sector} · {inst.paymentConvention}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono-tabular font-semibold">{inst.creditRating}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">
                        {formatPct(inst.couponRate * 100)} / {inst.couponFrequency}x
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{inst.marketPrice.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular font-medium text-[#1e40af]">
                        {formatPct(inst.yieldToMaturity * 100)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{inst.modifiedDuration.toFixed(2)}y</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{inst.liquidityScore.toFixed(0)}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">{inst.maturityDate}</td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular">
                        {inst.availableSupply.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <StatusLabel status={inst.status} />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button size="sm" variant="outline" onClick={() => inspectPricing(inst.instrumentId)}>
                          Price
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
