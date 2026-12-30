//! Módulo de plantillas de prompts (Fase 3): escaneo de `_plantillas/*.md`,
//! detección de variables `{{nombre}}` y render en una sola pasada.
//!
//! - Sin dependencia `regex`: detección y sustitución con un escáner manual.
//! - `{{ruta}}` no se persiste; se resuelve desde el índice en memoria (Regla 8).
//! - Sustitución **no recursiva**: el valor de una variable no se vuelve a expandir.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use crate::error::AppError;
use crate::models::{ProjectSummary, TaskItem, TemplateSummary};

/// Variables automáticas reservadas (espejo de `docs/formato.md` §5.2).
pub const RESERVED_VARS: &[&str] = &["proyecto", "id", "titulo", "ruta"];

/// `true` si `name` es un nombre de variable válido: no vacío y todos sus
/// caracteres están en `[a-z0-9_]` (minúsculas ASCII, dígitos y guión bajo).
fn is_valid_var_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

/// Escanea `{{`…`}}` y devuelve las variables válidas en **orden de primera
/// aparición** y **sin duplicados**. Cualquier otra llave (`{{}}`, `{{Nombre}}`,
/// `{{dos palabras}}`, `{uno}`, `{{` sin cierre) se ignora.
pub fn find_variables(text: &str) -> Vec<String> {
    let mut vars: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            break;
        };
        let name = &after_open[..end];
        if is_valid_var_name(name) && !vars.iter().any(|v| v == name) {
            vars.push(name.to_string());
        }
        rest = &after_open[end + 2..];
    }
    vars
}

/// Escanea únicamente los `*.md` directos de `<root_dir>/_plantillas/` (no
/// recursivo). `id` = nombre de archivo sin `.md`. Ordenado por `id` ascendente.
/// Si `_plantillas/` no existe, devuelve `[]`.
pub fn scan_templates(root_dir: &Path) -> Vec<TemplateSummary> {
    let plantillas_dir = root_dir.join("_plantillas");
    let Ok(read_dir) = fs::read_dir(&plantillas_dir) else {
        return Vec::new();
    };

    let mut summaries = Vec::new();
    for entry in read_dir.flatten() {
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

        // `.md` son 3 bytes ASCII al final; el corte respeta el límite de carácter.
        let id = file_name[..file_name.len() - 3].to_string();

        let Ok(content) = fs::read_to_string(entry.path()) else {
            continue;
        };

        summaries.push(TemplateSummary {
            id,
            file_name,
            variables: find_variables(&content),
        });
    }

    summaries.sort_by(|a, b| a.id.cmp(&b.id));
    summaries
}

/// Rechaza `..`, `/`, `\` y caracteres fuera de `[a-z0-9_-]` (evita path
/// traversal al resolver `_plantillas/<id>.md`).
pub fn validate_template_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_'))
}

/// Renderiza una plantilla resolviendo variables automáticas (desde el índice
/// en memoria) y personalizadas (desde `values`). Sustitución en una sola
/// pasada (no recursiva).
pub fn render_template(
    template_text: &str,
    project: &ProjectSummary,
    task: &TaskItem,
    values: &HashMap<String, String>,
) -> Result<String, AppError> {
    let mut out = String::with_capacity(template_text.len());
    let mut rest = template_text;

    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        match after_open.find("}}") {
            Some(end) => {
                let name = &after_open[..end];
                if is_valid_var_name(name) {
                    out.push_str(&resolve_value(name, project, task, values)?);
                } else {
                    // Llave que no cumple la sintaxis: se copia literal.
                    out.push_str("{{");
                    out.push_str(name);
                    out.push_str("}}");
                }
                rest = &after_open[end + 2..];
            }
            None => {
                // `{{` sin cierre: se copia literal el resto y se termina.
                out.push_str("{{");
                out.push_str(after_open);
                return Ok(out);
            }
        }
    }

    out.push_str(rest);
    Ok(out)
}

