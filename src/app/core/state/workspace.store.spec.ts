import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceStore } from './workspace.store';
import type { MarkboardIpcService } from '../ipc/markboard-ipc.service';
import type {
  AppConfig,
  AppError,
  ProjectSummary,
  ProjectTasksResult,
  TaskErrorItem,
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
    comentarios: [],
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 'p1',
    nombre: 'Proyecto 1',
    descripcion: null,
    creado: null,
    dirName: 'p1',
    projectMdHash: 'hash-project-md',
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
  let listProjects: ReturnType<typeof vi.fn>;
  let getProjectTasks: ReturnType<typeof vi.fn>;
  let createTask: ReturnType<typeof vi.fn>;
  let updateTaskStatus: ReturnType<typeof vi.fn>;
  let updateTask: ReturnType<typeof vi.fn>;
  let addTaskComment: ReturnType<typeof vi.fn>;
  let removeTaskComment: ReturnType<typeof vi.fn>;
  let readTaskRaw: ReturnType<typeof vi.fn>;
  let updateProjectMd: ReturnType<typeof vi.fn>;
  let deleteProjectDir: ReturnType<typeof vi.fn>;

  let store: WorkspaceStore;

  function buildIpc(): MarkboardIpcService {
    return {
      getAppConfig,
      setRootDir,
      updateUiPrefs,
      scanWorkspace,
      listProjects,
      getProjectTasks,
      createTask,
      updateTaskStatus,
      updateTask,
      addTaskComment,
      removeTaskComment,
      readTaskRaw,
      updateProjectMd,
      deleteProjectDir,
      pickRootDirectory: vi.fn(),
      normalizeAppError,
    } as unknown as MarkboardIpcService;
  }

  beforeEach(() => {
    localStorage.clear();
    getAppConfig = vi.fn();
    setRootDir = vi.fn();
    updateUiPrefs = vi.fn();
    scanWorkspace = vi.fn();
    listProjects = vi.fn();
    getProjectTasks = vi.fn();
    createTask = vi.fn();
    updateTaskStatus = vi.fn();
    updateTask = vi.fn();
    addTaskComment = vi.fn();
    removeTaskComment = vi.fn();
    readTaskRaw = vi.fn();
    updateProjectMd = vi.fn();
    deleteProjectDir = vi.fn();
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

  describe('acciones por proyecto', () => {
    it('updateProject actualiza project.md con hash optimista y reescanea', async () => {
      const project = makeProject();
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValueOnce([project]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([], project));
      await store.init();

      const updated = makeProject({
        nombre: 'Proyecto renombrado',
        descripcion: 'Nueva',
        creado: '2026-12-29',
        projectMdHash: 'hash-nuevo',
      });
      const input = {
        projectId: 'p1',
        expectedHash: 'hash-project-md',
        nombre: 'Proyecto renombrado',
        descripcion: 'Nueva',
        creado: '2026-12-29',
      };
      updateProjectMd.mockResolvedValue(updated);
      scanWorkspace.mockResolvedValueOnce([updated]);

      const result = await store.updateProject(input);

      expect(updateProjectMd).toHaveBeenCalledWith(input);
      expect(scanWorkspace).toHaveBeenCalledTimes(2);
      expect(result).toEqual(updated);
      expect(store.projects()).toEqual([updated]);
      expect(store.error()).toBeNull();
    });

    it('updateProject expone errores de IPC sin modificar la lista', async () => {
      const project = makeProject();
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([project]);
      getProjectTasks.mockResolvedValue(makeTasksResult([], project));
      await store.init();
      updateProjectMd.mockRejectedValue({
        code: 'CONFLICT',
        message: 'El archivo fue modificado externamente antes de guardar.',
        details: null,
      });

      const result = await store.updateProject({
        projectId: 'p1',
        expectedHash: 'hash-project-md',
        nombre: 'Otro',
        descripcion: '',
        creado: '',
      });

      expect(result).toBeNull();
      expect(store.error()?.code).toBe('CONFLICT');
      expect(store.projects()).toEqual([project]);
    });

    it('hideProject guarda la ruta en localStorage, filtra la lista y selecciona otro', async () => {
      const p1 = makeProject({ id: 'p1', dirName: 'p1' });
      const p2 = makeProject({ id: 'p2', dirName: 'p2', nombre: 'Proyecto 2' });
      getAppConfig.mockResolvedValue(
        makeConfig({
          rootDir: 'C:\\MisProyectos',
          uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
        }),
      );
      scanWorkspace.mockResolvedValue([p1, p2]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([], p1));
      await store.init();

      getProjectTasks.mockResolvedValueOnce(makeTasksResult([], p2));
      updateUiPrefs.mockResolvedValue(
        makeConfig({
          rootDir: 'C:\\MisProyectos',
          uiPrefs: { selectedProjectId: 'p2', theme: 'system' },
        }),
      );

      await store.hideProject('p1');

      expect(store.projects()).toEqual([p2]);
      expect(store.selectedProjectId()).toBe('p2');
      expect(updateUiPrefs).toHaveBeenCalledWith({
        selectedProjectId: 'p2',
        theme: 'system',
      });
      const stored = JSON.parse(
        localStorage.getItem('markboard_hidden_projects') ?? '[]',
      ) as string[];
      expect(stored).toEqual(['C:/MisProyectos/p1']);
    });

    it('hideProject del único proyecto activo deja el tablero vacío', async () => {
      const p1 = makeProject();
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([p1]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([makeTask()], p1));
      await store.init();
      updateUiPrefs.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: null, theme: 'system' } }),
      );

      await store.hideProject('p1');

      expect(store.projects()).toEqual([]);
      expect(store.selectedProjectId()).toBeNull();
      expect(store.tasks()).toEqual([]);
      expect(updateUiPrefs).toHaveBeenCalledWith({
        selectedProjectId: null,
        theme: 'system',
      });
    });

    it('deleteProject elimina en disco y selecciona automáticamente otro proyecto', async () => {
      const p1 = makeProject({ id: 'p1', dirName: 'p1' });
      const p2 = makeProject({ id: 'p2', dirName: 'p2', nombre: 'Proyecto 2' });
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([p1, p2]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([], p1));
      await store.init();

      deleteProjectDir.mockResolvedValue([p2]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([], p2));
      updateUiPrefs.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p2', theme: 'system' } }),
      );

      const deleted = await store.deleteProject('p1');

      expect(deleted).toBe(true);
      expect(deleteProjectDir).toHaveBeenCalledWith('p1');
      expect(store.projects()).toEqual([p2]);
      expect(store.selectedProjectId()).toBe('p2');
      expect(getProjectTasks).toHaveBeenCalledWith('p2');
    });

    it('deleteProject del único proyecto deja selección y tablero vacíos', async () => {
      const p1 = makeProject();
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([p1]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([makeTask()], p1));
      await store.init();
      deleteProjectDir.mockResolvedValue([]);
      updateUiPrefs.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: null, theme: 'system' } }),
      );

      const deleted = await store.deleteProject('p1');

      expect(deleted).toBe(true);
      expect(store.projects()).toEqual([]);
      expect(store.selectedProjectId()).toBeNull();
      expect(store.tasks()).toEqual([]);
      expect(store.taskErrors()).toEqual([]);
    });

    it('deleteProject captura errores de IPC', async () => {
      const p1 = makeProject();
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([p1]);
      getProjectTasks.mockResolvedValue(makeTasksResult([], p1));
      await store.init();
      deleteProjectDir.mockRejectedValue({
        code: 'IO_ERROR',
        message: 'acceso denegado',
        details: null,
      });

      const deleted = await store.deleteProject('p1');

      expect(deleted).toBe(false);
      expect(store.error()?.message).toBe('acceso denegado');
      expect(store.projects()).toEqual([p1]);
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

  describe('comentarios rápidos', () => {
    async function initWithTask(task: TaskItem = makeTask()): Promise<void> {
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValue(makeTasksResult([task]));
      await store.init();
    }

    it('addComment añade el comentario y actualiza la tarea', async () => {
      await initWithTask();
      const updated = {
        ...makeTask(),
        comentarios: [{ timestamp: '2026-12-29 14:30', text: 'hola' }],
      };
      addTaskComment.mockResolvedValue(updated);

      await store.addComment('T-001', 'hola', '2026-12-29 14:30');

      expect(addTaskComment).toHaveBeenCalledWith({
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'hash-001',
        texto: 'hola',
        timestamp: '2026-12-29 14:30',
      });
      expect(store.tasks()[0].comentarios).toEqual([
        { timestamp: '2026-12-29 14:30', text: 'hola' },
      ]);
    });

    it('removeComment elimina por índice y actualiza la tarea', async () => {
      const task = makeTask({
        comentarios: [
          { timestamp: '2026-12-29 14:30', text: 'uno' },
          { timestamp: '2026-12-29 15:00', text: 'dos' },
        ],
      });
      await initWithTask(task);

      const updated = {
        ...task,
        comentarios: [{ timestamp: '2026-12-29 14:30', text: 'uno' }],
      };
      removeTaskComment.mockResolvedValue(updated);

      await store.removeComment('T-001', 1);

      expect(removeTaskComment).toHaveBeenCalledWith({
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'hash-001',
        index: 1,
      });
      expect(store.tasks()[0].comentarios).toHaveLength(1);
    });

    it('addComment captura CONFLICT en el banner', async () => {
      await initWithTask();
      addTaskComment.mockRejectedValue({
        code: 'CONFLICT',
        message: 'El archivo fue modificado externamente antes de guardar.',
        details: {
          path: 'tasks/T-001-tarea-de-ejemplo.md',
          expectedHash: 'hash-001',
          currentHash: 'otro',
        },
      });

      await store.addComment('T-001', 'hola', '2026-12-29 14:30');

      expect(store.conflict()?.code).toBe('CONFLICT');
      expect(store.error()).toBeNull();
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

  describe('eventos del watcher', () => {
    async function initWithSelectedProject(tasks: TaskItem[] = [makeTask()]): Promise<void> {
      getAppConfig.mockResolvedValue(
        makeConfig({ uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
      );
      scanWorkspace.mockResolvedValue([makeProject()]);
      getProjectTasks.mockResolvedValue(makeTasksResult(tasks));
      await store.init();
    }

    it('actualiza projects sin recargar tareas cuando el evento incremental afecta a otro proyecto', async () => {
      const task = makeTask();
      await initWithSelectedProject([task]);
      const p1 = makeProject({ nombre: 'Proyecto 1 actualizado' });
      const p2 = makeProject({ id: 'p2', dirName: 'p2', nombre: 'Proyecto 2' });
      listProjects.mockResolvedValue([p1, p2]);

      await store.applyWorkspaceChanged({ kind: 'incremental', affectedProjects: ['p2'] });

      expect(listProjects).toHaveBeenCalledTimes(1);
      expect(getProjectTasks).toHaveBeenCalledTimes(1);
      expect(store.projects()).toEqual([p1, p2]);
      expect(store.tasks()).toEqual([task]);
    });

    it('recarga tareas y errores cuando el evento incremental afecta al proyecto seleccionado', async () => {
      await initWithSelectedProject([makeTask()]);
      const updatedProject = makeProject({
        taskCounts: { pendiente: 1, enCurso: 0, enRevision: 0, hecha: 1 },
      });
      const errorItem: TaskErrorItem = {
        ruta: 'tasks/roto.md',
        fileName: 'roto.md',
        hash: 'hash-x',
        code: 'INVALID_FRONTMATTER',
        message: 'frontmatter inválido',
      };
      listProjects.mockResolvedValue([updatedProject]);
      getProjectTasks.mockResolvedValueOnce({
        project: updatedProject,
        tasks: [makeTask({ id: 'T-002' }), makeTask({ id: 'T-001' })],
        errors: [errorItem],
      });

      await store.applyWorkspaceChanged({ kind: 'incremental', affectedProjects: ['p1'] });

      expect(getProjectTasks).toHaveBeenLastCalledWith('p1');
      expect(getProjectTasks).toHaveBeenCalledTimes(2);
      expect(store.tasks().map((t) => t.id)).toEqual(['T-001', 'T-002']);
      expect(store.taskErrors()).toEqual([errorItem]);
      expect(store.projects()).toEqual([updatedProject]);
    });

    it('recarga proyectos y tareas en rescan aunque affectedProjects esté vacío', async () => {
      await initWithSelectedProject([makeTask()]);
      const updatedProject = makeProject({ nombre: 'Tras rescan' });
      const updatedTask = makeTask({ id: 'T-005', titulo: 'Nueva' });
      listProjects.mockResolvedValue([updatedProject]);
      getProjectTasks.mockResolvedValueOnce(makeTasksResult([updatedTask], updatedProject));

      await store.applyWorkspaceChanged({ kind: 'rescan', affectedProjects: [] });

      expect(listProjects).toHaveBeenCalledTimes(1);
      expect(getProjectTasks).toHaveBeenCalledTimes(2);
      expect(store.projects()).toEqual([updatedProject]);
      expect(store.tasks().map((t) => t.id)).toEqual(['T-005']);
    });

    it('limpia selección, tareas y errores si el proyecto seleccionado ya no existe', async () => {
      await initWithSelectedProject([makeTask()]);
      const p2 = makeProject({ id: 'p2', dirName: 'p2' });
      listProjects.mockResolvedValue([p2]);

      await store.applyWorkspaceChanged({ kind: 'rescan', affectedProjects: [] });

      expect(store.selectedProjectId()).toBeNull();
      expect(store.tasks()).toEqual([]);
      expect(store.taskErrors()).toEqual([]);
      expect(store.projects()).toEqual([p2]);
      expect(getProjectTasks).toHaveBeenCalledTimes(1);
    });

    it('normaliza el error IPC y conserva las tareas previas si falla el refresco', async () => {
      const previousTask = makeTask();
      await initWithSelectedProject([previousTask]);
      listProjects.mockRejectedValue({
        code: 'IO_ERROR',
        message: 'fallo al listar proyectos',
        details: { path: 'C:\\MisProyectos', reason: 'acceso denegado' },
      });

      await store.applyWorkspaceChanged({ kind: 'incremental', affectedProjects: ['p2'] });

      expect(store.error()?.code).toBe('IO_ERROR');
      expect(store.error()?.message).toBe('fallo al listar proyectos');
      expect(store.tasks()).toEqual([previousTask]);
    });

    it('setWatcherError y clearWatcherError actualizan el signal', () => {
      expect(store.watcherError()).toBeNull();

      store.setWatcherError('watcher no disponible');
      expect(store.watcherError()).toBe('watcher no disponible');

      store.clearWatcherError();
      expect(store.watcherError()).toBeNull();
    });

    it('serializa dos refrescos consecutivos para que el segundo espere al primero', async () => {
      await initWithSelectedProject();
      const p1 = makeProject();
      const p2 = makeProject({ id: 'p2', dirName: 'p2', nombre: 'Proyecto 2' });
      let resolveFirst!: (projects: ProjectSummary[]) => void;
      listProjects
        .mockImplementationOnce(
          () =>
            new Promise<ProjectSummary[]>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce([p1, p2]);

      const first = store.applyWorkspaceChanged({
        kind: 'incremental',
        affectedProjects: ['p2'],
      });
      const second = store.applyWorkspaceChanged({
        kind: 'incremental',
        affectedProjects: ['p2'],
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(listProjects).toHaveBeenCalledTimes(1);

      resolveFirst([p1]);
      await first;
      await second;

      expect(listProjects).toHaveBeenCalledTimes(2);
      expect(store.projects()).toEqual([p1, p2]);
    });
  });

  describe('tasksByStatus', () => {
    it('agrupa por estado y ordena por id numérico ascendente', () => {
      store.tasks.set([
        makeTask({ id: 'T-003', estado: 'pendiente', prioridad: 'alta' }),
        makeTask({ id: 'T-001', estado: 'pendiente', prioridad: 'baja' }),
        makeTask({ id: 'T-002', estado: 'pendiente', prioridad: 'media' }),
        makeTask({ id: 'T-010', estado: 'pendiente', prioridad: 'baja' }),
        makeTask({ id: 'T-004', estado: 'hecha', prioridad: 'alta' }),
      ]);

      const grouped = store.tasksByStatus();

      expect(grouped.pendiente.map((t) => t.id)).toEqual(['T-001', 'T-002', 'T-003', 'T-010']);
      expect(grouped.hecha.map((t) => t.id)).toEqual(['T-004']);
      expect(grouped.en_curso).toEqual([]);
      expect(grouped.en_revision).toEqual([]);
    });
  });
});
