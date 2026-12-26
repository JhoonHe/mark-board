---
id: T-011
titulo: Módulo de plantillas y comandos list_templates / render_prompt
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 3
---
## Objetivo
Implementar en Rust el escaneo de `_plantillas/*.md`, la detección de variables `{{nombre}}` (sin crate `regex`), y el render de prompts que resuelve las variables automáticas (`proyecto`, `id`, `titulo`, `ruta`) desde el índice en memoria (Regla 8) más los valores de usuario. Exponer los dos comandos IPC reservados de Fase 3 de `docs/architecture.md` §3.3.

## Archivos que puede tocar
- `src-tauri/src/models.rs`
- `src-tauri/src/templates.rs` (nuevo)
- `src-tauri/src/commands.rs`
- `src-tauri/src/lib.rs` (solo `mod templates;` y añadir 2 comandos a `generate_handler!`)
- `src-tauri/tests/prompts.rs` (nuevo)

## Requisitos técnicos
- **Sin dependencias nuevas**: detección y render con un escáner manual (no añadir crate `regex`).
- `models.rs`: añadir, ambos con `#[serde(rename_all = "camelCase")]`:
  - `TemplateSummary { id: String, file_name: String, variables: Vec<String> }` (Serialize).
  - `RenderPromptInput { project_id: String, task_id: String, template_id: String, values: HashMap<String, String> }` (Deserialize).
- `templates.rs`:
  - Constante `RESERVED_VARS: &[&str] = &["proyecto", "id", "titulo", "ruta"]` (espejo de `docs/formato.md` §5.2).
  - `find_variables(text: &str) -> Vec<String>`: escanear `{{`…`}}`; el contenido entre llaves es variable válida si y solo si es no vacío y todos sus caracteres están en `[a-z0-9_]`. Devolver en **orden de primera aparición** y **sin duplicados**. Cualquier otra llave (`{{}}`, `{{Nombre}}`, `{{dos palabras}}`, `{uno}`, `{{` sin cierre) se deja literal y no se lista.
  - `scan_templates(root_dir: &Path) -> Vec<TemplateSummary>`: leer únicamente `*.md` directos en `<rootDir>/_plantillas/` (no recursivo); `id` = nombre de archivo sin `.md`; `variables` = `find_variables` del contenido. Ordenar por `id` ascendente. Si `_plantillas/` no existe, devolver `[]`.
  - `render_template(template_text, project: &ProjectSummary, task: &TaskItem, values: &HashMap<String, String>) -> Result<String, AppError>`:
    - Sustitución en **una sola pasada** (no recursiva): al sustituir `{{nombre}}`, su valor se añade a la salida y el escaneo continúa **después** del `}}`; un `{{otra}}` dentro del valor no se vuelve a expandir.
    - Variables automáticas: `proyecto` ← `project.nombre`, `id` ← `task.id`, `titulo` ← `task.titulo`, `ruta` ← `task.ruta` (ya normalizada con `/` por el índice).
    - Variables personalizadas: si `values[nombre]` no existe o su `.trim()` está vacío → `INVALID_INPUT` con `details.field = "values.<nombre>"`. En caso contrario, sustituir por el valor.
    - Texto con llaves que no cumpla la sintaxis → se copia literal.
  - `validate_template_id(id: &str) -> bool`: rechazar `..`, `/`, `\` y caracteres fuera de `[a-z0-9_-]` (evita path traversal al resolver `_plantillas/<id>.md`).
- `commands.rs`:
  - `list_templates(state) -> Result<Vec<TemplateSummary>, AppError>`: si `rootDir` es `null` devolver `[]`; en caso contrario `scan_templates(root_dir)`.
  - `render_prompt(state, input: RenderPromptInput) -> Result<String, AppError>`:
    1. `rootDir` `null` → `NOT_FOUND { target: "workspace" }`.
    2. `validate_template_id(input.template_id)` falso, o no existe `_plantillas/<id>.md` → `NOT_FOUND { target: "template" }`.
    3. Buscar proyecto por `project_id` en el índice → si no existe `NOT_FOUND { target: "project" }`.
    4. Buscar tarea por `task_id` dentro del proyecto → si no existe `NOT_FOUND { target: "task" }`.
    5. Leer la plantilla como texto UTF-8 y llamar `render_template(...)`. Devolver el string renderizado.
- `lib.rs`: declarar `mod templates;` y añadir `list_templates` y `render_prompt` al `generate_handler!` (total 12 comandos).
- Tests:
  - Unitarios en `templates.rs`: `find_variables` (detección, orden primera aparición, dedupe, casos no válidos), `render_template` (variables automáticas, personalizadas, no recursivo, `INVALID_INPUT` ante variable faltante/vacía, llaves no válidas literales), `scan_templates` con `tempfile::tempdir()` (dos plantillas, archivo no-`.md` ignorado, carpeta `_plantillas` ausente → `[]`).
  - Integración en `tests/prompts.rs`: workspace temporal con `_plantillas/` y un proyecto+tareas; construir el índice con el escáner existente de `scanner.rs` y verificar que `render_prompt` resuelve `{{ruta}}` desde el índice con `/` (Regla 8), `{{proyecto}}`/`{{id}}`/`{{titulo}}` correctos, sustitución no recursiva, y `NOT_FOUND` para proyecto/tarea/plantilla inexistentes.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba los tests unitarios de `templates.rs`, `tests/prompts.rs` y toda la suite previa.
- No se añade ninguna dependencia nueva a `Cargo.toml`.
