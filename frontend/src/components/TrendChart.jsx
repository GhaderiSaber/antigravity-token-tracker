import React from 'react';
import { TrendingUp } from 'lucide-react';

export default function TrendChart({ snapshots, embedded = false }) {
  if (!snapshots || snapshots.length < 2) {
    if (!embedded) return null;
    return (
      <div className="py-6 text-center text-xs font-mono text-slate-500 dark:text-slate-400">
        Need at least 2 recorded history snapshots to render the 24-hour burn rate trend.
      </div>
    );
  }

  const width = 1000;
  const height = 140;

  const minTs = snapshots[0].timestamp;
  const maxTs = snapshots[snapshots.length - 1].timestamp;
  const tsSpan = Math.max(1, maxTs - minTs);

  const emails = new Set();
  snapshots.forEach((s) => {
    if (s.accounts) Object.keys(s.accounts).forEach((e) => emails.add(e));
  });

  const colors = ['#38bdf8', '#34d399', '#f59e0b', '#a855f7', '#fb7185', '#22d3ee'];
  let colorIdx = 0;

  const lines = [];
  for (const email of emails) {
    const points = [];
    for (const s of snapshots) {
      const acc = s.accounts && s.accounts[email];
      if (!acc || !acc.groups) continue;
      let pct = null;
      for (const [gName, gInfo] of Object.entries(acc.groups)) {
        if (gName.toLowerCase().includes('gemini') && gInfo.weekly_pct !== null && gInfo.weekly_pct !== undefined) {
          pct = gInfo.weekly_pct;
          break;
        }
      }
      if (pct !== null) {
        const x = ((s.timestamp - minTs) / tsSpan) * (width - 40) + 20;
        const y = height - 15 - (pct / 100) * (height - 30);
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
    }

    if (points.length >= 2) {
      const color = colors[colorIdx % colors.length];
      colorIdx++;
      lines.push({ email, stroke: color, points: points.join(' ') });
    }
  }

  return (
    <section className={embedded ? '' : 'obsidian-card p-4 mb-6'}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
          <TrendingUp className="w-4 h-4 text-sky-500" />
          <span>24-Hour Gemini Quota Trend</span>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          {snapshots.length} snapshots
        </span>
      </div>

      <div className="w-full overflow-hidden rounded-xl border border-slate-200/70 dark:border-white/[0.06] bg-slate-50/70 dark:bg-[#07090f]/70 p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-28 sm:h-32">
          <line x1="0" y1={height - 15} x2={width} y2={height - 15} className="stroke-slate-200 dark:stroke-white/10" strokeWidth="1" />
          <line x1="0" y1={height / 2} x2={width} y2={height / 2} className="stroke-slate-200 dark:stroke-white/10" strokeDasharray="4" strokeWidth="1" />
          <line x1="0" y1={15} x2={width} y2={15} className="stroke-slate-200 dark:stroke-white/10" strokeDasharray="4" strokeWidth="1" />

          {lines.map((l) => (
            <polyline
              key={l.email}
              fill="none"
              stroke={l.stroke}
              strokeWidth="2.5"
              strokeLinejoin="round"
              points={l.points}
              opacity="0.95"
            />
          ))}
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-3 mt-3 pt-2.5 border-t border-slate-200/70 dark:border-white/[0.06] text-[11px] font-mono text-slate-500 dark:text-slate-400">
        {lines.map((l) => (
          <div key={l.email} className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: l.stroke }} />
            <span>{l.email.split('@')[0]}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
