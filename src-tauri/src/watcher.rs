//! Funciones puras de filtrado, clasificación y deduplicación de rutas para
//! el watcher (Fase 4, §6.2 de `docs/architecture.md`).
//!
//! En esta tarea (`T-016`) todavía no se arranca el debouncer, ni se consulta
//! el índice en memoria, ni se emiten eventos.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

/// Debounce usado por el watcher cuando se conecte el debouncer (Fase 4).
pub const DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(250);

/// Carpetas de ruido cuyo contenido debe ignorarse por completo.
pub const IGNORED_DIRS: &[&str] = &[".git", "node_modules", "target", "dist"];

/// Ruta relevante del workspace tras aplicar filtros y clasificación.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RelevantPath {
    /// `<rootDir>/_plantillas/<archivo>.md` (solo hijos directos).
    Template { file_name: String },
    /// `<rootDir>/<proyecto>/project.md`.
    ProjectFile { project_id: String },
    /// `<rootDir>/<proyecto>/tasks/<archivo>.md` (solo hijos directos).
    TaskFile {
        project_id: String,
        file_name: String,
    },
}

/// Indica si la ruta contiene algún componente de directorio de [`IGNORED_DIRS`].
pub fn is_ignored_noise(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Normal(part) => part
            .to_str()
            .is_some_and(|part| IGNORED_DIRS.contains(&part)),
        _ => false,
    })
}

/// Indica si el nombre del archivo corresponde a un temporal de escritura.
///
/// Se comparan los prefijos `.tmp` y `.~`, y el sufijo `.tmp`, sin distinguir
/// mayúsculas de minúsculas.
pub fn is_temporary_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.starts_with(".tmp") || lower.starts_with(".~") || lower.ends_with(".tmp")
}

/// Indica si el nombre del archivo termina en `.md` (sin distinguir mayúsculas).
pub fn is_markdown_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().ends_with(".md"))
}

