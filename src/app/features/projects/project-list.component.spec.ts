import { signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppError, ProjectSummary } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { ProjectListComponent } from './project-list.component';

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

describe('ProjectListComponent', () => {
  let projects: WritableSignal<ProjectSummary[]>;
  let selectedProjectId: WritableSignal<string | null>;
  let error: WritableSignal<AppError | null>;
  let selectProject: ReturnType<typeof vi.fn>;
  let updateProject: ReturnType<typeof vi.fn>;
  let hideProject: ReturnType<typeof vi.fn>;
  let deleteProject: ReturnType<typeof vi.fn>;
  let fixture: ComponentFixture<ProjectListComponent>;

  beforeEach(async () => {
    localStorage.clear();
    projects = signal<ProjectSummary[]>([]);
    selectedProjectId = signal<string | null>(null);
    error = signal<AppError | null>(null);
    selectProject = vi.fn();
    updateProject = vi.fn();
    hideProject = vi.fn().mockResolvedValue(undefined);
    deleteProject = vi.fn().mockResolvedValue(true);

    await TestBed.configureTestingModule({
      imports: [ProjectListComponent],
      providers: [
        {
          provide: WorkspaceStore,
          useValue: {
            projects,
            selectedProjectId,
            error,
            selectProject,
            updateProject,
            hideProject,
            deleteProject,
          } as unknown as WorkspaceStore,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ProjectListComponent);
  });

  function openProjectMenu(projectName: string): void {
    const button = fixture.nativeElement.querySelector(
      `button[aria-label="Acciones de ${projectName}"]`,
    ) as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    button!.click();
    fixture.detectChanges();
  }

  function findMenuItem(label: string): HTMLButtonElement {
    const item = Array.from(
      fixture.nativeElement.querySelectorAll('[role="menuitem"]'),
    ).find((b) => (b as HTMLElement).textContent?.includes(label)) as
      | HTMLButtonElement
      | undefined;
    expect(item, `menú "${label}"`).toBeDefined();
    return item!;
  }

  function findButtonByText(label: string): HTMLButtonElement {
    const item = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b) =>
      (b as HTMLElement).textContent?.includes(label),
    ) as HTMLButtonElement | undefined;
    expect(item, `botón "${label}"`).toBeDefined();
    return item!;
  }

  it('renderiza nombre, total y mini-conteos por estado', () => {
    projects.set([
      makeProject({
        id: 'p1',
        nombre: 'Proyecto A',
        taskCounts: { pendiente: 2, enCurso: 1, enRevision: 0, hecha: 3 },
      }),
    ]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Proyecto A');
    expect(text).toContain('Pendientes: 2');
    expect(text).toContain('En curso: 1');
    expect(text).toContain('En revisión: 0');
    expect(text).toContain('Hechas: 3');
    expect(text).toContain('6');
  });

  it('muestra la barra de progreso fina y el resumen completadas/porcentaje', () => {
    projects.set([
      makeProject({
        id: 'p1',
        nombre: 'Proyecto A',
        taskCounts: { pendiente: 2, enCurso: 1, enRevision: 0, hecha: 3 },
      }),
    ]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('3/6 completadas · 50%');

    const progressbar = fixture.nativeElement.querySelector(
      '[role="progressbar"]',
    ) as HTMLElement | null;
    expect(progressbar).not.toBeNull();
    expect(progressbar?.getAttribute('aria-valuenow')).toBe('50');

    const bar = progressbar?.firstElementChild as HTMLElement | null;
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute('style')).toContain('width: 50%');
  });

  it('muestra 0/0 completadas · 0% cuando el proyecto no tiene tareas', () => {
    projects.set([
      makeProject({
        taskCounts: { pendiente: 0, enCurso: 0, enRevision: 0, hecha: 0 },
      }),
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('0/0 completadas · 0%');
  });

  it('muestra el badge de error con el motivo cuando hay tareas con error', () => {
    projects.set([makeProject({ errorCount: 2 })]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('2 tarea(s) con error');
    expect(fixture.nativeElement.querySelector('.text-red-600')).not.toBeNull();
  });

  it('muestra el motivo de projectFileError cuando existe', () => {
    projects.set([makeProject({ projectFileError: 'YAML inválido' })]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('YAML inválido');
  });

  it('no muestra badge de error para proyectos limpios', () => {
    projects.set([makeProject()]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.text-red-600')).toBeNull();
  });

  it('llama a selectProject al hacer clic en un proyecto', () => {
    projects.set([makeProject({ id: 'p1', nombre: 'A' }), makeProject({ id: 'p2', nombre: 'B' })]);
    fixture.detectChanges();

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).filter((b) => ((b as HTMLElement).textContent ?? '').trim() !== '') as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);

    buttons[1].click();

    expect(selectProject).toHaveBeenCalledTimes(1);
    expect(selectProject).toHaveBeenCalledWith('p2');
  });

  it('resalta el proyecto activo', () => {
    projects.set([makeProject({ id: 'p1', nombre: 'A' }), makeProject({ id: 'p2', nombre: 'B' })]);
    selectedProjectId.set('p2');
    fixture.detectChanges();

    const active = fixture.nativeElement.querySelector('.bg-blue-50');
    expect(active).not.toBeNull();
    expect(active?.textContent).toContain('B');
    expect(active?.getAttribute('aria-current')).toBe('true');
  });

  it('minimiza y expande métricas dejando la tarjeta en una sola línea y persiste en localStorage', () => {
    projects.set([
      makeProject({
        id: 'p1',
        nombre: 'Proyecto A',
        taskCounts: { pendiente: 2, enCurso: 1, enRevision: 0, hecha: 3 },
      }),
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Pendientes: 2');
    expect(fixture.nativeElement.querySelector('[role="progressbar"]')).not.toBeNull();

    const notify = vi.fn();
    fixture.componentInstance.notify.subscribe(notify);
    const collapseButton = fixture.nativeElement.querySelector(
      'button[aria-label="Minimizar métricas"]',
    ) as HTMLButtonElement | null;
    expect(collapseButton).not.toBeNull();
    collapseButton!.click();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Proyecto A');
    expect(text).toContain('6');
    expect(text).not.toContain('Pendientes: 2');
    expect(text).not.toContain('En curso: 1');
    expect(text).not.toContain('completadas');
    expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('markboard_collapsed_projects') ?? '[]')).toEqual([
      'p1',
    ]);

    // Recrear el componente restaura el estado colapsado persistido.
    fixture.destroy();
    fixture = TestBed.createComponent(ProjectListComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Pendientes: 2');
    expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();

    const expandButton = fixture.nativeElement.querySelector(
      'button[aria-label="Expandir métricas"]',
    ) as HTMLButtonElement | null;
    expect(expandButton).not.toBeNull();
    expandButton!.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Pendientes: 2');
    expect(fixture.nativeElement.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('markboard_collapsed_projects') ?? '[]')).toEqual([]);
  });

  it('edita nombre, descripción y creado desde un modal pre-rellenado y emite toast', async () => {
    const project = makeProject({
      id: 'p1',
      nombre: 'Proyecto A',
      descripcion: 'Descripción actual',
      creado: '2026-12-25',
    });
    projects.set([project]);
    updateProject.mockResolvedValue({
      ...project,
      nombre: 'Proyecto B',
      descripcion: 'Nueva descripción',
      creado: '2026-12-29',
    });
    fixture.detectChanges();
    const notify = vi.fn();
    fixture.componentInstance.notify.subscribe(notify);

    openProjectMenu('Proyecto A');
    findMenuItem('Editar proyecto').click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Editar proyecto');
    const nombre = dialog.querySelector('input[name="projectNombre"]') as HTMLInputElement;
    const descripcion = dialog.querySelector(
      'input[name="projectDescripcion"]',
    ) as HTMLInputElement;
    const creado = dialog.querySelector('input[name="projectCreado"]') as HTMLInputElement;
    expect(nombre.value).toBe('Proyecto A');
    expect(descripcion.value).toBe('Descripción actual');
    expect(creado.value).toBe('2026-12-25');
    expect(dialog.textContent).toContain('no se editan aquí');

    nombre.value = 'Proyecto B';
    nombre.dispatchEvent(new Event('input'));
    descripcion.value = 'Nueva descripción';
    descripcion.dispatchEvent(new Event('input'));
    creado.value = '2026-12-29';
    creado.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    findButtonByText('Guardar cambios').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(updateProject).toHaveBeenCalledWith({
      projectId: 'p1',
      expectedHash: 'hash-project-md',
      nombre: 'Proyecto B',
      descripcion: 'Nueva descripción',
      creado: '2026-12-29',
    });
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(notify).toHaveBeenCalledWith({
      message: 'Proyecto «Proyecto B» actualizado.',
      kind: 'success',
    });
  });

  it('mantiene el modal abierto si falla la edición de project.md', async () => {
    const project = makeProject({ nombre: 'Proyecto A' });
    projects.set([project]);
    updateProject.mockResolvedValue(null);
    error.set({
      code: 'CONFLICT',
      message: 'El archivo fue modificado externamente antes de guardar.',
      details: null,
    });
    fixture.detectChanges();

    openProjectMenu('Proyecto A');
    findMenuItem('Editar proyecto').click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    const nombre = dialog.querySelector('input[name="projectNombre"]') as HTMLInputElement;
    nombre.value = 'Proyecto B';
    nombre.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    findButtonByText('Guardar cambios').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const stillOpen = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(stillOpen).not.toBeNull();
    expect(stillOpen.textContent).toContain('modificado externamente');
  });

  it('oculta el proyecto de MarkBoard sin llamar a eliminar en disco', async () => {
    projects.set([makeProject({ id: 'p1', nombre: 'Proyecto A' })]);
    fixture.detectChanges();
    const notify = vi.fn();
    fixture.componentInstance.notify.subscribe(notify);

    openProjectMenu('Proyecto A');
    findMenuItem('Eliminar proyecto').click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Eliminar proyecto');
    expect(dialog.textContent).toContain('Solo ocultar de MarkBoard');
    expect(dialog.textContent).toContain('Eliminar carpeta del proyecto en disco');

    findButtonByText('Solo ocultar de MarkBoard').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(hideProject).toHaveBeenCalledWith('p1');
    expect(deleteProject).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(notify).toHaveBeenCalledWith({
      message: 'Proyecto «Proyecto A» oculto de MarkBoard.',
      kind: 'success',
    });
  });

  it('pide confirmación antes de eliminar la carpeta del proyecto en disco', async () => {
    projects.set([makeProject({ id: 'p1', nombre: 'Proyecto A' })]);
    fixture.detectChanges();
    const notify = vi.fn();
    fixture.componentInstance.notify.subscribe(notify);

    openProjectMenu('Proyecto A');
    findMenuItem('Eliminar proyecto').click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    findButtonByText('Eliminar carpeta del proyecto en disco').click();
    fixture.detectChanges();

    expect(deleteProject).not.toHaveBeenCalled();
    const warning = fixture.nativeElement.querySelector('[role="alert"]') as HTMLElement;
    expect(warning).not.toBeNull();
    expect(warning.textContent).toContain('project.md');
    expect(warning.textContent).toContain('tasks/*.md');
    expect(warning.textContent).toContain('no se puede deshacer');
    expect(dialog.textContent).toContain('Confirmar eliminación');

    findButtonByText('Confirmar eliminación').click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(deleteProject).toHaveBeenCalledWith('p1');
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(notify).toHaveBeenCalledWith({
      message: 'Proyecto «Proyecto A» eliminado del disco.',
      kind: 'success',
    });
  });
});
