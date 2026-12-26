//! Suite de integración de Fase 1 (tarea T-005) sobre carpetas temporales
//! reales, cubriendo las Reglas 2, 3, 5, 6, 7 y 10 de `SPEC-gestor.md` §6.

use std::fs;
use std::path::Path;

use markboard_lib::commands;
use markboard_lib::models::{
    AppConfig, CreateTaskInput, TaskPriority, TaskStatus, ThemePreference, UiPrefs,
    UpdateTaskStatusInput,
};
use markboard_lib::scanner::WorkspaceIndex;
use markboard_lib::AppState;

/// BOM UTF-8.
const BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

/// Escribe `content` en `root/<rel>`, creando los directorios intermedios.
fn write(root: &Path, rel: &str, content: &[u8]) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

/// Estado con `root_dir` apuntando a `root` e índice vacío (se escanea después).
fn state_for(root: &Path) -> AppState {
    AppState::new(
        AppConfig {
            root_dir: Some(root.display().to_string()),
            ui_prefs: UiPrefs {
                selected_project_id: None,
                theme: ThemePreference::System,
            },
        },
        WorkspaceIndex {
            projects: Vec::new(),
        },
    )
}

/// Fixture de una tarea válida con `estado` editable.
fn task_fixture(estado: &str) -> String {
    format!(
        "---\nid: T-001\ntitulo: Demo\nestado: {estado}\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\ncuerpo\n"
    )
}

// --- Regla 2: CONFLICT ante modificación externa entre lectura y guardado ---

#[test]
fn regla2_conflict_al_modificar_externamente_entre_lectura_y_guardado() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\nnombre: Demo\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        task_fixture("pendiente").as_bytes(),
    );

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let expected_hash = state.index.projects[0].tasks[0].hash.clone();

    // Modificación externa: el archivo cambia en disco sin pasar por la app.
    let modified = task_fixture("hecha");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        modified.as_bytes(),
    );

    let err = commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            expected_hash,
            estado: TaskStatus::EnCurso,
        },
    )
    .unwrap_err();

    assert_eq!(err.code(), "CONFLICT");

    // No se sobrescribe: el archivo conserva exactamente el contenido externo.
    let on_disk = fs::read(root.path().join("proyecto/tasks/T-001-demo.md")).unwrap();
    assert_eq!(on_disk, modified.as_bytes());
}

// --- Regla 3: escritura atómica sin archivos temporales residuales ---------

#[test]
fn regla3_escritura_atomica_sin_temporales_residuales() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    // Crear tarea (escritura atómica de un archivo nuevo).
    let created = commands::create_task_impl(
        &mut state,
        CreateTaskInput {
            project_id: "proyecto".into(),
            titulo: "Tarea nueva".into(),
            estado: Some(TaskStatus::Pendiente),
            prioridad: Some(TaskPriority::Alta),
            body: None,
        },
    )
    .unwrap();
    assert_eq!(created.id, "T-001");

    // Actualizar estado (escritura atómica sobre archivo existente).
    let updated = commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: created.id.clone(),
            expected_hash: created.hash.clone(),
            estado: TaskStatus::Hecha,
        },
    )
    .unwrap();
    assert_eq!(updated.estado, TaskStatus::Hecha);

    // El índice quedó consistente al instante.
    let proyecto = state
        .index
        .projects
        .iter()
        .find(|p| p.dir_name == "proyecto")
        .unwrap();
    assert_eq!(proyecto.tasks[0].hash, updated.hash);
    assert_eq!(proyecto.tasks[0].ruta, "tasks/T-001-tarea-nueva.md");

    // No queda ningún archivo temporal residual en tasks/.
    let tasks_dir = root.path().join("proyecto").join("tasks");
    for entry in fs::read_dir(&tasks_dir).unwrap() {
        let name = entry.unwrap().file_name();
        let name = name.to_string_lossy().to_string();
        assert!(!name.contains(".tmp"), "archivo temporal residual: {name}");
    }
}

