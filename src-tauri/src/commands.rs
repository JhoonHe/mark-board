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
    AddTaskCommentInput, AppConfig, CreateProjectMdInput, CreateProjectMdResult, CreateTaskInput,
    ProjectDirInfo, ProjectSummary, ProjectTasksResult, RemoveTaskCommentInput, RenderPromptInput,
    TaskItem, TaskPriority, TaskStatus, TemplateSummary, UiPrefs, UpdateProjectMdInput,
    UpdateTaskInput, UpdateTaskStatusInput,
};
use crate::scanner;
use crate::surgical_edit::{self, ProjectPatch, TaskPatch};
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

// --- Configuración asistida de proyectos --------------------------------

/// Inspecciona una carpeta candidata a proyecto sin modificar nada en disco.
pub fn inspect_project_dir_impl(path: &str) -> Result<ProjectDirInfo, AppError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput {
            field: "path".to_string(),
            reason: "la ruta de la carpeta está vacía".to_string(),
        });
    }

    let dir = Path::new(trimmed);
    let meta = fs::metadata(dir).map_err(|e| AppError::IoError {
        path: trimmed.to_string(),
        reason: e.to_string(),
    })?;
    if !meta.is_dir() {
        return Err(AppError::InvalidInput {
            field: "path".to_string(),
            reason: format!("'{trimmed}' no es un directorio"),
        });
    }

    let dir_name = project_dir_name(dir)?;
    let mut tasks_dirs = Vec::new();
    let mut visited = 0;
    collect_tasks_dirs(dir, dir, 0, &mut tasks_dirs, &mut visited);
    tasks_dirs.sort_by(|a, b| (a != "tasks").cmp(&(b != "tasks")).then_with(|| a.cmp(b)));
    Ok(ProjectDirInfo {
        dir_name,
        project_md_exists: dir.join("project.md").exists(),
        tasks_dir_exists: dir.join("tasks").is_dir(),
        tasks_dirs,
    })
}

/// Profundidad máxima al buscar carpetas `tasks` internas para evitar recorrer
/// repositorios enormes durante la inspección previa a crear `project.md`.
const MAX_TASKS_SEARCH_DEPTH: usize = 4;
/// Tope de directorios visitados en la búsqueda recursiva de `tasks`.
const MAX_TASKS_SEARCH_DIRS: usize = 500;

/// Busca carpetas llamadas `tasks` (sin distinguir mayúsculas) dentro de `dir`,
/// saltando carpetas ocultas y directorios de build/dependencias pesados.
/// Devuelve rutas relativas a `base` normalizadas con `/`.
fn collect_tasks_dirs(
    base: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<String>,
    visited: &mut usize,
) {
    if depth > MAX_TASKS_SEARCH_DEPTH || *visited >= MAX_TASKS_SEARCH_DIRS || out.len() >= 32 {
        return;
    }
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read_dir.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        if *visited >= MAX_TASKS_SEARCH_DIRS || out.len() >= 32 {
            return;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            continue;
        };
        if name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist" | "build") {
            continue;
        }
        *visited += 1;
        let Some(rel) = entry
            .path()
            .strip_prefix(base)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
        else {
            continue;
        };
        if name.eq_ignore_ascii_case("tasks") {
            // No se entra dentro de una carpeta `tasks` ya encontrada.
            out.push(rel);
            continue;
        }
        collect_tasks_dirs(base, &entry.path(), depth + 1, out, visited);
    }
}

