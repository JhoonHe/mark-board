---
id: T-013
titulo: Modal de prompts: plantilla, formulario, vista previa y copiar
estado: pendiente
prioridad: media
creada: 2026-12-25
fase: 3
---
## Objetivo
Implementar la UI de Fase 3 en `features/prompts/`: selección de plantilla y tarea, formulario de variables manuales, vista previa en vivo del prompt renderizado por Rust y botón de copiar al portapapeles, cumpliendo `docs/formato.md` §5 y el criterio de aceptación de `SPEC-gestor.md` §6.

## Archivos que puede tocar
- `src/app/features/prompts/prompt-modal.component.ts` (nuevo)
- `src/app/features/prompts/prompt-modal.component.spec.ts` (nuevo)
- `src/app/app.component.ts` (solo conectar apertura/cierre del modal)

## Requisitos técnicos
- `prompt-modal.component.ts` (standalone, zoneless, `OnPush`, Signals): inyecta `PromptsStore` y `WorkspaceStore`.
  - Al abrir: `promptsStore.loadTemplates()`; tarea por defecto = la tarea actualmente seleccionada/abierta en el tablero, si la hay, o la primera tarea del proyecto seleccionado.
  - **Selector de plantilla**: `<select>` con `templates` y `selectedTemplateId`.
  - **Selector de tarea**: `<select>` con las tareas del proyecto seleccionado (de `WorkspaceStore`) y `selectedTaskId`.
  - **Formulario de variables manuales**: renderizado con `@for` sobre `manualVariables()`; un input de texto por variable, con etiqueta `{{nombre}}`; vaciar al cambiar de plantilla (el store ya lo hace en `selectTemplate`).
  - **Vista previa**: `<pre>` monoespaciado con `rendered()`; placeholder "La vista previa aparece aquí" cuando es `null`. Se re-renderiza automáticamente con debounce (~250 ms) al cambiar plantilla, tarea o valor, llamando `renderPreview(projectId, taskId)`.
  - **Botón copiar**: deshabilitado si `canCopy()` es falso (plantilla/tarea sin elegir, alguna variable manual vacía, o renderizando). Al pulsarlo llama `copy(projectId, taskId)` y muestra feedback transitorio "Copiado" desde `copied()`.
  - **Errores**: mostrar `error()` inline (`INVALID_INPUT`, `NOT_FOUND`, `IO_ERROR`) sin cerrar el modal.
  - **Cerrar**: botón de cierre que emite/notifica al `app.component`.
- `app.component.ts`: botón "Generar prompt" en el header (habilitado con proyecto y tareas disponibles) que abre el modal; sin más cambios.
- Tests Vitest (con `PromptsStore` y `WorkspaceStore` reales o `MarkboardIpcService` mockeado): carga de plantillas, cálculo de `manualVariables` excluyendo reservadas, deshabilitación del botón con variable vacía, `copy` llama a `copyToClipboard` con el `rendered`, y render del mensaje de error ante `renderPrompt` fallido.

## Verificación
- `npm test` aprueba `prompt-modal.component.spec.ts` y todos los tests previos.
- `npm run build` compila sin errores.
- `cargo check` (en `src-tauri/`) sigue pasando (no hay cambios de contrato).
