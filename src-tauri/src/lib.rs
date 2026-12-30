mod ai;
mod electrostatics;
mod files;
mod fpocket;
mod menu;
mod programs;

use tauri::Manager;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Tells each page which OS it runs on ("macos", "windows", "linux") before its scripts
        // run, so messages can name the right shortcuts and key store (src/platform.ts).
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("platform")
                .js_init_script(format!("window.__MOLBOURNE_OS__ = {:?};", std::env::consts::OS))
                .build(),
        )
        .setup(|app| {
            app.manage(files::FileAccess::load(app.handle()));
            menu::install(app.handle())?;
            Ok(())
        })
        .on_menu_event(menu::handle_event)
        .on_window_event(menu::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            greet,
            ai::get_ai_config,
            ai::save_ai_settings,
            ai::set_api_key,
            ai::get_api_key,
            files::open_dialog,
            files::save_dialog,
            files::read_file,
            files::write_file,
            files::add_recent,
            fpocket::run_fpocket,
            electrostatics::run_pdb2pqr,
            electrostatics::run_apbs,
            programs::get_program_paths,
            programs::save_program_paths,
            programs::choose_program,
            menu::print_window,
            menu::open_assistant_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
