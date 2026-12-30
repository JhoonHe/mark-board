//! Motor de edición quirúrgica línea-a-línea y creación de tareas.
//!
//! - `patch_task_bytes`: parchea un archivo de tarea existente sin reserializar
//!   YAML, preservando BOM, EOL, comentarios inline, campos extra, orden y
//!   cuerpo (Reglas 2, 3, 7 y 10 de `AGENTS.md`; `docs/architecture.md` §5.1).
//! - `create_task_file`: genera `<id>-<slug>.md` en `tasks/` (LF, sin BOM) con
//!   la plantilla por defecto de 3 secciones cuando no se indica cuerpo.
//!
//! Este módulo **no** escribe a disco al parchear (devuelve los bytes); la
//! escritura atómica y la caché de eco (`SelfWriteCache`) las realiza la capa
//! de comandos. La creación sí escribe atómicamente el archivo nuevo.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppError;
use crate::frontmatter::is_valid_iso_date;
use crate::fs_utils::{
    atomic_write_bytes, normalize_eol, sha256_hex, slugify_title, split_bom_and_detect_eol,
    split_frontmatter, UTF8_BOM,
};
use crate::models::{EolStyle, TaskPriority, TaskStatus};

/// Cuerpo por defecto al crear una tarea sin contenido (docs/formato.md §4.4).
const DEFAULT_BODY: &str = "## Objetivo\n\n## Archivos que puede tocar\n\n## Verificación\n";

/// Conjunto de campos editables de una tarea (solo los presentes en `Some` se
/// aplican). Espejo del subconjunto editable de `UpdateTaskInput` (sin
/// `project_id` / `task_id` / `expected_hash`, que resuelve la capa de comandos).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TaskPatch {
    pub titulo: Option<String>,
    pub estado: Option<TaskStatus>,
    pub prioridad: Option<TaskPriority>,
    pub body: Option<String>,
}

/// Campos editables de `project.md` (`nombre`, `descripcion`, `creado`).
/// `None` deja el campo intacto; `Some("")` en `descripcion`/`creado` lo elimina.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectPatch {
    pub nombre: Option<String>,
    pub descripcion: Option<String>,
    pub creado: Option<String>,
}

/// Aplica `patch` a `original` y devuelve los nuevos bytes, sin escribir a
/// disco. Sigue `docs/architecture.md` §5.1.
pub fn patch_task_bytes(
    original: &[u8],
    ruta: &str,
    expected_hash: &str,
    patch: &TaskPatch,
) -> Result<Vec<u8>, AppError> {
    // 1. Verificación optimista del hash (Regla 2).
    let current_hash = sha256_hex(original);
    if current_hash != expected_hash {
        return Err(AppError::Conflict {
            path: ruta.to_string(),
            expected_hash: expected_hash.to_string(),
            current_hash,
        });
    }

    // 2. Separar BOM, EOL y bloques sin normalizar bytes (Regla 10).
    let (has_bom, eol, text) =
        split_bom_and_detect_eol(original).map_err(|e| attach_path(e, ruta))?;
    let parts = split_frontmatter(text).map_err(|e| attach_path(e, ruta))?;

    // 3. Validación previa con serde-saphyr (rechaza claves duplicadas / YAML
    //    inválido). Se parsea a un árbol agnóstico a los tipos para no fallar
    //    por campos que no se están editando.
    let fm_str: String = parts.frontmatter_lines.concat();
    serde_saphyr::from_str::<serde_json::Value>(&fm_str).map_err(|e| AppError::InvalidFrontmatter {
        path: ruta.to_string(),
        reason: format!("frontmatter inválido: {e}"),
    })?;

    let dominant_eol: &str = match eol {
        EolStyle::Lf => "\n",
        EolStyle::Crlf => "\r\n",
    };

    // 4. Parche línea-a-línea en orden fijo (nunca se reordenan claves).
    let fm_lines = &parts.frontmatter_lines;
    let mut new_lines: Vec<String> = Vec::with_capacity(fm_lines.len());
    let mut found_prioridad = false;

    for (idx, line) in fm_lines.iter().enumerate() {
        let Some(parsed) = parse_top_level(line) else {
            new_lines.push((*line).to_string());
            continue;
        };

        let formatted: Option<String> = match parsed.key {
            "titulo" if patch.titulo.is_some() => {
                let new_val = patch.titulo.as_deref().unwrap();
                validate_titulo(new_val)?;
                ensure_scalar_editable(parsed.value, &fm_lines[idx + 1..], "titulo", ruta)?;
                Some(format_titulo(new_val))
            }
            "estado" if patch.estado.is_some() => {
                ensure_scalar_editable(parsed.value, &fm_lines[idx + 1..], "estado", ruta)?;
                Some(estado_str(patch.estado.unwrap()).to_string())
            }
            "prioridad" if patch.prioridad.is_some() => {
                ensure_scalar_editable(parsed.value, &fm_lines[idx + 1..], "prioridad", ruta)?;
                found_prioridad = true;
                Some(prioridad_str(patch.prioridad.unwrap()).to_string())
            }
            _ => None,
        };

        match formatted {
            Some(value) => new_lines.push(rebuild_line(&parsed, &value)),
            None => new_lines.push((*line).to_string()),
        }
    }

    // Inserción de campos opcionales solicitados pero ausentes, justo antes de
    // `close_delim` (asegurando que la última línea termine en EOL).
    if let Some(p) = patch.prioridad {
        if !found_prioridad {
            if let Some(last) = new_lines.last_mut() {
                if !last.ends_with('\n') {
                    last.push_str(dominant_eol);
                }
            }
            new_lines.push(format!("prioridad: {}{}", prioridad_str(p), dominant_eol));
        }
    }

    // 5. Reemplazo opcional del body, normalizando sus saltos de línea al EOL
    //    dominante del archivo.
    let new_body: Option<String> = patch.body.as_ref().map(|b| normalize_eol(b, eol));

    // 6. Validación post-parche obligatoria con serde-saphyr.
    let patched_fm: String = new_lines.concat();
    let parsed: serde_json::Value = serde_saphyr::from_str(&patched_fm).map_err(|e| {
        AppError::UnsupportedYamlFormat {
            path: ruta.to_string(),
            field: "frontmatter".to_string(),
            reason: format!("el frontmatter resultante no es YAML válido: {e}"),
        }
    })?;

    if let Some(t) = &patch.titulo {
        verify_scalar(&parsed, "titulo", t, ruta)?;
    }
    if let Some(s) = patch.estado {
        verify_scalar(&parsed, "estado", estado_str(s), ruta)?;
    }
    if let Some(p) = patch.prioridad {
        verify_scalar(&parsed, "prioridad", prioridad_str(p), ruta)?;
    }

    // Reensamblar bytes: [bom?] + open_delim + patched_frontmatter + close_delim + body.
    let mut out: Vec<u8> = Vec::with_capacity(original.len() + 16);
    if has_bom {
        out.extend_from_slice(&UTF8_BOM);
    }
    out.extend_from_slice(parts.open_delim.as_bytes());
    for line in &new_lines {
        out.extend_from_slice(line.as_bytes());
    }
    out.extend_from_slice(parts.close_delim.as_bytes());
    match new_body {
        Some(body) => out.extend_from_slice(body.as_bytes()),
        None => out.extend_from_slice(parts.body.as_bytes()),
    }

    Ok(out)
}

