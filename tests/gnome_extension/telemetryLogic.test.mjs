import assert from 'node:assert/strict';
import test from 'node:test';

import {
    SEGMENT_COLORS,
    SSE_RELOAD_EVENTS,
    clampPct,
    toneForPct,
    hexForTone,
    menuBarTitle,
    shortEmail,
    getGeminiGroup,
    getWeeklyPct,
    getFiveHourPct,
    parseResetTimestamp,
    formatCountdown,
    buildSortedTrayAccounts,
    formatAccountResets,
    deriveTrayViewModel,
    createSseParser,
} from '../../gnome-extension/antigravity-telemetry@antigravity.local/telemetryLogic.js';

test('constants match TrayPopover.jsx palette and SSE events', () => {
    assert.deepEqual(SEGMENT_COLORS, [
        '#34d399',
        '#38bdf8',
        '#818cf8',
        '#a78bfa',
        '#22d3ee',
        '#f59e0b',
        '#fb7185',
        '#2dd4bf',
    ]);
    assert.deepEqual([...SSE_RELOAD_EVENTS].sort(), [
        'account_switched',
        'balancer_rotated',
        'balancer_updated',
        'quota_updated',
        'shield_updated',
        'surfaces_synced',
    ]);
});

test('clampPct clamps bounds and rejects non-finite values', () => {
    assert.equal(clampPct(null), null);
    assert.equal(clampPct(undefined), null);
    assert.equal(clampPct(Number.NaN), null);
    assert.equal(clampPct(Number.POSITIVE_INFINITY), null);
    assert.equal(clampPct('50'), null);
    assert.equal(clampPct(-5), 0);
    assert.equal(clampPct(0), 0);
    assert.equal(clampPct(85.4), 85.4);
    assert.equal(clampPct(150), 100);
});

test('toneForPct and hexForTone follow semantic boundaries', () => {
    assert.equal(toneForPct(null), 'muted');
    assert.equal(toneForPct(0), 'rose');
    assert.equal(toneForPct(10), 'rose');
    assert.equal(toneForPct(10.1), 'amber');
    assert.equal(toneForPct(25), 'amber');
    assert.equal(toneForPct(25.1), 'sky');
    assert.equal(toneForPct(50), 'sky');
    assert.equal(toneForPct(50.1), 'emerald');
    assert.equal(toneForPct(100), 'emerald');

    assert.equal(hexForTone('emerald'), '#34d399');
    assert.equal(hexForTone('sky'), '#38bdf8');
    assert.equal(hexForTone('amber'), '#f59e0b');
    assert.equal(hexForTone('rose'), '#fb7185');
    assert.equal(hexForTone('muted'), '#94a3b8');
});

test('menuBarTitle and shortEmail match macOS formatting', () => {
    assert.equal(menuBarTitle(85.6), '86%');
    assert.equal(menuBarTitle(85.4), '85%');
    assert.equal(menuBarTitle(0), '0%');
    assert.equal(menuBarTitle(-3), '0%');
    assert.equal(menuBarTitle(140), '100%');
    assert.equal(menuBarTitle(null), '--%');
    assert.equal(menuBarTitle(Number.NaN), '--%');

    assert.equal(shortEmail('saber@example.com'), 'saber');
    assert.equal(shortEmail('no-at-sign'), 'no-at-sign');
    assert.equal(shortEmail(''), 'Unknown');
    assert.equal(shortEmail(null), 'Unknown');
});

test('getGeminiGroup excludes Claude/GPT and extracts weekly and 5h pcts', () => {
    const account = {
        groups: [
            {
                displayName: 'Claude and GPT models',
                weekly: {remainingPercent: 10},
                fiveHour: {remainingPercent: 20},
            },
            {
                displayName: 'Gemini Models',
                weekly: {remainingPercent: 92.5},
                fiveHour: {remainingPercent: 100},
            },
        ],
    };
    assert.equal(getGeminiGroup(account)?.displayName, 'Gemini Models');
    assert.equal(getWeeklyPct(account), 92.5);
    assert.equal(getFiveHourPct(account), 100);
    assert.equal(getGeminiGroup(null), null);
    assert.equal(getWeeklyPct({groups: []}), null);
});

