---
id: T-003
titulo: Parser frontmatter con serde-saphyr y escaneo de workspace
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Implementar el parseo y validación de `project.md` y `tasks/*.md` usando `serde-saphyr` (solo lectura/validación), así como el escáner que construye el índice en memoria con `{{ruta}}` normalizada y detecta IDs duplicados.

## Archivos que puede tocar
- `src-tauri/src/lib.rs` (solo declaraciones `mod`)
- `src-tauri/src/frontmatter.rs`
- `src-tauri/src/scanner.rs`

## Requisitos técnicos
- Usar exclusivamente `serde_saphyr::from_str` (manteniendo rechazo estricto de claves YAML duplicadas por defecto). No reserializar nunca YAML.
- `frontmatter.rs`:
  - `parse_project_file(bytes: &[u8], dir_name: &str) -> ParsedProject`: frontmatter opcional (`nombre`, `descripcion`, `creado`); sin `---` es válido con fallback `dir_name`; con `---` roto devuelve `project_file_error` sin fallar el escaneo ni modificar el archivo (`docs/formato.md` §3).
  - `parse_task_file(bytes: &[u8], ruta: &str, file_name: &str) -> Result<TaskItem, TaskErrorItem>`: valida `id`, `titulo`, `estado`, `prioridad` (default `media` si falta; error si valor inválido) y `creada` opcional (`YYYY-MM-DD` válida). Permite campos desconocidos. Rechaza `\r`/`\n` en `id` y `titulo` (Regla 5 y `docs/formato.md` §4).
  - Validar que ningún campo obligatorio/gestionado presente tenga tipo incompatible (ej. mapa/lista en vez de escalar).
- `scanner.rs`:
  - Estructuras de índice en memoria (`WorkspaceIndex`, `ProjectIndex`) con `projects` ordenados por `nombre`/`dirName` y tareas guardando su `ruta` relativa con `/` (Regla 8).
  - Escanear únicamente subcarpetas directas de `rootDir` que contengan `project.md` (excluir `_plantillas` y carpetas que empiezan por `.`).
  - Leer únicamente `*.md` directos en `<proyecto>/tasks/` (no recursivo).
  - Detectar colisiones de `id` dentro de cada proyecto: mover **todos** los archivos en colisión a `errors` con `code: DUPLICATE_TASK_ID` y `duplicateId` (Regla 6).
  - Calcular `TaskCounts` y `errorCount` (sumando 1 si `projectFileError` no es `None`).
  - Ordenar tareas válidas por `prioridad` (`alta` > `media` > `baja`) y luego por `id` (natural numérico para `T-NNN`, lexicográfico en otro caso).
  - Helper `next_task_id(project: &ProjectIndex) -> String` según `docs/formato.md` §4.4 (incluyendo IDs en `errors` con `DUPLICATE_TASK_ID`).
- Incluir tests unitarios con `tempfile::tempdir()` cubriendo: `project.md` sin frontmatter, `project.md` con YAML roto, tarea con campos desconocidos y comentarios inline, claves YAML duplicadas, `estado` inválido, `prioridad` ausente vs inválida, colisión `DUPLICATE_TASK_ID`, y normalización de `ruta` con `/`.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba todos los tests unitarios de `frontmatter` y `scanner`.
