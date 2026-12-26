//! Utilidades base de sistema de archivos: SHA-256, BOM/EOL, partición del
//! bloque `---`, normalización de EOL, slugificación, escritura atómica y
//! resolución segura de rutas relativas.

use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::error::AppError;
use crate::models::EolStyle;

/// BOM UTF-8 (`0xEF 0xBB 0xBF`).
pub const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

/// Longitud máxima del slug (docs/formato.md §4.4).
const SLUG_MAX_LEN: usize = 40;

/// Calcula el SHA-256 de los bytes crudos y lo devuelve en hexadecimal en
/// minúsculas (64 caracteres). Regla 10.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Separa el BOM UTF-8 opcional, valida UTF-8 estricto y detecta el estilo de
/// salto de línea dominante (primera terminación de línea tras el BOM).
///
/// Devuelve `(has_bom, eol, text)` donde `text` es el contenido sin el BOM.
///
/// Los errores de decodificación se reportan como `INVALID_FRONTMATTER` con
/// `path` vacío; el llamante (scanner/editor) es quien adjunta la ruta real.
pub fn split_bom_and_detect_eol(bytes: &[u8]) -> Result<(bool, EolStyle, &str), AppError> {
    let (has_bom, rest) = match bytes.strip_prefix(&UTF8_BOM) {
        Some(rest) => (true, rest),
        None => (false, bytes),
    };

    let text = std::str::from_utf8(rest).map_err(|e| AppError::InvalidFrontmatter {
        path: String::new(),
        reason: format!("bytes UTF-8 inválidos: {e}"),
    })?;

    let eol = match text.find('\n') {
        Some(pos) if pos > 0 && text.as_bytes()[pos - 1] == b'\r' => EolStyle::Crlf,
        _ => EolStyle::Lf,
    };

    Ok((has_bom, eol, text))
}

/// Partes resultantes de separar el bloque de frontmatter de un archivo de
/// tareas (sin tocar ningún byte; cada slice conserva su EOL original).
#[derive(Debug, Clone, PartialEq)]
pub struct FrontmatterParts<'a> {
    /// Línea de apertura completa (ej. `"---\r\n"` o `"---\n"`).
    pub open_delim: &'a str,
    /// Líneas entre apertura y cierre, cada una con su EOL intacto.
    pub frontmatter_lines: Vec<&'a str>,
    /// Línea de cierre completa (ej. `"---\r\n"`, `"---\n"` o `"---"`).
    pub close_delim: &'a str,
    /// Cuerpo exacto tras la línea de cierre (no se modifica).
    pub body: &'a str,
}

/// Comprueba si una línea (con su EOL incluido o no) es un delimitador `---`
/// válido: `---` seguido únicamente de espacios/tabs opcionales.
fn is_delim_line(line: &str) -> bool {
    let without_eol = line
        .strip_suffix("\r\n")
        .or_else(|| line.strip_suffix('\n'))
        .unwrap_or(line);
    without_eol
        .strip_prefix("---")
        .map(|rest| rest.bytes().all(|b| b == b' ' || b == b'\t'))
        .unwrap_or(false)
}

/// Divide el texto (ya sin BOM) en sus cuatro partes de frontmatter según
/// `docs/formato.md` §1.3, preservando byte a byte el EOL de cada línea y el
/// cuerpo exacto. Fallo de apertura o cierre → `INVALID_FRONTMATTER`.
pub fn split_frontmatter(text: &str) -> Result<FrontmatterParts<'_>, AppError> {
    let mut lines = text.split_inclusive('\n');

    let open_delim = lines.next().unwrap_or("");
    if !is_delim_line(open_delim) {
        return Err(AppError::InvalidFrontmatter {
            path: String::new(),
            reason: "falta el delimitador de apertura '---' en la línea 1".to_string(),
        });
    }

    let mut frontmatter_lines = Vec::new();
    let mut close_delim: Option<&str> = None;
    for line in lines {
        if is_delim_line(line) {
            close_delim = Some(line);
            break;
        }
        frontmatter_lines.push(line);
    }

    let close_delim = close_delim.ok_or_else(|| AppError::InvalidFrontmatter {
        path: String::new(),
        reason: "falta el delimitador de cierre '---'".to_string(),
    })?;

    let consumed = open_delim.len()
        + frontmatter_lines.iter().map(|l| l.len()).sum::<usize>()
        + close_delim.len();
    let body = &text[consumed..];

    Ok(FrontmatterParts {
        open_delim,
        frontmatter_lines,
        close_delim,
        body,
    })
}

