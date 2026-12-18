import React, { useState } from 'react';
import { Monitor, Laptop, Clock, Flame, Layers, ArrowRightLeft, Zap, AlertTriangle } from 'lucide-react';
import { parseResetTimestamp, formatCountdown } from '../hooks/useLiveTicker';

const SEGMENT_COLORS = [
  '#34d399', // emerald-400
  '#38bdf8', // sky-400
  '#818cf8', // indigo-400
  '#a78bfa', // violet-400
  '#22d3ee', // cyan-400
  '#f59e0b', // amber-500
  '#fb7185', // rose-400
  '#2dd4bf'  // teal-400
];

function getGeminiGroup(account) {
  if (!account || !Array.isArray(account.groups)) return null;
  return account.groups.find((g) => (g.displayName || '').toLowerCase().includes('gemini')) || null;
}

function getMeterColor(pct) {
  if (pct <= 10) return 'bg-rose-500';
  if (pct <= 25) return 'bg-amber-500';
  if (pct <= 50) return 'bg-sky-400';
  return 'bg-emerald-400';
}

export default function HeroSummary({ data, now, onSyncSurfaces, onSwitchBest }) {
  const [selectedSurface, setSelectedSurface] = useState('desktop');

  const accounts = data?.accounts || {};
  const activeSessions = data?.active_sessions || {};
  const desktop = activeSessions.desktop;
  const ide = activeSessions.ide;

  const hasDesktop = Boolean(desktop?.email);
  const hasIde = Boolean(ide?.email);
  const isSplit =
    hasDesktop && hasIde && desktop.email.toLowerCase() !== ide.email.toLowerCase();

  const activeSurface =
    selectedSurface === 'ide' && hasIde
      ? ide
      : hasDesktop
      ? desktop
      : hasIde
      ? ide
      : null;

  const activeEmail = activeSurface?.email || '';
  const activeAcc =
    accounts[activeEmail] ||
    Object.values(accounts).find(
      (a) => (a.email || '').toLowerCase() === activeEmail.toLowerCase()
    ) ||
    null;

  const activeGemini = getGeminiGroup(activeAcc);
  const activeWeeklyPct = Number.isFinite(activeGemini?.weekly?.remainingPercent)
    ? Math.min(100, Math.max(0, activeGemini.weekly.remainingPercent))
    : Number.isFinite(activeSurface?.quota_pct)
    ? Math.min(100, Math.max(0, activeSurface.quota_pct))
    : 0;
  const activeUsedPct = Math.max(0, 100 - activeWeeklyPct);

  const activeFiveHourPct = Number.isFinite(activeGemini?.fiveHour?.remainingPercent)
    ? Math.min(100, Math.max(0, activeGemini.fiveHour.remainingPercent))
    : null;

  const wReset = activeGemini?.weekly?.resetTime
    ? parseResetTimestamp(activeGemini.weekly.resetTime, now)
    : null;
  const fReset = activeGemini?.fiveHour?.resetTime
    ? parseResetTimestamp(activeGemini.fiveHour.resetTime, now)
    : null;

  const burnratePrimary =
    data?.burnrate?.accounts?.[activeEmail]?.primary ??
    data?.burnrate?.active_metrics?.primary ??
    null;
  const isDepleting = Boolean(burnratePrimary?.is_depleting);

  // Pool summary with finite guards
  const pool = data?.pool_summary;
  const poolCount = Number.isFinite(pool?.accounts_counted) ? pool.accounts_counted : 0;
  const poolRemaining = Number.isFinite(pool?.remaining_pct) ? pool.remaining_pct : 0;
  const poolConsumed = Number.isFinite(pool?.consumed_pct) ? pool.consumed_pct : 0;
  const poolTotal = Number.isFinite(pool?.total_capacity_pct) ? pool.total_capacity_pct : 0;
  const poolShare = Math.min(
    100,
    Math.max(0, Number.isFinite(pool?.remaining_share_pct) ? pool.remaining_share_pct : 0)
  );

  // Per-account segments for the segmented pool bar
  const poolSegments = Object.entries(accounts)
    .map(([email, acc]) => {
      const g = getGeminiGroup(acc);
      const raw = g?.weekly?.remainingPercent;
      if (!Number.isFinite(raw)) return null;
      const pct = Math.min(100, Math.max(0, raw));
      return { email, pct, used: Math.max(0, 100 - pct) };
    })
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct);

  // Next upcoming Gemini refill across all accounts
  let nextRefill = null;
  for (const [email, acc] of Object.entries(accounts)) {
    const g = getGeminiGroup(acc);
    if (g?.weekly?.resetTime) {
      const parsed = parseResetTimestamp(g.weekly.resetTime, now);
      if (!nextRefill || parsed.diffSecs < nextRefill.diffSecs) {
        nextRefill = {
          email,
          diffSecs: parsed.diffSecs,
          localStr: parsed.local
        };
      }
    }
  }

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-6">
      {/* Left: Active Account Spotlight */}
      <div className="obsidian-card p-5 lg:col-span-5 flex flex-col justify-between">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
                Active Session
              </span>
              {activeAcc?.tier && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full border border-slate-200 dark:border-white/[0.08] text-slate-600 dark:text-slate-300">
                  {activeAcc.tier}
                </span>
              )}
            </div>

            {hasDesktop && hasIde && !isSplit ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                <Monitor className="w-3 h-3" />+<Laptop className="w-3 h-3" />
                Synced
              </span>
            ) : isSplit ? (
              <div className="inline-flex items-center rounded-full border border-slate-200 dark:border-white/[0.1] p-0.5 bg-slate-100/80 dark:bg-white/[0.03] text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => setSelectedSurface('desktop')}
                  className={`px-2 py-0.5 rounded-full transition-colors ${
                    selectedSurface !== 'ide'
                      ? 'bg-white dark:bg-sky-500/20 text-slate-900 dark:text-sky-300 font-bold shadow-sm'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  App
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedSurface('ide')}
                  className={`px-2 py-0.5 rounded-full transition-colors ${
                    selectedSurface === 'ide'
                      ? 'bg-white dark:bg-purple-500/20 text-slate-900 dark:text-purple-300 font-bold shadow-sm'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  IDE
                </button>
              </div>
            ) : activeSurface ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                {hasDesktop ? <Monitor className="w-3 h-3 text-sky-400" /> : <Laptop className="w-3 h-3 text-purple-400" />}
                {hasDesktop ? 'Desktop App' : 'IDE'}
              </span>
            ) : null}
          </div>

          {!activeSurface ? (
            <div className="py-6 text-center">
              <div className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                No active session detected
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Sign into Antigravity Desktop or IDE, or switch an account below.
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 dark:text-white truncate" title={activeEmail}>
                    {activeEmail}
                  </div>
                  {activeAcc?.name && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {activeAcc.name}
                    </div>
                  )}
                </div>
                {isDepleting && (
                  <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 tabular-nums">
                    <Flame className="w-3 h-3" />
                    -{(burnratePrimary.velocity_pct_per_hour || 0).toFixed(1)}%/h · {burnratePrimary.eta_human || 'N/A'}
                  </span>
                )}
              </div>

              <div className="mt-3 flex items-baseline justify-between gap-3">
                <div className="flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {activeWeeklyPct.toFixed(1)}%
                  </span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    weekly left
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold">
                  {activeUsedPct.toFixed(1)}% used
                </span>
              </div>

              <div className="w-full h-2.5 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden mt-2">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${getMeterColor(activeWeeklyPct)}`}
                  style={{ width: `${activeWeeklyPct}%` }}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 mt-3.5 pt-3 border-t border-slate-200/70 dark:border-white/[0.07] text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-slate-400 dark:text-slate-500 text-[10px] uppercase">Weekly Refill</div>
                  <div className="font-semibold text-sky-600 dark:text-sky-400 mt-0.5">
                    {wReset ? formatCountdown(wReset.diffSecs) : 'N/A'}
                  </div>
                  {wReset && <div className="text-[10px] text-slate-500 truncate">{wReset.local}</div>}
                </div>
                <div>
                  <div className="text-slate-400 dark:text-slate-500 text-[10px] uppercase">5-Hour Rolling</div>
                  <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                    {activeFiveHourPct !== null ? `${activeFiveHourPct.toFixed(1)}% left` : 'N/A'}
                  </div>
                  {fReset && (
                    <div className="text-[10px] text-slate-500 truncate">
                      Resets {formatCountdown(fReset.diffSecs)}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Split-surface align or Recommendation footer strip */}
        {(isSplit || data?.recommendation) && (
          <div className="mt-3.5 pt-3 border-t border-slate-200/70 dark:border-white/[0.07] space-y-2">
            {isSplit && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-500/[0.07] border border-sky-200/70 dark:border-sky-500/20 text-[11px]">
                <span className="flex items-center gap-1.5 font-medium text-sky-900 dark:text-sky-200">
                  <Layers className="w-3.5 h-3.5 text-sky-500" />
                  App ({desktop.email.split('@')[0]}) ≠ IDE ({ide.email.split('@')[0]})
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSyncSurfaces('ide')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono font-semibold bg-white dark:bg-white/[0.06] border border-sky-200 dark:border-white/10 text-sky-700 dark:text-sky-300 hover:border-sky-400 transition-colors"
                  >
                    <ArrowRightLeft className="w-2.5 h-2.5" />
                    Align IDE
                  </button>
                  <button
                    type="button"
                    onClick={() => onSyncSurfaces('desktop')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono font-semibold bg-white dark:bg-white/[0.06] border border-purple-200 dark:border-white/10 text-purple-700 dark:text-purple-300 hover:border-purple-400 transition-colors"
                  >
                    <ArrowRightLeft className="w-2.5 h-2.5" />
                    Align App
                  </button>
                </div>
              </div>
            )}

            {data?.recommendation && (
              <div className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-amber-50/80 dark:bg-amber-500/[0.08] border border-amber-200 dark:border-amber-500/25 text-[11px]">
                <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                  <span className="leading-snug">{data.recommendation}</span>
                </div>
                <button
                  type="button"
                  onClick={onSwitchBest}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors"
                >
                  <Zap className="w-3 h-3 fill-current" />
                  Switch
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Combined Gemini Quota Pool */}
      <div className="obsidian-card p-5 lg:col-span-7 flex flex-col justify-between">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
                Combined Gemini Pool
              </span>
              {poolCount > 0 && (
                <span className="text-[10px] font-mono tabular-nums px-2 py-0.5 rounded-full border border-slate-200 dark:border-white/[0.08] text-slate-600 dark:text-slate-300">
                  {poolCount} {poolCount === 1 ? 'account' : 'accounts'} · {poolTotal.toFixed(0)}% max
                </span>
              )}
            </div>

            {nextRefill && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <Clock className="w-3 h-3 text-emerald-400" />
                <span>Next refill:</span>
                <strong className="text-slate-800 dark:text-slate-200">
                  {nextRefill.email.split('@')[0]}
                </strong>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  in {formatCountdown(nextRefill.diffSecs)}
                </span>
              </span>
            )}
          </div>

          {poolCount === 0 ? (
            <div className="py-8 text-center text-xs font-mono text-slate-400 italic">
              No Gemini quota data recorded
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mt-2">
                <div>
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                    Remaining Pool
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                    {poolRemaining.toFixed(1)}%
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                    Consumed Pool
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
                    {poolConsumed.toFixed(1)}%
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                    Pool Capacity Left
                  </div>
                  <div className="text-3xl font-extrabold tracking-tight tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {poolShare.toFixed(0)}%
                  </div>
                </div>
              </div>

              {/* Segmented Multi-Account Pool Bar */}
              <div className="mt-4">
                <div
                  className="w-full h-3.5 rounded-full bg-rose-500/15 dark:bg-rose-500/20 border border-slate-200/80 dark:border-white/[0.06] overflow-hidden flex gap-px p-0.5"
                  title={`Remaining ${poolRemaining.toFixed(1)}% / Consumed ${poolConsumed.toFixed(1)}% of ${poolTotal.toFixed(0)}%`}
                >
                  {poolSegments.map((seg, idx) => {
                    const widthPct = poolTotal > 0 ? (seg.pct / poolTotal) * 100 : 0;
                    if (widthPct <= 0) return null;
                    return (
                      <div
                        key={seg.email}
                        className="h-full first:rounded-l-full last:rounded-r-full transition-all duration-500"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length]
                        }}
                        title={`${seg.email}: ${seg.pct.toFixed(1)}% left · ${seg.used.toFixed(1)}% used`}
                      />
                    );
                  })}
                </div>

                {/* Account Share Legend */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-3 pt-3 border-t border-slate-200/70 dark:border-white/[0.07] text-[11px] font-mono tabular-nums">
                  {poolSegments.map((seg, idx) => (
                    <div key={seg.email} className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length] }}
                      />
                      <span className="truncate max-w-[110px]" title={seg.email}>
                        {seg.email.split('@')[0]}
                      </span>
                      <strong className="text-slate-900 dark:text-white">{seg.pct.toFixed(1)}%</strong>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
