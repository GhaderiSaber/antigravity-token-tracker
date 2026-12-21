export const SEGMENT_COLORS = [
    '#34d399', // emerald-400
    '#38bdf8', // sky-400
    '#818cf8', // indigo-400
    '#a78bfa', // violet-400
    '#22d3ee', // cyan-400
    '#f59e0b', // amber-500
    '#fb7185', // rose-400
    '#2dd4bf', // teal-400
];

export const SSE_RELOAD_EVENTS = new Set([
    'quota_updated',
    'account_switched',
    'surfaces_synced',
    'shield_updated',
    'balancer_updated',
    'balancer_rotated',
]);

const TONE_HEX = {
    emerald: '#34d399',
    sky: '#38bdf8',
    amber: '#f59e0b',
    rose: '#fb7185',
    muted: '#94a3b8',
};

export function clampPct(raw) {
    return typeof raw === 'number' && Number.isFinite(raw)
        ? Math.min(100, Math.max(0, raw))
        : null;
}

export function toneForPct(pct) {
    const clamped = clampPct(pct);
    if (clamped === null)
        return 'muted';
    if (clamped <= 10)
        return 'rose';
    if (clamped <= 25)
        return 'amber';
    if (clamped <= 50)
        return 'sky';
    return 'emerald';
}

export function hexForTone(tone) {
    return TONE_HEX[tone] || TONE_HEX.muted;
}

export function menuBarTitle(pct) {
    const clamped = clampPct(pct);
    if (clamped === null)
        return '--%';
    return `${Math.round(clamped)}%`;
}

export function shortEmail(email) {
    if (!email)
        return 'Unknown';
    const at = email.indexOf('@');
    return at > 0 ? email.slice(0, at) : email;
}

export function getGeminiGroup(account) {
    if (!account || !Array.isArray(account.groups))
        return null;
    const visible = account.groups.filter(g => {
        const name = (g?.displayName || '').toLowerCase();
        return !name.includes('claude') && !name.includes('gpt');
    });
    return (
        visible.find(g => (g?.displayName || '').toLowerCase().includes('gemini')) ||
        visible[0] ||
        null
    );
}

export function getWeeklyPct(account) {
    return clampPct(getGeminiGroup(account)?.weekly?.remainingPercent);
}

export function getFiveHourPct(account) {
    return clampPct(getGeminiGroup(account)?.fiveHour?.remainingPercent);
}

export function parseResetTimestamp(isoStr, nowObj = new Date()) {
    if (!isoStr)
        return {diffSecs: 0};
    const date = new Date(isoStr);
    if (Number.isNaN(date.getTime()))
        return {diffSecs: 0};
    const diffSecs = Math.max(0, Math.floor((date.getTime() - nowObj.getTime()) / 1000));
    return {diffSecs};
}

export function formatCountdown(seconds) {
    if (seconds <= 0)
        return 'Resetting now';
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (days > 0)
        return `${days}d ${hours}h ${minutes}m ${secs}s`;
    if (hours > 0)
        return `${hours}h ${minutes}m ${secs}s`;
    if (minutes > 0)
        return `${minutes}m ${secs}s`;
    return `${secs}s`;
}

export function buildSortedTrayAccounts(accountsMap = {}) {
    return Object.values(accountsMap)
        .filter(acc => acc && acc.email)
        .map(acc => {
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
                isActive,
            };
        })
        .sort((a, b) => {
            const af = a.fiveHourPct ?? -1;
            const bf = b.fiveHourPct ?? -1;
            if (af !== bf)
                return bf - af;

            const aw = a.weeklyPct ?? -1;
            const bw = b.weeklyPct ?? -1;
            if (aw !== bw)
                return bw - aw;

            return a.email.localeCompare(b.email);
        });
}

export function formatAccountResets(item, now = new Date()) {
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

    return {surfaceLabel, weeklyLabel, fiveHourLabel};
}

