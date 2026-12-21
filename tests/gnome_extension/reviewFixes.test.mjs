import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const EXT_DIR = 'gnome-extension/antigravity-telemetry@antigravity.local';
const extensionSrc = fs.readFileSync(`${EXT_DIR}/extension.js`, 'utf8');
const apiClientSrc = fs.readFileSync(`${EXT_DIR}/apiClient.js`, 'utf8');
const installSrc = fs.readFileSync('install.sh', 'utf8');

test('Critical #1: disables PanelMenu.Button._clickGesture in _init for GNOME Shell 50', () => {
    const initMatch = extensionSrc.match(/_init\([^)]*\)\s*\{([\s\S]*?)this\._destroyed = false;/);
    assert.ok(initMatch, '_init block should exist');
    assert.match(
        initMatch[1],
        /this\._clickGesture\?\.set_enabled\(false\);/,
        'must disable _clickGesture after super._init() so vfunc_event owns left/right/middle clicks'
    );
});

test('Important #2: guards destroyed state at top of _flashStatus/_render and after every action await', () => {
    assert.match(extensionSrc, /_flashStatus\(kind, text\)\s*\{\s*if \(this\._destroyed\)\s*return;/);
    assert.match(extensionSrc, /_render\(\)\s*\{\s*if \(this\._destroyed\)\s*return;/);

    for (const methodName of [
        '_handleSwitch',
        '_handleSyncSurfaces',
        '_handleToggleShield',
        '_handleToggleBalancer',
    ]) {
        const re = new RegExp(`async ${methodName}\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n    \\}`, 'm');
        const match = extensionSrc.match(re);
        assert.ok(match, `${methodName} method should exist`);
        assert.match(
            match[1],
            /await this\._api\.\w+\([^)]*\);\s*if \(this\._destroyed\)\s*return;/,
            `${methodName} must check this._destroyed immediately after await this._api.*`
        );
    }
});

test('Important #3: _closeSseStream cancels cancellable before async stream close', () => {
    const match = apiClientSrc.match(/_closeSseStream\(\)\s*\{([\s\S]*?)\n    \}/);
    assert.ok(match, '_closeSseStream method should exist');
    const body = match[1];
    assert.equal(body.includes('.close(null)'), false, 'must not call synchronous close(null) on compositor thread');
    const cancelIdx = body.indexOf('this._sseCancellable.cancel()');
    const closeIdx = body.indexOf('.close_async(');
    assert.ok(cancelIdx !== -1, 'must cancel _sseCancellable');
    assert.ok(closeIdx !== -1, 'must call close_async');
    assert.ok(cancelIdx < closeIdx, 'must cancel _sseCancellable before closing stream');
});

test('Important #4: install.sh prints Wayland reload notice on reinstall when XDG_SESSION_TYPE=wayland', () => {
    const blockMatch = installSrc.match(/if command -v gnome-shell[\s\S]*?\n    fi\n\n    if \[ -d "\$GNOME_EXT_DIR" \]/);
    assert.ok(blockMatch, 'GNOME extension install block should exist');
    const block = blockMatch[0];
    const preEnabledPos = block.indexOf('Pre-enabled GNOME Shell extension');
    assert.ok(preEnabledPos !== -1, 'expected elif branch pre-enabled message');
    const elifClosePos = block.indexOf('\n        fi\n', preEnabledPos);
    const noticePos = block.indexOf('XDG_SESSION_TYPE');
    assert.ok(elifClosePos !== -1 && noticePos !== -1, 'must check XDG_SESSION_TYPE for wayland notice');
    assert.ok(noticePos > elifClosePos, 'wayland notice must be outside the gnome-extensions info if/elif block');
});

test('GNOME 50: vfunc_event returns Clutter.EVENT_PROPAGATE instead of calling super.vfunc_event', () => {
    assert.equal(
        extensionSrc.includes('super.vfunc_event'),
        false,
        'StWidget does not implement vfunc_event on GNOME Shell 50'
    );
    assert.match(extensionSrc, /vfunc_event\(event\)[\s\S]*?return Clutter\.EVENT_PROPAGATE;/);
});
