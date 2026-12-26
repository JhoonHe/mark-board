# Arquitectura — MarkBoard

Documento de arquitectura y contratos para **MarkBoard** (gestor local de proyectos, tareas en Markdown y prompts parametrizados para agentes). Fuente funcional: [SPEC-gestor.md](../SPEC-gestor.md).

---

## 0. Revisión del SPEC: riesgos, contradicciones y decisiones previas al contrato

Antes de fijar los contratos, se auditaron los requisitos de `SPEC-gestor.md` y el entorno local. Estos son los hallazgos y la decisión adoptada para cada uno:

| # | Hallazgo en SPEC / entorno | Riesgo o razón | Decisión / alternativa fijada |
|---|---|---|---|
| 1 | **Nombre del archivo SPEC**: el encargo cita `SPEC-MarkBoard.md`, pero en disco existe `SPEC-gestor.md`. | Referencias rotas si se asume un nombre inexistente. | No renombrar ni modificar `SPEC-gestor.md`; referenciarlo por su nombre real en la documentación. |
| 2 | **Convención `docs/tasks/` vs `<proyecto>/tasks/`**: §0 pide `docs/tasks/` para las tareas de MarkBoard, mientras §3 define `<proyecto>/tasks/` para los proyectos gestionados. | Ambigüedad sobre qué carpeta escanea la app. | Respetar ambas: `docs/tasks/` almacena exclusivamente las tareas de desarrollo interno de MarkBoard; al escanear cualquier proyecto gestionado, la app lee **siempre** `<proyecto>/tasks/`. |
| 3 | **Esquema ausente de `project.md`**: §3 identifica proyectos por la presencia de `project.md`, pero no especifica sus campos ni cómo se obtiene `{{proyecto}}`. | Implementación inconsistente y fallos con `project.md` en texto libre. | Frontmatter opcional (`nombre`, `descripcion`, `creado`). Si falta frontmatter o `nombre`, usar el nombre de la subcarpeta (`dirName`). Si existe bloque `---` con YAML inválido, reportar `projectFileError` sin borrar ni modificar el archivo. |
| 4 | **Escritura atómica en Windows (Regla 3)**: `fs::rename` falla entre volúmenes distintos (`%TEMP%` en `C:` vs proyecto en `D:`) y sufre bloqueos transitorios (`PermissionDenied` / sharing violation) por antivirus o indexador. | Pérdida de cambios o fallos intermitentes al guardar en Windows. | Crear el archivo temporal en **el mismo directorio destino** con `tempfile::NamedTempFile::new_in(parent_dir)`, ejecutar `sync_all()` y `persist(dest)` con reintento acotado (máx. 3 intentos, backoff 25/50/100 ms solo ante errores de acceso/sharing en Windows). Filtrar `.tmp` en `notify`. |
| 5 | **Límites de edición quirúrgica YAML (Regla 7)**: una expresión regular simple corrompe valores con `#` dentro de comillas (`titulo: "Fix #123" # nota`) o escalares multilínea (`|` / `>`). | Corrupción silenciosa del YAML al editar. | Limitar los campos gestionados por MarkBoard a escalares top-level de una sola línea. Usar un escáner línea-a-línea consciente de comillas (`'...'` y `"..."`) para separar comentarios inline, formatear escalares de forma segura y **re-parsear el frontmatter resultante con `serde-saphyr` antes de escribir a disco**. Si un campo editable es multilínea o inválido tras el parche, abortar con `UNSUPPORTED_YAML_FORMAT`. |
| 6 | **Condición de carrera en eco de escritura (Regla 9)**: registrar el hash *después* del `rename` permite que `notify` entregue el evento antes de actualizar el registro. Además, Windows emite eventos para el `.tmp` y puede devolver `Rescan`. | Falsos avisos de modificación externa tras guardar desde la app. | Calcular `new_hash` y registrarlo en `SelfWriteCache` (`HashMap<PathBuf, (String, Instant)>`, TTL 5 s) **antes** de `persist(dest)` (eliminando la entrada si `persist` falla). Ignorar `.tmp`/no-`.md` y manejar `DebouncedEventBatch::Rescan` con reescaneo completo. |
| 7 | **Orden intra-columna en Kanban (Fase 2)**: el frontmatter no incluye campo `orden`. | Reordenar dentro de una columna no podría persistirse sin inventar un campo no previsto en el SPEC. | Desactivar reordenamiento persistente dentro de la misma columna (`cdkDropListSortingDisabled`). Orden determinista por `prioridad` (`alta` > `media` > `baja`) y luego `id` ascendente. El drag-and-drop mueve tarjetas entre columnas cambiando solo `estado`. |
| 8 | **Configuración (pieza innecesaria)**: usar `tauri-plugin-store` añade crate, paquete npm y permisos extra para solo dos campos (`rootDir` y preferencias de UI). | Superficie innecesaria y rompe la simplicidad del MVP. | Sustituir por `config.json` en `app.path().app_config_dir()` leído/escrito desde Rust con `serde_json` + escritura atómica. Toda la lógica de archivos queda centralizada en Rust. |
| 9 | **Normalización de `{{ruta}}` y estabilidad de nombres**: Windows usa `\`, y renombrar archivos al editar `titulo` rompe referencias en prompts. | Prompts con rutas inválidas o enlaces muertos. | `{{ruta}}` se normaliza siempre con `/` relativo a la raíz del proyecto (ej. `tasks/T-001-titulo-corto.md`). Al editar `titulo`, **no renombrar** el archivo (Regla 6). No se implementa borrado de archivos en el MVP. |
| 10 | **Prerrequisito de entorno local**: en este equipo existen `node v24.15.0` y `npm 11.12.1`, pero **no** `rustc` ni `cargo`. | La Fase 1 no podrá compilar ni ejecutar pruebas hasta instalar el toolchain Rust. | Instalar Rust `>= 1.91.0` vía `rustup` (con MSVC Build Tools y WebView2 en Windows) antes de ejecutar `T-001`. |

---

## 1. Stack y versiones verificadas

| Capa | Paquete / crate | Versión fijada | Fase | Notas de API oficial |
|---|---|---|---|---|
| Runtime Rust | `rustc` / `cargo` | `>= 1.91.0` | 1 | MSRV exigido por `notify` v9. |
| Desktop core | `tauri` (crate) | `"2"` (`2.13.x`) | 1 | Trait `tauri::Emitter` (`app.emit(...)`); configuración de permisos en `src-tauri/capabilities/`. |
| Desktop JS | `@tauri-apps/api` | `"^2.13.0"` | 1 | `invoke` desde `@tauri-apps/api/core`, `listen` desde `@tauri-apps/api/event`. |
| Desktop CLI | `@tauri-apps/cli` | `"^2.13.0"` | 1 | Scripts `tauri dev` / `tauri build`. |
| Plugin diálogo | `tauri-plugin-dialog` / `@tauri-apps/plugin-dialog` | `"2"` (`2.9.x`) | 1 | Selector nativo de carpeta raíz; permiso `dialog:allow-open`. |
| Plugin portapapeles | `tauri-plugin-clipboard-manager` / `@tauri-apps/plugin-clipboard-manager` | `"2"` (`2.3.x`) | 3 | Solo se añade en Fase 3; permiso `clipboard-manager:allow-write-text`. |
| YAML (solo lectura) | `serde-saphyr` | `"3"` (`3.1.x`) | 1 | Mantenido (`bourumir-wyngs/serde-saphyr`), `#![deny(unsafe_code)]`, panic-free, rechaza claves duplicadas por defecto. API: `serde_saphyr::from_str`. **Nunca usar `serde_yaml`**. |
| Hash | `sha2` | `"0.11"` | 1 | SHA-256 sobre bytes crudos exactos. |
| Escritura atómica | `tempfile` | `"3"` (`3.27.x`) | 1 | `NamedTempFile::new_in(parent_dir)` + `sync_all()` + `persist(dest)`. |
| Serialización / errores | `serde`, `serde_json`, `thiserror` | `"1"`, `"1"`, `"2"` | 1 | DTOs IPC (`rename_all = "camelCase"`) y `AppError` tipado. |
| Watcher | `notify` | `"9"` (`9.0.x`) | 4 | `EventKindMask::CORE` por defecto; watches compartidos en Windows. |
| Debouncer | `notify-debouncer-mini` | `"0.8"` (`0.8.0`) | 4 | `new_debouncer(timeout, handler)`; entrega `DebouncedEventBatch::Events(Vec<DebouncedEvent>)` o `DebouncedEventBatch::Rescan`. |
| Frontend | `@angular/core` (y familia) | `"^22"` | 1 | Zoneless por defecto, standalone, `ChangeDetectionStrategy.OnPush`, Signals, test runner `Vitest`. |
| Drag & drop | `@angular/cdk` | `"^22"` | 1 | `CdkDropListGroup`, `CdkDropList`, `CdkDrag`, `CdkDragDrop` desde `@angular/cdk/drag-drop`. |
| Estilos | `tailwindcss`, `@tailwindcss/postcss`, `postcss` | `"^4"` | 1 | CSS-first con `.postcssrc.json` y `@import "tailwindcss";` en `src/styles.css` (sin `tailwind.config.js`). |

