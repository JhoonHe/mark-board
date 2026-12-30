//! Wrapper tipado de los comandos IPC de MarkBoard (docs/architecture.md §3.3)
//! y del selector nativo de carpetas. Toda llamada delega en `invoke` de
//! `@tauri-apps/api/core`; los errores se normalizan a `AppError`.

import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { open } from '@tauri-apps/plugin-dialog';

import {
  APP_ERROR_CODES,
  WATCHER_ERROR_EVENT,
  WORKSPACE_CHANGED_EVENT,
} from '../models/markboard.models';
import type {
  AddTaskCommentInput,
  AppConfig,
  AppError,
  AppErrorCode,
  CreateProjectMdInput,
  CreateProjectMdResult,
  CreateTaskInput,
  ProjectDirInfo,
  ProjectSummary,
  ProjectTasksResult,
  RemoveTaskCommentInput,
  RenderPromptInput,
  TaskItem,
  TemplateSummary,
  UpdateProjectMdInput,
  UiPrefs,
  UpdateTaskInput,
  UpdateTaskStatusInput,
  WatcherErrorPayload,
  WorkspaceChangedPayload,
} from '../models/markboard.models';

function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && (APP_ERROR_CODES as readonly string[]).includes(value);
}

@Injectable({ providedIn: 'root' })
export class MarkboardIpcService {
  getAppConfig(): Promise<AppConfig> {
    return this.call<AppConfig>('get_app_config');
  }

  setRootDir(path: string): Promise<AppConfig> {
    return this.call<AppConfig>('set_root_dir', { path });
  }

  updateUiPrefs(prefs: UiPrefs): Promise<AppConfig> {
    return this.call<AppConfig>('update_ui_prefs', { prefs });
  }

  scanWorkspace(): Promise<ProjectSummary[]> {
    return this.call<ProjectSummary[]>('scan_workspace');
  }

  listProjects(): Promise<ProjectSummary[]> {
    return this.call<ProjectSummary[]>('list_projects');
  }

  getProjectTasks(projectId: string): Promise<ProjectTasksResult> {
    return this.call<ProjectTasksResult>('get_project_tasks', { projectId });
  }

  /** Inspecciona una carpeta candidata a proyecto sin modificar el disco. */
  inspectProjectDir(path: string): Promise<ProjectDirInfo> {
    return this.call<ProjectDirInfo>('inspect_project_dir', { path });
  }

  /** Crea `project.md` (y opcionalmente `tasks/`) en la carpeta indicada. */
  createProjectMd(input: CreateProjectMdInput): Promise<CreateProjectMdResult> {
    return this.call<CreateProjectMdResult>('create_project_md', { input });
  }

  /** Edita solo `nombre`, `descripcion` y `creado` de `project.md`. */
  updateProjectMd(input: UpdateProjectMdInput): Promise<ProjectSummary> {
    return this.call<ProjectSummary>('update_project_md', { input });
  }

  /** Elimina la carpeta del proyecto en disco y devuelve los proyectos restantes. */
  deleteProjectDir(projectId: string): Promise<ProjectSummary[]> {
    return this.call<ProjectSummary[]>('delete_project_dir', { projectId });
  }

  createTask(input: CreateTaskInput): Promise<TaskItem> {
    return this.call<TaskItem>('create_task', { input });
  }

  updateTaskStatus(input: UpdateTaskStatusInput): Promise<TaskItem> {
    return this.call<TaskItem>('update_task_status', { input });
  }

  updateTask(input: UpdateTaskInput): Promise<TaskItem> {
    return this.call<TaskItem>('update_task', { input });
  }

  addTaskComment(input: AddTaskCommentInput): Promise<TaskItem> {
    return this.call<TaskItem>('add_task_comment', { input });
  }

  removeTaskComment(input: RemoveTaskCommentInput): Promise<TaskItem> {
    return this.call<TaskItem>('remove_task_comment', { input });
  }

  readTaskRaw(projectId: string, ruta: string): Promise<string> {
    return this.call<string>('read_task_raw', { projectId, ruta });
  }

  /** Lista las plantillas de prompts (`_plantillas/*.md`). */
  listTemplates(): Promise<TemplateSummary[]> {
    return this.call<TemplateSummary[]>('list_templates');
  }

  /** Renderiza un prompt resolviendo variables de plantilla. */
  renderPrompt(input: RenderPromptInput): Promise<string> {
    return this.call<string>('render_prompt', { input });
  }

  /** Copia texto al portapapeles del sistema. */
  copyToClipboard(text: string): Promise<void> {
    return writeText(text);
  }

  /** Escucha cambios externos del workspace emitidos por el watcher. */
  onWorkspaceChanged(
    handler: (payload: WorkspaceChangedPayload) => void,
  ): Promise<UnlistenFn> {
    return listen<WorkspaceChangedPayload>(WORKSPACE_CHANGED_EVENT, (event) =>
      handler(event.payload),
    );
  }

  /** Escucha errores no recuperables del watcher. */
  onWatcherError(handler: (payload: WatcherErrorPayload) => void): Promise<UnlistenFn> {
    return listen<WatcherErrorPayload>(WATCHER_ERROR_EVENT, (event) =>
      handler(event.payload),
    );
  }

  /** Abre el selector nativo de carpeta raíz; `null` si el usuario cancela. */
  async pickRootDirectory(): Promise<string | null> {
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === 'string' ? selected : null;
  }

  /**
   * Normaliza cualquier error (rechazo de `invoke`, `Error` o valor primitivo)
   * a la forma `{ code, message, details }` del contrato IPC.
   */
  normalizeAppError(err: unknown): AppError {
    if (typeof err === 'string') {
      return { code: 'IO_ERROR', message: err, details: null };
    }
    if (err instanceof Error) {
      return { code: 'IO_ERROR', message: err.message, details: null };
    }
    if (typeof err === 'object' && err !== null) {
      const candidate = err as Record<string, unknown>;
      const code = isAppErrorCode(candidate['code']) ? candidate['code'] : 'IO_ERROR';
      const message =
        typeof candidate['message'] === 'string' ? candidate['message'] : String(err);
      const details =
        typeof candidate['details'] === 'object' && candidate['details'] !== null
          ? (candidate['details'] as Record<string, unknown>)
          : null;
      return { code, message, details };
    }
    return { code: 'IO_ERROR', message: String(err), details: null };
  }

  private async call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    try {
      return args === undefined
        ? await invoke<T>(command)
        : await invoke<T>(command, args);
    } catch (err) {
      throw this.normalizeAppError(err);
    }
  }
}