export function deriveTrayViewModel(data, now = new Date()) {
    const accountsMap = data?.accounts || {};
    const activeSessions = data?.active_sessions || {};
    const desktop = activeSessions.desktop || null;
    const ide = activeSessions.ide || null;
    const hasDesktop = Boolean(desktop?.email);
    const hasIde = Boolean(ide?.email);
    const isSplit =
        hasDesktop &&
        hasIde &&
        desktop.email.toLowerCase() !== ide.email.toLowerCase();

    const activeSurface = hasDesktop ? desktop : hasIde ? ide : null;
    const activeEmail = activeSurface?.email || '';
    const activeAcc =
        accountsMap[activeEmail] ||
        Object.values(accountsMap).find(
            a => (a?.email || '').toLowerCase() === activeEmail.toLowerCase()
        ) ||
        null;

    const activeGemini = getGeminiGroup(activeAcc);
    const activeWeeklyPct =
        getWeeklyPct(activeAcc) ?? clampPct(activeSurface?.quota_pct);
    const activeUsedPct =
        activeWeeklyPct !== null ? Math.max(0, 100 - activeWeeklyPct) : null;
    const activeFiveHourPct = getFiveHourPct(activeAcc);

    const activeWeeklyReset = activeGemini?.weekly?.resetTime
        ? parseResetTimestamp(activeGemini.weekly.resetTime, now)
        : null;
    const activeWeeklyResetLabel = activeWeeklyReset
        ? `Refill ${formatCountdown(activeWeeklyReset.diffSecs)}`
        : 'N/A';

    const activeFiveReset = activeGemini?.fiveHour?.resetTime
        ? parseResetTimestamp(activeGemini.fiveHour.resetTime, now)
        : null;
    const activeFiveResetLabel =
        activeFiveHourPct !== null &&
        activeFiveHourPct < 100 &&
        activeFiveReset &&
        activeFiveReset.diffSecs > 0
            ? `Resets ${formatCountdown(activeFiveReset.diffSecs)}`
            : activeFiveHourPct === 100
            ? 'Full'
            : 'N/A';

    const pool = data?.pool_summary;
    const poolCount = Number.isFinite(pool?.accounts_counted) ? pool.accounts_counted : 0;
    const poolRemaining = Number.isFinite(pool?.remaining_pct) ? pool.remaining_pct : 0;
    const poolConsumed = Number.isFinite(pool?.consumed_pct) ? pool.consumed_pct : 0;
    const poolTotal = Number.isFinite(pool?.total_capacity_pct) ? pool.total_capacity_pct : 0;

    const sortedAccounts = buildSortedTrayAccounts(accountsMap);
    const poolSegments = sortedAccounts
        .filter(item => item.weeklyPct !== null)
        .sort((a, b) => (b.weeklyPct ?? 0) - (a.weeklyPct ?? 0));

    const panelPct =
        activeWeeklyPct !== null
            ? activeWeeklyPct
            : poolCount > 0 && Number.isFinite(pool?.remaining_share_pct)
            ? clampPct(pool.remaining_share_pct)
            : null;

    const isShieldOn = Boolean(data?.shield?.enabled ?? data?.shield?.config?.enabled);
    const isRestricted = Boolean(data?.geo?.is_restricted);
    const countryCode = data?.geo?.country_code || '';
    const geoFlag = data?.geo?.flag || '';

    const isBalancerOn = Boolean(data?.balancer?.enabled ?? data?.balancer?.config?.enabled);
    const rawStrat = data?.balancer?.strategy ?? data?.balancer?.config?.strategy ?? 'watermark';
    const balancerStrat = String(rawStrat).replaceAll('_', ' ').toUpperCase();

    return {
        hasDesktop,
        hasIde,
        isSplit,
        activeSurface,
        activeEmail,
        activeWeeklyPct,
        activeUsedPct,
        activeFiveHourPct,
        activeWeeklyResetLabel,
        activeFiveResetLabel,
        panelPct,
        poolCount,
        poolRemaining,
        poolConsumed,
        poolTotal,
        sortedAccounts,
        poolSegments,
        isShieldOn,
        isRestricted,
        countryCode,
        geoFlag,
        isBalancerOn,
        balancerStrat,
    };
}

export function createSseParser(onEvent) {
    let buffer = '';

    function emitFrame(frame) {
        const dataLines = [];
        for (const rawLine of frame.split(/\r?\n/)) {
            if (!rawLine || rawLine.startsWith(':'))
                continue;
            if (rawLine.startsWith('data:'))
                dataLines.push(rawLine.slice(5).trimStart());
        }
        if (dataLines.length === 0)
            return;
        try {
            const payload = JSON.parse(dataLines.join('\n'));
            if (payload && typeof payload === 'object')
                onEvent(payload);
        } catch {
            // ignore malformed SSE JSON frames
        }
    }

    return {
        push(chunk) {
            if (!chunk)
                return;
            buffer += chunk;
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = frames.pop() ?? '';
            for (const frame of frames)
                emitFrame(frame);
        },
        reset() {
            buffer = '';
        },
    };
}
