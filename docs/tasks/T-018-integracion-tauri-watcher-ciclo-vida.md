---
id: T-018
titulo: Integración Tauri del watcher: debouncer 250 ms, ciclo de vida y emisión de eventos
estado: pendiente
prioridad: alta
creada: 2026-12-26
fase: 4
---
## Objetivo
Conectar el procesamiento de `T-017` con `notify-debouncer-mini` y Tauri v2: vigilar `rootDir` en modo recursivo con debounce de 250 ms, reiniciar el watcher al cambiar `rootDir`, emitir `markboard://workspace-changed` y `markboard://watcher-error`, sin pausar la vigilancia durante escrituras propias y sin bloquear el mutex de `AppState` al emitir.

## Archivos que puede tocar
- `src-tauri/src/watcher.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/commands.rs` (solo wrapper `set_root_dir`)
- `src-tauri/tests/watcher.rs`

## Requisitos técnicos
- **Watcher y debouncer** en `watcher.rs`:
  - Usar `notify_debouncer_mini::new_debouncer(Duration::from_millis(250), handler)` con `DebouncedEventBatch` de v0.8 (`Events(...)` / `Rescan`) y registrar `rootDir` con `RecursiveMode::Recursive`.
  - Estructura de gestión del watcher activo (p. ej. `WatcherManager` con `Mutex<Option<...>>`, registrada como estado gestionado de Tauri en `lib.rs`) que permita arrancar, reemplazar y soltar el `Debouncer` anterior.
  - El handler del debouncer, por cada lote:
    1. Bloquear `AppState` (vía `AppHandle::state::<Mutex<AppState>>()`), ejecutar `watcher::process_batch(&mut state, batch)` y soltar el guard antes de emitir.
    2. Si devuelve `Ok(Some(payload))`, emitir `WORKSPACE_CHANGED_EVENT` con `app.emit(...)` y el payload (`tauri::Emitter`).
    3. Si devuelve `Err(err)` o falla el mutex, emitir `WATCHER_ERROR_EVENT` con `WatcherErrorPayload { message }`.
  - Extraer la creación del `Debouncer` a una función auxiliar que acepte un callback genérico (sin `AppHandle`) para poder probarla con un canal `std::sync::mpsc` en `tests/watcher.rs`.
- **Ciclo de vida**:
  - En `lib.rs` (`setup`): si `config.rootDir` es `Some`, arrancar el watcher sobre esa ruta; si falla, emitir `markboard://watcher-error` sin hacer panic. Registrar `WatcherManager` con `app.manage(...)`.
  - En `commands::set_root_dir` (wrapper Tauri): tras `set_root_dir_impl` exitoso, soltar el lock de `AppState` y reiniciar el watcher con la nueva ruta. Si el reinicio falla, emitir `markboard://watcher-error` y devolver igualmente el `AppConfig` guardado (el usuario conserva el trabajo y puede usar «Reescanear»).
  - Evitar deadlock: nunca reiniciar/soltar el debouncer mientras se mantiene bloqueado `AppState`; el handler solo bloquea `AppState` durante `process_batch`.
  - El watcher permanece activo durante `create_task`, `update_task_status` y `update_task`; el eco se filtra exclusivamente con `SelfWriteCache` (Regla 9), sin pausar ni desregistrar el watcher.
- **Tests de integración** en `src-tauri/tests/watcher.rs`:
  - Con el debouncer real sobre un `tempdir` y callback a `mpsc`: escribir externamente un `.md` de tarea (tras crear el workspace) y recibir el lote en un `recv_timeout` holgado (≤ 5 s), procesarlo con `process_batch` y comprobar actualización del índice y payload `incremental`.
  - Comprobar que el callback recibe el lote de `Rescan` (o que el despacho de `Rescan` está cubierto por `process_batch`) sin depender de provocar la pérdida de eventos del SO.
  - Los tests deben soltar el debouncer al finalizar y no dejar el proceso colgado.
- No modificar contratos IPC, nombres de eventos ni permisos de `capabilities/default.json`.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba el test del watcher real sobre `tempdir`, los tests de `T-015`/`T-016`/`T-017` y toda la suite previa.
