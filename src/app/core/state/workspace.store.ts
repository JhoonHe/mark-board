//! Estado global de la UI con Signals. No hay acceso directo a `fs` ni lógica
//! de YAML: toda la persistencia se delega en `MarkboardIpcService`.

import { Injectable, computed, signal } from '@angular/core';

import { MarkboardIpcService } from '../ipc/markboard-ipc.service';
import type {
  AppConfig,
  AppError,
  CreateTaskInput,
  ProjectSummary,
  TaskItem,
  TaskErrorItem,
  TaskStatus,
  UpdateProjectMdInput,
  UpdateTaskInput,
  WorkspaceChangedPayload,
} from '../models/markboard.models';

/** Clave de `localStorage` con las rutas de proyectos ocultos de MarkBoard. */
export const HIDDEN_PROJECTS_STORAGE_KEY = 'markboard_hidden_projects';

/** Comparación natural de `id` (`T-NNN` numérico si sigue el patrón, si no lexicográfica). */
function compareTaskIds(a: string, b: string): number {
  const na = /^T-(\d+)$/.exec(a);
  const nb = /^T-(\d+)$/.exec(b);
  if (na && nb) {
    const xa = Number.parseInt(na[1], 10);
    const xb = Number.parseInt(nb[1], 10);
    if (xa !== xb) {
      return xa - xb;
    }
  }
  return a.localeCompare(b);
}

function sortById(tasks: TaskItem[]): TaskItem[] {
  return [...tasks].sort((a, b) => compareTaskIds(a.id, b.id));
}

/** Normaliza separadores de ruta a `/` y quita barras finales. */
function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Ruta lógica del proyecto (`<rootDir>/<dirName>`) usada para ocultarlo. */
function projectPath(rootDir: string | null, dirName: string): string {
  const base = normalizePath(rootDir ?? '');
  return base === '' ? dirName : `${base}/${dirName}`;
}

function pathKey(path: string): string {
  return normalizePath(path).toLowerCase();
}

function readHiddenProjectPaths(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_PROJECTS_STORAGE_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((value): value is string => typeof value === 'string');
    }
    if (typeof parsed === 'object' && parsed !== null) {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([, value]) => value === true)
        .map(([key]) => key);
    }
  } catch {
    // Si localStorage no está disponible o contiene JSON inválido, no hay ocultos.
  }
  return [];
}

@Injectable({ providedIn: 'root' })
export class WorkspaceStore {
  readonly config = signal<AppConfig | null>(null);
  private readonly allProjects = signal<ProjectSummary[]>([]);
  /** Rutas normalizadas de proyectos ocultos solo para MarkBoard. */
  readonly hiddenProjectPaths = signal<readonly string[]>(readHiddenProjectPaths());
  private readonly hiddenProjectPathKeys = computed<ReadonlySet<string>>(
    () => new Set(this.hiddenProjectPaths().map(pathKey)),
  );
  /** Proyectos visibles (excluye los ocultos de MarkBoard). */
  readonly projects = computed<ProjectSummary[]>(() => {
    const hidden = this.hiddenProjectPathKeys();
    if (hidden.size === 0) {
      return this.allProjects();
    }
    const root = this.config()?.rootDir ?? null;
    return this.allProjects().filter(
      (project) => !hidden.has(pathKey(projectPath(root, project.dirName))),
    );
  });
  readonly selectedProjectId = signal<string | null>(null);
  readonly tasks = signal<TaskItem[]>([]);
  readonly taskErrors = signal<TaskErrorItem[]>([]);
  readonly loading = signal<boolean>(false);
  readonly error = signal<AppError | null>(null);
  readonly conflict = signal<AppError | null>(null);
  readonly watcherError = signal<string | null>(null);

  private refreshQueue: Promise<void> = Promise.resolve();
  private refreshSequence = 0;
  private appliedRefreshSequence = 0;

  readonly selectedProject = computed<ProjectSummary | null>(() => {
    const id = this.selectedProjectId();
    if (id === null) {
      return null;
    }
    return this.projects().find((p) => p.id === id) ?? null;
  });