---

## 2. Estructura de carpetas

```text
MarkBoard/
├── AGENTS.md                        # Reglas operativas compactas para OpenCode
├── SPEC-gestor.md                   # Especificación original (no modificar)
├── package.json                     # [Fase 1] Scripts start, build, test, tauri
├── angular.json                     # [Fase 1] Output browser -> dist/markboard/browser
├── tsconfig.json                    # [Fase 1]
├── .postcssrc.json                  # [Fase 1] Plugin @tailwindcss/postcss
├── docs/
│   ├── architecture.md              # Este documento
│   ├── formato.md                   # Esquema normativo YAML, EOL/BOM y plantillas
│   └── tasks/                       # Tareas internas de desarrollo (T-001..T-010)
├── src/                             # Frontend Angular 22
│   ├── index.html                   # [Fase 1]
│   ├── main.ts                      # [Fase 1] Bootstrap zoneless
│   ├── styles.css                   # [Fase 1] @import "tailwindcss";
│   └── app/
│       ├── app.component.ts         # [Fase 2] Shell principal (header + sidebar + main)
│       ├── app.config.ts            # [Fase 1] Providers mínimos
│       ├── core/
│       │   ├── models/
│       │   │   └── markboard.models.ts       # [Fase 2] Espejo exacto de DTOs Rust
│       │   ├── ipc/
│       │   │   └── markboard-ipc.service.ts  # [Fase 2] Wrapper tipado de invoke + dialog
│       │   └── state/
│       │       └── workspace.store.ts        # [Fase 2] Estado global con Signals
│       └── features/
│           ├── projects/
│           │   └── project-list.component.ts # [Fase 2] Lista de proyectos y conteos
│           ├── board/
│           │   ├── kanban-board.component.ts # [Fase 2] 4 columnas + CDK drag-drop + errores
│           │   └── task-card.component.ts    # [Fase 2] Tarjeta de tarea
│           ├── task-modal/
│           │   └── task-modal.component.ts   # [Fase 2] Crear, editar, conflicto y visor raw
│           └── prompts/                      # [Fase 3] Reservado (plantillas, formulario, preview)
└── src-tauri/                       # Backend Rust + Tauri v2
    ├── Cargo.toml                   # [Fase 1] Dependencias fijadas
    ├── build.rs                     # [Fase 1] tauri_build::build()
    ├── tauri.conf.json              # [Fase 1] devUrl, frontendDist, beforeDev/Build
    ├── capabilities/
    │   └── default.json             # [Fase 1] Permisos mínimos por ventana
    ├── src/
    │   ├── main.rs                  # [Fase 1] Entry point
    │   ├── lib.rs                   # [Fase 1] Builder Tauri, AppState, invoke_handler
    │   ├── error.rs                 # [Fase 1] AppError + serialización IPC
    │   ├── models.rs                # [Fase 1] DTOs y enums de dominio
    │   ├── fs_utils.rs              # [Fase 1] SHA-256, BOM/EOL, partición ---, slug, write atómico
    │   ├── frontmatter.rs           # [Fase 1] Parseo/validación con serde-saphyr
    │   ├── scanner.rs               # [Fase 1] Escaneo workspace, índice en memoria, duplicados
    │   ├── surgical_edit.rs         # [Fase 1] Parche línea-a-línea + creación de tareas
    │   ├── config.rs                # [Fase 1] config.json atómico en app_config_dir
    │   ├── commands.rs              # [Fase 1] Comandos IPC (#[tauri::command])
    │   └── watcher.rs               # [Fase 4] Reservado (notify v9 + debouncer v0.8 + eco)
    └── tests/
        └── core_rules.rs            # [Fase 1] Pruebas de integración Reglas 2, 3, 5, 6, 7 y 10
```

