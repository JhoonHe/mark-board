//! Pruebas de flujo integrado de Fase 2 (tarea T-010). Renderizan `AppComponent`
//! con sus componentes hijos reales (`ProjectList`, `KanbanBoard`, `TaskModal`)
//! y el `WorkspaceStore` real, simulando únicamente la capa IPC
//! (`MarkboardIpcService`). Verifican el recorrido completo de la UI:
//! elegir carpeta → listar proyectos → seleccionar → arrastrar tarjeta →
//! abrir modal editar → ver conflicto → ver archivo raw.

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppComponent } from './app.component';
import { MarkboardIpcService } from './core/ipc/markboard-ipc.service';
import type {
  AppConfig,
  AppError,
  ProjectSummary,
  ProjectTasksResult,
  TaskErrorItem,
  TaskItem,
} from './core/models/markboard.models';
import { WorkspaceStore } from './core/state/workspace.store';
import { KanbanBoardComponent } from './features/board/kanban-board.component';

const ROOT = 'C:\\MisProyectos';

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    rootDir: null,
    uiPrefs: { selectedProjectId: null, theme: 'system' },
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
    body: '## Objetivo\ncuerpo\n',
    hasBom: false,
    eol: 'lf',
    ...overrides,
  };
}

function makeError(overrides: Partial<TaskErrorItem> = {}): TaskErrorItem {
  return {
    ruta: 'tasks/roto.md',
    fileName: 'roto.md',
    hash: 'hash-x',
    code: 'INVALID_FRONTMATTER',
    message: 'frontmatter inválido',
    ...overrides,
  };
}

function makeTasksResult(
  tasks: TaskItem[],
  errors: TaskErrorItem[] = [],
  project: ProjectSummary = makeProject(),
): ProjectTasksResult {
  return { project, tasks, errors };
}

/** IPC simulado: todos los comandos son `vi.fn()`; la normalización es la real. */
function makeIpcMock() {
  const real = new MarkboardIpcService();
  return {
    getAppConfig: vi.fn(),
    setRootDir: vi.fn(),
    updateUiPrefs: vi.fn(),
    scanWorkspace: vi.fn(),
    listProjects: vi.fn(),
    getProjectTasks: vi.fn(),
    createTask: vi.fn(),
    updateTaskStatus: vi.fn(),
    updateTask: vi.fn(),
    readTaskRaw: vi.fn(),
    pickRootDirectory: vi.fn(),
    normalizeAppError: (err: unknown): AppError => real.normalizeAppError(err),
  };
}

type IpcMock = ReturnType<typeof makeIpcMock>;

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function clickButton(el: HTMLElement, label: string): void {
  const btn = Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  );
  expect(btn, `botón "${label}"`).toBeDefined();
  (btn as HTMLButtonElement).click();
}

function dropEvent(task: TaskItem, from: string, to: string): CdkDragDrop<TaskItem[]> {
  const previousContainer = { id: from };
  const container = from === to ? previousContainer : { id: to };
  return {
    previousContainer,
    container,
    item: { data: task },
  } as unknown as CdkDragDrop<TaskItem[]>;
}

function board(fixture: ComponentFixture<AppComponent>): KanbanBoardComponent {
  const debug = fixture.debugElement.query(By.directive(KanbanBoardComponent));
  expect(debug).not.toBeNull();
  return debug.componentInstance as KanbanBoardComponent;
}

