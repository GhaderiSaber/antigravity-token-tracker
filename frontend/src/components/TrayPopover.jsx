import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  RefreshCw,
  ExternalLink,
  Shield,
  SlidersHorizontal,
  Power,
  Monitor,
  Laptop,
  Loader2,
  AlertTriangle
} from 'lucide-react';
import { useLiveTicker, parseResetTimestamp, formatCountdown } from '../hooks/useLiveTicker';
import BrandLogo from './BrandLogo';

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

function sendIpc(cmd) {
  if (typeof window !== 'undefined' && typeof window.ipc?.postMessage === 'function') {
    window.ipc.postMessage(JSON.stringify({ cmd }));
    return true;
  }
  return false;
}

function getGeminiGroup(account) {
  if (!account || !Array.isArray(account.groups)) return null;
  const visible = account.groups.filter((g) => {
    const name = (g?.displayName || '').toLowerCase();
    return !name.includes('claude') && !name.includes('gpt');
  });
  return visible.find((g) => (g?.displayName || '').toLowerCase().includes('gemini')) || visible[0] || null;
}

function getWeeklyPct(account) {
  const g = getGeminiGroup(account);
  const raw = g?.weekly?.remainingPercent;
  return Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : null;
}

function getFiveHourPct(account) {
  const g = getGeminiGroup(account);
  const raw = g?.fiveHour?.remainingPercent;
  return Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : null;
}

function getBarColor(pct) {
  if (pct === null) return 'bg-slate-600';
  if (pct <= 10) return 'bg-rose-500';
  if (pct <= 25) return 'bg-amber-500';
  if (pct <= 50) return 'bg-sky-400';
  return 'bg-emerald-400';
}

function getPctTextColor(pct) {
  if (pct === null) return 'text-slate-400';
  if (pct <= 10) return 'text-rose-400';
  if (pct <= 25) return 'text-amber-400';
  if (pct <= 50) return 'text-sky-400';
  return 'text-emerald-400';
}

function shortEmail(email) {
  if (!email) return 'Unknown';
  const at = email.indexOf('@');
  return at > 0 ? email.slice(0, at) : email;
}

