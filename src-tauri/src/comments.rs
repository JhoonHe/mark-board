//! Comentarios rápidos por tarea, guardados al final del cuerpo Markdown bajo
//! la sección `## Comentarios` como viñetas con marca de tiempo:
//!
//! ```markdown
//! ## Comentarios
//! - **YYYY-MM-DD HH:mm:** texto del comentario
//! ```
//!
//! Este módulo **solo** edita quirúrgicamente el cuerpo (nunca el frontmatter
//! YAML ni los campos ya existentes). La escritura atómica y la caché de eco
//! (`SelfWriteCache`) las realiza la capa de comandos, igual que en
//! `surgical_edit`.

use crate::error::AppError;
use crate::fs_utils::{sha256_hex, split_bom_and_detect_eol, split_frontmatter, UTF8_BOM};
use crate::models::{EolStyle, TaskComment};

/// Encabezado de sección que agrupa los comentarios al final del cuerpo.
const HEADING: &str = "## Comentarios";

/// Operación de parche sobre la sección de comentarios del cuerpo.
#[derive(Debug, Clone, PartialEq)]
pub enum CommentPatch {
    Add { timestamp: String, text: String },
    Remove { index: usize },
}

/// Resultado de localizar la sección `## Comentarios` dentro del cuerpo.
struct CommentsSection {
    comments: Vec<TaskComment>,
    /// `(inicio, fin)` en bytes de la sección completa (encabezado + viñetas),
    /// o `None` si el cuerpo no contiene dicha sección.
    span: Option<(usize, usize)>,
}

/// Normaliza el texto de un comentario a una sola línea (sustituyendo saltos
/// por espacios) y rechaza los vacíos.
pub fn sanitize_comment_text(raw: &str) -> Result<String, AppError> {
    // Un CRLF es un único salto de línea: se normaliza antes de sustituir.
    let text: String = raw
        .replace("\r\n", "\n")
        .chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .collect();
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::InvalidInput {
            field: "texto".to_string(),
            reason: "el comentario no puede estar vacío".to_string(),
        });
    }
    Ok(text)
}

/// Valida que `s` cumpla el formato exacto `YYYY-MM-DD HH:mm` con rangos
/// calendario/horarios básicos.
fn is_valid_comment_timestamp(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 16 {
        return false;
    }
    let d = |i: usize| b[i].is_ascii_digit();
    // YYYY-MM-DD HH:mm
    if !d(0) || !d(1) || !d(2) || !d(3) {
        return false;
    }
    if b[4] != b'-' {
        return false;
    }
    if !d(5) || !d(6) {
        return false;
    }
    if b[7] != b'-' {
        return false;
    }
    if !d(8) || !d(9) {
        return false;
    }
    if b[10] != b' ' {
        return false;
    }
    if !d(11) || !d(12) {
        return false;
    }
    if b[13] != b':' {
        return false;
    }
    if !d(14) || !d(15) {
        return false;
    }

    let month = (b[5] - b'0') * 10 + (b[6] - b'0');
    let day = (b[8] - b'0') * 10 + (b[9] - b'0');
    let hour = (b[11] - b'0') * 10 + (b[12] - b'0');
    let minute = (b[14] - b'0') * 10 + (b[15] - b'0');

    (1..=12).contains(&month) && (1..=31).contains(&day) && hour <= 23 && minute <= 59
}

/// Quita el EOL final de una línea (`\r\n`, `\n` o nada).
fn trim_line_ending(line: &str) -> &str {
    line.strip_suffix("\r\n")
        .or_else(|| line.strip_suffix('\n'))
        .unwrap_or(line)
}

/// Parsea una viñeta de comentario: `- **YYYY-MM-DD HH:mm:** texto`.
fn parse_comment_line(content: &str) -> Option<TaskComment> {
    let rest = content.strip_prefix("- **")?;
    let marker = rest.find(":**")?;
    let ts = &rest[..marker];
    if !is_valid_comment_timestamp(ts) {
        return None;
    }
    let after = &rest[marker + 3..];
    let text = after.strip_prefix(' ').unwrap_or(after);
    Some(TaskComment {
        timestamp: ts.to_string(),
        text: text.to_string(),
    })
}

/// Localiza la sección `## Comentarios` (al final del cuerpo) y extrae sus
/// comentarios. Preserva, vía `span`, los límites exactos para poder
/// reconstruir el cuerpo sin tocar el resto.
fn split_comments(body: &str) -> CommentsSection {
    let mut offset = 0usize;
    let mut heading_start: Option<usize> = None;
    let mut in_section = false;
    let mut comments: Vec<TaskComment> = Vec::new();
    let mut section_end = 0usize;

    while offset < body.len() {
        let rest = &body[offset..];
        let line_len = rest.find('\n').map(|i| i + 1).unwrap_or(rest.len());
        let line = &rest[..line_len];
        let content = trim_line_ending(line);
        let line_end = offset + line_len;

        if !in_section {
            if content.trim() == HEADING {
                in_section = true;
                heading_start = Some(offset);
                section_end = line_end;
            }
            offset = line_end;
            continue;
        }

        if content.trim().is_empty() {
            offset = line_end;
            continue;
        }
        if let Some(comment) = parse_comment_line(content) {
            comments.push(comment);
            section_end = line_end;
            offset = line_end;
            continue;
        }
        // Contenido no vacío y no reconocible: la sección termina aquí.
        break;
    }

    CommentsSection {
        comments,
        span: heading_start.map(|start| (start, section_end)),
    }
}

