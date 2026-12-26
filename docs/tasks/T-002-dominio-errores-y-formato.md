---
id: T-002
titulo: Dominio, errores IPC y utilidades de bytes/escritura atómica
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Implementar los tipos de dominio/DTOs, el enum `AppError` serializable para IPC y las utilidades base de sistema de archivos (SHA-256 sobre bytes, BOM UTF-8, detección de CRLF/LF, partición exacta del bloque `---`, slugificación y escritura atómica segura en Windows).

## Archivos que puede tocar
- `src-tauri/src/lib.rs` (solo declaraciones `mod`)
- `src-tauri/src/error.rs`
- `src-tauri/src/models.rs`
- `src-tauri/src/fs_utils.rs`

## Requisitos técnicos
- Implementar todos los DTOs y enums de `docs/architecture.md` §3.2 (`TaskStatus`, `TaskPriority`, `EolStyle`, `ThemePreference`, `UiPrefs`, `AppConfig`, `TaskCounts`, `ProjectSummary`, `TaskItem`, `TaskErrorItem`, `ProjectTasksResult`, `CreateTaskInput`, `UpdateTaskStatusInput`, `UpdateTaskInput`) con `#[serde(rename_all = "camelCase")]`.
- Implementar `AppError` en `error.rs` según `docs/architecture.md` §4 (`NOT_FOUND`, `CONFLICT`, `INVALID_FRONTMATTER`, `DUPLICATE_TASK_ID`, `UNSUPPORTED_YAML_FORMAT`, `INVALID_INPUT`, `IO_ERROR`, `CONFIG_ERROR`), serializando siempre `{ code, message, details }`.
- En `fs_utils.rs`:
  - `sha256_hex(bytes: &[u8]) -> String` (hex minúsculas, 64 chars, Regla 10).
  - `split_bom_and_detect_eol(bytes: &[u8]) -> Result<(bool, EolStyle, &str), AppError>` (UTF-8 estricto, `docs/formato.md` §1.1).
  - `split_frontmatter(text: &str) -> Result<FrontmatterParts<'_>, AppError>` preservando `open_delim`, cada línea con su EOL original, `close_delim` y `body` exacto (`docs/formato.md` §1.3).
  - `normalize_eol(text: &str, eol: EolStyle) -> String` para `body` nuevo.
  - `slugify_title(titulo: &str) -> String` según `docs/formato.md` §4.4 (transliteración ASCII, `[a-z0-9-]`, máx. 40 chars, fallback `tarea`).
  - `atomic_write_bytes(dest: &Path, bytes: &[u8]) -> Result<(), AppError>` usando `tempfile::NamedTempFile::new_in(parent_dir)`, `write_all`, `sync_all` y `persist(dest)` con reintento acotado (máx. 3 intentos, backoff 25/50/100 ms solo ante errores de acceso/sharing en Windows, Regla 3).
  - `resolve_safe_child(project_root: &Path, relative: &str) -> Result<PathBuf, AppError>` rechazando rutas absolutas y `..`.
- Incluir tests unitarios en `fs_utils.rs` cubriendo BOM+CRLF, BOM+LF, LF puro, CRLF puro, cambio de hash por EOL/BOM, frontmatter sin cierre, slugificación con acentos/ñ y escritura atómica sobrescribiendo archivo existente.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) ejecuta y aprueba todos los tests unitarios de `fs_utils` y `error`.
