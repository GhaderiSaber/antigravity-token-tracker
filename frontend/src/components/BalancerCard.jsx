import React from 'react';
import { RotateCcw, RefreshCw } from 'lucide-react';

export default function BalancerCard({ balancer, onToggleBalancer, onUpdateStrategy, onRotate, embedded = false }) {
  if (!balancer) return null;

  const isBalOn = Boolean(balancer.enabled);
  const strat = balancer.strategy || 'watermark';

  return (
    <div className={embedded ? '' : 'obsidian-card p-4 mb-6'}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/20 flex items-center justify-center shrink-0">
            <RefreshCw className="w-4 h-4 text-purple-600 dark:text-purple-400" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Auto-Balancer &amp; Pool Rotation</span>
              <span
                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                  isBalOn
                    ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                    : 'bg-slate-100 dark:bg-white/[0.04] text-slate-500 dark:text-slate-400 border-slate-200 dark:border-white/[0.08]'
                }`}
              >
                {isBalOn ? 'ACTIVE' : 'OFF'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Automatically rotates active sessions across healthy Gemini accounts.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onToggleBalancer && (
            <button
              type="button"
              onClick={onToggleBalancer}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                isBalOn
                  ? 'border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20'
                  : 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
              }`}
            >
              {isBalOn ? 'Disable Balancer' : 'Enable Balancer'}
            </button>
          )}
          <select
            value={strat}
            onChange={(e) => onUpdateStrategy(e.target.value)}
            aria-label="Balancer strategy"
            className="bg-slate-50 dark:bg-[#07090f] border border-slate-200 dark:border-white/[0.1] text-slate-700 dark:text-slate-200 text-xs rounded-lg px-3 py-1.5 outline-none focus:border-sky-500 cursor-pointer"
          >
            <option value="watermark">Watermark Leveling</option>
            <option value="expiry_first">Reset Optimizer (Zero Waste)</option>
            <option value="round_robin">Round-Robin Interval</option>
            <option value="reactive">Reactive Fallback Only</option>
          </select>
          <button
            type="button"
            onClick={onRotate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.1] hover:border-sky-400 dark:hover:border-sky-400/50 text-slate-700 dark:text-slate-200 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 text-sky-500" />
            <span>Rotate Pool Now</span>
          </button>
        </div>
      </div>
    </div>
  );
}
