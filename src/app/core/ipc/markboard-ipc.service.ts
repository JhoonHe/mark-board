//! Wrapper tipado de los comandos IPC de MarkBoard (docs/architecture.md §3.3)
//! y del selector nativo de carpetas. Toda llamada delega en `invoke` de
//! `@tauri-apps/api/core`; los errores se normalizan a `AppError`.

import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

import { APP_ERROR_CODES } from '../models/markboard.models';
import type {
  AppConfig,
  AppError,
  AppErrorCode,
  CreateTaskInput,
  ProjectSummary,
  ProjectTasksResult,
  TaskItem,
  UiPrefs,
  UpdateTaskInput,
  UpdateTaskStatusInput,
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

  createTask(input: CreateTaskInput): Promise<TaskItem> {
    return this.call<TaskItem>('create_task', { input });
  }

  updateTaskStatus(input: UpdateTaskStatusInput): Promise<TaskItem> {
    return this.call<TaskItem>('update_task_status', { input });
  }

  updateTask(input: UpdateTaskInput): Promise<TaskItem> {
    return this.call<TaskItem>('update_task', { input });
  }

  readTaskRaw(projectId: string, ruta: string): Promise<string> {
    return this.call<string>('read_task_raw', { projectId, ruta });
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
