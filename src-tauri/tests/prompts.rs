//! Suite de integración de Fase 3 (tarea T-011): `list_templates` y
//! `render_prompt` sobre carpetas temporales reales, usando el escáner
//! existente de `scanner.rs` para construir el índice en memoria.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use markboard_lib::commands;
use markboard_lib::error::AppError;
use markboard_lib::models::{AppConfig, RenderPromptInput, ThemePreference, UiPrefs};
use markboard_lib::scanner::WorkspaceIndex;
use markboard_lib::AppState;

/// Escribe `content` en `root/<rel>`, creando los directorios intermedios.
fn write(root: &Path, rel: &str, content: &str) {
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

/// Estado sin carpeta raíz configurada.
fn state_without_root() -> AppState {
    AppState::new(
        AppConfig {
            root_dir: None,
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

/// Devuelve el `target` del detalle de un error `NOT_FOUND`.
fn not_found_target(err: &AppError) -> String {
    let v = serde_json::to_value(err).unwrap();
    v["details"]["target"].as_str().unwrap().to_string()
}

#[test]
fn render_prompt_resolves_automatic_vars_from_index() {
    let root = tempfile::tempdir().unwrap();
    write(
        root.path(),
        "proyecto/project.md",
        "---\nnombre: Generador\n---\n",
    );
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        "---\nid: T-001\ntitulo: Demo\ntipo: pendiente\nestado: pendiente\nprioridad: media\n---\ncuerpo\n",
    );
    write(
        root.path(),
        "_plantillas/arquitecto.md",
        "P:{{proyecto}}|I:{{id}}|T:{{titulo}}|R:{{ruta}}",
    );

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let out = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "arquitecto".into(),
            values: HashMap::new(),
        },
    )
    .unwrap();

    // `{{ruta}}` se resuelve desde el índice con `/` (Regla 8).
    assert_eq!(out, "P:Generador|I:T-001|T:Demo|R:tasks/T-001-demo.md");
    assert!(!out.contains('\\'));
}

#[test]
fn render_prompt_resolves_custom_vars_non_recursively() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n",
    );
    write(root.path(), "_plantillas/ejecutor.md", "{{contexto}}");

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let values = HashMap::from([("contexto".to_string(), "lee {{ruta}} otra vez".to_string())]);
    let out = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "ejecutor".into(),
            values,
        },
    )
    .unwrap();

    // Sustitución no recursiva: el `{{ruta}}` del valor no se expande.
    assert_eq!(out, "lee {{ruta}} otra vez");
}

#[test]
fn list_templates_reads_plantillas_from_root() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "_plantillas/ejecutor.md", "{{id}} {{restricciones}}");
    write(root.path(), "_plantillas/arquitecto.md", "{{proyecto}} {{contexto}}");

    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let templates = commands::list_templates_impl(&state).unwrap();
    let ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, vec!["arquitecto", "ejecutor"]);
    assert_eq!(templates[1].variables, vec!["id", "restricciones"]);
}

#[test]
fn list_templates_returns_empty_when_no_root() {
    let state = state_without_root();
    assert!(commands::list_templates_impl(&state).unwrap().is_empty());
}

#[test]
fn render_prompt_not_found_workspace_when_no_root() {
    let state = state_without_root();
    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "p".into(),
            task_id: "T-001".into(),
            template_id: "t".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();

    assert_eq!(err.code(), "NOT_FOUND");
    assert_eq!(not_found_target(&err), "workspace");
}

#[test]
fn render_prompt_not_found_for_invalid_or_missing_template() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n",
    );
    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    // id inválido (path traversal) → template.
    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "../secreto".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    assert_eq!(not_found_target(&err), "template");

    // plantilla inexistente → template.
    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "no-existe".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    assert_eq!(not_found_target(&err), "template");
}

#[test]
fn render_prompt_not_found_for_missing_project_or_task() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n",
    );
    write(root.path(), "_plantillas/arquitecto.md", "{{proyecto}}");
    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    // proyecto inexistente → project.
    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "otro".into(),
            task_id: "T-001".into(),
            template_id: "arquitecto".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    assert_eq!(not_found_target(&err), "project");

    // tarea inexistente → task.
    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-999".into(),
            template_id: "arquitecto".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    assert_eq!(not_found_target(&err), "task");
}

#[test]
fn render_prompt_missing_custom_var_is_invalid_input() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "proyecto/project.md", "---\n---\n");
    write(
        root.path(),
        "proyecto/tasks/T-001-demo.md",
        "---\nid: T-001\ntitulo: Demo\nestado: pendiente\n---\ncuerpo\n",
    );
    write(root.path(), "_plantillas/ejecutor.md", "{{restricciones}}");
    let mut state = state_for(root.path());
    commands::scan_workspace_impl(&mut state).unwrap();

    let err = commands::render_prompt_impl(
        &state,
        RenderPromptInput {
            project_id: "proyecto".into(),
            task_id: "T-001".into(),
            template_id: "ejecutor".into(),
            values: HashMap::new(),
        },
    )
    .unwrap_err();

    assert_eq!(err.code(), "INVALID_INPUT");
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["details"]["field"], "values.restricciones");
}
