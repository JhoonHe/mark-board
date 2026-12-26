---
id: T-019
titulo: Suscripción a eventos del watcher en el servicio IPC de Angular
estado: pendiente
prioridad: media
creada: 2026-12-26
fase: 4
---
## Objetivo
Añadir a `MarkboardIpcService` los métodos tipados para escuchar los eventos Tauri `markboard://workspace-changed` y `markboard://watcher-error` usando `listen` de `@tauri-apps/api/event`, con pruebas Vitest de los nombres de evento, reenvío de payload y `unlisten`.

## Archivos que puede tocar
- `src/app/core/ipc/markboard-ipc.service.ts`
- `src/app/core/ipc/markboard-ipc.service.spec.ts`

## Requisitos técnicos
- En `markboard-ipc.service.ts`:
  - Importar `listen` y `UnlistenFn` desde `@tauri-apps/api/event` y `WORKSPACE_CHANGED_EVENT`, `WATCHER_ERROR_EVENT`, `WorkspaceChangedPayload`, `WatcherErrorPayload` desde `../models/markboard.models`.
  - `onWorkspaceChanged(handler: (payload: WorkspaceChangedPayload) => void): Promise<UnlistenFn>`: llama a `listen<WorkspaceChangedPayload>(WORKSPACE_CHANGED_EVENT, (event) => handler(event.payload))` y devuelve la función `UnlistenFn` resultante.
  - `onWatcherError(handler: (payload: WatcherErrorPayload) => void): Promise<UnlistenFn>`: igual con `WATCHER_ERROR_EVENT`.
  - Mantener los métodos IPC existentes sin cambios de firma.
  - No añadir dependencias npm: `@tauri-apps/api` ya incluye `event`; `capabilities/default.json` ya tiene `core:event:default`, no modificarlo.
- En `markboard-ipc.service.spec.ts`:
  - Añadir `vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))` y obtener `vi.mocked(listen)`.
  - Test: `onWorkspaceChanged` invoca `listen` con `'markboard://workspace-changed'`, al disparar el callback simulado con `{ payload }` reenvía exactamente `payload` al handler y devuelve la función `unlisten` simulada.
  - Test: `onWatcherError` invoca `listen` con `'markboard://watcher-error'` y reenvía `{ message }`.
  - Mantener en verde los tests existentes de comandos, portapapeles y normalización de errores.

## Verificación
- `npm test` aprueba `markboard-ipc.service.spec.ts` y el resto de la suite Angular.
- `npm run build` compila sin errores de TypeScript.
