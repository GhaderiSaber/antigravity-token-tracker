import React from 'react';
import {
  Shield,
  RefreshCw,
  Zap,
  Stethoscope,
  TrendingUp,
  Calendar,
  Sun,
  Moon,
  SlidersHorizontal
} from 'lucide-react';

export default function Header({
  data,
  isRefreshing,
  activeDrawer,
  onToggleDrawer,
  onRefresh,
  onSwitchBest,
  onOpenDiagnostics,
  lastSyncedTime,
  syncInterval,
  onIntervalChange,
  now,
  theme,
  onToggleTheme,
  sseConnected = false
}) {
  const geo = data?.geo;
  const shield = data?.shield;
  const balancer = data?.balancer;

  const isShieldOn = Boolean(shield?.enabled);
  const isBalOn = Boolean(balancer?.enabled);
  const stratName = (balancer?.strategy || 'watermark').replace('_', ' ').toUpperCase();

  const ipStr = geo?.ip || 'Checking...';
  const flag = geo?.flag || '🌐';
  const isRestricted = Boolean(geo?.is_restricted);

  const diffSec = Math.max(0, Math.floor((now.getTime() - (lastSyncedTime || now.getTime())) / 1000));
  const syncedText = diffSec < 5 ? 'just now' : `${diffSec}s ago`;

  const pillBase =
    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-mono font-semibold border transition-colors';
  const pillIdle =
    'border-slate-200 dark:border-white/[0.09] bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-white/20 hover:text-slate-900 dark:hover:text-white';
  const pillActive =
    'border-sky-400/60 dark:border-sky-400/50 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300';

  return (
    <header className="mb-5 pb-3.5 border-b border-slate-200/80 dark:border-white/[0.07]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Brand + Live status */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white flex items-center justify-center shadow-md shadow-sky-500/20">
            <Zap className="w-4 h-4 fill-current" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
                Antigravity Telemetry
              </h1>
              <span
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono border border-slate-200 dark:border-white/[0.08] bg-slate-100/80 dark:bg-white/[0.03] text-slate-600 dark:text-slate-300"
                title={sseConnected ? 'Real-time SSE stream connected (/api/events)' : 'Polling fallback'}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sseConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                  }`}
                />
                <span>{sseConnected ? 'LIVE' : 'POLL'}</span>
                <span className="text-slate-400 dark:text-slate-500">· {syncedText}</span>
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 hidden sm:block">
              Active Session &amp; Combined Gemini Quota Command Center
            </p>
          </div>
        </div>

        {/* Compact Header Pill Dock */}
        <div data-header-pill-dock className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => onToggleDrawer('shield')}
            aria-expanded={activeDrawer === 'shield'}
            className={`${pillBase} ${
              activeDrawer === 'shield'
                ? pillActive
                : isRestricted
                ? 'border-rose-400/60 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 animate-pulse'
                : isShieldOn
                ? 'border-emerald-200 dark:border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-500/[0.07] text-emerald-700 dark:text-emerald-300'
                : pillIdle
            }`}
          >
            <span>{flag}</span>
            <span className="tabular-nums">{ipStr}</span>
            <Shield className="w-3 h-3 opacity-80" />
            <span>{isShieldOn ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawer('balancer')}
            aria-expanded={activeDrawer === 'balancer'}
            className={`${pillBase} ${
              activeDrawer === 'balancer'
                ? pillActive
                : isBalOn
                ? 'border-purple-200 dark:border-purple-500/30 bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300'
                : pillIdle
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>Balancer: {isBalOn ? stratName : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawer('trend')}
            aria-expanded={activeDrawer === 'trend'}
            className={`${pillBase} ${activeDrawer === 'trend' ? pillActive : pillIdle}`}
          >
            <TrendingUp className="w-3 h-3 text-sky-400" />
            <span>24h Trend</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawer('resets')}
            aria-expanded={activeDrawer === 'resets'}
            className={`${pillBase} ${activeDrawer === 'resets' ? pillActive : pillIdle}`}
          >
            <Calendar className="w-3 h-3 text-emerald-400" />
            <span>Resets</span>
          </button>

          <button
            type="button"
            onClick={onOpenDiagnostics}
            className={`${pillBase} ${pillIdle}`}
          >
            <Stethoscope className="w-3 h-3 text-purple-400" />
            <span>Doctor</span>
          </button>

          <select
            value={syncInterval}
            onChange={(e) => onIntervalChange(Number(e.target.value))}
            aria-label="Auto-sync interval"
            title="Auto-sync interval"
            className="bg-white dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.09] text-slate-600 dark:text-slate-300 text-[11px] font-mono rounded-full px-2.5 py-1.5 outline-none focus:border-sky-400 cursor-pointer"
          >
            <option value={60}>1m</option>
            <option value={120}>2m</option>
            <option value={300}>5m</option>
            <option value={600}>10m</option>
            <option value={0}>Manual</option>
          </select>

          <button
            type="button"
            onClick={onToggleTheme}
            title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
            aria-label="Toggle color theme"
            className={`${pillBase} ${pillIdle}`}
          >
            {theme === 'dark' ? (
              <Sun className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-indigo-500" />
            )}
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Force refresh all accounts"
            className={`${pillBase} ${pillIdle} disabled:opacity-50`}
          >
            <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin text-sky-400' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={onSwitchBest}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold bg-sky-600 hover:bg-sky-500 text-white shadow-sm shadow-sky-500/25 transition-colors active:scale-95"
          >
            <Zap className="w-3 h-3 fill-current" />
            <span>Switch Best</span>
          </button>
        </div>
      </div>
    </header>
  );
}