> Nota: `src-tauri/src/watcher.rs` y `src/app/features/prompts/` se crean únicamente al iniciar las Fases 4 y 3 respectivamente.

---

## 3. Contratos Rust <-> Angular

### 3.1 Configuración Tauri v2 y capacidades

`src-tauri/tauri.conf.json` (sección `build`):

```json
{
  "build": {
    "devUrl": "http://localhost:4200",
    "frontendDist": "../dist/markboard/browser",
    "beforeDevCommand": "npm run start",
    "beforeBuildCommand": "npm run build"
  }
}
```

`src-tauri/capabilities/default.json` (Fases 1–2; en Fase 3 se añade `"clipboard-manager:allow-write-text"`):

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Capacidades mínimas para la ventana principal de MarkBoard",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:event:default",
    "dialog:allow-open"
  ]
}
```

### 3.2 DTOs compartidos

Todos los structs Rust usan `#[serde(rename_all = "camelCase")]`.

```ts
export type TaskStatus = 'pendiente' | 'en_curso' | 'en_revision' | 'hecha';
export type TaskPriority = 'baja' | 'media' | 'alta';
export type EolStyle = 'lf' | 'crlf';
export type ThemePreference = 'system' | 'light' | 'dark';

export interface UiPrefs {
  selectedProjectId: string | null;
  theme: ThemePreference;
}

export interface AppConfig {
  rootDir: string | null;
  uiPrefs: UiPrefs;
}

export interface TaskCounts {
  pendiente: number;
  enCurso: number;
  enRevision: number;
  hecha: number;
}

export interface ProjectSummary {
  id: string;                 // igual a dirName (único dentro de rootDir)
  nombre: string;             // de project.md o fallback a dirName
  descripcion: string | null;
  dirName: string;
  taskCounts: TaskCounts;
  errorCount: number;         // cantidad de TaskErrorItem + 1 si projectFileError != null
  projectFileError: string | null;
}

export interface TaskItem {
  id: string;
  titulo: string;
  estado: TaskStatus;
  prioridad: TaskPriority;
  creada: string | null;
  ruta: string;               // relativa al proyecto, siempre con '/' (ej. tasks/T-001-demo.md)
  fileName: string;
  hash: string;               // SHA-256 hex minúsculas sobre bytes crudos
  body: string;               // cuerpo sin el bloque frontmatter
  hasBom: boolean;
  eol: EolStyle;
}

export interface TaskErrorItem {
  ruta: string;
  fileName: string;
  hash: string;
  code: 'INVALID_FRONTMATTER' | 'DUPLICATE_TASK_ID';
  message: string;
  duplicateId?: string;
}

export interface ProjectTasksResult {
  project: ProjectSummary;
  tasks: TaskItem[];
  errors: TaskErrorItem[];
}

export interface CreateTaskInput {
  projectId: string;
  titulo: string;
  estado?: TaskStatus;        // default: 'pendiente'
  prioridad?: TaskPriority;   // default: 'media'
  body?: string;              // default: plantilla de 3 secciones (docs/formato.md §4.4)
}

export interface UpdateTaskStatusInput {
  projectId: string;
  taskId: string;
  expectedHash: string;
  estado: TaskStatus;
}

export interface UpdateTaskInput {
  projectId: string;
  taskId: string;
  expectedHash: string;
  titulo?: string;
  estado?: TaskStatus;
  prioridad?: TaskPriority;
  body?: string;
}
```