  readonly tasksByStatus = computed<Record<TaskStatus, TaskItem[]>>(() => {
    const grouped: Record<TaskStatus, TaskItem[]> = {
      pendiente: [],
      en_curso: [],
      en_revision: [],
      hecha: [],
    };
    for (const task of sortById(this.tasks())) {
      grouped[task.estado].push(task);
    }
    return grouped;
  });

  constructor(private readonly ipc: MarkboardIpcService) {}

  /** Carga la configuración, restaura el proyecto seleccionado y sus tareas. */
  async init(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const config = await this.ipc.getAppConfig();
      this.config.set(config);
      this.selectedProjectId.set(config.uiPrefs.selectedProjectId);
      await this.rescan();
      const selectedId = this.selectedProjectId();
      if (selectedId !== null) {
        if (this.projects().some((p) => p.id === selectedId)) {
          await this.reloadSelectedProject();
        } else {
          // El proyecto restaurado ya no existe o quedó oculto: elegir otro.
          const next = this.projects()[0]?.id ?? null;
          this.selectedProjectId.set(next);
          await this.persistSelectedProject(next);
          await this.reloadSelectedProject();
        }
      }
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    } finally {
      this.loading.set(false);
    }
  }

  /** Cambia la carpeta raíz, limpia la selección y recarga los proyectos. */
  async selectRootDir(path: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const config = await this.ipc.setRootDir(path);
      this.config.set(config);
      this.selectedProjectId.set(null);
      this.tasks.set([]);
      this.taskErrors.set([]);
      await this.rescan();
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    } finally {
      this.loading.set(false);
    }
  }

  /** Reconstruye la lista de proyectos desde disco (índice en memoria). */
  async rescan(): Promise<void> {
    this.error.set(null);
    try {
      this.allProjects.set(await this.ipc.scanWorkspace());
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    }
  }

  /** Selecciona un proyecto, persiste la selección y carga sus tareas. */
  async selectProject(projectId: string): Promise<void> {
    this.selectedProjectId.set(projectId);
    await this.persistSelectedProject(projectId);
    await this.reloadSelectedProject();
  }

  /** Edita `nombre`, `descripcion` y `creado` en `project.md` y reescanea. */
  async updateProject(input: UpdateProjectMdInput): Promise<ProjectSummary | null> {
    this.error.set(null);
    try {
      const updated = await this.ipc.updateProjectMd(input);
      await this.rescan();
      return this.projects().find((p) => p.id === updated.id) ?? updated;
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
      return null;
    }
  }

  /** Oculta un proyecto solo en MarkBoard (sin borrar nada en disco). */
  async hideProject(projectId: string): Promise<void> {
    const project = this.projects().find((p) => p.id === projectId);
    if (project === undefined) {
      return;
    }
    const path = projectPath(this.config()?.rootDir ?? null, project.dirName);
    const key = pathKey(path);
    if (!this.hiddenProjectPathKeys().has(key)) {
      const next = [...this.hiddenProjectPaths(), path];
      this.hiddenProjectPaths.set(next);
      try {
        localStorage.setItem(HIDDEN_PROJECTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Si localStorage no está disponible, el ocultado sigue activo en memoria.
      }
    }
    if (this.selectedProjectId() === projectId) {
      await this.selectFirstAvailableOrClear();
    }
  }

  /** Elimina la carpeta del proyecto en disco y reasigna la selección si era el activo. */
  async deleteProject(projectId: string): Promise<boolean> {
    this.error.set(null);
    try {
      const projects = await this.ipc.deleteProjectDir(projectId);
      this.allProjects.set(projects);
      if (this.selectedProjectId() === projectId) {
        await this.selectFirstAvailableOrClear();
      }
      return true;
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
      return false;
    }
  }

  async createTask(input: CreateTaskInput): Promise<TaskItem | null> {
    this.error.set(null);
    try {
      const created = await this.ipc.createTask(input);
      this.tasks.update((current) => sortById([...current, created]));
      return created;
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
      return null;
    }
  }

  /** Cambio de estado optimista con reversión inmediata ante fallo. */
  async moveTaskStatus(taskId: string, newStatus: TaskStatus): Promise<void> {
    this.error.set(null);
    this.conflict.set(null);

    const task = this.tasks().find((t) => t.id === taskId);
    if (!task) {
      this.error.set({
        code: 'NOT_FOUND',
        message: `tarea no encontrada: ${taskId}`,
        details: { target: taskId },
      });
      return;
    }
    if (task.estado === newStatus) {
      return;
    }

    const previous = task.estado;
    this.tasks.update((current) =>
      current.map((t) => (t.id === taskId ? { ...t, estado: newStatus } : t)),
    );

    const projectId = this.selectedProjectId();
    if (projectId === null) {
      this.revertTaskStatus(taskId, previous);
      this.error.set({
        code: 'CONFIG_ERROR',
        message: 'no hay proyecto seleccionado',
        details: { reason: 'no hay proyecto seleccionado' },
      });
      return;
    }

    try {
      const updated = await this.ipc.updateTaskStatus({
        projectId,
        taskId,
        expectedHash: task.hash,
        estado: newStatus,
      });
      this.tasks.update((current) =>
        current.map((t) => (t.id === taskId ? updated : t)),
      );
    } catch (err) {
      this.revertTaskStatus(taskId, previous);
      const appError = this.ipc.normalizeAppError(err);
      if (appError.code === 'CONFLICT') {
        this.conflict.set(appError);
      } else {
        this.error.set(appError);
      }
    }
  }

  async updateTask(input: UpdateTaskInput): Promise<void> {
    this.error.set(null);
    this.conflict.set(null);
    try {
      const updated = await this.ipc.updateTask(input);
      this.tasks.update((current) =>
        current.map((t) => (t.id === updated.id ? updated : t)),
      );
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      if (appError.code === 'CONFLICT') {
        this.conflict.set(appError);
      } else {
        this.error.set(appError);
      }
    }
  }

  /** Añade un comentario rápido a una tarea y actualiza el listado. */
  async addComment(taskId: string, texto: string, timestamp: string): Promise<void> {
    this.error.set(null);
    this.conflict.set(null);
    const projectId = this.selectedProjectId();
    const task = this.tasks().find((t) => t.id === taskId);
    if (projectId === null || task === undefined) {
      this.error.set({
        code: 'NOT_FOUND',
        message: `tarea no encontrada: ${taskId}`,
        details: { target: taskId },
      });
      return;
    }
    try {
      const updated = await this.ipc.addTaskComment({
        projectId,
        taskId,
        expectedHash: task.hash,
        texto,
        timestamp,
      });
      this.tasks.update((current) =>
        current.map((t) => (t.id === updated.id ? updated : t)),
      );
    } catch (err) {
      this.applyMutationError(err);
    }
  }

  /** Elimina un comentario rápido (por índice) de una tarea. */
  async removeComment(taskId: string, index: number): Promise<void> {
    this.error.set(null);
    this.conflict.set(null);
    const projectId = this.selectedProjectId();
    const task = this.tasks().find((t) => t.id === taskId);
    if (projectId === null || task === undefined) {
      this.error.set({
        code: 'NOT_FOUND',
        message: `tarea no encontrada: ${taskId}`,
        details: { target: taskId },
      });
      return;
    }
    try {
      const updated = await this.ipc.removeTaskComment({
        projectId,
        taskId,
        expectedHash: task.hash,
        index,
      });
      this.tasks.update((current) =>
        current.map((t) => (t.id === updated.id ? updated : t)),
      );
    } catch (err) {
      this.applyMutationError(err);
    }
  }

  /** Recarga las tareas (y errores) del proyecto actualmente seleccionado. */
  async reloadSelectedProject(): Promise<void> {
    const projectId = this.selectedProjectId();
    if (projectId === null) {
      this.tasks.set([]);
      this.taskErrors.set([]);
      return;
    }
    this.error.set(null);
    try {
      const result = await this.ipc.getProjectTasks(projectId);
      this.tasks.set(sortById(result.tasks));
      this.taskErrors.set(result.errors);
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    }
  }

  /**
   * Aplica un evento `markboard://workspace-changed` refrescando la lista de
   * proyectos y, si corresponde, las tareas del proyecto seleccionado. Los
   * refrescos consecutivos se serializan y se descartan resultados obsoletos.
   */
  applyWorkspaceChanged(payload: WorkspaceChangedPayload): Promise<void> {
    const sequence = ++this.refreshSequence;
    const run = this.refreshQueue.then(() =>
      this.refreshFromWatcher(payload, sequence),
    );
    this.refreshQueue = run.catch(() => undefined);
    return run;
  }

  setWatcherError(message: string): void {
    this.watcherError.set(message);
  }

  clearWatcherError(): void {
    this.watcherError.set(null);
  }

  async readTaskRaw(ruta: string): Promise<string | null> {
    const projectId = this.selectedProjectId();
    if (projectId === null) {
      this.error.set({
        code: 'CONFIG_ERROR',
        message: 'no hay proyecto seleccionado',
        details: { reason: 'no hay proyecto seleccionado' },
      });
      return null;
    }
    this.error.set(null);
    try {
      return await this.ipc.readTaskRaw(projectId, ruta);
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
      return null;
    }
  }

  clearError(): void {
    this.error.set(null);
  }

  clearConflict(): void {
    this.conflict.set(null);
  }

  private async refreshFromWatcher(
    payload: WorkspaceChangedPayload,
    sequence: number,
  ): Promise<void> {
    this.error.set(null);
    try {
      const projects = await this.ipc.listProjects();
      if (sequence < this.appliedRefreshSequence) {
        return;
      }
      this.appliedRefreshSequence = sequence;
      this.allProjects.set(projects);

      const selectedId = this.selectedProjectId();
      if (selectedId === null) {
        return;
      }
      const affectsSelected =
        payload.kind === 'rescan' || payload.affectedProjects.includes(selectedId);
      if (!affectsSelected) {
        return;
      }
      if (!projects.some((p) => p.id === selectedId)) {
        this.selectedProjectId.set(null);
        this.tasks.set([]);
        this.taskErrors.set([]);
        return;
      }

      const result = await this.ipc.getProjectTasks(selectedId);
      if (
        sequence < this.appliedRefreshSequence ||
        this.selectedProjectId() !== selectedId
      ) {
        return;
      }
      this.tasks.set(sortById(result.tasks));
      this.taskErrors.set(result.errors);
      this.allProjects.update((current) =>
        current.map((p) => (p.id === result.project.id ? result.project : p)),
      );
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    }
  }

  private async persistSelectedProject(projectId: string | null): Promise<void> {
    const config = this.config();
    if (config === null) {
      return;
    }
    try {
      const updated = await this.ipc.updateUiPrefs({
        selectedProjectId: projectId,
        theme: config.uiPrefs.theme,
      });
      this.config.set(updated);
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    }
  }

  private async selectFirstAvailableOrClear(): Promise<void> {
    const next = this.projects()[0]?.id ?? null;
    if (next !== null) {
      await this.selectProject(next);
      return;
    }
    this.selectedProjectId.set(null);
    this.tasks.set([]);
    this.taskErrors.set([]);
    await this.persistSelectedProject(null);
  }

  private applyMutationError(err: unknown): void {
    const appError = this.ipc.normalizeAppError(err);
    if (appError.code === 'CONFLICT') {
      this.conflict.set(appError);
    } else {
      this.error.set(appError);
    }
  }

  private revertTaskStatus(taskId: string, previous: TaskStatus): void {
    this.tasks.update((current) =>
      current.map((t) => (t.id === taskId ? { ...t, estado: previous } : t)),
    );
  }
}
