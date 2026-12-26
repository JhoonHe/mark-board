---
id: T-016
titulo: Filtrado, deduplicación y clasificación de rutas del watcher
estado: pendiente
prioridad: alta
creada: 2026-12-26
fase: 4
---
## Objetivo
Crear `src-tauri/src/watcher.rs` con las funciones puras de filtrado, deduplicación y clasificación de rutas que llegan del watcher, cubiertas con pruebas unitarias y sin arrancar todavía el debouncer ni modificar el índice.

## Archivos que puede tocar
- `src-tauri/src/watcher.rs` (nuevo)
- `src-tauri/src/lib.rs` (solo añadir `pub mod watcher;`)

## Requisitos técnicos
- Constantes públicas en `watcher.rs`:
  - `DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(250)`.
  - `IGNORED_DIRS: &[&str] = &[".git", "node_modules", "target", "dist"]`.
- Tipo `RelevantPath` (o equivalente público para tests) con tres variantes:
  - `Template { file_name: String }` para `<rootDir>/_plantillas/<archivo>.md` (solo hijos directos).
  - `ProjectFile { project_id: String }` para `<rootDir>/<proyecto>/project.md`.
  - `TaskFile { project_id: String, file_name: String }` para `<rootDir>/<proyecto>/tasks/<archivo>.md` (solo hijos directos, no recursivo).
- Funciones puras (sin E/S ni estado global):
  - Filtro de ruido: ignorar rutas con cualquier componente de directorio en `IGNORED_DIRS`.
  - Filtro de temporales: ignorar archivos cuyo nombre (comparación case-insensitive) empiece por `.tmp`, empiece por `.~` o termine en `.tmp`.
  - Ignorar cualquier archivo que no termine en `.md` (case-insensitive) o que no sea archivo directo de una ruta permitida.
  - Clasificación de una ruta absoluta/relativa dentro de `root`: usar `strip_prefix(root)` (tolerar separadores `\` y `/` en Windows) y aplicar §6.2 de `docs/architecture.md`:
    - `_plantillas/<x>.md` → `Template`.
    - `<proyecto>/project.md` → `ProjectFile` (con `project_id` = nombre de carpeta).
    - `<proyecto>/tasks/<x>.md` → `TaskFile`.
    - Ignorar `<rootDir>/project.md`, carpetas de proyecto ocultas (`.` inicial), subcarpetas dentro de `_plantillas/`, subcarpetas dentro de `tasks/` y cualquier otra ruta.
  - Deduplicación: para un lote de rutas, conservar cada ruta relevante una sola vez, en orden determinista de primera aparición.
- Tests unitarios en `watcher.rs` que cubran como mínimo:
  - Temporales (`.tmp*.md`, `.~lock.md`, `foo.md.tmp`) y no-`.md` ignorados.
  - Ruido en `.git`, `node_modules`, `target`, `dist` ignorado.
  - Clasificación correcta de plantilla, `project.md` y tarea directa; rutas anidadas/no permitidas y rutas fuera de `root` ignoradas.
  - Deduplicación de eventos repetidos del mismo archivo.
- No implementar aún el debouncer, la supresión de eco ni la emisión de eventos.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba los tests unitarios nuevos de `watcher.rs` y toda la suite previa.
