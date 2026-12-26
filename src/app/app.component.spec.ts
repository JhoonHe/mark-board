//! Pruebas de flujo integrado de Fase 2 (tarea T-010) y Fase 3 (tarea T-014).
//! Renderizan `AppComponent` con sus componentes hijos reales (`ProjectList`,
//! `KanbanBoard`, `TaskModal`, `PromptModal`), `WorkspaceStore` y `PromptsStore`
//! reales, simulando únicamente la capa IPC (`MarkboardIpcService`).
//! Fase 2: elegir carpeta → listar proyectos → seleccionar → arrastrar tarjeta →
//! abrir modal editar → ver conflicto → ver archivo raw.
//! Fase 3: abrir "Generar prompt" → elegir plantilla → rellenar variables
//! manuales → ver vista previa → copiar, incluyendo sustitución en una sola
//! pasada, llaves no válidas y error NOT_FOUND dentro de la UI.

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
  RenderPromptInput,
  TaskErrorItem,
  TaskItem,
  TemplateSummary,
  WatcherErrorPayload,
  WorkspaceChangedPayload,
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
    listTemplates: vi.fn(),
    renderPrompt: vi.fn(),
    copyToClipboard: vi.fn(),
    pickRootDirectory: vi.fn(),
    onWorkspaceChanged: vi.fn().mockResolvedValue(() => {}),
    onWatcherError: vi.fn().mockResolvedValue(() => {}),
    normalizeAppError: (err: unknown): AppError => real.normalizeAppError(err),
  };
}

type IpcMock = ReturnType<typeof makeIpcMock>;

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function findButton(el: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  );
  expect(btn, `botón "${label}"`).toBeDefined();
  return btn as HTMLButtonElement;
}

function clickButton(el: HTMLElement, label: string): void {
  findButton(el, label).click();
}

function waitDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 320));
}

const TEMPLATE_ARQUITECTO = `Actúa como arquitecto del proyecto **{{proyecto}}**.
Revisa la tarea \`{{id}}\` ({{titulo}}). Lee \`{{ruta}}\` y \`docs/architecture.md\`.

Contexto adicional: {{contexto}}

Entrega solo la decisión de diseño y criterios de verificación concretos.`;

const TEMPLATE_EJECUTOR = `Implementa la tarea \`{{id}}\` ({{titulo}}) en el proyecto **{{proyecto}}**.
Lee \`AGENTS.md\` y \`{{ruta}}\`. Toca únicamente los archivos indicados.

Restricciones: {{restricciones}}

Al finalizar ejecuta las verificaciones indicadas y resume los cambios.`;

function makePromptTemplates(): TemplateSummary[] {
  return [
    {
      id: 'arquitecto',
      fileName: 'arquitecto.md',
      variables: ['proyecto', 'id', 'titulo', 'ruta', 'contexto'],
    },
    {
      id: 'ejecutor',
      fileName: 'ejecutor.md',
      variables: ['proyecto', 'id', 'titulo', 'ruta', 'restricciones'],
    },
  ];
}

/**
 * Simula `render_prompt` de Rust sobre un fixture conocido: resuelve variables
 * automáticas desde el índice y las manuales desde `values`, en una sola
 * pasada y dejando literales las llaves con sintaxis inválida.
 */