### 3.3 Comandos IPC (`#[tauri::command]`)

Todos los comandos devuelven `Result<T, AppError>`.

| Comando | Parámetros (JS camelCase / Rust snake_case) | Retorno | Fase | Comportamiento |
|---|---|---|---|---|
| `get_app_config` | — | `AppConfig` | 1 | Lee `config.json` o devuelve defaults `{ rootDir: null, uiPrefs: { selectedProjectId: null, theme: "system" } }`. |
| `set_root_dir` | `{ path: string }` | `AppConfig` | 1 | Valida que la carpeta exista y sea directorio, guarda `config.json` atómicamente y reescanea el workspace. |
| `update_ui_prefs` | `{ prefs: UiPrefs }` | `AppConfig` | 1 | Actualiza y persiste `uiPrefs` sin alterar `rootDir`. |
| `scan_workspace` | — | `ProjectSummary[]` | 1 | Reconstruye completamente el índice en memoria desde disco. |
| `list_projects` | — | `ProjectSummary[]` | 1 | Devuelve los proyectos desde el índice en memoria (o `[]` si `rootDir` es `null`). |
| `get_project_tasks` | `{ projectId: string }` | `ProjectTasksResult` | 1 | Devuelve resumen, tareas válidas ordenadas y lista de errores del proyecto. |
| `create_task` | `{ input: CreateTaskInput }` | `TaskItem` | 1 | Calcula siguiente `T-NNN`, genera filename `T-NNN-slug.md`, escribe atómicamente (LF sin BOM), registra en `SelfWriteCache` e índice. |
| `update_task_status` | `{ input: UpdateTaskStatusInput }` | `TaskItem` | 1 | Edición quirúrgica solo de la línea `estado`, validando `expectedHash`. |
| `update_task` | `{ input: UpdateTaskInput }` | `TaskItem` | 1 | Edición quirúrgica solo de los campos presentes en `input` (y/o `body`), validando `expectedHash`. |
| `read_task_raw` | `{ projectId: string, ruta: string }` | `string` | 1 | Lee el contenido UTF-8 crudo (para visor de solo lectura en archivos con error). Valida que `ruta` permanezca dentro del proyecto (sin path traversal). |
| `list_templates` | — | `TemplateSummary[]` | 3 | *Reservado*: lista `_plantillas/*.md` y sus variables detectadas. |
| `render_prompt` | `{ input: RenderPromptInput }` | `string` | 3 | *Reservado*: resuelve variables automáticas desde índice en memoria (Regla 8) + valores de usuario. |