/// Aplica `patch` a `project.md` y devuelve los nuevos bytes sin escribir a
/// disco. Conserva BOM, EOL, campos extra, comentarios inline, orden de claves
/// y cuerpo; si el archivo no tiene frontmatter, lo antepone sin tocar el resto.
pub fn patch_project_bytes(
    original: &[u8],
    ruta: &str,
    expected_hash: &str,
    patch: &ProjectPatch,
) -> Result<Vec<u8>, AppError> {
    // 1. Verificación optimista del hash (Regla 2).
    let current_hash = sha256_hex(original);
    if current_hash != expected_hash {
        return Err(AppError::Conflict {
            path: ruta.to_string(),
            expected_hash: expected_hash.to_string(),
            current_hash,
        });
    }

    // 2. Separar BOM, EOL y bloques sin normalizar bytes (Regla 10).
    let (has_bom, eol, text) =
        split_bom_and_detect_eol(original).map_err(|e| attach_path(e, ruta))?;
    let dominant_eol: &str = match eol {
        EolStyle::Lf => "\n",
        EolStyle::Crlf => "\r\n",
    };

    // 3. Validar entradas antes de tocar el archivo.
    let nombre = match &patch.nombre {
        Some(v) => Some(validate_project_nombre(v)?),
        None => None,
    };
    let descripcion = match &patch.descripcion {
        Some(v) => Some(validate_project_optional_text("descripcion", v)?),
        None => None,
    };
    let creado = match &patch.creado {
        Some(v) => Some(validate_project_creado(v)?),
        None => None,
    };

    // Sin frontmatter: se antepone uno nuevo (LF/CRLF dominante y BOM actuales)
    // conservando el contenido existente como cuerpo intacto.
    if !starts_with_frontmatter_delimiter(text) {
        let mut lines: Vec<String> = Vec::new();
        if let Some(n) = &nombre {
            lines.push(format!("nombre: {}{}", format_scalar(n), dominant_eol));
        }
        if let Some(Some(d)) = &descripcion {
            lines.push(format!("descripcion: {}{}", format_scalar(d), dominant_eol));
        }
        if let Some(Some(c)) = &creado {
            lines.push(format!("creado: {}{}", format_scalar(c), dominant_eol));
        }
        if lines.is_empty() {
            return Ok(original.to_vec());
        }
        verify_project_patch(
            &lines,
            ruta,
            nombre.as_deref(),
            descripcion.as_ref(),
            creado.as_ref(),
        )?;

        let mut out = Vec::with_capacity(original.len() + 64);
        if has_bom {
            out.extend_from_slice(&UTF8_BOM);
        }
        out.extend_from_slice(format!("---{dominant_eol}").as_bytes());
        for line in &lines {
            out.extend_from_slice(line.as_bytes());
        }
        out.extend_from_slice(format!("---{dominant_eol}").as_bytes());
        out.extend_from_slice(text.as_bytes());
        return Ok(out);
    }

    // 4. Frontmatter existente: validar antes de parchear (Regla 5/7).
    let parts = split_frontmatter(text).map_err(|e| attach_path(e, ruta))?;
    let fm_str: String = parts.frontmatter_lines.concat();
    if !fm_str.trim().is_empty() {
        serde_saphyr::from_str::<serde_json::Value>(&fm_str).map_err(|e| {
            AppError::InvalidFrontmatter {
                path: ruta.to_string(),
                reason: format!("frontmatter inválido: {e}"),
            }
        })?;
    }

    let fm_lines = &parts.frontmatter_lines;
    let mut new_lines: Vec<String> = Vec::with_capacity(fm_lines.len() + 3);
    let mut found_nombre = false;
    let mut found_descripcion = false;
    let mut found_creado = false;

    for (idx, line) in fm_lines.iter().enumerate() {
        let Some(parsed) = parse_top_level(line) else {
            new_lines.push((*line).to_string());
            continue;
        };

        match parsed.key {
            "nombre" if nombre.is_some() => {
                ensure_scalar_editable(
                    parsed.value,
                    &fm_lines[idx + 1..],
                    "nombre",
                    ruta,
                )?;
                found_nombre = true;
                let value = format_scalar(nombre.as_deref().unwrap());
                new_lines.push(rebuild_line(&parsed, &value));
            }
            "descripcion" if descripcion.is_some() => {
                ensure_scalar_editable(
                    parsed.value,
                    &fm_lines[idx + 1..],
                    "descripcion",
                    ruta,
                )?;
                found_descripcion = true;
                if let Some(Some(value)) = &descripcion {
                    new_lines.push(rebuild_line(&parsed, &format_scalar(value)));
                }
            }
            "creado" if creado.is_some() => {
                ensure_scalar_editable(
                    parsed.value,
                    &fm_lines[idx + 1..],
                    "creado",
                    ruta,
                )?;
                found_creado = true;
                if let Some(Some(value)) = &creado {
                    new_lines.push(rebuild_line(&parsed, &format_scalar(value)));
                }
            }
            _ => new_lines.push((*line).to_string()),
        }
    }

    if let Some(n) = &nombre {
        if !found_nombre {
            insert_project_field(&mut new_lines, "nombre", n, dominant_eol);
        }
    }
    if let Some(Some(d)) = &descripcion {
        if !found_descripcion {
            insert_project_field(&mut new_lines, "descripcion", d, dominant_eol);
        }
    }
    if let Some(Some(c)) = &creado {
        if !found_creado {
            insert_project_field(&mut new_lines, "creado", c, dominant_eol);
        }
    }

    verify_project_patch(
        &new_lines,
        ruta,
        nombre.as_deref(),
        descripcion.as_ref(),
        creado.as_ref(),
    )?;

    // 5. Reensamblar bytes: [bom?] + open_delim + frontmatter + close_delim + body.
    let mut out = Vec::with_capacity(original.len() + 16);
    if has_bom {
        out.extend_from_slice(&UTF8_BOM);
    }
    out.extend_from_slice(parts.open_delim.as_bytes());
    for line in &new_lines {
        out.extend_from_slice(line.as_bytes());
    }
    out.extend_from_slice(parts.close_delim.as_bytes());
    out.extend_from_slice(parts.body.as_bytes());
    Ok(out)
}

