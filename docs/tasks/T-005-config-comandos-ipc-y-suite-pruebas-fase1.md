---
id: T-005
titulo: Config, comandos IPC y suite de pruebas de integración Fase 1
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Completar el núcleo Rust de Fase 1 implementando `config.json` atómico, `AppState` (índice en memoria + `SelfWriteCache` preparado para Fase 4), los 10 comandos IPC registrados en `lib.rs`, y la suite de integración que valida las Reglas 2, 3, 5, 6, 7 y 10 con archivos CRLF, LF y BOM UTF-8.

## Archivos que puede tocar
- `src-tauri/src/config.rs`
- `src-tauri/src/commands.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/tests/core_rules.rs`

## Requisitos técnicos
- `config.rs`: leer y guardar `config.json` en `app.path().app_config_dir()` con `serde_json` y `fs_utils::atomic_write_bytes` (sin `tauri-plugin-store`). Si no existe, devolver defaults `{ rootDir: null, uiPrefs: { selectedProjectId: null, theme: "system" } }`.
- `AppState` en `lib.rs` (gestionado con `tauri::Manager::manage`, protegido con `Mutex`):
  - `config: AppConfig`
  - `index: WorkspaceIndex`
  - `self_write_cache: HashMap<PathBuf, (String, Instant)>` (TTL 5 s; registrar `(ruta_canónica, new_hash)` **antes** de `atomic_write_bytes` y eliminar si falla, Regla 9).
- Registrar en `tauri::generate_handler![...]` exactamente los 10 comandos de `docs/architecture.md` §3.3:
  - `get_app_config`, `set_root_dir`, `update_ui_prefs`, `scan_workspace`, `list_projects`, `get_project_tasks`, `create_task`, `update_task_status`, `update_task`, `read_task_raw`.
- En `create_task`, `update_task_status` y `update_task`: usar `atomic_write_bytes`, actualizar `self_write_cache` y actualizar el índice en memoria para que `{{ruta}}` y `hash` queden consistentes al instante.
- En `read_task_raw`: validar ruta segura con `fs_utils::resolve_safe_child` (sin path traversal).
- `src-tauri/tests/core_rules.rs`: pruebas de integración sobre carpetas temporales reales cubriendo explícitamente los criterios de Fase 1 (`SPEC-gestor.md` §6):
  - Regla 2 (`CONFLICT` al modificar externamente entre lectura y guardado).
  - Regla 3 (escritura atómica sin archivos temporales residuales).
  - Regla 5 (`INVALID_FRONTMATTER` preservado sin borrar ni corregir).
  - Regla 6 (`DUPLICATE_TASK_ID` independiente del nombre de archivo).
  - Regla 7 (edición quirúrgica preservando comentarios inline, campos desconocidos, orden y cuerpo).
  - Regla 10 (fixtures reales **CRLF**, **LF** y **BOM UTF-8** conservados byte a byte).

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba `core_rules.rs` y todos los tests unitarios.
- No queda ningún archivo `.tmp` en los directorios temporales tras las pruebas.
