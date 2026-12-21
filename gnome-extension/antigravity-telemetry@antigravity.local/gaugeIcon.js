import {clampPct, toneForPct, hexForTone} from './telemetryLogic.js';

function hexToRgbUnit(hex) {
    const clean = hex.replace('#', '');
    const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
    const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
    const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
}

const DELTA_POINTS = [
    [32.0, 18.0],
    [44.0, 41.0],
    [37.6, 41.0],
    [32.0, 29.8],
    [26.4, 41.0],
    [20.0, 41.0],
];

/**
 * Draws the Antigravity circular quota gauge onto a Cairo context, matching
 * `src/tray/icon.rs:render_tray_icon` geometry on a normalized 64x64 grid.
 */
export function drawQuotaGauge(cr, width, height, pct, online = true) {
    if (!cr || width <= 0 || height <= 0)
        return;

    const clamped = online ? clampPct(pct) : null;
    const tone = clamped !== null ? toneForPct(clamped) : 'muted';
    const [r, g, b] = hexToRgbUnit(hexForTone(tone));
    const fraction = clamped !== null ? clamped / 100 : 0;

    const size = Math.min(width, height);
    const scale = size / 64.0;
    const offsetX = (width - size) / 2.0;
    const offsetY = (height - size) / 2.0;

    cr.save();
    cr.translate(offsetX, offsetY);
    cr.scale(scale, scale);

    // 1. Dark Obsidian inner backing disk
    cr.arc(32.0, 32.0, 21.5, 0, Math.PI * 2);
    cr.setSourceRGBA(11 / 255, 16 / 255, 27 / 255, 0.94);
    cr.fill();

    // 2. Track ring (inner_r=21, outer_r=29 => radius=25, width=8)
    cr.setLineWidth(8.0);
    cr.arc(32.0, 32.0, 25.0, 0, Math.PI * 2);
    cr.setSourceRGBA(148 / 255, 163 / 255, 184 / 255, 0.42);
    cr.stroke();

    // 3. Semantic progress arc clockwise from 12 o'clock
    if (fraction > 0) {
        const start = -Math.PI / 2;
        const end = start + Math.PI * 2 * fraction;
        cr.setLineWidth(8.0);
        cr.arc(32.0, 32.0, 25.0, start, end);
        cr.setSourceRGBA(r, g, b, 1.0);
        cr.stroke();
    }

    // 4. White Antigravity Delta emblem (#f8fafc)
    cr.moveTo(DELTA_POINTS[0][0], DELTA_POINTS[0][1]);
    for (let i = 1; i < DELTA_POINTS.length; i++)
        cr.lineTo(DELTA_POINTS[i][0], DELTA_POINTS[i][1]);
    cr.closePath();
    cr.setSourceRGBA(248 / 255, 250 / 255, 252 / 255, 1.0);
    cr.fill();

    // 5. Semantic core dot under the delta arch
    cr.arc(32.0, 40.8, 2.6, 0, Math.PI * 2);
    cr.setSourceRGBA(r, g, b, 1.0);
    cr.fill();

    cr.restore();
}
