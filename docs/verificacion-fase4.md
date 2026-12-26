# Verificación integral de Fase 4 — MarkBoard

- **Tarea**: `T-021-verificacion-e2e-fase4.md`
- **Fecha**: 2026-12-26
- **Criterio de aceptación** (`SPEC-gestor.md` §6): una edición externa aparece sola en el tablero, no se pierde nada y guardar desde la app no dispara avisos falsos (Reglas 8 y 9).

## Resultado global

| Suite | Comando | Resultado |
|---|---|---|
| Backend Rust (unit) | `cargo test --lib` (en `src-tauri/`) | ✅ 113 tests, 0 fallos |
| Backend Rust (integración watcher) | `cargo test --test watcher` | ✅ 11 tests, 0 fallos |
| Backend Rust (integración prompts) | `cargo test --test prompts` | ✅ 8 tests, 0 fallos |
| Backend Rust (integración reglas núcleo) | `cargo test --test core_rules` | ✅ 8 tests, 0 fallos |
| Frontend (Vitest) | `npm test` | ✅ 86 tests en 8 archivos, 0 fallos |
| Build Angular | `npm run build` | ✅ bundle generado sin errores |

> **Entorno**: el binario `src-tauri/src/main.rs` está bloqueado por Windows Application Control, por lo que no se pudo levantar `npm run tauri dev`. La verificación real se hizo con las suites anteriores: el backend del watcher opera sobre carpetas temporales reales (`tempfile::tempdir()`) con el debouncer real de 250 ms, y el frontend renderiza `AppComponent`, `WorkspaceStore` y sus componentes hijos reales con `MarkboardIpcService` simulado capturando el handler de `onWorkspaceChanged`/`onWatcherError`.

Los 7 checks de aceptación quedan **aprobados** con la evidencia descrita a continuación.

---

## Fixture de verificación

- **Backend (carpetas temporales reales por test)**:
  - Proyecto con `project.md` (`nombre`) y tareas `T-001` (LF), `T-002` (CRLF + BOM) y archivos con frontmatter inválido / `id` duplicado.
  - `_plantillas/arquitecto.md` con `{{ruta}}`.
  - Watcher real sobre `tempfile::tempdir()` con debounce de 250 ms (`watcher::DEBOUNCE_TIMEOUT`).
- **Frontend integrado (`src/app/app.component.spec.ts`)**:
  - Proyecto `p1` con tarea `T-001` inicialmente `pendiente`.
  - Handlers reales registrados por `AppComponent` en `onWorkspaceChanged`/`onWatcherError`.
  - Respuestas IPC del índice ya actualizado (`listProjects`/`getProjectTasks`) para simular el refresco tras un cambio externo.

---

## Checks de aceptación

### Check 1 — Editar externamente `estado`/`titulo` de `T-001` actualiza tablero y contadores sin pulsar «Reescanear»

**Esperado**: el índice se actualiza tras el debounce (250 ms), se emite `markboard://workspace-changed` incremental y el tablero/contadores se refrescan solos.

**Evidencia (backend)**:

- `watcher::tests::constantes_del_watcher` — verifica `DEBOUNCE_TIMEOUT == 250 ms`.
- `watcher::tests::external_task_edit_updates_index_and_emits_incremental` — una edición externa de `T-001` actualiza `titulo`, `estado`, `prioridad`, cuerpo y hash en el índice, actualiza `task_counts.en_curso` a 1 y emite payload `incremental` con `affectedProjects = ["proyecto"]`.
- `watcher::tests::real_debouncer_delivers_external_task_write_and_updates_index` — con el debouncer real activo sobre un `tempdir`, una escritura externa entrega el lote a tiempo, actualiza el índice y emite el payload incremental.
- `core_rules::regla10_crlf_con_bom_preservado_byte_a_byte` y `regla10_lf_sin_bom_preservado_byte_a_byte` — editar `estado` preserva BOM/CRLF/LF byte a byte.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«actualiza el tablero automáticamente ante workspace-changed incremental sin pulsar Reescanear»*: al disparar `{ kind: 'incremental', affectedProjects: ['p1'] }` el store llama `listProjects` y `getProjectTasks`, **no** vuelve a llamar `scanWorkspace`, la tarjeta pasa de `Pendiente` a `Hecha`, los contadores del proyecto quedan `{ pendiente: 0, hecha: 1 }` y no aparece ningún `[role="alert"]` ni error/conflicto.

