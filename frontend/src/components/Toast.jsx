import React from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export default function ToastStack({ toasts, onDismiss }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-full max-w-sm pointer-events-none px-4 sm:px-0"
    >
      {toasts.map((t) => {
        const isError = t.kind === 'error';
        const isInfo = t.kind === 'info';

        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-3 p-3.5 rounded-xl border backdrop-blur-md shadow-xl transition-all ${
              isError
                ? 'bg-rose-50/95 dark:bg-[#1a0d14]/95 border-rose-200 dark:border-rose-500/30 text-rose-900 dark:text-rose-200'
                : isInfo
                ? 'bg-white/95 dark:bg-[#0d121d]/95 border-sky-200 dark:border-sky-500/30 text-slate-900 dark:text-slate-100'
                : 'bg-white/95 dark:bg-[#0d121d]/95 border-emerald-200 dark:border-emerald-500/30 text-slate-900 dark:text-slate-100'
            }`}
          >
            <div className="shrink-0 mt-0.5">
              {isError ? (
                <AlertCircle className="w-4 h-4 text-rose-500" />
              ) : isInfo ? (
                <Info className="w-4 h-4 text-sky-400" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              {t.title && <div className="text-xs font-bold tracking-tight">{t.title}</div>}
              {t.message && (
                <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">
                  {t.message}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="shrink-0 p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