// --- Regla 5: INVALID_FRONTMATTER preservado sin borrar ni corregir ---------

#[test]
fn regla5_invalid_frontmatter_preservado_sin_borrar_ni_corregir() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");
    let invalid = b"---\nid: T-001\ntitulo: Demo\nestado: bloqueada\n---\ncuerpo\n";
    write(root.path(), "proyecto/tasks/roto.md", invalid);

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let proyecto = state
        .index
        .projects
        .iter()
        .find(|p| p.dir_name == "proyecto")
        .unwrap();
    assert_eq!(proyecto.tasks.len(), 0);
    assert_eq!(proyecto.errors.len(), 1);
    assert_eq!(proyecto.errors[0].code, "INVALID_FRONTMATTER");

    // El archivo en disco no fue tocado (nunca se borra ni autocorrige).
    let on_disk = fs::read(root.path().join("proyecto/tasks/roto.md")).unwrap();
    assert_eq!(on_disk, invalid);

    // El visor de solo lectura devuelve el contenido crudo.
    let raw = commands::read_task_raw_impl(&state, "proyecto", "tasks/roto.md").unwrap();
    assert_eq!(raw.as_bytes(), invalid);
}

// --- Regla 6: DUPLICATE_TASK_ID independiente del nombre de archivo ---------

#[test]
fn regla6_duplicate_task_id_independiente_del_nombre_de_archivo() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");
    write(
        root.path(),
        "proyecto/tasks/uno.md",
        b"---\nid: T-001\ntitulo: Uno\nestado: pendiente\n---\ncuerpo\n",
    );
    write(
        root.path(),
        "proyecto/tasks/dos-otro-nombre.md",
        b"---\nid: T-001\ntitulo: Dos\nestado: hecha\n---\ncuerpo\n",
    );

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let proyecto = state
        .index
        .projects
        .iter()
        .find(|p| p.dir_name == "proyecto")
        .unwrap();
    assert_eq!(proyecto.tasks.len(), 0);
    assert_eq!(proyecto.errors.len(), 2);

    let names: Vec<&str> = proyecto.errors.iter().map(|e| e.file_name.as_str()).collect();
    assert!(names.contains(&"uno.md"));
    assert!(names.contains(&"dos-otro-nombre.md"));

    for e in &proyecto.errors {
        assert_eq!(e.code, "DUPLICATE_TASK_ID");
        assert_eq!(e.duplicate_id.as_deref(), Some("T-001"));
    }
}

// --- Regla 7: edición quirúrgica preservando comentarios, campos, orden y cuerpo ---

#[test]
fn regla7_edicion_quirurgica_preserva_comentarios_campos_orden_y_cuerpo() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");
    let original = "---\nid: T-001\ntitulo: \"Fix #123: error\" # nota personal\nestado: pendiente # mover al empezar\nprioridad: alta\ncreada: 2026-12-25\nfase: 1\ntags: [ui, bug]\n---\n## Objetivo\nDescripción.\n\n## Archivos que puede tocar\n- `x.rs`\n";
    write(root.path(), "proyecto/tasks/T-001-fix.md", original.as_bytes());

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let expected_hash = state.index.projects[0].tasks[0].hash.clone();

    let updated = commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            expected_hash,
            estado: TaskStatus::EnRevision,
        },
    )
    .unwrap();
    assert_eq!(updated.estado, TaskStatus::EnRevision);

    // Solo cambia la línea `estado`; comentarios inline, campos extra, orden y
    // cuerpo quedan intactos byte a byte.
    let expected = "---\nid: T-001\ntitulo: \"Fix #123: error\" # nota personal\nestado: en_revision # mover al empezar\nprioridad: alta\ncreada: 2026-12-25\nfase: 1\ntags: [ui, bug]\n---\n## Objetivo\nDescripción.\n\n## Archivos que puede tocar\n- `x.rs`\n";
    let on_disk = String::from_utf8(fs::read(root.path().join("proyecto/tasks/T-001-fix.md")).unwrap()).unwrap();
    assert_eq!(on_disk, expected);
}

