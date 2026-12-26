---
id: T-009
titulo: Modal para crear/editar tareas, manejo de conflicto y visor raw
estado: pendiente
prioridad: media
creada: 2026-12-25
fase: 2
---
## Objetivo
Implementar el modal reutilizable para crear nuevas tareas, editar tareas existentes enviando solo los campos modificados (junto con `expectedHash`), resolver conflictos de escritura externa y abrir en solo lectura archivos `.md` con error.

## Archivos que puede tocar
- `src/app/features/task-modal/task-modal.component.ts`
- `src/app/features/task-modal/task-modal.component.spec.ts`
- `src/app/app.component.ts` (solo conectar apertura/cierre del modal y visor raw)

## Requisitos técnicos
- Modo **Crear**: campos `titulo` (requerido, sin saltos de línea), `estado` (default `pendiente`), `prioridad` (default `media`), `body` opcional (placeholder indicando plantilla de 3 secciones). Llama `store.createTask(...)`.
- Modo **Editar**: muestra `id`, `ruta` (solo lectura), `eol`/`hasBom` informativo, `titulo`, `estado`, `prioridad`, `body` (`textarea` monoespaciado simple, sin editor Markdown avanzado).
  - Calcular diff contra el `TaskItem` inicial y **enviar únicamente los campos modificados** en `UpdateTaskInput` más `expectedHash: task.hash` (para respetar Regla 7 al máximo).
  - Si no hubo cambios, deshabilitar **Guardar**.
  - Si Rust responde `CONFLICT`, **mantener el borrador abierto**, mostrar aviso claro y botón **Recargar desde disco** (descarta borrador y refresca el proyecto).
  - Si Rust responde `UNSUPPORTED_YAML_FORMAT` o `INVALID_INPUT`, mostrar el mensaje sin cerrar el modal.
- Modo **Visor solo lectura** (para archivos en `taskErrors`): llama `store.readTaskRaw(error.ruta)`, muestra el contenido en `<pre>` monoespaciado con botón de cerrar y mensaje del error (`INVALID_FRONTMATTER` o `DUPLICATE_TASK_ID`). Nunca permite editar ni guardar.
- Tests Vitest verificando: envío solo de campos modificados en modo edición, deshabilitación sin cambios, preservación de borrador ante `CONFLICT`, y renderizado en solo lectura del visor raw.

## Verificación
- `npm test` aprueba `task-modal.component.spec.ts` y todos los tests previos.
- `npm run build` compila sin errores.
