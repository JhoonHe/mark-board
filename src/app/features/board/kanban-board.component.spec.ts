import { computed, signal } from '@angular/core';
import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppError, TaskErrorItem, TaskItem, TaskStatus } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { KanbanBoardComponent } from './kanban-board.component';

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

function makeDropEvent(task: TaskItem, from: string, to: string): CdkDragDrop<TaskItem[]> {
  const previousContainer = { id: from };
  // En CDK, al soltar en la misma columna `previousContainer` y `container`
  // son la misma instancia; reflejamos ese comportamiento en el helper.
  const container = from === to ? previousContainer : { id: to };
  return {
    previousContainer,
    container,
    item: { data: task },
  } as unknown as CdkDragDrop<TaskItem[]>;
}

describe('KanbanBoardComponent', () => {
  let tasks: ReturnType<typeof signal<TaskItem[]>>;
  let taskErrors: ReturnType<typeof signal<TaskErrorItem[]>>;
  let conflict: ReturnType<typeof signal<AppError | null>>;
  let selectedProjectId: ReturnType<typeof signal<string | null>>;
  let moveTaskStatus: ReturnType<typeof vi.fn>;
  let reloadSelectedProject: ReturnType<typeof vi.fn>;
  let clearConflict: ReturnType<typeof vi.fn>;

  let fixture: ComponentFixture<KanbanBoardComponent>;
  let component: KanbanBoardComponent;

  beforeEach(async () => {
    tasks = signal<TaskItem[]>([]);
    taskErrors = signal<TaskErrorItem[]>([]);
    conflict = signal<AppError | null>(null);
    selectedProjectId = signal<string | null>('p1');
    moveTaskStatus = vi.fn().mockResolvedValue(undefined);
    reloadSelectedProject = vi.fn().mockResolvedValue(undefined);
    clearConflict = vi.fn();

    const tasksByStatus = computed<Record<TaskStatus, TaskItem[]>>(() => {
      const grouped: Record<TaskStatus, TaskItem[]> = {
        pendiente: [],
        en_curso: [],
        en_revision: [],
        hecha: [],
      };
      for (const task of tasks()) {
        grouped[task.estado].push(task);
      }
      return grouped;
    });

    await TestBed.configureTestingModule({
      imports: [KanbanBoardComponent],
      providers: [
        {
          provide: WorkspaceStore,
          useValue: {
            tasksByStatus,
            taskErrors,
            conflict,
            selectedProjectId,
            moveTaskStatus,
            reloadSelectedProject,
            clearConflict,
          } as unknown as WorkspaceStore,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(KanbanBoardComponent);
    component = fixture.componentInstance;
  });

  it('muestra las 4 columnas fijas con etiquetas en español', () => {
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Pendiente');
    expect(text).toContain('En curso');
    expect(text).toContain('En revisión');
    expect(text).toContain('Hecha');

    const columns = fixture.nativeElement.querySelectorAll('.kanban-column');
    expect(columns).toHaveLength(4);
  });

  it('llama a moveTaskStatus al soltar una tarea en otra columna', () => {
    const task = makeTask({ id: 'T-001', estado: 'pendiente' });
    tasks.set([task]);
    fixture.detectChanges();

    component.onDrop(makeDropEvent(task, 'pendiente', 'en_curso'));

    expect(moveTaskStatus).toHaveBeenCalledTimes(1);
    expect(moveTaskStatus).toHaveBeenCalledWith('T-001', 'en_curso');
  });

  it('no llama a moveTaskStatus al soltar en la misma columna', () => {
    const task = makeTask({ id: 'T-001', estado: 'pendiente' });
    tasks.set([task]);
    fixture.detectChanges();

    component.onDrop(makeDropEvent(task, 'pendiente', 'pendiente'));

    expect(moveTaskStatus).not.toHaveBeenCalled();
  });

  it('muestra el panel de errores ante archivos inválidos y duplicados', () => {
    taskErrors.set([
      makeError({ code: 'INVALID_FRONTMATTER', fileName: 'roto.md', message: 'sin cierre' }),
      makeError({
        code: 'DUPLICATE_TASK_ID',
        fileName: 'a.md',
        ruta: 'tasks/a.md',
        duplicateId: 'T-001',
      }),
    ]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Archivos con error (2)');
    expect(text).toContain('Frontmatter inválido');
    expect(text).toContain('ID duplicado: T-001');
    expect(text).toContain('Ver archivo');
  });

  it('emite openRawFile con la ruta al pulsar "Ver archivo"', () => {
    const error = makeError({ ruta: 'tasks/roto.md', fileName: 'roto.md' });
    taskErrors.set([error]);
    fixture.detectChanges();

    const emitted: string[] = [];
    const sub = component.openRawFile.subscribe((ruta) => emitted.push(ruta));

    const button = fixture.nativeElement.querySelector('li button') as HTMLButtonElement;
    button.click();

    expect(emitted).toEqual(['tasks/roto.md']);
    sub.unsubscribe();
  });

  it('muestra estados vacíos ilustrados por columna cuando no hay tareas', () => {
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Sin tareas pendientes');
    expect(text).toContain('Sin tareas en curso');
    expect(text).toContain('Sin tareas en revisión');
    expect(text).toContain('Completadas');
    expect(fixture.nativeElement.querySelectorAll('.kanban-column svg').length).toBeGreaterThanOrEqual(4);
  });

  it('marca solo la primera tarjeta pendiente como SIGUIENTE', () => {
    tasks.set([
      makeTask({ id: 'T-001', estado: 'pendiente' }),
      makeTask({ id: 'T-002', estado: 'pendiente' }),
    ]);
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('app-task-card') as NodeListOf<HTMLElement>;
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('SIGUIENTE');
    expect(cards[1].textContent).not.toContain('SIGUIENTE');
    expect(cards[0].textContent).toContain('# T-001 · markdown');
  });

  it('aprueba una tarjeta en revisión emitiendo el cambio a hecha', () => {
    tasks.set([makeTask({ id: 'T-001', estado: 'en_revision' })]);
    fixture.detectChanges();

    const approve = fixture.nativeElement.querySelector(
      'app-task-card button[aria-label="Aprobar y marcar como hecha"]',
    ) as HTMLButtonElement | null;
    expect(approve).not.toBeNull();
    approve!.click();

    expect(moveTaskStatus).toHaveBeenCalledTimes(1);
    expect(moveTaskStatus).toHaveBeenCalledWith('T-001', 'hecha');
  });

  it('muestra el punto pulsante en tarjetas en curso y el tooltip de plantilla activa', () => {
    tasks.set([makeTask({ id: 'T-001', estado: 'en_curso' })]);
    fixture.componentRef.setInput('templateId', 'opencode-implementar');
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('app-task-card') as HTMLElement;
    expect(card.querySelector('.animate-pulse')).not.toBeNull();
    expect(
      card.querySelector('button[aria-label="Copiar prompt (opencode-implementar)"]'),
    ).not.toBeNull();
  });

  it('filtra tarjetas por ID o título en todas las columnas sin modificar las tareas', () => {
    tasks.set([
      makeTask({ id: 'T-001', titulo: 'Diseñar tablero', estado: 'pendiente' }),
      makeTask({ id: 'T-002', titulo: 'Pipeline de render', estado: 'en_curso' }),
      makeTask({ id: 'T-010', titulo: 'Documentar API', estado: 'hecha' }),
    ]);

    fixture.componentRef.setInput('filterQuery', 'render');
    fixture.detectChanges();
    let cards = fixture.nativeElement.querySelectorAll('app-task-card') as NodeListOf<HTMLElement>;
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('T-002');

    // Búsqueda por ID en otra columna.
    fixture.componentRef.setInput('filterQuery', 't-010');
    fixture.detectChanges();
    cards = fixture.nativeElement.querySelectorAll('app-task-card');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('T-010');

    // Insensible a mayúsculas y tildes.
    fixture.componentRef.setInput('filterQuery', 'disenar');
    fixture.detectChanges();
    cards = fixture.nativeElement.querySelectorAll('app-task-card');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('T-001');

    fixture.componentRef.setInput('filterQuery', 'sin-coincidencias');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('app-task-card')).toHaveLength(0);
    expect(fixture.nativeElement.textContent).toContain('Sin coincidencias');

    // El estado original de las tareas no se altera.
    expect(tasks()).toHaveLength(3);
  });

  it('muestra el banner de conflicto y recarga desde disco', () => {
    conflict.set({
      code: 'CONFLICT',
      message: 'El archivo fue modificado externamente antes de guardar.',
      details: { path: 'tasks/T-001-tarea-de-ejemplo.md', expectedHash: 'a', currentHash: 'b' },
    });
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('tasks/T-001-tarea-de-ejemplo.md');
    expect(text).toContain('Recargar desde disco');

    const button = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).find((el) => (el as HTMLElement).textContent?.includes('Recargar desde disco')) as HTMLButtonElement;
    button.click();

    expect(reloadSelectedProject).toHaveBeenCalledTimes(1);
  });
});
