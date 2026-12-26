---
id: T-015
titulo: Dependencias notify y DTOs de eventos de workspace (Fase 4)
estado: pendiente
prioridad: alta
creada: 2026-12-26
fase: 4
---
## Objetivo
Agregar las dependencias fijadas del watcher (`notify` 9.x y `notify-debouncer-mini` 0.8.x) y los DTOs/constantes de los eventos Tauri reservados en `docs/architecture.md` §3.4, sin implementar todavía la lógica del watcher.

## Archivos que puede tocar
- `src-tauri/Cargo.toml`
- `src-tauri/src/models.rs`
- `src/app/core/models/markboard.models.ts`

## Requisitos técnicos
- **Dependencias Rust** (`src-tauri/Cargo.toml`, `[dependencies]`):
  - Añadir `notify = "9"` y `notify-debouncer-mini = "0.8"` (versiones fijadas en `docs/architecture.md` §1).
  - No añadir ninguna otra dependencia ni cambiar las existentes.
- **DTOs Rust** (`src-tauri/src/models.rs`), todos con `#[serde(rename_all = "camelCase")]` donde aplique:
  - `WorkspaceChangeKind` (enum `Serialize, Deserialize`, `rename_all = "snake_case"`) con variantes `Incremental` y `Rescan`, que serializan exactamente como `"incremental"` y `"rescan"`.
  - `WorkspaceChangedPayload { kind: WorkspaceChangeKind, affected_projects: Vec<String> }`.
  - `WatcherErrorPayload { message: String }`.
  - Constantes públicas con los nombres de evento del contrato:
    - `pub const WORKSPACE_CHANGED_EVENT: &str = "markboard://workspace-changed";`
    - `pub const WATCHER_ERROR_EVENT: &str = "markboard://watcher-error";`
  - Tests unitarios en `models.rs`: `WorkspaceChangedPayload` serializa como `{ "kind": "incremental"|"rescan", "affectedProjects": [...] }` y `WatcherErrorPayload` como `{ "message": "..." }`.
- **DTOs TypeScript** (`src/app/core/models/markboard.models.ts`), espejo exacto:
  - `export type WorkspaceChangeKind = 'incremental' | 'rescan';`
  - `export interface WorkspaceChangedPayload { kind: WorkspaceChangeKind; affectedProjects: string[]; }`
  - `export interface WatcherErrorPayload { message: string; }`
  - `export const WORKSPACE_CHANGED_EVENT = 'markboard://workspace-changed' as const;`
  - `export const WATCHER_ERROR_EVENT = 'markboard://watcher-error' as const;`
- No modificar comandos IPC, `AppState` ni `capabilities/default.json` (`core:event:default` ya está concedido).

## Verificación
- `cargo check` y `cargo test` (en `src-tauri/`) pasan; los tests de serialización de los nuevos DTOs están en verde.
- `npm run build` compila sin errores TypeScript.
