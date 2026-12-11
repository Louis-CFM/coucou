// Island window: placement on the chosen display, the two window sizes
// (full panel / invisible wake strip), click-through and the cursor poll.
//
// There is no notch on a PC, so the island is a black shape drawn at the top
// centre of the main display inside a borderless, transparent, always-on-top
// window that never takes focus.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::platform::{self, cursor_physical, left_button_down};

/// Logical size of the full window — the largest island view, like the macOS panel.
pub const PANEL_W: f64 = 720.0;
pub const PANEL_H: f64 = 320.0;
/// Logical size of the invisible strip that wakes the island when it is hidden
/// and the closed island is set to show nothing.
pub const STRIP_W: f64 = 240.0;
pub const STRIP_H: f64 = 6.0;

pub const WINDOW_LABEL: &str = "island";

/// Settings → General → Position: the screen edge the island lives on, in its
/// middle. It opens away from that edge. On the left and right edges the
/// folded and compact island stand up along it (src/core/position.ts
/// standsUp). Same names as upstream #1183.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

impl Edge {
    /// Anything unknown is the top, where the island always was. Linux keeps
    /// the top: its layer surface is anchored there (platform/linux.rs).
    pub fn from_setting(value: &str) -> Self {
        if !cfg!(windows) {
            return Self::Top;
        }
        match value {
            "bottom" => Self::Bottom,
            "left" => Self::Left,
            "right" => Self::Right,
            _ => Self::Top,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Left => "left",
            Self::Right => "right",
        }
    }

    /// The left and right edges.
    pub fn is_side(self) -> bool {
        matches!(self, Self::Left | Self::Right)
    }

    /// The wake strip lies along the edge: across it on a side.
    pub fn strip(self) -> (f64, f64) {
        if self.is_side() { (STRIP_H, STRIP_W) } else { (STRIP_W, STRIP_H) }
    }
}

/// The edge picked in the settings.
pub fn edge(app: &AppHandle) -> Edge {
    app.try_state::<crate::Shared>()
        .map(|s| Edge::from_setting(&s.settings.lock().unwrap().island_position))
        .unwrap_or(Edge::Top)
}

/// Top-left corner of a window of `size` in the middle of `edge` of `area`
/// (x, y, width, height), all physical px.
fn edge_origin(edge: Edge, area: (i32, i32, i32, i32), size: (i32, i32)) -> (i32, i32) {
    let (x, y, w, h) = area;
    let centre_x = x + (w - size.0) / 2;
    let centre_y = y + (h - size.1) / 2;
    match edge {
        Edge::Top => (centre_x, y),
        Edge::Bottom => (centre_x, y + h - size.1),
        Edge::Left => (x, centre_y),
        Edge::Right => (x + w - size.0, centre_y),
    }
}

/// Around the window, how far the cursor is still worth telling the page
/// about (Mochi's eyes follow it), in logical px. Past it the page hears once
/// that the cursor left, then nothing until it comes back: a cursor working in
/// another app costs neither messages nor island frames.
const NEAR_ZONE: f64 = 420.0;
/// The poll's period while the cursor is far from the island, in ms.
const FAR_PERIOD_MS: u64 = 50;

/// Whether a cursor at window-logical (x, y) is near a window of `size`.
fn is_near(x: f64, y: f64, size: (f64, f64)) -> bool {
    x >= -NEAR_ZONE && x <= size.0 + NEAR_ZONE && y >= -NEAR_ZONE && y <= size.1 + NEAR_ZONE
}

/// Margin around the island that still counts as "on the island", in logical px.
/// Wider than the macOS 6 pt because a click must never be swallowed.
const HIT_MARGIN: f64 = 14.0;

#[derive(Serialize, Clone)]
pub struct CursorPayload {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Clone)]
pub struct ScreenInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

/// The island shape in window-logical coordinates, pushed by the front end.
/// The poll thread owns the click-through decision so it lands in the same 16 ms
/// tick as the cursor read — an IPC round trip here loses clicks.
#[derive(Clone, Copy, Default)]
pub struct IslandRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Wakes / parks the cursor poll thread so a hidden island costs literally nothing.
pub struct PollGate {
    active: Mutex<bool>,
    cv: Condvar,
    pub collapsed: AtomicBool,
    /// The window's logical size while collapsed: the closed island the page
    /// draws, or the wake strip.
    pub collapsed_size: Mutex<(f64, f64)>,
    pub rect: Mutex<IslandRect>,
    /// Mirrors the window flag so we only call into the OS when it changes.
    ignoring: AtomicBool,
}