/// Crea (o sobrescribe, solo con `overwrite = true`) `project.md` en la carpeta
/// indicada y crea `tasks/` si se solicita. Nunca sobrescribe sin confirmación.
pub fn create_project_md_impl(
    state: &mut AppState,
    input: CreateProjectMdInput,
) -> Result<CreateProjectMdResult, AppError> {
    let trimmed_path = input.dir_path.trim();
    if trimmed_path.is_empty() {
        return Err(AppError::InvalidInput {
            field: "dirPath".to_string(),
            reason: "la ruta de la carpeta está vacía".to_string(),
        });
    }

    let dir = Path::new(trimmed_path);
    let meta = fs::metadata(dir).map_err(|e| AppError::IoError {
        path: trimmed_path.to_string(),
        reason: e.to_string(),
    })?;
    if !meta.is_dir() {
        return Err(AppError::InvalidInput {
            field: "dirPath".to_string(),
            reason: format!("'{trimmed_path}' no es un directorio"),
        });
    }

    let dir_name = project_dir_name(dir)?;
    let nombre = input.nombre.trim();
    if nombre.is_empty() {
        return Err(AppError::InvalidInput {
            field: "nombre".to_string(),
            reason: "el nombre del proyecto está vacío".to_string(),
        });
    }
    if nombre.contains(['\r', '\n']) {
        return Err(AppError::InvalidInput {
            field: "nombre".to_string(),
            reason: "el nombre no puede contener saltos de línea".to_string(),
        });
    }

    let descripcion = input
        .descripcion
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(d) = descripcion {
        if d.contains(['\r', '\n']) {
            return Err(AppError::InvalidInput {
                field: "descripcion".to_string(),
                reason: "la descripción no puede contener saltos de línea".to_string(),
            });
        }
    }

    let creado = input
        .creado
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(c) = creado {
        if !frontmatter::is_valid_iso_date(c) {
            return Err(AppError::InvalidInput {
                field: "creado".to_string(),
                reason: format!("creado no es una fecha válida YYYY-MM-DD: {c}"),
            });
        }
    }

    let project_md = dir.join("project.md");
    let already_exists = project_md.exists();
    if already_exists && !input.overwrite {
        let current_hash = fs::read(&project_md)
            .map(|bytes| fs_utils::sha256_hex(&bytes))
            .unwrap_or_default();
        return Err(AppError::Conflict {
            path: project_md.display().to_string(),
            expected_hash: String::new(),
            current_hash,
        });
    }

    let text = render_project_md(nombre, descripcion, creado);
    let bytes = text.as_bytes();

    // Re-parsear con el parser real antes de escribir (Regla 7).
    let parsed = frontmatter::parse_project_file(bytes, &dir_name);
    if let Some(error) = parsed.project_file_error {
        return Err(AppError::IoError {
            path: project_md.display().to_string(),
            reason: format!("el project.md generado no es válido: {error}"),
        });
    }

    let tasks_dir = dir.join("tasks");
    let tasks_dir_existed = tasks_dir.is_dir();
    if input.create_tasks_dir && !tasks_dir_existed {
        fs::create_dir_all(&tasks_dir).map_err(|e| AppError::IoError {
            path: tasks_dir.display().to_string(),
            reason: e.to_string(),
        })?;
    }

    let hash = fs_utils::sha256_hex(bytes);
    state.register_self_write(&project_md, &hash);
    if let Err(e) = fs_utils::atomic_write_bytes(&project_md, bytes) {
        state.remove_self_write(&project_md);
        return Err(e);
    }

    if let Some(root) = state.config.root_dir.as_deref() {
        state.index = scanner::scan_workspace(Path::new(root))?;
    }

    Ok(CreateProjectMdResult {
        dir_path: trimmed_path.to_string(),
        dir_name,
        nombre: parsed.nombre,
        created_tasks_dir: input.create_tasks_dir && !tasks_dir_existed,
        overwritten: already_exists,
    })
}

fn project_dir_name(dir: &Path) -> Result<String, AppError> {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .ok_or_else(|| AppError::InvalidInput {
            field: "path".to_string(),
            reason: "no se pudo obtener el nombre de la carpeta".to_string(),
        })?;
    Ok(name.to_string())
}

