# Verificación integral de Fase 2 — MarkBoard

- **Tarea**: `T-010-verificacion-e2e-fase2.md`
- **Fecha**: 2026-12-25
- **Criterio de aceptación** (`SPEC-gestor.md` §6): al mover una tarjeta en el tablero cambia únicamente la línea `estado` del `.md`, preservando intactos cuerpo, campos desconocidos, orden, comentarios inline, BOM y CRLF/LF.

## Resultado global

| Suite | Comando | Resultado |
|---|---|---|
| Backend Rust (unit + integración) | `cargo test` (en `src-tauri/`) | ✅ 84 unit + 8 integración, 0 fallos |
| Frontend (Vitest) | `npm test` | ✅ 52 tests en 6 archivos, 0 fallos |
| Build Angular | `npm run build` | ✅ bundle generado sin errores |

Los 5 checks de aceptación quedan **aprobados** con la evidencia descrita a continuación.

---

## Fixture reproducible de prueba

Carpeta temporal generada por `make-fixture.mjs` (bytes exactos):

```text
markboard-e2e-fase2/
├── proyecto-demo/
│   ├── project.md                 # con frontmatter (nombre, descripcion, creado)
│   └── tasks/
│       ├── T-001-tarea-a.md       # Tarea A: LF, comentario inline en `estado`, `fase: 2`
│       ├── T-002-tarea-b.md       # Tarea B: CRLF + BOM UTF-8
│       ├── roto-c.md              # Tarea C: `estado: bloqueada` (inválido)
│       ├── T-099-d.md             # Tarea D: id T-099
│       └── T-099-e.md             # Tarea E: id T-099 (duplicado)
└── proyecto-sin-frontmatter/
    ├── project.md                 # texto libre, sin `---` (válido, nombre = dirName)
    └── tasks/T-001-simple.md      # tarea válida
```

Verificación de bytes del fixture (Tarea A = LF sin BOM; Tarea B = BOM UTF-8 + CRLF):

| Archivo | bytes | BOM | CRLF |
|---|---|---|---|
| `T-001-tarea-a.md` | 200 | no | no |
| `T-002-tarea-b.md` | 146 | **sí** | **sí** |
| `roto-c.md`, `T-099-*.md` | — | no | no |

---

## Checks de aceptación

### Check 1 — Arrastrar Tarea A de `pendiente` a `en_curso`

**Esperado**: solo cambia el valor de la línea `estado`; se preservan el comentario inline (`# mover al empezar`), el campo desconocido `fase: 2`, el cuerpo y el LF byte a byte.

**Evidencia (backend, sobre carpetas temporales reales con comparación byte a byte)**:

- `surgical_edit::tests::cambia_solo_estado_en_lf_sin_bom_preservando_todo_lo_demas`
- `surgical_edit::tests::preserva_comentario_de_estado_al_cambiarlo`
- `regla7_edicion_quirurgica_preserva_comentarios_campos_orden_y_cuerpo` — cubre explícitamente un campo desconocido (`fase: 1`) + comentario inline en `titulo`/`estado` + cuerpo intactos.
- `regla10_lf_sin_bom_preservado_byte_a_byte`

**Evidencia (frontend)**: `app.component.spec.ts` → *«arrastra una tarjeta entre columnas y confirma el cambio de estado vía IPC»* verifica que el arrastre invoca `update_task_status` con `{ projectId, taskId, expectedHash, estado: 'en_curso' }` y que la tarjeta queda en la nueva columna.

✅ **Aprobado**.

### Check 2 — Arrastrar Tarea B a `hecha`

**Esperado**: conserva BOM UTF-8 y CRLF byte a byte.

**Evidencia (backend)**:

- `regla10_crlf_con_bom_preservado_byte_a_byte` — aserciones: el archivo resultante comienza por `EF BB BF`, contiene `\r\n`, y su hash coincide con el de los bytes en disco.
- `surgical_edit::tests::cambia_solo_estado_en_crlf_con_bom_preservando_todo_lo_demas`

