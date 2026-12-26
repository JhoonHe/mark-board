//! Pruebas de integración de Fase 4 (tareas T-017 y T-018): supresión de eco
//! con `SelfWriteCache`, actualización incremental del índice en memoria,
//! reescaneo completo y debouncer real sobre carpetas temporales.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use markboard_lib::commands;
use markboard_lib::fs_utils::sha256_hex;
use markboard_lib::models::{
    AppConfig, RenderPromptInput, TaskPriority, TaskStatus, ThemePreference, UiPrefs,
    WorkspaceChangeKind,
};
use markboard_lib::scanner::{scan_workspace, WorkspaceIndex};
use markboard_lib::watcher::{create_debouncer, process_batch, process_paths, process_rescan};
use markboard_lib::{AppState, SELF_WRITE_TTL};
use notify_debouncer_mini::{
    DebounceEventResult, DebouncedEvent, DebouncedEventBatch, DebouncedEventKind,
};

/// Escribe `content` en `root/<rel>`, creando los directorios intermedios.
fn write(root: &Path, rel: &str, content: &str) -> PathBuf {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
    path
}

fn task_content(id: &str, titulo: &str, estado: &str, prioridad: &str, body: &str) -> String {
    format!(
        "---\nid: {id}\ntitulo: {titulo}\nestado: {estado}\nprioridad: {prioridad}\ncreada: 2026-12-25\n---\n{body}"
    )
}

fn config_for(root: &Path) -> AppConfig {
    AppConfig {
        root_dir: Some(root.display().to_string()),
        ui_prefs: UiPrefs {
            selected_project_id: None,
            theme: ThemePreference::System,
        },
    }
}

/// Estado con `root_dir` apuntando a `root` e índice escaneado desde disco.
fn state_for(root: &Path) -> AppState {
    AppState::new(config_for(root), scan_workspace(root).unwrap())
}

fn events_batch(paths: &[PathBuf]) -> DebouncedEventBatch {
    DebouncedEventBatch::Events(
        paths
            .iter()
            .cloned()
            .map(|path| DebouncedEvent::new(path, DebouncedEventKind::Any))
            .collect(),
    )
}

#[test]
fn self_write_echo_is_ignored_and_kept_within_ttl() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\nnombre: Proyecto\n---\n");
    let task_path = write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        &task_content(
            "T-001",
            "Original",
            "pendiente",
            "media",
            "## Objetivo\noriginal\n",
        ),
    );

    let mut state = state_for(root.path());
    let index_before = state.index.clone();

    let own_content = task_content(
        "T-001",
        "Guardada por la app",
        "en_curso",
        "alta",
        "## Objetivo\npropia\n",
    );
    fs::write(&task_path, own_content.as_bytes()).unwrap();
    state.register_self_write(&task_path, &sha256_hex(own_content.as_bytes()));

    assert_eq!(
        process_paths(&mut state, std::slice::from_ref(&task_path)).unwrap(),
        None
    );
    assert_eq!(state.index, index_before);
    // La entrada se mantiene dentro del TTL para absorber ráfagas del guardado.
    assert!(state
        .self_write_cache
        .values()
        .any(|(hash, _)| hash == &sha256_hex(own_content.as_bytes())));

    // Segunda notificación dentro del TTL también se ignora.
    assert_eq!(process_paths(&mut state, &[task_path]).unwrap(), None);
    assert_eq!(state.index, index_before);
}

#[test]
fn expired_self_write_entry_is_not_suppressed() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let task_path = write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        &task_content(
            "T-001",
            "Original",
            "pendiente",
            "media",
            "## Objetivo\noriginal\n",
        ),
    );

    let mut state = state_for(root.path());

    let new_content = task_content(
        "T-001",
        "Cambio externo",
        "en_curso",
        "alta",
        "## Objetivo\nnuevo\n",
    );
    fs::write(&task_path, new_content.as_bytes()).unwrap();
    let new_hash = sha256_hex(new_content.as_bytes());

    let canonical = fs::canonicalize(&task_path).unwrap();
    let expired = Instant::now()
        .checked_sub(SELF_WRITE_TTL + Duration::from_secs(1))
        .unwrap();
    state
        .self_write_cache
        .insert(canonical, (new_hash.clone(), expired));

    let payload = process_paths(&mut state, &[task_path])
        .unwrap()
        .expect("un eco expirado debe detectarse como cambio externo");

    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto"]);
    let task = &state.index.projects[0].tasks[0];
    assert_eq!(task.hash, new_hash);
    assert_eq!(task.estado, TaskStatus::EnCurso);
    assert_eq!(task.titulo, "Cambio externo");
}