impl PollGate {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(false),
            cv: Condvar::new(),
            collapsed: AtomicBool::new(true),
            collapsed_size: Mutex::new((STRIP_W, STRIP_H)),
            rect: Mutex::new(IslandRect::default()),
            ignoring: AtomicBool::new(false),
        }
    }

    pub fn set_rect(&self, rect: IslandRect) {
        *self.rect.lock().unwrap() = rect;
    }

    /// Forces the next poll tick to re-apply the flag (after a window resize).
    pub fn forget_ignore_state(&self) {
        self.ignoring.store(false, Ordering::Relaxed);
    }

    pub fn set_active(&self, on: bool) {
        let mut guard = self.active.lock().unwrap();
        *guard = on;
        self.cv.notify_all();
    }

    pub(crate) fn wait_until_active(&self) {
        let mut guard = self.active.lock().unwrap();
        while !*guard {
            guard = self.cv.wait(guard).unwrap();
        }
    }

    /// Waits until the gate opens or `timeout` passes; true when it is open.
    pub(crate) fn wait_active_for(&self, timeout: Duration) -> bool {
        let guard = self.active.lock().unwrap();
        if *guard {
            return true;
        }
        let (guard, _) = self.cv.wait_timeout(guard, timeout).unwrap();
        *guard
    }

    pub(crate) fn is_active(&self) -> bool {
        *self.active.lock().unwrap()
    }
}

pub fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

fn monitor_contains(m: &Monitor, x: f64, y: f64) -> bool {
    let p = m.position();
    let s = m.size();
    x >= p.x as f64
        && x < (p.x + s.width as i32) as f64
        && y >= p.y as f64
        && y < (p.y + s.height as i32) as f64
}

/// A display's logical origin, the key `at:<x>,<y>` preferences are matched on.
/// Names are no good for that: two monitors of the same model share one.
fn logical_origin(m: &Monitor) -> (i32, i32) {
    let scale = m.scale_factor();
    let p = m.position();
    ((p.x as f64 / scale).round() as i32, (p.y as f64 / scale).round() as i32)
}

/// One entry of the "Island lives on" list in Settings.
#[derive(Serialize, Clone)]
pub struct MonitorChoice {
    pub key: String,
    pub label: String,
}

pub fn monitor_choices(app: &AppHandle) -> Vec<MonitorChoice> {
    let Ok(monitors) = app.available_monitors() else { return Vec::new() };
    monitors
        .iter()
        .map(|m| {
            let d = describe(m);
            MonitorChoice {
                key: d.key(),
                label: crate::i18n::tf(
                    "{name} — {width}×{height} at {x},{y}",
                    &[
                        ("name", &d.name),
                        ("width", &d.w.to_string()),
                        ("height", &d.h.to_string()),
                        ("x", &d.x.to_string()),
                        ("y", &d.y.to_string()),
                    ],
                ),
            }
        })
        .collect()
}

/// What a display is remembered by: its logical origin, plus its name and
/// logical size, so it is still found after the layout is rearranged or the
/// resolution changes (the Mac keeps the display's UUID for the same reason;
/// Tauri has no stable ID).
#[derive(Debug, Clone, PartialEq)]
struct DisplayId {
    name: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl DisplayId {
    /// `at:<x>,<y>` stays first, so a preference saved before still matches.
    fn key(&self) -> String {
        format!("at:{},{}|{}|{}x{}", self.x, self.y, self.name.replace('|', " "), self.w, self.h)
    }
}

fn describe(m: &Monitor) -> DisplayId {
    let (x, y) = logical_origin(m);
    let scale = m.scale_factor();
    let s = m.size();
    DisplayId {
        name: m.name().cloned().unwrap_or_else(|| "Display".into()),
        x,
        y,
        w: (s.width as f64 / scale).round() as i32,
        h: (s.height as f64 / scale).round() as i32,
    }
}

/// Which display a saved `at:` preference points at, best match first: same
/// place and name; the same name and size elsewhere (layout rearranged); the
/// same name alone when unique (resolution changed); the same place. None
/// means unplugged, and the caller falls back to the primary display.
fn pick_display(pref: &str, displays: &[DisplayId]) -> Option<usize> {
    let rest = pref.strip_prefix("at:")?;
    let mut parts = rest.split('|');
    let (x, y) = parts.next()?.split_once(',')?;
    let (x, y) = (x.trim().parse::<i32>().ok()?, y.trim().parse::<i32>().ok()?);
    let name = parts.next();
    let size = parts.next().and_then(|s| {
        let (w, h) = s.split_once('x')?;
        Some((w.parse::<i32>().ok()?, h.parse::<i32>().ok()?))
    });
    let at = |d: &DisplayId| d.x == x && d.y == y;
    if let Some(name) = name {
        if let Some(i) = displays.iter().position(|d| at(d) && d.name == name) {
            return Some(i);
        }
        if let Some((w, h)) = size {
            if let Some(i) = displays.iter().position(|d| d.name == name && d.w == w && d.h == h) {
                return Some(i);
            }
        }
        let mut same_name = displays.iter().enumerate().filter(|(_, d)| d.name == name);
        if let (Some((i, _)), None) = (same_name.next(), same_name.next()) {
            return Some(i);
        }
    }
    displays.iter().position(at)
}

/// The display the island lives on: a chosen one, the primary one, or the one
/// under the cursor.
fn target_monitor(app: &AppHandle, pref: &str) -> Option<Monitor> {
    let monitors = app.available_monitors().ok()?;
    let ids: Vec<DisplayId> = monitors.iter().map(describe).collect();
    if let Some(i) = pick_display(pref, &ids) {
        return Some(monitors[i].clone());
    }
    if pref == "cursor" {
        if let Some((cx, cy)) = cursor_physical() {
            if let Some(m) = monitors.iter().find(|m| monitor_contains(m, cx, cy)) {
                return Some(m.clone());
            }
        }
    }
    app.primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.into_iter().next())
}