/// Resuelve el valor de una variable: automática (reservada) o personalizada.
fn resolve_value(
    name: &str,
    project: &ProjectSummary,
    task: &TaskItem,
    values: &HashMap<String, String>,
) -> Result<String, AppError> {
    match name {
        "proyecto" => Ok(project.nombre.clone()),
        "id" => Ok(task.id.clone()),
        "titulo" => Ok(task.titulo.clone()),
        "ruta" => Ok(task.ruta.clone()),
        _ => match values.get(name) {
            Some(v) if !v.trim().is_empty() => Ok(v.clone()),
            _ => Err(AppError::InvalidInput {
                field: format!("values.{name}"),
                reason: format!("valor de '{name}' no proporcionado o vacío"),
            }),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{TaskPriority, TaskStatus};

    fn project() -> ProjectSummary {
        ProjectSummary {
            id: "proyecto".to_string(),
            nombre: "Generador".to_string(),
            descripcion: None,
            creado: None,
            dir_name: "proyecto".to_string(),
            project_md_hash: "x".repeat(64),
            task_counts: Default::default(),
            error_count: 0,
            project_file_error: None,
        }
    }

    fn task() -> TaskItem {
        TaskItem {
            id: "T-001".to_string(),
            titulo: "Demo".to_string(),
            estado: TaskStatus::Pendiente,
            prioridad: TaskPriority::Media,
            creada: Some("2026-12-25".to_string()),
            ruta: "tasks/T-001-demo.md".to_string(),
            file_name: "T-001-demo.md".to_string(),
            hash: "x".repeat(64),
            body: "cuerpo".to_string(),
            comentarios: Vec::new(),
            has_bom: false,
            eol: crate::models::EolStyle::Lf,
        }
    }

    fn no_values() -> HashMap<String, String> {
        HashMap::new()
    }

    // --- find_variables ---

    #[test]
    fn find_variables_detects_in_first_appearance_order_and_dedupes() {
        let text = "{{nombre}} y {{id}} y {{nombre}} otra vez";
        assert_eq!(find_variables(text), vec!["nombre", "id"]);
    }

    #[test]
    fn find_variables_accepts_digits_and_underscores() {
        assert_eq!(find_variables("{{var_1}} {{x}}"), vec!["var_1", "x"]);
    }

    #[test]
    fn find_variables_ignores_invalid_braces() {
        let text = "{{}} {{Nombre}} {{dos palabras}} {uno} {{sin_cierre";
        assert!(find_variables(text).is_empty());
    }

    #[test]
    fn find_variables_ignores_hyphenated_names() {
        assert!(find_variables("{{mi-var}}").is_empty());
    }

    // --- render_template ---

    #[test]
    fn render_resolves_automatic_variables() {
        let out = render_template(
            "{{proyecto}}/{{id}}/{{titulo}}/{{ruta}}",
            &project(),
            &task(),
            &no_values(),
        )
        .unwrap();
        assert_eq!(out, "Generador/T-001/Demo/tasks/T-001-demo.md");
    }

    #[test]
    fn render_resolves_custom_variables() {
        let values = HashMap::from([("contexto".to_string(), "hola mundo".to_string())]);
        let out = render_template("contexto: {{contexto}}", &project(), &task(), &values).unwrap();
        assert_eq!(out, "contexto: hola mundo");
    }

    #[test]
    fn render_is_non_recursive() {
        let values = HashMap::from([
            ("a".to_string(), "{{b}}".to_string()),
            ("b".to_string(), "boom".to_string()),
        ]);
        let out = render_template("{{a}}", &project(), &task(), &values).unwrap();
        assert_eq!(out, "{{b}}");
    }

    #[test]
    fn render_missing_custom_var_is_invalid_input() {
        let err = render_template("{{faltante}}", &project(), &task(), &no_values()).unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["details"]["field"], "values.faltante");
    }

    #[test]
    fn render_empty_custom_var_is_invalid_input() {
        let values = HashMap::from([("x".to_string(), "   ".to_string())]);
        let err = render_template("{{x}}", &project(), &task(), &values).unwrap_err();
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(v["details"]["field"], "values.x");
    }

    #[test]
    fn render_invalid_braces_are_literal() {
        let text = "{{}} {{Nombre}} {uno} {{sin cierre";
        let out = render_template(text, &project(), &task(), &no_values()).unwrap();
        assert_eq!(out, text);
    }

    #[test]
    fn render_empty_template_is_empty() {
        let out = render_template("", &project(), &task(), &no_values()).unwrap();
        assert_eq!(out, "");
    }

    // --- scan_templates ---

    #[test]
    fn scan_templates_reads_md_sorted_and_ignores_non_md() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("_plantillas")).unwrap();
        fs::write(dir.path().join("_plantillas/b.md"), "{{id}} y {{proyecto}}").unwrap();
        fs::write(dir.path().join("_plantillas/a.md"), "{{ruta}}").unwrap();
        fs::write(dir.path().join("_plantillas/nota.txt"), "{{x}}").unwrap();

        let summaries = scan_templates(dir.path());
        let ids: Vec<&str> = summaries.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b"]);
        assert_eq!(summaries[0].file_name, "a.md");
        assert_eq!(summaries[0].variables, vec!["ruta"]);
        assert_eq!(summaries[1].variables, vec!["id", "proyecto"]);
    }

    #[test]
    fn scan_templates_is_not_recursive() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("_plantillas/sub")).unwrap();
        fs::write(dir.path().join("_plantillas/a.md"), "{{ruta}}").unwrap();
        fs::write(dir.path().join("_plantillas/sub/b.md"), "{{id}}").unwrap();

        let summaries = scan_templates(dir.path());
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].id, "a");
    }

    #[test]
    fn scan_templates_absent_folder_returns_empty() {
        let dir = tempfile::tempdir().unwrap();
        assert!(scan_templates(dir.path()).is_empty());
    }

    // --- validate_template_id ---

    #[test]
    fn validate_template_id_accepts_safe_names() {
        assert!(validate_template_id("arquitecto"));
        assert!(validate_template_id("ejecutor_2"));
        assert!(validate_template_id("mi-plantilla"));
    }

    #[test]
    fn validate_template_id_rejects_traversal_and_invalid_chars() {
        assert!(!validate_template_id(""));
        assert!(!validate_template_id(".."));
        assert!(!validate_template_id("a/b"));
        assert!(!validate_template_id("a\\b"));
        assert!(!validate_template_id("Nombre"));
        assert!(!validate_template_id("dos palabras"));
        assert!(!validate_template_id("a.b"));
    }
}
