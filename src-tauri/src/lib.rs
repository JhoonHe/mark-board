use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Manager;

use crate::models::AppConfig;
use crate::scanner::WorkspaceIndex;

pub mod commands;
pub mod comments;
pub mod config;
pub mod error;
pub mod frontmatter;
pub mod fs_utils;
pub mod models;
pub mod scanner;
pub mod surgical_edit;
pub mod templates;
pub mod watcher;

/// TTL de las entradas de `SelfWriteCache` (5 s), usado en Fase 4 (Regla 9).
pub const SELF_WRITE_TTL: Duration = Duration::from_secs(5);

/// Estado global de la aplicación, gestionado con `tauri::Manager::manage` y
/// protegido con `Mutex`.
pub struct AppState {
    /// Configuración global persistida en `config.json`.
    pub config: AppConfig,
    /// Índice del workspace en memoria (reconstruido desde disco).
    pub index: WorkspaceIndex,
    /// Eco de escritura propia: `ruta_canónica -> (hash, instante)` (Regla 9).
    pub self_write_cache: HashMap<PathBuf, (String, Instant)>,
}

impl AppState {
    pub fn new(config: AppConfig, index: WorkspaceIndex) -> Self {
        Self {
            config,
            index,
            self_write_cache: HashMap::new(),
        }
    }

    fn canonical_key(path: &Path) -> PathBuf {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    }

    /// Registra una escritura propia **antes** de `persist` (Regla 9).
    pub fn register_self_write(&mut self, path: &Path, hash: &str) {
        self.self_write_cache
            .insert(Self::canonical_key(path), (hash.to_string(), Instant::now()));
    }

    /// Elimina la entrada de escritura propia si `persist` falla (Regla 9).
    pub fn remove_self_write(&mut self, path: &Path) {
        self.self_write_cache.remove(&Self::canonical_key(path));
    }

    /// Purga entradas expiradas del `SelfWriteCache` (Fase 4).
    pub fn purge_expired_self_writes(&mut self) {
        self.self_write_cache
            .retain(|_, (_, at)| at.elapsed() < SELF_WRITE_TTL);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let config =
                config::load_config(&config_dir).unwrap_or_else(|_| config::default_config());
            let index = match config.root_dir.as_deref() {
                Some(root) => scanner::scan_workspace(Path::new(root))
                    .unwrap_or_else(|_| WorkspaceIndex { projects: Vec::new() }),
                None => WorkspaceIndex {
                    projects: Vec::new(),
                },
            };
            let root_dir = config.root_dir.clone();
            let _ = app.manage(Mutex::new(AppState::new(config, index)));

            let manager = watcher::WatcherManager::new();
            if let Some(root) = root_dir.as_deref() {
                if let Err(message) = manager.start(Path::new(root), app.handle().clone()) {
                    watcher::emit_watcher_error(app.handle(), message);
                }
            }
            let _ = app.manage(manager);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_config,
            commands::set_root_dir,
            commands::update_ui_prefs,
            commands::scan_workspace,
            commands::list_projects,
            commands::get_project_tasks,
            commands::create_task,
            commands::update_task_status,
            commands::update_task,
            commands::add_task_comment,
            commands::remove_task_comment,
            commands::read_task_raw,
            commands::list_templates,
            commands::render_prompt,
            commands::inspect_project_dir,
            commands::create_project_md,
            commands::update_project_md,
            commands::delete_project_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