/// Clasifica una ruta dentro de `root` en una variante de [`RelevantPath`].
///
/// Devuelve `None` para temporales, archivos que no son `.md`, ruido, rutas
/// fuera de `root`, `project.md` directamente en la raíz, carpetas ocultas,
/// subcarpetas dentro de `_plantillas/` o `tasks/`, y cualquier ruta con una
/// profundidad o estructura no permitida.
pub fn classify_path(root: &Path, path: &Path) -> Option<RelevantPath> {
    if is_temporary_file(path) || !is_markdown_file(path) {
        return None;
    }

    let relative = path.strip_prefix(root).ok()?;

    let mut parts: Vec<&str> = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if IGNORED_DIRS.contains(&part) {
                    return None;
                }
                parts.push(part);
            }
            // Rutas con prefijo, raíz o `..` no son hijos válidos de `root`.
            _ => return None,
        }
    }

    match parts.as_slice() {
        [dir, file] => {
            if *dir == "_plantillas" {
                Some(RelevantPath::Template {
                    file_name: (*file).to_string(),
                })
            } else if !dir.starts_with('.') && *file == "project.md" {
                Some(RelevantPath::ProjectFile {
                    project_id: (*dir).to_string(),
                })
            } else {
                None
            }
        }
        [project, tasks, file] => {
            if *project != "_plantillas"
                && !project.starts_with('.')
                && *tasks == "tasks"
                && !is_temporary_file(Path::new(file))
            {
                Some(RelevantPath::TaskFile {
                    project_id: (*project).to_string(),
                    file_name: (*file).to_string(),
                })
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Elimina rutas repetidas conservando la primera aparición.
///
/// La comparación normaliza separadores (`\` y `/`) y, en Windows, no
/// distingue mayúsculas de minúsculas para reconocer el mismo archivo.
pub fn dedupe_paths<I>(paths: I) -> Vec<PathBuf>
where
    I: IntoIterator<Item = PathBuf>,
{
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for path in paths {
        if seen.insert(dedupe_key(&path)) {
            result.push(path);
        }
    }
    result
}

/// Aplica todos los filtros a un lote de rutas, clasifica cada ruta relevante
/// y conserva solo la primera aparición en orden determinista.
pub fn filter_relevant_paths<I>(root: &Path, paths: I) -> Vec<RelevantPath>
where
    I: IntoIterator<Item = PathBuf>,
{
    let mut seen_paths = HashSet::new();
    let mut seen_relevant = HashSet::new();
    let mut result = Vec::new();

    for path in paths {
        if !seen_paths.insert(dedupe_key(&path)) {
            continue;
        }
        if let Some(relevant) = classify_path(root, &path) {
            if seen_relevant.insert(relevant.clone()) {
                result.push(relevant);
            }
        }
    }

    result
}

fn dedupe_key(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        normalized.to_ascii_lowercase()
    } else {
        normalized
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        PathBuf::from("workspace-root")
    }

    fn p(parts: &[&str]) -> PathBuf {
        let mut path = root();
        for part in parts {
            path.push(part);
        }
        path
    }

    #[test]
    fn constantes_del_watcher() {
        assert_eq!(DEBOUNCE_TIMEOUT, Duration::from_millis(250));
        assert_eq!(IGNORED_DIRS, &[".git", "node_modules", "target", "dist"]);
    }

    #[test]
    fn ignora_temporales_y_no_markdown() {
        let temporales = [
            p(&["proy", "tasks", ".tmp123.md"]),
            p(&["proy", "tasks", ".tmp.md"]),
            p(&["proy", "tasks", ".TMP-abc.MD"]),
            p(&["proy", "tasks", ".~lock.md"]),
            p(&["proy", "tasks", "foo.md.tmp"]),
            p(&["_plantillas", ".tmp-arquitecto.md"]),
        ];
        for path in &temporales {
            assert!(is_temporary_file(path), "deberia ser temporal: {path:?}");
            assert_eq!(classify_path(&root(), path), None);
        }

        let no_markdown = [
            p(&["proy", "tasks", "T-001.txt"]),
            p(&["proy", "tasks", "T-001.md.bak"]),
            p(&["proy", "tasks", "README"]),
            p(&["proy", "project.json"]),
            p(&["_plantillas", "arquitecto.txt"]),
        ];
        for path in &no_markdown {
            assert!(!is_markdown_file(path), "no deberia ser md: {path:?}");
            assert_eq!(classify_path(&root(), path), None);
        }
    }

    #[test]
    fn ignora_carpetas_de_ruido() {
        for dir in IGNORED_DIRS {
            let paths = [
                p(&[dir, "proy", "project.md"]),
                p(&["proy", dir, "tasks", "T-001.md"]),
                p(&[dir, "tasks", "T-001.md"]),
            ];
            for path in &paths {
                assert!(is_ignored_noise(path), "deberia ser ruido: {path:?}");
                assert_eq!(classify_path(&root(), path), None);
            }
        }

        assert!(!is_ignored_noise(&p(&["proy", "tasks", "T-001.md"])));
    }

    #[test]
    fn clasifica_plantilla_project_y_tarea_directa() {
        assert_eq!(
            classify_path(&root(), &p(&["_plantillas", "arquitecto.md"])),
            Some(RelevantPath::Template {
                file_name: "arquitecto.md".to_string(),
            })
        );
        assert_eq!(
            classify_path(&root(), &p(&["mi-proyecto", "project.md"])),
            Some(RelevantPath::ProjectFile {
                project_id: "mi-proyecto".to_string(),
            })
        );
        assert_eq!(
            classify_path(&root(), &p(&["mi-proyecto", "tasks", "T-001-demo.md"])),
            Some(RelevantPath::TaskFile {
                project_id: "mi-proyecto".to_string(),
                file_name: "T-001-demo.md".to_string(),
            })
        );
    }

    #[test]
    fn acepta_extension_md_sin_distinguir_mayusculas() {
        assert_eq!(
            classify_path(&root(), &p(&["proy", "tasks", "T-001.MD"])),
            Some(RelevantPath::TaskFile {
                project_id: "proy".to_string(),
                file_name: "T-001.MD".to_string(),
            })
        );
    }

    #[test]
    fn ignora_rutas_anidadas_no_permitidas_y_fuera_de_root() {
        let ignoradas = [
            // project.md en la raíz del workspace.
            p(&["project.md"]),
            // Carpeta de proyecto oculta.
            p(&[".oculto", "project.md"]),
            p(&[".oculto", "tasks", "T-001.md"]),
            // Subcarpetas dentro de _plantillas.
            p(&["_plantillas", "sub", "arquitecto.md"]),
            p(&["_plantillas", "tasks", "T-001.md"]),
            // Subcarpetas dentro de tasks o rutas de otra forma.
            p(&["proy", "tasks", "sub", "T-001.md"]),
            p(&["proy", "docs", "T-001.md"]),
            p(&["proy", "otro.md"]),
            p(&["proy"]),
        ];
        for path in &ignoradas {
            assert_eq!(classify_path(&root(), path), None, "ruta: {path:?}");
        }

        let fuera = [
            PathBuf::from("otro-root").join("proy").join("project.md"),
            PathBuf::from("otro-root").join("_plantillas").join("x.md"),
            PathBuf::from("otro-root")
                .join("proy")
                .join("tasks")
                .join("T-001.md"),
        ];
        for path in &fuera {
            assert_eq!(classify_path(&root(), path), None, "ruta: {path:?}");
        }
    }

    #[test]
    fn deduplica_rutas_conservando_primera_aparicion() {
        let a = p(&["proy", "tasks", "T-001.md"]);
        let b = p(&["proy", "project.md"]);
        let paths = vec![a.clone(), b.clone(), a.clone(), b.clone(), a.clone()];

        let unicas = dedupe_paths(paths);
        assert_eq!(unicas, vec![a, b]);
    }

    #[test]
    fn filtra_y_deduplica_eventos_repetidos() {
        let t1 = p(&["proy", "tasks", "T-001.md"]);
        let proj = p(&["proy", "project.md"]);
        let tpl = p(&["_plantillas", "ejecutor.md"]);
        let ruido = p(&[".git", "proy", "project.md"]);
        let tmp = p(&["proy", "tasks", ".tmp.md"]);
        let fuera = PathBuf::from("otro").join("proy").join("project.md");

        let paths = vec![
            t1.clone(),
            ruido,
            t1.clone(),
            tmp,
            tpl.clone(),
            proj.clone(),
            fuera,
            t1,
            proj,
        ];

        let relevantes = filter_relevant_paths(&root(), paths);
        assert_eq!(
            relevantes,
            vec![
                RelevantPath::TaskFile {
                    project_id: "proy".to_string(),
                    file_name: "T-001.md".to_string(),
                },
                RelevantPath::Template {
                    file_name: "ejecutor.md".to_string(),
                },
                RelevantPath::ProjectFile {
                    project_id: "proy".to_string(),
                },
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn tolera_separadores_mixtos_en_windows() {
        let root = Path::new(r"C:\workspace");
        let con_barra = Path::new(r"C:/workspace\proy/tasks/T-001.md");
        assert_eq!(
            classify_path(root, con_barra),
            Some(RelevantPath::TaskFile {
                project_id: "proy".to_string(),
                file_name: "T-001.md".to_string(),
            })
        );

        let duplicados = vec![
            PathBuf::from(r"C:\workspace\proy\project.md"),
            PathBuf::from("C:/workspace/proy/PROJECT.md"),
            PathBuf::from("c:/workspace/proy/project.md"),
        ];
        let relevantes = filter_relevant_paths(root, duplicados);
        assert_eq!(
            relevantes,
            vec![RelevantPath::ProjectFile {
                project_id: "proy".to_string(),
            }]
        );
    }
}
