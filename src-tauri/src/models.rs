//! Tipos de dominio y DTOs compartidos entre Rust y Angular.
//!
//! Todos los structs se serializan con `camelCase` (contrato IPC, §3.2 de
//! `docs/architecture.md`). Los enums se serializan con sus literales exactos
//! (`snake_case`), tal y como los espera el frontend.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// Estado de una tarea en el tablero Kanban.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pendiente,
    EnCurso,
    EnRevision,
    Hecha,
}

/// Prioridad de una tarea.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskPriority {
    Baja,
    Media,
    Alta,
}

/// Estilo de salto de línea dominante de un archivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EolStyle {
    Lf,
    Crlf,
}

/// Preferencia de tema de la interfaz.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemePreference {
    System,
    Light,
    Dark,
}

/// Preferencias de UI persistidas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPrefs {
    pub selected_project_id: Option<String>,
    pub theme: ThemePreference,
}

/// Configuración global de la aplicación (persistida en `config.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub root_dir: Option<String>,
    pub ui_prefs: UiPrefs,
}

/// Conteo de tareas por estado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCounts {
    pub pendiente: u32,
    pub en_curso: u32,
    pub en_revision: u32,
    pub hecha: u32,
}

impl Default for TaskCounts {
    fn default() -> Self {
        Self {
            pendiente: 0,
            en_curso: 0,
            en_revision: 0,
            hecha: 0,
        }
    }
}

/// Resumen de un proyecto (subcarpeta con `project.md` bajo `rootDir`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    /// Igual a `dirName` (único dentro de `rootDir`).
    pub id: String,
    /// De `project.md` o fallback a `dirName`.
    pub nombre: String,
    pub descripcion: Option<String>,
    /// Fecha `YYYY-MM-DD` declarada en `project.md`, si existe.
    pub creado: Option<String>,
    pub dir_name: String,
    /// SHA-256 de los bytes crudos de `project.md` (edición optimista).
    pub project_md_hash: String,
    pub task_counts: TaskCounts,
    /// Cantidad de `TaskErrorItem` + 1 si `project_file_error` no es `null`.
    pub error_count: u32,
    pub project_file_error: Option<String>,
}

/// Comentario rápido de una tarea, guardado en el cuerpo bajo `## Comentarios`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    /// Marca de tiempo `YYYY-MM-DD HH:mm` de creación del comentario.
    pub timestamp: String,
    /// Texto del comentario (una sola línea).
    pub text: String,
}

/// Tarea válida leída desde `<proyecto>/tasks/*.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    pub id: String,
    pub titulo: String,
    pub estado: TaskStatus,
    pub prioridad: TaskPriority,
    pub creada: Option<String>,
    /// Ruta relativa al proyecto, siempre con `/` (ej. `tasks/T-001-demo.md`).
    pub ruta: String,
    pub file_name: String,
    /// SHA-256 hex en minúsculas sobre los bytes crudos del archivo.
    pub hash: String,
    /// Cuerpo sin el bloque de frontmatter.
    pub body: String,
    /// Comentarios rápidos extraídos de la sección `## Comentarios` (en orden).
    pub comentarios: Vec<TaskComment>,
    pub has_bom: bool,
    pub eol: EolStyle,
}

/// Error de lectura de un archivo de tareas (no editable).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskErrorItem {
    pub ruta: String,
    pub file_name: String,
    pub hash: String,
    /// Uno de `INVALID_FRONTMATTER` o `DUPLICATE_TASK_ID`.
    pub code: String,
    pub message: String,
    pub duplicate_id: Option<String>,
}

/// Resultado de listar las tareas de un proyecto.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTasksResult {
    pub project: ProjectSummary,
    pub tasks: Vec<TaskItem>,
    pub errors: Vec<TaskErrorItem>,
}

/// Entrada para crear una tarea.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub project_id: String,
    pub titulo: String,
    pub estado: Option<TaskStatus>,
    pub prioridad: Option<TaskPriority>,
    pub body: Option<String>,
}

/// Entrada para cambiar solo el estado de una tarea.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskStatusInput {
    pub project_id: String,
    pub task_id: String,
    pub expected_hash: String,
    pub estado: TaskStatus,
}

/// Entrada para editar campos de una tarea (solo los presentes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskInput {
    pub project_id: String,
    pub task_id: String,
    pub expected_hash: String,
    pub titulo: Option<String>,
    pub estado: Option<TaskStatus>,
    pub prioridad: Option<TaskPriority>,
    pub body: Option<String>,
}