> Nota de seguridad IPC: `read_task_raw` y toda resolución de `projectId` / `ruta` debe validar que no contenga `..` ni rutas absolutas y que la ruta resuelta quede bajo `<rootDir>/<projectId>/`.

### 3.4 Eventos Tauri (reservados para Fase 4)

Emisión desde Rust con `tauri::Emitter` (`app.emit(...)`) y suscripción en Angular con `listen` de `@tauri-apps/api/event`:

| Evento | Payload | Cuándo se emite |
|---|---|---|
| `markboard://workspace-changed` | `{ kind: 'incremental' \| 'rescan', affectedProjects: string[] }` | Tras aplicar cambios externos reales (ya filtrados por `SelfWriteCache`) y actualizar el índice en memoria. |
| `markboard://watcher-error` | `{ message: string }` | Ante errores del watcher no recuperables. |

---

## 4. Manejo de errores

Todos los comandos IPC retornan errores serializados con la misma forma:

```json
{
  "code": "CONFLICT",
  "message": "El archivo fue modificado externamente antes de guardar.",
  "details": {
    "path": "tasks/T-001-ejemplo.md",
    "expectedHash": "a1b2...",
    "currentHash": "c3d4..."
  }
}
```

Implementación Rust: `AppError` (con `thiserror::Error`) y `impl serde::Serialize for AppError` que emite `{ code, message, details }`.