#[test]
fn touch_event_without_hash_change_returns_none() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let task_path = write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        &task_content("T-001", "Demo", "pendiente", "media", "## Objetivo\nbody\n"),
    );

    let mut state = state_for(root.path());
    let index_before = state.index.clone();

    // Reescribir exactamente los mismos bytes (touch sin cambio de hash).
    let same_bytes = fs::read(&task_path).unwrap();
    fs::write(&task_path, &same_bytes).unwrap();

    assert_eq!(process_paths(&mut state, &[task_path]).unwrap(), None);
    assert_eq!(state.index, index_before);
}

#[test]
fn external_task_edit_updates_index_and_emits_incremental() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let task_path = write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        &task_content(
            "T-001",
            "Titulo viejo",
            "pendiente",
            "baja",
            "## Objetivo\nviejo\n",
        ),
    );

    let mut state = state_for(root.path());

    let edited = task_content(
        "T-001",
        "Titulo externo",
        "en_curso",
        "alta",
        "## Objetivo\ncuerpo editado externamente\n",
    );
    fs::write(&task_path, edited.as_bytes()).unwrap();
    let edited_hash = sha256_hex(edited.as_bytes());

    let payload = process_paths(&mut state, &[task_path])
        .unwrap()
        .expect("debe emitir payload incremental");

    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto"]);

    let project = &state.index.projects[0];
    assert_eq!(project.tasks.len(), 1);
    let task = &project.tasks[0];
    assert_eq!(task.titulo, "Titulo externo");
    assert_eq!(task.estado, TaskStatus::EnCurso);
    assert_eq!(task.prioridad, TaskPriority::Alta);
    assert!(task.body.contains("cuerpo editado externamente"));
    assert_eq!(task.hash, edited_hash);
    assert_eq!(project.task_counts.en_curso, 1);
}

#[test]
fn external_task_rename_updates_ruta_and_render_prompt() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\nnombre: Proyecto\n---\n");
    let old_path = write(
        root.path(),
        "proyecto/tasks/T-001-vieja.md",
        &task_content("T-001", "Renombrada", "pendiente", "media", "## Objetivo\nbody\n"),
    );
    write(
        root.path(),
        "_plantillas/arquitecto.md",
        "Lee `{{ruta}}`",
    );

    let mut state = state_for(root.path());

    let new_path = root.path().join("proyecto/tasks/T-001-nombre-nuevo.md");
    fs::rename(&old_path, &new_path).unwrap();

    let payload = process_paths(&mut state, &[old_path, new_path])
        .unwrap()
        .expect("el renombrado externo debe emitir incremental");

    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto"]);

    let project = &state.index.projects[0];
    assert_eq!(project.tasks.len(), 1);
    let task = &project.tasks[0];
    assert_eq!(task.file_name, "T-001-nombre-nuevo.md");
    assert_eq!(task.ruta, "tasks/T-001-nombre-nuevo.md");
    assert!(!task.ruta.contains('\\'));

    let rendered = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "arquitecto".into(),
            values: HashMap::new(),
        },
    )
    .unwrap();
    assert_eq!(rendered, "Lee `tasks/T-001-nombre-nuevo.md`");
    assert!(!rendered.contains('\\'));
}

