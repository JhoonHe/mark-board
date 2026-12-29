//! Parseo y validación de `project.md` y `tasks/*.md` con `serde-saphyr`
//! (solo lectura/validación; nunca se reserializa YAML).
//!
//! - `project.md`: frontmatter opcional (`nombre`, `descripcion`, `creado`).
//! - `tasks/*.md`: frontmatter obligatorio con `id`, `titulo`, `estado` y,
//!   opcionales, `prioridad` (default `media`) y `creada` (fecha `YYYY-MM-DD`).
//!
//! Se apoya en `fs_utils` para separar BOM/EOL y el bloque `---`, preservando
//! los bytes originales (Reglas 5 y 10 de `AGENTS.md` y `docs/formato.md`).

use serde::Deserialize;

use crate::comments::parse_comments;
use crate::fs_utils::{sha256_hex, split_bom_and_detect_eol, split_frontmatter};
use crate::models::{TaskErrorItem, TaskItem, TaskPriority, TaskStatus};

/// Resultado de parsear `project.md`. El frontmatter es opcional: si no existe
/// o está roto, el proyecto sigue siendo válido con `nombre = dir_name` y un
/// `project_file_error` informativo (nunca se borra ni corrige el archivo).
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedProject {
    /// De `project.md` o fallback al nombre de la subcarpeta.
    pub nombre: String,
    pub descripcion: Option<String>,
    /// Fecha `YYYY-MM-DD` si está presente (validada).
    pub creado: Option<String>,
    /// Motivo si el `project.md` empieza con `---` pero está roto (YAML inválido
    /// o cierre ausente) o si `creado` no es una fecha válida.
    pub project_file_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ProjectFrontmatter {
    nombre: Option<String>,
    descripcion: Option<String>,
    creado: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TaskFrontmatter {
    id: String,
    titulo: String,
    estado: TaskStatus,
    prioridad: Option<TaskPriority>,
    creada: Option<String>,
}

/// Indica si la primera línea del texto (sin BOM) es un delimitador `---`
/// válido (seguido únicamente de espacios/tabs).
fn first_line_is_delim(text: &str) -> bool {
    let first_line = text.split('\n').next().unwrap_or("");
    let trimmed = first_line.trim_end_matches(['\r', '\n']);
    trimmed
        .strip_prefix("---")
        .map(|rest| rest.bytes().all(|b| b == b' ' || b == b'\t'))
        .unwrap_or(false)
}

/// Valida una fecha de calendario `YYYY-MM-DD`.
pub(crate) fn is_valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 {
        return false;
    }
    if b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    if !b[..4].iter().all(u8::is_ascii_digit)
        || !b[5..7].iter().all(u8::is_ascii_digit)
        || !b[8..10].iter().all(u8::is_ascii_digit)
    {
        return false;
    }

    let year: u32 = s[0..4].parse().unwrap_or(0);
    let month: u32 = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);

    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }

    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
            if leap {
                29
            } else {
                28
            }
        }
        _ => unreachable!("month ya validado en 1..=12"),
    };

    day <= max_day
}

/// Construye un `TaskErrorItem` de código `INVALID_FRONTMATTER`.
fn invalid_frontmatter(ruta: &str, file_name: &str, hash: &str, message: String) -> TaskErrorItem {
    TaskErrorItem {
        ruta: ruta.to_string(),
        file_name: file_name.to_string(),
        hash: hash.to_string(),
        code: "INVALID_FRONTMATTER".to_string(),
        message,
        duplicate_id: None,
    }
}