fn starts_with_frontmatter_delimiter(text: &str) -> bool {
    let first_line = text.split('\n').next().unwrap_or("");
    let trimmed = first_line.trim_end_matches(['\r', '\n']);
    trimmed
        .strip_prefix("---")
        .map(|rest| rest.bytes().all(|b| b == b' ' || b == b'\t'))
        .unwrap_or(false)
}

fn validate_project_nombre(value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput {
            field: "nombre".to_string(),
            reason: "el nombre del proyecto está vacío".to_string(),
        });
    }
    if trimmed.contains(['\r', '\n']) {
        return Err(AppError::InvalidInput {
            field: "nombre".to_string(),
            reason: "el nombre no puede contener saltos de línea".to_string(),
        });
    }
    Ok(trimmed.to_string())
}

fn validate_project_optional_text(
    field: &str,
    value: &str,
) -> Result<Option<String>, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.contains(['\r', '\n']) {
        return Err(AppError::InvalidInput {
            field: field.to_string(),
            reason: "el valor no puede contener saltos de línea".to_string(),
        });
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_project_creado(value: &str) -> Result<Option<String>, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !is_valid_iso_date(trimmed) {
        return Err(AppError::InvalidInput {
            field: "creado".to_string(),
            reason: format!("creado no es una fecha válida YYYY-MM-DD: {trimmed}"),
        });
    }
    Ok(Some(trimmed.to_string()))
}

fn insert_project_field(lines: &mut Vec<String>, key: &str, value: &str, eol: &str) {
    if let Some(last) = lines.last_mut() {
        if !last.ends_with('\n') {
            last.push_str(eol);
        }
    }
    lines.push(format!("{key}: {}{eol}", format_scalar(value)));
}

fn verify_project_patch(
    lines: &[String],
    ruta: &str,
    nombre: Option<&str>,
    descripcion: Option<&Option<String>>,
    creado: Option<&Option<String>>,
) -> Result<(), AppError> {
    let fm: String = lines.concat();
    let parsed: serde_json::Value = if fm.trim().is_empty() {
        serde_json::Value::Null
    } else {
        serde_saphyr::from_str(&fm).map_err(|e| AppError::UnsupportedYamlFormat {
            path: ruta.to_string(),
            field: "frontmatter".to_string(),
            reason: format!("el frontmatter resultante no es YAML válido: {e}"),
        })?
    };

    if let Some(n) = nombre {
        verify_scalar(&parsed, "nombre", n, ruta)?;
    }
    verify_optional_project_scalar(&parsed, "descripcion", descripcion, ruta)?;
    verify_optional_project_scalar(&parsed, "creado", creado, ruta)?;
    Ok(())
}

fn verify_optional_project_scalar(
    parsed: &serde_json::Value,
    key: &str,
    requested: Option<&Option<String>>,
    ruta: &str,
) -> Result<(), AppError> {
    match requested {
        None => Ok(()),
        Some(Some(expected)) => verify_scalar(parsed, key, expected, ruta),
        Some(None) => {
            if parsed.get(key).is_some_and(|value| !value.is_null()) {
                return Err(unsupported_yaml(
                    ruta,
                    key,
                    &format!("no se pudo eliminar el campo '{key}'"),
                ));
            }
            Ok(())
        }
    }
}

