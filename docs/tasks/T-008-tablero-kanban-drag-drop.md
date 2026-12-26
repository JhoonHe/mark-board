---
id: T-008
titulo: Tablero Kanban con Angular CDK drag-and-drop y panel de errores
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 2
---
## Objetivo
Construir el tablero Kanban de 4 columnas (`pendiente`, `en_curso`, `en_revision`, `hecha`) con arrastre Angular CDK solo entre columnas para cambiar únicamente `estado`, tarjetas legibles con prioridad e ID, banner de conflicto y panel visible para archivos con error.

## Archivos que puede tocar
- `src/app/features/board/task-card.component.ts`
- `src/app/features/board/kanban-board.component.ts`
- `src/app/features/board/kanban-board.component.spec.ts`
- `src/app/app.component.ts` (solo integrar `<app-kanban-board>` y botón **Nueva tarea**)

## Requisitos técnicos
- Usar `CdkDropListGroup`, `CdkDropList`, `CdkDrag`, `CdkDragDrop` de `@angular/cdk/drag-drop`.
- 4 columnas fijas con etiquetas en español: `Pendiente`, `En curso`, `En revisión`, `Hecha`.
- Desactivar reordenamiento persistente dentro de la misma columna (`[cdkDropListSortingDisabled]="true"` e ignorar drop si `event.previousContainer === event.container`), conforme a `docs/architecture.md` §0 #7.
- Al soltar en otra columna, llamar `store.moveTaskStatus(task.id, targetStatus)`. El store hace actualización optimista y revierte si Rust devuelve error.
- Si existe `store.conflict()`, mostrar banner destacado con el archivo afectado y botón **Recargar desde disco** (`store.reloadSelectedProject()`).
- `task-card.component.ts`: muestra `id`, `titulo`, badge de `prioridad` (`baja`/`media`/`alta`) y `creada` opcional; emite evento `openTask` al hacer clic.
- Panel inferior o lateral colapsable de **Archivos con error** cuando `taskErrors().length > 0`, diferenciando `INVALID_FRONTMATTER` y `DUPLICATE_TASK_ID` (con `duplicateId`), no arrastrables y con acción **Ver archivo** (emite evento para el visor raw de `T-009`).
- Incluir test Vitest verificando: 4 columnas, drop entre columnas llama `moveTaskStatus`, drop en la misma columna no llama IPC, y panel de errores visible ante archivos inválidos/duplicados.

## Verificación
- `npm test` aprueba `kanban-board.component.spec.ts` y todos los tests previos.
- `npm run build` compila sin errores.