/// Edita solo los campos gestionados de `<rootDir>/<projectId>/project.md`
/// (edición quirúrgica, hash optimista y escritura atómica). Conserva el resto
/// del archivo intacto y reescanea el índice al terminar.
pub fn update_project_md_impl(
    state: &mut AppState,
    input: UpdateProjectMdInput,
) -> Result<ProjectSummary, AppError> {
    let root_dir = state.config.root_dir.clone().ok_or_else(|| AppError::ConfigError {
        reason: "no hay carpeta raíz configurada".to_string(),
    })?;

    if !state
        .index
        .projects
        .iter()
        .any(|project| project.dir_name == input.project_id)
    {
        return Err(AppError::NotFound {
            target: input.project_id,
        });
    }

    let root = Path::new(&root_dir);
    let project_root = fs_utils::resolve_safe_child(root, &input.project_id)?;
    let project_md = project_root.join("project.md");
    if !project_md.is_file() {
        return Err(AppError::NotFound {
            target: input.project_id,
        });
    }

    let bytes = fs::read(&project_md).map_err(|e| AppError::IoError {
        path: project_md.display().to_string(),
        reason: e.to_string(),
    })?;

    let patch = ProjectPatch {
        nombre: Some(input.nombre),
        descripcion: Some(input.descripcion),
        creado: Some(input.creado),
    };
    let new_bytes = surgical_edit::patch_project_bytes(
        &bytes,
        "project.md",
        &input.expected_hash,
        &patch,
    )?;

    // Validación final con el parser real de `project.md` antes de escribir.
    let parsed = frontmatter::parse_project_file(&new_bytes, &input.project_id);
    if let Some(error) = parsed.project_file_error {
        return Err(AppError::InvalidFrontmatter {
            path: "project.md".to_string(),
            reason: error,
        });
    }

    let new_hash = fs_utils::sha256_hex(&new_bytes);
    state.register_self_write(&project_md, &new_hash);
    if let Err(err) = fs_utils::atomic_write_bytes(&project_md, &new_bytes) {
        state.remove_self_write(&project_md);
        return Err(err);
    }

    state.index = scanner::scan_workspace(root)?;
    state
        .index
        .projects
        .iter()
        .find(|project| project.dir_name == input.project_id)
        .map(|project| project.summary())
        .ok_or_else(|| AppError::NotFound {
            target: input.project_id,
        })
}

/// Elimina de forma segura la carpeta de un proyecto dentro de `rootDir`
/// (`<rootDir>/<projectId>/`) y devuelve los proyectos restantes.
/// Rechaza rutas absolutas, `..`, la raíz misma y carpetas sin `project.md`.
pub fn delete_project_dir_impl(
    state: &mut AppState,
    project_id: &str,
) -> Result<Vec<ProjectSummary>, AppError> {
    let root_dir = state.config.root_dir.clone().ok_or_else(|| AppError::ConfigError {
        reason: "no hay carpeta raíz configurada".to_string(),
    })?;

    let trimmed = project_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed == "_plantillas"
        || trimmed.starts_with('.')
        || trimmed.contains(['/', '\\'])
    {
        return Err(AppError::InvalidInput {
            field: "projectId".to_string(),
            reason: format!("identificador de proyecto inválido: '{project_id}'"),
        });
    }

    let root = Path::new(&root_dir);
    let target = fs_utils::resolve_safe_child(root, trimmed)?;
    let target_meta = fs::metadata(&target).map_err(|e| AppError::IoError {
        path: target.display().to_string(),
        reason: e.to_string(),
    })?;
    if !target_meta.is_dir() {
        return Err(AppError::NotFound {
            target: trimmed.to_string(),
        });
    }
    if !target.join("project.md").is_file() {
        return Err(AppError::InvalidInput {
            field: "projectId".to_string(),
            reason: format!("'{trimmed}' no es una carpeta de proyecto (falta project.md)"),
        });
    }

    let canonical_root = fs::canonicalize(root).map_err(|e| AppError::IoError {
        path: root.display().to_string(),
        reason: e.to_string(),
    })?;
    let canonical_target = fs::canonicalize(&target).map_err(|e| AppError::IoError {
        path: target.display().to_string(),
        reason: e.to_string(),
    })?;
    if canonical_target.parent() != Some(canonical_root.as_path()) {
        return Err(AppError::InvalidInput {
            field: "projectId".to_string(),
            reason: "la carpeta del proyecto debe ser hija directa de la raíz".to_string(),
        });
    }

    fs::remove_dir_all(&target).map_err(|e| AppError::IoError {
        path: target.display().to_string(),
        reason: e.to_string(),
    })?;
    state
        .self_write_cache
        .retain(|path, _| !path.starts_with(&canonical_target));

    state.index = scanner::scan_workspace(root)?;
    Ok(state.index.summaries())
}