#[cfg(test)]
mod display_tests {
    use super::*;

    fn d(name: &str, x: i32, y: i32, w: i32, h: i32) -> DisplayId {
        DisplayId { name: name.into(), x, y, w, h }
    }

    #[test]
    fn a_display_is_found_again_after_changes() {
        let dell = d("DELL U2720Q", 1920, 0, 2560, 1440);
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let key = dell.key();
        assert_eq!(pick_display(&key, &[lap.clone(), dell.clone()]), Some(1));
        // Rearranged: the Dell moved to the left of the laptop.
        let moved = [d("eDP-1", 2560, 0, 1920, 1200), d("DELL U2720Q", 0, 0, 2560, 1440)];
        assert_eq!(pick_display(&key, &moved), Some(1));
        // Resolution changed, still the only Dell.
        let rescaled = [lap.clone(), d("DELL U2720Q", 1920, 0, 1920, 1080)];
        assert_eq!(pick_display(&key, &rescaled), Some(1));
        // Unplugged: nothing, so the caller falls back to the primary display.
        assert_eq!(pick_display(&key, &[lap.clone()]), None);
    }

    #[test]
    fn two_identical_monitors_are_told_apart_by_place() {
        let a = d("LG 27UL500", 0, 0, 1920, 1080);
        let b = d("LG 27UL500", 1920, 0, 1920, 1080);
        assert_eq!(pick_display(&b.key(), &[a.clone(), b.clone()]), Some(1));
        assert_eq!(pick_display(&a.key(), &[a, b]), Some(0));
    }

    #[test]
    fn preferences_saved_before_still_match() {
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let ext = d("HDMI-1", 1920, 0, 1920, 1080);
        assert_eq!(pick_display("at:1920,0", &[lap.clone(), ext.clone()]), Some(1));
        assert_eq!(pick_display("primary", &[lap, ext]), None);
        assert_eq!(pick_display("at:nonsense", &[]), None);
    }
}

/// Calculates the zoom correction factor so that 1 CSS pixel equals 1 window logical pixel.
/// If WebView2's devicePixelRatio differs from the window's scale factor (e.g. system text
/// scaling or multi-monitor DPI mismatch), adjusting the webview zoom ensures the island
/// canvas (PANEL_W / EXPANDED_W) fits within the window without clipping.
pub fn calculate_zoom_correction(current_zoom: f64, scale: f64, dpr: f64) -> Option<f64> {
    if dpr <= 0.0 || !dpr.is_finite() || scale <= 0.0 || !scale.is_finite() {
        return None;
    }
    if (dpr - scale).abs() / scale < 0.02 {
        return None;
    }
    let new_zoom = (current_zoom * (scale / dpr)).clamp(0.25, 4.0);
    Some(new_zoom)
}

#[cfg(test)]
mod zoom_tests {
    use super::*;

