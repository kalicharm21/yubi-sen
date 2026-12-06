import { useCallback, useEffect, useState } from 'react';
import { DashboardLayout } from './layouts/DashboardLayout.tsx';
import { AgentActivityPage } from './pages/AgentActivityPage.tsx';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { AuditLedgerPage } from './pages/AuditLedgerPage.tsx';
import { ClientDetailPage } from './pages/ClientDetailPage.tsx';
import { ClientsPage } from './pages/ClientsPage.tsx';
import { ComplianceMonitoringPage } from './pages/ComplianceMonitoringPage.tsx';
import { InstrumentsPage } from './pages/InstrumentsPage.tsx';
import { LiquidityMonitoringPage } from './pages/LiquidityMonitoringPage.tsx';
import { MandatesPage } from './pages/MandatesPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { RiskMonitoringPage } from './pages/RiskMonitoringPage.tsx';
import { SimulationPage } from './pages/SimulationPage.tsx';
import { apiClient } from './services/api-client.ts';
import type { ClientListItem, NavPageId, PortfolioSummaryResponse } from './types/api.ts';

export default function App() {
  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [selectedClientId, setSelectedClientId] = useState<string>('CLI-001');
  const [summary, setSummary] = useState<PortfolioSummaryResponse | null>(null);
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, cliRes] = await Promise.all([
        apiClient.getSummary(),
        apiClient.getClients(),
      ]);
      setSummary(sumRes);
      setClients(cliRes.clients);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to Yubi Sentinel API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  const handleInspectClient = (clientId: string) => {
    setSelectedClientId(clientId);
    setActivePage('client-detail');
  };

  return (
    <DashboardLayout
      activePage={activePage}
      onNavigate={setActivePage}
      simulation={summary?.simulation ?? null}
      onRefresh={() => void loadCoreData()}
    >
      {activePage === 'overview' ? (
        <OverviewPage
          summary={summary}
          loading={loading}
          error={error}
          onRetry={() => void loadCoreData()}
          onNavigate={setActivePage}
        />
      ) : null}

      {activePage === 'clients' ? <ClientsPage onSelectClient={handleInspectClient} /> : null}

      {activePage === 'client-detail' ? (
        <ClientDetailPage
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
          clients={clients}
        />
      ) : null}

      {activePage === 'mandates' ? (
        <MandatesPage
          clients={clients}
          selectedClientId={selectedClientId}
          onSelectClient={setSelectedClientId}
        />
      ) : null}

      {activePage === 'instruments' ? <InstrumentsPage /> : null}

      {activePage === 'analytics' ? (
        <AnalyticsPage
          summary={summary}
          clients={clients}
          loading={loading}
          error={error}
          onRetry={() => void loadCoreData()}
        />
      ) : null}

      {activePage === 'risk' ? <RiskMonitoringPage /> : null}

      {activePage === 'liquidity' ? <LiquidityMonitoringPage /> : null}

      {activePage === 'compliance' ? <ComplianceMonitoringPage /> : null}

      {activePage === 'orders' ? (
        <OrdersPage clients={clients} onOrderProcessed={() => void loadCoreData()} />
      ) : null}

      {activePage === 'simulation' ? (
        <SimulationPage onSimulationUpdated={() => void loadCoreData()} />
      ) : null}

      {activePage === 'agents' ? (
        <AgentActivityPage clients={clients} onPortfolioChanged={() => void loadCoreData()} />
      ) : null}

      {activePage === 'audit' ? <AuditLedgerPage clients={clients} /> : null}
    </DashboardLayout>
  );
}