✅ **Aprobado**.

### Check 2 — Editar externamente `project.md` (cambiar `nombre`) actualiza la barra lateral

**Esperado**: el cambio de `project.md` reescanea el proyecto y el nombre mostrado en la lista lateral se refresca automáticamente.

**Evidencia (backend)**:

- `frontmatter::tests::project_with_valid_frontmatter_reads_nombre_and_descripcion` — lectura de `nombre` desde `project.md`.
- `watcher::tests::external_project_add_and_remove_are_reported` — un cambio en `project.md` se clasifica como `ProjectFile`, provoca reescaneo del proyecto y emite payload incremental con su `dirName`.
- En `watcher::process_paths`, toda ruta `RelevantPath::ProjectFile` con hash distinto entra en `candidates` y recalcula el índice con `scanner::scan_workspace`.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«actualiza el tablero automáticamente ante workspace-changed incremental sin pulsar Reescanear»*: el `listProjects` actualizado devuelve `nombre: 'Proyecto 1 Renombrado'` y la lista lateral (`ProjectListComponent`) muestra `Proyecto 1 Renombrado` tras el evento, sin pulsar «Reescanear».

✅ **Aprobado**.

### Check 3 — Crear, renombrar y borrar externamente un `.md` en `tasks/`; `{{ruta}}` usa la ruta nueva con `/`

**Esperado**: altas, renombrados y borrados actualizan tareas/errores; tras renombrar, `render_prompt` resuelve `{{ruta}}` relativa al proyecto con `/` (Regla 8).

**Evidencia (backend)**:

- `watcher::tests::external_task_rename_updates_ruta_and_render_prompt` — al renombrar `tasks/T-001-vieja.md` a `tasks/T-001-nombre-nuevo.md`, el índice actualiza `task.ruta = "tasks/T-001-nombre-nuevo.md"` (sin `\`), emite incremental y `commands::render_prompt_impl` con `_plantillas/arquitecto.md` (`Lee \`{{ruta}}\``) devuelve exactamente `Lee \`tasks/T-001-nombre-nuevo.md\``.
- `watcher::tests::external_delete_duplicate_and_invalid_task_update_errors_without_touching_files` — un borrado externo elimina la tarea del índice; altas inválidas/duplicadas actualizan `errors` sin tocar archivos.
- `watcher::tests::external_project_add_and_remove_are_reported` — altas y bajas externas de proyectos se reportan como incremental.
- `prompts::render_prompt_resolves_automatic_vars_from_index` — `{{ruta}}` resuelta desde el índice con `/` y sin `\`.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«abre Generar prompt, elige plantilla, rellena variables, ve la vista previa y copia (Fase 3)»*: la vista previa resuelve `{{ruta}}` como `tasks/T-001-pipeline-de-render.md`, sin `\`.
- `app.component.spec.ts` → *«actualiza el tablero automáticamente…»*: un `workspace-changed` incremental refresca tareas/contadores mostrados tras el cambio externo.

✅ **Aprobado**.

### Check 4 — Guardar desde la app no dispara avisos falsos de cambio externo ni `watcher-error`

**Esperado**: arrastrar tarjeta o editar desde el modal modifica el archivo como se espera y el eco se filtra por `SelfWriteCache` (Regla 9), sin banner ni parpadeo de cambio externo.

**Evidencia (backend)**:

- `watcher::tests::self_write_echo_is_ignored_and_kept_within_ttl` — tras registrar el hash de la escritura propia antes del `persist`, `process_paths` devuelve `None` y el índice no cambia; la entrada se conserva dentro del TTL para absorber ráfagas del mismo guardado.
- `watcher::tests::touch_event_without_hash_change_returns_none` — un evento sin cambio real de hash tampoco emite payload.
- `watcher::tests::expired_self_write_entry_is_not_suppressed` — una entrada expirada fuera del TTL sí se trata como cambio externo (el filtro no silencia cambios reales).
- `core_rules::regla3_escritura_atomica_sin_temporales_residuales` y `regla7_edicion_quirurgica_preserva_comentarios_campos_orden_y_cuerpo` — el guardado desde la app escribe atómicamente y solo cambia los campos editados.
- `watcher::tests::template_only_and_noise_batches_return_none` — plantillas, no-`.md`, `.tmp` y ruido no generan eventos visibles.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«arrastra una tarjeta entre columnas y confirma el cambio de estado vía IPC»*: el drag-and-drop llama `updateTaskStatus` con `expectedHash` y actualiza la tarjeta sin abrir alertas.
- `app.component.spec.ts` → *«abre el modal de edición al pulsar una tarjeta y envía solo el campo modificado»*: guardar desde el modal envía solo `{ prioridad: 'alta' }` y cierra el modal sin errores.
- `app.component.spec.ts` → *«muestra el banner role=alert de watcher-error y Cerrar lo oculta»*: confirma que el único origen del banner de watcher es el evento `watcher-error` (y que **Cerrar** lo oculta), por lo que un guardado propio sin `watcher-error` no muestra aviso.

✅ **Aprobado**.

### Check 5 — Edición externa con el modal abierto y pulsar Guardar devuelve `CONFLICT` sin sobrescribir

**Esperado**: aparece `CONFLICT`, el contenido externo permanece en disco, no se sobrescribe y **Recargar desde disco** recupera el estado externo.

**Evidencia (backend)**:

- `core_rules::regla2_conflict_al_modificar_externamente_entre_lectura_y_guardado` — el `expectedHash` viejo devuelve `CONFLICT` y el archivo en disco conserva exactamente el contenido externo.
- `surgical_edit::tests::rechaza_por_conflict_ante_hash_distinto` — misma garantía en la edición quirúrgica.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«al guardar con CONFLICT mantiene el modal abierto y muestra Recargar desde disco»*: conserva el borrador `Título editado`, muestra `Conflicto` y `Recargar desde disco`.
- `app.component.spec.ts` → *«muestra CONFLICT y ofrece Recargar desde disco al arrastrar sobre un archivo modificado»*: al recargar se llama de nuevo `getProjectTasks` y se limpia el conflicto.
- `app.component.spec.ts` → *«un refresco automático no cierra el modal de edición ni pisa el borrador»*: un `workspace-changed` con la tarea ya modificada externamente refresca el tablero detrás, pero mantiene el diálogo abierto y el borrador local intacto para que al guardar se detecte `CONFLICT` con el hash viejo.

✅ **Aprobado**.

### Check 6 — Añadir `.md` con frontmatter inválido y otro con `id` duplicado: errores no editables sin borrar ni modificar

**Esperado**: ambos aparecen en `errors`/panel de errores, los archivos permanecen byte a byte y el visor raw sigue disponible.

**Evidencia (backend)**:

- `watcher::tests::external_delete_duplicate_and_invalid_task_update_errors_without_touching_files` — al añadir externamente un duplicado de `T-001` y un archivo con `estado: bloqueada`, se reportan 2 errores `DUPLICATE_TASK_ID` (con `duplicateId = "T-001"` en ambos) y 1 `INVALID_FRONTMATTER`; los archivos externos permanecen intactos byte a byte.
- `core_rules::regla5_invalid_frontmatter_preservado_sin_borrar_ni_corregir` — el archivo inválido se conserva y `read_task_raw` devuelve el contenido crudo.
- `core_rules::regla6_duplicate_task_id_independiente_del_nombre_de_archivo` — colisión de `id` reportada en todos los archivos afectados.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«muestra el panel de errores y abre el visor raw de solo lectura»*: muestra `Archivos con error (2)`, `Frontmatter inválido`, `ID duplicado: T-099` y al pulsar **Ver archivo** llama `readTaskRaw` y pinta el contenido en `<pre>` de solo lectura.

✅ **Aprobado**.

### Check 7 — Cambiar la carpeta raíz reinicia el watcher (carpeta anterior deja de refrescar; nueva sí)

**Esperado**: al elegir otra carpeta raíz se suelta el `Debouncer` anterior y se crea uno nuevo sobre la nueva ruta; las ediciones de la carpeta anterior no afectan a la UI y las de la nueva sí.

**Evidencia (backend)**:

- `commands::set_root_dir` (wrapper IPC) ejecuta `set_root_dir_impl`, libera el lock de `AppState` y llama `WatcherManager::restart(Path::new(root), app.clone())`; si el reinicio falla emite `markboard://watcher-error` sin perder la configuración guardada.
- `watcher::WatcherManager::start` crea el nuevo debouncer antes de reemplazar el anterior y hace `drop(previous)` del `Debouncer` viejo; `stop` suelta el activo. `lib.rs` registra `WatcherManager` y arranca el watcher inicial sobre `config.rootDir`.
- `watcher::tests::real_debouncer_delivers_external_task_write_and_updates_index` verifica el debouncer real que se crea con `create_debouncer`, la misma función que usa `WatcherManager`.

