import React from 'react';
import { Calendar, Flame } from 'lucide-react';
import { parseResetTimestamp, formatCountdown } from '../hooks/useLiveTicker';

export default function RefillTimeline({ accounts, now, embedded = false }) {
  if (!accounts) return null;

  const items = [];
  for (const [email, acc] of Object.entries(accounts)) {
    if (!acc.groups) continue;
    for (const g of acc.groups) {
      if (g.displayName?.toLowerCase().includes('gemini') && g.weekly?.resetTime) {
        const parsed = parseResetTimestamp(g.weekly.resetTime, now);
        items.push({
          email,
          remainingPct: g.weekly.remainingPercent || 0,
          diffSecs: parsed.diffSecs,
          localStr: parsed.local,
          isUrgent: parsed.diffSecs < 86400
        });
        break;
      }
    }
  }

  items.sort((a, b) => a.diffSecs - b.diffSecs);

  return (
    <section className={embedded ? '' : 'obsidian-card p-4 mb-6'}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
          <Calendar className="w-4 h-4 text-sky-500" />
          <span>Upcoming Gemini Quota Resets</span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 font-semibold tabular-nums">
            {items.length} TRACKED
          </span>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400 hidden sm:inline font-mono">
          Live countdowns
        </span>
      </div>

      {items.length === 0 ? (
        <div className="py-4 text-center text-xs font-mono text-slate-500 dark:text-slate-400">
          No Gemini weekly reset timestamps available yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {items.map((it) => {
            const countdownStr = formatCountdown(it.diffSecs);
            return (
              <div
                key={it.email}
                className={`p-3 rounded-xl border transition-colors flex flex-col justify-between gap-1.5 ${
                  it.isUrgent
                    ? 'border-emerald-300 dark:border-emerald-500/30 bg-emerald-50/50 dark:bg-emerald-500/[0.06]'
                    : 'border-slate-200/80 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-slate-900 dark:text-white truncate" title={it.email}>
                    {it.email.split('@')[0]}
                  </span>
                  {it.isUrgent ? (
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center gap-0.5">
                      <Flame className="w-2.5 h-2.5 fill-current" /> SOON
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-white/[0.06] text-slate-600 dark:text-slate-400">
                      WEEKLY
                    </span>
                  )}
                </div>

                <div
                  className={`font-mono text-sm font-bold tracking-tight tabular-nums ${
                    it.isUrgent ? 'text-emerald-600 dark:text-emerald-400' : 'text-sky-600 dark:text-sky-400'
                  }`}
                >
                  {countdownStr}
                </div>

                <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono pt-1 border-t border-slate-200/60 dark:border-white/[0.06] tabular-nums">
                  <span className="truncate" title={it.localStr}>{it.localStr}</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {it.remainingPct.toFixed(0)}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
