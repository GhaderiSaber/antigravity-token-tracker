import React, { useEffect, useRef } from 'react';
import { X, ShieldCheck, ShieldAlert, RefreshCw, ExternalLink } from 'lucide-react';
import BalancerCard from './BalancerCard';
import TrendChart from './TrendChart';
import RefillTimeline from './RefillTimeline';

export default function HeaderDrawer({
  activeDrawer,
  onClose,
  data,
  history,
  now,
  isRefreshingIp,
  onToggleShield,
  onRefreshIp,
  onToggleBalancer,
  onUpdateStrategy,
  onRotate
}) {
  const drawerRef = useRef(null);

  useEffect(() => {
    if (!activeDrawer) return;
    function handleKeyDown(e) {
      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open]')) return;
        onClose();
      }
    }
    function handlePointerDown(e) {
      if (document.querySelector('dialog[open]')) return;
      if (drawerRef.current?.contains(e.target)) return;
      if (e.target instanceof Element && e.target.closest('[data-header-pill-dock]')) return;
      onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [activeDrawer, onClose]);

  if (!activeDrawer) return null;

  const geo = data?.geo;
  const shield = data?.shield;
  const isShieldOn = Boolean(shield?.enabled);
  const isRestricted = Boolean(geo?.is_restricted);

  return (
    <div
      ref={drawerRef}
      role="region"
      aria-label="Command panel drawer"
      className="obsidian-card p-4 sm:p-5 mb-5 relative"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close panel"
        className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors"
      >
        <X className="w-4 h-4" />
      </button>

      {activeDrawer === 'shield' && (
        <div className="pr-8 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                isRestricted
                  ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30'
                  : 'bg-sky-50 dark:bg-sky-500/10 border-sky-200 dark:border-sky-500/20'
              }`}
            >
              {isRestricted ? (
                <ShieldAlert className="w-5 h-5 text-rose-500" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-sky-500 dark:text-sky-400" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  Egress IP &amp; Geo-Shield
                </span>
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                    isShieldOn
                      ? 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30'
                      : 'bg-slate-100 dark:bg-white/[0.04] text-slate-500 dark:text-slate-400 border-slate-200 dark:border-white/[0.08]'
                  }`}
                >
                  SHIELD: {isShieldOn ? 'ON' : 'OFF'}
                </span>
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                    isRestricted
                      ? 'bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                      : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                  }`}
                >
                  {isRestricted ? 'RESTRICTED' : 'COMPLIANT'}
                </span>
              </div>
              <div className="text-xs font-mono text-slate-600 dark:text-slate-300 mt-1 flex flex-wrap items-center gap-2">
                <span>
                  {geo?.flag || '🌐'} <strong>{geo?.ip || 'Checking IP...'}</strong>
                </span>
                <span className="text-slate-400">·</span>
                <span>
                  {geo?.city ? `${geo.city}, ${geo.country_code}` : geo?.country_name || 'Unknown'}
                </span>
                {geo?.isp && (
                  <>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">{geo.isp}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefreshIp}
              disabled={isRefreshingIp}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] hover:border-sky-400 text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingIp ? 'animate-spin text-sky-400' : ''}`} />
              <span>Refresh IP</span>
            </button>
            <a
              href="https://ipwho.is"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] hover:border-sky-400 text-slate-700 dark:text-slate-200 transition-colors"
            >
              <span>Check ipwho.is</span>
              <ExternalLink className="w-3 h-3 text-slate-400" />
            </a>
            <button
              type="button"
              onClick={onToggleShield}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                isShieldOn
                  ? 'border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20'
                  : 'border-sky-200 dark:border-sky-500/30 bg-sky-600 hover:bg-sky-500 text-white'
              }`}
            >
              {isShieldOn ? 'Disable Shield' : 'Enable Shield'}
            </button>
          </div>
        </div>
      )}

      {activeDrawer === 'balancer' && (
        <div className="pr-8">
          {data?.balancer ? (
            <BalancerCard
              balancer={data.balancer}
              onToggleBalancer={onToggleBalancer}
              onUpdateStrategy={onUpdateStrategy}
              onRotate={onRotate}
              embedded
            />
          ) : (
            <div className="py-4 text-center text-xs font-mono text-slate-500 dark:text-slate-400">
              Loading balancer configuration...
            </div>
          )}
        </div>
      )}

      {activeDrawer === 'trend' && (
        <div className="pr-8">
          <TrendChart snapshots={history} embedded />
        </div>
      )}

      {activeDrawer === 'resets' && (
        <div className="pr-8">
          <RefillTimeline accounts={data?.accounts || {}} now={now} embedded />
        </div>
      )}
    </div>
  );
}
