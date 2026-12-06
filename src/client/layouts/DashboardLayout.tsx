import { useState, type ReactNode } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  Droplets,
  FileCheck2,
  Layers,
  LayoutDashboard,
  Menu,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { SimulationStatus } from '../../shared/types/domain.ts';
import type { NavPageId } from '../types/api.ts';
import { Button, cn } from '../components/ui/Primitives.tsx';

export interface NavItem {
  id: NavPageId;
  label: string;
  section: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', section: 'Portfolio Command', icon: LayoutDashboard },
  { id: 'clients', label: 'All 50 Clients', section: 'Portfolio Command', icon: Users },
  { id: 'client-detail', label: 'Client Portfolio', section: 'Portfolio Command', icon: Briefcase },
  { id: 'mandates', label: 'Investment Mandates', section: 'Governance & Policy', icon: FileCheck2 },
  { id: 'instruments', label: 'Instruments', section: 'Governance & Policy', icon: Building2 },
  { id: 'analytics', label: 'Portfolio Analytics', section: 'Risk & Liquidity', icon: BarChart3 },
  { id: 'risk', label: 'Risk Monitoring', section: 'Risk & Liquidity', icon: ShieldAlert },
  { id: 'liquidity', label: 'Liquidity Monitoring', section: 'Risk & Liquidity', icon: Droplets },
  { id: 'compliance', label: 'Compliance', section: 'Execution & Audit', icon: ShieldCheck },
  { id: 'orders', label: 'Order Management', section: 'Execution & Audit', icon: Layers },
  { id: 'simulation', label: 'Simulation Centre', section: 'Execution & Audit', icon: PlayCircle },
  { id: 'agents', label: 'Agent Activity', section: 'Execution & Audit', icon: Bot },
  { id: 'audit', label: 'Audit & Ledger', section: 'Execution & Audit', icon: BookOpen },
];

export function DashboardLayout({
  activePage,
  onNavigate,
  simulation,
  onRefresh,
  children,
}: {
  activePage: NavPageId;
  onNavigate: (page: NavPageId) => void;
  simulation: SimulationStatus | null;
  onRefresh: () => void;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const activeNav = NAV_ITEMS.find((n) => n.id === activePage) ?? NAV_ITEMS[0];
  const sections = ['Portfolio Command', 'Governance & Policy', 'Risk & Liquidity', 'Execution & Audit'];

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
        <div>
          <div className="text-base font-bold tracking-tight text-[#0b192c] whitespace-nowrap">
            Yubi Sentinel
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Fixed-Income PMS</div>
        </div>
        <button
          type="button"
          className="lg:hidden p-1.5 text-slate-600 hover:text-[#0b192c]"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Main navigation">
        {sections.map((section) => (
          <div key={section}>
            <div className="px-2.5 mb-1.5 text-[11px] font-semibold text-slate-400">
              {section}
            </div>
            <div className="space-y-0.5">
              {NAV_ITEMS.filter((item) => item.section === section).map((item) => {
                const Icon = item.icon;
                const isActive = item.id === activePage;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      setMobileOpen(false);
                    }}
                    className={cn(
                      'w-full flex items-center gap-2.5 px-2.5 py-2 text-xs font-medium rounded-md transition-colors text-left cursor-pointer whitespace-nowrap',
                      isActive
                        ? 'bg-[#0b192c] text-white'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-[#0b192c]',
                    )}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="px-4 py-3.5 border-t border-slate-200 text-xs text-slate-600 space-y-1">
        <div className="flex items-center justify-between">
          <span>Simulation Day</span>
          <span className="font-mono-tabular font-semibold text-[#0b192c]">
            {simulation ? `${simulation.currentDay} / ${simulation.totalDays}` : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>As-Of Date</span>
          <span className="font-mono-tabular text-slate-700">
            {simulation ? simulation.currentDate : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>Regime</span>
          <span className="font-mono-tabular text-[#1e40af] font-medium">
            {simulation ? simulation.marketRegime : '—'}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[80vw] h-full z-10">{sidebarContent}</aside>
        </div>
      ) : null}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-8 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="lg:hidden p-1.5 rounded border border-slate-200 text-slate-700"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-semibold text-[#0b192c] truncate">
              {activeNav.section} <span className="text-slate-400 mx-1">/</span> {activeNav.label}
            </div>
          </div>

          <div className="hidden md:flex items-center gap-4 text-xs text-slate-600 whitespace-nowrap shrink-0">
            <span>
              Benchmark:{' '}
              <strong className="font-mono-tabular text-[#0b192c]">
                {simulation ? `${(simulation.benchmarkRate * 100).toFixed(2)}%` : '—'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Status:{' '}
              <strong className="font-mono-tabular text-[#1e40af]">
                {simulation ? simulation.status : '—'}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" onClick={onRefresh}>
              <Activity className="w-3.5 h-3.5" />
              Refresh Data
            </Button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
