//! System tray icon rendering and on-disk PNG cache helpers.

use image::{ImageBuffer, ImageError, Rgba};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Raw ARGB32 icon bitmap rendered for the system tray.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayIconBitmap {
    /// Width of the bitmap in pixels.
    pub width: i32,
    /// Height of the bitmap in pixels.
    pub height: i32,
    /// ARGB32 pixel bytes (`4 * width * height`).
    pub data: Vec<u8>,
}

#[cfg(target_os = "linux")]
impl From<&TrayIconBitmap> for ksni::Icon {
    fn from(bitmap: &TrayIconBitmap) -> Self {
        Self {
            width: bitmap.width,
            height: bitmap.height,
            data: bitmap.data.clone(),
        }
    }
}

/// Pixel width and height of rendered StatusNotifierItem and menu bar tray icons.
const ICON_SIZE: u32 = 64;

/// Quota status rendered by the tray icon and tooltip title.
#[must_use]
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum QuotaIndicator {
    /// Quota is available at the given remaining percentage (`0.0..=100.0`).
    Available(f64),
    /// Quota is exhausted (`0.0%` or no active session).
    Exhausted,
}

impl QuotaIndicator {
    /// Converts a remaining percentage into a [`QuotaIndicator`].
    ///
    /// Non-finite or non-positive percentages map to [`QuotaIndicator::Exhausted`];
    /// positive values are clamped to `0.0..=100.0`.
    pub fn from_percent(pct: f64) -> Self {
        if pct <= 0.0 || !pct.is_finite() {
            Self::Exhausted
        } else {
            Self::Available(pct.clamp(0.0, 100.0))
        }
    }

    /// Returns the icon theme name corresponding to this indicator state.
    #[must_use]
    pub fn icon_name(self) -> String {
        match self {
            Self::Available(pct) => {
                let clamped = if pct.is_finite() {
                    pct.clamp(0.0, 100.0)
                } else {
                    0.0
                };
                format!("quota_{}", clamped.round() as i64)
            }
            Self::Exhausted => "quota_exhausted".to_string(),
        }
    }

    /// Returns the human-readable tray title string for this indicator state.
    #[must_use]
    pub fn title_text(self) -> String {
        match self {
            Self::Available(pct) => format!("Antigravity: {pct:.1}%"),
            Self::Exhausted => "Antigravity: Quota Exhausted".to_string(),
        }
    }

    /// Returns a compact rounded percentage string suitable for the macOS menu bar title.
    #[must_use]
    pub fn menu_bar_title(self) -> String {
        match self {
            Self::Available(pct) if pct.is_finite() => {
                format!("{}%", pct.clamp(0.0, 100.0).round() as u32)
            }
            Self::Available(_) | Self::Exhausted => "0%".to_string(),
        }
    }

    /// Returns a compact menu bar title showing both weekly remaining and optional 5-hour limit.
    #[must_use]
    pub fn menu_bar_title_with_five_hour(self, five_hour_pct: Option<f64>) -> String {
        let weekly = self.menu_bar_title();
        match five_hour_pct {
            Some(pct) if pct.is_finite() => {
                let fh = pct.clamp(0.0, 100.0).round() as u32;
                format!("{weekly} · 5h {fh}%")
            }
            _ => weekly,
        }
    }

    /// Returns `true` when this indicator represents an exhausted quota.
    #[must_use]
    pub const fn is_exhausted(self) -> bool {
        matches!(self, Self::Exhausted)
    }
}

/// Returns the default directory used to cache rendered tray icon PNGs.
#[must_use]
pub fn default_icon_cache_dir() -> PathBuf {
    dirs::config_dir().map_or_else(
        || {
            PathBuf::from(".config")
                .join("antigravity-token-tracker")
                .join("icons")
        },
        |c| c.join("antigravity-token-tracker").join("icons"),
    )
}

