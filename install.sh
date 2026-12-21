#!/usr/bin/env bash
set -e

# ⚡ Antigravity Token Tracker Installer (Rust Native)
echo "====================================================="
echo "  ⚡ Installing Antigravity Token & Quota Tracker"
echo "====================================================="

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$HOME/.local/bin"
TARGET_BIN="$BIN_DIR/agy-token"

# 1. Verify Cargo / Rust
if ! command -v cargo &>/dev/null; then
    echo "❌ Error: Rust & Cargo are required to build the release binary."
    echo "   Please install Rust (curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh) and retry."
    exit 1
fi

echo "✓ Found Cargo $(cargo --version)"

# 2. Build optimized release binary
OS_NAME="$(uname -s)"
CARGO_FEATURES=()
if [ "$OS_NAME" = "Linux" ]; then
    if command -v pkg-config &>/dev/null && pkg-config --exists webkit2gtk-4.1; then
        echo "✓ Found webkit2gtk-4.1 — enabling Obsidian tray popover (linux-popover)"
        CARGO_FEATURES=(--features linux-popover)
    else
        echo "ℹ️  webkit2gtk-4.1 not detected — building standard ksni tray (install libwebkit2gtk-4.1-dev to enable the popover)"
    fi
fi

echo "🔨 Compiling standalone release binary..."
cargo build --release --manifest-path "$SCRIPT_DIR/Cargo.toml" "${CARGO_FEATURES[@]}"

# 3. Copy binary to ~/.local/bin
mkdir -p "$BIN_DIR"
cp -f "$SCRIPT_DIR/target/release/run_tracker" "$TARGET_BIN"
chmod +x "$TARGET_BIN"
echo "✓ Installed standalone executable: $TARGET_BIN"

# 4. Service and Background Autostart Configuration
if [ "$OS_NAME" = "Darwin" ]; then
    LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
    PLIST_PATH="$LAUNCH_AGENTS_DIR/com.antigravity.token-tracker.plist"
    LOG_DIR="$HOME/Library/Logs"
    mkdir -p "$LAUNCH_AGENTS_DIR" "$LOG_DIR"

    cat << EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.antigravity.token-tracker</string>
    <key>ProgramArguments</key>
    <array>
        <string>$TARGET_BIN</string>
        <string>tray</string>
        <string>--interval</string>
        <string>60</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$LOG_DIR/antigravity-token-tracker.log</string>
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/antigravity-token-tracker.log</string>
</dict>
</plist>
EOF

    launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
    echo "✓ Enabled and started macOS LaunchAgent: $PLIST_PATH"
else
    mkdir -p "$HOME/.config/systemd/user"
    GNOME_EXT_UUID="antigravity-telemetry@antigravity.local"
    GNOME_EXT_SRC="$SCRIPT_DIR/gnome-extension/$GNOME_EXT_UUID"
    GNOME_EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$GNOME_EXT_UUID"
    if command -v gnome-shell &>/dev/null && [ -d "$GNOME_EXT_SRC" ]; then
        mkdir -p "$HOME/.local/share/gnome-shell/extensions"
        rm -rf "$GNOME_EXT_DIR"
        cp -r "$GNOME_EXT_SRC" "$GNOME_EXT_DIR"
        echo "✓ Installed GNOME Shell Telemetry Popover extension: $GNOME_EXT_DIR"

        if command -v gnome-extensions &>/dev/null && gnome-extensions info "$GNOME_EXT_UUID" &>/dev/null; then
            gnome-extensions enable "$GNOME_EXT_UUID" 2>/dev/null || true
            echo "✓ Enabled GNOME Shell extension: $GNOME_EXT_UUID"
        elif command -v gsettings &>/dev/null && command -v python3 &>/dev/null; then
            python3 - "$GNOME_EXT_UUID" << 'PYEOF'