describe('AppComponent (flujo integrado Fase 2)', () => {
  let ipc: IpcMock;
  let store: WorkspaceStore;
  let fixture: ComponentFixture<AppComponent>;

  beforeEach(async () => {
    ipc = makeIpcMock();

    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: MarkboardIpcService, useValue: ipc },
        {
          provide: WorkspaceStore,
          useFactory: (svc: MarkboardIpcService) => new WorkspaceStore(svc),
          deps: [MarkboardIpcService],
        },
      ],
    }).compileComponents();

    store = TestBed.inject(WorkspaceStore);
    fixture = TestBed.createComponent(AppComponent);
  });

  it('elige carpeta, lista proyectos y carga las tareas al seleccionar un proyecto', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(makeConfig());
    // Primer escaneo (init) sin rootDir; segundo escaneo tras elegir carpeta.
    ipc.scanWorkspace.mockResolvedValueOnce([]).mockResolvedValueOnce([project]);
    ipc.pickRootDirectory.mockResolvedValue(ROOT);
    ipc.setRootDir.mockResolvedValue(makeConfig({ rootDir: ROOT }));
    ipc.updateUiPrefs.mockResolvedValue(
      makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }),
    );
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // Estado inicial: sin carpeta raíz seleccionada.
    expect(fixture.nativeElement.textContent).toContain('Sin carpeta raíz seleccionada');

    // Paso 1: elegir carpeta.
    clickButton(fixture.nativeElement, 'Elegir carpeta');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.pickRootDirectory).toHaveBeenCalledTimes(1);
    expect(ipc.setRootDir).toHaveBeenCalledWith(ROOT);
    expect(ipc.scanWorkspace).toHaveBeenCalledTimes(2);

    // Paso 2: la lista de proyectos muestra el proyecto detectado.
    expect(fixture.nativeElement.textContent).toContain('Proyecto 1');

    // Paso 3: seleccionar el proyecto carga sus tareas en el tablero.
    const projectButton = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).find((b) => (b as HTMLElement).textContent?.includes('Proyecto 1')) as HTMLButtonElement;
    expect(projectButton).toBeDefined();
    projectButton.click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.updateUiPrefs).toHaveBeenCalledWith({
      selectedProjectId: 'p1',
      theme: 'system',
    });
    expect(ipc.getProjectTasks).toHaveBeenCalledWith('p1');
    expect(fixture.nativeElement.textContent).toContain('T-001');
    expect(fixture.nativeElement.textContent).toContain('Tarea de ejemplo');
  });

  it('arrastra una tarjeta entre columnas y confirma el cambio de estado vía IPC', async () => {
    const project = makeProject();
    const task = makeTask({ estado: 'pendiente' });
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.updateTaskStatus.mockResolvedValue(makeTask({ estado: 'en_curso', hash: 'hash-new' }));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('T-001');

    // Paso 4: arrastrar la tarjeta de `pendiente` a `en_curso`.
    board(fixture).onDrop(dropEvent(task, 'pendiente', 'en_curso'));
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.updateTaskStatus).toHaveBeenCalledTimes(1);
    expect(ipc.updateTaskStatus).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      expectedHash: 'hash-001',
      estado: 'en_curso',
    });
    expect(store.tasks().find((t) => t.id === 'T-001')?.estado).toBe('en_curso');
  });

  it('muestra CONFLICT y ofrece Recargar desde disco al arrastrar sobre un archivo modificado', async () => {
    const project = makeProject();
    const task = makeTask({ estado: 'pendiente' });
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.updateTaskStatus.mockRejectedValue({
      code: 'CONFLICT',
      message: 'El archivo fue modificado externamente antes de guardar.',
      details: { path: 'tasks/T-001-tarea-de-ejemplo.md', expectedHash: 'hash-001', currentHash: 'otro' },
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    board(fixture).onDrop(dropEvent(task, 'pendiente', 'en_curso'));
    await flushAsync();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Conflicto');
    expect(text).toContain('Recargar desde disco');

    // Recargar desde disco recupera el estado del archivo y limpia el conflicto.
    clickButton(fixture.nativeElement, 'Recargar desde disco');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.getProjectTasks).toHaveBeenCalledTimes(2);
    expect(store.conflict()).toBeNull();
  });

  it('abre el modal de edición al pulsar una tarjeta y envía solo el campo modificado', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.updateTask.mockResolvedValue(makeTask({ prioridad: 'alta' }));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // Paso 5: abrir el modal de edición desde la tarjeta.
    const card = fixture.nativeElement.querySelector('app-task-card') as HTMLElement;
    expect(card).not.toBeNull();
    card.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Editar tarea');

    const prioridadSelect = fixture.nativeElement.querySelector(
      'select[name="prioridad"]',
    ) as HTMLSelectElement;
    prioridadSelect.value = 'alta';
    prioridadSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Guardar');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.updateTask).toHaveBeenCalledTimes(1);
    expect(ipc.updateTask).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      expectedHash: 'hash-001',
      prioridad: 'alta',
    });
    // El modal se cierra tras guardar con éxito.
    expect(fixture.nativeElement.textContent).not.toContain('Editar tarea');
  });

  it('al guardar con CONFLICT mantiene el modal abierto y muestra Recargar desde disco', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.updateTask.mockRejectedValue({
      code: 'CONFLICT',
      message: 'El archivo fue modificado externamente antes de guardar.',
      details: { path: 'tasks/T-001-tarea-de-ejemplo.md', expectedHash: 'hash-001', currentHash: 'otro' },
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('app-task-card') as HTMLElement;
    card.click();
    fixture.detectChanges();

    const tituloInput = fixture.nativeElement.querySelector(
      'input[name="titulo"]',
    ) as HTMLInputElement;
    tituloInput.value = 'Título editado';
    tituloInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Paso 6: guardar con conflicto externo.
    clickButton(fixture.nativeElement, 'Guardar');
    await flushAsync();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(ipc.updateTask).toHaveBeenCalledTimes(1);
    expect(text).toContain('Conflicto');
    expect(text).toContain('Recargar desde disco');
    // El modal permanece abierto y conserva el borrador.
    expect(text).toContain('Editar tarea');
    const after = fixture.nativeElement.querySelector(
      'input[name="titulo"]',
    ) as HTMLInputElement;
    expect(after.value).toBe('Título editado');
  });

  it('muestra el panel de errores y abre el visor raw de solo lectura', async () => {
    const project = makeProject({ errorCount: 2 });
    const invalid = makeError({ code: 'INVALID_FRONTMATTER', message: 'falta cierre' });
    const duplicate = makeError({
      code: 'DUPLICATE_TASK_ID',
      ruta: 'tasks/b.md',
      fileName: 'b.md',
      message: 'id repetido',
      duplicateId: 'T-099',
    });
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([], [invalid, duplicate], project));
    ipc.readTaskRaw.mockResolvedValue('---\nid: T-001\nestado: bloqueada\n---\ncuerpo crudo');

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Archivos con error (2)');
    expect(text).toContain('Frontmatter inválido');
    expect(text).toContain('ID duplicado: T-099');

    // Paso 7: abrir el visor raw desde el panel de errores.
    const viewButtons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).filter((b) => (b as HTMLElement).textContent?.includes('Ver archivo'));
    expect(viewButtons).toHaveLength(2);
    (viewButtons[0] as HTMLButtonElement).click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.readTaskRaw).toHaveBeenCalledWith('p1', 'tasks/roto.md');
    expect(fixture.nativeElement.textContent).toContain('Archivo con error');
    const pre = fixture.nativeElement.querySelector('pre') as HTMLElement;
    expect(pre).not.toBeNull();
    expect(pre.textContent).toContain('cuerpo crudo');
  });

  it('crea una tarea nueva desde el botón Nueva tarea', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: 'p1', theme: 'system' } }));
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.createTask.mockResolvedValue(makeTask({ id: 'T-002', titulo: 'Nueva tarea', ruta: 'tasks/T-002-nueva-tarea.md', fileName: 'T-002-nueva-tarea.md' }));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Nueva tarea');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Nueva tarea');

    const tituloInput = fixture.nativeElement.querySelector(
      'input[name="titulo"]',
    ) as HTMLInputElement;
    tituloInput.value = 'Nueva tarea';
    tituloInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Crear tarea');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.createTask).toHaveBeenCalledWith({
      projectId: 'p1',
      titulo: 'Nueva tarea',
      estado: 'pendiente',
      prioridad: 'media',
    });
  });
});
