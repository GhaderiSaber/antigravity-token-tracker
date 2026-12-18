import React, { useEffect, useRef, useState } from 'react';
import { X, CheckCircle2, AlertTriangle, AlertCircle, Info, RefreshCw, Stethoscope } from 'lucide-react';

export default function DiagnosticsModal({ isOpen, onClose }) {
  const dialogRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [diag, setDiag] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    if (isOpen) {
      if (!dlg.open) dlg.showModal();
      runAudit();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  async function runAudit() {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/doctor?validate=true');
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = await resp.json();
      setDiag(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  function handleBackdropClick(e) {
    if (e.target === dialogRef.current) {
      onClose();
    }
  }

  const overallStatus = diag?.overall_status || diag?.overall_health || null;
  const normalizedItems = Array.isArray(diag?.items)
    ? diag.items
    : [
        ...(diag?.system_checks || []),
        ...(diag?.app_checks || []),
        ...(diag?.account_checks || [])
      ];

  const checkedTime =
    typeof diag?.timestamp === 'number' && Number.isFinite(diag.timestamp)
      ? new Date(diag.timestamp * 1000).toLocaleTimeString()
      : null;

  function statusBadgeClasses(status) {
    const upper = String(status || 'INFO').toUpperCase();
    if (upper === 'PASS') {
      return 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30';
    }
    if (upper === 'WARN') {
      return 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30';
    }
    if (upper === 'INFO') {
      return 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30';
    }
    return 'bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30';
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={handleBackdropClick}
      className="m-auto w-[calc(100%-2rem)] max-w-2xl max-h-[85vh] rounded-2xl border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#0d121d] text-slate-900 dark:text-slate-100 p-0 shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm overflow-hidden"
    >
      <div className="flex flex-col max-h-[85vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-white/[0.08]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/20 flex items-center justify-center">
              <Stethoscope className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold tracking-tight">System Diagnostics &amp; Health Check</h2>
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Keyring, CloudCode API, Geo-Shield, Desktop/IDE &amp; Account Registry
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={runAudit}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border border-slate-200 dark:border-white/[0.1] bg-slate-50 dark:bg-white/[0.03] hover:border-sky-400 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin text-sky-400' : ''}`} />
              <span>Re-run</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close diagnostics"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-4">
          {loading && (
            <div className="py-12 text-center text-xs font-mono text-slate-500 dark:text-slate-400 flex flex-col items-center gap-3">
              <RefreshCw className="w-5 h-5 animate-spin text-sky-400" />
              <span>Running system diagnostics...</span>
            </div>
          )}

          {error && (
            <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-mono">
              Diagnostic failed: {error}
            </div>
          )}

          {!loading && diag && (
            <>
              {overallStatus && (
                <div className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-white/[0.025]">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Overall Diagnosis
                    </span>
                    {checkedTime && (
                      <span className="text-[11px] font-mono text-slate-400">· {checkedTime}</span>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-bold font-mono px-2.5 py-0.5 rounded-full border ${statusBadgeClasses(
                      overallStatus
                    )}`}
                  >
                    {String(overallStatus).toUpperCase()}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                {normalizedItems.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400 italic">
                    No diagnostic items returned.
                  </div>
                ) : (
                  normalizedItems.map((item, idx) => {
                    const status = String(item.status || 'INFO').toUpperCase();
                    const isPass = status === 'PASS';
                    const isWarn = status === 'WARN';
                    const isInfo = status === 'INFO';

                    return (
                      <div
                        key={idx}
                        className="p-3.5 rounded-xl border border-slate-200/80 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] flex items-start justify-between gap-3"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          {isPass ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0 mt-0.5" />
                          ) : isWarn ? (
                            <AlertTriangle className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5" />
                          ) : isInfo ? (
                            <Info className="w-4 h-4 text-sky-500 dark:text-sky-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 dark:text-white">
                              {item.component || item.check || 'Component'}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono break-words">
                              {item.details || item.message || ''}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${statusBadgeClasses(
                            status
                          )}`}
                        >
                          {status}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