/// Escala YAML simple y segura: deja texto plano cuando es inofensivo y lo
/// entrecomilla con escapes JSON/YAML cuando puede confundirse con sintaxis.
fn yaml_scalar(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let first = value.chars().next().unwrap_or('\0');
    let needs_quotes = value.is_empty()
        || value != value.trim()
        || matches!(lower.as_str(), "true" | "false" | "null" | "~")
        || value.parse::<f64>().is_ok()
        || matches!(
            first,
            '-' | '?'
                | ':'
                | ','
                | '['
                | ']'
                | '{'
                | '}'
                | '#'
                | '&'
                | '*'
                | '!'
                | '|'
                | '>'
                | '\''
                | '"'
                | '%'
                | '@'
                | '`'
        )
        || value.contains(": ")
        || value.contains(" #")
        || value.ends_with(':')
        || value.contains(['\t', '\r', '\n']);

    if !needs_quotes {
        return value.to_string();
    }

    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn render_project_md(nombre: &str, descripcion: Option<&str>, creado: Option<&str>) -> String {
    let mut out = String::from("---\n");
    out.push_str(&format!("nombre: {}\n", yaml_scalar(nombre)));
    if let Some(d) = descripcion {
        out.push_str(&format!("descripcion: {}\n", yaml_scalar(d)));
    }
    if let Some(c) = creado {
        out.push_str(&format!("creado: {}\n", yaml_scalar(c)));
    }
    out.push_str("---\n");
    out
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

#[tauri::command]
pub fn inspect_project_dir(path: String) -> Result<ProjectDirInfo, AppError> {
    inspect_project_dir_impl(&path)
}

#[tauri::command]
pub fn create_project_md(
    state: State<'_, Mutex<AppState>>,
    input: CreateProjectMdInput,
) -> Result<CreateProjectMdResult, AppError> {
    let mut guard = lock(&state)?;
    create_project_md_impl(&mut guard, input)
}

#[tauri::command]
pub fn update_project_md(
    state: State<'_, Mutex<AppState>>,
    input: UpdateProjectMdInput,
) -> Result<ProjectSummary, AppError> {
    let mut guard = lock(&state)?;
    update_project_md_impl(&mut guard, input)
}

#[tauri::command]
pub fn delete_project_dir(
    state: State<'_, Mutex<AppState>>,
    project_id: String,
) -> Result<Vec<ProjectSummary>, AppError> {
    let mut guard = lock(&state)?;
    delete_project_dir_impl(&mut guard, &project_id)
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
    use crate::models::{ThemePreference, UiPrefs};
    use crate::scanner::WorkspaceIndex;

    fn empty_state(root: Option<&Path>) -> AppState {
        AppState::new(
            AppConfig {
                root_dir: root.map(|p| p.display().to_string()),
                ui_prefs: UiPrefs {
                    selected_project_id: None,
                    theme: ThemePreference::System,
                },
            },
            WorkspaceIndex {
                projects: Vec::new(),
            },
        )
    }

    #[test]
    fn inspect_project_dir_detects_existing_project_md_and_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("Mi Proyecto");
        fs::create_dir_all(project_dir.join("tasks")).unwrap();
        fs::write(project_dir.join("project.md"), "---\nnombre: X\n---\n").unwrap();

        let info = inspect_project_dir_impl(project_dir.to_str().unwrap()).unwrap();
        assert_eq!(info.dir_name, "Mi Proyecto");
        assert!(info.project_md_exists);
        assert!(info.tasks_dir_exists);
        assert_eq!(info.tasks_dirs, vec!["tasks".to_string()]);
    }

    #[test]
    fn inspect_project_dir_detects_nested_tasks_dirs_and_ignores_heavy_folders() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("kartadocs");
        fs::create_dir_all(project_dir.join("docs").join("tasks")).unwrap();
        fs::create_dir_all(project_dir.join(".git").join("tasks")).unwrap();
        fs::create_dir_all(project_dir.join("node_modules").join("tasks")).unwrap();

        let info = inspect_project_dir_impl(project_dir.to_str().unwrap()).unwrap();
        assert!(!info.tasks_dir_exists);
        assert_eq!(info.tasks_dirs, vec!["docs/tasks".to_string()]);
    }

    #[test]
    fn create_project_md_writes_valid_frontmatter_and_tasks_dir() {
        let root = tempfile::tempdir().unwrap();
        let project_dir = root.path().join("mi-proyecto");
        fs::create_dir_all(&project_dir).unwrap();
        let mut state = empty_state(Some(root.path()));

        let result = create_project_md_impl(
            &mut state,
            CreateProjectMdInput {
                dir_path: project_dir.display().to_string(),
                nombre: "Mi Proyecto: Demo".into(),
                descripcion: Some("Descripción con # y: dos puntos".into()),
                creado: Some("2026-12-29".into()),
                create_tasks_dir: true,
                overwrite: false,
            },
        )
        .unwrap();

        assert_eq!(result.dir_name, "mi-proyecto");
        assert_eq!(result.nombre, "Mi Proyecto: Demo");
        assert!(result.created_tasks_dir);
        assert!(!result.overwritten);
        assert!(project_dir.join("tasks").is_dir());

        let bytes = fs::read(project_dir.join("project.md")).unwrap();
        let parsed = frontmatter::parse_project_file(&bytes, "mi-proyecto");
        assert_eq!(parsed.nombre, "Mi Proyecto: Demo");
        assert_eq!(
            parsed.descripcion.as_deref(),
            Some("Descripción con # y: dos puntos")
        );
        assert_eq!(parsed.creado.as_deref(), Some("2026-12-29"));
        assert_eq!(parsed.project_file_error, None);

        // El índice en memoria queda actualizado con el proyecto nuevo.
        assert!(state.index.projects.iter().any(|p| p.dir_name == "mi-proyecto"));
    }

    #[test]
    fn create_project_md_refuses_overwrite_without_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path();
        fs::write(project_dir.join("project.md"), "original\n").unwrap();
        let mut state = empty_state(None);

        let err = create_project_md_impl(
            &mut state,
            CreateProjectMdInput {
                dir_path: project_dir.display().to_string(),
                nombre: "Nuevo".into(),
                descripcion: None,
                creado: None,
                create_tasks_dir: false,
                overwrite: false,
            },
        )
        .unwrap_err();

        assert_eq!(err.code(), "CONFLICT");
        assert_eq!(
            fs::read_to_string(project_dir.join("project.md")).unwrap(),
            "original\n"
        );
        assert!(!project_dir.join("tasks").exists());
    }

    #[test]
    fn create_project_md_overwrites_when_confirmed_and_validates_date() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("p");
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join("project.md"), "original\n").unwrap();
        let mut state = empty_state(None);

        let invalid = create_project_md_impl(
            &mut state,
            CreateProjectMdInput {
                dir_path: project_dir.display().to_string(),
                nombre: "Nuevo".into(),
                descripcion: None,
                creado: Some("2026-02-30".into()),
                create_tasks_dir: false,
                overwrite: true,
            },
        )
        .unwrap_err();
        assert_eq!(invalid.code(), "INVALID_INPUT");

        let result = create_project_md_impl(
            &mut state,
            CreateProjectMdInput {
                dir_path: project_dir.display().to_string(),
                nombre: "Nuevo".into(),
                descripcion: None,
                creado: None,
                create_tasks_dir: false,
                overwrite: true,
            },
        )
        .unwrap();

        assert!(result.overwritten);
        assert!(!result.created_tasks_dir);
        let parsed = frontmatter::parse_project_file(
            &fs::read(project_dir.join("project.md")).unwrap(),
            "p",
        );
        assert_eq!(parsed.nombre, "Nuevo");
        assert_eq!(parsed.descripcion, None);
        assert_eq!(parsed.creado, None);
    }

    #[test]
    fn update_project_md_solo_cambia_metadatos_y_reescanea() {
        let root = tempfile::tempdir().unwrap();
        let project_dir = root.path().join("p1");
        fs::create_dir_all(project_dir.join("tasks")).unwrap();
        fs::write(
            project_dir.join("project.md"),
            "---\nnombre: Viejo\ndescripcion: Desc vieja\ncreado: 2026-12-25\nextra: x\n---\nCuerpo\n",
        )
        .unwrap();
        fs::write(
            project_dir.join("tasks").join("T-001-demo.md"),
            "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\ncreada: 2026-12-25\n---\nbody\n",
        )
        .unwrap();
        let mut state = empty_state(Some(root.path()));
        let summaries = scan_workspace_impl(&mut state).unwrap();
        let expected_hash = summaries[0].project_md_hash.clone();
        let counts_before = summaries[0].task_counts;

        let updated = update_project_md_impl(
            &mut state,
            UpdateProjectMdInput {
                project_id: "p1".to_string(),
                expected_hash,
                nombre: "Nuevo".to_string(),
                descripcion: "Desc nueva".to_string(),
                creado: "2026-12-29".to_string(),
            },
        )
        .unwrap();

        assert_eq!(updated.nombre, "Nuevo");
        assert_eq!(updated.descripcion.as_deref(), Some("Desc nueva"));
        assert_eq!(updated.creado.as_deref(), Some("2026-12-29"));
        assert_eq!(updated.task_counts, counts_before);
        assert_eq!(
            fs::read_to_string(project_dir.join("project.md")).unwrap(),
            "---\nnombre: Nuevo\ndescripcion: Desc nueva\ncreado: 2026-12-29\nextra: x\n---\nCuerpo\n"
        );
        assert_eq!(state.index.projects[0].nombre, "Nuevo");
        assert_eq!(state.index.projects[0].tasks.len(), 1);
    }

    #[test]
    fn update_project_md_rechaza_hash_obsoleto_sin_escribir() {
        let root = tempfile::tempdir().unwrap();
        let project_dir = root.path().join("p1");
        fs::create_dir_all(&project_dir).unwrap();
        let original = "---\nnombre: Viejo\n---\nbody\n";
        fs::write(project_dir.join("project.md"), original).unwrap();
        let mut state = empty_state(Some(root.path()));
        scan_workspace_impl(&mut state).unwrap();

        let err = update_project_md_impl(
            &mut state,
            UpdateProjectMdInput {
                project_id: "p1".to_string(),
                expected_hash: "hash-obsoleto".to_string(),
                nombre: "Nuevo".to_string(),
                descripcion: String::new(),
                creado: String::new(),
            },
        )
        .unwrap_err();

        assert_eq!(err.code(), "CONFLICT");
        assert_eq!(
            fs::read_to_string(project_dir.join("project.md")).unwrap(),
            original
        );
    }

    #[test]
    fn delete_project_dir_elimina_carpeta_y_actualiza_indice() {
        let root = tempfile::tempdir().unwrap();
        for name in ["p1", "p2"] {
            let dir = root.path().join(name);
            fs::create_dir_all(dir.join("tasks")).unwrap();
            fs::write(dir.join("project.md"), format!("---\nnombre: {name}\n---\n")).unwrap();
        }
        let mut state = empty_state(Some(root.path()));
        scan_workspace_impl(&mut state).unwrap();

        let remaining = delete_project_dir_impl(&mut state, "p1").unwrap();

        assert!(!root.path().join("p1").exists());
        assert!(root.path().join("p2").join("project.md").is_file());
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].dir_name, "p2");
        assert_eq!(state.index.projects.len(), 1);
    }

    #[test]
    fn delete_project_dir_rechaza_traversal_y_carpetas_sin_project_md() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("sin-marcador")).unwrap();
        fs::write(root.path().join("sin-marcador").join("notas.md"), "no es proyecto").unwrap();
        let outside = root.path().parent().unwrap().join("markboard-outside-test");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("project.md"), "---\n---\n").unwrap();
        let mut state = empty_state(Some(root.path()));
        scan_workspace_impl(&mut state).unwrap();

        let err = delete_project_dir_impl(&mut state, "../markboard-outside-test").unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
        assert!(outside.join("project.md").is_file());

        let err = delete_project_dir_impl(&mut state, "sin-marcador").unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
        assert!(root.path().join("sin-marcador").is_dir());
        let _ = fs::remove_dir_all(&outside);
    }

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
