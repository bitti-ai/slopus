use crate::window::{CloseDecision, ExitGuard};
use crate::{
    agent, app_paths, app_settings, commands, cuda_support, diagnostics, export, native_shell,
    slopfab, splash, weights, window, worker,
};
use std::io;
/// Portable copies check for updates but open the release page for manual updates.
#[tauri::command]
fn app_updater_mode() -> Result<&'static str, String> {
    crate::updater_mode::detect()
}

#[tauri::command]
fn open_app_releases() -> Result<(), String> {
    crate::external_links::open_browser("https://github.com/bitti-ai/slopus/releases")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Slopfab reads the process environment. Set it before Tauri starts threads.
    crate::memory_limits::apply_at_startup();
    tauri::Builder::default()
        .setup(|app| {
            use tauri::Manager as _;
            let data_directory = app_paths::prepare(app.handle())?;
            app_settings::ensure_file(&data_directory)?;
            let window_config = app
                .config()
                .app
                .windows
                .first()
                .ok_or_else(|| io::Error::other("Missing main window configuration"))?;
            // Restore the workspace behind a separate poster. Its minimum size
            // and saved maximized state must never affect the splash window.
            let poster = splash::build(app, data_directory.clone())?;
            let mut builder = tauri::WebviewWindowBuilder::from_config(app, window_config)?
                .data_directory(data_directory)
                .visible(false);
            #[cfg(windows)]
            {
                builder = builder
                    /* Needs WebView2 125+; older runtimes keep the classic bars. */
                    .scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay)
                    .general_autofill_enabled(false);
            }
            if native_shell::window_state_missing(app.handle()) {
                if let Ok(Some(monitor)) = app.primary_monitor() {
                    let area = monitor.work_area();
                    let (width, height) = native_shell::first_launch_size(
                        area.size.width,
                        area.size.height,
                        monitor.scale_factor(),
                        (
                            window_config.min_width.unwrap_or(900.0),
                            window_config.min_height.unwrap_or(650.0),
                        ),
                    );
                    builder = builder.inner_size(width, height).center();
                }
            }
            /* Mica on Windows 11: the window and the webview go transparent and
               the page is told before its first script runs (theme-boot.js
               reads the global). Windows 10 keeps the opaque ground. */
            let mica = native_shell::mica_supported();
            if mica {
                builder = builder
                    .transparent(true)
                    .background_color(tauri::window::Color(0, 0, 0, 0))
                    .effects(tauri::utils::config::WindowEffectsConfig {
                        effects: vec![tauri::window::Effect::Mica],
                        ..Default::default()
                    })
                    .initialization_script(native_shell::backdrop_script());
            }
            app.state::<native_shell::Backdrop>()
                .mica
                .store(mica, std::sync::atomic::Ordering::Release);
            let window = builder.build()?;
            native_shell::round_corners(&window);
            native_shell::disable_browser_behaviour(&window);
            native_shell::watch_accent(app.handle());
            match diagnostics::initialize(app.handle()) {
                Ok(info) => diagnostics::info(
                    "app",
                    "startup",
                    "Slopus started.",
                    serde_json::json!({
                        "version": app.package_info().version.to_string(),
                        "os": std::env::consts::OS,
                        "architecture": std::env::consts::ARCH,
                        "sessionId": info.session_id,
                    }),
                ),
                Err(error) => eprintln!("Could not initialize diagnostic logging: {error}"),
            }
            // After logging starts: it records which WebKit features came on.
            #[cfg(target_os = "linux")]
            crate::linux_webview::configure(&window);
            app.state::<worker::Workers>().start(app.handle(), &app_paths::data_directory(app.handle()));
            window::apply_theme(&window);
            poster.show()?;
            let _ = poster.set_focus();
            Ok(())
        })
        .manage(splash::SplashReady(tokio::sync::watch::Sender::new(false)))
        .manage(crate::media::access::MediaAccess::default())
        .manage(agent::ProviderDiscovery::default())
        .manage(agent::AgentRuntime::default())
        .manage(slopfab::SlopfabRuntime::default())
        .manage(weights::WeightDownloads::default())
        .manage(weights::WeightDiscovery::default())
        .manage(worker::Workers::default())
        .manage(commands::generation::RefmodExportTargets::default())
        .manage(ExitGuard::default())
        .manage(native_shell::Backdrop::default())
        .manage(native_shell::SystemAccent::default())
        .on_menu_event(|app, event| {
            native_shell::handle_menu_event(app, event.id().as_ref());
        })
        .on_window_event(|window, event| {
            use tauri::Manager as _;
            use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};
            match event {
                /* The OS theme flipped: repaint the opaque ground (a no-op under
                   Mica, whose tint follows the window theme by itself). */
                tauri::WindowEvent::ThemeChanged(_) => {
                    if let Some(webview_window) = window.get_webview_window(window.label()) {
                        window::apply_theme(&webview_window);
                    }
                }
                tauri::WindowEvent::CloseRequested { .. } if window.label() == splash::LABEL => {
                    // Alt+F4 during startup must also close the hidden workspace.
                    window.app_handle().exit(0);
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let guard = window.state::<ExitGuard>();
                    match guard.on_close_requested() {
                        CloseDecision::Close => {}
                        CloseDecision::Waiting => api.prevent_close(),
                        CloseDecision::Ask => {
                            api.prevent_close();
                            let jobs = guard
                                .jobs
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .clone();
                            let answering = window.clone();
                            /* Non-blocking: the box runs its own modal loop,
                               owned by (and disabling) this window, and the
                               answer arrives on the callback. Esc and the box's
                               own close button answer "Keep generating". */
                            window
                                .dialog()
                                .message(window::exit_guard_message(&jobs))
                                .title(window::EXIT_GUARD_TITLE)
                                .kind(MessageDialogKind::Warning)
                                .buttons(MessageDialogButtons::OkCancelCustom(
                                    window::EXIT_GUARD_CONFIRM.to_string(),
                                    window::EXIT_GUARD_CANCEL.to_string(),
                                ))
                                .parent(window)
                                .show(move |confirmed| {
                                    answering.state::<ExitGuard>().answered(confirmed);
                                    if confirmed {
                                        let _ = answering.destroy();
                                    }
                                });
                        }
                    }
                }
                _ => {}
            }
        })
        .plugin(tauri_plugin_dialog::init())
        // The frontend reveals the restored workspace after its first render.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&[splash::LABEL])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            splash::splash_finished,
            splash::wait_for_splash,
            splash::show_main_window,
            commands::artifacts::save_generated_image,
            commands::artifacts::save_generated_music,
            commands::song_import::import_song,
            commands::lipsync::generate_lipsync,
            commands::mastering::mastering_templates,
            commands::mastering::master_song,
            commands::speech::generate_speech,
            commands::character_sheet::save_character_sheet_view,
            commands::character_sheet::combine_character_sheet,
            commands::extend_image::prepare_extend_image,
            commands::extend_image::save_extended_image,
            commands::extend_image::discard_extend_image,
            commands::character_sheet::discard_character_sheet_views,
            commands::artifacts::open_image_source,
            commands::artifacts::export_generated_image,
            commands::artifacts::choose_image_export_destination,
            commands::artifacts::cancel_image_export,
            crate::upscale::start_export_upscale,
            crate::upscale::push_export_upscale,
            crate::upscale::finish_export_upscale,
            crate::upscale::read_export_upscale,
            crate::upscale::cancel_export_upscale,
            app_updater_mode,
            open_app_releases,
            weights::download_weight,
            weights::lora::prepare_lora,
            weights::cancel_weight_download,
            weights::check_weight_files,
            weights::find_downloaded_weights,
            weights::discover_weights,
            weights::cancel_weight_discovery,
            weights::remove_downloaded_weights,
            weights::weight_download_hardware,
            cuda_support::open_cuda_download,
            commands::diagnostics::write_diagnostic_log,
            commands::diagnostics::diagnostic_log_info,
            crate::memory_limits::get_memory_limits,
            crate::memory_limits::save_memory_limits,
            commands::diagnostics::reveal_diagnostic_log,
            commands::project::open_project,
            commands::project::delete_project,
            commands::project::choose_project_folder,
            commands::project::choose_new_project_folder,
            commands::project::inspect_new_project_folder,
            commands::media::choose_initial_reference_images,
            commands::media::choose_reference_image,
            commands::media::choose_reference_images,
            commands::media::choose_reference_video,
            commands::media::choose_reference_files,
            commands::generation::create_reference_video,
            commands::generation::append_reference_video,
            commands::generation::set_reference_video_audio,
            commands::generation::release_reference_videos,
            commands::generation::create_reference_audio,
            commands::generation::release_reference_audios,
            commands::generation::choose_refmod_export_path,
            commands::generation::export_reference_refmod,
            commands::media::import_media_files,
            commands::media::read_project_file,
            commands::media::read_external_media_file,
            commands::project::create_project,
            commands::project::save_project,
            commands::runtime::runtime_status,
            commands::agent::list_agent_models,
            commands::runtime::slopfab_status,
            commands::runtime::choose_engine_path,
            commands::agent::run_agent_turn,
            commands::agent::execute_agent_commands,
            commands::agent::prepare_generator_commands,
            commands::agent::cancel_agent_turn,
            commands::agent::complete_agent_capture,
            commands::generation::resolve_slopfab_plan,
            commands::generation::enqueue_slopfab_generation,
            commands::generation::cancel_slopfab_generation,
            commands::workers::list_workers,
            commands::workers::select_worker,
            commands::workers::add_worker,
            commands::workers::remove_worker,
            commands::workers::set_worker_token,
            commands::workers::update_worker,
            window::set_generation_active,
            window::answer_app_close,
            native_shell::system_accent_colors,
            native_shell::show_text_context_menu,
            native_shell::reveal_in_explorer,
            native_shell::pick_file,
            crate::slop::import_slop_file,
            crate::slop::export_slop_file,
            commands::artifacts::write_generated_video,
            commands::artifacts::write_scene_last_frame,
            commands::artifacts::write_reference_frame,
            commands::artifacts::write_timeline_thumbnail,
            commands::artifacts::purge_timeline_thumbnails,
            commands::artifacts::generated_summary,
            commands::artifacts::save_reference_icon,
            commands::artifacts::list_builtin_reference_icons,
            commands::artifacts::read_builtin_reference_icon,
            commands::artifacts::save_builtin_reference_icon,
            commands::artifacts::generated_frame,
            commands::artifacts::generated_audio,
            commands::artifacts::release_generated_frames,
            export::choose_export_destination,
            export::choose_music_export_destination,
            export::default_export_destination,
            export::export_destination_exists,
            export::open_export_file,
            export::read_lut_file,
            export::write_export_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Slopus");
}