/// Entrada para añadir un comentario rápido a una tarea.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddTaskCommentInput {
    pub project_id: String,
    pub task_id: String,
    pub expected_hash: String,
    /// Texto del comentario (se normaliza a una sola línea).
    pub texto: String,
    /// Marca de tiempo `YYYY-MM-DD HH:mm` (generada por el frontend en hora local).
    pub timestamp: String,
}

/// Entrada para eliminar un comentario rápido de una tarea.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveTaskCommentInput {
    pub project_id: String,
    pub task_id: String,
    pub expected_hash: String,
    /// Índice del comentario dentro de `TaskItem.comentarios`.
    pub index: usize,
}

/// Información de una carpeta candidata a proyecto antes de crear `project.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDirInfo {
    pub dir_name: String,
    pub project_md_exists: bool,
    /// `true` solo si existe `<carpeta>/tasks/` en la raíz (carpeta que escanea MarkBoard).
    pub tasks_dir_exists: bool,
    /// Carpetas llamadas `tasks` encontradas en la raíz o en subcarpetas, con
    /// rutas relativas normalizadas con `/` (ej. `tasks`, `docs/tasks`).
    pub tasks_dirs: Vec<String>,
}

/// Entrada para crear `project.md` en una carpeta elegida por el usuario.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectMdInput {
    pub dir_path: String,
    pub nombre: String,
    pub descripcion: Option<String>,
    pub creado: Option<String>,
    pub create_tasks_dir: bool,
    pub overwrite: bool,
}

/// Resultado de crear (o sobrescribir) `project.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectMdResult {
    pub dir_path: String,
    pub dir_name: String,
    pub nombre: String,
    pub created_tasks_dir: bool,
    pub overwritten: bool,
}

/// Entrada para editar solo los metadatos de `project.md`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectMdInput {
    pub project_id: String,
    pub expected_hash: String,
    pub nombre: String,
    /// Cadena vacía elimina el campo `descripcion`.
    pub descripcion: String,
    /// Cadena vacía elimina el campo `creado`; si no, fecha `YYYY-MM-DD`.
    pub creado: String,
}

/// Resumen de una plantilla de prompt (`_plantillas/*.md`), Fase 3.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSummary {
    /// Nombre de archivo sin `.md` (identificador de plantilla).
    pub id: String,
    pub file_name: String,
    /// Variables `{{nombre}}` detectadas, en orden de primera aparición y sin duplicados.
    pub variables: Vec<String>,
}

/// Entrada para renderizar un prompt resolviendo variables de plantilla.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPromptInput {
    pub project_id: String,
    pub task_id: String,
    pub template_id: String,
    /// Valores de las variables personalizadas (clave = nombre de variable).
    pub values: HashMap<String, String>,
}

// --- Eventos Tauri de Fase 4 (docs/architecture.md §3.4) -------------------

/// Nombre del evento emitido tras aplicar cambios externos reales.
pub const WORKSPACE_CHANGED_EVENT: &str = "markboard://workspace-changed";

/// Nombre del evento emitido ante errores no recuperables del watcher.
pub const WATCHER_ERROR_EVENT: &str = "markboard://watcher-error";

/// Tipo de cambio notificado en `markboard://workspace-changed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceChangeKind {
    Incremental,
    Rescan,
}

/// Payload de `markboard://workspace-changed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedPayload {
    pub kind: WorkspaceChangeKind,
    pub affected_projects: Vec<String>,
}

/// Payload de `markboard://watcher-error`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherErrorPayload {
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_changed_payload_serializa_incremental() {
        let payload = WorkspaceChangedPayload {
            kind: WorkspaceChangeKind::Incremental,
            affected_projects: vec!["proyecto-a".to_string()],
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "incremental",
                "affectedProjects": ["proyecto-a"]
            })
        );
    }

    #[test]
    fn workspace_changed_payload_serializa_rescan() {
        let payload = WorkspaceChangedPayload {
            kind: WorkspaceChangeKind::Rescan,
            affected_projects: vec!["proyecto-a".to_string(), "proyecto-b".to_string()],
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "rescan",
                "affectedProjects": ["proyecto-a", "proyecto-b"]
            })
        );
    }

    #[test]
    fn watcher_error_payload_serializa_message() {
        let payload = WatcherErrorPayload {
            message: "Watcher detenido".to_string(),
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json, serde_json::json!({ "message": "Watcher detenido" }));
    }

    #[test]
    fn constantes_de_eventos_coinciden_con_el_contrato() {
        assert_eq!(WORKSPACE_CHANGED_EVENT, "markboard://workspace-changed");
        assert_eq!(WATCHER_ERROR_EVENT, "markboard://watcher-error");
    }
}