test('parseResetTimestamp and formatCountdown format durations accurately', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    assert.equal(parseResetTimestamp(null, now).diffSecs, 0);
    assert.equal(parseResetTimestamp('invalid-date', now).diffSecs, 0);
    assert.equal(parseResetTimestamp('2026-12-21T23:00:00Z', now).diffSecs, 0);
    assert.equal(parseResetTimestamp('2026-12-22T01:02:03Z', now).diffSecs, 3723);

    assert.equal(formatCountdown(0), 'Resetting now');
    assert.equal(formatCountdown(-5), 'Resetting now');
    assert.equal(formatCountdown(45), '45s');
    assert.equal(formatCountdown(125), '2m 5s');
    assert.equal(formatCountdown(3723), '1h 2m 3s');
    assert.equal(formatCountdown(90061), '1d 1h 1m 1s');
});

test('buildSortedTrayAccounts sorts by 5h desc, weekly desc, then email asc', () => {
    const accountsMap = {
        'b@example.com': {
            email: 'b@example.com',
            groups: [{displayName: 'Gemini', weekly: {remainingPercent: 80}, fiveHour: {remainingPercent: 90}}],
        },
        'a@example.com': {
            email: 'a@example.com',
            groups: [{displayName: 'Gemini', weekly: {remainingPercent: 80}, fiveHour: {remainingPercent: 90}}],
        },
        'high@example.com': {
            email: 'high@example.com',
            groups: [{displayName: 'Gemini', weekly: {remainingPercent: 50}, fiveHour: {remainingPercent: 100}}],
        },
        'tie@example.com': {
            email: 'tie@example.com',
            groups: [{displayName: 'Gemini', weekly: {remainingPercent: 95}, fiveHour: {remainingPercent: 90}}],
        },
        'broken': {
            // missing email should be ignored
            groups: [],
        },
    };
    const sorted = buildSortedTrayAccounts(accountsMap);
    assert.deepEqual(sorted.map(a => a.email), [
        'high@example.com',
        'tie@example.com',
        'a@example.com',
        'b@example.com',
    ]);
});

test('formatAccountResets produces exact surface and reset labels', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    const both = formatAccountResets({
        isDesktop: true,
        isIde: true,
        weeklyPct: 80,
        fiveHourPct: 100,
        resetTime: '2026-12-22T01:00:00Z',
        fiveHourResetTime: '2026-12-22T02:00:00Z',
        acc: {},
    }, now);
    assert.deepEqual(both, {
        surfaceLabel: 'App + IDE',
        weeklyLabel: 'Refill 1h 0m 0s',
        fiveHourLabel: 'Full',
    });

    const appOnly = formatAccountResets({
        isDesktop: true,
        isIde: false,
        weeklyPct: 50,
        fiveHourPct: 40,
        resetTime: null,
        fiveHourResetTime: '2026-12-22T00:05:10Z',
        acc: {is_cached: true},
    }, now);
    assert.deepEqual(appOnly, {
        surfaceLabel: 'App',
        weeklyLabel: 'Cached',
        fiveHourLabel: 'Resets 5m 10s',
    });

    const ideOnly = formatAccountResets({
        isDesktop: false,
        isIde: true,
        weeklyPct: 50,
        fiveHourPct: null,
        resetTime: null,
        fiveHourResetTime: null,
        acc: {},
    }, now);
    assert.deepEqual(ideOnly, {
        surfaceLabel: 'IDE',
        weeklyLabel: 'Ready',
        fiveHourLabel: '',
    });

    const inactive = formatAccountResets({
        isDesktop: false,
        isIde: false,
        weeklyPct: 50,
        fiveHourPct: null,
        resetTime: null,
        fiveHourResetTime: null,
        acc: {},
    }, now);
    assert.equal(inactive.surfaceLabel, null);
});

