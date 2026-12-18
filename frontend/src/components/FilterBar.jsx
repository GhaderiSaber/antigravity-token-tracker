import React from 'react';
import { Search } from 'lucide-react';

export default function FilterBar({
  currentFilter,
  onFilterChange,
  searchQuery,
  onSearchChange,
  counts
}) {
  const chips = [
    { id: 'all', label: 'All', count: counts.all || 0 },
    { id: 'active', label: 'Active', count: counts.active || 0 },
    { id: 'healthy', label: 'Ready (>20%)', count: counts.healthy || 0 },
    { id: 'resetting', label: 'Resetting Soon', count: counts.resetting || 0 },
    { id: 'depleted', label: 'Depleted', count: counts.depleted || 0 }
  ];

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div className="flex flex-wrap gap-1.5">
        {chips.map((c) => {
          const isSelected = currentFilter === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onFilterChange(c.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                isSelected
                  ? 'border-sky-400/60 bg-sky-600 text-white shadow-sm shadow-sky-500/20'
                  : 'border-slate-200 dark:border-white/[0.08] bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-white/20'
              }`}
            >
              <span>{c.label}</span>
              <span
                className={`text-[10px] font-mono tabular-nums px-1.5 py-0.2 rounded-full ${
                  isSelected
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400'
                }`}
              >
                {c.count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search email or name..."
          className="bg-white dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.09] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 text-xs font-mono rounded-full pl-8 pr-3.5 py-1.5 outline-none focus:border-sky-400 w-52 focus:w-64 transition-all"
        />
      </div>
    </div>
  );
}
