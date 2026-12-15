use std::path::PathBuf;
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::watch;

pub(crate) const LABEL: &str = "splash";
const WIDTH: f64 = 480.0;
const HEIGHT: f64 = 288.0;

// Keep the 5:3 illustration within the monitor's usable area at high DPI.
fn size(work_width: u32, work_height: u32, scale: f64) -> (f64, f64) {
    let factor = (f64::from(work_width) / WIDTH).min(f64::from(work_height) / HEIGHT) / scale * 0.9;
    let factor = factor.min(1.0);
    (WIDTH * factor, HEIGHT * factor)
}

pub(crate) fn build(app: &tauri::App, data: PathBuf) -> tauri::Result<WebviewWindow> {
    let (width, height) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map_or((WIDTH, HEIGHT), |monitor| {
            let area = monitor.work_area();
            size(area.size.width, area.size.height, monitor.scale_factor())
        });
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .title("Slopus")
        .data_directory(data)
        .initialization_script("window.__SLOPUS_SPLASH__ = true;")
        .inner_size(width, height)
        .center()
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .disable_drag_drop_handler()
        .visible(false);
    // Both WebView2 windows use the same profile and environment options.
    #[cfg(windows)]
    let builder = builder
        .scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay)
        .general_autofill_enabled(false);
    let splash = builder.build()?;
    crate::native_shell::round_corners(&splash);
    crate::native_shell::disable_browser_behaviour(&splash);
    Ok(splash)
}

// The two webviews can load in either order. Retain the signal even if the
// artwork timer finishes before the main webview starts listening.
pub(crate) struct SplashReady(pub watch::Sender<bool>);

#[tauri::command]
pub(crate) fn splash_finished(ready: tauri::State<'_, SplashReady>) {
    ready.0.send_replace(true);
}

#[tauri::command]
pub(crate) async fn wait_for_splash(ready: tauri::State<'_, SplashReady>) -> Result<(), String> {
    let mut receiver = ready.0.subscribe();
    receiver
        .wait_for(|done| *done)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn show_main_window(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the workspace can finish startup.".into());
    }
    window.show().map_err(|e| e.to_string())?;
    if let Some(splash) = window.get_webview_window(LABEL) {
        splash.destroy().map_err(|e| e.to_string())?;
    }
    let _ = window.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_poster_keeps_its_aspect_ratio_and_fits_the_work_area() {
        assert_eq!(size(1920, 1040, 1.5), (480.0, 288.0));
        assert_eq!(size(3840, 2100, 1.0), (480.0, 288.0));
        assert_eq!(size(800, 600, 2.0), (360.0, 216.0));
        assert_eq!(size(960, 480, 2.0), (360.0, 216.0));
    }
}