    #[test]
    fn zoom_correction_is_none_when_dpr_matches_window_scale() {
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.25, 1.25), None);
        // Within 2% threshold
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.01), None);
    }

    #[test]
    fn zoom_correction_adjusts_for_dpi_mismatch() {
        // Issue #346: 100% scale display (scale 1.0) but WebView2 dpr = 1.25
        let zoom = calculate_zoom_correction(1.0, 1.0, 1.25);
        assert_eq!(zoom, Some(0.8));

        // 125% display with 125% text scale (dpr 1.5625 vs scale 1.25)
        let zoom = calculate_zoom_correction(1.0, 1.25, 1.5625);
        assert_eq!(zoom, Some(0.8));

        // 150% display with 100% webview dpr
        let zoom = calculate_zoom_correction(1.0, 1.5, 1.0);
        assert_eq!(zoom, Some(1.5));
    }

    #[test]
    fn only_a_cursor_near_the_island_is_followed() {
        let size = (PANEL_W, PANEL_H);
        assert!(is_near(360.0, 10.0, size));
        assert!(is_near(-400.0, PANEL_H + 400.0, size));
        assert!(!is_near(-500.0, 10.0, size));
        assert!(!is_near(360.0, PANEL_H + 900.0, size));
    }

    #[test]
    fn a_closed_island_stays_inside_the_panel() {
        assert_eq!(clamp_collapsed((160.0, 26.0)), (160.0, 26.0));
        assert_eq!(clamp_collapsed((5000.0, 900.0)), (PANEL_W, PANEL_H));
        assert_eq!(clamp_collapsed((0.0, -3.0)), (1.0, 1.0));
        assert_eq!(clamp_collapsed((f64::NAN, 26.0)), (PANEL_W, 26.0));
    }

    #[test]
    fn zoom_correction_handles_invalid_inputs() {
        assert_eq!(calculate_zoom_correction(1.0, 0.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.0, -1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, f64::NAN, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.0, f64::INFINITY), None);
    }

    #[test]
    fn a_taskbar_moves_the_island_in_and_nothing_else_does() {
        // Taskbar on another edge (or none): the work area starts at the display's.
        assert_eq!(inset_from(0, 0), 0);
        // A 48 px taskbar at the top of a display placed at y = -1080.
        assert_eq!(inset_from(-1080, -1032), 48);
        // Nonsense from the system never pushes the island off the display.
        assert_eq!(inset_from(0, -20), 0);
        assert_eq!(inset_from(0, 900), 0);
    }

    #[test]
    fn the_free_area_leaves_out_a_taskbar_on_any_edge() {
        // 1920×1080 at (0, 0), no taskbar (or an auto-hidden one).
        assert_eq!(free_area_from((0, 0, 1920, 1080), (0, 0, 1920, 1080)), (0, 0, 1920, 1080));
        // A 48 px taskbar at the bottom.
        assert_eq!(free_area_from((0, 0, 1920, 1080), (0, 0, 1920, 1032)), (0, 0, 1920, 1032));
        // At the top, on a display placed at y = -1080.
        assert_eq!(free_area_from((0, -1080, 1920, 1080), (0, -1032, 1920, 1032)), (0, -1032, 1920, 1032));
        // On the left: the island stays centred on what is left.
        assert_eq!(free_area_from((0, 0, 1920, 1080), (64, 0, 1856, 1080)), (64, 0, 1856, 1080));
        // A work area from another display is nonsense: the whole display.
        assert_eq!(free_area_from((0, 0, 1920, 1080), (1920, 0, 1920, 1080)), (0, 0, 1920, 1080));
    }

    #[test]
    fn the_island_sits_in_the_middle_of_its_edge() {
        // Above a 48 px bottom taskbar on a 1080p display at y = -1080.
        let area = (100, -1080, 1920, 1032);
        assert_eq!(edge_origin(Edge::Top, area, (720, 320)), (700, -1080));
        assert_eq!(edge_origin(Edge::Bottom, area, (720, 320)), (700, -368));
        // Folded to the 6 px wake strip, it still touches the taskbar.
        assert_eq!(edge_origin(Edge::Bottom, area, (240, 6)), (940, -54));
        // On a side, against it and in the middle of its height.
        assert_eq!(edge_origin(Edge::Left, area, (720, 320)), (100, -724));
        assert_eq!(edge_origin(Edge::Right, area, (720, 320)), (1300, -724));
        assert_eq!(edge_origin(Edge::Right, area, (6, 240)), (2014, -684));
    }

    #[test]
    fn the_glide_eases_in_and_out_and_ends_where_it_should() {
        assert_eq!(ease_in_out_cubic(0.0), 0.0);
        assert_eq!(ease_in_out_cubic(0.5), 0.5);
        assert_eq!(ease_in_out_cubic(1.0), 1.0);
        assert!(ease_in_out_cubic(0.1) < 0.1 && ease_in_out_cubic(0.9) > 0.9);
        assert_eq!(ease_in_out_cubic(2.0), 1.0);
    }

    #[test]
    fn an_unknown_position_is_the_top() {
        assert_eq!(Edge::from_setting("top"), Edge::Top);
        assert_eq!(Edge::from_setting("middle"), Edge::Top);
        assert_eq!(Edge::from_setting(""), Edge::Top);
        for (name, edge) in [("bottom", Edge::Bottom), ("left", Edge::Left), ("right", Edge::Right)] {
            let want = if cfg!(windows) { edge } else { Edge::Top };
            assert_eq!(Edge::from_setting(name), want, "{name}");
            assert_eq!(edge.name(), name);
        }
    }

    #[test]
    fn the_folded_island_wakes_from_the_side_it_faces() {
        // A 240×6 strip at the top: the slack is under it, toward the screen.
        assert!(!on_folded_window(Edge::Top, 10.0, -1.0, (240.0, 6.0)));
        assert!(on_folded_window(Edge::Top, 10.0, 0.0, (240.0, 6.0)));
        assert!(on_folded_window(Edge::Top, 10.0, 7.0, (240.0, 6.0)));
        assert!(!on_folded_window(Edge::Top, 10.0, 9.0, (240.0, 6.0)));
        // At the bottom the slack is above the strip, toward the screen.
        assert!(on_folded_window(Edge::Bottom, 10.0, -1.0, (240.0, 6.0)));
        assert!(!on_folded_window(Edge::Bottom, 10.0, -3.0, (240.0, 6.0)));
        assert!(!on_folded_window(Edge::Bottom, 10.0, 7.0, (240.0, 6.0)));
        assert!(!on_folded_window(Edge::Bottom, -1.0, 2.0, (240.0, 6.0)));
        // On a side the strip stands up, with the slack towards the screen.
        assert!(on_folded_window(Edge::Left, 7.0, 10.0, (6.0, 240.0)));
        assert!(!on_folded_window(Edge::Left, -1.0, 10.0, (6.0, 240.0)));
        assert!(on_folded_window(Edge::Right, -1.0, 10.0, (6.0, 240.0)));
        assert!(!on_folded_window(Edge::Right, 7.0, 10.0, (6.0, 240.0)));
        assert_eq!(Edge::Left.strip(), (6.0, 240.0));
        assert_eq!(Edge::Top.strip(), (240.0, 6.0));
    }
}