/// Parsea y valida `project.md` (docs/formato.md §3). Nunca devuelve error: si
/// el archivo no tiene frontmatter es válido (fallback `dir_name`); si el
/// frontmatter está roto, se refleja en `project_file_error` sin fallar el
/// escaneo ni modificar el archivo.
pub fn parse_project_file(bytes: &[u8], dir_name: &str) -> ParsedProject {
    let text = match split_bom_and_detect_eol(bytes) {
        Ok((_, _, text)) => text,
        Err(e) => {
            return ParsedProject {
                nombre: dir_name.to_string(),
                descripcion: None,
                creado: None,
                project_file_error: Some(e.to_string()),
            };
        }
    };

    // Sin `---` inicial: válido, sin metadatos.
    if !first_line_is_delim(text) {
        return ParsedProject {
            nombre: dir_name.to_string(),
            descripcion: None,
            creado: None,
            project_file_error: None,
        };
    }

    let parts = match split_frontmatter(text) {
        Ok(parts) => parts,
        Err(e) => {
            return ParsedProject {
                nombre: dir_name.to_string(),
                descripcion: None,
                creado: None,
                project_file_error: Some(e.to_string()),
            };
        }
    };

    let fm_str: String = parts.frontmatter_lines.concat();
    let fm: ProjectFrontmatter = match serde_saphyr::from_str(&fm_str) {
        Ok(fm) => fm,
        Err(e) => {
            return ParsedProject {
                nombre: dir_name.to_string(),
                descripcion: None,
                creado: None,
                project_file_error: Some(format!("frontmatter inválido: {e}")),
            };
        }
    };

    let nombre = fm
        .nombre
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| dir_name.to_string());
    let descripcion = fm
        .descripcion
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());
    let creado = fm
        .creado
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());

    if let Some(c) = &creado {
        if !is_valid_iso_date(c) {
            return ParsedProject {
                nombre,
                descripcion,
                creado: None,
                project_file_error: Some(format!("creado no es una fecha válida YYYY-MM-DD: {c}")),
            };
        }
    }

    ParsedProject {
        nombre,
        descripcion,
        creado,
        project_file_error: None,
    }
}

