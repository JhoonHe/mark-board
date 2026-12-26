---
id: T-020
titulo: Refresco automático del store/tablero y manejo de watcher-error en la UI
estado: pendiente
prioridad: alta
creada: 2026-12-26
fase: 4
---
## Objetivo
Conectar los eventos del watcher en Angular para que proyectos, tablero y errores se actualicen solos al recibir `markboard://workspace-changed`, y mostrar `markboard://watcher-error` como aviso no bloqueante, sin cerrar modales ni pisar borradores o conflictos.

## Archivos que puede tocar
- `src/app/core/state/workspace.store.ts`
- `src/app/core/state/workspace.store.spec.ts`
- `src/app/app.component.ts`
- `src/app/app.component.spec.ts` (solo actualizar el mock IPC con los nuevos métodos `onWorkspaceChanged`/`onWatcherError` para que la suite existente siga pasando)

## Requisitos técnicos
- **`WorkspaceStore`** (`workspace.store.ts`):
  - Signal `watcherError = signal<string | null>(null)` y métodos `setWatcherError(message: string)` y `clearWatcherError()`.
  - Método `applyWorkspaceChanged(payload: WorkspaceChangedPayload): Promise<void>`:
    - Serializar los refrescos consecutivos (cola/cadena de promesas) y descartar resultados obsoletos para que dos eventos seguidos no pisen el estado con datos viejos.
    - Refrescar la lista de proyectos con `ipc.listProjects()` (el índice de Rust ya está actualizado; no hace falta un `scan_workspace` completo) y setear `projects`.
    - Si `payload.kind === 'rescan'` o `payload.affectedProjects` incluye el `selectedProjectId` actual:
      - Si el proyecto seleccionado sigue existiendo en la lista refrescada: llamar `ipc.getProjectTasks(selectedProjectId)`, actualizar `tasks` (mismo orden que `reloadSelectedProject`) y `taskErrors`, y actualizar la entrada del proyecto seleccionado en `projects` con `result.project`.
      - Si el proyecto seleccionado ya no existe: limpiar `selectedProjectId` a `null`, `tasks` a `[]` y `taskErrors` a `[]`.
    - Si el evento incremental afecta solo a otros proyectos: actualizar `projects` sin recargar tareas del proyecto seleccionado.
    - No activar `loading`, no cerrar modales (el modal conserva su snapshot; si guarda con hash viejo, el backend devuelve `CONFLICT` por Regla 2) y no limpiar `conflict` ni el borrador.
    - Si falla una llamada IPC, normalizar con `ipc.normalizeAppError` en `store.error` sin vaciar las tareas ya mostradas.
- **`AppComponent`** (`app.component.ts`):
  - Implementar `OnDestroy`; en `ngOnInit` llamar a `store.init()` y registrar:
    - `ipc.onWorkspaceChanged((payload) => void store.applyWorkspaceChanged(payload))`
    - `ipc.onWatcherError((payload) => store.setWatcherError(payload.message))`
  - Guardar las funciones `UnlistenFn` y ejecutarlas en `ngOnDestroy`; si el componente se destruye antes de que resuelvan las promesas de suscripción, llamar a `unlisten` inmediatamente. Si falla el registro de listeners, mostrar el error normalizado como `watcherError` sin romper la UI.
  - Exponer `watcherError` y `clearWatcherError()` a la plantilla y mostrar un banner no bloqueante (`role="alert"`) con el mensaje y botón **Cerrar**, análogo al banner de error existente.
  - No modificar el modal de tareas ni el modal de prompts.
- **Tests** en `workspace.store.spec.ts` (mock IPC):
  - Evento incremental de otro proyecto → actualiza `projects`, no llama `getProjectTasks`.
  - Evento incremental del proyecto seleccionado → actualiza `projects`, recarga tareas y errores.
  - Evento `rescan` → recarga proyectos y tareas del seleccionado aunque `affectedProjects` esté vacío.
  - Proyecto seleccionado eliminado → limpia selección, tareas y errores.
  - Error IPC en el refresco → deja `store.error` normalizado y conserva las tareas previas.
  - `setWatcherError`/`clearWatcherError` actualizan el signal.
  - Dos refrescos consecutivos se ejecutan en orden (el segundo espera al primero).
- **Tests** en `app.component.spec.ts`:
  - Actualizar `makeIpcMock` con `onWorkspaceChanged: vi.fn().mockResolvedValue(() => {})` y `onWatcherError: vi.fn().mockResolvedValue(() => {})`.
  - Verificar que al inicializar se registran ambos listeners y que al destruir el componente se invoca el `unlisten` devuelto.

## Verificación
- `npm test` aprueba `workspace.store.spec.ts`, `app.component.spec.ts` y toda la suite Angular previa.
- `npm run build` compila sin errores de TypeScript.
