# AGENTS.md — MarkBoard

App de escritorio local para Windows (Tauri v2 + Angular 22) que gestiona proyectos y tareas en `.md` y genera prompts parametrizados para agentes.

## Lectura obligatoria antes de codificar
1. [docs/architecture.md](docs/architecture.md) — estructura, contratos IPC, errores, edición quirúrgica y watcher.
2. [docs/formato.md](docs/formato.md) — BOM/EOL/hash, esquema YAML, `project.md` y plantillas `{{nombre}}`.
3. Solo la tarea asignada en `docs/tasks/T-XXX-*.md`.

No cargues el resto del repo salvo los archivos que la tarea indique.

## Stack fijado (no cambiar sin escalar)
- **Backend / FS**: Rust `>= 1.91.0`, Tauri `2.x` (`tauri-plugin-dialog` `2.x`; **no** `tauri-plugin-store`).
- **YAML**: `serde-saphyr` `3.x` **solo lectura y validación** (prohibido `serde_yaml` y prohibido reserializar).
- **Watcher (Fase 4)**: `notify` `9.x` + `notify-debouncer-mini` `0.8.x`.
- **Utilidades Rust**: `sha2` `0.11.x`, `tempfile` `3.x`, `serde` `1.x`, `serde_json` `1.x`, `thiserror` `2.x`.
- **Frontend**: Angular `22` (standalone, zoneless, `OnPush`, Signals, Vitest), `@angular/cdk` `22`, Tailwind CSS `4` (`@tailwindcss/postcss`, sin `tailwind.config.js`).

## Invariantes no negociables (Reglas 1–10)
1. Los `.md` son la única fuente de verdad; la memoria se reconstruye desde disco.
2. Al guardar, comparar SHA-256 contra `expectedHash`; si difiere, devolver `CONFLICT` y no sobrescribir.
3. Escritura atómica en el mismo directorio (`NamedTempFile::new_in` + `sync_all` + `persist`) con reintento acotado en Windows.
4. Cambios externos: debounce (250 ms), manejo de `DebouncedEventBatch::Rescan` y reescaneo al abrir.
5. Frontmatter inválido o ID duplicado: mostrar con error; **nunca** borrar ni autocorregir el archivo.
6. `id` único por proyecto e independiente del nombre de archivo; no renombrar archivos al editar `titulo`.
7. Edición quirúrgica línea-a-línea: conservar cuerpo, campos extra, orden, comentarios inline, EOL y BOM. Re-parsear el frontmatter resultante con `serde-saphyr` **antes** de escribir.
8. `{{ruta}}` no se persiste; se resuelve desde el índice en memoria usando `/` relativo al proyecto.
9. Eco de escritura: registrar `(ruta_canónica, new_hash)` en `SelfWriteCache` **antes** del `persist`; ignorar eventos con hash coincidente sin pausar el watcher.
10. Soportar CRLF, LF y BOM UTF-8 al separar `---`, preservando el formato original; hash sobre bytes crudos exactos.

## Reglas de ejecución (bajo consumo de tokens)
- **Una tarea atómica por sesión.** Toca únicamente los archivos listados en `## Archivos que puede tocar`.
- Toda lógica de archivos, YAML, hashes y config vive en `src-tauri/src/`. Angular solo llama IPC y gestiona estado con Signals.
- No agregues dependencias, abstracciones ni refactors fuera del alcance de la tarea.
- **No** borres archivos `.md` del usuario (fuera del MVP).
- No uses `serde_yaml`, `tailwind.config.js` ni allowlist global v1 en `tauri.conf.json` (usa `src-tauri/capabilities/default.json`).
- **Verificación obligatoria antes de cerrar**:
  - Rust: `cargo check` y `cargo test` (desde `src-tauri/`).
  - Angular: `npm test` y `npm run build`.
- Si una tarea exige cambiar contratos IPC, códigos de error o esquema YAML, detente y escala al arquitecto.

## Mapa mínimo
- `src-tauri/src/`: `lib.rs`, `error.rs`, `config.rs`, `models.rs`, `fs_utils.rs`, `frontmatter.rs`, `surgical_edit.rs`, `scanner.rs`, `commands.rs`, `watcher.rs` (Fase 4).
- `src/app/`: `core/{models,ipc,state}`, `features/{projects,board,task-modal}`, `features/prompts` (Fase 3).
- `docs/tasks/`: tareas de desarrollo de MarkBoard (`T-001`..`T-010`).