/// Parsea y valida una tarea `tasks/*.md` (docs/formato.md §4). Devuelve la
/// tarea válida o un `TaskErrorItem` (nunca modifica el archivo).
pub fn parse_task_file(bytes: &[u8], ruta: &str, file_name: &str) -> Result<TaskItem, TaskErrorItem> {
    let hash = sha256_hex(bytes);

    let (has_bom, eol, text) = split_bom_and_detect_eol(bytes)
        .map_err(|e| invalid_frontmatter(ruta, file_name, &hash, e.to_string()))?;

    let parts = split_frontmatter(text)
        .map_err(|e| invalid_frontmatter(ruta, file_name, &hash, e.to_string()))?;

    let fm_str: String = parts.frontmatter_lines.concat();
    let fm: TaskFrontmatter = serde_saphyr::from_str(&fm_str)
        .map_err(|e| invalid_frontmatter(ruta, file_name, &hash, format!("frontmatter inválido: {e}")))?;

    if fm.id.trim().is_empty() {
        return Err(invalid_frontmatter(
            ruta,
            file_name,
            &hash,
            "el campo 'id' está vacío".to_string(),
        ));
    }
    if fm.id.contains('\r') || fm.id.contains('\n') {
        return Err(invalid_frontmatter(
            ruta,
            file_name,
            &hash,
            "el campo 'id' no puede contener saltos de línea".to_string(),
        ));
    }
    if fm.titulo.trim().is_empty() {
        return Err(invalid_frontmatter(
            ruta,
            file_name,
            &hash,
            "el campo 'titulo' está vacío".to_string(),
        ));
    }
    if fm.titulo.contains('\r') || fm.titulo.contains('\n') {
        return Err(invalid_frontmatter(
            ruta,
            file_name,
            &hash,
            "el campo 'titulo' no puede contener saltos de línea".to_string(),
        ));
    }
    if let Some(c) = &fm.creada {
        if !is_valid_iso_date(c.trim()) {
            return Err(invalid_frontmatter(
                ruta,
                file_name,
                &hash,
                format!("creada no es una fecha válida YYYY-MM-DD: {c}"),
            ));
        }
    }

    let comentarios = parse_comments(parts.body);

    Ok(TaskItem {
        id: fm.id,
        titulo: fm.titulo,
        estado: fm.estado,
        prioridad: fm.prioridad.unwrap_or(TaskPriority::Media),
        creada: fm.creada,
        ruta: ruta.to_string(),
        file_name: file_name.to_string(),
        hash,
        body: parts.body.to_string(),
        comentarios,
        has_bom,
        eol,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EolStyle, TaskPriority, TaskStatus};

    fn valid_task() -> &'static str {
        "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\nbody\n"
    }

    // --- parse_project_file ---

    #[test]
    fn project_without_frontmatter_is_valid_with_dir_name() {
        let parsed = parse_project_file(b"Notas libres del proyecto.\n", "mi-proyecto");
        assert_eq!(parsed.nombre, "mi-proyecto");
        assert_eq!(parsed.descripcion, None);
        assert_eq!(parsed.project_file_error, None);
    }

    #[test]
    fn project_with_valid_frontmatter_reads_nombre_and_descripcion() {
        let bytes = b"---\nnombre: Generador de Videos\ndescripcion: Pipeline local\ncreado: 2026-12-25\n---\nNotas\n";
        let parsed = parse_project_file(bytes, "dir");
        assert_eq!(parsed.nombre, "Generador de Videos");
        assert_eq!(parsed.descripcion.as_deref(), Some("Pipeline local"));
        assert_eq!(parsed.creado.as_deref(), Some("2026-12-25"));
        assert_eq!(parsed.project_file_error, None);
    }

    #[test]
    fn project_with_broken_yaml_sets_error_and_falls_back() {
        let bytes = b"---\nnombre: [sin cerrar\n";
        let parsed = parse_project_file(bytes, "dir");
        assert_eq!(parsed.nombre, "dir");
        assert!(parsed.project_file_error.is_some());
    }

    #[test]
    fn project_with_missing_close_delim_sets_error() {
        let bytes = b"---\nnombre: Demo\ndescripcion: x\n";
        let parsed = parse_project_file(bytes, "dir");
        assert_eq!(parsed.nombre, "dir");
        assert!(parsed.project_file_error.is_some());
    }

    // --- parse_task_file ---

    #[test]
    fn task_parses_unknown_fields_and_inline_comments() {
        let bytes = "---\nid: T-001\ntitulo: \"Fix #123: preservar\" # nota\nestado: pendiente # mover\nprioridad: alta\ncreada: 2026-12-25\nfase: 1\n---\n## Objetivo\nDesc\n".as_bytes();
        let task = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap();
        assert_eq!(task.id, "T-001");
        assert_eq!(task.titulo, "Fix #123: preservar");
        assert_eq!(task.estado, TaskStatus::Pendiente);
        assert_eq!(task.prioridad, TaskPriority::Alta);
        assert_eq!(task.creada.as_deref(), Some("2026-12-25"));
        assert_eq!(task.body, "## Objetivo\nDesc\n");
    }

    #[test]
    fn task_duplicate_yaml_keys_are_invalid() {
        let bytes = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nestado: hecha\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_invalid_estado_is_invalid() {
        let bytes = "---\nid: T-001\ntitulo: Demo\nestado: bloqueada\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_missing_estado_is_invalid() {
        let bytes = "---\nid: T-001\ntitulo: Demo\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_prioridad_absent_defaults_to_media() {
        let bytes = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes();
        let task = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap();
        assert_eq!(task.prioridad, TaskPriority::Media);
    }

    #[test]
    fn task_prioridad_invalid_is_error() {
        let bytes = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: urgente\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_rejects_newline_in_titulo() {
        let bytes = "---\nid: T-001\ntitulo: |\n  multi\n  linea\nestado: pendiente\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_rejects_map_instead_of_scalar() {
        let bytes = "---\nid:\n  x: y\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes();
        let err = parse_task_file(bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap_err();
        assert_eq!(err.code, "INVALID_FRONTMATTER");
    }

    #[test]
    fn task_preserves_bom_and_eol() {
        let mut bytes = crate::fs_utils::UTF8_BOM.to_vec();
        bytes.extend_from_slice("---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\n---\r\nbody\r\n".as_bytes());
        let task = parse_task_file(&bytes, "tasks/T-001-demo.md", "T-001-demo.md").unwrap();
        assert!(task.has_bom);
        assert_eq!(task.eol, EolStyle::Crlf);
        assert_eq!(task.body, "body\r\n");
    }

    #[test]
    fn task_computes_hash_over_raw_bytes() {
        let task = parse_task_file(valid_task().as_bytes(), "tasks/T-001-demo.md", "T-001-demo.md").unwrap();
        assert_eq!(task.hash, crate::fs_utils::sha256_hex(valid_task().as_bytes()));
        assert_eq!(task.hash.len(), 64);
    }
}