test('deriveTrayViewModel handles flat and nested shield/balancer shapes and case-insensitive sessions', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    const syncedVm = deriveTrayViewModel({
        accounts: {
            'User@Example.com': {
                email: 'User@Example.com',
                is_current_desktop_session: true,
                is_current_ide_session: true,
                groups: [{
                    displayName: 'Gemini Models',
                    weekly: {remainingPercent: 89.2, resetTime: '2026-12-23T00:00:00Z'},
                    fiveHour: {remainingPercent: 100},
                }],
            },
            'second@example.com': {
                email: 'second@example.com',
                groups: [{
                    displayName: 'Gemini Models',
                    weekly: {remainingPercent: 95.5},
                    fiveHour: {remainingPercent: 100},
                }],
            },
            'missing@example.com': {
                email: 'missing@example.com',
                groups: [],
            },
        },
        active_sessions: {
            desktop: {email: 'User@Example.com', quota_pct: 89.2},
            ide: {email: 'user@example.com', quota_pct: 89.2},
        },
        pool_summary: {
            accounts_counted: 2,
            remaining_pct: 184.7,
            consumed_pct: 15.3,
            total_capacity_pct: 200,
        },
        shield: {enabled: true},
        balancer: {enabled: true, strategy: 'expiry_first'},
        geo: {country_code: 'US', flag: '🇺🇸', is_restricted: false},
    }, now);

    assert.equal(syncedVm.hasDesktop, true);
    assert.equal(syncedVm.hasIde, true);
    assert.equal(syncedVm.isSplit, false);
    assert.equal(syncedVm.isShieldOn, true);
    assert.equal(syncedVm.isBalancerOn, true);
    assert.equal(syncedVm.balancerStrat, 'EXPIRY FIRST');
    assert.equal(syncedVm.panelPct, 89.2);
    assert.equal(syncedVm.activeWeeklyResetLabel, 'Refill 1d 0h 0m 0s');
    assert.equal(syncedVm.activeFiveResetLabel, 'Full');
    assert.deepEqual(syncedVm.poolSegments.map(s => s.email), ['second@example.com', 'User@Example.com']);

    const nestedAndSplit = deriveTrayViewModel({
        accounts: {},
        active_sessions: {
            desktop: {email: 'a@example.com', quota_pct: 40},
            ide: {email: 'b@example.com', quota_pct: 90},
        },
        shield: {config: {enabled: true}},
        balancer: {config: {enabled: true, strategy: 'round_robin'}},
        geo: {is_restricted: true},
    }, now);
    assert.equal(nestedAndSplit.isSplit, true);
    assert.equal(nestedAndSplit.isShieldOn, true);
    assert.equal(nestedAndSplit.isBalancerOn, true);
    assert.equal(nestedAndSplit.balancerStrat, 'ROUND ROBIN');
    assert.equal(nestedAndSplit.isRestricted, true);
    assert.equal(nestedAndSplit.panelPct, 40);

    const empty = deriveTrayViewModel(null, now);
    assert.equal(empty.panelPct, null);
    assert.equal(empty.poolCount, 0);
    assert.equal(empty.isShieldOn, false);
    assert.equal(empty.isBalancerOn, false);
});

test('createSseParser parses split chunks and ignores comments and malformed JSON', () => {
    const received = [];
    const parser = createSseParser(payload => received.push(payload));

    parser.push(': keep-alive\n\n');
    parser.push('data: {"type":"quota_');
    assert.equal(received.length, 0);
    parser.push('updated","ok":true}\n\n');
    parser.push('data: {not-valid-json}\n\n');
    parser.push('data: {"type":"connected"}\r\n\r\n');

    assert.deepEqual(received, [
        {type: 'quota_updated', ok: true},
        {type: 'connected'},
    ]);

    parser.push('data: {"type":"partial"');
    parser.reset();
    parser.push('data: {"type":"after_reset"}\n\n');
    assert.deepEqual(received, [
        {type: 'quota_updated', ok: true},
        {type: 'connected'},
        {type: 'after_reset'},
    ]);
});