/// Extrae los comentarios del cuerpo (sin frontmatter), para reflejar el
/// contador y la lista en el frontend.
pub fn parse_comments(body: &str) -> Vec<TaskComment> {
    split_comments(body).comments
}

/// Reconstruye el cuerpo sustituyendo la sección `## Comentarios` existente por
/// la nueva lista (o eliminándola por completo si queda vacía), conservando
/// byte a byte el resto del contenido.
fn rebuild_comments_body(body: &str, eol: EolStyle, new_comments: &[TaskComment]) -> String {
    let eol_str: &str = match eol {
        EolStyle::Lf => "\n",
        EolStyle::Crlf => "\r\n",
    };

    let CommentsSection { span, .. } = split_comments(body);
    let (prefix, suffix) = match span {
        Some((start, end)) => (&body[..start], &body[end..]),
        None => (body, ""),
    };

    let trimmed = prefix.trim_end_matches(|c| c == '\r' || c == '\n');
    let mut out = String::with_capacity(body.len() + 32);

    if !trimmed.is_empty() {
        out.push_str(trimmed);
        if new_comments.is_empty() {
            // Se restauran los saltos finales del contenido previo a la sección.
            out.push_str(eol_str);
        } else {
            // Línea en blanco entre el contenido y el encabezado `## Comentarios`.
            out.push_str(eol_str);
            out.push_str(eol_str);
        }
    }

    if !new_comments.is_empty() {
        out.push_str(HEADING);
        out.push_str(eol_str);
        for comment in new_comments {
            out.push_str("- **");
            out.push_str(&comment.timestamp);
            out.push_str(":** ");
            out.push_str(&comment.text);
            out.push_str(eol_str);
        }
    }

    out.push_str(suffix);
    out
}

/// Aplica una operación de comentarios a los bytes crudos de una tarea,
/// devolviendo los nuevos bytes sin escribir a disco. Sigue las Reglas 2, 3, 7
/// y 10 de `AGENTS.md` (verificación optimista del hash y preservación de
/// BOM/EOL/frontmatter).
pub fn patch_task_comments_bytes(
    original: &[u8],
    ruta: &str,
    expected_hash: &str,
    patch: &CommentPatch,
) -> Result<Vec<u8>, AppError> {
    let current_hash = sha256_hex(original);
    if current_hash != expected_hash {
        return Err(AppError::Conflict {
            path: ruta.to_string(),
            expected_hash: expected_hash.to_string(),
            current_hash,
        });
    }

    let (has_bom, eol, text) = split_bom_and_detect_eol(original).map_err(|e| attach_path(e, ruta))?;
    let parts = split_frontmatter(text).map_err(|e| attach_path(e, ruta))?;

    let CommentsSection { comments, .. } = split_comments(parts.body);
    let mut new_comments = comments;

    match patch {
        CommentPatch::Add { timestamp, text } => {
            if !is_valid_comment_timestamp(timestamp) {
                return Err(AppError::InvalidInput {
                    field: "timestamp".to_string(),
                    reason: "la marca de tiempo debe tener formato 'YYYY-MM-DD HH:mm'".to_string(),
                });
            }
            let text = sanitize_comment_text(text)?;
            new_comments.push(TaskComment {
                timestamp: timestamp.clone(),
                text,
            });
        }
        CommentPatch::Remove { index } => {
            if *index >= new_comments.len() {
                return Err(AppError::InvalidInput {
                    field: "index".to_string(),
                    reason: "índice de comentario fuera de rango".to_string(),
                });
            }
            new_comments.remove(*index);
        }
    }

    let new_body = rebuild_comments_body(parts.body, eol, &new_comments);

    let mut out = Vec::with_capacity(original.len() + 32);
    if has_bom {
        out.extend_from_slice(&UTF8_BOM);
    }
    out.extend_from_slice(parts.open_delim.as_bytes());
    for line in &parts.frontmatter_lines {
        out.extend_from_slice(line.as_bytes());
    }
    out.extend_from_slice(parts.close_delim.as_bytes());
    out.extend_from_slice(new_body.as_bytes());

    Ok(out)
}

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

#[cfg(test)]
mod tests {
    use super::*;

    // --- parse_comments ---

    #[test]
    fn parse_comments_sin_seccion_devuelve_vacio() {
        assert_eq!(parse_comments("## Objetivo\ncuerpo\n"), Vec::new());
    }

