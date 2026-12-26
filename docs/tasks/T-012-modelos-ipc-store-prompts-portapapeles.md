---
id: T-012
titulo: Modelos TS, servicio IPC y store de prompts + integración del portapapeles
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 3
---
## Objetivo
Ampliar la capa base del frontend Angular 22 con los DTOs de Fase 3 (`TemplateSummary`, `RenderPromptInput`), los métodos IPC `list_templates`/`render_prompt`, un store reactivo de prompts con Signals, y la integración del plugin de portapapeles (`tauri-plugin-clipboard-manager`) para el botón de copiar.

## Archivos que puede tocar
- `package.json` (dependencia `@tauri-apps/plugin-clipboard-manager`)
- `src-tauri/Cargo.toml` (crate `tauri-plugin-clipboard-manager`)
- `src-tauri/src/lib.rs` (solo registro `.plugin(...)`)
- `src-tauri/capabilities/default.json` (permiso de portapapeles)
- `src/app/core/models/markboard.models.ts`
- `src/app/core/ipc/markboard-ipc.service.ts`
- `src/app/core/ipc/markboard-ipc.service.spec.ts`
- `src/app/core/state/prompts.store.ts` (nuevo)
- `src/app/core/state/prompts.store.spec.ts` (nuevo)

## Requisitos técnicos
- **Portapapeles** (según `docs/architecture.md` §1 y §3.1):
  - `package.json`: añadir `"@tauri-apps/plugin-clipboard-manager": "^2.3.0"`.
  - `src-tauri/Cargo.toml`: añadir `tauri-plugin-clipboard-manager = "2"` en `[dependencies]`.
  - `src-tauri/src/lib.rs`: registrar `.plugin(tauri_plugin_clipboard_manager::init())`.
  - `src-tauri/capabilities/default.json`: añadir `"clipboard-manager:allow-write-text"` a `permissions` (manteniendo `core:default`, `core:event:default`, `dialog:allow-open`).
- `markboard.models.ts`: añadir las interfaces espejo de los DTOs Rust de `T-011`:
  - `interface TemplateSummary { id: string; fileName: string; variables: string[]; }`
  - `interface RenderPromptInput { projectId: string; taskId: string; templateId: string; values: Record<string, string>; }`
  - `const RESERVED_PROMPT_VARS: readonly string[] = ['proyecto', 'id', 'titulo', 'ruta'];` (exportada).
- `markboard-ipc.service.ts`:
  - `listTemplates(): Promise<TemplateSummary[]>` → `invoke('list_templates')`.
  - `renderPrompt(input: RenderPromptInput): Promise<string>` → `invoke('render_prompt', { input })`.
  - `copyToClipboard(text: string): Promise<void>` → `writeText(text)` de `@tauri-apps/plugin-clipboard-manager`.
- `prompts.store.ts` (`providedIn: 'root'`, Signals):
  - Signals: `templates`, `selectedTemplateId`, `selectedTaskId`, `values: Record<string, string>`, `rendered: string | null`, `loading`, `rendering`, `error`, `copied`.
  - Computed: `selectedTemplate`, `manualVariables` (= `selectedTemplate.variables` filtrando `RESERVED_PROMPT_VARS`, conservando orden), `canCopy` (= plantilla y tarea seleccionadas, `manualVariables` todas con valor no vacío tras trim, y no `rendering`).
  - Acciones: `loadTemplates()`, `selectTemplate(id)` (resetea `values` y `rendered`), `selectTask(taskId)` (limpia `rendered`), `setValue(name, value)` (limpia `rendered`), `renderPreview(projectId, taskId)`, `copy(projectId, taskId)`.
  - `renderPreview`: construye `RenderPromptInput` con `values` solo para `manualVariables`, llama `ipc.renderPrompt`, escribe `rendered`; ante `AppError` (en especial `INVALID_INPUT` y `NOT_FOUND`) rellena `error` con `message` y no pisa `rendered`.
  - `copy`: asegura un `rendered` fresco (si `rendered` es `null`, llama `renderPreview` primero), luego `ipc.copyToClipboard(rendered)` y activa `copied` con reseteo transitorio.
  - Ninguna lógica de archivos, YAML ni hash en Angular: el render vive en Rust (Regla 8).
- Tests Vitest (mockeando `MarkboardIpcService`): `listTemplates` carga y selecciona la primera plantilla; `manualVariables` excluye las 4 reservadas en orden; `renderPreview` rellena `rendered` y captura `INVALID_INPUT`; `copy` llama a `copyToClipboard` con el `rendered`; `canCopy` falso con variable vacía.

## Verificación
- `cargo check` (en `src-tauri/`) pasa con el plugin registrado.
- `npm test` aprueba `prompts.store.spec.ts`, `markboard-ipc.service.spec.ts` y los specs previos.
- `npm run build` compila sin errores de TypeScript (resuelve `@tauri-apps/plugin-clipboard-manager`).
