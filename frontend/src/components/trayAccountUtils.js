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

export function formatAccountResets(item, now, parseResetTimestamp, formatCountdown) {
  const surfaceLabel =
    item.isDesktop && item.isIde
      ? 'App + IDE'
      : item.isDesktop
      ? 'App'
      : item.isIde
      ? 'IDE'
      : null;

  const weeklyReset = item.resetTime ? parseResetTimestamp(item.resetTime, now) : null;
  const weeklyLabel =
    weeklyReset && weeklyReset.diffSecs > 0
      ? `Refill ${formatCountdown(weeklyReset.diffSecs)}`
      : item.acc?.is_cached
      ? 'Cached'
      : 'Ready';

  const fiveReset = item.fiveHourResetTime
    ? parseResetTimestamp(item.fiveHourResetTime, now)
    : null;
  const fiveHourLabel =
    item.fiveHourPct !== null &&
    item.fiveHourPct < 100 &&
    fiveReset &&
    fiveReset.diffSecs > 0
      ? `Resets ${formatCountdown(fiveReset.diffSecs)}`
      : item.fiveHourPct === 100
      ? 'Full'
      : '';

  return { surfaceLabel, weeklyLabel, fiveHourLabel };
}
