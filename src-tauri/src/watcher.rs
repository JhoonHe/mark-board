//! Funciones puras de filtrado, clasificación y deduplicación de rutas, y
//! procesamiento de lotes de cambios externos para el watcher (Fase 4,
//! §6.2 y §6.3 de `docs/architecture.md`).
//!
//! Incluye la integración Tauri del debouncer (T-018): creación del debouncer,
//! gestión del watcher activo y emisión de eventos (`markboard://workspace-changed`
//! y `markboard://watcher-error`).

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{
    new_debouncer, DebounceEventHandler, DebounceEventResult, DebouncedEventBatch, Debouncer,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppError;
use crate::fs_utils::sha256_hex;
use crate::models::{
    WatcherErrorPayload, WorkspaceChangeKind, WorkspaceChangedPayload, WATCHER_ERROR_EVENT,
    WORKSPACE_CHANGED_EVENT,
};
use crate::scanner::{self, ProjectIndex, WorkspaceIndex};
use crate::AppState;

/// Debounce usado por el watcher (Fase 4, §6.1 de `docs/architecture.md`).
pub const DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(250);

/// Crea el debouncer de `notify` con debounce de 250 ms y registra `root` en
/// modo recursivo. Acepta un callback genérico (sin `AppHandle`) para poder
/// probarlo con un canal `std::sync::mpsc`.
pub fn create_debouncer<H>(
    root: &Path,
    handler: H,
) -> Result<Debouncer<RecommendedWatcher>, notify::Error>
where
    H: DebounceEventHandler,
{
    let mut debouncer = new_debouncer(DEBOUNCE_TIMEOUT, handler)?;
    debouncer
        .watcher()
        .watch(root, RecursiveMode::Recursive)?;
    Ok(debouncer)
}

/// Emite `markboard://watcher-error` con el mensaje indicado.
pub fn emit_watcher_error(app: &AppHandle, message: impl Into<String>) {
    let _ = app.emit(
        WATCHER_ERROR_EVENT,
        WatcherErrorPayload {
            message: message.into(),
        },
    );
}

/// Procesa un lote del debouncer: bloquea `AppState` solo durante
/// `process_batch`, suelta el guard y después emite el evento Tauri.
fn handle_debounce_event(app: &AppHandle, result: DebounceEventResult) {
    let batch = match result {
        Ok(batch) => batch,
        Err(err) => {
            emit_watcher_error(app, format!("error del watcher: {err}"));
            return;
        }
    };

    let outcome: Result<Option<WorkspaceChangedPayload>, String> = {
        let state = app.state::<Mutex<AppState>>();
        let processed = match state.lock() {
            Ok(mut guard) => process_batch(&mut guard, batch).map_err(|err| err.to_string()),
            Err(_) => Err("el estado global está bloqueado (mutex envenenado)".to_string()),
        };
        processed
    };

    match outcome {
        Ok(Some(payload)) => {
            let _ = app.emit(WORKSPACE_CHANGED_EVENT, payload);
        }
        Ok(None) => {}
        Err(message) => emit_watcher_error(app, message),
    }
}

/// Gestiona la instancia activa del watcher para poder arrancarlo, reemplazarlo
/// al cambiar `rootDir` y soltar el `Debouncer` anterior sin tocar `AppState`.
pub struct WatcherManager {
    debouncer: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

impl WatcherManager {
    pub fn new() -> Self {
        Self {
            debouncer: Mutex::new(None),
        }
    }

    /// Arranca un watcher recursivo sobre `root` y reemplaza al anterior.
    /// Si falla la creación, suelta cualquier watcher previo y devuelve error.
    pub fn start(&self, root: &Path, app: AppHandle) -> Result<(), String> {
        let created = create_debouncer(root, move |event| handle_debounce_event(&app, event));

        match created {
            Ok(debouncer) => {
                let mut slot = self
                    .debouncer
                    .lock()
                    .map_err(|_| "el watcher está bloqueado (mutex envenenado)".to_string())?;
                let previous = slot.replace(debouncer);
                drop(slot);
                drop(previous);
                Ok(())
            }
            Err(err) => {
                self.stop();
                Err(format!(
                    "no se pudo iniciar el watcher en '{}': {err}",
                    root.display()
                ))
            }
        }
    }

    /// Alias semántico para reiniciar el watcher con una nueva raíz.
    pub fn restart(&self, root: &Path, app: AppHandle) -> Result<(), String> {
        self.start(root, app)
    }

    /// Suelta el `Debouncer` activo (detiene el watcher) si existe.
    pub fn stop(&self) {
        if let Ok(mut slot) = self.debouncer.lock() {
            let previous = slot.take();
            drop(slot);
            drop(previous);
        }
    }
}

impl Default for WatcherManager {
    fn default() -> Self {
        Self::new()
    }
}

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
    /// `<rootDir>/<proyecto>/docs/tasks/<archivo>.md`: tarea legada que el
    /// escaneo migrará automáticamente a `tasks/`.
    LegacyTaskFile {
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
        [project, docs, tasks, file] => {
            if *project != "_plantillas"
                && !project.starts_with('.')
                && *docs == "docs"
                && *tasks == "tasks"
                && !is_temporary_file(Path::new(file))
            {
                Some(RelevantPath::LegacyTaskFile {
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

/// Procesa un lote de rutas de eventos externos (§6.3 de `docs/architecture.md`).
///
/// Purga ecos expirados, filtra/clasifica las rutas, ignora ecos de escritura
/// propia y cambios sin modificación real, y recalcula el índice completo con
/// `scanner::scan_workspace` solo si algún proyecto es candidato. Devuelve el
/// payload `incremental` únicamente si al menos un proyecto cambió realmente.
pub fn process_paths(
    state: &mut AppState,
    paths: &[PathBuf],
) -> Result<Option<WorkspaceChangedPayload>, AppError> {
    let Some(root_dir) = state.config.root_dir.clone() else {
        return Ok(None);
    };
    let root = Path::new(&root_dir);

    state.purge_expired_self_writes();

    let relevant = filter_relevant_paths(root, paths.iter().cloned());
    let mut candidates: BTreeSet<String> = BTreeSet::new();

    for item in relevant {
        let (project_id, path, task_file_name) = match item {
            // Las plantillas se releen al pedirlas: no tocan el índice ni emiten evento.
            RelevantPath::Template { .. } => continue,
            RelevantPath::ProjectFile { project_id } => {
                let path = root.join(&project_id).join("project.md");
                (project_id, path, None)
            }
            RelevantPath::TaskFile {
                project_id,
                file_name,
            } => {
                let path = root.join(&project_id).join("tasks").join(&file_name);
                (project_id, path, Some(file_name))
            }
            RelevantPath::LegacyTaskFile { project_id, .. } => {
                // Un cambio en docs/tasks/ obliga a reescanear para migrarlo a tasks/.
                candidates.insert(project_id);
                continue;
            }
        };

        match fs::read(&path) {
            Ok(bytes) => {
                let disk_hash = sha256_hex(&bytes);

                // Check 1: eco reciente de escritura propia (se mantiene hasta expirar).
                if is_self_write_echo(state, &path, &disk_hash) {
                    continue;
                }

                // Check 2: tarea o error ya indexado con el mismo hash (touch sin cambios).
                if let Some(file_name) = task_file_name.as_deref() {
                    if is_task_unchanged(&state.index, &project_id, file_name, &disk_hash) {
                        continue;
                    }
                }

                candidates.insert(project_id);
            }
            // Borrado o renombrado externo: el proyecto debe reescanearse.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                candidates.insert(project_id);
            }
            // Error transitorio (bloqueo/permiso): ignorar sin abortar el lote.
            Err(_) => continue,
        }
    }

    if candidates.is_empty() {
        return Ok(None);
    }

    let new_index = scanner::scan_workspace(root)?;
    let affected_projects = diff_projects(&state.index.projects, &new_index.projects);
    state.index = new_index;

    if affected_projects.is_empty() {
        return Ok(None);
    }

    Ok(Some(WorkspaceChangedPayload {
        kind: WorkspaceChangeKind::Incremental,
        affected_projects,
    }))
}

/// Reescanear completo del workspace (§6.2 de `docs/architecture.md`).
///
/// Sin `rootDir` deja el índice vacío. Con `rootDir` actualiza el índice y
/// devuelve siempre `kind: Rescan` con la unión ordenada de proyectos
/// anteriores y nuevos.
pub fn process_rescan(state: &mut AppState) -> Result<WorkspaceChangedPayload, AppError> {
    let Some(root_dir) = state.config.root_dir.clone() else {
        state.index = WorkspaceIndex {
            projects: Vec::new(),
        };
        return Ok(WorkspaceChangedPayload {
            kind: WorkspaceChangeKind::Rescan,
            affected_projects: Vec::new(),
        });
    };

    let new_index = scanner::scan_workspace(Path::new(&root_dir))?;

    let mut affected = BTreeSet::new();
    for project in &state.index.projects {
        affected.insert(project.dir_name.clone());
    }
    for project in &new_index.projects {
        affected.insert(project.dir_name.clone());
    }

    state.index = new_index;

    Ok(WorkspaceChangedPayload {
        kind: WorkspaceChangeKind::Rescan,
        affected_projects: affected.into_iter().collect(),
    })
}

/// Despacha un lote de `notify-debouncer-mini` a [`process_rescan`] o
/// [`process_paths`] según corresponda.
pub fn process_batch(
    state: &mut AppState,
    batch: DebouncedEventBatch,
) -> Result<Option<WorkspaceChangedPayload>, AppError> {
    match batch {
        DebouncedEventBatch::Rescan => process_rescan(state).map(Some),
        DebouncedEventBatch::Events(events) => {
            let paths: Vec<PathBuf> = events.into_iter().map(|event| event.path).collect();
            process_paths(state, &paths)
        }
        _ => Ok(None),
    }
}

fn is_self_write_echo(state: &AppState, path: &Path, disk_hash: &str) -> bool {
    let key = AppState::canonical_key(path);
    state
        .self_write_cache
        .get(&key)
        .is_some_and(|(cached_hash, _)| cached_hash == disk_hash)
}

fn is_task_unchanged(
    index: &WorkspaceIndex,
    project_id: &str,
    file_name: &str,
    disk_hash: &str,
) -> bool {
    let Some(project) = index
        .projects
        .iter()
        .find(|project| project.dir_name == project_id)
    else {
        return false;
    };

    project
        .tasks
        .iter()
        .any(|task| task.file_name == file_name && task.hash == disk_hash)
        || project
            .errors
            .iter()
            .any(|error| error.file_name == file_name && error.hash == disk_hash)
}

fn diff_projects(old: &[ProjectIndex], new: &[ProjectIndex]) -> Vec<String> {
    let mut affected = BTreeSet::new();

    for old_project in old {
        let new_project = new
            .iter()
            .find(|project| project.dir_name == old_project.dir_name);
        if new_project != Some(old_project) {
            affected.insert(old_project.dir_name.clone());
        }
    }

    for new_project in new {
        if !old
            .iter()
            .any(|project| project.dir_name == new_project.dir_name)
        {
            affected.insert(new_project.dir_name.clone());
        }
    }

    affected.into_iter().collect()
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
        assert_eq!(
            classify_path(&root(), &p(&["mi-proyecto", "docs", "tasks", "F1-01.md"])),
            Some(RelevantPath::LegacyTaskFile {
                project_id: "mi-proyecto".to_string(),
                file_name: "F1-01.md".to_string(),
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
