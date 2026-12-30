//! Escáner del workspace: reconstruye el índice en memoria desde disco.
//!
//! - Solo se consideran subcarpetas directas de `rootDir` que contengan
//!   `project.md` (se excluyen `_plantillas` y carpetas que empiezan por `.`).
//! - Solo se leen archivos `.md` directos dentro de `<proyecto>/tasks/`.
//! - Cada tarea guarda su `ruta` relativa al proyecto **siempre con `/`**
//!   (Regla 8) y el `hash` SHA-256 de sus bytes crudos.
//! - Se detectan colisiones de `id` dentro de cada proyecto (Regla 6).

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use crate::error::AppError;
use crate::frontmatter::{parse_project_file, parse_task_file};
use crate::fs_utils::{self, split_bom_and_detect_eol, split_frontmatter};
use crate::models::{ProjectSummary, TaskCounts, TaskErrorItem, TaskItem, TaskPriority, TaskStatus};

/// Índice completo del workspace reconstruido desde disco.
#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceIndex {
    /// Proyectos ordenados por `nombre` (insensible a mayúsculas) y luego
    /// por `dir_name`.
    pub projects: Vec<ProjectIndex>,
}

/// Índice en memoria de un único proyecto.
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectIndex {
    pub dir_name: String,
    pub nombre: String,
    pub descripcion: Option<String>,
    pub creado: Option<String>,
    pub project_md_hash: String,
    /// Tareas válidas, ordenadas por `prioridad` y luego por `id`.
    pub tasks: Vec<TaskItem>,
    /// Errores (frontmatter inválido y colisiones de `id`).
    pub errors: Vec<TaskErrorItem>,
    pub project_file_error: Option<String>,
    pub task_counts: TaskCounts,
}

impl ProjectIndex {
    /// Resumen del proyecto según el contrato IPC (§3.2 de `docs/architecture.md`).
    pub fn summary(&self) -> ProjectSummary {
        ProjectSummary {
            id: self.dir_name.clone(),
            nombre: self.nombre.clone(),
            descripcion: self.descripcion.clone(),
            creado: self.creado.clone(),
            dir_name: self.dir_name.clone(),
            project_md_hash: self.project_md_hash.clone(),
            task_counts: self.task_counts,
            error_count: self.errors.len() as u32
                + if self.project_file_error.is_some() {
                    1
                } else {
                    0
                },
            project_file_error: self.project_file_error.clone(),
        }
    }
}

impl WorkspaceIndex {
    /// Resúmenes de todos los proyectos (para `list_projects` / `scan_workspace`).
    pub fn summaries(&self) -> Vec<ProjectSummary> {
        self.projects.iter().map(ProjectIndex::summary).collect()
    }
}