/// Crea `<project_root>/tasks/<id>-<slug>.md` (con sufijo `-2`, `-3`… ante
/// colisión), en UTF-8 sin BOM y LF, y devuelve `(ruta_absoluta, file_name,
/// bytes)`.
pub fn create_task_file(
    project_root: &Path,
    id: &str,
    titulo: &str,
    estado: TaskStatus,
    prioridad: TaskPriority,
    creada: &str,
    body: Option<&str>,
) -> Result<(PathBuf, String, Vec<u8>), AppError> {
    validate_titulo(titulo)?;
    if id.trim().is_empty() {
        return Err(AppError::InvalidInput {
            field: "id".to_string(),
            reason: "el id no puede estar vacío".to_string(),
        });
    }

    let tasks_dir = project_root.join("tasks");
    fs::create_dir_all(&tasks_dir).map_err(|e| AppError::IoError {
        path: tasks_dir.display().to_string(),
        reason: e.to_string(),
    })?;

    let slug = slugify_title(titulo);
    let file_name = pick_available_name(&tasks_dir, id, &slug);

    let body_final = match body {
        Some(b) if !b.trim().is_empty() => normalize_eol(b, EolStyle::Lf),
        _ => DEFAULT_BODY.to_string(),
    };

    let mut content = String::new();
    content.push_str("---\n");
    content.push_str("id: ");
    content.push_str(id);
    content.push('\n');
    content.push_str("titulo: ");
    content.push_str(&format_titulo(titulo));
    content.push('\n');
    content.push_str("estado: ");
    content.push_str(estado_str(estado));
    content.push('\n');
    content.push_str("prioridad: ");
    content.push_str(prioridad_str(prioridad));
    content.push('\n');
    content.push_str("creada: ");
    content.push_str(creada);
    content.push('\n');
    content.push_str("---\n");
    content.push_str(&body_final);

    let bytes = content.into_bytes();
    let path = tasks_dir.join(&file_name);
    atomic_write_bytes(&path, &bytes)?;

    Ok((path, file_name, bytes))
}

// --- Helpers de parseo línea-a-línea -------------------------------------

/// Adjunta `ruta` a un `INVALID_FRONTMATTER` cuyo `path` quedó vacío.
fn attach_path(err: AppError, ruta: &str) -> AppError {
    if let AppError::InvalidFrontmatter { path, reason } = err {
        if path.is_empty() {
            return AppError::InvalidFrontmatter {
                path: ruta.to_string(),
                reason,
            };
        }
        return AppError::InvalidFrontmatter { path, reason };
    }
    err
}

/// Separa el EOL final de una línea: `("\r\n" | "\n" | "")`.
fn split_eol(line: &str) -> (&str, &str) {
    if let Some(rest) = line.strip_suffix("\r\n") {
        (rest, "\r\n")
    } else if let Some(rest) = line.strip_suffix('\n') {
        (rest, "\n")
    } else {
        (line, "")
    }
}

/// Partes de una línea top-level `key: value [# comentario]`.
#[derive(Clone, Copy)]
struct LineParts<'a> {
    /// Texto de la clave exacto (sin recortar).
    key: &'a str,
    /// Espacios/tabs entre `:` y el valor.
    leading_ws: &'a str,
    /// Valor sin comentario inline y sin espacios finales.
    value: &'a str,
    /// Espacios/tabs entre el valor y el `#` del comentario.
    comment_ws: &'a str,
    /// Comentario inline completo (`#...`) o vacío.
    comment: &'a str,
    /// EOL original de la línea (`\r\n`, `\n` o vacío).
    line_eol: &'a str,
}

/// Parsea una línea de frontmatter top-level. Devuelve `None` para líneas
/// vacías, comentarios (`#...`) y líneas indentadas (bloques anidados).
fn parse_top_level(line: &str) -> Option<LineParts<'_>> {
    let (content, line_eol) = split_eol(line);
    let first = *content.as_bytes().first()?;
    if first == b' ' || first == b'\t' || first == b'#' {
        return None;
    }
    let colon = find_key_separator(content)?;
    let key = &content[..colon];
    let after = &content[colon + 1..];
    let (leading_ws, rest) = split_leading_ws(after);
    let (value, comment_ws, comment) = split_inline_comment(rest);
    Some(LineParts {
        key,
        leading_ws,
        value,
        comment_ws,
        comment,
        line_eol,
    })
}

/// Encuentra el primer `:` separador de clave (seguido de espacio, tab o fin).
fn find_key_separator(content: &str) -> Option<usize> {
    let bytes = content.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b':' {
            match bytes.get(i + 1) {
                None => return Some(i),
                Some(&next) if next == b' ' || next == b'\t' => return Some(i),
                _ => {}
            }
        }
    }
    None
}

/// Separa la runa inicial de espacios/tabs.
fn split_leading_ws(s: &str) -> (&str, &str) {
    let idx = s
        .char_indices()
        .find(|(_, c)| *c != ' ' && *c != '\t')
        .map(|(i, _)| i)
        .unwrap_or(s.len());
    (&s[..idx], &s[idx..])
}