pub fn screen_info(app: &AppHandle, pref: &str) -> ScreenInfo {
    match target_monitor(app, pref) {
        Some(m) => {
            let scale = m.scale_factor();
            let p = m.position();
            let s = m.size();
            ScreenInfo {
                x: p.x as f64 / scale,
                y: p.y as f64 / scale,
                width: s.width as f64 / scale,
                height: s.height as f64 / scale,
                scale,
            }
        }
        None => ScreenInfo { x: 0.0, y: 0.0, width: 1920.0, height: 1080.0, scale: 1.0 },
    }
}

/// Windows: the part of the display a taskbar or another app bar leaves free,
/// read from the display's work area, so the island sits beside it (#956,
/// above a bottom taskbar #1021). An auto-hidden taskbar takes no work area
/// and moves nothing. Linux anchors the island to the screen edge: the whole
/// display.
fn free_area(m: &tauri::Monitor) -> (i32, i32, i32, i32) {
    let (p, s) = (m.position(), m.size());
    let display = (p.x, p.y, s.width as i32, s.height as i32);
    if !cfg!(windows) {
        return display;
    }
    let (wp, ws) = (m.work_area().position, m.work_area().size);
    free_area_from(display, (wp.x, wp.y, ws.width as i32, ws.height as i32))
}