fn point_in_polygon(x: f32, y: f32, poly: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let n = poly.len();
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = poly[i];
        let (xj, yj) = poly[j];
        let intersect = ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Renders an in-memory ARGB32 tray [`TrayIconBitmap`] and icon theme name without performing any disk I/O.
#[must_use]
pub fn render_tray_icon(indicator: QuotaIndicator) -> (TrayIconBitmap, String) {
    let width = ICON_SIZE as usize;
    let height = ICON_SIZE as usize;
    let center_x = 32.0_f32;
    let center_y = 32.0_f32;
    let inner_r = 21.0_f32;
    let outer_r = 29.0_f32;
    let badge_r = 21.5_f32;

    let (pct, is_exhausted) = match indicator {
        QuotaIndicator::Available(p) if p.is_finite() => (p.clamp(0.0, 100.0), false),
        QuotaIndicator::Available(_) | QuotaIndicator::Exhausted => (0.0, true),
    };

    // Obsidian Telemetry semantic palette
    let (r, g, b) = if is_exhausted || pct <= 10.0 {
        (251.0_f32, 113.0_f32, 133.0_f32) // Rose #fb7185
    } else if pct <= 25.0 {
        (245.0, 158.0, 11.0) // Amber #f59e0b
    } else if pct <= 50.0 {
        (56.0, 189.0, 248.0) // Sky #38bdf8
    } else {
        (52.0, 211.0, 153.0) // Emerald #34d399
    };

    let fraction = if is_exhausted {
        0.0
    } else {
        (pct / 100.0).clamp(0.0, 1.0) as f32
    };

    // Antigravity Delta emblem matching assets/logo.svg on the 64×64 canvas
    let delta_pts = [
        (32.0_f32, 18.0_f32),
        (44.0, 41.0),
        (37.6, 41.0),
        (32.0, 29.8),
        (26.4, 41.0),
        (20.0, 41.0),
    ];

    // Core dot centered under the delta arch
    let core_cx = 32.0_f32;
    let core_cy = 40.8_f32;
    let core_r = 2.6_f32;

    // Dark Obsidian inner disk keeps the emblem sharp on both light and dark menu bars
    let badge_r_color = 11.0_f32;
    let badge_g_color = 16.0_f32;
    let badge_b_color = 27.0_f32;
    let badge_a = 0.94_f32;

    // Track color: rgba(148, 163, 184, 0.35)
    let track_r = 148.0_f32;
    let track_g = 163.0_f32;
    let track_b = 184.0_f32;
    let track_a = 0.42_f32;

    // 2×2 supersampled anti-aliasing offsets inside each pixel cell
    let offsets = [
        (0.25_f32, 0.25_f32),
        (0.75, 0.25),
        (0.25, 0.75),
        (0.75, 0.75),
    ];
    let mut argb_data = Vec::with_capacity(width * height * 4);

    for y in 0..height {
        for x in 0..width {
            let mut sum_a = 0.0_f32;
            let mut sum_pr = 0.0_f32;
            let mut sum_pg = 0.0_f32;
            let mut sum_pb = 0.0_f32;

            for &(ox, oy) in &offsets {
                let px = x as f32 + ox;
                let py = y as f32 + oy;
                let dx = px - center_x;
                let dy = py - center_y;
                let dist = (dx * dx + dy * dy).sqrt();
                let core_dist = ((px - core_cx).powi(2) + (py - core_cy).powi(2)).sqrt();

                let (sr, sg, sb, sa) = if core_dist <= core_r {
                    (r, g, b, 1.0_f32)
                } else if point_in_polygon(px, py, &delta_pts) {
                    (248.0_f32, 250.0_f32, 252.0_f32, 1.0_f32)
                } else if (inner_r..=outer_r).contains(&dist) {
                    let theta = dy.atan2(dx);
                    let deg = (theta.to_degrees() + 90.0).rem_euclid(360.0);
                    if deg <= fraction * 360.0 && fraction > 0.0 {
                        (r, g, b, 1.0_f32)
                    } else {
                        (track_r, track_g, track_b, track_a)
                    }
                } else if dist < badge_r {
                    (badge_r_color, badge_g_color, badge_b_color, badge_a)
                } else {
                    (0.0_f32, 0.0_f32, 0.0_f32, 0.0_f32)
                };

                sum_a += sa;
                sum_pr += sr * sa;
                sum_pg += sg * sa;
                sum_pb += sb * sa;
            }

            let avg_a = (sum_a / 4.0).clamp(0.0, 1.0);
            let (pixel_a, pixel_r, pixel_g, pixel_b) = if sum_a > 0.0 {
                (
                    (avg_a * 255.0).round() as u8,
                    (sum_pr / sum_a).round().clamp(0.0, 255.0) as u8,
                    (sum_pg / sum_a).round().clamp(0.0, 255.0) as u8,
                    (sum_pb / sum_a).round().clamp(0.0, 255.0) as u8,
                )
            } else {
                (0, 0, 0, 0)
            };

            // ksni expects ARGB32 byte order.
            argb_data.push(pixel_a);
            argb_data.push(pixel_r);
            argb_data.push(pixel_g);
            argb_data.push(pixel_b);
        }
    }

    let icon = TrayIconBitmap {
        width: ICON_SIZE as i32,
        height: ICON_SIZE as i32,
        data: argb_data,
    };

    (icon, indicator.icon_name())
}

/// Ensures a PNG icon file exists in `cache_dir` for `indicator`, writing it only on cache miss.
///
/// # Errors
///
/// Returns an [`io::Error`] if `cache_dir` cannot be created or the PNG cannot be encoded/written.
pub fn ensure_cached_icon_png(indicator: QuotaIndicator, cache_dir: &Path) -> io::Result<PathBuf> {
    let png_path = cache_dir.join(format!("{}.png", indicator.icon_name()));
    if png_path.is_file() {
        return Ok(png_path);
    }

    fs::create_dir_all(cache_dir)?;
    let (icon, _) = render_tray_icon(indicator);
    let mut img_buf = ImageBuffer::new(ICON_SIZE, ICON_SIZE);
    for (idx, chunk) in icon.data.chunks_exact(4).enumerate() {
        let x = (idx as u32) % ICON_SIZE;
        let y = (idx as u32) / ICON_SIZE;
        img_buf.put_pixel(x, y, Rgba([chunk[1], chunk[2], chunk[3], chunk[0]]));
    }

    img_buf.save(&png_path).map_err(|err| match err {
        ImageError::IoError(io_err) => io_err,
        other => io::Error::other(other),
    })?;

    Ok(png_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_quota_indicator_variants_and_formatting() {
        let ok = QuotaIndicator::from_percent(85.4);
        assert_eq!(ok, QuotaIndicator::Available(85.4));
        assert_eq!(ok.icon_name(), "quota_85");
        assert_eq!(ok.title_text(), "Antigravity: 85.4%");
        assert_eq!(ok.menu_bar_title(), "85%");
        assert!(!ok.is_exhausted());

        let round_up = QuotaIndicator::from_percent(85.6);
        assert_eq!(round_up.menu_bar_title(), "86%");

        let zero = QuotaIndicator::from_percent(0.0);
        assert_eq!(zero, QuotaIndicator::Exhausted);
        assert_eq!(zero.icon_name(), "quota_exhausted");
        assert_eq!(zero.title_text(), "Antigravity: Quota Exhausted");
        assert_eq!(zero.menu_bar_title(), "0%");
        assert!(zero.is_exhausted());

        let neg = QuotaIndicator::from_percent(-5.0);
        assert_eq!(neg, QuotaIndicator::Exhausted);
        assert_eq!(neg.menu_bar_title(), "0%");

        let nan = QuotaIndicator::from_percent(f64::NAN);
        assert_eq!(nan, QuotaIndicator::Exhausted);
        assert_eq!(nan.menu_bar_title(), "0%");
        let over = QuotaIndicator::from_percent(150.0);
        assert_eq!(over, QuotaIndicator::Available(100.0));
        assert_eq!(over.menu_bar_title(), "100%");

        assert_eq!(
            QuotaIndicator::from_percent(76.1).menu_bar_title_with_five_hour(Some(25.9)),
            "76% · 5h 26%"
        );
        assert_eq!(
            QuotaIndicator::from_percent(76.1).menu_bar_title_with_five_hour(None),
            "76%"
        );
        assert_eq!(
            QuotaIndicator::from_percent(76.1).menu_bar_title_with_five_hour(Some(f64::NAN)),
            "76%"
        );
        assert_eq!(
            QuotaIndicator::from_percent(76.1).menu_bar_title_with_five_hour(Some(-3.0)),
            "76% · 5h 0%"
        );
        assert_eq!(
            QuotaIndicator::from_percent(76.1).menu_bar_title_with_five_hour(Some(140.0)),
            "76% · 5h 100%"
        );
    }

    #[test]
    fn test_render_tray_icon_is_pure_and_cache_skips_existing_png() {
        let (icon, name) = render_tray_icon(QuotaIndicator::Available(72.0));
        assert_eq!(icon.width, 64);
        assert_eq!(icon.height, 64);
        assert_eq!(icon.data.len(), 64 * 64 * 4);
        assert_eq!(name, "quota_72");

        // Verify dark backing disk inside ring provides contrast on light menu bars.
        let inner_idx = (32 * 64 + 16) * 4;
        assert!(
            icon.data[inner_idx] > 200 && icon.data[inner_idx + 1] < 30,
            "expected opaque dark inner backing disk"
        );
        // Verify semantic emerald core dot under the delta arch.
        let core_idx = (41 * 64 + 32) * 4;
        assert_eq!(&icon.data[core_idx..core_idx + 4], &[255, 52, 211, 153]);

        let dir = tempdir().unwrap();
        let path = ensure_cached_icon_png(QuotaIndicator::Available(72.0), dir.path()).unwrap();
        assert!(path.is_file());
        let first_mtime = fs::metadata(&path).unwrap().modified().unwrap();

        std::thread::sleep(std::time::Duration::from_millis(20));
        let path2 = ensure_cached_icon_png(QuotaIndicator::Available(72.0), dir.path()).unwrap();
        let second_mtime = fs::metadata(&path2).unwrap().modified().unwrap();
        assert_eq!(
            first_mtime, second_mtime,
            "existing cached PNG must not be rewritten"
        );
    }

    #[test]
    fn test_default_icon_cache_dir_uses_config_dir() {
        let dir = default_icon_cache_dir();
        assert!(dir.ends_with("antigravity-token-tracker/icons"));
    }
}
