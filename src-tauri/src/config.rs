//! Configuración global persistida en `config.json` dentro del directorio de
//! configuración de la aplicación (`app.path().app_config_dir()`), leída y
//! escrita con `serde_json` y escritura atómica (sin `tauri-plugin-store`).
//!
//! Véase `docs/architecture.md` §3.3 y la tarea `T-005`.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppError;
use crate::fs_utils::atomic_write_bytes;
use crate::models::{AppConfig, ThemePreference, UiPrefs};

/// Nombre del archivo de configuración dentro del directorio de config.
pub const CONFIG_FILE_NAME: &str = "config.json";

/// Configuración por defecto: `rootDir = null` y tema `"system"`
/// (docs/architecture.md §3.3 / tarea T-005).
pub fn default_config() -> AppConfig {
    AppConfig {
        root_dir: None,
        ui_prefs: UiPrefs {
            selected_project_id: None,
            theme: ThemePreference::System,
        },
    }
}

/// Ruta absoluta de `config.json` dentro de `config_dir`.
pub fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_FILE_NAME)
}

/// Lee `config.json` desde `config_dir`, o devuelve los defaults si no existe.
pub fn load_config(config_dir: &Path) -> Result<AppConfig, AppError> {
    let path = config_path(config_dir);
    if !path.is_file() {
        return Ok(default_config());
    }

    let bytes = fs::read(&path).map_err(|e| AppError::ConfigError {
        reason: format!("no se pudo leer {}: {e}", path.display()),
    })?;

    let config = serde_json::from_slice(&bytes).map_err(|e| AppError::ConfigError {
        reason: format!("{} no es un JSON de configuración válido: {e}", path.display()),
    })?;

    Ok(config)
}

/// Guarda `config` atómicamente en `config_dir/config.json`.
pub fn save_config(config_dir: &Path, config: &AppConfig) -> Result<(), AppError> {
    fs::create_dir_all(config_dir).map_err(|e| AppError::ConfigError {
        reason: format!("no se pudo crear {}: {e}", config_dir.display()),
    })?;

    let bytes = serde_json::to_vec_pretty(config).map_err(|e| AppError::ConfigError {
        reason: format!("no se pudo serializar la configuración: {e}"),
    })?;

    atomic_write_bytes(&config_path(config_dir), &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ThemePreference;

    #[test]
    fn default_config_matches_spec() {
        let c = default_config();
        assert_eq!(c.root_dir, None);
        assert_eq!(c.ui_prefs.selected_project_id, None);
        assert_eq!(c.ui_prefs.theme, ThemePreference::System);
    }

    #[test]
    fn load_missing_config_returns_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let c = load_config(dir.path()).unwrap();
        assert_eq!(c, default_config());
    }

    #[test]
    fn save_then_load_roundtrips_camel_case() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = default_config();
        c.root_dir = Some("C:/MisProyectos".to_string());
        c.ui_prefs.theme = ThemePreference::Dark;
        c.ui_prefs.selected_project_id = Some("p1".to_string());

        save_config(dir.path(), &c).unwrap();

        // El JSON en disco usa claves camelCase (contrato IPC).
        let raw = fs::read_to_string(config_path(dir.path())).unwrap();
        assert!(raw.contains("\"rootDir\""), "JSON: {raw}");
        assert!(raw.contains("\"uiPrefs\""));
        assert!(raw.contains("\"selectedProjectId\""));

        let loaded = load_config(dir.path()).unwrap();
        assert_eq!(loaded, c);
    }

    #[test]
    fn load_invalid_json_is_config_error() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(config_path(dir.path()), b"{ no es json").unwrap();
        let err = load_config(dir.path()).unwrap_err();
        assert_eq!(err.code(), "CONFIG_ERROR");
    }
}