/// `display` less the bars `work` (both x, y, width, height) leaves out.
fn free_area_from(display: (i32, i32, i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    let (x, y, w, h) = display;
    let (wx, wy, ww, wh) = work;
    let top = inset_from(y, wy);
    let left = inset_from(x, wx);
    let bottom = inset_from(wy + wh, y + h);
    let right = inset_from(wx + ww, x + w);
    (x + left, y + top, w - left - right, h - top - bottom)
}

/// How far a bar pushes the island in from a display edge at `display`, the
/// work area starting at `work`. Nonsense from the system moves nothing.
fn inset_from(display: i32, work: i32) -> i32 {
    let inset = work - display;
    if (0..200).contains(&inset) { inset } else { 0 }
}

/// Linux, regular window (GNOME): the top panel's height, logical px. The panel
/// is drawn over every window and takes their clicks, so the island stays at the
/// top edge but the open island's content starts below it. 0 on a layer surface,
/// which sits over the panel for real, and on Windows, where the free area
/// already leaves the taskbar out.
pub fn top_panel(app: &AppHandle, pref: &str) -> f64 {
    #[cfg(target_os = "linux")]
    if !platform::is_layer_surface() {
        if let Some(m) = target_monitor(app, pref) {
            let inset = inset_from(m.position().y, m.work_area().position.y);
            return inset as f64 / m.scale_factor();
        }
    }
    let _ = (app, pref);
    0.0
}

/// Places and sizes the window: the full panel, or `collapsed` to the size the
/// closed island needs (the wake strip when it shows nothing).
pub fn apply_geometry(app: &AppHandle, pref: &str, collapsed: Option<(f64, f64)>) {
    // Whatever places the window now has the last word over a glide still running.
    GEOMETRY_GEN.fetch_add(1, Ordering::SeqCst);
    let Some(win) = window(app) else { return };
    let Some(m) = target_monitor(app, pref) else { return };

    let scale = m.scale_factor();
    let ms = *m.size();

    let (lw, lh) = collapsed.map(clamp_collapsed).unwrap_or((PANEL_W, PANEL_H));
    let pw = (lw * scale).round().max(1.0) as u32;
    let ph = (lh * scale).round().max(1.0) as u32;
    let (x, y) = edge_origin(edge(app), free_area(&m), (pw as i32, ph as i32));

    // GTK never sizes a non-resizable window below its natural size (200 px
    // here), so on Linux the 6 px wake strip would stay a 200 px block. tao
    // re-applies the config's `resizable: false` after the first configure, so
    // this is asked every time, just before the resize. Undecorated, the window
    // still offers the user nothing to resize it by. (Found by @YossiYad, #44.)
    #[cfg(target_os = "linux")]
    let _ = win.set_resizable(true);
    let _ = win.set_size(PhysicalSize::new(pw, ph));
    let _ = win.set_position(PhysicalPosition::new(x, y));
    let (lx, ly) = logical_origin(&m);
    platform::pin_to_monitor(&win, lx, ly);
    // Moving across displays can rescale the window: re-assert the physical size.
    let _ = win.set_size(PhysicalSize::new(pw, ph));
    let _ = win.set_always_on_top(true);

    // On Windows, moving across displays or waking from the strip can clamp or lag
    // the resize. If the physical inner size differs from what was requested, retry once.
    if let Ok(got) = win.inner_size() {
        if got.width != pw || got.height != ph {
            crate::log::line(format!(
                "window size mismatch: wanted {pw}x{ph}, got {}x{} (scale {scale}, monitor {}x{})",
                got.width, got.height, ms.width, ms.height
            ));
            let _ = win.set_size(PhysicalSize::new(pw, ph));
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
}

/// Bumped by every apply_geometry: a glide that sees it move stops, so a fold,
/// an open or a display change during the glide is never undone by it.
static GEOMETRY_GEN: AtomicU64 = AtomicU64::new(0);

/// How long the island takes to glide to its new edge, and how often it moves.
const GLIDE_MS: u64 = 420;
const GLIDE_STEP_MS: u64 = 12;

/// Ease in and out (the same curve as style.css's `#island.edge-moving`,
/// cubic-bezier(0.65, 0, 0.35, 1)): t and the result from 0 to 1.
fn ease_in_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(3) / 2.0 }
}

/// Settings → General → Position changed: the window glides from where it is
/// to the new edge instead of jumping there, while the page slides the island
/// inside it along the same curve. It ends with apply_geometry, which places
/// it exactly. Off the main thread: it sleeps between steps.
pub fn glide_to_edge(app: &AppHandle, pref: &str, collapsed: Option<(f64, f64)>) {
    let Some(win) = window(app) else { return };
    let Some(m) = target_monitor(app, pref) else { return };
    let Ok(from) = win.outer_position() else {
        apply_geometry(app, pref, collapsed);
        return;
    };
    let scale = m.scale_factor();
    let (lw, lh) = collapsed.map(clamp_collapsed).unwrap_or((PANEL_W, PANEL_H));
    let size = ((lw * scale).round().max(1.0) as i32, (lh * scale).round().max(1.0) as i32);
    let to = edge_origin(edge(app), free_area(&m), size);
    let gen = GEOMETRY_GEN.load(Ordering::SeqCst);
    let (app, pref) = (app.clone(), pref.to_string());
    std::thread::spawn(move || {
        let steps = GLIDE_MS / GLIDE_STEP_MS;
        for i in 1..=steps {
            std::thread::sleep(Duration::from_millis(GLIDE_STEP_MS));
            if GEOMETRY_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let k = ease_in_out_cubic(i as f64 / steps as f64);
            let x = from.x + ((to.0 - from.x) as f64 * k).round() as i32;
            let y = from.y + ((to.1 - from.y) as f64 * k).round() as i32;
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
        if GEOMETRY_GEN.load(Ordering::SeqCst) == gen {
            apply_geometry(&app, &pref, collapsed);
        }
    });
}

/// A closed island never grows past the panel, and never shrinks below one
/// pixel (a zero-sized window can't be placed).
pub fn clamp_collapsed((w, h): (f64, f64)) -> (f64, f64) {
    let ok = |v: f64, max: f64| if v.is_finite() { v.clamp(1.0, max) } else { max };
    (ok(w, PANEL_W), ok(h, PANEL_H))
}

/// The free area (less any taskbar) and scale of the monitor the island lives
/// on. Any change here means the island has to be placed again: a taskbar
/// moved to another edge, or made taller, moves the island too.
fn current_screen_key(app: &AppHandle) -> Option<(i32, i32, u32, u32, u64)> {
    let pref = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().screen.clone())
        .unwrap_or_else(|| "primary".into());
    let m = target_monitor(app, &pref)?;
    let (x, y, w, h) = free_area(&m);
    Some((x, y, w.max(0) as u32, h.max(0) as u32, m.scale_factor().to_bits()))
}

/// Emits `cursor` (window-logical coordinates) at ~60 Hz while the island is
/// visible. Parked on a condvar the rest of the time.
pub fn spawn_cursor_poll(app: AppHandle, gate: Arc<PollGate>) {
    std::thread::spawn(move || {
        let mut was_down = false;
        // Remembered across wakes so a display change while hidden is noticed the
        // moment the island comes back.
        let mut last_screen: Option<(i32, i32, u32, u32, u64)> = None;
        // Without a cursor to read (Linux) the loop only watches the display
        // layout, and twice a second is plenty for that: waking at 60 Hz just to
        // find no cursor costs CPU for nothing.
        let (period, screen_every) = if platform::CURSOR_POLL { (16, 30) } else { (500, 1) };
        loop {
            // Parked. Folded on Windows, a glance at the cursor four times a
            // second: on the closed island, it is told to wake up, whether or
            // not the webview delivers the pointer to such a small window.
            loop {
                if gate.wait_active_for(Duration::from_millis(250)) {
                    break;
                }
                if platform::CURSOR_POLL && gate.collapsed.load(Ordering::Relaxed) {
                    wake_if_hovered(&app, &gate);
                }
            }
            let mut last = (f64::MIN, f64::MIN);
            let mut ticks: u32 = 0;
            // The cursor was far at the last tick, and the page has been told.
            let mut far = false;
            while gate.is_active() {
                std::thread::sleep(Duration::from_millis(if far { FAR_PERIOD_MS } else { period }));
                if !gate.is_active() {
                    break;
                }

                // Monitors get plugged in, unplugged, rearranged and rescaled, and
                // an island pinned to coordinates that no longer exist is an island
                // nobody can reach. Checked about twice a second — the cursor poll
                // is already running, so this costs one monitor query.
                ticks = ticks.wrapping_add(1);
                if ticks % screen_every == 0 {
                    let now = current_screen_key(&app);
                    if now.is_some() && now != last_screen {
                        let first = last_screen.is_none();
                        last_screen = now;
                        if !first {
                            crate::log::line("display layout changed — repositioning".to_string());
                            let _ = app.emit_to(WINDOW_LABEL, "screen-changed", ());
                        }
                    }
                }

                let Some(win) = window(&app) else { continue };
                let Ok(origin) = win.outer_position() else { continue };
                let scale = win.scale_factor().unwrap_or(1.0);
                let Some((cx, cy)) = cursor_physical() else { continue };
                let x = (cx - origin.x as f64) / scale;
                let y = (cy - origin.y as f64) / scale;
                let size = match win.inner_size() {
                    Ok(s) => (s.width as f64 / scale, s.height as f64 / scale),
                    Err(_) => (PANEL_W, PANEL_H),
                };
                if (x - last.0).abs() < 1.0 && (y - last.1).abs() < 1.0 {
                    continue;
                }
                last = (x, y);

                // Click-through: the window only takes the mouse over the island
                // shape. A small entry margin means the flag is already off by the
                // time a moving cursor reaches a button.
                let r = *gate.rect.lock().unwrap();
                let on_island = r.w > 0.0
                    && x >= r.x - HIT_MARGIN
                    && x <= r.x + r.w + HIT_MARGIN
                    && y >= r.y - HIT_MARGIN
                    && y <= r.y + r.h + HIT_MARGIN;

                // A file being dragged has to be able to find us. WS_EX_TRANSPARENT
                // — what click-through is on Windows — hides the window from
                // WindowFromPoint, so OLE finds no drop target and shows the "no
                // drop" cursor. macOS has no such problem: AppKit delivers drags to
                // registered destinations whatever ignoresMouseEvents says. So while
                // a button is held anywhere over the panel, the whole panel takes
                // the mouse, which also makes the drop zone as forgiving as the Mac's.
                // A press may be the start of a drag: make sure the drop target is
                // ours before the file arrives.
                let down = left_button_down();
                if down && !was_down {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || platform::unblock_webview_drops(&handle));
                }
                was_down = down;

                let dragging = down
                    && x >= 0.0
                    && x <= size.0
                    && y >= 0.0
                    && y <= size.1;

                let accept = on_island || dragging;
                if gate.ignoring.load(Ordering::Relaxed) == accept {
                    // Under the gate's lock, and only while it is open: a tick
                    // still running as the island folds must not make the
                    // closed island click-through after set_collapsed made it
                    // take the mouse — nothing would ever wake it again.
                    let active = gate.active.lock().unwrap();
                    if !*active {
                        break;
                    }
                    gate.ignoring.store(!accept, Ordering::Relaxed);
                    platform::set_click_through(&win, !accept);
                }

                // Far from the island: the page hears it once, then nothing.
                let near = dragging || is_near(x, y, size);
                if !near && far {
                    continue;
                }
                far = !near;
                let _ = win.emit("cursor", CursorPayload { x, y });
            }
        }
    });
}

