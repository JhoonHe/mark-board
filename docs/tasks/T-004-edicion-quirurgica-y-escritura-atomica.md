---
id: T-004
titulo: Edición quirúrgica de frontmatter y creación de tareas
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Implementar el motor de edición quirúrgica línea-a-línea (sin reserializar YAML) que preserva comentarios inline, campos extra, orden, cuerpo, BOM y CRLF/LF, valida con `expectedHash` y con `serde-saphyr` antes de escribir, y permite crear nuevas tareas `T-NNN-slug.md`.

## Archivos que puede tocar
- `src-tauri/src/lib.rs` (solo declaraciones `mod`)
- `src-tauri/src/surgical_edit.rs`

## Requisitos técnicos
- Seguir exactamente el algoritmo de `docs/architecture.md` §5.1 y las reglas de `docs/formato.md` §4.4.
- `patch_task_bytes(original: &[u8], ruta: &str, expected_hash: &str, patch: &TaskPatch) -> Result<Vec<u8>, AppError>`:
  1. Verificar `sha256_hex(original) == expected_hash`; si difiere devolver `AppError::Conflict` (Regla 2).
  2. Separar BOM, `eol` dominante, `open_delim`, `frontmatter_lines`, `close_delim` y `body` con `fs_utils`.
  3. Validar frontmatter original con `serde-saphyr` antes de parchear (rechazar claves duplicadas / YAML inválido).
  4. Escáner línea-a-línea top-level (sin sangría) y separador de comentario inline **consciente de comillas** (`'...'` con `''` y `"..."` con `\"`/`\\`) para preservar `leading_ws`, `comment_ws`, `comment` y `line_eol` (Regla 7).
  5. Si un campo a modificar usa escalar multilínea (`|`, `>`, etc.) o valor bloque indentado (mapa/lista), devolver `UNSUPPORTED_YAML_FORMAT` sin escribir.
  6. Formateo seguro de escalares (`titulo` entre comillas dobles YAML cuando contenga `: `, ` #`, comillas, indicadores iniciales especiales, espacios extremos, literales booleanos/null/numéricos; enums en plano). Rechazar `\r`/`\n` o vacío en `titulo` con `INVALID_INPUT`.
  7. Si un campo opcional solicitado no existe (ej. `prioridad`), insertarlo justo antes de `close_delim` usando `dominant_eol`.
  8. Reemplazar `body` solo si `patch.body` es `Some(...)`, normalizando sus saltos de línea al `dominant_eol` del archivo. Si es `None`, copiar `body` byte a byte.
  9. **Validación post-parche obligatoria**: re-parsear el frontmatter resultante con `serde-saphyr` y comprobar que los valores editados coinciden; si falla, devolver `UNSUPPORTED_YAML_FORMAT`.
- `create_task_file(project_root: &Path, id: &str, titulo: &str, estado: TaskStatus, prioridad: TaskPriority, creada: &str, body: Option<&str>) -> Result<(PathBuf, String, Vec<u8>), AppError>`:
  - Generar filename `<id>-<slug>.md` (añadiendo `-2`, `-3` si existe colisión en `tasks/`).
  - Crear `tasks/` si no existe.
  - Escribir UTF-8 sin BOM y LF (`\n`), usando plantilla por defecto de 3 secciones (`docs/formato.md` §4.4) si `body` es `None` o vacío.
- Incluir tests unitarios exhaustivos cubriendo:
  - Cambio solo de `estado` en archivo CRLF+BOM y LF sin BOM (diff exacto de 1 sola línea; cuerpo y campos extra idénticos byte a byte).
  - Preservación de comentario inline con `titulo: "Fix #123: error" # nota personal`.
  - Inserción de `prioridad` ausente.
  - Rechazo por `CONFLICT` (hash distinto).
  - Rechazo por `UNSUPPORTED_YAML_FORMAT` ante `titulo: |` multilínea.
  - Cambio solo de `body` sin alterar frontmatter.
  - Creación con colisión de nombre de archivo y transliteración de acentos/ñ.

## Verificación
- `cargo check` (en `src-tauri/`) pasa sin errores.
- `cargo test` (en `src-tauri/`) aprueba todos los tests unitarios de `surgical_edit`.
