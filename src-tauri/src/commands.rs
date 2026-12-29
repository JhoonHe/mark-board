//! Comandos IPC (`#[tauri::command]`) de MarkBoard (docs/architecture.md §3.3).
//!
//! Cada comando delega en una función `*_impl` que opera sobre `AppState`,
//! testable sin arrancar Tauri. Los wrappers solo resuelven `AppHandle`/`State`
//! y bloquean el mutex.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, State};

use crate::comments::{self, CommentPatch};
use crate::config;
use crate::error::AppError;
use crate::frontmatter;
use crate::fs_utils;
use crate::models::{
    AddTaskCommentInput, AppConfig, CreateTaskInput, ProjectSummary, ProjectTasksResult,
    RemoveTaskCommentInput, RenderPromptInput, TaskItem, TaskPriority, TaskStatus, TemplateSummary,
    UiPrefs, UpdateTaskInput, UpdateTaskStatusInput,
};
use crate::scanner;
use crate::surgical_edit::{self, TaskPatch};
use crate::templates;
use crate::AppState;

// --- Configuración -------------------------------------------------------

pub fn get_app_config_impl(state: &AppState) -> AppConfig {
    state.config.clone()
}

pub fn set_root_dir_impl(
    state: &mut AppState,
    config_dir: &Path,
    path: &str,
) -> Result<AppConfig, AppError> {
    let meta = fs::metadata(path).map_err(|e| AppError::ConfigError {
        reason: format!("no se pudo acceder a '{path}': {e}"),
    })?;
    if !meta.is_dir() {
        return Err(AppError::ConfigError {
            reason: format!("'{path}' no es un directorio"),
        });
    }

    // Escanear antes de persistir: si el escaneo falla, no se modifica nada.
    let index = scanner::scan_workspace(Path::new(path))?;

    let mut new_config = state.config.clone();
    new_config.root_dir = Some(path.to_string());
    config::save_config(config_dir, &new_config)?;

    state.config = new_config;
    state.index = index;
    Ok(state.config.clone())
}

pub fn update_ui_prefs_impl(
    state: &mut AppState,
    config_dir: &Path,
    prefs: UiPrefs,
) -> Result<AppConfig, AppError> {
    let mut new_config = state.config.clone();
    new_config.ui_prefs = prefs;
    config::save_config(config_dir, &new_config)?;

    state.config = new_config;
    Ok(state.config.clone())
}

// --- Escaneo y consulta --------------------------------------------------

pub fn scan_workspace_impl(state: &mut AppState) -> Result<Vec<ProjectSummary>, AppError> {
    let index = match state.config.root_dir.as_deref() {
        Some(root) => scanner::scan_workspace(Path::new(root))?,
        None => scanner::WorkspaceIndex {
            projects: Vec::new(),
        },
    };
    state.index = index;
    Ok(state.index.summaries())
}

pub fn list_projects_impl(state: &AppState) -> Vec<ProjectSummary> {
    state.index.summaries()
}

pub fn get_project_tasks_impl(
    state: &AppState,
    project_id: &str,
) -> Result<ProjectTasksResult, AppError> {
    let project = state
        .index
        .projects
        .iter()
        .find(|p| p.dir_name == project_id)
        .ok_or_else(|| AppError::NotFound {
            target: project_id.to_string(),
        })?;

    Ok(ProjectTasksResult {
        project: project.summary(),
        tasks: project.tasks.clone(),
        errors: project.errors.clone(),
    })
}

// --- Mutación ------------------------------------------------------------

pub fn create_task_impl(
    state: &mut AppState,
    input: CreateTaskInput,
) -> Result<TaskItem, AppError> {
    let root_dir = state.config.root_dir.clone().ok_or_else(|| AppError::ConfigError {
        reason: "no hay carpeta raíz configurada".to_string(),
    })?;

    let id = {
        let project = state
            .index
            .projects
            .iter()
            .find(|p| p.dir_name == input.project_id)
            .ok_or_else(|| AppError::NotFound {
                target: input.project_id.clone(),
            })?;
        scanner::next_task_id(project)
    };

    let estado = input.estado.unwrap_or(TaskStatus::Pendiente);
    let prioridad = input.prioridad.unwrap_or(TaskPriority::Media);
    let creada = today_iso();

    let project_root = Path::new(&root_dir).join(&input.project_id);
    let (path, file_name, bytes) = surgical_edit::create_task_file(
        &project_root,
        &id,
        &input.titulo,
        estado,
        prioridad,
        &creada,
        input.body.as_deref(),
    )?;

    let ruta = format!("tasks/{file_name}");
    let item = frontmatter::parse_task_file(&bytes, &ruta, &file_name).map_err(|e| {
        AppError::IoError {
            path: ruta.clone(),
            reason: format!("no se pudo re-parsear la tarea recién creada: {}", e.message),
        }
    })?;

    // El archivo es nuevo (sin evento de watcher previo) y Fase 1 no tiene
    // watcher activo; se registra el eco inmediatamente tras crearlo (Regla 9).
    state.register_self_write(&path, &item.hash);

    state.index = scanner::scan_workspace(Path::new(&root_dir))?;

    Ok(item)
}