    #[test]
    fn parse_comments_extrae_viñetas_validas_en_orden() {
        let body = "## Objetivo\ncuerpo\n\n## Comentarios\n- **2026-12-29 14:30:** primer comentario\n- **2026-12-29 15:02:** segundo\n";
        let comments = parse_comments(body);
        assert_eq!(comments.len(), 2);
        assert_eq!(comments[0].timestamp, "2026-12-29 14:30");
        assert_eq!(comments[0].text, "primer comentario");
        assert_eq!(comments[1].text, "segundo");
    }

    #[test]
    fn parse_comments_ignora_lineas_que_no_son_viñetas() {
        let body = "## Comentarios\nnota suelta\n- **2026-12-29 14:30:** válido\n";
        let comments = parse_comments(body);
        // "nota suelta" no es viñeta: detiene la lectura.
        assert!(comments.is_empty());
    }

    #[test]
    fn parse_comments_crlf_y_sin_salto_final() {
        let body = "## Comentarios\r\n- **2026-12-29 09:15:** hola\r\n";
        let comments = parse_comments(body);
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].text, "hola");
    }

    // --- sanitize_comment_text ---

    #[test]
    fn sanitize_recorta_y_colapsa_saltos_de_linea() {
        assert_eq!(sanitize_comment_text("   a\r\nb\nc   ").unwrap(), "a b c");
    }

    #[test]
    fn sanitize_rechaza_vacio() {
        assert!(sanitize_comment_text("   ").is_err());
        assert!(sanitize_comment_text("\n").is_err());
    }

    // --- patch_task_comments_bytes: añadir ---

    fn patch_add(timestamp: &str, text: &str) -> CommentPatch {
        CommentPatch::Add {
            timestamp: timestamp.to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn añadir_crea_la_seccion_tras_el_cuerpo_existente() {
        let original =
            "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\n## Objetivo\ncuerpo\n".as_bytes();
        let hash = sha256_hex(original);
        let result =
            patch_task_comments_bytes(original, "tasks/T-001.md", &hash, &patch_add("2026-12-29 14:30", "hola"))
                .unwrap();
        let expected =
            "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\n## Objetivo\ncuerpo\n\n## Comentarios\n- **2026-12-29 14:30:** hola\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn añadir_anexa_viñeta_a_seccion_existente() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\n## Objetivo\n\n## Comentarios\n- **2026-12-29 10:00:** primero\n".as_bytes();
        let hash = sha256_hex(original);
        let result = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &patch_add("2026-12-29 11:00", "segundo"),
        )
        .unwrap();
        let expected = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\n## Objetivo\n\n## Comentarios\n- **2026-12-29 10:00:** primero\n- **2026-12-29 11:00:** segundo\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn añadir_usando_crlf_preserva_todo_lo_demas() {
        let original = "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\n---\r\n## Objetivo\r\ncuerpo\r\n".as_bytes();
        let hash = sha256_hex(original);
        let result = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &patch_add("2026-12-29 08:05", "nota crlf"),
        )
        .unwrap();
        let expected = "---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\n---\r\n## Objetivo\r\ncuerpo\r\n\r\n## Comentarios\r\n- **2026-12-29 08:05:** nota crlf\r\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn añadir_rechaza_timestamp_invalido() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n".as_bytes();
        let hash = sha256_hex(original);
        let err = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &patch_add("29-12-2026 99:99", "x"),
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }

    #[test]
    fn añadir_rechaza_texto_vacio() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n".as_bytes();
        let hash = sha256_hex(original);
        let err = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &patch_add("2026-12-29 14:30", "   "),
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }

    // --- patch_task_comments_bytes: eliminar ---

    #[test]
    fn eliminar_quita_viñeta_y_conserva_las_restantes() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n\n## Comentarios\n- **2026-12-29 10:00:** uno\n- **2026-12-29 11:00:** dos\n- **2026-12-29 12:00:** tres\n".as_bytes();
        let hash = sha256_hex(original);
        let result = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &CommentPatch::Remove { index: 1 },
        )
        .unwrap();
        let expected = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n\n## Comentarios\n- **2026-12-29 10:00:** uno\n- **2026-12-29 12:00:** tres\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn eliminar_ultimo_comentario_borra_la_seccion_completa() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n\n## Comentarios\n- **2026-12-29 10:00:** unico\n".as_bytes();
        let hash = sha256_hex(original);
        let result = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &CommentPatch::Remove { index: 0 },
        )
        .unwrap();
        let expected = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n";
        assert_eq!(String::from_utf8(result).unwrap(), expected);
    }

    #[test]
    fn eliminar_con_indice_fuera_de_rango_es_error() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n".as_bytes();
        let hash = sha256_hex(original);
        let err = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            &hash,
            &CommentPatch::Remove { index: 5 },
        )
        .unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }

    // --- Regla 2: conflicto ---

    #[test]
    fn patch_rechaza_por_conflict_ante_hash_distinto() {
        let original = "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n".as_bytes();
        let err = patch_task_comments_bytes(
            original,
            "tasks/T-001.md",
            "hash-incorrecto",
            &patch_add("2026-12-29 14:30", "x"),
        )
        .unwrap_err();
        assert_eq!(err.code(), "CONFLICT");
    }
}
