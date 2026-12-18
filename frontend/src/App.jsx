import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Header from './components/Header';
import HeaderDrawer from './components/HeaderDrawer';
import HeroSummary from './components/HeroSummary';
import FilterBar from './components/FilterBar';
import AccountCard from './components/AccountCard';
import DiagnosticsModal from './components/DiagnosticsModal';
import ToastStack from './components/Toast';
import ConfirmDialog from './components/ConfirmDialog';
import { useLiveTicker, parseResetTimestamp } from './hooks/useLiveTicker';

export default function App() {
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('agy_theme') || 'dark';
  });

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('agy_theme', theme);
  }, [theme]);

  const [data, setData] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRefreshingIp, setIsRefreshingIp] = useState(false);
  const [lastSyncedTime, setLastSyncedTime] = useState(Date.now());
  const [syncInterval, setSyncInterval] = useState(300);

  const [activeDrawer, setActiveDrawer] = useState(null);
  const [currentFilter, setCurrentFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [confirmRequest, setConfirmRequest] = useState(null);

  const now = useLiveTicker();

  const addToast = useCallback((kind, title, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, title, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const resp = await fetch('/api/history?hours=24');
      const res = await resp.json();
      if (res.snapshots) {
        setHistory(res.snapshots);
      }
    } catch (e) {
      console.error('Failed to load history:', e);
    }
  }, []);

  const loadData = useCallback(
    async (force = false) => {
      if (force) setIsRefreshing(true);
      try {
        const url = force ? '/api/quota?force=true' : '/api/quota';
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const res = await resp.json();
        setData(res);
        setLastSyncedTime(Date.now());
        loadHistory();
      } catch (e) {
        console.error('Failed to load quota data:', e);
        addToast('error', force ? 'Refresh failed' : 'Failed to load quota data', e.message);
      } finally {
        setLoading(false);
        if (force) setIsRefreshing(false);
      }
    },
    [addToast, loadHistory]
  );

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Real-Time Server-Sent Events (SSE) Push Stream
  useEffect(() => {
    let evtSource = null;
    let reconnectTimeout = null;

    function connectSSE() {
      try {
        evtSource = new EventSource('/api/events');

        evtSource.onopen = () => {
          setSseConnected(true);
        };

        evtSource.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (payload.type === 'connected') {
              setSseConnected(true);
            } else if (
              [
                'account_switched',
                'surfaces_synced',
                'shield_updated',
                'balancer_updated',
                'balancer_rotated'
              ].includes(payload.type)
            ) {
              loadData(false);
            }
          } catch (e) {
            console.error('SSE message parse error:', e);
          }
        };

        evtSource.onerror = () => {
          setSseConnected(false);
          if (evtSource) {
            evtSource.close();
          }
          reconnectTimeout = setTimeout(connectSSE, 5000);
        };
      } catch (err) {
        console.error('SSE initialization error:', err);
      }
    }

    connectSSE();

    return () => {
      if (evtSource) evtSource.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, [loadData]);

  // Auto-sync polling fallback
  useEffect(() => {
    if (syncInterval <= 0) return;
    const timer = setInterval(() => {
      loadData(false);
    }, syncInterval * 1000);
    return () => clearInterval(timer);
  }, [syncInterval, loadData]);

  function handleToggleDrawer(panel) {
    setActiveDrawer((prev) => (prev === panel ? null : panel));
  }

  // Actions
  function handleSwitchAccount(email, surface = 'both') {
    let surfaceName = 'Desktop App + IDE';
    if (surface === 'desktop' || surface === 'app') surfaceName = 'Desktop App only';
    else if (surface === 'ide') surfaceName = 'Antigravity IDE only';

    setConfirmRequest({
      title: 'Switch Active Account',
      message: `Switch ${surfaceName} to ${email}?`,
      confirmLabel: 'Switch Account',
      onExecute: async () => {
        try {
          const resp = await fetch(
            `/api/switch?email=${encodeURIComponent(email)}&surface=${encodeURIComponent(surface)}`,
            { method: 'POST' }
          );
          const res = await resp.json();
          if (resp.ok && res.success) {
            addToast('success', 'Account switched', res.message || `Switched to ${email}`);
            loadData(true);
          } else {
            addToast('error', 'Switch failed', res.message || res.error || `HTTP ${resp.status}`);
          }
        } catch (e) {
          addToast('error', 'Switch error', e.message);
        }
      }
    });
  }

  function handleSwitchBest() {
    setConfirmRequest({
      title: 'Auto-Switch to Best Account',
      message: 'Switch the active session to the healthiest available backup account?',
      confirmLabel: 'Switch Best',
      onExecute: async () => {
        try {
          const resp = await fetch('/api/switch-best', { method: 'POST' });
          const res = await resp.json();
          if (resp.ok && res.success) {
            addToast(
              'success',
              `Switched to ${res.target || 'best account'}`,
              res.message || 'Active session updated.'
            );
            loadData(true);
          } else {
            addToast(
              'error',
              'Auto-switch failed',
              res.error || res.message || `HTTP ${resp.status}`
            );
          }
        } catch (e) {
          addToast('error', 'Auto-switch error', e.message);
        }
      }
    });
  }

  function handleSyncSurfaces(target) {
    const name = target === 'ide' ? 'IDE to Desktop App' : 'Desktop App to IDE';
    setConfirmRequest({
      title: 'Align Split Surfaces',
      message: `Align ${name} so both surfaces use the same account?`,
      confirmLabel: 'Align Surfaces',
      onExecute: async () => {
        try {
          const resp = await fetch(`/api/sync-surfaces?target=${encodeURIComponent(target)}`, {
            method: 'POST'
          });
          const res = await resp.json();
          if (resp.ok && res.success) {
            addToast('success', 'Surfaces aligned', res.message || `${name} aligned.`);
            loadData(true);
          } else if (!resp.ok || res.error) {
            addToast('error', 'Alignment failed', res.error || res.message || `HTTP ${resp.status}`);
          } else {
            addToast('info', 'Alignment notice', res.message || 'No changes needed.');
          }
        } catch (e) {
          addToast('error', 'Alignment error', e.message);
        }
      }
    });
  }

  async function handleToggleShield() {
    const nextEnabled = !Boolean(data?.shield?.enabled);
    try {
      const resp = await fetch('/api/shield', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled })
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      addToast('success', 'Geo-Shield updated', nextEnabled ? 'Geo-Shield enabled.' : 'Geo-Shield disabled.');
      loadData(false);
    } catch (e) {
      addToast('error', 'Failed to update Geo-Shield', e.message);
    }
  }

  async function handleRefreshIp() {
    setIsRefreshingIp(true);
    try {
      const resp = await fetch('/api/ip?refresh=true');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const geo = await resp.json();
      setData((prev) => (prev ? { ...prev, geo } : prev));
      addToast('success', 'Egress IP refreshed', `${geo.ip || 'Updated'} (${geo.country_code || 'Direct'})`);
    } catch (e) {
      addToast('error', 'IP refresh failed', e.message);
    } finally {
      setIsRefreshingIp(false);
    }
  }

  async function handleToggleBalancer() {
    try {
      const currentResp = await fetch('/api/balancer');
      if (!currentResp.ok) throw new Error(`HTTP ${currentResp.status}`);
      const currentData = await currentResp.json();
      const newState = !Boolean(currentData.config?.enabled);
      const resp = await fetch('/api/balancer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: newState })
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      addToast('success', 'Auto-Balancer updated', newState ? 'Auto-Balancer enabled.' : 'Auto-Balancer disabled.');
      loadData(false);
    } catch (e) {
      addToast('error', 'Failed to toggle balancer', e.message);
    }
  }

  async function handleUpdateBalancerStrategy(strategy) {
    try {
      const resp = await fetch('/api/balancer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategy })
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      addToast('success', 'Strategy updated', `Balancer strategy set to ${strategy}.`);
      loadData(false);
    } catch (e) {
      addToast('error', 'Failed to update strategy', e.message);
    }
  }

  async function handleRotateBalancer() {
    try {
      const resp = await fetch('/api/balancer/rotate', { method: 'POST' });
      const res = await resp.json();
      if (!resp.ok || res.error) {
        addToast('error', 'Rotation failed', res.error || res.message || `HTTP ${resp.status}`);
      } else {
        addToast(
          res.triggered ? 'success' : 'info',
          res.triggered ? 'Pool rotated' : 'Rotation check',
          res.message || 'Balancer evaluation completed.'
        );
      }
      loadData(false);
    } catch (e) {
      addToast('error', 'Rotation error', e.message);
    }
  }

  // Filter calculations
  const accounts = data?.accounts || {};
  const counts = useMemo(() => {
    let all = 0,
      active = 0,
      healthy = 0,
      resetting = 0,
      depleted = 0;
    for (const acc of Object.values(accounts)) {
      all++;
      const isAct = acc.is_current_desktop_session || acc.is_current_ide_session;
      if (isAct) active++;

      let geminiPct = 0;
      let isResetting = false;
      if (acc.groups) {
        for (const g of acc.groups) {
          if (g.displayName?.toLowerCase().includes('gemini') && g.weekly) {
            geminiPct = g.weekly.remainingPercent || 0;
            if (g.weekly.resetTime) {
              const p = parseResetTimestamp(g.weekly.resetTime, now);
              if (p.diffSecs < 86400) isResetting = true;
            }
          }
        }
      }

      if (geminiPct > 20.0) healthy++;
      if (geminiPct <= 1.0) depleted++;
      if (isResetting) resetting++;
    }
    return { all, active, healthy, resetting, depleted };
  }, [accounts, now]);

  // Filtered accounts list
  const filteredAccounts = useMemo(() => {
    const list = Object.entries(accounts).map(([email, acc]) => ({ email, ...acc }));

    list.sort((a, b) => {
      const getPrio = (acc) => {
        if (acc.is_current_desktop_session && acc.is_current_ide_session) return 0;
        if (acc.is_current_desktop_session) return 1;
        if (acc.is_current_ide_session) return 2;
        return 3;
      };
      const pA = getPrio(a);
      const pB = getPrio(b);
      if (pA !== pB) return pA - pB;
      const getGem = (acc) =>
        acc.groups?.find((g) => g.displayName?.toLowerCase().includes('gemini'))?.weekly
          ?.remainingPercent || 0;
      return getGem(b) - getGem(a);
    });

    return list.filter((acc) => {
      const isActive = acc.is_current_desktop_session || acc.is_current_ide_session;
      let geminiPct = 0;
      let isResettingSoon = false;
      if (acc.groups) {
        for (const g of acc.groups) {
          if (g.displayName?.toLowerCase().includes('gemini') && g.weekly) {
            geminiPct = g.weekly.remainingPercent || 0;
            if (g.weekly.resetTime) {
              const p = parseResetTimestamp(g.weekly.resetTime, now);
              if (p.diffSecs < 86400) isResettingSoon = true;
            }
          }
        }
      }

      if (currentFilter === 'active' && !isActive) return false;
      if (currentFilter === 'healthy' && geminiPct <= 20.0) return false;
      if (currentFilter === 'resetting' && !isResettingSoon) return false;
      if (currentFilter === 'depleted' && geminiPct > 1.0) return false;

      if (searchQuery) {
        const q = searchQuery.toLowerCase().trim();
        const matchEmail = (acc.email || '').toLowerCase().includes(q);
        const matchName = (acc.name || '').toLowerCase().includes(q);
        if (!matchEmail && !matchName) return false;
      }

      return true;
    });
  }, [accounts, currentFilter, searchQuery, now]);

  return (
    <div className="min-h-screen obsidian-aura">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 font-sans">
        <Header
          data={data}
          isRefreshing={isRefreshing}
          activeDrawer={activeDrawer}
          onToggleDrawer={handleToggleDrawer}
          onRefresh={() => loadData(true)}
          onSwitchBest={handleSwitchBest}
          onOpenDiagnostics={() => setIsDiagnosticsOpen(true)}
          lastSyncedTime={lastSyncedTime}
          syncInterval={syncInterval}
          onIntervalChange={setSyncInterval}
          now={now}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          sseConnected={sseConnected}
        />

        <HeaderDrawer
          activeDrawer={activeDrawer}
          onClose={() => setActiveDrawer(null)}
          data={data}
          history={history}
          now={now}
          isRefreshingIp={isRefreshingIp}
          onToggleShield={handleToggleShield}
          onRefreshIp={handleRefreshIp}
          onToggleBalancer={handleToggleBalancer}
          onUpdateStrategy={handleUpdateBalancerStrategy}
          onRotate={handleRotateBalancer}
        />

        <HeroSummary
          data={data}
          now={now}
          onSyncSurfaces={handleSyncSurfaces}
          onSwitchBest={handleSwitchBest}
        />

        <FilterBar
          currentFilter={currentFilter}
          onFilterChange={setCurrentFilter}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          counts={counts}
        />

        {loading ? (
          <div className="py-20 text-center text-slate-400 font-mono text-sm animate-pulse">
            Loading account telemetry...
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="obsidian-card py-16 text-center text-slate-400 text-sm italic">
            No accounts matched the current filter or search query.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
            {filteredAccounts.map((acc) => (
              <AccountCard
                key={acc.email}
                account={acc}
                now={now}
                onSwitchAccount={handleSwitchAccount}
              />
            ))}
          </div>
        )}

        <DiagnosticsModal
          isOpen={isDiagnosticsOpen}
          onClose={() => setIsDiagnosticsOpen(false)}
        />

        <ConfirmDialog
          request={confirmRequest}
          onCancel={() => setConfirmRequest(null)}
          onConfirm={async () => {
            const fn = confirmRequest?.onExecute;
            setConfirmRequest(null);
            if (fn) await fn();
          }}
        />

        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </div>
  );
}
