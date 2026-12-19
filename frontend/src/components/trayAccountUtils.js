export function getGeminiGroup(account) {
  if (!account || !Array.isArray(account.groups)) return null;
  const visible = account.groups.filter((g) => {
    const name = (g?.displayName || '').toLowerCase();
    return !name.includes('claude') && !name.includes('gpt');
  });
  return (
    visible.find((g) => (g?.displayName || '').toLowerCase().includes('gemini')) ||
    visible[0] ||
    null
  );
}

export function getWeeklyPct(account) {
  const g = getGeminiGroup(account);
  const raw = g?.weekly?.remainingPercent;
  return Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : null;
}

export function getFiveHourPct(account) {
  const g = getGeminiGroup(account);
  const raw = g?.fiveHour?.remainingPercent;
  return Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : null;
}

export function buildSortedTrayAccounts(accountsMap = {}) {
  return Object.values(accountsMap)
    .filter((acc) => acc && acc.email)
    .map((acc) => {
      const g = getGeminiGroup(acc);
      const weeklyPct = getWeeklyPct(acc);
      const fiveHourPct = getFiveHourPct(acc);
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
      const af = a.fiveHourPct ?? -1;
      const bf = b.fiveHourPct ?? -1;
      if (af !== bf) return bf - af;

      const aw = a.weeklyPct ?? -1;
      const bw = b.weeklyPct ?? -1;
      if (aw !== bw) return bw - aw;

      return a.email.localeCompare(b.email);
    });
}

export function formatAccountSubline(item, now, parseResetTimestamp, formatCountdown) {
  const parts = [];

  if (item.isDesktop && item.isIde) parts.push('App + IDE');
  else if (item.isDesktop) parts.push('App');
  else if (item.isIde) parts.push('IDE');

  const fiveReset = item.fiveHourResetTime
    ? parseResetTimestamp(item.fiveHourResetTime, now)
    : null;
  const weeklyReset = item.resetTime ? parseResetTimestamp(item.resetTime, now) : null;

  if (
    item.fiveHourPct !== null &&
    item.fiveHourPct < 100 &&
    fiveReset &&
    fiveReset.diffSecs > 0
  ) {
    parts.push(`5h resets ${formatCountdown(fiveReset.diffSecs)}`);
  }

  if (weeklyReset && weeklyReset.diffSecs > 0) {
    parts.push(`W refill ${formatCountdown(weeklyReset.diffSecs)}`);
  }

  if (parts.length === 0) {
    return item.acc?.is_cached ? 'Cached' : 'Ready';
  }
  return parts.join(' · ');
}
