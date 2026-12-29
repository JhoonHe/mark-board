//! Pruebas del panel de comentarios rápidos: renderizado de la lista, estado
//! vacío, habilitación del botón y delegación en `WorkspaceStore` para añadir y
//! eliminar comentarios.

import { signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppError, TaskItem } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { TaskCommentsComponent } from './task-comments.component';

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
    comentarios: [],
    hasBom: false,
    eol: 'lf',
    ...overrides,
  };
}

function findButton(el: HTMLElement, label: string): HTMLButtonElement {
  return Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  ) as HTMLButtonElement;
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('TaskCommentsComponent', () => {
  let tasks: WritableSignal<TaskItem[]>;
  let error: WritableSignal<AppError | null>;
  let conflict: WritableSignal<AppError | null>;
  let addComment: ReturnType<typeof vi.fn>;
  let removeComment: ReturnType<typeof vi.fn>;
  let reloadSelectedProject: ReturnType<typeof vi.fn>;

  let fixture: ComponentFixture<TaskCommentsComponent>;
  let component: TaskCommentsComponent;

  beforeEach(async () => {
    tasks = signal<TaskItem[]>([]);
    error = signal<AppError | null>(null);
    conflict = signal<AppError | null>(null);
    addComment = vi.fn().mockResolvedValue(undefined);
    removeComment = vi.fn().mockResolvedValue(undefined);
    reloadSelectedProject = vi.fn().mockResolvedValue(undefined);

    await TestBed.configureTestingModule({
      imports: [TaskCommentsComponent],
      providers: [
        {
          provide: WorkspaceStore,
          useValue: {
            tasks,
            error,
            conflict,
            addComment,
            removeComment,
            reloadSelectedProject,
            clearError: () => error.set(null),
            clearConflict: () => conflict.set(null),
          } as unknown as WorkspaceStore,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskCommentsComponent);
    component = fixture.componentInstance;
  });

  it('muestra el estado vacío cuando no hay comentarios', () => {
    tasks.set([makeTask()]);
    fixture.componentRef.setInput('taskId', 'T-001');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Comentarios · T-001');
    expect(text).toContain('Sin comentarios todavía.');
  });

  it('lista los comentarios con su fecha/hora y texto', () => {
    tasks.set([
      makeTask({
        comentarios: [
          { timestamp: '2026-12-29 14:30', text: 'primer comentario' },
          { timestamp: '2026-12-29 15:02', text: 'segundo' },
        ],
      }),
    ]);
    fixture.componentRef.setInput('taskId', 'T-001');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('2026-12-29 14:30');
    expect(text).toContain('primer comentario');
    expect(text).toContain('segundo');
  });

  it('deshabilita Agregar con el borrador vacío', () => {
    tasks.set([makeTask()]);
    fixture.componentRef.setInput('taskId', 'T-001');
    fixture.detectChanges();

    expect(findButton(fixture.nativeElement, 'Agregar').disabled).toBe(true);
  });

  it('llama a addComment al pulsar Agregar', async () => {
    tasks.set([makeTask()]);
    fixture.componentRef.setInput('taskId', 'T-001');
    fixture.detectChanges();

    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = 'hola';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    findButton(fixture.nativeElement, 'Agregar').click();
    await flushAsync();

    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment.mock.calls[0][0]).toBe('T-001');
    expect(addComment.mock.calls[0][1]).toBe('hola');
    expect(typeof addComment.mock.calls[0][2]).toBe('string');
  });

  it('llama a removeComment con el índice al pulsar la papelera', () => {
    tasks.set([
      makeTask({
        comentarios: [
          { timestamp: '2026-12-29 14:30', text: 'uno' },
          { timestamp: '2026-12-29 15:02', text: 'dos' },
        ],
      }),
    ]);
    fixture.componentRef.setInput('taskId', 'T-001');
    fixture.detectChanges();

    const trashButtons = fixture.nativeElement.querySelectorAll(
      'button[aria-label^="Eliminar comentario"]',
    ) as NodeListOf<HTMLButtonElement>;
    expect(trashButtons).toHaveLength(2);
    trashButtons[1].click();

    expect(removeComment).toHaveBeenCalledTimes(1);
    expect(removeComment).toHaveBeenCalledWith('T-001', 1);
  });
});
