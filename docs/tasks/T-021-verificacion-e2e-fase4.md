---
id: T-021
titulo: Verificación integral y E2E de Fase 4 (sincronización en tiempo real y eco)
estado: pendiente
prioridad: media
creada: 2026-12-26
fase: 4
---
## Objetivo
Validar de extremo a extremo el criterio de aceptación de Fase 4 (`SPEC-gestor.md` §6): una edición externa aparece sola en el tablero, no se pierde nada y guardar desde la app no dispara avisos falsos (Reglas 8 y 9), añadiendo una prueba de flujo Angular y evidencia manual en `docs/verificacion-fase4.md`.

## Archivos que puede tocar
- `src/app/app.component.spec.ts`
- `docs/verificacion-fase4.md` (nuevo; evidencia breve de resultados)

## Requisitos técnicos
- **Prueba de flujo integrado** en `app.component.spec.ts` (con `MarkboardIpcService` simulado, capturando el handler registrado en `onWorkspaceChanged`):
  - Montar `AppComponent` con un proyecto y una tarea `pendiente`; disparar un payload `incremental` cuyo `affectedProjects` incluye el proyecto seleccionado y mockear `listProjects`/`getProjectTasks` con la tarea ya en `hecha`; verificar que el tablero se actualiza automáticamente sin pulsar «Reescanear» y que no se abre ningún error.
  - Disparar un payload `watcher-error` con un mensaje y verificar que se muestra el banner `role="alert"` y que **Cerrar** lo oculta.
  - Verificar que un refresco automático no cierra un modal abierto (por ejemplo el visor/editor de una tarea).
- **Verificación real** con `npm run tauri dev` sobre una carpeta temporal con al menos:
  - Un proyecto con `project.md` (con `nombre`) y tareas `T-001` (LF), `T-002` (CRLF + BOM) y una tarea con frontmatter inválido.
  - `_plantillas/arquitecto.md` con `{{ruta}}`.
  - Comprobar manualmente y registrar en `docs/verificacion-fase4.md`:
    1. Editar externamente `estado` (o `titulo`) de `T-001` con un editor de texto → el tablero y los contadores del proyecto se actualizan solos en ~1 s (debounce 250 ms) sin pulsar «Reescanear».
    2. Editar externamente `project.md` (cambiar `nombre`) → el nombre del proyecto en la barra lateral se actualiza solo.
    3. Crear, renombrar y borrar externamente un `.md` en `tasks/` → el tablero/errores se actualizan; tras renombrar, la vista previa de un prompt resuelve `{{ruta}}` con la ruta nueva y `/` (Regla 8).
    4. Guardar desde la app (arrastrar tarjeta y editar desde el modal) → el archivo cambia como se espera y **no** aparece ningún aviso/parpadeo de cambio externo ni `watcher-error` (eco filtrado por `SelfWriteCache`, Regla 9).
    5. Con el modal de edición abierto, modificar externamente esa tarea y pulsar **Guardar** → aparece `CONFLICT`, no se sobrescribe la edición externa; el contenido externo permanece en disco y se recupera con **Recargar desde disco**.
    6. Añadir externamente un `.md` con frontmatter inválido y otro con `id` duplicado → aparecen como errores/archivos no editables sin borrarse ni modificarse (Regla 5) y el visor raw sigue disponible.
    7. Cambiar la carpeta raíz desde la app → las ediciones externas en la carpeta anterior dejan de refrescar la UI y las de la nueva carpeta sí la refrescan (reinicio del watcher).
  - Comprobar que escribir archivos temporales `.tmp`/no-`.md` o carpetas de ruido en el workspace no provoca eventos visibles en la UI.
- Corregir únicamente bugs menores detectados en `src/app/` si impiden el criterio de aceptación; si el bug afecta contratos IPC, esquema o lógica Rust del watcher, documentarlo y escalar al arquitecto en lugar de cambiar contratos.

## Verificación
- `cargo test` (en `src-tauri/`), `npm test` y `npm run build` pasan todos en verde.
- `docs/verificacion-fase4.md` documenta los 7 checks manuales anteriores como aprobados con evidencia concreta y referencia a la prueba de flujo integrado.