#[test]
fn external_delete_duplicate_and_invalid_task_update_errors_without_touching_files() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let base_content = task_content("T-001", "Base", "pendiente", "media", "## Objetivo\nbase\n");
    let base_path = write(root.path(), "proyecto/tasks/T-001-base.md", &base_content);
    let deleted_path = write(
        root.path(),
        "proyecto/tasks/T-002-borrar.md",
        &task_content("T-002", "Borrar", "pendiente", "media", "## Objetivo\nborrar\n"),
    );

    let mut state = state_for(root.path());
    assert_eq!(state.index.projects[0].tasks.len(), 2);

    fs::remove_file(&deleted_path).unwrap();

    let duplicate_content = task_content(
        "T-001",
        "Duplicada",
        "hecha",
        "alta",
        "## Objetivo\nduplicada\n",
    );
    let duplicate_path = write(
        root.path(),
        "proyecto/tasks/duplicada.md",
        &duplicate_content,
    );

    let invalid_content = "---\nid: T-003\ntitulo: Rota\nestado: bloqueada\n---\nbody\n";
    let invalid_path = write(root.path(), "proyecto/tasks/invalida.md", invalid_content);

    let payload = process_paths(
        &mut state,
        &[deleted_path.clone(), duplicate_path.clone(), invalid_path.clone()],
    )
    .unwrap()
    .expect("debe emitir incremental");

    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto"]);

    let project = &state.index.projects[0];
    // Las dos tareas T-001 colisionan y la inválida falla: no queda ninguna tarea válida.
    assert!(project.tasks.is_empty());
    assert_eq!(project.errors.len(), 3);

    let duplicate_errors: Vec<_> = project
        .errors
        .iter()
        .filter(|e| e.code == "DUPLICATE_TASK_ID")
        .collect();
    assert_eq!(duplicate_errors.len(), 2);
    assert!(duplicate_errors
        .iter()
        .all(|e| e.duplicate_id.as_deref() == Some("T-001")));
    let duplicate_names: Vec<&str> = duplicate_errors
        .iter()
        .map(|e| e.file_name.as_str())
        .collect();
    assert!(duplicate_names.contains(&"T-001-base.md"));
    assert!(duplicate_names.contains(&"duplicada.md"));

    let invalid_error = project
        .errors
        .iter()
        .find(|e| e.code == "INVALID_FRONTMATTER")
        .expect("debe reportar el archivo con frontmatter inválido");
    assert_eq!(invalid_error.ruta, "tasks/invalida.md");
    assert_eq!(invalid_error.file_name, "invalida.md");
    assert_eq!(invalid_error.hash, sha256_hex(invalid_content.as_bytes()));

    // Los archivos externos permanecen intactos y el borrado sigue borrado.
    assert!(!deleted_path.exists());
    assert_eq!(fs::read_to_string(&duplicate_path).unwrap(), duplicate_content);
    assert_eq!(fs::read_to_string(&invalid_path).unwrap(), invalid_content);
    assert_eq!(fs::read_to_string(&base_path).unwrap(), base_content);

    // El borrado elimina la tarea del índice anterior (T-002 ya no aparece).
    assert!(project
        .errors
        .iter()
        .all(|e| e.file_name != "T-002-borrar.md"));
}

#[test]
fn external_project_add_and_remove_are_reported() {
    let root = tempfile::tempdir().unwrap();
    write(
        root.path(),
        "proyecto-a/project.md",
        "---\nnombre: Proyecto A\n---\n",
    );

    let mut state = state_for(root.path());
    assert_eq!(
        state.index.projects[0].dir_name,
        "proyecto-a"
    );

    // Alta externa de proyecto.
    let project_b = write(
        root.path(),
        "proyecto-b/project.md",
        "---\nnombre: Proyecto B\n---\n",
    );
    let payload = process_paths(&mut state, &[project_b])
        .unwrap()
        .expect("el alta de proyecto debe emitir incremental");
    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto-b"]);
    let dir_names: Vec<&str> = state
        .index
        .projects
        .iter()
        .map(|p| p.dir_name.as_str())
        .collect();
    assert_eq!(dir_names, vec!["proyecto-a", "proyecto-b"]);

    // Baja externa de proyecto.
    fs::remove_dir_all(root.path().join("proyecto-a")).unwrap();
    let payload = process_paths(
        &mut state,
        &[root.path().join("proyecto-a/project.md")],
    )
    .unwrap()
    .expect("la baja de proyecto debe emitir incremental");
    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto-a"]);
    let dir_names: Vec<&str> = state
        .index
        .projects
        .iter()
        .map(|p| p.dir_name.as_str())
        .collect();
    assert_eq!(dir_names, vec!["proyecto-b"]);
}

#[test]
fn template_only_and_noise_batches_return_none() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let mut state = state_for(root.path());
    let index_before = state.index.clone();

    let template_path = write(root.path(), "_plantillas/arquitecto.md", "{{ruta}}");
    let noise_git = write(root.path(), ".git/proyecto/project.md", "ruido");
    let noise_node = write(root.path(), "node_modules/proyecto/tasks/T-001.md", "ruido");
    let non_md = write(root.path(), "proyecto/tasks/notas.txt", "no md");
    let temporary = write(root.path(), "proyecto/tasks/.tmp-demo.md", "tmp");

    assert_eq!(
        process_paths(
            &mut state,
            &[template_path.clone(), noise_git, noise_node, non_md, temporary]
        )
        .unwrap(),
        None
    );
    assert_eq!(state.index, index_before);

    // También a través del despacho de lotes de eventos.
    assert_eq!(
        process_batch(&mut state, events_batch(&[template_path])).unwrap(),
        None
    );
    assert_eq!(state.index, index_before);
}