/// Reconstruye el índice completo desde `root_dir`.
pub fn scan_workspace(root_dir: &Path) -> Result<WorkspaceIndex, AppError> {
    let read_dir = fs::read_dir(root_dir).map_err(|e| AppError::IoError {
        path: root_dir.display().to_string(),
        reason: e.to_string(),
    })?;

    let mut projects = Vec::new();

    for entry in read_dir {
        let entry = entry.map_err(|e| AppError::IoError {
            path: root_dir.display().to_string(),
            reason: e.to_string(),
        })?;
        let file_type = entry.file_type().map_err(|e| AppError::IoError {
            path: entry.path().display().to_string(),
            reason: e.to_string(),
        })?;
        if !file_type.is_dir() {
            continue;
        }

        let Some(dir_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        // Excluir `_plantillas` (Fase 3) y carpetas ocultas.
        if dir_name == "_plantillas" || dir_name.starts_with('.') {
            continue;
        }

        let project_dir = entry.path();
        if !project_dir.join("project.md").is_file() {
            continue;
        }

        projects.push(scan_project(&project_dir, &dir_name)?);
    }

    projects.sort_by(|a, b| {
        a.nombre
            .to_lowercase()
            .cmp(&b.nombre.to_lowercase())
            .then_with(|| a.dir_name.cmp(&b.dir_name))
    });

    Ok(WorkspaceIndex { projects })
}

/// Escanea un único proyecto: lee `project.md` y las tareas de `tasks/`.
fn scan_project(project_dir: &Path, dir_name: &str) -> Result<ProjectIndex, AppError> {
    let project_md = project_dir.join("project.md");
    let project_bytes = fs::read(&project_md).map_err(|e| AppError::IoError {
        path: project_md.display().to_string(),
        reason: e.to_string(),
    })?;
    let project_md_hash = fs_utils::sha256_hex(&project_bytes);
    let parsed = parse_project_file(&project_bytes, dir_name);

    // Garantiza `tasks/` y migra automáticamente tareas legadas de `docs/tasks/`
    // antes de leer las tareas del proyecto.
    ensure_tasks_and_migrate_legacy(project_dir);

    let mut tasks = Vec::new();
    let mut errors = Vec::new();

    let tasks_dir = project_dir.join("tasks");
    if tasks_dir.is_dir() {
        let mut entries = fs::read_dir(&tasks_dir)
            .map_err(|e| AppError::IoError {
                path: tasks_dir.display().to_string(),
                reason: e.to_string(),
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::IoError {
                path: tasks_dir.display().to_string(),
                reason: e.to_string(),
            })?;
        // Orden determinista por nombre de archivo.
        entries.sort_by_key(|e| e.file_name());

        for entry in entries {
            let file_type = entry.file_type().map_err(|e| AppError::IoError {
                path: entry.path().display().to_string(),
                reason: e.to_string(),
            })?;
            if !file_type.is_file() {
                continue;
            }

            let Some(file_name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if !file_name.to_ascii_lowercase().ends_with(".md") {
                continue;
            }

            let path = entry.path();
            let bytes = fs::read(&path).map_err(|e| AppError::IoError {
                path: path.display().to_string(),
                reason: e.to_string(),
            })?;

            // Ruta relativa al proyecto, siempre con `/` (Regla 8).
            let ruta = format!("tasks/{file_name}");
            match parse_task_file(&bytes, &ruta, &file_name) {
                Ok(task) => tasks.push(task),
                Err(err_item) => errors.push(err_item),
            }
        }
    }

    // Detección de colisiones de `id` (Regla 6): todos los archivos con un `id`
    // repetido pasan a `errors`.
    let mut counts: HashMap<String, usize> = HashMap::new();
    for t in &tasks {
        *counts.entry(t.id.clone()).or_insert(0) += 1;
    }

    let mut valid = Vec::new();
    for t in tasks {
        if counts.get(&t.id).copied().unwrap_or(0) > 1 {
            errors.push(TaskErrorItem {
                ruta: t.ruta,
                file_name: t.file_name,
                hash: t.hash,
                code: "DUPLICATE_TASK_ID".to_string(),
                message: format!("id de tarea duplicado: {}", t.id),
                duplicate_id: Some(t.id),
            });
        } else {
            valid.push(t);
        }
    }

    valid.sort_by(|a, b| {
        priority_rank(a.prioridad)
            .cmp(&priority_rank(b.prioridad))
            .then_with(|| compare_task_ids(&a.id, &b.id))
    });

    let task_counts = count_tasks(&valid);

    Ok(ProjectIndex {
        dir_name: dir_name.to_string(),
        nombre: parsed.nombre,
        descripcion: parsed.descripcion,
        creado: parsed.creado,
        project_md_hash,
        tasks: valid,
        errors,
        project_file_error: parsed.project_file_error,
        task_counts,
    })
}

/// Asegura `<proyecto>/tasks/` y migra automáticamente las tareas encontradas
/// en `<proyecto>/docs/tasks/*.md` a `tasks/`, adaptando los campos legados
/// (`title`, `status`, `priority`) al esquema MarkBoard. Mejor esfuerzo: los
/// archivos que no son tareas o que ya colisionan se dejan intactos.
fn ensure_tasks_and_migrate_legacy(project_dir: &Path) {
    let tasks_dir = project_dir.join("tasks");
    if fs::create_dir_all(&tasks_dir).is_err() {
        return;
    }

    let docs_tasks = project_dir.join("docs").join("tasks");
    if !docs_tasks.is_dir() {
        return;
    }
    let Ok(read_dir) = fs::read_dir(&docs_tasks) else {
        return;
    };
    let mut entries: Vec<_> = read_dir.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Some(file_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !file_name.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        let source = entry.path();
        let Ok(bytes) = fs::read(&source) else {
            continue;
        };
        let Some(converted) = convert_legacy_task(&bytes, &file_name) else {
            continue;
        };
        let dest = tasks_dir.join(&file_name);
        if dest.exists() {
            // Nunca sobrescribir una tarea existente en `tasks/`.
            continue;
        }
        if fs_utils::atomic_write_bytes(&dest, &converted).is_err() {
            continue;
        }
        if fs::remove_file(&source).is_err() {
            // Rollback si no se pudo completar el movimiento.
            let _ = fs::remove_file(&dest);
        }
    }
}

/// Convierte el frontmatter de una tarea legada (formato KartaDocs:
/// `title`/`status`/`priority`) al esquema MarkBoard preservando el resto de
/// líneas, campos desconocidos, comentarios inline, EOL, BOM y cuerpo.
/// Devuelve `None` si el archivo no es una tarea o no pasa la validación real.
fn convert_legacy_task(bytes: &[u8], file_name: &str) -> Option<Vec<u8>> {
    let (has_bom, _eol, text) = split_bom_and_detect_eol(bytes).ok()?;
    let parts = split_frontmatter(text).ok()?;

    let mut has_id = false;
    let mut has_titulo = false;
    let mut has_estado = false;
    let mut new_lines = Vec::with_capacity(parts.frontmatter_lines.len());

    for line in &parts.frontmatter_lines {
        let (line_no_eol, eol) = split_line_eol(line);
        let Some((colon_idx, key)) = top_level_key(line_no_eol) else {
            new_lines.push((*line).to_string());
            continue;
        };
        let rest = &line_no_eol[colon_idx + 1..];
        match key {
            "id" => {
                has_id = true;
                new_lines.push((*line).to_string());
            }
            "titulo" => {
                has_titulo = true;
                new_lines.push((*line).to_string());
            }
            "title" => {
                has_titulo = true;
                new_lines.push(format!("titulo:{rest}{eol}"));
            }
            "estado" => {
                has_estado = true;
                new_lines.push((*line).to_string());
            }
            "status" => {
                has_estado = true;
                let mapped = map_status_value(rest)?;
                new_lines.push(format!("estado:{mapped}{eol}"));
            }
            "priority" => {
                let mapped = map_priority_value(rest)?;
                new_lines.push(format!("prioridad:{mapped}{eol}"));
            }
            _ => new_lines.push((*line).to_string()),
        }
    }

    if !(has_id && has_titulo && has_estado) {
        return None;
    }

    let mut out = Vec::new();
    if has_bom {
        out.extend_from_slice(&fs_utils::UTF8_BOM);
    }
    out.extend_from_slice(parts.open_delim.as_bytes());
    for line in &new_lines {
        out.extend_from_slice(line.as_bytes());
    }
    out.extend_from_slice(parts.close_delim.as_bytes());
    out.extend_from_slice(parts.body.as_bytes());

    // Re-parseo obligatorio con el parser real antes de mover el archivo.
    let ruta = format!("tasks/{file_name}");
    parse_task_file(&out, &ruta, file_name).ok()?;
    Some(out)
}

fn split_line_eol(line: &str) -> (&str, &str) {
    if let Some(rest) = line.strip_suffix("\r\n") {
        (rest, "\r\n")
    } else if let Some(rest) = line.strip_suffix('\n') {
        (rest, "\n")
    } else {
        (line, "")
    }
}

fn top_level_key(line: &str) -> Option<(usize, &str)> {
    if line.is_empty() || line.starts_with([' ', '\t', '#', '-']) {
        return None;
    }
    let colon = line.find(':')?;
    let key = line[..colon].trim();
    if key.is_empty() {
        return None;
    }
    Some((colon, key))
}

/// Separa el comentario inline (`#` fuera de comillas y precedido de espacio).
fn split_inline_comment(s: &str) -> (&str, &str) {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut prev_ws = true;
    for (idx, ch) in s.char_indices() {
        if escaped {
            escaped = false;
            prev_ws = ch.is_whitespace();
            continue;
        }
        match quote {
            Some(q) => {
                if q == '"' && ch == '\\' {
                    escaped = true;
                } else if ch == q {
                    quote = None;
                }
            }
            None => {
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                } else if ch == '#' && prev_ws {
                    return (&s[..idx], &s[idx..]);
                }
            }
        }
        prev_ws = ch.is_whitespace();
    }
    (s, "")
}

fn map_value_with(rest: &str, mapper: fn(&str) -> Option<&'static str>) -> Option<String> {
    let (value_part, comment) = split_inline_comment(rest);
    let trimmed = value_part.trim();
    let lead_len = value_part.len() - value_part.trim_start().len();
    let lead = &value_part[..lead_len];
    let trailing = &value_part[lead_len + trimmed.len()..];
    let token = trimmed.trim_matches(['"', '\'']);
    let mapped = mapper(token)?;
    Some(format!("{lead}{mapped}{trailing}{comment}"))
}

fn map_status_value(rest: &str) -> Option<String> {
    map_value_with(rest, |v| match v.to_ascii_lowercase().as_str() {
        "todo" | "pending" | "pendiente" => Some("pendiente"),
        "doing" | "in_progress" | "in-progress" | "en_curso" => Some("en_curso"),
        "review" | "in_review" | "in-review" | "en_revision" => Some("en_revision"),
        "done" | "completed" | "hecha" => Some("hecha"),
        _ => None,
    })
}

fn map_priority_value(rest: &str) -> Option<String> {
    map_value_with(rest, |v| match v.to_ascii_lowercase().as_str() {
        "high" | "alta" => Some("alta"),
        "medium" | "media" => Some("media"),
        "low" | "baja" => Some("baja"),
        _ => None,
    })
}

/// Siguiente `id` disponible (`T-NNN`) según docs/formato.md §4.4, incluyendo
/// los `id` presentes en `errors` con código `DUPLICATE_TASK_ID`.
pub fn next_task_id(project: &ProjectIndex) -> String {
    let mut max: Option<u64> = None;
    let mut consider = |id: &str| {
        if let Some(n) = parse_t_nnn(id) {
            max = Some(max.map_or(n, |m| m.max(n)));
        }
    };

    for t in &project.tasks {
        consider(&t.id);
    }
    for e in &project.errors {
        if e.code == "DUPLICATE_TASK_ID" {
            if let Some(dup) = &e.duplicate_id {
                consider(dup);
            }
        }
    }

    let next = max.map_or(1, |m| m + 1);
    format!("T-{next:03}")
}

fn priority_rank(p: TaskPriority) -> u8 {
    match p {
        TaskPriority::Alta => 0,
        TaskPriority::Media => 1,
        TaskPriority::Baja => 2,
    }
}

/// Extrae el entero de un `id` con formato `T-<dígitos>` (para orden natural).
fn parse_t_nnn(id: &str) -> Option<u64> {
    let digits = id.strip_prefix("T-")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u64>().ok()
}

/// Ordena dos `id`: numérico para `T-NNN`, lexicográfico en otro caso.
fn compare_task_ids(a: &str, b: &str) -> std::cmp::Ordering {
    match (parse_t_nnn(a), parse_t_nnn(b)) {
        (Some(na), Some(nb)) => na.cmp(&nb).then_with(|| a.cmp(b)),
        _ => a.cmp(b),
    }
}

fn count_tasks(tasks: &[TaskItem]) -> TaskCounts {
    let mut counts = TaskCounts::default();
    for t in tasks {
        match t.estado {
            TaskStatus::Pendiente => counts.pendiente += 1,
            TaskStatus::EnCurso => counts.en_curso += 1,
            TaskStatus::EnRevision => counts.en_revision += 1,
            TaskStatus::Hecha => counts.hecha += 1,
        }
    }
    counts
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{TaskPriority, TaskStatus};

    /// Escribe `content` en `root/<rel>`, creando los directorios intermedios.
    fn write(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn task_file(id: &str, estado: &str, prioridad: &str) -> String {
        format!(
            "---\nid: {id}\ntitulo: Titulo de {id}\nestado: {estado}\nprioridad: {prioridad}\ncreada: 2026-12-25\n---\n## Objetivo\nbody\n"
        )
    }

    #[test]
    fn scan_project_without_frontmatter() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "mi-proyecto/project.md", "Notas libres\n");
        let index = scan_workspace(dir.path()).unwrap();

        assert_eq!(index.projects.len(), 1);
        let summary = index.projects[0].summary();
        assert_eq!(summary.id, "mi-proyecto");
        assert_eq!(summary.nombre, "mi-proyecto");
        assert_eq!(summary.project_file_error, None);
        assert_eq!(summary.error_count, 0);
    }

    #[test]
    fn scan_project_with_broken_yaml_reports_error() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "mi-proyecto/project.md", "---\nnombre: [roto\n");
        let index = scan_workspace(dir.path()).unwrap();

        let project = &index.projects[0];
        assert_eq!(project.nombre, "mi-proyecto");
        assert!(project.project_file_error.is_some());
        assert_eq!(project.summary().error_count, 1);
    }

    #[test]
    fn scan_reads_tasks_and_normalizes_ruta() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\nnombre: Proyecto\n---\n");
        write(dir.path(), "p/tasks/T-001-demo.md", &task_file("T-001", "pendiente", "media"));
        let index = scan_workspace(dir.path()).unwrap();

        let project = &index.projects[0];
        assert_eq!(project.tasks.len(), 1);
        let task = &project.tasks[0];
        assert_eq!(task.ruta, "tasks/T-001-demo.md");
        assert!(!task.ruta.contains('\\'));
        assert_eq!(task.file_name, "T-001-demo.md");
        assert_eq!(project.task_counts.pendiente, 1);
    }

    #[test]
    fn scan_ignores_non_md_and_subdirs_in_tasks() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        write(dir.path(), "p/tasks/T-001-demo.md", &task_file("T-001", "pendiente", "media"));
        write(dir.path(), "p/tasks/notas.txt", "no md");
        write(dir.path(), "p/tasks/nested/T-002.md", &task_file("T-002", "pendiente", "media"));
        let index = scan_workspace(dir.path()).unwrap();

        assert_eq!(index.projects[0].tasks.len(), 1);
    }

    #[test]
    fn scan_excludes_plantillas_and_hidden_folders() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "_plantillas/project.md", "no");
        write(dir.path(), ".oculto/project.md", "no");
        write(dir.path(), "real/project.md", "sí");
        let index = scan_workspace(dir.path()).unwrap();

        let names: Vec<&str> = index.projects.iter().map(|p| p.dir_name.as_str()).collect();
        assert_eq!(names, vec!["real"]);
    }

    #[test]
    fn scan_requires_project_md() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "sin-marcador/tasks/T-001.md", &task_file("T-001", "pendiente", "media"));
        let index = scan_workspace(dir.path()).unwrap();
        assert!(index.projects.is_empty());
    }

    #[test]
    fn scan_detects_duplicate_ids() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        write(dir.path(), "p/tasks/a.md", &task_file("T-001", "pendiente", "media"));
        write(dir.path(), "p/tasks/b.md", &task_file("T-001", "hecha", "alta"));
        write(dir.path(), "p/tasks/c.md", &task_file("T-002", "pendiente", "baja"));
        let index = scan_workspace(dir.path()).unwrap();

        let project = &index.projects[0];
        assert_eq!(project.tasks.len(), 1);
        assert_eq!(project.tasks[0].id, "T-002");
        assert_eq!(project.errors.len(), 2);
        for e in &project.errors {
            assert_eq!(e.code, "DUPLICATE_TASK_ID");
            assert_eq!(e.duplicate_id.as_deref(), Some("T-001"));
        }
        assert_eq!(project.summary().error_count, 2);
    }

    #[test]
    fn scan_sorts_tasks_by_priority_then_id() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        write(dir.path(), "p/tasks/baja.md", &task_file("T-001", "pendiente", "baja"));
        write(dir.path(), "p/tasks/alta.md", &task_file("T-002", "pendiente", "alta"));
        write(dir.path(), "p/tasks/media.md", &task_file("T-003", "pendiente", "media"));
        write(dir.path(), "p/tasks/alta2.md", &task_file("T-004", "pendiente", "alta"));
        let index = scan_workspace(dir.path()).unwrap();

        let ids: Vec<&str> = index.projects[0].tasks.iter().map(|t| t.id.as_str()).collect();
        // alta (T-002, T-004) antes que media (T-003) antes que baja (T-001).
        assert_eq!(ids, vec!["T-002", "T-004", "T-003", "T-001"]);
    }

    #[test]
    fn next_task_id_uses_max_t_nnn_including_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        write(dir.path(), "p/tasks/a.md", &task_file("T-005", "pendiente", "media"));
        write(dir.path(), "p/tasks/b.md", &task_file("T-005", "hecha", "alta"));
        let index = scan_workspace(dir.path()).unwrap();
        let project = &index.projects[0];

        // T-005 colisiona (va a errors) y se tiene en cuenta.
        assert_eq!(next_task_id(project), "T-006");
    }

    #[test]
    fn next_task_id_is_t001_when_no_tasks() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        let index = scan_workspace(dir.path()).unwrap();
        assert_eq!(next_task_id(&index.projects[0]), "T-001");
    }

    #[test]
    fn next_task_id_ignores_non_t_nnn_ids() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        // id que no sigue el patrón T-<dígitos>.
        write(
            dir.path(),
            "p/tasks/x.md",
            "---\nid: FEATURE-42\ntitulo: X\nestado: pendiente\n---\nbody\n",
        );
        let index = scan_workspace(dir.path()).unwrap();
        assert_eq!(next_task_id(&index.projects[0]), "T-001");
    }

    #[test]
    fn task_priority_defaults_media_via_scan() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        write(
            dir.path(),
            "p/tasks/x.md",
            "---\nid: T-001\ntitulo: X\nestado: hecha\n---\nbody\n",
        );
        let index = scan_workspace(dir.path()).unwrap();
        let task = &index.projects[0].tasks[0];
        assert_eq!(task.prioridad, TaskPriority::Media);
        assert_eq!(task.estado, TaskStatus::Hecha);
    }

    #[test]
    fn scan_creates_tasks_dir_when_missing() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\nnombre: P\n---\n");

        let index = scan_workspace(dir.path()).unwrap();
        assert_eq!(index.projects.len(), 1);
        assert!(dir.path().join("p").join("tasks").is_dir());
    }

    #[test]
    fn scan_migrates_legacy_docs_tasks_and_preserves_extra_fields() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\nnombre: P\n---\n");
        let legacy = "---\nid: F1-01\ntitle: Inicializar proyecto\nphase: 1-nucleo\nstatus: todo\npriority: high\ndepends_on: []\ntags: [scaffold, tauri]\n---\n\n## Objetivo\nBody intacto.\n";
        write(dir.path(), "p/docs/tasks/F1-01-scaffold.md", legacy);
        write(dir.path(), "p/docs/tasks/README.md", "# Tareas\n\nSin frontmatter.\n");

        let index = scan_workspace(dir.path()).unwrap();
        let project = &index.projects[0];
        assert_eq!(project.tasks.len(), 1);
        assert_eq!(project.errors.len(), 0);
        let task = &project.tasks[0];
        assert_eq!(task.id, "F1-01");
        assert_eq!(task.titulo, "Inicializar proyecto");
        assert_eq!(task.estado, TaskStatus::Pendiente);
        assert_eq!(task.prioridad, TaskPriority::Alta);
        assert_eq!(task.ruta, "tasks/F1-01-scaffold.md");

        assert!(dir.path().join("p/tasks/F1-01-scaffold.md").is_file());
        assert!(!dir.path().join("p/docs/tasks/F1-01-scaffold.md").exists());
        assert!(dir.path().join("p/docs/tasks/README.md").is_file());

        let migrated = fs::read_to_string(dir.path().join("p/tasks/F1-01-scaffold.md")).unwrap();
        assert!(migrated.contains("titulo: Inicializar proyecto\n"));
        assert!(migrated.contains("estado: pendiente\n"));
        assert!(migrated.contains("prioridad: alta\n"));
        assert!(migrated.contains("phase: 1-nucleo\n"));
        assert!(migrated.contains("depends_on: []\n"));
        assert!(migrated.contains("tags: [scaffold, tauri]\n"));
        assert!(migrated.ends_with("## Objetivo\nBody intacto.\n"));
    }

    #[test]
    fn scan_migrates_non_task_docs_untouched_and_skips_collisions() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "p/project.md", "---\n---\n");
        // Ya existe una tarea con el mismo nombre en tasks/: no se sobrescribe.
        write(dir.path(), "p/tasks/A.md", &task_file("T-001", "pendiente", "media"));
        let legacy = "---\nid: F1-01\ntitle: Vieja\nstatus: done\npriority: low\n---\nbody\n";
        write(dir.path(), "p/docs/tasks/A.md", legacy);
        // Un .md sin frontmatter no es tarea: permanece en docs/tasks.
        write(dir.path(), "p/docs/tasks/notas.md", "solo notas\n");

        let index = scan_workspace(dir.path()).unwrap();
        assert_eq!(index.projects[0].tasks.len(), 1);
        assert_eq!(index.projects[0].tasks[0].id, "T-001");
        assert!(dir.path().join("p/docs/tasks/A.md").is_file());
        assert!(dir.path().join("p/docs/tasks/notas.md").is_file());
    }
}
