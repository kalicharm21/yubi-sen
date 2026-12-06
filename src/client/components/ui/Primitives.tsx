import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { clsx, type ClassValue } from 'clsx';
import { AlertCircle, CheckCircle2, Inbox, RefreshCw } from 'lucide-react';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatInr(value: number, compact = false): string {
  if (!Number.isFinite(value)) return '₹0';
  if (compact) {
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
    if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatInrExact(value: number): string {
  if (!Number.isFinite(value)) return '₹0.00';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatPct(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '0.00%';
  return `${value.toFixed(digits)}%`;
}

export function Card({ className, children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('bg-white border border-slate-200 rounded-lg', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({ className, children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-4', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardTitle({ className, children, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 className={cn('text-sm font-semibold text-[#0b192c] tracking-tight', className)} {...props}>
      {children}
    </h2>
  );
}

export function CardContent({ className, children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('p-5', className)} {...props}>
      {children}
    </div>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'danger';
  size?: 'sm' | 'md';
}

export function Button({
  className,
  variant = 'primary',
  size = 'md',
  children,
  ...props
}: ButtonProps) {
  const variants = {
    primary: 'bg-[#0b192c] text-white hover:bg-[#162d4d] border border-[#0b192c]',
    secondary: 'bg-[#1e40af] text-white hover:bg-[#1d4ed8] border border-[#1e40af]',
    outline: 'bg-white text-[#0b192c] hover:bg-slate-50 border border-slate-300',
    danger: 'bg-red-700 text-white hover:bg-red-800 border border-red-700',
  };
  const sizes = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-xs',
  };

  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1e40af]',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-[#0b192c] placeholder:text-slate-400 focus:outline-none focus:border-[#1e40af]',
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-[#0b192c] focus:outline-none focus:border-[#1e40af]',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function KpiStat({
  label,
  value,
  subtext,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  subtext?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'accent';
}) {
  const toneClass = {
    neutral: 'text-[#0b192c]',
    positive: 'text-[#15803d]',
    negative: 'text-red-700',
    accent: 'text-[#1e40af]',
  }[tone];

  return (
    <div className="bg-white border border-slate-200 rounded-lg px-5 py-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={cn('mt-1.5 text-xl font-semibold font-mono-tabular', toneClass)}>{value}</div>
      {subtext ? <div className="mt-1 text-xs text-slate-500">{subtext}</div> : null}
    </div>
  );
}

export function StatusLabel({
  status,
  variant,
}: {
  status: string;
  variant?: 'success' | 'error' | 'warning' | 'info' | 'neutral';
}) {
  const v =
    variant ??
    (status === 'EXECUTED' || status === 'ACTIVE' || status === 'PASS' || status === 'COMPLETED' || status === 'VALID'
      ? 'success'
      : status === 'REJECTED' || status === 'FAIL' || status === 'DEFAULTED' || status === 'EXPIRED'
        ? 'error'
        : status === 'APPROVED' || status === 'RUNNING'
          ? 'info'
          : 'neutral');

  const cls = {
    success: 'text-[#15803d]',
    error: 'text-red-700',
    warning: 'text-amber-700',
    info: 'text-[#1e40af]',
    neutral: 'text-slate-600',
  }[v];

  return <span className={cn('text-xs font-semibold font-mono-tabular whitespace-nowrap', cls)}>{status}</span>;
}

export function LoadingState({ message = 'Loading institutional records...' }: { message?: string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-8 flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
        <RefreshCw className="w-4 h-4 animate-spin text-[#1e40af]" />
        <span>{message}</span>
      </div>
      <div className="space-y-2.5">
        <div className="h-4 bg-slate-100 rounded w-3/4" />
        <div className="h-4 bg-slate-100 rounded w-1/2" />
        <div className="h-4 bg-slate-100 rounded w-5/6" />
      </div>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-white border border-red-200 rounded-lg p-6 flex items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
        <div>
          <div className="text-sm font-semibold text-red-800">Unable to load data</div>
          <p className="text-xs text-red-700 mt-1">{message}</p>
        </div>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function SuccessBanner({ message }: { message: string }) {
  return (
    <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex items-center gap-2.5 text-xs text-emerald-900">
      <CheckCircle2 className="w-4 h-4 text-[#15803d] shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-10 text-center flex flex-col items-center justify-center">
      <Inbox className="w-8 h-8 text-slate-400 mb-3" />
      <div className="text-sm font-semibold text-[#0b192c]">{title}</div>
      <p className="text-xs text-slate-500 mt-1 max-w-md">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
