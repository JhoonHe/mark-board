---
id: T-017
titulo: Supresión de eco SelfWriteCache y actualización incremental del índice
estado: pendiente
prioridad: alta
creada: 2026-12-26
fase: 4
---
## Objetivo
Implementar en `watcher.rs` el procesamiento de lotes de cambios externos reutilizando `AppState::self_write_cache` (TTL 5 s) y `scanner::scan_workspace`: ignorar ecos de escritura propia, detectar cambios reales de proyectos, actualizar el índice en memoria (incluida `{{ruta}}`) y devolver el payload `markboard://workspace-changed` adecuado, con pruebas de integración sobre carpetas temporales reales.

## Archivos que puede tocar
- `src-tauri/src/watcher.rs`
- `src-tauri/src/lib.rs` (como máximo exponer `AppState::canonical_key` como `pub(crate)` si se necesita)
- `src-tauri/tests/watcher.rs` (nuevo)

## Requisitos técnicos
- **Reutilizar sin duplicar**:
  - `AppState.self_write_cache`, `SELF_WRITE_TTL`, `AppState::purge_expired_self_writes`, `AppState::register_self_write` y `AppState::remove_self_write` ya existentes en `lib.rs`.
  - `scanner::scan_workspace` para recalcular el índice (no duplicar parseo de YAML, detección de duplicados ni normalización de `ruta`).
  - `fs_utils::sha256_hex` para el hash de bytes crudos.
- **API interna testable** (nombres orientativos, deben quedar públicas para `tests/watcher.rs`):
  - `process_paths(state: &mut AppState, paths: &[PathBuf]) -> Result<Option<WorkspaceChangedPayload>, AppError>`
  - `process_rescan(state: &mut AppState) -> Result<WorkspaceChangedPayload, AppError>`
  - `process_batch(state: &mut AppState, batch: DebouncedEventBatch) -> Result<Option<WorkspaceChangedPayload>, AppError>` que despache `DebouncedEventBatch::Rescan` a `process_rescan` y `DebouncedEventBatch::Events(events)` a `process_paths` con las rutas de los eventos.
- **Algoritmo de `process_paths`** (§6.3 de `docs/architecture.md`):
  1. Purgar entradas expiradas de `SelfWriteCache` (`TTL = 5 s`).
  2. Filtrar/deduplicar/clasificar con las funciones de `T-016`. Si no queda ninguna ruta `ProjectFile`/`TaskFile` relevante (por ejemplo solo plantillas, ruido o no-`.md`), devolver `Ok(None)` sin tocar el índice.
  3. Para cada ruta de proyecto/tarea:
     - Si existe en disco: leer bytes crudos y calcular `disk_hash`.
       - **Eco reciente**: si `self_write_cache[canonical_key]` existe dentro del TTL y su hash coincide con `disk_hash`, ignorar la ruta (mantener la entrada hasta que expire para absorber ráfagas del mismo guardado).
       - **Sin cambios reales**: si la ruta corresponde a una tarea o a un `TaskErrorItem` del índice con el mismo `hash`, ignorar la ruta.
       - En otro caso, marcar el `project_id` como candidato a reescaneo.
     - Si no existe en disco (borrado o renombrado externo): marcar el `project_id` como candidato.
     - Errores de lectura distintos de `NotFound` (bloqueo/permiso transitorio): no borrar entradas del índice ni abortar el lote; ignorar esa ruta.
  4. Si no hay proyectos candidatos, devolver `Ok(None)` sin emitir evento.
  5. Recalcular el índice con `scanner::scan_workspace(root_dir)` y comparar `ProjectIndex` anteriores y nuevos (incluidos altas y bajas de proyectos). Actualizar `state.index` con el resultado y calcular `affectedProjects` = `dir_name` de los proyectos cuyo índice anterior y nuevo difieren, ordenados ascendentemente.
  6. Si no cambió ningún proyecto realmente, devolver `Ok(None)` (no emitir evento). Si cambió al menos uno, devolver `Ok(Some(WorkspaceChangedPayload { kind: Incremental, affected_projects }))`.
- **Algoritmo de `process_rescan`**:
  - Sin `rootDir`: dejar `state.index` vacío y devolver `WorkspaceChangedPayload { kind: Rescan, affected_projects: [] }`.
  - Con `rootDir`: ejecutar `scan_workspace`, actualizar `state.index` y devolver `kind: Rescan` con `affectedProjects` = unión ordenada de ids de proyectos anteriores y nuevos (para que la UI también refresque proyectos eliminados). Emitir siempre el payload `Rescan` aunque el contenido no haya cambiado.
- Los cambios en `_plantillas/*.md` se clasifican pero no modifican el índice de proyectos ni emiten `workspace-changed` (las plantillas se releen al pedirlas).
- **Tests de integración** en `src-tauri/tests/watcher.rs` sobre `tempfile::tempdir()` con workspace real (`project.md`, tareas con frontmatter válido):
  - Escritura propia registrada en `SelfWriteCache` cuyo hash coincide con disco → `process_paths` devuelve `None`, el índice no cambia y una segunda llamada dentro del TTL también se ignora.
  - Entrada de `SelfWriteCache` expirada (forzar `Instant` anterior a `SELF_WRITE_TTL`) ante el mismo archivo → el cambio se detecta y emite `incremental`.
  - Evento de "touch" sin cambio de bytes/hash indexado → `None`.
  - Edición externa de una tarea (estado/título/cuerpo) → índice actualizado, `affectedProjects` contiene el proyecto, payload `kind == Incremental`.
  - Renombrado externo de archivo de tarea (lote con ruta vieja y nueva) → desaparece la ruta vieja, aparece la nueva y `render_prompt` resuelve `{{ruta}}` con la ruta actualizada y `/` (Regla 8).
  - Borrado externo de tarea y creación externa de tarea con `id` duplicado o frontmatter inválido → índice/errores actualizados, archivo inválido nunca se borra ni modifica.
  - Alta/baja externa de proyecto (`project.md`) → `affectedProjects` incluye el proyecto añadido/eliminado.
  - Lote con solo `_plantillas/arquitecto.md` o ruido → `None`.
  - `process_rescan` tras modificar disco devuelve `kind == Rescan` y `affectedProjects` incluye los proyectos anteriores y nuevos.
- No arrancar todavía ningún `Debouncer` ni emitir eventos Tauri reales (se hace en `T-018`).

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba `tests/watcher.rs` y toda la suite previa.