async function renderPromptWithFixture(
  input: RenderPromptInput,
  project: ProjectSummary,
  task: TaskItem,
  templateTexts: Record<string, string> = {
    arquitecto: TEMPLATE_ARQUITECTO,
    ejecutor: TEMPLATE_EJECUTOR,
  },
): Promise<string> {
  const text = templateTexts[input.templateId];
  if (text === undefined) {
    throw {
      code: 'NOT_FOUND',
      message: 'recurso no encontrado: template',
      details: { target: 'template' },
    };
  }

  const automatic: Record<string, string> = {
    proyecto: project.nombre,
    id: task.id,
    titulo: task.titulo,
    ruta: task.ruta,
  };

  return text.replace(/\{\{([a-z0-9_]+)\}\}/g, (match: string, name: string) => {
    if (Object.prototype.hasOwnProperty.call(automatic, name)) {
      return automatic[name];
    }
    const value = input.values[name];
    if (typeof value !== 'string' || value.trim() === '') {
      throw {
        code: 'INVALID_INPUT',
        message: `valor de '${name}' no proporcionado o vacío`,
        details: {
          field: `values.${name}`,
          reason: `valor de '${name}' no proporcionado o vacío`,
        },
      };
    }
    return value;
  });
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
    localStorage.clear();
    document.documentElement.classList.remove('dark');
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

  it('abre Generar prompt, elige plantilla, rellena variables, ve la vista previa y copia (Fase 3)', async () => {
    const project = makeProject({ nombre: 'Generador de Videos', dirName: 'p1' });
    const task = makeTask({
      id: 'T-001',
      titulo: 'Pipeline de render',
      ruta: 'tasks/T-001-pipeline-de-render.md',
      fileName: 'T-001-pipeline-de-render.md',
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.listTemplates.mockResolvedValue(makePromptTemplates());
    ipc.renderPrompt.mockImplementation((input: RenderPromptInput) =>
      renderPromptWithFixture(input, project, task),
    );
    ipc.copyToClipboard.mockResolvedValue(undefined);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // Abrir "Generar prompt" desde el header con proyecto y tarea cargados.
    clickButton(fixture.nativeElement, 'Generar prompt');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.listTemplates).toHaveBeenCalledTimes(1);
    const templateSelect = fixture.nativeElement.querySelector(
      'select[name="templateId"]',
    ) as HTMLSelectElement;
    const taskSelect = fixture.nativeElement.querySelector(
      'select[name="taskId"]',
    ) as HTMLSelectElement;
    expect(templateSelect.value).toBe('arquitecto');
    expect(Array.from(templateSelect.options).map((o) => o.value)).toEqual([
      'arquitecto',
      'ejecutor',
    ]);
    expect(taskSelect.value).toBe('T-001');

    // Variables reservadas nunca aparecen en el formulario manual.
    expect(fixture.nativeElement.querySelector('input[name="proyecto"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="id"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="titulo"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="ruta"]')).toBeNull();

    // Con la variable manual vacía, Copiar está deshabilitado.
    expect(findButton(fixture.nativeElement, 'Copiar').disabled).toBe(true);

    // Elegir la plantilla `ejecutor`.
    templateSelect.value = 'ejecutor';
    templateSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const restrictionsInput = fixture.nativeElement.querySelector(
      'input[name="restricciones"]',
    ) as HTMLInputElement;
    expect(restrictionsInput).not.toBeNull();
    expect(findButton(fixture.nativeElement, 'Copiar').disabled).toBe(true);

    // Rellenar la variable manual y esperar el render con debounce.
    restrictionsInput.value = 'solo src/app';
    restrictionsInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await waitDebounce();
    fixture.detectChanges();

    expect(ipc.renderPrompt).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      templateId: 'ejecutor',
      values: { restricciones: 'solo src/app' },
    });

    const pre = fixture.nativeElement.querySelector('pre') as HTMLElement;
    expect(pre).not.toBeNull();
    const preview = pre.textContent ?? '';
    expect(preview).toContain('Generador de Videos');
    expect(preview).toContain('T-001');
    expect(preview).toContain('Pipeline de render');
    expect(preview).toContain('tasks/T-001-pipeline-de-render.md');
    expect(preview).toContain('solo src/app');
    expect(preview).not.toContain('\\');
    expect(preview).not.toContain('{{');

    // Copiar: el botón se habilita y el portapapeles recibe el prompt final.
    const copyButton = findButton(fixture.nativeElement, 'Copiar');
    expect(copyButton.disabled).toBe(false);
    copyButton.click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.copyToClipboard).toHaveBeenCalledTimes(1);
    const clipboardText = ipc.copyToClipboard.mock.calls[0][0] as string;
    expect(clipboardText).toBe(preview);
    expect(clipboardText).not.toContain('{{');
    expect(fixture.nativeElement.textContent).toContain('Copiado');
  });

  it('no re-expande un valor de usuario que contiene {{otra}} (sustitución en una sola pasada)', async () => {
    const project = makeProject({ nombre: 'Generador de Videos' });
    const task = makeTask({
      id: 'T-001',
      titulo: 'Pipeline de render',
      ruta: 'tasks/T-001-pipeline-de-render.md',
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.listTemplates.mockResolvedValue(makePromptTemplates().filter((t) => t.id === 'arquitecto'));
    ipc.renderPrompt.mockImplementation((input: RenderPromptInput) =>
      renderPromptWithFixture(input, project, task),
    );
    ipc.copyToClipboard.mockResolvedValue(undefined);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Generar prompt');
    await flushAsync();
    fixture.detectChanges();

    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    contextInput.value = 'lee {{ruta}} y {{otra}} sin expandir';
    contextInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await waitDebounce();
    fixture.detectChanges();

    const preview = (fixture.nativeElement.querySelector('pre') as HTMLElement).textContent ?? '';
    expect(preview).toContain('Contexto adicional: lee {{ruta}} y {{otra}} sin expandir');
    // El {{ruta}} dentro del valor manual no se sustituye por la ruta real.
    expect(preview).not.toContain('lee tasks/T-001-pipeline-de-render.md');

    const copyButton = findButton(fixture.nativeElement, 'Copiar');
    expect(copyButton.disabled).toBe(false);
    copyButton.click();
    await flushAsync();
    fixture.detectChanges();

    const clipboardText = ipc.copyToClipboard.mock.calls[0][0] as string;
    expect(clipboardText).toContain('lee {{ruta}} y {{otra}} sin expandir');
  });

  it('deja literales las variables no válidas y no las pide en el formulario', async () => {
    const project = makeProject({ nombre: 'Generador de Videos' });
    const task = makeTask({ ruta: 'tasks/T-001-tarea-de-ejemplo.md' });
    const literalText = '{{proyecto}} | {{}} | {{Nombre}} | {{dos palabras}} | {{contexto}}';
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.listTemplates.mockResolvedValue([
      { id: 'literal', fileName: 'literal.md', variables: ['proyecto', 'contexto'] },
    ]);
    ipc.renderPrompt.mockImplementation((input: RenderPromptInput) =>
      renderPromptWithFixture(input, project, task, { literal: literalText }),
    );

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Generar prompt');
    await flushAsync();
    fixture.detectChanges();

    // Solo la variable válida y manual `contexto` se solicita en el formulario.
    expect(fixture.nativeElement.querySelector('input[name="contexto"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="Nombre"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="dos palabras"]')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('input[type="text"]')).toHaveLength(1);

    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    contextInput.value = 'ok';
    contextInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await waitDebounce();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('INVALID_INPUT');
    const preview = (fixture.nativeElement.querySelector('pre') as HTMLElement).textContent ?? '';
    expect(preview).toBe('Generador de Videos | {{}} | {{Nombre}} | {{dos palabras}} | ok');
  });

  it('registra los listeners del watcher al inicializar y ejecuta unlisten al destruir', async () => {
    const unlistenWorkspace = vi.fn();
    const unlistenWatcher = vi.fn();
    ipc.onWorkspaceChanged.mockResolvedValue(unlistenWorkspace);
    ipc.onWatcherError.mockResolvedValue(unlistenWatcher);
    ipc.getAppConfig.mockResolvedValue(makeConfig());
    ipc.scanWorkspace.mockResolvedValue([]);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.onWorkspaceChanged).toHaveBeenCalledTimes(1);
    expect(ipc.onWatcherError).toHaveBeenCalledTimes(1);

    fixture.destroy();

    expect(unlistenWorkspace).toHaveBeenCalledTimes(1);
    expect(unlistenWatcher).toHaveBeenCalledTimes(1);
  });

  it('actualiza el tablero automáticamente ante workspace-changed incremental sin pulsar Reescanear', async () => {
    const project = makeProject();
    const task = makeTask({ estado: 'pendiente' });
    const updatedProject = makeProject({
      nombre: 'Proyecto 1 Renombrado',
      taskCounts: { pendiente: 0, enCurso: 0, enRevision: 0, hecha: 1 },
    });
    const updatedTask = makeTask({ estado: 'hecha', hash: 'hash-002' });

    let onWorkspaceChanged!: (payload: WorkspaceChangedPayload) => void;
    ipc.onWorkspaceChanged.mockImplementation((handler) => {
      onWorkspaceChanged = handler;
      return Promise.resolve(() => {});
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(onWorkspaceChanged).toBeDefined();
    expect(store.tasks()[0]?.estado).toBe('pendiente');
    expect(board(fixture).tasksByStatus().pendiente.map((t) => t.id)).toEqual(['T-001']);
    expect(board(fixture).tasksByStatus().hecha).toEqual([]);
    const scansBefore = ipc.scanWorkspace.mock.calls.length;

    // El índice de Rust ya actualizado responde con la tarea en `hecha`.
    ipc.listProjects.mockResolvedValue([updatedProject]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([updatedTask], [], updatedProject));

    onWorkspaceChanged({
      kind: 'incremental',
      affectedProjects: ['p1'],
    });
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    // Refresco automático: list_projects + get_project_tasks, sin scan_workspace.
    expect(ipc.listProjects).toHaveBeenCalledTimes(1);
    expect(ipc.getProjectTasks).toHaveBeenCalledTimes(2);
    expect(ipc.scanWorkspace).toHaveBeenCalledTimes(scansBefore);

    expect(store.tasks()).toHaveLength(1);
    expect(store.tasks()[0]?.estado).toBe('hecha');
    expect(store.projects()[0]?.taskCounts).toEqual({
      pendiente: 0,
      enCurso: 0,
      enRevision: 0,
      hecha: 1,
    });
    // La barra lateral refleja el nombre actualizado del proyecto.
    expect(store.projects()[0]?.nombre).toBe('Proyecto 1 Renombrado');
    expect(fixture.nativeElement.textContent).toContain('Proyecto 1 Renombrado');
    // El tablero se movió solo de `pendiente` a `hecha` y no aparece ningún error.
    expect(board(fixture).tasksByStatus().pendiente).toEqual([]);
    expect(board(fixture).tasksByStatus().hecha.map((t) => t.id)).toEqual(['T-001']);
    expect(store.error()).toBeNull();
    expect(store.conflict()).toBeNull();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('muestra el banner role=alert de watcher-error y Cerrar lo oculta', async () => {
    let onWatcherError!: (payload: WatcherErrorPayload) => void;
    ipc.onWatcherError.mockImplementation((handler) => {
      onWatcherError = handler;
      return Promise.resolve(() => {});
    });
    ipc.getAppConfig.mockResolvedValue(makeConfig());
    ipc.scanWorkspace.mockResolvedValue([]);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(onWatcherError).toBeDefined();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();

    onWatcherError({ message: 'error del watcher: acceso denegado' });
    fixture.detectChanges();

    const alert = fixture.nativeElement.querySelector('[role="alert"]') as HTMLElement;
    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain('error del watcher: acceso denegado');
    expect(store.watcherError()).toBe('error del watcher: acceso denegado');

    clickButton(alert, 'Cerrar');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(store.watcherError()).toBeNull();
  });

  it('un refresco automático no cierra el modal de edición ni pisa el borrador', async () => {
    const project = makeProject();
    const task = makeTask({ titulo: 'Título original', estado: 'pendiente' });
    const refreshedTask = makeTask({
      titulo: 'Cambio externo',
      estado: 'en_curso',
      hash: 'hash-externo',
    });
    const refreshedProject = makeProject({
      taskCounts: { pendiente: 0, enCurso: 1, enRevision: 0, hecha: 0 },
    });

    let onWorkspaceChanged!: (payload: WorkspaceChangedPayload) => void;
    ipc.onWorkspaceChanged.mockImplementation((handler) => {
      onWorkspaceChanged = handler;
      return Promise.resolve(() => {});
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // Abrir el modal de edición y escribir un borrador sin guardar.
    const card = fixture.nativeElement.querySelector('app-task-card') as HTMLElement;
    card.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Editar tarea');

    const tituloInput = fixture.nativeElement.querySelector(
      'input[name="titulo"]',
    ) as HTMLInputElement;
    tituloInput.value = 'Borrador local';
    tituloInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Cambio externo mientras el modal sigue abierto.
    ipc.listProjects.mockResolvedValue([refreshedProject]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([refreshedTask], [], refreshedProject));
    onWorkspaceChanged({
      kind: 'incremental',
      affectedProjects: ['p1'],
    });
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    // El tablero/estado se refresca detrás, pero el modal y su borrador siguen abiertos.
    expect(ipc.listProjects).toHaveBeenCalledTimes(1);
    expect(store.tasks()[0]?.titulo).toBe('Cambio externo');
    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Editar tarea');
    const after = fixture.nativeElement.querySelector(
      'input[name="titulo"]',
    ) as HTMLInputElement;
    expect(after.value).toBe('Borrador local');
  });

  it('muestra NOT_FOUND al renderizar una tarea inexistente sin romper la UI', async () => {
    const project = makeProject({ nombre: 'Generador de Videos' });
    const task = makeTask({ ruta: 'tasks/T-001-tarea-de-ejemplo.md' });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.listTemplates.mockResolvedValue(makePromptTemplates().filter((t) => t.id === 'arquitecto'));
    ipc.renderPrompt.mockRejectedValue({
      code: 'NOT_FOUND',
      message: 'recurso no encontrado: task',
      details: { target: 'task' },
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    clickButton(fixture.nativeElement, 'Generar prompt');
    await flushAsync();
    fixture.detectChanges();

    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    contextInput.value = 'contexto válido';
    contextInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await waitDebounce();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('NOT_FOUND');
    expect(text).toContain('recurso no encontrado: task');
    // El modal sigue abierto y la app principal permanece operativa.
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(text).toContain('MarkBoard');
    expect(text).toContain('T-001');

    clickButton(fixture.nativeElement, 'Cerrar');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('T-001');
    expect(fixture.nativeElement.textContent).toContain('Tarea de ejemplo');
  });

  describe('tema claro/oscuro', () => {
    function createFixtureWithStoredTheme(stored: string | null): ComponentFixture<AppComponent> {
      localStorage.clear();
      document.documentElement.classList.remove('dark');
      if (stored !== null) {
        localStorage.setItem('markboard-theme', stored);
      }
      ipc.getAppConfig.mockResolvedValue(makeConfig());
      ipc.scanWorkspace.mockResolvedValue([]);
      const themedFixture = TestBed.createComponent(AppComponent);
      themedFixture.detectChanges();
      return themedFixture;
    }

    it('arranca en oscuro por defecto y alterna entre oscuro y claro guardando en localStorage', async () => {
      fixture.destroy();
      const themed = createFixtureWithStoredTheme(null);
      await flushAsync();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(true);
      const toLight = themed.nativeElement.querySelector(
        'button[aria-label="Cambiar a tema claro"]',
      ) as HTMLButtonElement | null;
      expect(toLight).not.toBeNull();
      expect(toLight?.textContent).toContain('Claro');

      toLight!.click();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(localStorage.getItem('markboard-theme')).toBe('light');
      const toDark = themed.nativeElement.querySelector(
        'button[aria-label="Cambiar a tema oscuro"]',
      ) as HTMLButtonElement | null;
      expect(toDark).not.toBeNull();
      expect(toDark?.textContent).toContain('Oscuro');

      toDark!.click();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(localStorage.getItem('markboard-theme')).toBe('dark');
      themed.destroy();
    });

    it('restaura la preferencia clara guardada al iniciar', async () => {
      fixture.destroy();
      const themed = createFixtureWithStoredTheme('light');
      await flushAsync();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(
        themed.nativeElement.querySelector('button[aria-label="Cambiar a tema oscuro"]'),
      ).not.toBeNull();
      themed.destroy();
    });

    it('restaura la preferencia oscura guardada al iniciar', async () => {
      fixture.destroy();
      const themed = createFixtureWithStoredTheme('dark');
      await flushAsync();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(
        themed.nativeElement.querySelector('button[aria-label="Cambiar a tema claro"]'),
      ).not.toBeNull();
      themed.destroy();
    });
  });
});