pub fn update_task_status_impl(
    state: &mut AppState,
    input: UpdateTaskStatusInput,
) -> Result<TaskItem, AppError> {
    let patch = TaskPatch {
        estado: Some(input.estado),
        ..TaskPatch::default()
    };
    update_task_inner(state, &input.project_id, &input.task_id, &input.expected_hash, patch)
}

pub fn update_task_impl(
    state: &mut AppState,
    input: UpdateTaskInput,
) -> Result<TaskItem, AppError> {
    let patch = TaskPatch {
        titulo: input.titulo,
        estado: input.estado,
        prioridad: input.prioridad,
        body: input.body,
    };
    update_task_inner(state, &input.project_id, &input.task_id, &input.expected_hash, patch)
}

pub fn add_task_comment_impl(
    state: &mut AppState,
    input: AddTaskCommentInput,
) -> Result<TaskItem, AppError> {
    let patch = CommentPatch::Add {
        timestamp: input.timestamp,
        text: input.texto,
    };
    mutate_comments_inner(
        state,
        &input.project_id,
        &input.task_id,
        &input.expected_hash,
        patch,
    )
}

pub fn remove_task_comment_impl(
    state: &mut AppState,
    input: RemoveTaskCommentInput,
) -> Result<TaskItem, AppError> {
    let patch = CommentPatch::Remove { index: input.index };
    mutate_comments_inner(
        state,
        &input.project_id,
        &input.task_id,
        &input.expected_hash,
        patch,
    )
}

/// Lógica compartida por `update_task_status` y `update_task`: edición
/// quirúrgica + escritura atómica + caché de eco + actualización del índice.
fn update_task_inner(
    state: &mut AppState,
    project_id: &str,
    task_id: &str,
    expected_hash: &str,
    patch: TaskPatch,
) -> Result<TaskItem, AppError> {
    let expected_hash = expected_hash.to_string();
    commit_task_bytes(state, project_id, task_id, move |bytes, ruta| {
        surgical_edit::patch_task_bytes(bytes, ruta, &expected_hash, &patch)
    })
}

/// Lógica compartida por `add_task_comment` y `remove_task_comment`.
fn mutate_comments_inner(
    state: &mut AppState,
    project_id: &str,
    task_id: &str,
    expected_hash: &str,
    patch: CommentPatch,
) -> Result<TaskItem, AppError> {
    let expected_hash = expected_hash.to_string();
    commit_task_bytes(state, project_id, task_id, move |bytes, ruta| {
        comments::patch_task_comments_bytes(bytes, ruta, &expected_hash, &patch)
    })
}

/// Aplica una transformación de bytes sobre una tarea existente y persiste el
/// resultado de forma atómica: resuelve el archivo, produce los nuevos bytes
/// (verificando `expected_hash` en la llamada) y actualiza el índice en memoria.
fn commit_task_bytes<F>(
    state: &mut AppState,
    project_id: &str,
    task_id: &str,
    produce_new_bytes: F,
) -> Result<TaskItem, AppError>
where
    F: FnOnce(&[u8], &str) -> Result<Vec<u8>, AppError>,
{
    let root_dir = state.config.root_dir.clone().ok_or_else(|| AppError::ConfigError {
        reason: "no hay carpeta raíz configurada".to_string(),
    })?;

    let file_name = {
        let project = state
            .index
            .projects
            .iter()
            .find(|p| p.dir_name == project_id)
            .ok_or_else(|| AppError::NotFound {
                target: project_id.to_string(),
            })?;
        let task = project
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .ok_or_else(|| AppError::NotFound {
                target: task_id.to_string(),
            })?;
        task.file_name.clone()
    };

    let path = Path::new(&root_dir).join(project_id).join("tasks").join(&file_name);
    let ruta = format!("tasks/{file_name}");

    let bytes = fs::read(&path).map_err(|e| AppError::IoError {
        path: ruta.clone(),
        reason: e.to_string(),
    })?;

    // Regla 2: la función de parche verifica el hash y devuelve CONFLICT si difiere.
    let new_bytes = produce_new_bytes(&bytes, &ruta)?;
    let new_hash = fs_utils::sha256_hex(&new_bytes);

    // Regla 9: registrar el eco ANTES de persistir; eliminar si falla.
    state.register_self_write(&path, &new_hash);
    if let Err(e) = fs_utils::atomic_write_bytes(&path, &new_bytes) {
        state.remove_self_write(&path);
        return Err(e);
    }

    let item = frontmatter::parse_task_file(&new_bytes, &ruta, &file_name).map_err(|e| {
        AppError::IoError {
            path: ruta.clone(),
            reason: format!("no se pudo re-parsear la tarea tras editarla: {}", e.message),
        }
    })?;

    // Mantener el índice en memoria consistente al instante ({{ruta}} y hash).
    state.index = scanner::scan_workspace(Path::new(&root_dir))?;

    Ok(item)
}