/// Normaliza los saltos de línea de `text` al estilo `eol` indicado (usado
/// para el `body` nuevo al editar, para no mezclar CRLF/LF en un mismo archivo).
pub fn normalize_eol(text: &str, eol: EolStyle) -> String {
    let target: &str = match eol {
        EolStyle::Lf => "\n",
        EolStyle::Crlf => "\r\n",
    };

    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push_str(target);
            }
            '\n' => out.push_str(target),
            other => out.push(other),
        }
    }
    out
}

/// Translitera un carácter acentuado/ñ básico a ASCII (minúsculas).
fn transliterate_char(c: char) -> String {
    let mapped = match c {
        'á' | 'à' | 'ä' | 'â' | 'ã' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
        'ñ' | 'Ñ' => 'n',
        other => other,
    };
    mapped.to_lowercase().collect()
}

/// Genera el slug de un título según `docs/formato.md` §4.4: minúsculas,
/// transliteración ASCII de vocales/ñ, secuencias fuera de `[a-z0-9]` → `-`,
/// recorte de `-` extremos y truncado a 40 caracteres (fallback `tarea`).
pub fn slugify_title(titulo: &str) -> String {
    let mut raw = String::with_capacity(titulo.len());
    for c in titulo.chars() {
        for lc in transliterate_char(c).chars() {
            if lc.is_ascii_alphanumeric() {
                raw.push(lc);
            } else {
                raw.push('-');
            }
        }
    }

    let mut collapsed = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for c in raw.chars() {
        if c == '-' {
            if !prev_dash {
                collapsed.push('-');
            }
            prev_dash = true;
        } else {
            collapsed.push(c);
            prev_dash = false;
        }
    }

    let trimmed = collapsed.trim_matches('-');
    let mut slug: String = trimmed.chars().take(SLUG_MAX_LEN).collect();
    if slug.is_empty() {
        slug = "tarea".to_string();
    }
    slug
}

/// Indica si un error de E/S es reintentable (acceso/sharing, típico en
/// Windows por antivirus o indexador).
fn is_retryable(e: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            return true;
        }
        // 5 = ERROR_ACCESS_DENIED, 32 = ERROR_SHARING_VIOLATION, 33 = ERROR_LOCK_VIOLATION.
        matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33))
    }
    #[cfg(not(windows))]
    {
        e.kind() == std::io::ErrorKind::PermissionDenied
    }
}

/// Escribe `bytes` en `dest` de forma atómica: archivo temporal en el mismo
/// directorio + `sync_all` + `persist` (Regla 3). Reintenta hasta 3 veces con
/// backoff 25/50 ms solo ante errores de acceso/sharing en Windows.
pub fn atomic_write_bytes(dest: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = dest.parent().ok_or_else(|| AppError::IoError {
        path: dest.display().to_string(),
        reason: "la ruta de destino no tiene directorio padre".to_string(),
    })?;

    let mut last_error: Option<std::io::Error> = None;
    for attempt in 0..3u32 {
        match write_atomic_once(dest, parent, bytes) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let retryable = is_retryable(&e);
                last_error = Some(e);
                if !retryable || attempt >= 2 {
                    break;
                }
                let backoff_ms = if attempt == 0 { 25 } else { 50 };
                std::thread::sleep(Duration::from_millis(backoff_ms));
            }
        }
    }

    Err(AppError::IoError {
        path: dest.display().to_string(),
        reason: last_error
            .expect("se ejecutó al menos un intento de escritura")
            .to_string(),
    })
}

fn write_atomic_once(dest: &Path, parent: &Path, bytes: &[u8]) -> Result<(), std::io::Error> {
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(dest).map_err(|e| e.error)?;
    Ok(())
}

