import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceStore } from './workspace.store';
import type { MarkboardIpcService } from '../ipc/markboard-ipc.service';
import type {
  AppConfig,
  AppError,
  ProjectSummary,
  ProjectTasksResult,
  TaskItem,
} from '../models/markboard.models';

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 'T-001',
    titulo: 'Tarea de ejemplo',
    estado: 'pendiente',
    prioridad: 'media',
    creada: '2026-12-25',
    ruta: 'tasks/T-001-tarea-de-ejemplo.md',
    fileName: 'T-001-tarea-de-ejemplo.md',
    hash: 'hash-001',
    body: '## Objetivo\n',
    hasBom: false,
    eol: 'lf',
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 'p1',
    nombre: 'Proyecto 1',
    descripcion: null,
    dirName: 'p1',
    taskCounts: { pendiente: 1, enCurso: 0, enRevision: 0, hecha: 0 },
    errorCount: 0,
    projectFileError: null,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    rootDir: 'C:\\MisProyectos',
    uiPrefs: { selectedProjectId: null, theme: 'system' },
    ...overrides,
  };
}

function makeTasksResult(
  tasks: TaskItem[],
  project: ProjectSummary = makeProject(),
): ProjectTasksResult {
  return { project, tasks, errors: [] };
}

function normalizeAppError(err: unknown): AppError {
  if (typeof err === 'object' && err !== null) {
    const e = err as Partial<AppError>;
    return {
      code: e.code ?? 'IO_ERROR',
      message: typeof e.message === 'string' ? e.message : String(err),
      details: e.details ?? null,
    };
  }
  return { code: 'IO_ERROR', message: String(err), details: null };
}