// --- Regla 10: fixtures CRLF / LF / BOM UTF-8 conservados byte a byte -------

#[test]
fn regla10_crlf_con_bom_preservado_byte_a_byte() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");

    let mut original = BOM.to_vec();
    original.extend_from_slice(
        b"---\r\nid: T-001\r\ntitulo: Demo\r\nestado: pendiente\r\nprioridad: media\r\ncreada: 2026-12-25\r\n---\r\n## Objetivo\r\ncuerpo\r\n",
    );
    write(root.path(), "proyecto/tasks/T-001-crlf.md", &original);

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let task = &state.index.projects[0].tasks[0];
    assert!(task.has_bom);
    let expected_hash = task.hash.clone();

    let updated = commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            expected_hash,
            estado: TaskStatus::Hecha,
        },
    )
    .unwrap();

    let mut expected = BOM.to_vec();
    expected.extend_from_slice(
        b"---\r\nid: T-001\r\ntitulo: Demo\r\nestado: hecha\r\nprioridad: media\r\ncreada: 2026-12-25\r\n---\r\n## Objetivo\r\ncuerpo\r\n",
    );

    let on_disk = fs::read(root.path().join("proyecto/tasks/T-001-crlf.md")).unwrap();
    assert_eq!(on_disk, expected);
    assert!(on_disk.starts_with(&BOM));
    assert!(on_disk.windows(2).any(|w| w == b"\r\n"));
    assert_eq!(updated.hash, markboard_lib::fs_utils::sha256_hex(&on_disk));
}

#[test]
fn regla10_lf_sin_bom_preservado_byte_a_byte() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");
    let original = b"---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\ncuerpo\n";
    write(root.path(), "proyecto/tasks/T-001-lf.md", original);

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let task = &state.index.projects[0].tasks[0];
    assert!(!task.has_bom);
    let expected_hash = task.hash.clone();

    let updated = commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            expected_hash,
            estado: TaskStatus::Hecha,
        },
    )
    .unwrap();

    let expected = b"---\nid: T-001\ntitulo: Demo\nestado: hecha\nprioridad: media\ncreada: 2026-12-25\n---\n## Objetivo\ncuerpo\n";
    let on_disk = fs::read(root.path().join("proyecto/tasks/T-001-lf.md")).unwrap();
    assert_eq!(on_disk, expected);
    assert!(!on_disk.contains(&b'\r'));
    assert_eq!(updated.hash, markboard_lib::fs_utils::sha256_hex(&on_disk));
}

#[test]
fn regla10_lf_con_bom_preservado_byte_a_byte() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", b"---\n---\n");

    let mut original = BOM.to_vec();
    original.extend_from_slice(
        b"---\nid: T-001\ntitulo: Demo\nestado: pendiente\nprioridad: media\n---\n## Objetivo\ncuerpo\n",
    );
    write(root.path(), "proyecto/tasks/T-001-bomlf.md", &original);

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let task = &state.index.projects[0].tasks[0];
    assert!(task.has_bom);
    let expected_hash = task.hash.clone();

    commands::update_task_status_impl(
        &mut state,
        UpdateTaskStatusInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            expected_hash,
            estado: TaskStatus::EnCurso,
        },
    )
    .unwrap();

    let mut expected = BOM.to_vec();
    expected.extend_from_slice(
        b"---\nid: T-001\ntitulo: Demo\nestado: en_curso\nprioridad: media\n---\n## Objetivo\ncuerpo\n",
    );
    let on_disk = fs::read(root.path().join("proyecto/tasks/T-001-bomlf.md")).unwrap();
    assert_eq!(on_disk, expected);
}