// --- Lectura cruda -------------------------------------------------------

pub fn read_task_raw_impl(
    state: &AppState,
    project_id: &str,
    ruta: &str,
) -> Result<String, AppError> {
    let root_dir = state.config.root_dir.as_deref().ok_or_else(|| AppError::ConfigError {
        reason: "no hay carpeta raíz configurada".to_string(),
    })?;

    // Validación de ruta segura (sin path traversal) vía resolve_safe_child.
    let project_root = fs_utils::resolve_safe_child(Path::new(root_dir), project_id)?;
    let file_path = fs_utils::resolve_safe_child(&project_root, ruta)?;

    let bytes = fs::read(&file_path).map_err(|e| AppError::IoError {
        path: ruta.to_string(),
        reason: e.to_string(),
    })?;

    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// --- Plantillas y prompts (Fase 3) ---------------------------------------

pub fn list_templates_impl(state: &AppState) -> Result<Vec<TemplateSummary>, AppError> {
    match state.config.root_dir.as_deref() {
        Some(root) => Ok(templates::scan_templates(Path::new(root))),
        None => Ok(Vec::new()),
    }
}

pub fn render_prompt_impl(
    state: &AppState,
    input: RenderPromptInput,
) -> Result<String, AppError> {
    let root_dir = state
        .config
        .root_dir
        .as_deref()
        .ok_or_else(|| AppError::NotFound {
            target: "workspace".to_string(),
        })?;

    if !templates::validate_template_id(&input.template_id) {
        return Err(AppError::NotFound {
            target: "template".to_string(),
        });
    }
    let template_path = Path::new(root_dir)
        .join("_plantillas")
        .join(format!("{}.md", input.template_id));
    if !template_path.is_file() {
        return Err(AppError::NotFound {
            target: "template".to_string(),
        });
    }

    let project = state
        .index
        .projects
        .iter()
        .find(|p| p.dir_name == input.project_id)
        .ok_or_else(|| AppError::NotFound {
            target: "project".to_string(),
        })?;

    let task = project
        .tasks
        .iter()
        .find(|t| t.id == input.task_id)
        .ok_or_else(|| AppError::NotFound {
            target: "task".to_string(),
        })?;

    let text = fs::read_to_string(&template_path).map_err(|e| AppError::IoError {
        path: template_path.display().to_string(),
        reason: e.to_string(),
    })?;

    templates::render_template(&text, &project.summary(), task, &input.values)
}

// --- Wrappers IPC --------------------------------------------------------

#[tauri::command]
pub fn get_app_config(state: State<'_, Mutex<AppState>>) -> Result<AppConfig, AppError> {
    let guard = lock(&state)?;
    Ok(get_app_config_impl(&guard))
}

#[tauri::command]
pub fn set_root_dir(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    path: String,
) -> Result<AppConfig, AppError> {
    let config_dir = resolve_config_dir(&app)?;
    let config = {
        let mut guard = lock(&state)?;
        let config = set_root_dir_impl(&mut guard, &config_dir, &path)?;
        drop(guard);
        config
    };

    // Reiniciar el watcher fuera del lock de `AppState` para evitar deadlocks.
    if let Some(root) = config.root_dir.as_deref() {
        let restart_result = match app.try_state::<crate::watcher::WatcherManager>() {
            Some(manager) => manager.restart(Path::new(root), app.clone()),
            None => Err("el gestor del watcher no está registrado".to_string()),
        };
        if let Err(message) = restart_result {
            crate::watcher::emit_watcher_error(&app, message);
        }
    }

    Ok(config)
}

#[tauri::command]
pub fn update_ui_prefs(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    prefs: UiPrefs,
) -> Result<AppConfig, AppError> {
    let config_dir = resolve_config_dir(&app)?;
    let mut guard = lock(&state)?;
    update_ui_prefs_impl(&mut guard, &config_dir, prefs)
}

#[tauri::command]
pub fn scan_workspace(state: State<'_, Mutex<AppState>>) -> Result<Vec<ProjectSummary>, AppError> {
    let mut guard = lock(&state)?;
    scan_workspace_impl(&mut guard)
}

#[tauri::command]
pub fn list_projects(state: State<'_, Mutex<AppState>>) -> Result<Vec<ProjectSummary>, AppError> {
    let guard = lock(&state)?;
    Ok(list_projects_impl(&guard))
}

#[tauri::command]
pub fn get_project_tasks(
    state: State<'_, Mutex<AppState>>,
    project_id: String,
) -> Result<ProjectTasksResult, AppError> {
    let guard = lock(&state)?;
    get_project_tasks_impl(&guard, &project_id)
}

#[tauri::command]
pub fn create_task(
    state: State<'_, Mutex<AppState>>,
    input: CreateTaskInput,
) -> Result<TaskItem, AppError> {
    let mut guard = lock(&state)?;
    create_task_impl(&mut guard, input)
}

#[tauri::command]
pub fn update_task_status(
    state: State<'_, Mutex<AppState>>,
    input: UpdateTaskStatusInput,
) -> Result<TaskItem, AppError> {
    let mut guard = lock(&state)?;
    update_task_status_impl(&mut guard, input)
}

#[tauri::command]
pub fn update_task(
    state: State<'_, Mutex<AppState>>,
    input: UpdateTaskInput,
) -> Result<TaskItem, AppError> {
    let mut guard = lock(&state)?;
    update_task_impl(&mut guard, input)
}

#[tauri::command]
pub fn add_task_comment(
    state: State<'_, Mutex<AppState>>,
    input: AddTaskCommentInput,
) -> Result<TaskItem, AppError> {
    let mut guard = lock(&state)?;
    add_task_comment_impl(&mut guard, input)
}

#[tauri::command]
pub fn remove_task_comment(
    state: State<'_, Mutex<AppState>>,
    input: RemoveTaskCommentInput,
) -> Result<TaskItem, AppError> {
    let mut guard = lock(&state)?;
    remove_task_comment_impl(&mut guard, input)
}

#[tauri::command]
pub fn read_task_raw(
    state: State<'_, Mutex<AppState>>,
    project_id: String,
    ruta: String,
) -> Result<String, AppError> {
    let guard = lock(&state)?;
    read_task_raw_impl(&guard, &project_id, &ruta)
}

#[tauri::command]
pub fn list_templates(state: State<'_, Mutex<AppState>>) -> Result<Vec<TemplateSummary>, AppError> {
    let guard = lock(&state)?;
    list_templates_impl(&guard)
}

#[tauri::command]
pub fn render_prompt(
    state: State<'_, Mutex<AppState>>,
    input: RenderPromptInput,
) -> Result<String, AppError> {
    let guard = lock(&state)?;
    render_prompt_impl(&guard, input)
}

// --- Helpers -------------------------------------------------------------

fn resolve_config_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path()
        .app_config_dir()
        .map_err(|e| AppError::ConfigError {
            reason: e.to_string(),
        })
}

fn lock<'a>(state: &'a State<'_, Mutex<AppState>>) -> Result<MutexGuard<'a, AppState>, AppError> {
    state.lock().map_err(|_| AppError::ConfigError {
        reason: "el estado global está bloqueado (mutex envenenado)".to_string(),
    })
}

/// Fecha actual `YYYY-MM-DD` (UTC), usada como `creada` al crear tareas.
/// No se añade dependencia de fecha/hora: se calcula desde `SystemTime`.
fn today_iso() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let days = (now.as_secs() / 86_400) as i64;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Convierte días desde el epoch Unix a `(año, mes, día)` (Howard Hinnant).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_from_days_epoch_is_1970_01_01() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
    }

    #[test]
    fn today_iso_matches_yyyy_mm_dd() {
        let s = today_iso();
        let parts: Vec<&str> = s.split('-').collect();
        assert_eq!(parts.len(), 3, "fecha: {s}");
        assert_eq!(parts[0].len(), 4);
        assert_eq!(parts[1].len(), 2);
        assert_eq!(parts[2].len(), 2);
        let m: u32 = parts[1].parse().unwrap();
        let d: u32 = parts[2].parse().unwrap();
        assert!((1..=12).contains(&m));
        assert!((1..=31).contains(&d));
    }
}