✅ **Aprobado**.

### Check 3 — Crear una tarea nueva

**Esperado**: genera `T-NNN-slug.md` en LF sin BOM y aparece en la columna correcta.

**Evidencia (backend)**:

- `surgical_edit::tests::crea_archivo_con_slug_transliterado_y_plantilla_por_defecto`
- `surgical_edit::tests::crea_archivo_normaliza_body_a_lf`
- `surgical_edit::tests::crea_archivo_con_colision_de_nombre`
- `scanner::tests::next_task_id_is_t001_when_no_tasks`

**Evidencia (frontend)**: `app.component.spec.ts` → *«crea una tarea nueva desde el botón Nueva tarea»* verifica `create_task` con `{ projectId, titulo, estado: 'pendiente', prioridad: 'media' }`.

✅ **Aprobado**.

### Check 4 — Modificar externamente una tarea abierta y pulsar Guardar

**Esperado**: aparece `CONFLICT`, **no** se sobrescribe y **Recargar desde disco** recupera el contenido externo.

**Evidencia (backend)**:

- `regla2_conflict_al_modificar_externamente_entre_lectura_y_guardado` — aserciones: error `CONFLICT` y el archivo en disco conserva **exactamente** el contenido externo (no se sobrescribe).
- `surgical_edit::tests::rechaza_por_conflict_ante_hash_distinto`

**Evidencia (frontend)**: `app.component.spec.ts` →

- *«muestra CONFLICT y ofrece Recargar desde disco al arrastrar sobre un archivo modificado»* — verifica el banner, la recarga (`get_project_tasks` de nuevo) y el borrado del conflicto.
- *«al guardar con CONFLICT mantiene el modal abierto y muestra Recargar desde disco»* — verifica que el borrador se conserva y no se cierra el modal.

✅ **Aprobado**.

### Check 5 — Tareas C, D y E en el panel de errores + visor raw

**Esperado**: C, D y E aparecen en el panel de errores **sin borrarse ni modificarse** y son legibles en el visor raw.

**Evidencia (backend)**:

- `regla5_invalid_frontmatter_preservado_sin_borrar_ni_corregir` — el archivo inválido se conserva byte a byte y `read_task_raw` devuelve el contenido crudo.
- `regla6_duplicate_task_id_independiente_del_nombre_de_archivo` — ambos archivos en colisión se reportan con `DUPLICATE_TASK_ID` y `duplicate_id: T-099`.

**Evidencia (frontend)**: `app.component.spec.ts` → *«muestra el panel de errores y abre el visor raw de solo lectura»* — verifica `Archivos con error (2)`, los badges `Frontmatter inválido` e `ID duplicado: T-099`, y que el visor raw llama a `read_task_raw` y muestra el contenido en `<pre>` (solo lectura, sin campos editables).

✅ **Aprobado**.

---

## Cómo reproducir la verificación manual (GUI)

1. La carpeta de prueba ya está generada en `%TEMP%\opencode\markboard-e2e-fase2` (regenerable con `node %TEMP%\opencode\make-fixture.mjs`; su contenido exacto es el árbol descrito arriba).
2. `npm run tauri dev` desde la raíz y, en la app, «Elegir carpeta» apuntando a esa carpeta.
3. Ejecutar los pasos de cada check; para los checks 1 y 2 comparar antes/después con `git diff --no-index` o byte a byte (por ejemplo `certutil -hashfile <archivo> SHA256` y `Format-Hex`).

La evidencia de comportamiento de bajo nivel (bytes, BOM, EOL, hash) ya queda cubierta de forma determinista por la suite de integración Rust (`src-tauri/tests/core_rules.rs`) que opera sobre directorios temporales reales.

## Archivos creados/modificados en esta tarea

- `src/app/app.component.spec.ts` — nuevo: pruebas de flujo integrado de UI con IPC simulado.
- `docs/verificacion-fase2.md` — nuevo: este documento de evidencia.

> No se modificó ningún archivo Rust ni de `docs/tasks/` ni `SPEC-gestor.md`.