| Código | `details` | Origen | Acción obligatoria en Angular |
|---|---|---|---|
| `NOT_FOUND` | `{ target }` | Proyecto o tarea inexistente en el índice/disco. | Mostrar aviso y ofrecer reescaneo del proyecto. |
| `CONFLICT` | `{ path, expectedHash, currentHash }` | El SHA-256 en disco difiere de `expectedHash` (Regla 2). | Revertir movimiento optimista (en Kanban) o mantener borrador (en modal) y mostrar banner con acción **Recargar desde disco**. |
| `INVALID_FRONTMATTER` | `{ path, reason }` | YAML inválido, delimitador faltante o campo obligatorio incorrecto (Regla 5). | Mostrar tarjeta de error no editable en panel separado; permitir abrir visor de solo lectura (`read_task_raw`). |
| `DUPLICATE_TASK_ID` | `{ id, paths }` | Dos o más archivos comparten el mismo `id` en el proyecto (Regla 6). | Marcar **todos** los archivos en colisión como error no editable; bloquear edición hasta que el usuario lo resuelva en disco. |
| `UNSUPPORTED_YAML_FORMAT` | `{ path, field, reason }` | El campo a editar es multilínea (`|`/`>`), estructura anidada o la validación post-parche falla (Regla 7). | Abortar sin modificar archivo; mostrar toast/alerta con el motivo y sugerir editar manualmente. |
| `INVALID_INPUT` | `{ field, reason }` | Validación de entrada (título vacío, salto de línea en título, ruta inválida, etc.). | Mostrar error de validación en el formulario sin cerrar el modal. |
| `IO_ERROR` | `{ path, reason }` | Fallo de lectura, permisos o `persist` tras reintentos. | Mostrar notificación no bloqueante con detalle del archivo y motivo. |
| `CONFIG_ERROR` | `{ reason }` | Fallo al leer/escribir `config.json` o `rootDir` inválido. | Mostrar aviso en header/estado vacío y permitir reelegir carpeta. |

---

## 5. Estrategia de edición quirúrgica sin reserializar YAML

Cubre las **Reglas 2, 3, 7 y 10**. Implementada en `src-tauri/src/surgical_edit.rs` + `src-tauri/src/fs_utils.rs`.

### 5.1 Flujo paso a paso

1. **Lectura cruda y verificación optimista (Regla 2 y 10)**:
   - Leer el archivo en `Vec<u8>` y calcular `current_hash = sha256_hex(&bytes)`.
   - Si `current_hash != expected_hash` → retornar `Err(AppError::Conflict { ... })` sin tocar nada.
2. **Separación de BOM, EOL y bloques (sin normalizar bytes)**:
   - Detectar y separar prefijo BOM UTF-8 (`0xEF 0xBB 0xBF`).
   - Validar UTF-8; detectar EOL dominante (`\r\n` si la primera línea termina en `\r\n`, en caso contrario `\n`).
   - Dividir exactamente en 4 slices de texto preservando los saltos de línea originales de cada línea:
     - `open_delim` (ej. `"---\r\n"` o `"---\n"`).
     - `frontmatter_lines`: líneas entre apertura y cierre (con su propio EOL intacto).
     - `close_delim` (ej. `"---\r\n"`, `"---\n"` o `"---"`).
     - `body` (exactamente como estaba; **no** se toca si el cambio no incluye `body`).
