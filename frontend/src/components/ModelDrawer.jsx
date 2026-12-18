import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { parseResetTimestamp } from '../hooks/useLiveTicker';

export default function ModelDrawer({ models, now }) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');

  const visibleModels = (models || []).filter((m) => {
    const id = (m.modelId || '').toLowerCase();
    return !id.includes('claude') && !id.includes('gpt');
  });

  if (visibleModels.length === 0) return null;

  const filtered = visibleModels.filter((m) => {
    if (!query) return true;
    return (m.modelId || '').toLowerCase().includes(query.toLowerCase());
  });

  function getBarColor(pct) {
    if (pct <= 10.0) return 'bg-rose-500';
    if (pct <= 25.0) return 'bg-amber-500';
    if (pct <= 50.0) return 'bg-sky-400';
    return 'bg-emerald-400';
  }

  function getBadgeClass(id) {
    if (id.toLowerCase().includes('gemini')) {
      return 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/25';
    }
    return 'bg-slate-100 dark:bg-white/[0.05] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-white/[0.08]';
  }

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-200/70 dark:border-white/[0.07]">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-white/[0.025] hover:bg-slate-100 dark:hover:bg-white/[0.05] border border-slate-200/80 dark:border-white/[0.07] text-[11px] font-mono text-slate-600 dark:text-slate-300 transition-colors"
      >
        <span>Model Quotas ({visibleModels.length})</span>
        {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
      </button>

      {isOpen && (
        <div className="mt-2.5 space-y-2">
          <div className="relative">
            <Search className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter models (e.g. 'gemini-3', 'flash', 'pro')..."
              className="w-full bg-white dark:bg-[#07090f] border border-slate-200 dark:border-white/[0.09] text-[11px] rounded-lg pl-7 pr-2.5 py-1 text-slate-900 dark:text-white placeholder-slate-400 outline-none focus:border-sky-400 font-mono"
            />
          </div>

          <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#07090f]">
            <table className="w-full text-left font-mono text-[11px] tabular-nums">
              <thead className="bg-slate-50 dark:bg-[#0d121d] sticky top-0 text-[10px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/[0.08]">
                <tr>
                  <th className="py-1.5 px-2.5 font-semibold">Model</th>
                  <th className="py-1.5 px-2.5 font-semibold w-28">Left</th>
                  <th className="py-1.5 px-2.5 font-semibold">Reset</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {filtered.map((m) => {
                  const mId = m.modelId || 'unknown';
                  const rawPct =
                    m.remainingPercent !== undefined
                      ? m.remainingPercent
                      : (m.remainingFraction || 0) * 100;
                  const pct = Math.min(100, Math.max(0, Number.isFinite(rawPct) ? rawPct : 0));
                  const parsed = parseResetTimestamp(m.resetTime, now);

                  return (
                    <tr key={mId} className="hover:bg-slate-50 dark:hover:bg-white/[0.03]">
                      <td className="py-1.5 px-2.5">
                        <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border ${getBadgeClass(mId)}`}>
                          {mId}
                        </span>
                      </td>
                      <td className="py-1.5 px-2.5">
                        <div className="flex items-center gap-1.5">
                          <div className="flex-1 h-1.5 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${getBarColor(pct)}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="font-bold text-slate-800 dark:text-slate-200 text-[10px]">
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                      </td>
                      <td className="py-1.5 px-2.5 text-[10px] text-slate-500 dark:text-slate-400">
                        {parsed.local !== 'N/A' ? parsed.local : 'Cycle'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