/// The cursor is on the folded window: it takes the mouse, and the page hears
/// `closed-hover` (it opens the compact island).
fn wake_if_hovered(app: &AppHandle, gate: &PollGate) {
    let Some(win) = window(app) else { return };
    let (Ok(origin), Ok(size), Some((cx, cy))) = (win.outer_position(), win.inner_size(), cursor_physical()) else { return };
    let x = cx - origin.x as f64;
    let y = cy - origin.y as f64;
    if on_folded_window(edge(app), x, y, (size.width as f64, size.height as f64)) {
        gate.ignoring.store(false, Ordering::Relaxed);
        platform::set_click_through(&win, false);
        let _ = win.emit("closed-hover", ());
    }
}

/// Whether the cursor at window-physical (x, y) is on the folded window of
/// `size`, with 2 px of slack on the side facing the screen: the island leaves
/// the screen's edge (or the taskbar's) a little room there.
fn on_folded_window(edge: Edge, x: f64, y: f64, size: (f64, f64)) -> bool {
    // Slack above, below, to the left and to the right.
    let (above, below, left, right) = match edge {
        Edge::Top => (0.0, 2.0, 0.0, 0.0),
        Edge::Bottom => (2.0, 0.0, 0.0, 0.0),
        Edge::Left => (0.0, 0.0, 0.0, 2.0),
        Edge::Right => (0.0, 0.0, 2.0, 0.0),
    };
    x >= -left && x <= size.0 + right && y >= -above && y <= size.1 + below
}

