import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  KpiStat,
  StatusLabel,
  formatInr,
  formatInrExact,
  formatPct,
} from '../../src/client/components/ui/Primitives.tsx';
import { DashboardLayout, NAV_ITEMS } from '../../src/client/layouts/DashboardLayout.tsx';
import { OverviewPage } from '../../src/client/pages/OverviewPage.tsx';
import type { PortfolioSummaryResponse } from '../../src/client/types/api.ts';

describe('Frontend Component & Page Rendering', () => {
  it('formats INR currency and percentages cleanly', () => {
    expect(formatInr(12500000, true)).toBe('₹1.25 Cr');
    expect(formatInr(350000, true)).toBe('₹3.50 L');
    expect(formatInrExact(1025.5)).toContain('1,025.50');
    expect(formatPct(6.456, 2)).toBe('6.46%');
  });

  it('renders institutional UI primitives cleanly', () => {
    const html = renderToStaticMarkup(
      <Card>
        <CardHeader>
          <CardTitle>Mandate Health</CardTitle>
          <StatusLabel status="VALID" />
        </CardHeader>
        <CardContent>
          <KpiStat label="Aggregate AUM" value="₹130.63 Cr" subtext="Across 50 mandates" tone="positive" />
          <EmptyState title="No Exceptions" description="Zero breaches detected." />
        </CardContent>
      </Card>,
    );

    expect(html).toContain('Mandate Health');
    expect(html).toContain('VALID');
    expect(html).toContain('Aggregate AUM');
    expect(html).toContain('Zero breaches detected.');
  });

  it('renders DashboardLayout with all 12 navigation items and OverviewPage telemetry', () => {
    const mockSummary: PortfolioSummaryResponse = {
      totalClients: 50,
      totalAum: 1306296133.58,
      totalInitialCapital: 1225000000,
      totalCash: 145000000,
      cashAllocationPct: 11.1,
      totalInvested: 1150000000,
      totalAccrued: 11296133.58,
      totalUnrealisedPnl: 42000000,
      totalRealisedPnl: 12000000,
      totalCouponIncome: 58000000,
      totalTransactionCosts: 480000,
      aggregateReturnPct: 6.64,
      weightedDuration: 3.42,
      weightedLiquidity: 88.5,
      assetClassAllocation: { GSEC: 500000000, CORPORATE_BOND: 400000000, CASH: 145000000 },
      creditDistribution: { AAA: 750000000, AA: 250000000 },
      sectorAllocation: { Sovereign: 500000000, Banking: 300000000 },
      archetypeBreakdown: [
        { archetype: 'Conservative', client_count: 10, aum: 260000000, avg_return_pct: 5.9, avg_duration: 2.8 },
      ],
      orderCounts: { pending: 0, executed: 1659, rejected: 769, expired: 0 },
      navHistory: [
        { simDay: 0, asOfDate: '2026-01-01', totalNav: 1225632610, totalCash: 120000000, totalInvested: 1105000000, avgDuration: 3.5, avgDrawdownPct: 0 },
        { simDay: 730, asOfDate: '2028-01-01', totalNav: 1306296133, totalCash: 145000000, totalInvested: 1150000000, avgDuration: 3.4, avgDrawdownPct: 0.4 },
      ],
      simulation: {
        runId: 'SIM-1',
        seed: 20260101,
        startDate: '2026-01-01',
        currentDay: 730,
        currentDate: '2028-01-01',
        totalDays: 730,
        status: 'COMPLETED',
        benchmarkRate: 0.0645,
        marketRegime: 'NORMAL',
        totalAum: 1306296133.58,
        complianceBreaches: 0,
        lastStepMs: 10500,
        startedAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    };

    expect(NAV_ITEMS).toHaveLength(13);
    expect(NAV_ITEMS.some((n) => n.id === 'agents')).toBe(true);
    const html = renderToStaticMarkup(
      <DashboardLayout
        activePage="overview"
        onNavigate={() => {}}
        simulation={mockSummary.simulation}
        onRefresh={() => {}}
      >
        <OverviewPage
          summary={mockSummary}
          loading={false}
          error={null}
          onRetry={() => {}}
          onNavigate={() => {}}
        />
      </DashboardLayout>,
    );

    expect(html).toContain('Yubi Sentinel');
    expect(html).toContain('All 50 Clients');
    expect(html).toContain('Day 730 of 730');
    expect(html).toContain('1659 Executed');
  });
});
