import { signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSummary } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { ProjectListComponent } from './project-list.component';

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

describe('ProjectListComponent', () => {
  let projects: WritableSignal<ProjectSummary[]>;
  let selectedProjectId: WritableSignal<string | null>;
  let selectProject: ReturnType<typeof vi.fn>;
  let fixture: ComponentFixture<ProjectListComponent>;

  beforeEach(async () => {
    projects = signal<ProjectSummary[]>([]);
    selectedProjectId = signal<string | null>(null);
    selectProject = vi.fn();

    await TestBed.configureTestingModule({
      imports: [ProjectListComponent],
      providers: [
        {
          provide: WorkspaceStore,
          useValue: { projects, selectedProjectId, selectProject } as unknown as WorkspaceStore,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ProjectListComponent);
  });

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

    const buttons = fixture.nativeElement.querySelectorAll('button');
    expect(buttons).toHaveLength(2);

    (buttons[1] as HTMLButtonElement).click();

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
});
