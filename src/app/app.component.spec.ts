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
    creado: null,
    dirName: 'p1',
    projectMdHash: 'hash-project-md',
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
    comentarios: [],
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
    listTemplates: vi.fn().mockResolvedValue([]),
    renderPrompt: vi.fn(),
    copyToClipboard: vi.fn().mockResolvedValue(undefined),
    pickRootDirectory: vi.fn(),
    inspectProjectDir: vi.fn(),
    createProjectMd: vi.fn(),
    updateProjectMd: vi.fn(),
    deleteProjectDir: vi.fn(),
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

const TEMPLATE_OPENCODE = `Trabaja en el proyecto **{{proyecto}}**.
Implementa \`{{id}}\` — {{titulo}}. Lee \`{{ruta}}\` antes de editar.
Verifica los cambios y resume el resultado.`;
const TEMPLATE_REVISOR = `Revisa \`{{ruta}}\` ({{id}} — {{titulo}}) en **{{proyecto}}** y reporta hallazgos.`;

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

function makeActiveTemplates(): TemplateSummary[] {
  return [
    {
      id: 'opencode-implementar',
      fileName: 'opencode-implementar.md',
      variables: ['proyecto', 'id', 'titulo', 'ruta'],
    },
    {
      id: 'revisor',
      fileName: 'revisor.md',
      variables: ['proyecto', 'id', 'titulo', 'ruta'],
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
    'opencode-implementar': TEMPLATE_OPENCODE,
    revisor: TEMPLATE_REVISOR,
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
    expect(fixture.nativeElement.textContent).toContain('MarkBoard');
    expect(fixture.nativeElement.textContent).toContain('Sin carpeta');
    expect(fixture.nativeElement.textContent).toContain('Elige una carpeta raíz');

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
    // Header con breadcrumb del proyecto activo e indicador del watcher.
    expect(fixture.nativeElement.textContent).toContain('Proyecto 1');
    expect(fixture.nativeElement.textContent).toContain('En directo');
    // La tarjeta no muestra `creada` en la columna; el pie es discreto.
    const cardText = (fixture.nativeElement.querySelector('app-task-card') as HTMLElement).textContent ?? '';
    expect(cardText).not.toContain('Creada:');
    expect(cardText).toContain('# T-001 · markdown');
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

  it('copia el prompt de una tarjeta con la plantilla activa por defecto y muestra check + toast', async () => {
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
    ipc.listTemplates.mockResolvedValue(makeActiveTemplates());
    ipc.renderPrompt.mockImplementation((input: RenderPromptInput) =>
      renderPromptWithFixture(input, project, task),
    );

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // Header: selector de plantilla activa y sin botón global "Generar prompt".
    const templateSelect = fixture.nativeElement.querySelector(
      'select[name="activeTemplateId"]',
    ) as HTMLSelectElement;
    expect(templateSelect).not.toBeNull();
    expect(templateSelect.value).toBe('opencode-implementar');
    expect(Array.from(templateSelect.options).map((o) => o.value)).toEqual([
      'opencode-implementar',
      'revisor',
    ]);
    expect(fixture.nativeElement.textContent).toContain('Plantilla activa:');
    expect(fixture.nativeElement.textContent).not.toContain('Generar prompt');

    // La tarjeta expone el tooltip con la plantilla activa.
    const card = fixture.nativeElement.querySelector('app-task-card') as HTMLElement;
    const copyButton = card.querySelector(
      'button[aria-label="Copiar prompt (opencode-implementar)"]',
    ) as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();
    copyButton!.click();
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.renderPrompt).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      templateId: 'opencode-implementar',
      values: {},
    });
    expect(ipc.copyToClipboard).toHaveBeenCalledTimes(1);
    const copiedText = ipc.copyToClipboard.mock.calls[0][0] as string;
    expect(copiedText).toContain('Generador de Videos');
    expect(copiedText).toContain('T-001');
    expect(copiedText).toContain('Pipeline de render');
    expect(copiedText).toContain('tasks/T-001-pipeline-de-render.md');

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Prompt copiado para T-001 (opencode-implementar)');
    const checkedButton = card.querySelector(
      'button[aria-label="Copiar prompt (opencode-implementar)"]',
    ) as HTMLButtonElement | null;
    expect(checkedButton?.className).toContain('text-emerald-600');
  });

  it('usa la plantilla elegida en el header al copiar el prompt de una tarjeta', async () => {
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
    ipc.listTemplates.mockResolvedValue(makeActiveTemplates());
    ipc.renderPrompt.mockImplementation((input: RenderPromptInput) =>
      renderPromptWithFixture(input, project, task),
    );

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const templateSelect = fixture.nativeElement.querySelector(
      'select[name="activeTemplateId"]',
    ) as HTMLSelectElement;
    templateSelect.value = 'revisor';
    templateSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const copyButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Copiar prompt (revisor)"]',
    ) as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();
    copyButton!.click();
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.renderPrompt).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      templateId: 'revisor',
      values: {},
    });
    expect(fixture.nativeElement.textContent).toContain('Prompt copiado para T-001 (revisor)');
  });

  it('deshabilita el selector sin plantillas y avisa al intentar copiar el prompt', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.listTemplates.mockResolvedValue([]);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const templateSelect = fixture.nativeElement.querySelector(
      'select[name="activeTemplateId"]',
    ) as HTMLSelectElement;
    expect(templateSelect.disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Sin plantillas');

    const copyButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Copiar prompt (sin plantilla)"]',
    ) as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();
    copyButton!.click();
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.renderPrompt).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain(
      'No se pudo copiar el prompt de T-001: no hay plantilla activa',
    );
  });

  it('muestra un toast de error si falla el render al copiar el prompt sin romper la UI', async () => {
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
    ipc.listTemplates.mockResolvedValue(makeActiveTemplates());
    ipc.renderPrompt.mockRejectedValue({
      code: 'NOT_FOUND',
      message: 'recurso no encontrado: task',
      details: { target: 'task' },
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const copyButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Copiar prompt (opencode-implementar)"]',
    ) as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();
    copyButton!.click();
    await flushAsync();
    await flushAsync();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('No se pudo copiar el prompt de T-001');
    expect(text).toContain('recurso no encontrado: task');
    expect(ipc.copyToClipboard).not.toHaveBeenCalled();
    expect(text).toContain('MarkBoard');
    expect(text).toContain('T-001');
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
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

  it('aprueba una tarea en revisión con un clic y la marca como hecha', async () => {
    const project = makeProject();
    const task = makeTask({ estado: 'en_revision', hash: 'hash-001' });
    const approved = makeTask({ estado: 'hecha', hash: 'hash-002' });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.updateTaskStatus.mockResolvedValue(approved);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const approveButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Aprobar y marcar como hecha"]',
    ) as HTMLButtonElement | null;
    expect(approveButton).not.toBeNull();
    approveButton!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.updateTaskStatus).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      expectedHash: 'hash-001',
      estado: 'hecha',
    });
    expect(store.tasks()[0]?.estado).toBe('hecha');
    expect(board(fixture).tasksByStatus().hecha.map((t) => t.id)).toEqual(['T-001']);
    expect(board(fixture).tasksByStatus().en_revision).toEqual([]);
  });

  it('abre el visor raw de un archivo válido desde el menú Ver archivo de la tarjeta', async () => {
    const project = makeProject();
    const task = makeTask();
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([task], [], project));
    ipc.readTaskRaw.mockResolvedValue('---\nid: T-001\n---\ncuerpo del archivo');

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const menuButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Más acciones"]',
    ) as HTMLButtonElement | null;
    expect(menuButton).not.toBeNull();
    menuButton!.click();
    fixture.detectChanges();

    const viewFileButton = Array.from(
      fixture.nativeElement.querySelectorAll('app-task-card button'),
    ).find((b) => (b as HTMLElement).textContent?.includes('Ver archivo')) as
      | HTMLButtonElement
      | undefined;
    expect(viewFileButton).toBeDefined();
    viewFileButton!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.readTaskRaw).toHaveBeenCalledWith('p1', 'tasks/T-001-tarea-de-ejemplo.md');
    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('cuerpo del archivo');
    expect(dialog?.querySelector('input')).toBeNull();
  });

  it('copia la ruta relativa desde el menú de la tarjeta y muestra un toast', async () => {
    const project = makeProject();
    const task = makeTask();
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

    const menuButton = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Más acciones"]',
    ) as HTMLButtonElement | null;
    menuButton!.click();
    fixture.detectChanges();

    const copyPathButton = Array.from(
      fixture.nativeElement.querySelectorAll('app-task-card button'),
    ).find((b) => (b as HTMLElement).textContent?.includes('Copiar ruta')) as
      | HTMLButtonElement
      | undefined;
    expect(copyPathButton).toBeDefined();
    copyPathButton!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.copyToClipboard).toHaveBeenCalledWith('tasks/T-001-tarea-de-ejemplo.md');
    expect(fixture.nativeElement.textContent).toContain(
      'Ruta copiada: tasks/T-001-tarea-de-ejemplo.md',
    );
  });

  it('muestra Elegir carpeta en el sidebar y Reescanear junto a En directo con spinner e indicador inline', async () => {
    const project = makeProject();
    const task = makeTask();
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

    const header = fixture.nativeElement.querySelector('header') as HTMLElement;
    expect(header.textContent).not.toContain('Elegir carpeta');
    expect(header.textContent).not.toContain('Reescanear');
    expect(header.textContent).toContain('En directo');

    const chooseBtn = fixture.nativeElement.querySelector(
      'aside button[aria-label="Elegir carpeta raíz"]',
    ) as HTMLButtonElement | null;
    expect(chooseBtn).not.toBeNull();
    expect(chooseBtn?.title).toBe('Elegir carpeta raíz');
    expect(chooseBtn?.textContent?.trim()).toBe('');
    expect(chooseBtn?.querySelector('svg')).not.toBeNull();

    const rescanBtn = header.querySelector(
      'button[aria-label="Reescanear tareas"]',
    ) as HTMLButtonElement | null;
    expect(rescanBtn).not.toBeNull();
    expect(rescanBtn?.title).toBe('Reescanear tareas');
    expect(rescanBtn?.textContent?.trim()).toBe('');

    rescanBtn!.click();
    fixture.detectChanges();
    expect(rescanBtn!.disabled).toBe(true);
    expect(rescanBtn!.getAttribute('aria-busy')).toBe('true');
    expect(
      rescanBtn!.querySelector('app-icon')?.classList.contains('animate-spin'),
    ).toBe(true);
    expect(header.textContent).toContain('Actualizando...');

    await new Promise((resolve) => setTimeout(resolve, 450));
    await flushAsync();
    fixture.detectChanges();

    expect(rescanBtn!.disabled).toBe(false);
    expect(rescanBtn!.getAttribute('aria-busy')).toBe('false');
    expect(
      rescanBtn!.querySelector('app-icon')?.classList.contains('animate-spin'),
    ).toBe(false);
    expect(header.textContent).toContain('Tablero actualizado');
    expect(header.textContent).not.toContain('Actualizando...');
    expect(
      fixture.nativeElement.querySelector('.fixed.bottom-4.right-4'),
    ).toBeNull();
  });

  it('filtra tarjetas en tiempo real desde el header y limpia con el botón x', async () => {
    const project = makeProject();
    const taskA = makeTask({
      id: 'T-001',
      titulo: 'Diseñar tablero',
      estado: 'pendiente',
      ruta: 'tasks/T-001-disenar-tablero.md',
      fileName: 'T-001-disenar-tablero.md',
    });
    const taskB = makeTask({
      id: 'T-002',
      titulo: 'Pipeline de render',
      estado: 'en_curso',
      ruta: 'tasks/T-002-pipeline-de-render.md',
      fileName: 'T-002-pipeline-de-render.md',
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'p1', theme: 'system' },
      }),
    );
    ipc.scanWorkspace.mockResolvedValue([project]);
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([taskA, taskB], [], project));

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('app-task-card')).toHaveLength(2);

    const filterInput = fixture.nativeElement.querySelector(
      'header input[name="quickFilter"]',
    ) as HTMLInputElement;
    expect(filterInput).not.toBeNull();
    expect(filterInput.placeholder).toBe('Filtrar por ID o título...');

    filterInput.value = 'render';
    filterInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    let cards = fixture.nativeElement.querySelectorAll('app-task-card') as NodeListOf<HTMLElement>;
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('T-002');

    const clearButton = fixture.nativeElement.querySelector(
      'header button[aria-label="Limpiar filtro"]',
    ) as HTMLButtonElement | null;
    expect(clearButton).not.toBeNull();
    clearButton!.click();
    fixture.detectChanges();

    cards = fixture.nativeElement.querySelectorAll('app-task-card');
    expect(cards).toHaveLength(2);
    expect(filterInput.value).toBe('');
    // El filtro es solo de UI: no se invoca ninguna escritura IPC.
    expect(ipc.updateTask).not.toHaveBeenCalled();
    expect(ipc.updateTaskStatus).not.toHaveBeenCalled();
    expect(store.tasks()).toHaveLength(2);
  });

  it('abre la ayuda desde el pie del sidebar, copia el ejemplo y cierra con Cerrar', async () => {
    ipc.getAppConfig.mockResolvedValue(makeConfig());
    ipc.scanWorkspace.mockResolvedValue([]);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const helpButton = fixture.nativeElement.querySelector(
      'aside footer button[aria-label="Cómo configurar un proyecto"]',
    ) as HTMLButtonElement | null;
    expect(helpButton).not.toBeNull();
    expect(helpButton?.title).toBe('Cómo configurar un proyecto');
    expect(helpButton?.textContent?.trim()).toBe('');
    expect(helpButton?.querySelector('svg')).not.toBeNull();

    // Vive en el pie fijo del sidebar, junto al toggle de tema.
    const themeButton = fixture.nativeElement.querySelector(
      'aside footer button[aria-label="Cambiar a tema claro"]',
    ) as HTMLButtonElement | null;
    expect(themeButton).not.toBeNull();
    expect(helpButton?.parentElement).toBe(themeButton?.parentElement);

    helpButton!.click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-label')).toBe('Cómo configurar un proyecto');
    expect(dialog?.textContent).toContain('Estructura de carpetas');
    expect(dialog?.textContent).toContain('tasks/T-001-ejemplo.md');
    expect(dialog?.textContent).toContain('estado: pendiente');
    expect(dialog?.textContent).toContain('## Comentarios');

    clickButton(dialog!, 'Copiar ejemplo');
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.copyToClipboard).toHaveBeenCalledTimes(1);
    expect(ipc.copyToClipboard.mock.calls[0][0]).toContain('id: T-001');
    expect(ipc.copyToClipboard.mock.calls[0][0]).toContain('prioridad: media');
    expect(fixture.nativeElement.textContent).toContain('Ejemplo de tarea copiado');

    clickButton(dialog!, 'Cerrar');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
  });

  it('crea project.md desde la ayuda, reescanea, selecciona el proyecto y abre Nueva tarea', async () => {
    const createdProject = makeProject({
      id: 'nuevo',
      nombre: 'Nuevo Proyecto',
      dirName: 'nuevo',
    });
    ipc.getAppConfig.mockResolvedValue(
      makeConfig({ rootDir: ROOT, uiPrefs: { selectedProjectId: null, theme: 'system' } }),
    );
    ipc.scanWorkspace.mockResolvedValueOnce([]).mockResolvedValueOnce([createdProject]);
    ipc.updateUiPrefs.mockResolvedValue(
      makeConfig({
        rootDir: ROOT,
        uiPrefs: { selectedProjectId: 'nuevo', theme: 'system' },
      }),
    );
    ipc.getProjectTasks.mockResolvedValue(makeTasksResult([], [], createdProject));
    ipc.pickRootDirectory.mockResolvedValue(`${ROOT}\\nuevo`);
    ipc.inspectProjectDir.mockResolvedValue({
      dirName: 'nuevo',
      projectMdExists: false,
      tasksDirExists: false,
      tasksDirs: [],
    });
    ipc.createProjectMd.mockResolvedValue({
      dirPath: `${ROOT}\\nuevo`,
      dirName: 'nuevo',
      nombre: 'Nuevo Proyecto',
      createdTasksDir: true,
      overwritten: false,
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const helpButton = fixture.nativeElement.querySelector(
      'aside footer button[aria-label="Cómo configurar un proyecto"]',
    ) as HTMLButtonElement;
    helpButton.click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    clickButton(dialog, 'Crear project.md');
    await flushAsync();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const nameInput = dialog.querySelector('input[name="nombre"]') as HTMLInputElement;
    expect(nameInput.value).toBe('nuevo');
    nameInput.value = 'Nuevo Proyecto';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    clickButton(dialog, 'Crear project.md');
    await flushAsync();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.createProjectMd).toHaveBeenCalledWith({
      dirPath: `${ROOT}\\nuevo`,
      nombre: 'Nuevo Proyecto',
      descripcion: null,
      creado: null,
      createTasksDir: true,
      overwrite: false,
    });
    expect(ipc.scanWorkspace).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain(
      'Proyecto «Nuevo Proyecto» creado. Crea su primera tarea.',
    );
    expect(fixture.nativeElement.textContent).toContain('Crear tarea');
    expect(fixture.nativeElement.querySelector('app-project-list')?.textContent).toContain(
      'Nuevo Proyecto',
    );
  });

  it('abre el asistente de nuevo proyecto desde el botón visible del sidebar', async () => {
    ipc.getAppConfig.mockResolvedValue(makeConfig());
    ipc.scanWorkspace.mockResolvedValue([]);
    ipc.pickRootDirectory.mockResolvedValue(null);

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const newProjectButton = fixture.nativeElement.querySelector(
      'aside button[aria-label="Nuevo proyecto (crear project.md)"]',
    ) as HTMLButtonElement | null;
    expect(newProjectButton).not.toBeNull();

    newProjectButton!.click();
    await flushAsync();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(ipc.pickRootDirectory).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[role="dialog"]')?.textContent).toContain(
      'Estructura de carpetas',
    );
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
      // El toggle de tema vive en el pie fijo del sidebar, no en el header.
      expect(
        themed.nativeElement.querySelector('header button[aria-label^="Cambiar a tema"]'),
      ).toBeNull();
      const toLight = themed.nativeElement.querySelector(
        'aside footer button[aria-label="Cambiar a tema claro"]',
      ) as HTMLButtonElement | null;
      expect(toLight).not.toBeNull();
      expect(toLight?.getAttribute('title')).toBe('Cambiar tema');
      expect(toLight?.textContent?.trim()).toBe('');
      expect(toLight?.querySelector('svg')).not.toBeNull();
      // El pie está separado por un borde superior sutil.
      expect(
        (toLight?.parentElement as HTMLElement)?.className,
      ).toContain('border-t');

      toLight!.click();
      themed.detectChanges();

      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(localStorage.getItem('markboard-theme')).toBe('light');
      const toDark = themed.nativeElement.querySelector(
        'aside footer button[aria-label="Cambiar a tema oscuro"]',
      ) as HTMLButtonElement | null;
      expect(toDark).not.toBeNull();
      expect(toDark?.getAttribute('title')).toBe('Cambiar tema');
      expect(toDark?.textContent?.trim()).toBe('');
      expect(toDark?.querySelector('svg')).not.toBeNull();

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
        themed.nativeElement.querySelector(
          'aside footer button[aria-label="Cambiar a tema oscuro"]',
        ),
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
        themed.nativeElement.querySelector(
          'aside footer button[aria-label="Cambiar a tema claro"]',
        ),
      ).not.toBeNull();
      themed.destroy();
    });
  });

  describe('zoom estilo VS Code', () => {
    function pressKey(init: KeyboardEventInit): KeyboardEvent {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      document.dispatchEvent(event);
      return event;
    }

    async function initEmpty(): Promise<void> {
      ipc.getAppConfig.mockResolvedValue(makeConfig());
      ipc.scanWorkspace.mockResolvedValue([]);
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();
    }

    it('aplica 100% al iniciar y responde a Ctrl + +, Ctrl + -, Ctrl + 0 y sus teclas numéricas', async () => {
      await initEmpty();

      expect(document.documentElement.style.zoom).toBe('1');

      const plus = pressKey({ key: '+', code: 'Equal', ctrlKey: true });
      fixture.detectChanges();
      expect(plus.defaultPrevented).toBe(true);
      expect(document.documentElement.style.zoom).toBe('1.1');
      expect(localStorage.getItem('markboard_zoom_level')).toBe('1.1');
      expect(fixture.nativeElement.textContent).toContain('110%');

      pressKey({ key: '+', code: 'NumpadAdd', ctrlKey: true });
      fixture.detectChanges();
      expect(document.documentElement.style.zoom).toBe('1.2');

      const minus = pressKey({ key: '-', code: 'NumpadSubtract', ctrlKey: true });
      fixture.detectChanges();
      expect(minus.defaultPrevented).toBe(true);
      expect(document.documentElement.style.zoom).toBe('1.1');

      pressKey({ key: '-', code: 'Minus', ctrlKey: true });
      fixture.detectChanges();
      expect(document.documentElement.style.zoom).toBe('1');

      pressKey({ key: '+', code: 'Equal', ctrlKey: true });
      pressKey({ key: '+', code: 'Equal', ctrlKey: true });
      fixture.detectChanges();
      expect(document.documentElement.style.zoom).toBe('1.2');

      const reset = pressKey({ key: 'Insert', code: 'Numpad0', ctrlKey: true });
      fixture.detectChanges();
      expect(reset.defaultPrevented).toBe(true);
      expect(document.documentElement.style.zoom).toBe('1');
      expect(localStorage.getItem('markboard_zoom_level')).toBe('1');
      expect(fixture.nativeElement.textContent).toContain('100%');
    });

    it('limita el zoom al rango 70%-150% en pasos de 0.1', async () => {
      await initEmpty();

      for (let i = 0; i < 20; i += 1) {
        pressKey({ key: '=', code: 'Equal', ctrlKey: true });
      }
      fixture.detectChanges();
      expect(document.documentElement.style.zoom).toBe('1.5');
      expect(localStorage.getItem('markboard_zoom_level')).toBe('1.5');
      expect(fixture.nativeElement.textContent).toContain('150%');

      for (let i = 0; i < 40; i += 1) {
        pressKey({ key: '-', code: 'Minus', ctrlKey: true });
      }
      fixture.detectChanges();
      expect(document.documentElement.style.zoom).toBe('0.7');
      expect(localStorage.getItem('markboard_zoom_level')).toBe('0.7');
      expect(fixture.nativeElement.textContent).toContain('70%');
    });

    it('ajusta el zoom con Ctrl + rueda y evita el scroll nativo', async () => {
      await initEmpty();

      // happy-dom no expone `ctrlKey` en WheelEvent; se define para simular el navegador real.
      const makeWheel = (deltaY: number, ctrlKey: boolean): WheelEvent => {
        const event = new WheelEvent('wheel', {
          deltaY,
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(event, 'ctrlKey', { value: ctrlKey });
        return event;
      };

      const wheelIn = makeWheel(-100, true);
      window.dispatchEvent(wheelIn);
      fixture.detectChanges();
      expect(wheelIn.defaultPrevented).toBe(true);
      expect(document.documentElement.style.zoom).toBe('1.1');
      expect(localStorage.getItem('markboard_zoom_level')).toBe('1.1');

      const wheelOut = makeWheel(100, true);
      window.dispatchEvent(wheelOut);
      fixture.detectChanges();
      expect(wheelOut.defaultPrevented).toBe(true);
      expect(document.documentElement.style.zoom).toBe('1');

      const wheelWithoutCtrl = makeWheel(-100, false);
      window.dispatchEvent(wheelWithoutCtrl);
      fixture.detectChanges();
      expect(wheelWithoutCtrl.defaultPrevented).toBe(false);
      expect(document.documentElement.style.zoom).toBe('1');
    });

    it('restaura el zoom guardado en localStorage al iniciar', async () => {
      fixture.destroy();
      document.documentElement.style.zoom = '';
      localStorage.setItem('markboard_zoom_level', '1.3');
      ipc.getAppConfig.mockResolvedValue(makeConfig());
      ipc.scanWorkspace.mockResolvedValue([]);

      const restored = TestBed.createComponent(AppComponent);
      restored.detectChanges();
      await flushAsync();
      restored.detectChanges();

      expect(document.documentElement.style.zoom).toBe('1.3');
      expect(restored.componentInstance.zoom()).toBe(1.3);
      restored.destroy();
    });

    it('muestra en el header los botones de zoom y el porcentaje actual', async () => {
      await initEmpty();

      const group = fixture.nativeElement.querySelector(
        'header [aria-label="Controles de zoom"]',
      ) as HTMLElement | null;
      expect(group).not.toBeNull();
      const minus = group!.querySelector(
        'button[aria-label="Alejar zoom"]',
      ) as HTMLButtonElement;
      const reset = group!.querySelector(
        'button[aria-label="Restablecer zoom al 100%"]',
      ) as HTMLButtonElement;
      const plus = group!.querySelector(
        'button[aria-label="Acercar zoom"]',
      ) as HTMLButtonElement;

      expect(reset.textContent?.trim()).toBe('100%');
      expect(minus.disabled).toBe(false);
      expect(plus.disabled).toBe(false);

      plus.click();
      fixture.detectChanges();
      expect(reset.textContent?.trim()).toBe('110%');
      expect(document.documentElement.style.zoom).toBe('1.1');
      expect(minus.disabled).toBe(false);

      minus.click();
      fixture.detectChanges();
      expect(reset.textContent?.trim()).toBe('100%');
      expect(document.documentElement.style.zoom).toBe('1');

      for (let i = 0; i < 8; i += 1) {
        plus.click();
      }
      fixture.detectChanges();
      expect(reset.textContent?.trim()).toBe('150%');
      expect(plus.disabled).toBe(true);

      reset.click();
      fixture.detectChanges();
      expect(reset.textContent?.trim()).toBe('100%');
      expect(document.documentElement.style.zoom).toBe('1');
    });

    it('usa la API nativa de Tauri (setZoom) cuando corre dentro de Tauri', async () => {
      fixture.destroy();
      document.documentElement.style.zoom = '';
      localStorage.setItem('markboard_zoom_level', '1.2');
      const invoke = vi.fn().mockResolvedValue(undefined);
      const host = window as unknown as Record<string, unknown>;
      host['__TAURI_INTERNALS__'] = {
        invoke,
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main' },
        },
      };
      ipc.getAppConfig.mockResolvedValue(makeConfig());
      ipc.scanWorkspace.mockResolvedValue([]);

      let nativeFixture: ComponentFixture<AppComponent> | null = null;
      try {
        nativeFixture = TestBed.createComponent(AppComponent);
        nativeFixture.detectChanges();
        await flushAsync();
        nativeFixture.detectChanges();

        expect(invoke).toHaveBeenCalledWith(
          'plugin:webview|set_webview_zoom',
          { label: 'main', value: 1.2 },
          undefined,
        );
        expect(document.documentElement.style.zoom).toBe('');

        const plus = nativeFixture.nativeElement.querySelector(
          'button[aria-label="Acercar zoom"]',
        ) as HTMLButtonElement;
        plus.click();
        await flushAsync();
        nativeFixture.detectChanges();

        expect(invoke).toHaveBeenLastCalledWith(
          'plugin:webview|set_webview_zoom',
          { label: 'main', value: 1.3 },
          undefined,
        );
        expect(document.documentElement.style.zoom).toBe('');
      } finally {
        nativeFixture?.destroy();
        delete host['__TAURI_INTERNALS__'];
      }
    });
  });
});