#[test]
fn process_rescan_reports_union_of_previous_and_new_projects() {
    let root = tempfile::tempdir().unwrap();
    write(
        root.path(),
        "proyecto-a/project.md",
        "---\nnombre: Proyecto A\n---\n",
    );
    write(
        root.path(),
        "proyecto-b/project.md",
        "---\nnombre: Proyecto B\n---\n",
    );

    let mut state = state_for(root.path());

    // Cambios en disco: se agrega C y se elimina B.
    write(
        root.path(),
        "proyecto-c/project.md",
        "---\nnombre: Proyecto C\n---\n",
    );
    fs::remove_dir_all(root.path().join("proyecto-b")).unwrap();

    let payload = process_rescan(&mut state).unwrap();
    assert_eq!(payload.kind, WorkspaceChangeKind::Rescan);
    assert_eq!(
        payload.affected_projects,
        vec!["proyecto-a", "proyecto-b", "proyecto-c"]
    );
    let dir_names: Vec<&str> = state
        .index
        .projects
        .iter()
        .map(|p| p.dir_name.as_str())
        .collect();
    assert_eq!(dir_names, vec!["proyecto-a", "proyecto-c"]);

    // `process_batch` despacha `Rescan` a `process_rescan` y siempre emite payload.
    let payload = process_batch(&mut state, DebouncedEventBatch::Rescan)
        .unwrap()
        .expect("Rescan siempre emite payload");
    assert_eq!(payload.kind, WorkspaceChangeKind::Rescan);
    assert_eq!(
        payload.affected_projects,
        vec!["proyecto-a", "proyecto-c"]
    );
}

#[test]
fn process_rescan_without_root_clears_index() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    let mut state = state_for(root.path());
    assert!(!state.index.projects.is_empty());

    state.config.root_dir = None;

    let payload = process_rescan(&mut state).unwrap();
    assert_eq!(payload.kind, WorkspaceChangeKind::Rescan);
    assert!(payload.affected_projects.is_empty());
    assert_eq!(
        state.index,
        WorkspaceIndex {
            projects: Vec::new()
        }
    );
}

#[test]
fn real_debouncer_delivers_external_task_write_and_updates_index() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\nnombre: Proyecto\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-base.md",
        &task_content(
            "T-001",
            "Base",
            "pendiente",
            "media",
            "## Objetivo\nbase\n",
        ),
    );

    let mut state = state_for(root.path());
    let (tx, rx) = mpsc::channel::<DebounceEventResult>();
    let debouncer = create_debouncer(root.path(), tx).unwrap();

    // Escritura externa de una tarea nueva ya con el watcher activo.
    let new_content = task_content(
        "T-002",
        "Creada fuera",
        "en_curso",
        "alta",
        "## Objetivo\nexterna\n",
    );
    let new_path = write(root.path(), "proyecto/tasks/T-002-externa.md", &new_content);
    let new_hash = sha256_hex(new_content.as_bytes());

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut payload = None;
    while Instant::now() < deadline && payload.is_none() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let batch = match rx.recv_timeout(remaining) {
            Ok(Ok(batch)) => batch,
            Ok(Err(err)) => panic!("error del debouncer: {err:?}"),
            Err(err) => panic!(
                "no se recibió el lote del debouncer para {new_path:?} a tiempo: {err:?}"
            ),
        };
        if let Some(found) = process_batch(&mut state, batch).unwrap() {
            payload = Some(found);
        }
    }

    // Soltar el debouncer antes de las aserciones para no dejar el hilo activo.
    drop(debouncer);

    let payload = payload.expect("el debouncer real debe entregar el cambio externo");
    assert_eq!(payload.kind, WorkspaceChangeKind::Incremental);
    assert_eq!(payload.affected_projects, vec!["proyecto"]);

    let project = &state.index.projects[0];
    assert_eq!(project.tasks.len(), 2);
    let task = project
        .tasks
        .iter()
        .find(|task| task.id == "T-002")
        .expect("la tarea externa debe estar en el índice");
    assert_eq!(task.titulo, "Creada fuera");
    assert_eq!(task.estado, TaskStatus::EnCurso);
    assert_eq!(task.prioridad, TaskPriority::Alta);
    assert_eq!(task.hash, new_hash);
    assert_eq!(task.ruta, "tasks/T-002-externa.md");
}