/// Separa el comentario inline `#...` de un valor, con un escáner consciente de
/// comillas (`'...'` con escape `''` y `"..."` con escape `\"`/`\\`). Devuelve
/// `(value, comment_ws, comment)`.
fn split_inline_comment(s: &str) -> (&str, &str, &str) {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut in_single = false;
    let mut in_double = false;

    while i < bytes.len() {
        let c = bytes[i];
        if in_single {
            if c == b'\'' {
                if bytes.get(i + 1) == Some(&b'\'') {
                    i += 2; // '' escapada
                    continue;
                }
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            if c == b'\\' {
                i += 2; // salto del carácter escapado
                continue;
            }
            if c == b'"' {
                in_double = false;
            }
            i += 1;
            continue;
        }

        match c {
            b'\'' => {
                in_single = true;
                i += 1;
            }
            b'"' => {
                in_double = true;
                i += 1;
            }
            b'#' => {
                if i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t' {
                    let mut ws_start = i;
                    while ws_start > 0
                        && (bytes[ws_start - 1] == b' ' || bytes[ws_start - 1] == b'\t')
                    {
                        ws_start -= 1;
                    }
                    return (&s[..ws_start], &s[ws_start..i], &s[i..]);
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    (s, "", "")
}

// --- Validación y formateo de escalares ----------------------------------

/// Rechaza `titulo` vacío o con saltos de línea (Regla 6 / docs/formato.md).
fn validate_titulo(t: &str) -> Result<(), AppError> {
    if t.trim().is_empty() {
        return Err(AppError::InvalidInput {
            field: "titulo".to_string(),
            reason: "el título no puede estar vacío".to_string(),
        });
    }
    if t.contains('\r') || t.contains('\n') {
        return Err(AppError::InvalidInput {
            field: "titulo".to_string(),
            reason: "el título no puede contener saltos de línea".to_string(),
        });
    }
    Ok(())
}

/// Comprueba que el valor de un campo a editar es un escalar de una sola línea
/// (no `|`/`>` ni un bloque indentado de mapa/lista).
fn ensure_scalar_editable(
    value: &str,
    following: &[&str],
    field: &str,
    ruta: &str,
) -> Result<(), AppError> {
    let trimmed = value.trim();
    if trimmed.starts_with('|') || trimmed.starts_with('>') {
        return Err(unsupported_yaml(
            ruta,
            field,
            "escalar multilínea (bloque '|' o '>')",
        ));
    }
    if trimmed.is_empty() && has_nested_block(following) {
        return Err(unsupported_yaml(
            ruta,
            field,
            "valor de bloque indentado (mapa/lista)",
        ));
    }
    Ok(())
}

/// Indica si la primera línea no vacía de `following` está indentada.
fn has_nested_block(following: &[&str]) -> bool {
    for line in following {
        let (content, _) = split_eol(line);
        if content.trim().is_empty() {
            continue;
        }
        let first = content.as_bytes()[0];
        return first == b' ' || first == b'\t';
    }
    false
}

fn unsupported_yaml(ruta: &str, field: &str, reason: &str) -> AppError {
    AppError::UnsupportedYamlFormat {
        path: ruta.to_string(),
        field: field.to_string(),
        reason: reason.to_string(),
    }
}

/// Comprueba que el valor re-parseado de `key` coincide con `expected`.
fn verify_scalar(
    parsed: &serde_json::Value,
    key: &str,
    expected: &str,
    ruta: &str,
) -> Result<(), AppError> {
    let actual = parsed.get(key).and_then(|v| v.as_str());
    if actual != Some(expected) {
        return Err(unsupported_yaml(
            ruta,
            key,
            &format!(
                "el valor editado no coincide tras re-parsear (esperado {expected:?}, obtenido {actual:?})"
            ),
        ));
    }
    Ok(())
}

/// Formatea un `titulo` como escalar YAML de una línea, envolviéndolo en
/// comillas dobles cuando es necesario (docs/architecture.md §5.1).
fn format_titulo(titulo: &str) -> String {
    format_scalar(titulo)
}

fn format_scalar(value: &str) -> String {
    if needs_quoting(value) {
        quote_double(value)
    } else {
        value.to_string()
    }
}

fn needs_quoting(t: &str) -> bool {
    if t.contains(": ") || t.contains(" #") {
        return true;
    }
    if t.contains('"') || t.contains('\'') {
        return true;
    }
    if t != t.trim() {
        return true; // espacios extremos
    }
    if let Some(first) = t.chars().next() {
        if matches!(
            first,
            '-' | '?'
                | '['
                | ']'
                | '{'
                | '}'
                | ','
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
                | '#'
        ) {
            return true;
        }
    }
    looks_like_bool_or_null(t) || looks_like_number(t)
}

fn quote_double(t: &str) -> String {
    let mut s = String::with_capacity(t.len() + 2);
    s.push('"');
    for c in t.chars() {
        match c {
            '\\' => s.push_str("\\\\"),
            '"' => s.push_str("\\\""),
            other => s.push(other),
        }
    }
    s.push('"');
    s
}

fn looks_like_bool_or_null(t: &str) -> bool {
    matches!(
        t.to_ascii_lowercase().as_str(),
        "true" | "false" | "null" | "~" | "yes" | "no" | "on" | "off"
    )
}

fn looks_like_number(t: &str) -> bool {
    let s = t.replace('_', "");
    if s.is_empty() {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if matches!(lower.as_str(), ".inf" | "+.inf" | "-.inf" | ".nan") {
        return true;
    }
    if let Some(rest) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_hexdigit());
    }
    if let Some(rest) = s.strip_prefix("0o").or_else(|| s.strip_prefix("0O")) {
        return !rest.is_empty() && rest.chars().all(|c| ('0'..='7').contains(&c));
    }

    let body = s
        .strip_prefix('+')
        .or_else(|| s.strip_prefix('-'))
        .unwrap_or(&s);
    if body.is_empty() {
        return false;
    }

    let exp_pos = body.find('e').or_else(|| body.find('E'));
    if let Some(pos) = exp_pos {
        let mant = &body[..pos];
        let exp = &body[pos + 1..];
        let exp_ok = {
            let e = exp
                .strip_prefix('+')
                .or_else(|| exp.strip_prefix('-'))
                .unwrap_or(exp);
            !e.is_empty() && e.chars().all(|c| c.is_ascii_digit())
        };
        return exp_ok && is_plain_number(mant);
    }

    is_plain_number(body)
}

fn is_plain_number(body: &str) -> bool {
    if body.is_empty() {
        return false;
    }
    let dots = body.matches('.').count();
    if dots == 1 {
        let pos = body.find('.').unwrap();
        let int = &body[..pos];
        let frac = &body[pos + 1..];
        let int_ok = int.is_empty() || int.chars().all(|c| c.is_ascii_digit());
        let frac_ok = frac.chars().all(|c| c.is_ascii_digit());
        return int_ok && frac_ok && !(int.is_empty() && frac.is_empty());
    }
    if dots > 1 {
        return false;
    }
    body.chars().all(|c| c.is_ascii_digit())
}

/// Reconstruye una línea editada preservando clave, `leading_ws`, comentario y
/// EOL originales.
fn rebuild_line(p: &LineParts<'_>, formatted: &str) -> String {
    let ws = if p.leading_ws.is_empty() { " " } else { p.leading_ws };
    let sep = if !p.comment.is_empty() && p.comment_ws.is_empty() {
        " "
    } else {
        p.comment_ws
    };
    format!("{}:{}{}{}{}{}", p.key, ws, formatted, sep, p.comment, p.line_eol)
}

// --- Helpers de enums y de creación --------------------------------------

fn estado_str(s: TaskStatus) -> &'static str {
    match s {
        TaskStatus::Pendiente => "pendiente",
        TaskStatus::EnCurso => "en_curso",
        TaskStatus::EnRevision => "en_revision",
        TaskStatus::Hecha => "hecha",
    }
}

fn prioridad_str(p: TaskPriority) -> &'static str {
    match p {
        TaskPriority::Baja => "baja",
        TaskPriority::Media => "media",
        TaskPriority::Alta => "alta",
    }
}

/// Elige `<id>-<slug>.md` o `<id>-<slug>-2.md`, `-3.md`… ante colisión.
fn pick_available_name(tasks_dir: &Path, id: &str, slug: &str) -> String {
    let base = format!("{id}-{slug}");
    let mut n: u32 = 1;
    loop {
        let name = if n == 1 {
            format!("{base}.md")
        } else {
            format!("{base}-{n}.md")
        };
        if !tasks_dir.join(&name).exists() {
            return name;
        }
        n += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_utils::{sha256_hex, UTF8_BOM};
    use crate::models::{TaskPriority, TaskStatus};

    fn run_patch(original: &[u8], ruta: &str, patch: &TaskPatch) -> Result<Vec<u8>, AppError> {
        let hash = sha256_hex(original);
        patch_task_bytes(original, ruta, &hash, patch)
    }

    fn patch_estado(estado: TaskStatus) -> TaskPatch {
        TaskPatch {
            estado: Some(estado),
            ..TaskPatch::default()
        }
    }

    // --- patch_task_bytes: cambios de campo -------------------------------

    #[test]
    fn cambia_solo_estado_en_crlf_con_bom_preservando_todo_lo_demas() {
        let mut original = UTF8_BOM.to_vec();
        original.extend_from_slice(
            "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\nprioridad: media\r\ncreada: 2026-12-25\r\nfase: 1\r\n---\r\n## Objetivo\r\nhola\r\n".as_bytes(),
        );
        let result = run_patch(
            &original,
            "tasks/T-001-demo.md",
            &patch_estado(TaskStatus::EnCurso),
        )
        .unwrap();

        let mut expected = UTF8_BOM.to_vec();
        expected.extend_from_slice(
            "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: en_curso\r\nprioridad: media\r\ncreada: 2026-12-25\r\nfase: 1\r\n---\r\n## Objetivo\r\nhola\r\n".as_bytes(),
        );
        assert_eq!(result, expected);
    }

    #[test]
    fn cambia_solo_estado_en_lf_sin_bom_preservando_todo_lo_demas() {
        let original =
            "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\nhola\n"
                .as_bytes()
                .to_vec();
        let result = run_patch(&original, "tasks/T-001-demo.md", &patch_estado(TaskStatus::Hecha))
            .unwrap();

        let expected =
            "---\nid: T-001\ntitulo: Demo\nestado: hecha\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\nhola\n"
                .as_bytes()
                .to_vec();
        assert_eq!(result, expected);
    }

    #[test]
    fn preserva_comentario_inline_de_titulo_al_cambiar_estado() {
        let original = "---\nid: T-001\ntitulo: \"Fix #123: error\" # nota personal\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let result = run_patch(&original, "tasks/T-001.md", &patch_estado(TaskStatus::Hecha))
            .unwrap();
        let expected = "---\nid: T-001\ntitulo: \"Fix #123: error\" # nota personal\nestado: hecha\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn preserva_comentario_inline_al_cambiar_el_propio_titulo() {
        let original = "---\nid: T-001\ntitulo: \"Fix #123: error\" # nota personal\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            titulo: Some("Nuevo título".to_string()),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected = "---\nid: T-001\ntitulo: Nuevo título # nota personal\nestado: pendiente\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn preserva_comentario_de_estado_al_cambiarlo() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente # mover al empezar\n---\nbody\n".as_bytes().to_vec();
        let result = run_patch(&original, "tasks/T-001.md", &patch_estado(TaskStatus::EnRevision))
            .unwrap();
        let expected = "---\nid: T-001\ntitulo: Demo\nestado: en_revision # mover al empezar\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn inserta_prioridad_ausente_antes_del_cierre() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\ncreada: 2026-12-25\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            prioridad: Some(TaskPriority::Alta),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected =
            "---\nid: T-001\ntitulo: Demo\nestado: pendiente\ncreada: 2026-12-25\nprioridad: alta\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn inserta_prioridad_con_crlf_dominante() {
        let original =
            "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\n---\r\nbody\r\n".as_bytes()
                .to_vec();
        let patch = TaskPatch {
            prioridad: Some(TaskPriority::Baja),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected =
            "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\nprioridad: baja\r\n---\r\nbody\r\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn cambia_solo_body_sin_alterar_frontmatter() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\n---\n## Objetivo\nold body\n".as_bytes().to_vec();
        let patch = TaskPatch {
            body: Some("## Objetivo\nnuevo body\n".to_string()),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\n---\n## Objetivo\nnuevo body\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn normaliza_body_a_crlf_dominante() {
        let original =
            "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\n---\r\nbody\r\n".as_bytes()
                .to_vec();
        let patch = TaskPatch {
            body: Some("línea uno\nlínea dos\n".to_string()),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        assert!(!result.windows(3).any(|w| w == b"\r\n\r")); // sin mezcla
        let text = String::from_utf8(result).unwrap();
        assert!(text.ends_with("línea uno\r\nlínea dos\r\n"));
    }

    #[test]
    fn titulo_con_caracteres_especiales_se_entrecomilla() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            titulo: Some("Fix: urgente #1".to_string()),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected = "---\nid: T-001\ntitulo: \"Fix: urgente #1\"\nestado: pendiente\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn titulo_numerico_o_booleano_se_entrecomilla() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        for (input, expected) in [
            ("2026", "\"2026\""),
            ("true", "\"true\""),
            ("- tarea", "\"- tarea\""),
        ] {
            let patch = TaskPatch {
                titulo: Some(input.to_string()),
                ..TaskPatch::default()
            };
            let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
            let text = String::from_utf8(result).unwrap();
            assert!(
                text.contains(&format!("titulo: {expected}\n")),
                "titulo {input:?} debería dar {expected:?}, salida: {text:?}"
            );
        }
    }

    #[test]
    fn titulo_simple_se_escribe_plano() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            titulo: Some("Tarea simple con acentos áéíóúñ".to_string()),
            ..TaskPatch::default()
        };
        let result = run_patch(&original, "tasks/T-001.md", &patch).unwrap();
        let expected = "---\nid: T-001\ntitulo: Tarea simple con acentos áéíóúñ\nestado: pendiente\n---\nbody\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    // --- patch_task_bytes: errores ---------------------------------------

    #[test]
    fn rechaza_por_conflict_ante_hash_distinto() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let err = patch_task_bytes(
            &original,
            "tasks/T-001.md",
            "hash-incorrecto",
            &patch_estado(TaskStatus::Hecha),
        )
        .unwrap_err();
        assert_eq!(err.code(), "CONFLICT");
    }

    #[test]
    fn rechaza_por_unsupported_ante_titulo_multilinea() {
        let original = "---\nid: T-001\ntitulo: |\n  multi\n  linea\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            titulo: Some("Nuevo".to_string()),
            ..TaskPatch::default()
        };
        let err = run_patch(&original, "tasks/T-001.md", &patch).unwrap_err();
        assert_eq!(err.code(), "UNSUPPORTED_YAML_FORMAT");
    }

    #[test]
    fn rechaza_por_unsupported_ante_bloque_indentado() {
        let original =
            "---\nid: T-001\ntitulo:\n  x: y\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        let patch = TaskPatch {
            titulo: Some("Nuevo".to_string()),
            ..TaskPatch::default()
        };
        let err = run_patch(&original, "tasks/T-001.md", &patch).unwrap_err();
        assert_eq!(err.code(), "UNSUPPORTED_YAML_FORMAT");
    }

    #[test]
    fn rechaza_titulo_vacio_o_con_salto_de_linea() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\nbody\n".as_bytes().to_vec();
        for malo in ["", "   ", "con\nsalto"] {
            let patch = TaskPatch {
                titulo: Some(malo.to_string()),
                ..TaskPatch::default()
            };
            let err = run_patch(&original, "tasks/T-001.md", &patch).unwrap_err();
            assert_eq!(err.code(), "INVALID_INPUT", "titulo {malo:?}");
        }
    }

    #[test]
    fn rechaza_por_invalid_frontmatter_ante_claves_duplicadas() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\nestado: hecha\n---\nbody\n".as_bytes().to_vec();
        let err = run_patch(&original, "tasks/T-001.md", &patch_estado(TaskStatus::Hecha))
            .unwrap_err();
        assert_eq!(err.code(), "INVALID_FRONTMATTER");
    }

    // --- patch_project_bytes ---------------------------------------------

    #[test]
    fn project_patch_preserva_bom_crlf_comentarios_campos_extra_y_cuerpo() {
        let mut original = UTF8_BOM.to_vec();
        original.extend_from_slice(
            "---\r\nnombre: Viejo # nota\r\ndescripcion: Desc vieja\r\ncreado: 2026-12-25\r\nresponsable: Ana\r\n---\r\n# Notas\r\nCuerpo intacto.\r\n"
                .as_bytes(),
        );
        let hash = sha256_hex(&original);
        let patch = ProjectPatch {
            nombre: Some("Nuevo: Proyecto".to_string()),
            descripcion: Some("Descripción nueva".to_string()),
            creado: Some("2026-12-29".to_string()),
        };
        let result = patch_project_bytes(&original, "project.md", &hash, &patch).unwrap();

        let mut expected = UTF8_BOM.to_vec();
        expected.extend_from_slice(
            "---\r\nnombre: \"Nuevo: Proyecto\" # nota\r\ndescripcion: Descripción nueva\r\ncreado: 2026-12-29\r\nresponsable: Ana\r\n---\r\n# Notas\r\nCuerpo intacto.\r\n"
                .as_bytes(),
        );
        assert_eq!(result, expected);
    }

    #[test]
    fn project_patch_inserta_campos_ausentes_y_elimina_opcionales_vacios() {
        let original = "---\nnombre: Demo\ndescripcion: Quitar\ncreado: 2026-12-25\nextra: 1\n---\nbody\n".as_bytes();
        let hash = sha256_hex(original);
        let patch = ProjectPatch {
            nombre: None,
            descripcion: Some(String::new()),
            creado: Some(String::new()),
        };
        let result = patch_project_bytes(original, "project.md", &hash, &patch).unwrap();
        assert_eq!(
            String::from_utf8(result).unwrap(),
            "---\nnombre: Demo\nextra: 1\n---\nbody\n"
        );

        let plain = "---\n---\nbody\n".as_bytes();
        let hash = sha256_hex(plain);
        let patch = ProjectPatch {
            nombre: Some("Proyecto".to_string()),
            descripcion: Some("Desc".to_string()),
            creado: Some("2026-12-29".to_string()),
        };
        let result = patch_project_bytes(plain, "project.md", &hash, &patch).unwrap();
        assert_eq!(
            String::from_utf8(result).unwrap(),
            "---\nnombre: Proyecto\ndescripcion: Desc\ncreado: 2026-12-29\n---\nbody\n"
        );
    }

    #[test]
    fn project_patch_antepone_frontmatter_sin_tocar_cuerpo_sin_frontmatter() {
        let mut original = UTF8_BOM.to_vec();
        original.extend_from_slice("Notas libres\r\nMás notas\r\n".as_bytes());
        let hash = sha256_hex(&original);
        let patch = ProjectPatch {
            nombre: Some("Proyecto".to_string()),
            descripcion: Some("Descripción".to_string()),
            creado: Some(String::new()),
        };
        let result = patch_project_bytes(&original, "project.md", &hash, &patch).unwrap();

        let mut expected = UTF8_BOM.to_vec();
        expected.extend_from_slice(
            "---\r\nnombre: Proyecto\r\ndescripcion: Descripción\r\n---\r\nNotas libres\r\nMás notas\r\n"
                .as_bytes(),
        );
        assert_eq!(result, expected);
    }

    #[test]
    fn project_patch_rechaza_conflicto_y_frontmatter_invalido_o_fecha_invalida() {
        let original = "---\nnombre: Demo\n---\nbody\n".as_bytes();
        let hash = sha256_hex(original);
        let patch = ProjectPatch::default();
        let err = patch_project_bytes(original, "project.md", "otro-hash", &patch).unwrap_err();
        assert_eq!(err.code(), "CONFLICT");

        let broken = "---\nnombre: [roto\n".as_bytes();
        let broken_hash = sha256_hex(broken);
        let err = patch_project_bytes(
            broken,
            "project.md",
            &broken_hash,
            &ProjectPatch {
                nombre: Some("Nuevo".to_string()),
                ..ProjectPatch::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_FRONTMATTER");

        let err = patch_project_bytes(
            original,
            "project.md",
            &hash,
            &ProjectPatch {
                creado: Some("2026-02-30".to_string()),
                ..ProjectPatch::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }

    // --- create_task_file -------------------------------------------------

    #[test]
    fn crea_archivo_con_slug_transliterado_y_plantilla_por_defecto() {
        let dir = tempfile::tempdir().unwrap();
        let (path, file_name, bytes) = create_task_file(
            dir.path(),
            "T-001",
            "Café Ñandú",
            TaskStatus::Pendiente,
            TaskPriority::Media,
            "2026-12-25",
            None,
        )
        .unwrap();

        assert_eq!(file_name, "T-001-cafe-nandu.md");
        assert_eq!(path.file_name().unwrap().to_str().unwrap(), file_name);

        let content = String::from_utf8(bytes.clone()).unwrap();
        assert!(!bytes.starts_with(&UTF8_BOM));
        assert!(!content.contains('\r'));
        assert!(content.starts_with("---\nid: T-001\ntitulo: Café Ñandú\nestado: pendiente\nprioridad: media\ncreada: 2026-12-25\n---\n"));
        assert!(content.ends_with("## Objetivo\n\n## Archivos que puede tocar\n\n## Verificación\n"));

        // El archivo quedó escrito en disco con los mismos bytes.
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn crea_archivo_con_colision_de_nombre() {
        let dir = tempfile::tempdir().unwrap();
        let tasks = dir.path().join("tasks");
        fs::create_dir_all(&tasks).unwrap();
        fs::write(tasks.join("T-001-cafe-nandu.md"), "existente").unwrap();

        let (path, file_name, _) = create_task_file(
            dir.path(),
            "T-001",
            "Café Ñandú",
            TaskStatus::Pendiente,
            TaskPriority::Media,
            "2026-12-25",
            None,
        )
        .unwrap();

        assert_eq!(file_name, "T-001-cafe-nandu-2.md");
        assert!(path.is_file());
    }

    #[test]
    fn crea_archivo_normaliza_body_a_lf() {
        let dir = tempfile::tempdir().unwrap();
        let (_, _, bytes) = create_task_file(
            dir.path(),
            "T-002",
            "Demo",
            TaskStatus::EnCurso,
            TaskPriority::Alta,
            "2026-12-25",
            Some("línea uno\r\nlínea dos\r\n"),
        )
        .unwrap();
        let content = String::from_utf8(bytes).unwrap();
        assert!(!content.contains('\r'));
        assert!(content.ends_with("línea uno\nlínea dos\n"));
    }

    #[test]
    fn crea_archivo_con_titulo_entrecomillado_si_es_necesario() {
        let dir = tempfile::tempdir().unwrap();
        let (_, _, bytes) = create_task_file(
            dir.path(),
            "T-003",
            "Fix: urgente",
            TaskStatus::Pendiente,
            TaskPriority::Media,
            "2026-12-25",
            None,
        )
        .unwrap();
        let content = String::from_utf8(bytes).unwrap();
        assert!(content.contains("titulo: \"Fix: urgente\"\n"));
    }

    #[test]
    fn crea_archivo_rechaza_titulo_invalido() {
        let dir = tempfile::tempdir().unwrap();
        let err = create_task_file(
            dir.path(),
            "T-001",
            "",
            TaskStatus::Pendiente,
            TaskPriority::Media,
            "2026-12-25",
            None,
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }
}