import ast, subprocess, sys
uuid = sys.argv[1]
raw = subprocess.check_output(['gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'], text=True).strip()
exts = [] if raw.startswith('@as') else ast.literal_eval(raw)
if uuid not in exts:
    exts.append(uuid)
    subprocess.check_call(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', str(exts)])
PYEOF
            echo "✓ Pre-enabled GNOME Shell extension: $GNOME_EXT_UUID"
        fi

        if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
            echo "ℹ️  Note: On Wayland, log out and log back in once so GNOME Shell loads the updated extension."
        fi
    fi

    if [ -d "$GNOME_EXT_DIR" ]; then
        SERVICE_DESC="Antigravity Account Token & Quota Lifecycle Web Backend (Rust Native)"
        SERVICE_EXEC="$TARGET_BIN web --port 8765"
        echo "✓ Using web backend to avoid duplicate AppIndicator tray icon"
    else
        SERVICE_DESC="Antigravity Account Token & Quota Lifecycle Tray Daemon (Rust Native)"
        SERVICE_EXEC="$TARGET_BIN tray --interval 60"
    fi
    cat << EOF > "$HOME/.config/systemd/user/antigravity-token-tracker.service"
[Unit]
Description=$SERVICE_DESC
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=$SERVICE_EXEC
Restart=on-failure
RestartSec=5
Environment=RUST_LOG=info

[Install]
WantedBy=graphical-session.target
EOF

    # Activate background service via systemd if available, else configure desktop autostart fallback
    TRAY_STARTED=false
    if command -v systemctl &>/dev/null && systemctl --user status &>/dev/null; then
        systemctl --user daemon-reload 2>/dev/null || true
        if systemctl --user enable --now antigravity-token-tracker.service 2>/dev/null; then
            systemctl --user restart antigravity-token-tracker.service 2>/dev/null || true
            rm -f "$HOME/.config/autostart/agy-token.desktop"
            echo "✓ Enabled and restarted systemd user service: antigravity-token-tracker.service"
            TRAY_STARTED=true
        fi
    fi

    if [ "$TRAY_STARTED" = false ]; then
        mkdir -p "$HOME/.config/autostart"
        cat << EOF > "$HOME/.config/autostart/agy-token.desktop"
[Desktop Entry]
Type=Application
Name=Antigravity Token Tracker
Comment=Top-Bar Tray Indicator and Quota Monitor
Exec=$TARGET_BIN tray
Icon=utilities-system-monitor
Terminal=false
Categories=Utility;System;
X-GNOME-Autostart-enabled=true
EOF
        chmod 644 "$HOME/.config/autostart/agy-token.desktop"
        echo "✓ Configured desktop autostart: $HOME/.config/autostart/agy-token.desktop"

        # Launch in background for current session
        nohup "$TARGET_BIN" tray >/dev/null 2>&1 &
        echo "✓ Started background tray indicator in current session (PID $!)"
    fi

    # 5. Desktop Environment & AppIndicator extension check
    if command -v gnome-shell &>/dev/null && command -v gnome-extensions &>/dev/null; then
        if ! gnome-extensions list --enabled 2>/dev/null | grep -qiE 'appindicator|tray'; then
            echo ""
            echo "⚠️  Note: GNOME Shell is running without an AppIndicator / StatusNotifier extension."
            echo "   GNOME requires an extension to display top-bar tray applets."
            echo "   To enable system tray icons, install and activate the extension:"
            echo "     • Ubuntu / Debian: sudo apt install gnome-shell-extension-appindicator"
            echo "     • Fedora:          sudo dnf install gnome-shell-extension-appindicator"
            echo "     • Arch Linux:      sudo pacman -S gnome-shell-extension-appindicator"
            echo "     Then run:          gnome-extensions enable ubuntu-appindicators@ubuntu.com"
            echo "                        (or: gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com)"
            echo ""
        fi
    fi
fi

# 6. Automatic PATH Configuration & System Integration
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
    export PATH="$BIN_DIR:$PATH"

    # Automatically add to ~/.bashrc if not already present
    if [ -f "$HOME/.bashrc" ] && ! grep -q 'PATH=.*\.local/bin' "$HOME/.bashrc"; then
        echo '' >> "$HOME/.bashrc"
        echo '# Added by Antigravity Token Tracker installer' >> "$HOME/.bashrc"
        echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
        echo "✓ Added $BIN_DIR to $HOME/.bashrc"
    fi

    # Automatically add to ~/.zshrc if exists and not already present
    if [ -f "$HOME/.zshrc" ] && ! grep -q 'PATH=.*\.local/bin' "$HOME/.zshrc"; then
        echo '' >> "$HOME/.zshrc"
        echo '# Added by Antigravity Token Tracker installer' >> "$HOME/.zshrc"
        echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.zshrc"
        echo "✓ Added $BIN_DIR to $HOME/.zshrc"
    fi

    # Automatically add to ~/.profile if exists and not already present
    if [ -f "$HOME/.profile" ] && ! grep -q 'PATH=.*\.local/bin' "$HOME/.profile"; then
        echo '' >> "$HOME/.profile"
        echo '# Added by Antigravity Token Tracker installer' >> "$HOME/.profile"
        echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.profile"
        echo "✓ Added $BIN_DIR to $HOME/.profile"
    fi
fi

# Try linking to /usr/local/bin for global access across all shells and scripts
if [ -w /usr/local/bin ]; then
    ln -sf "$TARGET_BIN" /usr/local/bin/agy-token 2>/dev/null && echo "✓ Linked to system PATH: /usr/local/bin/agy-token"
fi

# 7. Verification Smoke Test
echo ""
echo "🔍 Verifying installation..."
if ! "$TARGET_BIN" --help &>/dev/null; then
    echo "❌ Error: Installed binary failed execution test at $TARGET_BIN"
    exit 1
fi
echo "✓ Standalone binary verified: $TARGET_BIN runs successfully."

if command -v agy-token &>/dev/null; then
    echo "✓ Verified CLI command in PATH: $(which agy-token)"
else
    echo "⚠️  Note: $BIN_DIR has been added to your shell profile."
    echo "   To use 'agy-token' immediately in this current terminal window, run:"
    echo "     export PATH=\"\$HOME/.local/bin:\$PATH\""
    echo "   (or open a new terminal window)"
fi

echo ""
echo "✅ Installation complete!"
echo "Run 'agy-token status' or 'agy-token ip' to verify."
