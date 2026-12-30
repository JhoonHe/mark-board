//! Espejo exacto de los DTOs Rust y del contrato de errores IPC
//! (docs/architecture.md §3.2 y §4). Todos los structs Rust se serializan con
//! `camelCase`; los enums se serializan con sus literales `snake_case`.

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
  /** Igual a `dirName` (único dentro de `rootDir`). */
  id: string;
  /** De `project.md` o fallback a `dirName`. */
  nombre: string;
  descripcion: string | null;
  /** Fecha `YYYY-MM-DD` declarada en `project.md`, si existe. */
  creado: string | null;
  dirName: string;
  /** SHA-256 de los bytes crudos de `project.md` (edición optimista). */
  projectMdHash: string;
  taskCounts: TaskCounts;
  /** Cantidad de `TaskErrorItem` + 1 si `projectFileError` no es `null`. */
  errorCount: number;
  projectFileError: string | null;
}

export interface TaskComment {
  /** Marca de tiempo `YYYY-MM-DD HH:mm` de creación del comentario. */
  timestamp: string;
  /** Texto del comentario (una sola línea). */
  text: string;
}

export interface TaskItem {
  id: string;
  titulo: string;
  estado: TaskStatus;
  prioridad: TaskPriority;
  creada: string | null;
  /** Ruta relativa al proyecto, siempre con `/` (ej. `tasks/T-001-demo.md`). */
  ruta: string;
  fileName: string;
  /** SHA-256 hex en minúsculas sobre los bytes crudos del archivo. */
  hash: string;
  /** Cuerpo sin el bloque de frontmatter. */
  body: string;
  /** Comentarios rápidos extraídos de la sección `## Comentarios` (en orden). */
  comentarios: TaskComment[];
  hasBom: boolean;
  eol: EolStyle;
}

export interface TaskErrorItem {
  ruta: string;
  fileName: string;
  hash: string;
  /** Uno de `INVALID_FRONTMATTER` o `DUPLICATE_TASK_ID`. */
  code: 'INVALID_FRONTMATTER' | 'DUPLICATE_TASK_ID';
  message: string;
  duplicateId?: string;
}

export interface ProjectTasksResult {
  project: ProjectSummary;
  tasks: TaskItem[];
  errors: TaskErrorItem[];
}

/** Información de una carpeta antes de crear su `project.md`. */
export interface ProjectDirInfo {
  dirName: string;
  projectMdExists: boolean;
  tasksDirExists: boolean;
  tasksDirs: string[];
}

/** Entrada para crear (o sobrescribir con confirmación) `project.md`. */
export interface CreateProjectMdInput {
  dirPath: string;
  nombre: string;
  descripcion: string | null;
  creado: string | null;
  createTasksDir: boolean;
  overwrite: boolean;
}

/** Resultado de crear `project.md` en una carpeta. */
export interface CreateProjectMdResult {
  dirPath: string;
  dirName: string;
  nombre: string;
  createdTasksDir: boolean;
  overwritten: boolean;
}

/** Entrada para editar solo los metadatos de `project.md`. */
export interface UpdateProjectMdInput {
  projectId: string;
  expectedHash: string;
  nombre: string;
  /** Cadena vacía elimina el campo `descripcion`. */
  descripcion: string;
  /** Cadena vacía elimina el campo `creado`; si no, fecha `YYYY-MM-DD`. */
  creado: string;
}

export interface CreateTaskInput {
  projectId: string;
  titulo: string;
  /** default: `'pendiente'` */
  estado?: TaskStatus;
  /** default: `'media'` */
  prioridad?: TaskPriority;
  /** default: plantilla de 3 secciones (docs/formato.md §4.4) */
  body?: string;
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

export interface AddTaskCommentInput {
  projectId: string;
  taskId: string;
  expectedHash: string;
  /** Texto del comentario (se normaliza a una sola línea en el backend). */
  texto: string;
  /** Marca de tiempo `YYYY-MM-DD HH:mm` (hora local). */
  timestamp: string;
}

export interface RemoveTaskCommentInput {
  projectId: string;
  taskId: string;
  expectedHash: string;
  /** Índice del comentario dentro de `TaskItem.comentarios`. */
  index: number;
}

// --- Plantillas y prompts (Fase 3, docs/formato.md §5) --------------------

/** Resumen de una plantilla de prompt (`_plantillas/*.md`). */
export interface TemplateSummary {
  /** Nombre de archivo sin `.md` (identificador de plantilla). */
  id: string;
  fileName: string;
  /** Variables `{{nombre}}` detectadas, en orden de primera aparición y sin duplicados. */
  variables: string[];
}

/** Entrada para renderizar un prompt resolviendo variables de plantilla. */
export interface RenderPromptInput {
  projectId: string;
  taskId: string;
  templateId: string;
  /** Valores de las variables personalizadas (clave = nombre de variable). */
  values: Record<string, string>;
}

/** Variables automáticas reservadas (docs/formato.md §5.2). */
export const RESERVED_PROMPT_VARS: readonly string[] = ['proyecto', 'id', 'titulo', 'ruta'];

// --- Eventos Tauri de Fase 4 (docs/architecture.md §3.4) -------------------

export type WorkspaceChangeKind = 'incremental' | 'rescan';

export interface WorkspaceChangedPayload {
  kind: WorkspaceChangeKind;
  affectedProjects: string[];
}

export interface WatcherErrorPayload {
  message: string;
}

export const WORKSPACE_CHANGED_EVENT = 'markboard://workspace-changed' as const;
export const WATCHER_ERROR_EVENT = 'markboard://watcher-error' as const;

// --- Errores IPC (docs/architecture.md §4) ---------------------------------

/** Códigos de error estables del contrato IPC. */
export const APP_ERROR_CODES = [
  'NOT_FOUND',
  'CONFLICT',
  'INVALID_FRONTMATTER',
  'DUPLICATE_TASK_ID',
  'UNSUPPORTED_YAML_FORMAT',
  'INVALID_INPUT',
  'IO_ERROR',
  'CONFIG_ERROR',
] as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

/** Forma serializada de todo error devuelto por un comando IPC. */
export interface AppError {
  code: AppErrorCode;
  message: string;
  details: Record<string, unknown> | null;
}