/// Resuelve una ruta relativa dentro de `project_root`, rechazando rutas
/// absolutas y componentes `..` (path traversal).
pub fn resolve_safe_child(project_root: &Path, relative: &str) -> Result<PathBuf, AppError> {
    let rel = Path::new(relative);

    if rel.is_absolute() {
        return Err(AppError::InvalidInput {
            field: "ruta".to_string(),
            reason: "no se permiten rutas absolutas".to_string(),
        });
    }

    for comp in rel.components() {
        match comp {
            Component::ParentDir => {
                return Err(AppError::InvalidInput {
                    field: "ruta".to_string(),
                    reason: "no se permite '..' en la ruta".to_string(),
                });
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::InvalidInput {
                    field: "ruta".to_string(),
                    reason: "no se permiten rutas absolutas".to_string(),
                });
            }
            _ => {}
        }
    }

    Ok(project_root.join(rel))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bom() -> Vec<u8> {
        UTF8_BOM.to_vec()
    }

    // --- sha256_hex ---

    #[test]
    fn sha256_is_64_lowercase_hex() {
        let h = sha256_hex(b"abc");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn hash_changes_with_eol() {
        assert_ne!(sha256_hex(b"a\nb\n"), sha256_hex(b"a\r\nb\r\n"));
    }

    #[test]
    fn hash_changes_with_bom() {
        let mut with_bom = bom();
        with_bom.extend_from_slice(b"a\n");
        assert_ne!(sha256_hex(b"a\n"), sha256_hex(&with_bom));
    }

    // --- split_bom_and_detect_eol ---

    #[test]
    fn bom_plus_crlf() {
        let mut bytes = bom();
        bytes.extend_from_slice("titulo: demo\r\nestado: pendiente\r\n".as_bytes());
        let (has_bom, eol, text) = split_bom_and_detect_eol(&bytes).unwrap();
        assert!(has_bom);
        assert_eq!(eol, EolStyle::Crlf);
        assert_eq!(text, "titulo: demo\r\nestado: pendiente\r\n");
    }

    #[test]
    fn bom_plus_lf() {
        let mut bytes = bom();
        bytes.extend_from_slice("titulo: demo\n".as_bytes());
        let (has_bom, eol, text) = split_bom_and_detect_eol(&bytes).unwrap();
        assert!(has_bom);
        assert_eq!(eol, EolStyle::Lf);
        assert_eq!(text, "titulo: demo\n");
    }

    #[test]
    fn pure_lf() {
        let (has_bom, eol, text) = split_bom_and_detect_eol("a\nb\n".as_bytes()).unwrap();
        assert!(!has_bom);
        assert_eq!(eol, EolStyle::Lf);
        assert_eq!(text, "a\nb\n");
    }

    #[test]
    fn pure_crlf() {
        let (has_bom, eol, text) = split_bom_and_detect_eol("a\r\nb\r\n".as_bytes()).unwrap();
        assert!(!has_bom);
        assert_eq!(eol, EolStyle::Crlf);
        assert_eq!(text, "a\r\nb\r\n");
    }

    #[test]
    fn single_line_is_lf() {
        let (has_bom, eol, text) = split_bom_and_detect_eol("solo una linea".as_bytes()).unwrap();
        assert!(!has_bom);
        assert_eq!(eol, EolStyle::Lf);
        assert_eq!(text, "solo una linea");
    }

    #[test]
    fn invalid_utf8_is_error() {
        let bytes = [0xC3, 0x28]; // secuencia UTF-8 inválida
        assert!(split_bom_and_detect_eol(&bytes).is_err());
    }

    // --- split_frontmatter ---

    #[test]
    fn splits_lf_preserving_body() {
        let text = "---\nid: T-001\ntitulo: demo\n---\n## Objetivo\nhola\n";
        let parts = split_frontmatter(text).unwrap();
        assert_eq!(parts.open_delim, "---\n");
        assert_eq!(
            parts.frontmatter_lines,
            vec!["id: T-001\n", "titulo: demo\n"]
        );
        assert_eq!(parts.close_delim, "---\n");
        assert_eq!(parts.body, "## Objetivo\nhola\n");
    }

    #[test]
    fn splits_crlf_preserving_eol() {
        let text = "---\r\nid: T-001\r\n---\r\nbody\r\n";
        let parts = split_frontmatter(text).unwrap();
        assert_eq!(parts.open_delim, "---\r\n");
        assert_eq!(parts.frontmatter_lines, vec!["id: T-001\r\n"]);
        assert_eq!(parts.close_delim, "---\r\n");
        assert_eq!(parts.body, "body\r\n");
    }

    #[test]
    fn close_delim_at_eof_without_newline() {
        let text = "---\nid: T-001\n---";
        let parts = split_frontmatter(text).unwrap();
        assert_eq!(parts.close_delim, "---");
        assert_eq!(parts.body, "");
    }

    #[test]
    fn missing_close_is_error() {
        let text = "---\nid: T-001\ntitulo: demo\n";
        let err = split_frontmatter(text).unwrap_err();
        assert_eq!(err.code(), "INVALID_FRONTMATTER");
    }

    #[test]
    fn missing_open_is_error() {
        let text = "id: T-001\n---\n";
        assert!(split_frontmatter(text).is_err());
    }

    #[test]
    fn empty_frontmatter_splits_but_is_not_rejected_here() {
        let text = "---\n---\n";
        let parts = split_frontmatter(text).unwrap();
        assert!(parts.frontmatter_lines.is_empty());
        assert_eq!(parts.body, "");
    }

    #[test]
    fn four_dashes_is_not_a_delimiter() {
        let text = "----\nid: T-001\n---\n";
        assert!(split_frontmatter(text).is_err());
    }

    // --- normalize_eol ---

    #[test]
    fn normalize_crlf_to_lf() {
        assert_eq!(normalize_eol("a\r\nb\nc", EolStyle::Lf), "a\nb\nc");
    }

    #[test]
    fn normalize_mixed_to_crlf() {
        assert_eq!(normalize_eol("a\r\nb\nc", EolStyle::Crlf), "a\r\nb\r\nc");
    }

    // --- slugify_title ---

    #[test]
    fn slug_lowercases_and_transliterates_accents_and_enie() {
        assert_eq!(slugify_title("Tarea con Acentos y Ñandú"), "tarea-con-acentos-y-nandu");
    }

    #[test]
    fn slug_replaces_punctuation_with_dashes_and_collapses() {
        assert_eq!(slugify_title("Fix #123: error"), "fix-123-error");
    }

    #[test]
    fn slug_trims_and_truncates_to_40() {
        let long = "a".repeat(100);
        assert_eq!(slugify_title(&long).len(), 40);
    }

    #[test]
    fn slug_falls_back_to_tarea_when_empty() {
        assert_eq!(slugify_title("¡¡¡"), "tarea");
        assert_eq!(slugify_title(""), "tarea");
    }

    // --- atomic_write_bytes ---

    #[test]
    fn atomic_write_overwrites_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("tarea.md");

        std::fs::write(&dest, b"contenido viejo").unwrap();
        let new_bytes = b"---\nid: T-001\n---\ncontenido nuevo\n";
        atomic_write_bytes(&dest, new_bytes).unwrap();

        let read = std::fs::read(&dest).unwrap();
        assert_eq!(read, new_bytes);
        assert_eq!(sha256_hex(&read), sha256_hex(new_bytes));
    }

    #[test]
    fn atomic_write_creates_new_file() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("nueva.md");
        atomic_write_bytes(&dest, b"hola").unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"hola");
    }

    // --- resolve_safe_child ---

    #[test]
    fn resolve_safe_child_joins_relative() {
        let root = Path::new("C:/proyecto");
        let resolved = resolve_safe_child(root, "tasks/T-001-demo.md").unwrap();
        assert_eq!(resolved, PathBuf::from("C:/proyecto/tasks/T-001-demo.md"));
    }

    #[test]
    fn resolve_safe_child_rejects_parent_dir() {
        let root = Path::new("C:/proyecto");
        assert!(resolve_safe_child(root, "../otro.md").is_err());
        assert!(resolve_safe_child(root, "tasks/../../x.md").is_err());
    }

    #[test]
    fn resolve_safe_child_rejects_absolute() {
        let root = Path::new("C:/proyecto");
        assert!(resolve_safe_child(root, "C:/otro/x.md").is_err());
    }
}