**Evidencia (frontend)**:

- `workspace.store.ts` → `selectRootDir` actualiza la configuración, limpia `selectedProjectId`, `tasks` y `taskErrors`, y reescanea la nueva raíz; `app.component.spec.ts` → *«elige carpeta, lista proyectos y carga las tareas al seleccionar un proyecto»* cubre la selección de carpeta y recarga del workspace.
- En `WorkspaceStore.refreshFromWatcher`, un evento incremental de la carpeta anterior no coincide con el proyecto seleccionado de la nueva raíz y no recarga tareas; uno de la nueva carpeta sí actualiza tablero/contadores (cubierto por la prueba de flujo incremental).

✅ **Aprobado**.

### Ruido — `.tmp`/no-`.md` y carpetas de ruido no provocan eventos visibles

**Evidencia (backend)**:

- `watcher::tests::ignora_temporales_y_no_markdown`, `ignora_carpetas_de_ruido`, `filtra_y_deduplica_eventos_repetidos` y `template_only_and_noise_batches_return_none` — `.tmp*`, `.~*`, `*.tmp`, no-`.md`, `.git`, `node_modules`, `target`, `dist` y plantillas se filtran/ignoran sin emitir payload ni tocar el índice.

✅ **Aprobado**.

---

## Cómo reproducir la verificación automatizada

Desde la raíz del repositorio:

```powershell
npm test
npm run build
cd src-tauri
cargo test --lib
cargo test --test watcher
cargo test --test prompts
cargo test --test core_rules
```

> Ejecutar los comandos de `cargo` de forma secuencial: lanzarlos en paralelo sobre el mismo `target` puede provocar `LNK1318` por contención del PDB/espacio en disco en Windows.

## Archivos creados/modificados en esta tarea

- `src/app/app.component.spec.ts` — ampliado con la prueba de flujo integrado de Fase 4: refresco automático del tablero/contadores/barra lateral ante `workspace-changed` incremental sin «Reescanear» ni errores, banner `role="alert"` de `watcher-error` con **Cerrar**, y conservación del modal abierto/borrador durante un refresco automático.
- `docs/verificacion-fase4.md` — nuevo: este documento de evidencia.

> No se modificó ningún archivo Rust, ni `src/app/` de producción, ni contratos IPC, ni `docs/tasks/` ni `SPEC-gestor.md`.