3. **Validación previa con `serde-saphyr`**:
   - Parsear `frontmatter_lines` concatenadas con `serde_saphyr::from_str` (que rechaza claves duplicadas por defecto). Si falla → `INVALID_FRONTMATTER` sin escribir.
4. **Parche línea-a-línea por cada campo solicitado** (en orden fijo; nunca reordenar claves existentes):
   - Recorrer `frontmatter_lines` rastreando líneas top-level (sin sangría inicial; ignorar líneas vacías, comentarios `#...` y líneas indentadas/bloques anidados).
   - Para una línea top-level `<key><spaces>:<rest><line_eol>`:
     - Si `<key>` coincide con un campo a actualizar:
       - Verificar si `<rest>` (sin comentario inline) inicia un escalar multilínea (`|`, `>`, `|-`, `>+`, etc.) o un valor vacío seguido de líneas indentadas (mapa/lista). En ese caso → `UNSUPPORTED_YAML_FORMAT`.
       - Separar `<rest>` mediante un **escáner consciente de comillas** (`'...'` con escape `''`, y `"..."` con escape `\"` / `\\`):
         - Encontrar el primer `#` fuera de comillas que esté precedido por espacio/tab (o esté al inicio del valor).
         - Preservar exactamente `leading_ws` (espacios tras `:`), `comment_ws` (espacios antes de `#`), `comment` (`#...`) y `line_eol` (`\r\n` o `\n`).
       - Formatear el nuevo valor escalar de una línea:
         - Para enums (`estado`, `prioridad`): literal plano (`en_revision`, `alta`).
         - Para `titulo`: si contiene `: `, ` #`, comillas, saltos de línea (rechazados antes como `INVALID_INPUT`), o inicia con caracteres especiales YAML (`-`, `?`, `[`, `]`, `{`, `}`, `,`, `&`, `*`, `!`, `|`, `>`, `'`, `"`, `%`, `@`, `` ` ``, `#`) o espacios extremos, o coincide con `true`/`false`/`null`/`~` o un número puro → envolver en comillas dobles YAML escapando `\` y `"`. En caso contrario, escribir plano.
       - Reconstruir la línea: `<key>:<leading_ws><formatted_value><comment_ws><comment><line_eol>`.
   - Si un campo opcional solicitado (`prioridad`, `creada`) no existía en el frontmatter:
     - Insertar `<key>: <formatted_value><dominant_eol>` justo antes de `close_delim` (asegurando que la última línea de `frontmatter_lines` termine en EOL).
5. **Reemplazo opcional de `body`**:
   - Solo si `input.body` es `Some(new_body)`. Si se proporciona, normalizar los saltos de línea de `new_body` al `dominant_eol` del archivo para no mezclar CRLF/LF dentro del mismo archivo.
6. **Validación post-parche obligatoria con `serde-saphyr`**:
   - Re-parsear el nuevo frontmatter completo con `serde-saphyr::from_str`.
   - Confirmar que el resultado es válido y que los campos modificados coinciden con los valores pedidos. Si falla → abortar con `UNSUPPORTED_YAML_FORMAT` (el archivo en disco permanece intacto).
7. **Escritura atómica y caché de eco (Reglas 3 y 9)**:
   - Reensamblar bytes: `[bom?] + open_delim + patched_frontmatter + close_delim + body`.
   - Calcular `new_hash = sha256_hex(&new_bytes)`.
   - Registrar `(canonical_path, new_hash, Instant::now())` en `SelfWriteCache` **antes** del `persist`.
   - Escribir en `NamedTempFile::new_in(parent_dir)`, llamar `sync_all()` y `persist(dest)` (reintentando hasta 3 veces ante errores transitorios de acceso/sharing en Windows).
   - Si `persist` falla, eliminar la entrada recién añadida en `SelfWriteCache` y devolver `IO_ERROR`.
   - Actualizar el índice en memoria con el nuevo `TaskItem` y `new_hash`.

### 5.2 Casos borde garantizados por diseño

- `titulo: "Fix #123: error" # nota personal` → conserva `# nota personal` y no trunca en `#123`.
- Campos desconocidos (`estimacion: 3h`, `tags: [ui, bug]`, bloques anidados) → se copian byte a byte sin tocar.
- Solo cambiar `estado` en un archivo con cuerpo CRLF y BOM UTF-8 → únicamente cambia la parte de valor de la línea `estado`; cuerpo, BOM, comentarios y EOL quedan idénticos byte a byte.
- Cambiar solo `body` → `frontmatter_lines` no se toca en absoluto.
- Claves duplicadas en el archivo origen → rechazadas por `serde-saphyr` antes de intentar editar.

---

## 6. Vigilancia de archivos y eco de escritura (Fase 4)

Cubre las **Reglas 4, 8 y 9**. Diseño para `src-tauri/src/watcher.rs`.

### 6.1 Arquitectura del watcher

- Instancia única en `AppState` creada con `notify_debouncer_mini::new_debouncer(Duration::from_millis(250), handler)`.
- Vigila `rootDir` con `RecursiveMode::Recursive`.
- Cuando el usuario cambia `rootDir`, se suelta el `Debouncer` anterior y se crea uno nuevo para la nueva ruta.
- El callback **nunca** pausa ni desregistra el watcher durante guardados internos.

### 6.2 Filtros y manejo de lotes (`notify-debouncer-mini` v0.8)

- `Ok(DebouncedEventBatch::Rescan)`:
  - Se recibe sin esperar el debounce si el SO perdió eventos.
  - Ejecuta `scan_workspace()` completo, actualiza el índice y emite `markboard://workspace-changed` con `{ kind: "rescan", affectedProjects }`.
- `Ok(DebouncedEventBatch::Events(events))`:
  - Filtrar y deduplicar rutas ignorando:
    - Archivos temporales (`.tmp`, `.~*`, o prefijo `.tmp` de `tempfile`).
    - Carpetas de ruido (`.git`, `node_modules`, `target`, `dist`).
    - Cualquier archivo que no sea `.md`.
  - Clasificar cada ruta relevante en: `_plantillas/*.md`, `<proyecto>/project.md`, o `<proyecto>/tasks/*.md`.

### 6.3 Supresión de eco por hash (`SelfWriteCache`)

Antes de procesar una modificación de `<ruta>.md`:

1. Purgar entradas expiradas en `SelfWriteCache` (`TTL = 5 s`).
2. Si el archivo existe en disco:
   - Leer bytes y calcular `disk_hash = sha256_hex(&bytes)`.
   - **Check 1 (eco reciente)**: si `SelfWriteCache[canonical_path]` existe y su `hash == disk_hash`, ignorar el evento (consumir/mantener dentro del TTL para absorber ráfagas del mismo guardado).
   - **Check 2 (sin cambios reales)**: si el hash ya indexado en memoria para esa ruta coincide con `disk_hash`, ignorar el evento.
   - Si difiere → re-parsear ese archivo/proyecto, actualizar el índice en memoria (manteniendo `{{ruta}}` siempre al día, Regla 8) y marcar el proyecto como afectado.
3. Si el archivo ya no existe en disco (borrado o renombrado externamente):
   - Re-escanear el proyecto afectado (esto también limpia o actualiza `DUPLICATE_TASK_ID` y `{{ruta}}`).
4. Solo si al menos un proyecto cambió realmente, emitir `markboard://workspace-changed` con `{ kind: "incremental", affectedProjects }`.
