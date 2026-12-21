import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {API_BASE, ApiClient} from './apiClient.js';
import {drawQuotaGauge} from './gaugeIcon.js';
import {
    SEGMENT_COLORS,
    clampPct,
    deriveTrayViewModel,
    formatAccountResets,
    menuBarTitle,
    shortEmail,
    toneForPct,
} from './telemetryLogic.js';

const POLL_FALLBACK_SECS = 60;
const STATUS_DURATION_MS = 3200;
const CARD_BAR_WIDTH = 306;
const MINI_BAR_WIDTH = 112;
const POOL_BAR_WIDTH = 306;

function safeScrollAdjustment(scrollView) {
    if (!scrollView)
        return null;
    if (scrollView.vadjustment)
        return scrollView.vadjustment;
    if (typeof scrollView.get_vscroll_bar === 'function')
        return scrollView.get_vscroll_bar()?.get_adjustment?.() || null;
    return null;
}

const AntigravityIndicator = GObject.registerClass(
class AntigravityIndicator extends PanelMenu.Button {
    _init(extensionDir) {
        super._init(0.5, 'Antigravity Telemetry');
        this._clickGesture?.set_enabled(false);

        this._destroyed = false;
        this._data = null;
        this._online = false;
        this._loading = true;
        this._refreshing = false;
        this._sseConnected = false;
        this._switchingEmail = null;
        this._syncingTarget = null;
        this._togglingShield = false;
        this._togglingBalancer = false;
        this._statusMsg = null;
        this._statusTimerId = 0;
        this._pollTimerId = 0;
        this._tickerTimerId = 0;
        this._loadSeq = 0;
        this._panelPct = null;
        this._countdownUpdaters = [];
        this._bodyScroll = null;

        this._logoIcon = Gio.icon_new_for_string(
            GLib.build_filenamev([extensionDir, 'icons', 'antigravity-logo.svg'])
        );

        this._api = new ApiClient({
            onSseStateChange: connected => {
                if (this._destroyed)
                    return;
                this._sseConnected = connected;
                this._updateLiveIndicator();
            },
            onSseEvent: () => {
                if (!this._destroyed)
                    this._loadData(false);
            },
        });

        // Top-bar panel button: Cairo circular gauge + rounded %
        const panelBox = new St.BoxLayout({
            style_class: 'agy-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelGauge = new St.DrawingArea({
            style_class: 'agy-panel-gauge',
            width: 18,
            height: 18,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelGaugeId = this._panelGauge.connect('repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            drawQuotaGauge(cr, w, h, this._panelPct, this._online);
            cr.$dispose();
        });
        this._panelLabel = new St.Label({
            text: '--%',
            style_class: 'agy-panel-label agy-tone-muted',
            y_align: Clutter.ActorAlign.CENTER,
        });
        panelBox.add_child(this._panelGauge);
        panelBox.add_child(this._panelLabel);
        this.add_child(panelBox);

        // Anchored left-click Obsidian Telemetry Popover
        this.menu.actor.add_style_class_name('agy-popup-menu');
        const containerItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });
        containerItem.setOrnament(PopupMenu.Ornament.HIDDEN);
        containerItem.actor.add_style_class_name('agy-popup-container');

        this._rootBox = new St.BoxLayout({
            vertical: true,
            style_class: 'agy-root',
            x_expand: true,
        });
        containerItem.add_child(this._rootBox);
        this.menu.addMenuItem(containerItem);

        // Right-click macOS-parity context menu
        this._contextMenu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
        this._contextMenu.addAction('Open Web Dashboard', () => this._openDashboard());
        this._contextMenu.addAction('Refresh Quotas', () => this._loadData(true));
        this._contextMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._contextMenu.addAction('Quit', () => this._quitService());
        Main.uiGroup.add_child(this._contextMenu.actor);
        this._contextMenu.actor.hide();
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menuManager.addMenu(this._contextMenu);

        this._openChangedId = this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._contextMenu.close(false);
                this._startTicker();
                this._loadData(false);
            } else {
                this._stopTicker();
            }
        });

        this._render();
        this._loadData(false);
        this._api.startSse();

        this._pollTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            POLL_FALLBACK_SECS,
            () => {
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                if (!this._sseConnected)
                    this._loadData(false);
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    vfunc_event(event) {
        if (event.type() === Clutter.EventType.BUTTON_PRESS) {
            const button = event.get_button();
            if (button === 1) {
                this._contextMenu.close(false);
                this.menu.toggle();
                return Clutter.EVENT_STOP;
            }
            if (button === 3) {
                this.menu.close(false);
                this._contextMenu.toggle();
                return Clutter.EVENT_STOP;
            }
            if (button === 2) {
                this._loadData(true);
                return Clutter.EVENT_STOP;
            }
        } else if (event.type() === Clutter.EventType.TOUCH_BEGIN) {
            this._contextMenu.close(false);
            this.menu.toggle();
            return Clutter.EVENT_STOP;
        }
        return super.vfunc_event(event);
    }

    _startTicker() {
        if (this._tickerTimerId || this._destroyed)
            return;
        this._tickerTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            1,
            () => {
                if (this._destroyed || !this.menu.isOpen) {
                    this._tickerTimerId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                const now = new Date();
                for (const fn of this._countdownUpdaters)
                    fn(now);
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _stopTicker() {
        if (this._tickerTimerId) {
            GLib.source_remove(this._tickerTimerId);
            this._tickerTimerId = 0;
        }
    }

    _flashStatus(kind, text) {
        if (this._destroyed)
            return;
        this._statusMsg = {kind, text};
        if (this._statusTimerId) {
            GLib.source_remove(this._statusTimerId);
            this._statusTimerId = 0;
        }
        this._render();
        this._statusTimerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            STATUS_DURATION_MS,
            () => {
                this._statusTimerId = 0;
                this._statusMsg = null;
                if (!this._destroyed)
                    this._render();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _updateLiveIndicator() {
        if (this._liveDot) {
            this._liveDot.set_style_class_name(
                `agy-live-dot ${this._sseConnected ? 'agy-live-dot-on' : 'agy-live-dot-off'}`
            );
        }
        if (this._liveText)
            this._liveText.set_text(this._sseConnected ? 'LIVE' : 'POLL');
    }

    _updatePanelSummary(vm) {
        this._panelPct = vm.panelPct;
        const tone = this._online ? toneForPct(this._panelPct) : 'muted';
        this._panelLabel.set_text(this._online ? menuBarTitle(this._panelPct) : '--%');
        this._panelLabel.set_style_class_name(`agy-panel-label agy-tone-${tone}`);
        this._panelGauge.queue_repaint();
    }

    async _loadData(force = false) {
        if (this._destroyed)
            return;
        const seq = ++this._loadSeq;
        if (force) {
            this._refreshing = true;
            this._render();
        }
        try {
            const res = await this._api.fetchQuota(force);
            if (this._destroyed || seq !== this._loadSeq)
                return;
            this._data = res;
            this._online = true;
            if (force)
                this._flashStatus('ok', 'Quotas refreshed');
        } catch (err) {
            if (this._destroyed || seq !== this._loadSeq)
                return;
            this._online = false;
            this._flashStatus('err', `${force ? 'Refresh' : 'Load'} failed: ${err.message}`);
        } finally {
            if (!this._destroyed && seq === this._loadSeq) {
                this._loading = false;
                if (force)
                    this._refreshing = false;
                this._updatePanelSummary(deriveTrayViewModel(this._data, new Date()));
                this._render();
            }
        }
    }

    async _handleSwitch(email) {
        if (!email || this._switchingEmail)
            return;
        this._switchingEmail = email;
        this._render();
        try {
            const res = await this._api.switchAccount(email, 'both');
            if (this._destroyed)
                return;
            if (res?.success) {
                this._flashStatus('ok', `Switched to ${shortEmail(email)}`);
                await this._loadData(false);
            } else {
                this._flashStatus('err', res?.error || res?.message || 'Switch failed');
            }
        } catch (err) {
            this._flashStatus('err', `Switch failed: ${err.message}`);
        } finally {
            if (!this._destroyed) {
                this._switchingEmail = null;
                this._render();
            }
        }
    }

    async _handleSyncSurfaces(target) {
        if (this._syncingTarget)
            return;
        this._syncingTarget = target;
        this._render();
        try {
            const res = await this._api.syncSurfaces(target);
            if (this._destroyed)
                return;
            if (res?.success) {
                this._flashStatus('ok', target === 'ide' ? 'IDE aligned to App' : 'App aligned to IDE');
                await this._loadData(false);
            } else {
                this._flashStatus('err', res?.error || res?.message || 'Align failed');
            }
        } catch (err) {
            this._flashStatus('err', `Align failed: ${err.message}`);
        } finally {
            if (!this._destroyed) {
                this._syncingTarget = null;
                this._render();
            }
        }
    }

    async _handleToggleShield() {
        if (this._togglingShield || !this._data)
            return;
        const vm = deriveTrayViewModel(this._data, new Date());
        const nextEnabled = !vm.isShieldOn;
        this._togglingShield = true;
        this._render();
        try {
            const res = await this._api.setShieldEnabled(nextEnabled);
            if (this._destroyed)
                return;
            if (!res?.error) {
                this._flashStatus('ok', `Geo-Shield ${nextEnabled ? 'enabled' : 'disabled'}`);
                await this._loadData(false);
            } else {
                this._flashStatus('err', res.error || res.message || 'Shield toggle failed');
            }
        } catch (err) {
            this._flashStatus('err', `Shield toggle failed: ${err.message}`);
        } finally {
            if (!this._destroyed) {
                this._togglingShield = false;
                this._render();
            }
        }
    }

    async _handleToggleBalancer() {
        if (this._togglingBalancer || !this._data)
            return;
        const vm = deriveTrayViewModel(this._data, new Date());
        const nextEnabled = !vm.isBalancerOn;
        this._togglingBalancer = true;
        this._render();
        try {
            const res = await this._api.setBalancerEnabled(nextEnabled);
            if (this._destroyed)
                return;
            if (!res?.error) {
                this._flashStatus('ok', `Balancer ${nextEnabled ? 'enabled' : 'disabled'}`);
                await this._loadData(false);
            } else {
                this._flashStatus('err', res.error || res.message || 'Balancer toggle failed');
            }
        } catch (err) {
            this._flashStatus('err', `Balancer toggle failed: ${err.message}`);
        } finally {
            if (!this._destroyed) {
                this._togglingBalancer = false;
                this._render();
            }
        }
    }

    _openDashboard() {
        try {
            Gio.AppInfo.launch_default_for_uri(API_BASE, null);
        } catch (err) {
            logError(err, 'Antigravity Telemetry: failed to open dashboard');
        }
        this.menu.close(false);
        this._contextMenu.close(false);
    }

    _quitService() {
        this.menu.close(false);
        this._contextMenu.close(false);
        try {
            Gio.Subprocess.new(
                ['systemctl', '--user', 'stop', 'antigravity-token-tracker.service'],
                Gio.SubprocessFlags.NONE
            );
            this._online = false;
            this._updatePanelSummary(deriveTrayViewModel(this._data, new Date()));
            this._flashStatus('ok', 'Backend service stopped');
        } catch (err) {
            this._flashStatus('err', `Quit failed: ${err.message}`);
        }
    }

    _buildProgressBar(pct, widthPx, small = false) {
        const clamped = clampPct(pct);
        const h = small ? 4 : 6;
        const track = new St.Widget({
            style_class: small ? 'agy-bar-track-sm' : 'agy-bar-track',
            width: widthPx,
            height: h,
            layout_manager: new Clutter.FixedLayout(),
        });
        const fillW = clamped !== null ? Math.max(clamped > 0 ? 3 : 0, Math.round((clamped / 100) * widthPx)) : 0;
        if (fillW > 0) {
            track.add_child(new St.Widget({
                style_class: `${small ? 'agy-bar-fill-sm' : 'agy-bar-fill'} agy-bar-${toneForPct(clamped)}`,
                width: fillW,
                height: h,
            }));
        }
        return track;
    }

    _buildSegmentedPoolBar(vm) {
        const track = new St.BoxLayout({
            style_class: 'agy-segmented-track',
            width: POOL_BAR_WIDTH,
            height: 8,
            x_expand: true,
        });
        if (vm.poolTotal > 0 && vm.poolSegments.length > 0) {
            const count = vm.poolSegments.length;
            const availWidth = Math.max(0, POOL_BAR_WIDTH - Math.max(0, count - 1));
            for (let i = 0; i < count; i++) {
                const seg = vm.poolSegments[i];
                const ratio = (seg.weeklyPct ?? 0) / vm.poolTotal;
                const w = Math.round(ratio * availWidth);
                if (w <= 0)
                    continue;
                const color = SEGMENT_COLORS[i % SEGMENT_COLORS.length];
                track.add_child(new St.Widget({
                    style_class: 'agy-segment-piece',
                    width: w,
                    height: 8,
                    style: `background-color: ${color};`,
                }));
            }
        }
        return track;
    }

    _render() {
        if (this._destroyed)
            return;
        const prevAdj = safeScrollAdjustment(this._bodyScroll);
        const prevScrollY = prevAdj ? prevAdj.get_value() : 0;

        this._countdownUpdaters = [];
        this._rootBox.destroy_all_children();
        const now = new Date();
        const vm = deriveTrayViewModel(this._data, now);

        // 1. Header
        const header = new St.BoxLayout({
            style_class: 'agy-header',
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(new St.Icon({
            gicon: this._logoIcon,
            style_class: 'agy-header-logo',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        header.add_child(new St.Label({
            text: 'Antigravity',
            style_class: 'agy-header-title',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const livePill = new St.BoxLayout({
            style_class: 'agy-live-pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._liveDot = new St.Widget({
            style_class: `agy-live-dot ${this._sseConnected ? 'agy-live-dot-on' : 'agy-live-dot-off'}`,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._liveText = new St.Label({
            text: this._sseConnected ? 'LIVE' : 'POLL',
            style_class: 'agy-live-text',
            y_align: Clutter.ActorAlign.CENTER,
        });
        livePill.add_child(this._liveDot);
        livePill.add_child(this._liveText);
        header.add_child(livePill);

        header.add_child(new St.Widget({x_expand: true}));

        const refreshBtn = new St.Button({
            style_class: 'agy-icon-btn',
            can_focus: true,
            reactive: !this._refreshing,
            child: new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 13}),
        });
        refreshBtn.connect('clicked', () => this._loadData(true));
        header.add_child(refreshBtn);

        const dashBtn = new St.Button({
            style_class: 'agy-icon-btn',
            can_focus: true,
            child: new St.Icon({icon_name: 'external-link-symbolic', icon_size: 13}),
        });
        dashBtn.connect('clicked', () => this._openDashboard());
        header.add_child(dashBtn);

        this._rootBox.add_child(header);

        // 2. Inline Status Bar
        if (this._statusMsg) {
            const isErr = this._statusMsg.kind === 'err';
            const statusBar = new St.BoxLayout({
                style_class: `agy-status-bar ${isErr ? 'agy-status-err' : 'agy-status-ok'}`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (isErr) {
                statusBar.add_child(new St.Icon({
                    icon_name: 'dialog-warning-symbolic',
                    icon_size: 12,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            statusBar.add_child(new St.Label({
                text: this._statusMsg.text,
                style_class: 'agy-status-text',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            this._rootBox.add_child(statusBar);
        }

        // 3. Scrollable Body
        const scroll = new St.ScrollView({
            style_class: 'agy-body-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        const body = new St.BoxLayout({vertical: true, style_class: 'agy-body', x_expand: true});

        if (this._loading && !this._data) {
            const loadingBox = new St.BoxLayout({
                vertical: true,
                style_class: 'agy-loading-box',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            loadingBox.add_child(new St.Icon({
                icon_name: 'view-refresh-symbolic',
                icon_size: 20,
                style_class: 'agy-tone-sky',
            }));
            loadingBox.add_child(new St.Label({
                text: 'Loading telemetry...',
                style_class: 'agy-loading-text',
            }));
            body.add_child(loadingBox);
        } else {
            // 3a. Active Account Card
            body.add_child(this._buildActiveCard(vm));

            // 3b. Combined Gemini Pool Mini-Card
            body.add_child(this._buildPoolCard(vm));

            // 3c. Accounts List
            body.add_child(this._buildAccountsSection(vm, now));

            // 3d. Quick Toggles Row
            body.add_child(this._buildTogglesRow(vm));
        }

        scroll.set_child(body);
        this._bodyScroll = scroll;
        this._rootBox.add_child(scroll);

        if (prevScrollY > 0) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this._destroyed && this._bodyScroll === scroll) {
                    const adj = safeScrollAdjustment(scroll);
                    if (adj)
                        adj.set_value(Math.min(prevScrollY, adj.get_upper()));
                }
                return GLib.SOURCE_REMOVE;
            });
        }

        // 4. Footer
        const footer = new St.BoxLayout({
            style_class: 'agy-footer',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const openFooterInner = new St.BoxLayout({
            style_class: 'agy-footer-btn-inner',
            y_align: Clutter.ActorAlign.CENTER,
        });
        openFooterInner.add_child(new St.Icon({icon_name: 'external-link-symbolic', icon_size: 11}));
        openFooterInner.add_child(new St.Label({text: 'Open Full Dashboard'}));
        const openFooterBtn = new St.Button({
            style_class: 'agy-footer-link',
            can_focus: true,
            child: openFooterInner,
        });
        openFooterBtn.connect('clicked', () => this._openDashboard());

        const quitInner = new St.BoxLayout({
            style_class: 'agy-footer-btn-inner',
            y_align: Clutter.ActorAlign.CENTER,
        });
        quitInner.add_child(new St.Icon({icon_name: 'system-shutdown-symbolic', icon_size: 11}));
        quitInner.add_child(new St.Label({text: 'Quit'}));
        const quitBtn = new St.Button({
            style_class: 'agy-footer-quit',
            can_focus: true,
            child: quitInner,
        });
        quitBtn.connect('clicked', () => this._quitService());

        footer.add_child(openFooterBtn);
        footer.add_child(new St.Widget({x_expand: true}));
        footer.add_child(quitBtn);
        this._rootBox.add_child(footer);
    }

    _buildActiveCard(vm) {
        const card = new St.BoxLayout({vertical: true, style_class: 'agy-card'});
        const topRow = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        const kickerRow = new St.BoxLayout({
            style_class: 'agy-active-kicker-row',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        kickerRow.add_child(new St.Widget({style_class: 'agy-sky-dot', y_align: Clutter.ActorAlign.CENTER}));
        kickerRow.add_child(new St.Label({text: 'ACTIVE ACCOUNT', style_class: 'agy-kicker-sky'}));
        topRow.add_child(kickerRow);

        if (vm.hasDesktop && vm.hasIde && !vm.isSplit) {
            topRow.add_child(new St.Label({text: 'App + IDE Synced', style_class: 'agy-surface-synced'}));
        } else if (vm.isSplit) {
            topRow.add_child(new St.Label({text: 'Split Session', style_class: 'agy-surface-split'}));
        } else if (vm.activeSurface) {
            topRow.add_child(new St.Label({
                text: vm.hasDesktop ? 'Desktop' : 'IDE',
                style_class: 'agy-surface-single',
            }));
        }
        card.add_child(topRow);

        if (!vm.activeSurface) {
            card.add_child(new St.Label({
                text: 'No active session detected. Select an account below to switch.',
                style_class: 'agy-unit-left',
            }));
            return card;
        }

        card.add_child(new St.Label({text: vm.activeEmail, style_class: 'agy-active-email'}));

        const statsRow = new St.BoxLayout({y_align: Clutter.ActorAlign.END});
        const leftPctBox = new St.BoxLayout({style: 'spacing: 5px;', x_expand: true, y_align: Clutter.ActorAlign.END});
        leftPctBox.add_child(new St.Label({
            text: vm.activeWeeklyPct !== null ? `${vm.activeWeeklyPct.toFixed(1)}%` : 'N/A',
            style_class: 'agy-hero-pct',
        }));
        leftPctBox.add_child(new St.Label({text: 'left', style_class: 'agy-unit-left'}));
        statsRow.add_child(leftPctBox);
        if (vm.activeUsedPct !== null) {
            statsRow.add_child(new St.Label({
                text: `${vm.activeUsedPct.toFixed(1)}% used`,
                style_class: 'agy-used-rose',
            }));
        }
        card.add_child(statsRow);
        card.add_child(this._buildProgressBar(vm.activeWeeklyPct, CARD_BAR_WIDTH, false));

        const metaRow = new St.BoxLayout();
        metaRow.add_child(new St.Label({text: 'Weekly limit', style_class: 'agy-meta-row', x_expand: true}));
        const weeklyResetLabel = new St.Label({
            text: vm.activeWeeklyResetLabel,
            style_class: 'agy-meta-sky',
        });
        metaRow.add_child(weeklyResetLabel);
        this._countdownUpdaters.push(tickNow => {
            const nextVm = deriveTrayViewModel(this._data, tickNow);
            weeklyResetLabel.set_text(nextVm.activeWeeklyResetLabel);
        });
        card.add_child(metaRow);

        // 5h Rolling sub-section
        const fiveSection = new St.BoxLayout({vertical: true, style_class: 'agy-divider-top'});
        const fiveTop = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        fiveTop.add_child(new St.Label({text: '5H ROLLING', style_class: 'agy-five-title', x_expand: true}));
        fiveTop.add_child(new St.Label({
            text: vm.activeFiveHourPct !== null ? `${vm.activeFiveHourPct.toFixed(1)}% left` : 'N/A',
            style_class: `agy-five-pct agy-tone-${toneForPct(vm.activeFiveHourPct)}`,
        }));
        fiveSection.add_child(fiveTop);
        fiveSection.add_child(this._buildProgressBar(vm.activeFiveHourPct, CARD_BAR_WIDTH, false));
        const fiveResetLabel = new St.Label({
            text: vm.activeFiveResetLabel,
            style_class: 'agy-meta-row',
        });
        fiveSection.add_child(fiveResetLabel);
        this._countdownUpdaters.push(tickNow => {
            const nextVm = deriveTrayViewModel(this._data, tickNow);
            fiveResetLabel.set_text(nextVm.activeFiveResetLabel);
        });
        card.add_child(fiveSection);

        if (vm.isSplit) {
            const alignRow = new St.BoxLayout({style_class: 'agy-align-row', x_expand: true});
            const alignIdeBtn = new St.Button({
                label: this._syncingTarget === 'ide' ? 'Aligning...' : 'Align IDE',
                style_class: 'agy-align-btn agy-align-ide',
                x_expand: true,
                can_focus: true,
                reactive: !this._syncingTarget,
            });
            alignIdeBtn.connect('clicked', () => this._handleSyncSurfaces('ide'));

            const alignAppBtn = new St.Button({
                label: this._syncingTarget === 'desktop' ? 'Aligning...' : 'Align App',
                style_class: 'agy-align-btn agy-align-app',
                x_expand: true,
                can_focus: true,
                reactive: !this._syncingTarget,
            });
            alignAppBtn.connect('clicked', () => this._handleSyncSurfaces('desktop'));

            alignRow.add_child(alignIdeBtn);
            alignRow.add_child(alignAppBtn);
            card.add_child(alignRow);
        }

        return card;
    }

    _buildPoolCard(vm) {
        const card = new St.BoxLayout({vertical: true, style_class: 'agy-card'});
        const topRow = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        topRow.add_child(new St.Label({
            text: `GEMINI POOL (${vm.poolCount} ${vm.poolCount === 1 ? 'ACCT' : 'ACCTS'})`,
            style_class: 'agy-kicker-muted',
            x_expand: true,
        }));
        topRow.add_child(new St.Label({
            text: vm.poolTotal > 0 ? `${vm.poolTotal.toFixed(0)}% cap` : 'No data',
            style_class: 'agy-cap-dim',
        }));
        card.add_child(topRow);

        const statsRow = new St.BoxLayout({y_align: Clutter.ActorAlign.END});
        const leftBox = new St.BoxLayout({style: 'spacing: 5px;', x_expand: true, y_align: Clutter.ActorAlign.END});
        leftBox.add_child(new St.Label({text: `${vm.poolRemaining.toFixed(1)}%`, style_class: 'agy-pool-pct'}));
        leftBox.add_child(new St.Label({text: 'left', style_class: 'agy-unit-left'}));
        statsRow.add_child(leftBox);
        statsRow.add_child(new St.Label({
            text: `${vm.poolConsumed.toFixed(1)}% used`,
            style_class: 'agy-used-rose',
        }));
        card.add_child(statsRow);
        card.add_child(this._buildSegmentedPoolBar(vm));
        return card;
    }

    _buildAccountsSection(vm, now) {
        const section = new St.BoxLayout({vertical: true, style_class: 'agy-accounts-section'});
        section.add_child(new St.Label({
            text: `ACCOUNTS (${vm.sortedAccounts.length})`,
            style_class: 'agy-kicker-dim',
        }));

        if (vm.sortedAccounts.length === 0) {
            section.add_child(new St.Label({
                text: 'No registered accounts found.',
                style_class: 'agy-empty-card',
            }));
            return section;
        }

        for (const item of vm.sortedAccounts) {
            const {surfaceLabel, weeklyLabel, fiveHourLabel} = formatAccountResets(item, now);
            const isBusy = this._switchingEmail === item.email;

            const row = new St.BoxLayout({
                style_class: `agy-account-row ${item.isActive ? 'agy-account-row-active' : ''}`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const leftCol = new St.BoxLayout({vertical: true, x_expand: true});

            const nameRow = new St.BoxLayout({
                style_class: 'agy-account-name-row',
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameRow.add_child(new St.Label({
                text: shortEmail(item.email),
                style_class: 'agy-account-name',
            }));
            if (surfaceLabel) {
                nameRow.add_child(new St.Label({
                    text: surfaceLabel.toUpperCase(),
                    style_class: 'agy-surface-badge',
                }));
            }
            leftCol.add_child(nameRow);

            const miniGrid = new St.BoxLayout({style_class: 'agy-mini-grid', x_expand: true});

            // Weekly mini column
            const wCol = new St.BoxLayout({vertical: true, style_class: 'agy-mini-col', x_expand: true});
            const wTop = new St.BoxLayout();
            wTop.add_child(new St.Label({text: 'W', style_class: 'agy-mini-label', x_expand: true}));
            wTop.add_child(new St.Label({
                text: item.weeklyPct !== null ? `${item.weeklyPct.toFixed(0)}%` : 'N/A',
                style_class: `agy-mini-pct agy-tone-${toneForPct(item.weeklyPct)}`,
            }));
            wCol.add_child(wTop);
            wCol.add_child(this._buildProgressBar(item.weeklyPct, MINI_BAR_WIDTH, true));
            const wResetLbl = new St.Label({text: weeklyLabel, style_class: 'agy-mini-reset'});
            wCol.add_child(wResetLbl);

            // 5h mini column
            const fCol = new St.BoxLayout({vertical: true, style_class: 'agy-mini-col', x_expand: true});
            const fTop = new St.BoxLayout();
            fTop.add_child(new St.Label({text: '5h', style_class: 'agy-mini-label', x_expand: true}));
            fTop.add_child(new St.Label({
                text: item.fiveHourPct !== null ? `${item.fiveHourPct.toFixed(0)}%` : 'N/A',
                style_class: `agy-mini-pct agy-tone-${toneForPct(item.fiveHourPct)}`,
            }));
            fCol.add_child(fTop);
            fCol.add_child(this._buildProgressBar(item.fiveHourPct, MINI_BAR_WIDTH, true));
            const fResetLbl = new St.Label({text: fiveHourLabel, style_class: 'agy-mini-reset'});
            fCol.add_child(fResetLbl);

            this._countdownUpdaters.push(tickNow => {
                const updated = formatAccountResets(item, tickNow);
                wResetLbl.set_text(updated.weeklyLabel);
                fResetLbl.set_text(updated.fiveHourLabel);
            });

            miniGrid.add_child(wCol);
            miniGrid.add_child(fCol);
            leftCol.add_child(miniGrid);
            row.add_child(leftCol);

            if (item.isDesktop && item.isIde) {
                row.add_child(new St.Label({
                    text: 'Active',
                    style_class: 'agy-active-pill',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            } else {
                const email = item.email;
                const swBtn = new St.Button({
                    label: isBusy ? '...' : 'Switch',
                    style_class: 'agy-switch-btn',
                    can_focus: true,
                    reactive: !this._switchingEmail,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                swBtn.connect('clicked', () => this._handleSwitch(email));
                row.add_child(swBtn);
            }

            section.add_child(row);
        }

        return section;
    }

    _buildTogglesRow(vm) {
        const row = new St.BoxLayout({style_class: 'agy-toggles-row', x_expand: true});

        const shieldTextParts = [];
        if (vm.geoFlag)
            shieldTextParts.push(vm.geoFlag);
        if (vm.countryCode)
            shieldTextParts.push(`${vm.countryCode} ·`);
        shieldTextParts.push(vm.isShieldOn ? 'ON' : 'OFF');

        const shieldInner = new St.BoxLayout({
            style_class: 'agy-toggle-btn-inner',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        shieldInner.add_child(new St.Icon({icon_name: 'security-high-symbolic', icon_size: 12}));
        shieldInner.add_child(new St.Label({text: shieldTextParts.join(' ')}));

        const shieldClass = vm.isRestricted
            ? 'agy-toggle-btn agy-toggle-restricted'
            : vm.isShieldOn
            ? 'agy-toggle-btn agy-toggle-shield-on'
            : 'agy-toggle-btn';

        const shieldBtn = new St.Button({
            style_class: shieldClass,
            x_expand: true,
            can_focus: true,
            reactive: !this._togglingShield && Boolean(this._data),
            child: shieldInner,
        });
        shieldBtn.connect('clicked', () => this._handleToggleShield());

        const balInner = new St.BoxLayout({
            style_class: 'agy-toggle-btn-inner',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        balInner.add_child(new St.Icon({icon_name: 'preferences-system-symbolic', icon_size: 12}));
        balInner.add_child(new St.Label({text: vm.isBalancerOn ? vm.balancerStrat : 'BAL: OFF'}));

        const balBtn = new St.Button({
            style_class: vm.isBalancerOn
                ? 'agy-toggle-btn agy-toggle-balancer-on'
                : 'agy-toggle-btn',
            x_expand: true,
            can_focus: true,
            reactive: !this._togglingBalancer && Boolean(this._data),
            child: balInner,
        });
        balBtn.connect('clicked', () => this._handleToggleBalancer());

        row.add_child(shieldBtn);
        row.add_child(balBtn);
        return row;
    }

    destroy() {
        this._destroyed = true;
        this._stopTicker();
        if (this._pollTimerId) {
            GLib.source_remove(this._pollTimerId);
            this._pollTimerId = 0;
        }
        if (this._statusTimerId) {
            GLib.source_remove(this._statusTimerId);
            this._statusTimerId = 0;
        }
        if (this._openChangedId) {
            this.menu.disconnect(this._openChangedId);
            this._openChangedId = 0;
        }
        if (this._panelGaugeId) {
            this._panelGauge.disconnect(this._panelGaugeId);
            this._panelGaugeId = 0;
        }
        if (this._contextMenu) {
            this._contextMenu.destroy();
            this._contextMenu = null;
        }
        if (this._api) {
            this._api.destroy();
            this._api = null;
        }
        super.destroy();
    }
});

export default class AntigravityTelemetryExtension extends Extension {
    enable() {
        this._indicator = new AntigravityIndicator(this.path);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}