export default function TrayPopover() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [switchingEmail, setSwitchingEmail] = useState(null);
  const [syncingTarget, setSyncingTarget] = useState(null);
  const [togglingShield, setTogglingShield] = useState(false);
  const [togglingBalancer, setTogglingBalancer] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null); // { kind: 'ok' | 'err', text: string }
  const loadSeqRef = useRef(0);
  const statusTimerRef = useRef(null);

  const now = useLiveTicker();
  const hasIpc = typeof window !== 'undefined' && typeof window.ipc?.postMessage === 'function';

  useEffect(() => {
    return () => {
      if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    };
  }, []);

  const flashStatus = useCallback((kind, text) => {
    setStatusMsg({ kind, text });
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => {
      setStatusMsg((prev) => (prev?.text === text ? null : prev));
    }, 3200);
  }, []);

  const loadData = useCallback(async (force = false) => {
    const seq = ++loadSeqRef.current;
    if (force) setRefreshing(true);
    try {
      const resp = await fetch(force ? '/api/quota?force=true' : '/api/quota');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const res = await resp.json();
      if (seq === loadSeqRef.current) {
        setData(res);
      }
    } catch (err) {
      if (seq === loadSeqRef.current) {
        flashStatus('err', `${force ? 'Refresh' : 'Load'} failed: ${err.message}`);
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        if (force) setRefreshing(false);
      }
    }
  }, [flashStatus]);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    loadData(false);
  }, [loadData]);

  // SSE live updates
  useEffect(() => {
    let evtSource = null;
    let reconnectTimer = null;

    function connect() {
      try {
        evtSource = new EventSource('/api/events');
        evtSource.onopen = () => setSseConnected(true);
        evtSource.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (payload.type === 'connected') {
              setSseConnected(true);
            } else if (
              [
                'quota_updated',
                'account_switched',
                'surfaces_synced',
                'shield_updated',
                'balancer_updated',
                'balancer_rotated'
              ].includes(payload.type)
            ) {
              loadData(false);
            }
          } catch {
            // ignore malformed SSE event frames
          }
        };
        evtSource.onerror = () => {
          setSseConnected(false);
          if (evtSource) evtSource.close();
          reconnectTimer = window.setTimeout(connect, 5000);
        };
      } catch {
        setSseConnected(false);
      }
    }

    connect();
    return () => {
      if (evtSource) evtSource.close();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
    };
  }, [loadData]);

  // Silent refresh on window focus / visibility return
  useEffect(() => {
    const onFocus = () => loadData(false);
    const onVisibility = () => {
      if (!document.hidden) loadData(false);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadData]);

  // Escape hides popover
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        sendIpc('hide_popover');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleOpenDashboard = () => {
    if (!sendIpc('open_dashboard')) {
      window.open('/', '_blank', 'noopener,noreferrer');
    }
  };

  const handleQuit = () => {
    if (!sendIpc('quit')) {
      flashStatus('err', 'Quit is available inside the native tray popover.');
    }
  };

  const handleSwitch = async (email) => {
    if (!email || switchingEmail) return;
    setSwitchingEmail(email);
    try {
      const resp = await fetch(
        `/api/switch?email=${encodeURIComponent(email)}&surface=both`,
        { method: 'POST' }
      );
      const res = await resp.json().catch(() => ({}));
      if (resp.ok && res.success) {
        flashStatus('ok', `Switched to ${shortEmail(email)}`);
        await loadData(false);
      } else {
        flashStatus('err', res.error || res.message || `Switch failed (HTTP ${resp.status})`);
      }
    } catch (err) {
      flashStatus('err', `Switch failed: ${err.message}`);
    } finally {
      setSwitchingEmail(null);
    }
  };

  const handleSyncSurfaces = async (target) => {
    if (syncingTarget) return;
    setSyncingTarget(target);
    try {
      const resp = await fetch(`/api/sync-surfaces?target=${encodeURIComponent(target)}`, {
        method: 'POST'
      });
      const res = await resp.json().catch(() => ({}));
      if (resp.ok && res.success) {
        flashStatus('ok', target === 'ide' ? 'IDE aligned to App' : 'App aligned to IDE');
        await loadData(false);
      } else {
        flashStatus('err', res.error || res.message || `Align failed (HTTP ${resp.status})`);
      }
    } catch (err) {
      flashStatus('err', `Align failed: ${err.message}`);
    } finally {
      setSyncingTarget(null);
    }
  };

  const handleToggleShield = async () => {
    if (togglingShield || !data) return;
    const nextEnabled = !Boolean(data.shield?.enabled);
    setTogglingShield(true);
    try {
      const resp = await fetch('/api/shield', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled })
      });
      const res = await resp.json().catch(() => ({}));
      if (resp.ok && !res.error) {
        flashStatus('ok', `Geo-Shield ${nextEnabled ? 'enabled' : 'disabled'}`);
        await loadData(false);
      } else {
        flashStatus('err', res.error || res.message || `HTTP ${resp.status}`);
      }
    } catch (err) {
      flashStatus('err', `Shield toggle failed: ${err.message}`);
    } finally {
      setTogglingShield(false);
    }
  };

  const handleToggleBalancer = async () => {
    if (togglingBalancer || !data) return;
    const nextEnabled = !Boolean(data.balancer?.enabled);
    setTogglingBalancer(true);
    try {
      const resp = await fetch('/api/balancer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled })
      });
      const res = await resp.json().catch(() => ({}));
      if (resp.ok && !res.error) {
        flashStatus('ok', `Balancer ${nextEnabled ? 'enabled' : 'disabled'}`);
        await loadData(false);
      } else {
        flashStatus('err', res.error || res.message || `HTTP ${resp.status}`);
      }
    } catch (err) {
      flashStatus('err', `Balancer toggle failed: ${err.message}`);
    } finally {
      setTogglingBalancer(false);
    }
  };

  const accountsMap = data?.accounts || {};
  const activeSessions = data?.active_sessions || {};
  const desktop = activeSessions.desktop;
  const ide = activeSessions.ide;
  const hasDesktop = Boolean(desktop?.email);
  const hasIde = Boolean(ide?.email);
  const isSplit =
    hasDesktop && hasIde && desktop.email.toLowerCase() !== ide.email.toLowerCase();

  const activeSurface = hasDesktop ? desktop : hasIde ? ide : null;
  const activeEmail = activeSurface?.email || '';
  const activeAcc =
    accountsMap[activeEmail] ||
    Object.values(accountsMap).find(
      (a) => (a?.email || '').toLowerCase() === activeEmail.toLowerCase()
    ) ||
    null;

  const activeGemini = getGeminiGroup(activeAcc);
  const activeWeeklyPct =
    getWeeklyPct(activeAcc) ??
    (Number.isFinite(activeSurface?.quota_pct)
      ? Math.min(100, Math.max(0, activeSurface.quota_pct))
      : null);
  const activeUsedPct = activeWeeklyPct !== null ? Math.max(0, 100 - activeWeeklyPct) : null;
  const activeFiveHourPct = getFiveHourPct(activeAcc);
  const activeWeeklyReset = activeGemini?.weekly?.resetTime
    ? parseResetTimestamp(activeGemini.weekly.resetTime, now)
    : null;
  const activeFiveReset = activeGemini?.fiveHour?.resetTime
    ? parseResetTimestamp(activeGemini.fiveHour.resetTime, now)
    : null;

  const pool = data?.pool_summary;
  const poolCount = Number.isFinite(pool?.accounts_counted) ? pool.accounts_counted : 0;
  const poolRemaining = Number.isFinite(pool?.remaining_pct) ? pool.remaining_pct : 0;
  const poolConsumed = Number.isFinite(pool?.consumed_pct) ? pool.consumed_pct : 0;
  const poolTotal = Number.isFinite(pool?.total_capacity_pct) ? pool.total_capacity_pct : 0;

  const sortedAccounts = useMemo(() => {
    return Object.values(accountsMap)
      .filter((acc) => acc && acc.email)
      .map((acc) => {
        const weeklyPct = getWeeklyPct(acc);
        const fiveHourPct = getFiveHourPct(acc);
        const g = getGeminiGroup(acc);
        const isDesktop = Boolean(acc.is_current_desktop_session);
        const isIde = Boolean(acc.is_current_ide_session);
        const isActive = isDesktop || isIde;
        return {
          acc,
          email: acc.email,
          weeklyPct,
          fiveHourPct,
          resetTime: g?.weekly?.resetTime || null,
          fiveHourResetTime: g?.fiveHour?.resetTime || null,
          isDesktop,
          isIde,
          isActive
        };
      })
      .sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        const ap = a.weeklyPct ?? -1;
        const bp = b.weeklyPct ?? -1;
        if (ap !== bp) return bp - ap;
        return a.email.localeCompare(b.email);
      });
  }, [accountsMap]);

  const poolSegments = useMemo(() => {
    return sortedAccounts
      .filter((item) => Number.isFinite(item.weeklyPct))
      .sort((a, b) => (b.weeklyPct ?? 0) - (a.weeklyPct ?? 0));
  }, [sortedAccounts]);

  const isShieldOn = Boolean(data?.shield?.enabled);
  const isRestricted = Boolean(data?.geo?.is_restricted);
  const countryCode = data?.geo?.country_code || '';
  const geoFlag = data?.geo?.flag || '';

  const isBalancerOn = Boolean(data?.balancer?.enabled);
  const balancerStrat = (data?.balancer?.strategy || 'watermark')
    .replaceAll('_', ' ')
    .toUpperCase();

  return (
    <div className="w-full h-screen flex flex-col bg-[#07090f] text-slate-100 overflow-hidden select-none border border-white/[0.08]">
      {/* Top Bar */}
      <header className="shrink-0 flex items-center justify-between px-3.5 py-2.5 border-b border-white/[0.07] bg-[#0a0e17]/95">
        <div className="flex items-center gap-2 min-w-0">
          <BrandLogo className="w-6 h-6 shrink-0" />
          <span className="text-[13px] font-bold tracking-tight text-white truncate">
            Antigravity
          </span>
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-mono border border-white/[0.08] bg-white/[0.03] text-slate-300"
            title={sseConnected ? 'Live SSE connected' : 'Polling mode'}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                sseConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
              }`}
            />
            {sseConnected ? 'LIVE' : 'POLL'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => loadData(true)}
            disabled={refreshing}
            title="Refresh quotas"
            className="p-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] text-slate-300 hover:text-white hover:border-white/20 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleOpenDashboard}
            title="Open full dashboard"
            className="p-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] text-slate-300 hover:text-white hover:border-white/20 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Inline status line */}
      {statusMsg && (
        <div
          className={`shrink-0 px-3.5 py-1.5 text-[11px] font-mono border-b flex items-center gap-1.5 ${
            statusMsg.kind === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/20 text-rose-300'
          }`}
        >
          {statusMsg.kind === 'err' && <AlertTriangle className="w-3 h-3 shrink-0" />}
          <span className="truncate">{statusMsg.text}</span>
        </div>
      )}

      {/* Scrollable Body */}
      <main className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {loading && !data ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
            <span className="text-[11px] font-mono">Loading telemetry...</span>
          </div>
        ) : (
          <>
            {/* 1. Active Account Card */}
            <section className="rounded-xl border border-white/[0.08] bg-[#0d121d]/95 p-3">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-[9px] font-mono font-bold uppercase tracking-wider text-sky-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
                  Active Account
                </span>

                {hasDesktop && hasIde && !isSplit ? (
                  <span className="inline-flex items-center gap-1 text-[9px] font-mono font-semibold text-emerald-400">
                    <Monitor className="w-2.5 h-2.5" />+<Laptop className="w-2.5 h-2.5" />
                    Synced
                  </span>
                ) : isSplit ? (
                  <span className="text-[9px] font-mono font-semibold text-amber-400">
                    Split Session
                  </span>
                ) : activeSurface ? (
                  <span className="inline-flex items-center gap-1 text-[9px] font-mono text-slate-400">
                    {hasDesktop ? (
                      <Monitor className="w-2.5 h-2.5 text-sky-400" />
                    ) : (
                      <Laptop className="w-2.5 h-2.5 text-purple-400" />
                    )}
                    {hasDesktop ? 'Desktop' : 'IDE'}
                  </span>
                ) : null}
              </div>

              {!activeSurface ? (
                <div className="py-2 text-[11px] text-slate-400">
                  No active session detected. Select an account below to switch.
                </div>
              ) : (
                <>
                  <div className="text-[12px] font-semibold text-white truncate" title={activeEmail}>
                    {activeEmail}
                  </div>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-2xl font-extrabold tracking-tight text-white">
                        {activeWeeklyPct !== null ? `${activeWeeklyPct.toFixed(1)}%` : 'N/A'}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">left</span>
                    </div>
                    {activeUsedPct !== null && (
                      <span className="text-[10px] font-mono font-semibold text-rose-400">
                        {activeUsedPct.toFixed(1)}% used
                      </span>
                    )}
                  </div>

                  <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden mt-1.5">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${getBarColor(activeWeeklyPct)}`}
                      style={{ width: `${activeWeeklyPct ?? 0}%` }}
                    />
                  </div>

                  <div className="mt-2 pt-2 border-t border-white/[0.06] grid grid-cols-2 gap-2 text-[10px] font-mono tabular-nums">
                    <div>
                      <div className="text-[9px] text-slate-500 uppercase">Weekly Refill</div>
                      <div className="text-sky-400 font-semibold truncate">
                        {activeWeeklyReset ? formatCountdown(activeWeeklyReset.diffSecs) : 'N/A'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-500 uppercase">5h Rolling</div>
                      <div className="text-slate-200 font-semibold truncate">
                        {activeFiveHourPct !== null ? `${activeFiveHourPct.toFixed(1)}%` : 'N/A'}
                        {activeFiveReset && activeFiveReset.diffSecs > 0
                          ? ` · ${formatCountdown(activeFiveReset.diffSecs)}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  {isSplit && (
                    <div className="mt-2 pt-2 border-t border-white/[0.06] flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(syncingTarget)}
                        onClick={() => handleSyncSurfaces('ide')}
                        className="flex-1 py-1 px-2 rounded-lg text-[10px] font-mono font-semibold border border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 transition-colors disabled:opacity-50"
                      >
                        {syncingTarget === 'ide' ? 'Aligning...' : 'Align IDE'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(syncingTarget)}
                        onClick={() => handleSyncSurfaces('desktop')}
                        className="flex-1 py-1 px-2 rounded-lg text-[10px] font-mono font-semibold border border-purple-500/30 bg-purple-500/10 text-purple-300 hover:bg-purple-500/20 transition-colors disabled:opacity-50"
                      >
                        {syncingTarget === 'desktop' ? 'Aligning...' : 'Align App'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>

            {/* 2. Combined Gemini Pool Mini-Card */}
            <section className="rounded-xl border border-white/[0.08] bg-[#0d121d]/95 p-3">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-slate-400">
                  Gemini Pool ({poolCount} {poolCount === 1 ? 'acct' : 'accts'})
                </span>
                <span className="text-[10px] font-mono tabular-nums text-slate-500">
                  {poolTotal > 0 ? `${poolTotal.toFixed(0)}% cap` : 'No data'}
                </span>
              </div>

              <div className="flex items-baseline justify-between gap-2 tabular-nums">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-lg font-extrabold text-emerald-400">
                    {poolRemaining.toFixed(1)}%
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">left</span>
                </div>
                <span className="text-[10px] font-mono text-rose-400">
                  {poolConsumed.toFixed(1)}% used
                </span>
              </div>

              <div className="mt-1.5 w-full h-2 rounded-full bg-white/[0.06] overflow-hidden flex gap-px">
                {poolTotal > 0 && poolSegments.length > 0 ? (
                  poolSegments.map((seg, idx) => {
                    const widthPct = ((seg.weeklyPct ?? 0) / poolTotal) * 100;
                    if (widthPct <= 0) return null;
                    return (
                      <div
                        key={seg.email}
                        className="h-full transition-all duration-300"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length]
                        }}
                        title={`${seg.email}: ${(seg.weeklyPct ?? 0).toFixed(1)}%`}
                      />
                    );
                  })
                ) : (
                  <div className="h-full w-full bg-white/[0.04]" />
                )}
              </div>
            </section>

            {/* 3. Accounts List */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-slate-500">
                  Accounts ({sortedAccounts.length})
                </span>
              </div>

              {sortedAccounts.length === 0 ? (
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-center text-[11px] text-slate-400">
                  No registered accounts found.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {sortedAccounts.map((item) => {
                    const reset = item.resetTime
                      ? parseResetTimestamp(item.resetTime, now)
                      : null;
                    const fiveReset = item.fiveHourResetTime
                      ? parseResetTimestamp(item.fiveHourResetTime, now)
                      : null;
                    const isBusy = switchingEmail === item.email;
                    return (
                      <div
                        key={item.email}
                        className={`rounded-lg border px-2.5 py-2 flex items-center gap-2 transition-colors ${
                          item.isActive
                            ? 'border-sky-500/35 bg-sky-500/[0.07]'
                            : 'border-white/[0.07] bg-[#0d121d]/80 hover:border-white/[0.14]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className="text-[11px] font-semibold text-slate-100 truncate"
                              title={item.email}
                            >
                              {shortEmail(item.email)}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                              {item.fiveHourPct !== null && (
                                <span
                                  className={`text-[9px] font-semibold px-1 py-px rounded border border-white/[0.08] bg-white/[0.03] ${getPctTextColor(item.fiveHourPct)}`}
                                  title={
                                    fiveReset && fiveReset.diffSecs > 0
                                      ? `5h rolling limit resets in ${formatCountdown(fiveReset.diffSecs)}`
                                      : '5h rolling limit'
                                  }
                                >
                                  5h {item.fiveHourPct.toFixed(0)}%
                                </span>
                              )}
                              <span
                                className={`text-[10px] font-bold ${getPctTextColor(item.weeklyPct)}`}
                              >
                                {item.weeklyPct !== null ? `${item.weeklyPct.toFixed(0)}%` : 'N/A'}
                              </span>
                            </div>
                          </div>

                          <div className="mt-1 w-full h-1 rounded-full bg-white/[0.07] overflow-hidden">
                            <div
                              className={`h-full rounded-full ${getBarColor(item.weeklyPct)}`}
                              style={{ width: `${item.weeklyPct ?? 0}%` }}
                            />
                          </div>

                          <div className="mt-0.5 text-[9px] font-mono text-slate-500 truncate tabular-nums">
                            {item.isDesktop && item.isIde
                              ? 'Active (App + IDE)'
                              : item.isDesktop
                              ? 'Active (App)'
                              : item.isIde
                              ? 'Active (IDE)'
                              : reset && reset.diffSecs > 0
                              ? `Refill ${formatCountdown(reset.diffSecs)}`
                              : item.acc.is_cached
                              ? 'Cached'
                              : 'Ready'}
                            {item.fiveHourPct !== null && fiveReset && fiveReset.diffSecs > 0
                              ? ` · 5h ${formatCountdown(fiveReset.diffSecs)}`
                              : ''}
                          </div>
                        </div>

                        {item.isDesktop && item.isIde ? (
                          <span className="shrink-0 text-[9px] font-mono font-bold px-2 py-1 rounded-md text-emerald-400 bg-emerald-500/10 border border-emerald-500/20">
                            Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(switchingEmail)}
                            onClick={() => handleSwitch(item.email)}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-mono font-semibold border border-white/[0.1] bg-white/[0.04] text-slate-200 hover:border-sky-400/60 hover:bg-sky-500/15 hover:text-sky-200 transition-colors disabled:opacity-50"
                          >
                            {isBusy && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                            {isBusy ? '...' : 'Switch'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 4. Quick Toggles Row */}
            <section className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={togglingShield || !data}
                onClick={handleToggleShield}
                className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[10px] font-mono font-semibold border transition-colors disabled:opacity-50 ${
                  isRestricted
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                    : isShieldOn
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
                }`}
              >
                <Shield className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {geoFlag ? `${geoFlag} ` : ''}
                  {countryCode ? `${countryCode} · ` : ''}
                  {isShieldOn ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                disabled={togglingBalancer || !data}
                onClick={handleToggleBalancer}
                className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[10px] font-mono font-semibold border transition-colors disabled:opacity-50 ${
                  isBalancerOn
                    ? 'border-purple-500/35 bg-purple-500/10 text-purple-300'
                    : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
                }`}
                title="Toggle Auto-Balancer (preserves saved strategy)"
              >
                <SlidersHorizontal className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {isBalancerOn ? balancerStrat : 'BAL: OFF'}
                </span>
              </button>
            </section>
          </>
        )}
      </main>

      {/* Footer */}
      <footer className="shrink-0 flex items-center justify-between px-3.5 py-2 border-t border-white/[0.07] bg-[#0a0e17]/95 text-[10px] font-mono">
        <button
          type="button"
          onClick={handleOpenDashboard}
          className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 transition-colors"
        >
          <ExternalLink className="w-3 h-3" />
          Open Full Dashboard
        </button>

        {hasIpc ? (
          <button
            type="button"
            onClick={handleQuit}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-400 transition-colors"
          >
            <Power className="w-3 h-3" />
            Quit
          </button>
        ) : (
          <span className="text-slate-600">Preview</span>
        )}
      </footer>
    </div>
  );
}