describe('WorkspaceStore', () => {
  let getAppConfig: ReturnType<typeof vi.fn>;
  let setRootDir: ReturnType<typeof vi.fn>;
  let updateUiPrefs: ReturnType<typeof vi.fn>;
  let scanWorkspace: ReturnType<typeof vi.fn>;
  let getProjectTasks: ReturnType<typeof vi.fn>;
  let createTask: ReturnType<typeof vi.fn>;
  let updateTaskStatus: ReturnType<typeof vi.fn>;
  let updateTask: ReturnType<typeof vi.fn>;
  let readTaskRaw: ReturnType<typeof vi.fn>;

  let store: WorkspaceStore;

  function buildIpc(): MarkboardIpcService {
    return {
      getAppConfig,
      setRootDir,
      updateUiPrefs,
      scanWorkspace,
      listProjects: vi.fn(),
      getProjectTasks,
      createTask,
      updateTaskStatus,
      updateTask,
      readTaskRaw,
      pickRootDirectory: vi.fn(),
      normalizeAppError,
    } as unknown as MarkboardIpcService;
  }

  beforeEach(() => {
    getAppConfig = vi.fn();
    setRootDir = vi.fn();
    updateUiPrefs = vi.fn();
    scanWorkspace = vi.fn();
    getProjectTasks = vi.fn();
    createTask = vi.fn();
    updateTaskStatus = vi.fn();
    updateTask = vi.fn();
    readTaskRaw = vi.fn();
    store = new WorkspaceStore(buildIpc());
  });

  describe('inicialización', () => {
    it('carga config, proyectos y tareas del proyecto restaurado', async () => {
      const project = makeProject();
      const config = makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } });
      getAppConfig.mockResolvedValue(config);
      scanWorkspace.mockResolvedValue([project]);
      getProjectTasks.mockResolvedValue(makeTasksResult([makeTask()], project));

      await store.init();

      expect(getAppConfig).toHaveBeenCalledTimes(1);
      expect(store.config()).toEqual(config);
      expect(store.projects()).toEqual([project]);
      expect(store.selectedProjectId()).toBe('p1');
      expect(store.selectedProject()).toEqual(project);
      expect(store.tasks()).toHaveLength(1);
      expect(getProjectTasks).toHaveBeenCalledWith('p1');
      expect(store.loading()).toBe(false);
    });

    it('no recarga tareas si no hay proyecto seleccionado', async () => {
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: null, theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject()]);

      await store.init();

      expect(store.selectedProjectId()).toBeNull();
      expect(getProjectTasks).not.toHaveBeenCalled();
      expect(store.tasks()).toEqual([]);
    });
  });

  describe('cambio de proyecto', () => {
    it('persiste la selección y carga las tareas del nuevo proyecto', async () => {
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: null, theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject(), makeProject({ id: 'p2', dirName: 'p2' })]);
      await store.init();

      const p2 = makeProject({ id: 'p2', dirName: 'p2', nombre: 'Proyecto 2' });
      getProjectTasks.mockResolvedValue(makeTasksResult([makeTask({ id: 'T-002' })], p2));

      await store.selectProject('p2');

      expect(store.selectedProjectId()).toBe('p2');
      expect(updateUiPrefs).toHaveBeenCalledWith({ selectedProjectId: 'p2', theme: 'system' });
      expect(getProjectTasks).toHaveBeenCalledWith('p2');
      expect(store.tasks().map((t) => t.id)).toEqual(['T-002']);
    });
  });

  describe('creación de tarea', () => {
    it('llama a createTask y añade la tarea al listado', async () => {
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValue(makeTasksResult([makeTask()]));
      await store.init();

      const created = makeTask({ id: 'T-002', titulo: 'Nueva' });
      createTask.mockResolvedValue(created);

      const result = await store.createTask({ projectId: 'p1', titulo: 'Nueva' });

      expect(createTask).toHaveBeenCalledWith({ projectId: 'p1', titulo: 'Nueva' });
      expect(result).toEqual(created);
      expect(store.tasks().map((t) => t.id)).toEqual(['T-001', 'T-002']);
    });
  });

  describe('movimiento optimista de estado', () => {
    it('aplica el cambio y lo confirma con la respuesta del backend', async () => {
      const task = makeTask();
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValue(makeTasksResult([task]));
      await store.init();

      let resolveUpdate!: (value: TaskItem) => void;
      updateTaskStatus.mockImplementation(
        () =>
          new Promise<TaskItem>((resolve) => {
            resolveUpdate = resolve;
          }),
      );

      const movePromise = store.moveTaskStatus('T-001', 'en_curso');

      // El cambio optimista ya es visible antes de que el backend responda.
      expect(store.tasks().find((t) => t.id === 'T-001')!.estado).toBe('en_curso');

      resolveUpdate({ ...task, estado: 'en_curso', hash: 'hash-new' });
      await movePromise;

      expect(updateTaskStatus).toHaveBeenCalledWith({
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'hash-001',
        estado: 'en_curso',
      });
      expect(store.tasks().find((t) => t.id === 'T-001')!.estado).toBe('en_curso');
      expect(store.tasks().find((t) => t.id === 'T-001')!.hash).toBe('hash-new');
      expect(store.conflict()).toBeNull();
      expect(store.error()).toBeNull();
    });

    it('revierte el cambio y captura CONFLICT en el banner', async () => {
      const task = makeTask();
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValue(makeTasksResult([task]));
      await store.init();

      updateTaskStatus.mockRejectedValue({
        code: 'CONFLICT',
        message: 'El archivo fue modificado externamente antes de guardar.',
        details: { path: 'tasks/T-001-tarea-de-ejemplo.md', expectedHash: 'hash-001', currentHash: 'otro' },
      });

      await store.moveTaskStatus('T-001', 'en_curso');

      expect(store.tasks().find((t) => t.id === 'T-001')!.estado).toBe('pendiente');
      expect(store.conflict()?.code).toBe('CONFLICT');
      expect(store.error()).toBeNull();
    });
  });

  describe('manejo de INVALID_FRONTMATTER', () => {
    it('expone el error al recargar el proyecto', async () => {
      getAppConfig.mockResolvedValue(makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([]));
      await store.init();

      getProjectTasks.mockRejectedValue({
        code: 'INVALID_FRONTMATTER',
        message: 'frontmatter inválido',
        details: { path: 'tasks/roto.md', reason: 'falta cierre' },
      });

      await store.reloadSelectedProject();

      expect(store.error()?.code).toBe('INVALID_FRONTMATTER');
      expect(store.conflict()).toBeNull();
    });
  });

  describe('tasksByStatus', () => {
    it('agrupa por estado y ordena por prioridad e id', () => {
      store.tasks.set([
        makeTask({ id: 'T-003', estado: 'pendiente', prioridad: 'alta' }),
        makeTask({ id: 'T-001', estado: 'pendiente', prioridad: 'baja' }),
        makeTask({ id: 'T-002', estado: 'pendiente', prioridad: 'media' }),
        makeTask({ id: 'T-004', estado: 'hecha', prioridad: 'alta' }),
      ]);

      const grouped = store.tasksByStatus();

      expect(grouped.pendiente.map((t) => t.id)).toEqual(['T-003', 'T-002', 'T-001']);
      expect(grouped.hecha.map((t) => t.id)).toEqual(['T-004']);
      expect(grouped.en_curso).toEqual([]);
      expect(grouped.en_revision).toEqual([]);
    });
  });
});
