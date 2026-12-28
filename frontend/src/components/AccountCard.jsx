import React from 'react';
import { Monitor, Laptop, Zap, AlertTriangle } from 'lucide-react';
import { parseResetTimestamp, formatCountdown } from '../hooks/useLiveTicker';
import ModelDrawer from './ModelDrawer';

export default function AccountCard({ account, now, onSwitchAccount }) {
  if (!account) return null;

  const email = account.email || 'Unknown';
  const name = account.name || '';
  const tier = account.tier || 'Standard';
  const isDesktop = Boolean(account.is_current_desktop_session);
  const isIde = Boolean(account.is_current_ide_session);
  const isActive = isDesktop || isIde;

  function getBarColor(pct) {
    if (pct <= 10.0) return 'bg-rose-500';
    if (pct <= 25.0) return 'bg-amber-500';
    if (pct <= 50.0) return 'bg-sky-400';
    return 'bg-emerald-400';
  }

  function getStatusBadge(pct) {
    if (pct <= 1.0) {
      return (
        <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
          EXHAUSTED
        </span>
      );
    }
    if (pct <= 10.0) {
      return (
        <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
          CRITICAL
        </span>
      );
    }
    if (pct <= 25.0) {
      return (
        <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
          LOW
        </span>
      );
    }
    return (
      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
        HEALTHY
      </span>
    );
  }

  const visibleGroups = (account.groups || []).filter((g) => {
    const gName = (g.displayName || '').toLowerCase();
    return !gName.includes('claude') && !gName.includes('gpt');
  });

  return (
    <article
      className={`obsidian-card p-4 flex flex-col justify-between transition-colors ${
        isActive
          ? 'ring-1 ring-sky-400/50 dark:border-sky-400/40'
          : 'hover:border-slate-300 dark:hover:border-white/[0.16]'
      }`}
    >
      <div>
        {/* Header */}
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-bold text-slate-900 dark:text-white tracking-tight truncate" title={email}>
                {email}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              {name && <span className="text-[11px] text-slate-500 dark:text-slate-400">{name}</span>}
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-200 dark:border-white/[0.08] text-slate-600 dark:text-slate-300">
                {tier}
              </span>

              {isDesktop && isIde ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  App + IDE
                </span>
              ) : isDesktop ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
                  Desktop
                </span>
              ) : isIde ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                  IDE
                </span>
              ) : account.is_cached ? (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                  Cached
                </span>
              ) : null}
            </div>
          </div>

          {/* Surface Switch Actions */}
          <div className="shrink-0">
            {isDesktop && isIde ? (
              <span className="text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                ✓ Synced
              </span>
            ) : isDesktop && !isIde ? (
              <button
                type="button"
                onClick={() => onSwitchAccount(email, 'ide')}
                title="Switch IDE to this account"
                className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold px-2 py-1 rounded-lg bg-slate-100 dark:bg-white/[0.04] hover:border-sky-400 border border-slate-200 dark:border-white/[0.09] text-slate-700 dark:text-slate-200 transition-colors"
              >
                <Laptop className="w-3 h-3 text-sky-400" />
                Switch IDE
              </button>
            ) : !isDesktop && isIde ? (
              <button
                type="button"
                onClick={() => onSwitchAccount(email, 'desktop')}
                title="Switch Desktop App to this account"
                className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold px-2 py-1 rounded-lg bg-slate-100 dark:bg-white/[0.04] hover:border-sky-400 border border-slate-200 dark:border-white/[0.09] text-slate-700 dark:text-slate-200 transition-colors"
              >
                <Monitor className="w-3 h-3 text-sky-400" />
                Switch App
              </button>
            ) : (
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg border border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-white/[0.02]">
                <button
                  type="button"
                  onClick={() => onSwitchAccount(email, 'both')}
                  title={`Switch both surfaces to ${email}`}
                  className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white transition-colors"
                >
                  <Zap className="w-2.5 h-2.5 fill-current" />
                  Both
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchAccount(email, 'desktop')}
                  title="Switch Desktop App only"
                  className="text-[10px] font-mono px-1.5 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-white/[0.06] text-slate-600 dark:text-slate-300 transition-colors"
                >
                  App
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchAccount(email, 'ide')}
                  title="Switch IDE only"
                  className="text-[10px] font-mono px-1.5 py-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-white/[0.06] text-slate-600 dark:text-slate-300 transition-colors"
                >
                  IDE
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Quota Groups */}
        <div className="space-y-2.5">
          {visibleGroups.length === 0 && (
            <div className="obsidian-subcard py-5 px-3 text-center text-xs text-slate-400 italic">
              No Gemini quota data recorded yet.
            </div>
          )}

          {visibleGroups.map((g) => {
            const w = g.weekly;
            const f = g.fiveHour;
            const wPct = Math.min(100, Math.max(0, Number.isFinite(w?.remainingPercent) ? w.remainingPercent : 0));
            const wUsedPct = Math.max(0, 100 - wPct);
            const fPct = Number.isFinite(f?.remainingPercent)
              ? Math.min(100, Math.max(0, f.remainingPercent))
              : null;

            const wReset = w ? parseResetTimestamp(w.resetTime, now) : null;
            const wCountdownStr = wReset ? formatCountdown(wReset.diffSecs) : 'N/A';
            const isUrgent = wReset && wReset.diffSecs < 86400;

            const fReset = f ? parseResetTimestamp(f.resetTime, now) : null;
            const fCountdownStr = fReset ? formatCountdown(fReset.diffSecs) : 'N/A';

            return (
              <div key={g.displayName} className="obsidian-subcard p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-xs text-slate-800 dark:text-slate-200">{g.displayName}</span>
                  {w && getStatusBadge(wPct)}
                </div>

                {/* Weekly */}
                <div>
                  <div className="flex items-baseline justify-between text-xs mb-1">
                    <span className="font-mono tabular-nums">
                      <strong className="text-base font-extrabold text-slate-900 dark:text-white">
                        {wPct.toFixed(1)}%
                      </strong>{' '}
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">left</span>
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-rose-600 dark:text-rose-400">
                      {wUsedPct.toFixed(1)}% used
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${getBarColor(wPct)}`}
                      style={{ width: `${wPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-1.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    <span className={isUrgent ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-sky-600 dark:text-sky-400'}>
                      Refill: {wCountdownStr}
                    </span>
                    <span className="truncate" title={wReset ? wReset.utc : ''}>
                      {wReset ? wReset.local : 'N/A'}
                    </span>
                  </div>
                </div>

                {/* 5-Hour */}
                <div className="pt-2 border-t border-slate-200/70 dark:border-white/[0.06]">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mb-1">
                    <span>5h Rolling</span>
                    <span className="flex items-center gap-2">
                      <span className="text-[10px]">Reset {fCountdownStr}</span>
                      <strong className="text-slate-800 dark:text-slate-200">
                        {fPct !== null ? `${fPct.toFixed(1)}%` : 'N/A'}
                      </strong>
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        fPct !== null ? getBarColor(fPct) : 'bg-slate-600'
                      }`}
                      style={{ width: `${fPct ?? 0}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {account.error && (
          <div className="mt-2.5 p-2 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-500/[0.08] text-[11px] font-mono text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
            <span className="break-words">{account.error}</span>
          </div>
        )}
      </div>

      {/* Model Breakdown Accordion */}
      <ModelDrawer models={account.models} now={now} />
    </article>
  );
}
