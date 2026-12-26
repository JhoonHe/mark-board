---
id: T-006
titulo: Modelos TypeScript, servicio IPC y store con Signals
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 2
---
## Objetivo
Crear la capa base del frontend Angular 22 con los DTOs espejo de Rust, un servicio IPC tipado para los 10 comandos de Fase 1/2 y selector nativo de carpetas, y un store reactivo basado en Signals.

## Archivos que puede tocar
- `src/app/core/models/markboard.models.ts`
- `src/app/core/ipc/markboard-ipc.service.ts`
- `src/app/core/ipc/markboard-ipc.service.spec.ts`
- `src/app/core/state/workspace.store.ts`
- `src/app/core/state/workspace.store.spec.ts`

## Requisitos técnicos
- `markboard.models.ts`: copiar exactamente las interfaces, tipos y códigos de error (`AppError`, `AppErrorCode`) definidos en `docs/architecture.md` §3.2 y §4.
- `markboard-ipc.service.ts`:
  - `providedIn: 'root'`.
  - Métodos tipados que llaman `invoke` (`@tauri-apps/api/core`) para los 10 comandos de `docs/architecture.md` §3.3.
  - `pickRootDirectory(): Promise<string | null>` usando `open({ directory: true, multiple: false })` de `@tauri-apps/plugin-dialog`.
  - Helper `normalizeAppError(err: unknown): AppError` para asegurar estructura `{ code, message, details }`.
- `workspace.store.ts`:
  - Signals: `config`, `projects`, `selectedProjectId`, `tasks`, `taskErrors`, `loading`, `error`, `conflict`, `selectedProject` (`computed`), `tasksByStatus` (`computed` agrupando y manteniendo orden `prioridad` + `id`).
  - Acciones: `init()`, `selectRootDir(path)`, `rescan()`, `selectProject(projectId)`, `createTask(input)`, `moveTaskStatus(taskId, newStatus)` (optimista con **reversión inmediata** si falla y captura de `CONFLICT` para banner), `updateTask(input)`, `reloadSelectedProject()`, `readTaskRaw(ruta)`, `clearError()`, `clearConflict()`.
  - Persistir `selectedProjectId` en `update_ui_prefs` cuando el usuario cambia de proyecto.
  - Ninguna llamada directa a `fs` ni lógica de YAML en Angular.
- Tests unitarios con **Vitest** mockeando `MarkboardIpcService`: inicialización, cambio de proyecto, creación de tarea, movimiento optimista exitoso, reversión + `conflict` en `CONFLICT`, y manejo de `INVALID_FRONTMATTER`.

## Verificación
- `npm test` ejecuta y aprueba los specs de `markboard-ipc.service.spec.ts` y `workspace.store.spec.ts`.
- `npm run build` compila sin errores de TypeScript.