/// Re-applies click-through after the window or the island changed shape.
///
/// With the cursor poll (Windows) the window takes the mouse again and the next
/// tick decides from the cursor. Without it (Linux) the input region is set to
/// the island itself, or to the whole wake strip while collapsed.
pub fn refresh_click_through(app: &AppHandle, gate: &PollGate) {
    if platform::CURSOR_POLL {
        set_ignore_cursor(app, false);
        gate.forget_ignore_state();
        return;
    }
    let Some(win) = window(app) else { return };
    let region = if gate.collapsed.load(Ordering::Relaxed) {
        // The closed island (or the wake strip) itself, never "the whole
        // window": if the window ever fails to shrink, the rest of it must not
        // swallow clicks meant for whatever sits under the top of the screen.
        let (w, h) = clamp_collapsed(*gate.collapsed_size.lock().unwrap());
        Some((0.0, 0.0, w, h))
    } else {
        let r = *gate.rect.lock().unwrap();
        if r.w <= 0.0 {
            // Nothing drawn yet: nothing takes the mouse.
            Some((0.0, 0.0, 0.0, 0.0))
        } else {
            let x0 = (r.x - HIT_MARGIN).max(0.0);
            let y0 = (r.y - HIT_MARGIN).max(0.0);
            let x1 = r.x + r.w + HIT_MARGIN;
            let y1 = r.y + r.h + HIT_MARGIN;
            Some((x0, y0, x1 - x0, y1 - y0))
        }
    };
    platform::set_input_region(&win, region);
}

pub fn set_ignore_cursor(app: &AppHandle, ignore: bool) {
    if let Some(win) = window(app) {
        platform::set_click_through(&win, ignore);
    }
}
