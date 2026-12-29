import { signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppError, TaskErrorItem, TaskItem } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { TaskModalComponent } from './task-modal.component';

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

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function findButton(el: HTMLElement, label: string): HTMLButtonElement {
  return Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  ) as HTMLButtonElement;
}

describe('TaskModalComponent', () => {
  let selectedProjectId: WritableSignal<string | null>;
  let error: WritableSignal<AppError | null>;
  let conflict: WritableSignal<AppError | null>;
  let createTask: ReturnType<typeof vi.fn>;
  let updateTask: ReturnType<typeof vi.fn>;
  let readTaskRaw: ReturnType<typeof vi.fn>;
  let reloadSelectedProject: ReturnType<typeof vi.fn>;

  let fixture: ComponentFixture<TaskModalComponent>;
  let component: TaskModalComponent;

  beforeEach(async () => {
    selectedProjectId = signal<string | null>('p1');
    error = signal<AppError | null>(null);
    conflict = signal<AppError | null>(null);
    createTask = vi.fn();
    updateTask = vi.fn();
    readTaskRaw = vi.fn();
    reloadSelectedProject = vi.fn().mockResolvedValue(undefined);

    await TestBed.configureTestingModule({
      imports: [TaskModalComponent],
      providers: [
        {
          provide: WorkspaceStore,
          useValue: {
            selectedProjectId,
            error,
            conflict,
            createTask,
            updateTask,
            readTaskRaw,
            reloadSelectedProject,
            clearError: () => error.set(null),
            clearConflict: () => conflict.set(null),
          } as unknown as WorkspaceStore,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskModalComponent);
    component = fixture.componentInstance;
  });

  describe('modo edición', () => {
    it('envía únicamente los campos modificados junto a expectedHash', async () => {
      updateTask.mockResolvedValue(undefined);
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('task', makeTask());
      fixture.detectChanges();

      const prioridadSelect = fixture.nativeElement.querySelector(
        'select[name="prioridad"]',
      ) as HTMLSelectElement;
      prioridadSelect.value = 'alta';
      prioridadSelect.dispatchEvent(new Event('change'));
      fixture.detectChanges();

      const closed: unknown[] = [];
      const sub = component.close.subscribe(() => closed.push(true));

      findButton(fixture.nativeElement, 'Guardar').click();
      await flushAsync();

      expect(updateTask).toHaveBeenCalledTimes(1);
      expect(updateTask).toHaveBeenCalledWith({
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'hash-001',
        prioridad: 'alta',
      });
      expect(closed).toHaveLength(1);
      sub.unsubscribe();
    });

    it('muestra la fecha creada únicamente dentro del modal de edición', () => {
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('task', makeTask({ creada: '2026-12-25' }));
      fixture.detectChanges();

      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Creada: 2026-12-25');
    });

    it('deshabilita Guardar cuando no hay cambios', () => {
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('task', makeTask());
      fixture.detectChanges();

      const guardar = findButton(fixture.nativeElement, 'Guardar');
      expect(guardar.disabled).toBe(true);
    });

    it('preserva el borrador y muestra Recargar desde disco ante CONFLICT', async () => {
      updateTask.mockImplementation(async () => {
        conflict.set({
          code: 'CONFLICT',
          message: 'El archivo fue modificado externamente antes de guardar.',
          details: { path: 'tasks/T-001-tarea-de-ejemplo.md', expectedHash: 'a', currentHash: 'b' },
        });
      });
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('task', makeTask());
      fixture.detectChanges();

      const tituloInput = fixture.nativeElement.querySelector(
        'input[name="titulo"]',
      ) as HTMLInputElement;
      tituloInput.value = 'Título editado';
      tituloInput.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      const closed: unknown[] = [];
      const sub = component.close.subscribe(() => closed.push(true));

      findButton(fixture.nativeElement, 'Guardar').click();
      await flushAsync();
      fixture.detectChanges();

      expect(updateTask).toHaveBeenCalledTimes(1);
      expect(closed).toHaveLength(0);

      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Recargar desde disco');

      // El borrador se mantiene abierto: el título editado sigue en el input.
      const after = fixture.nativeElement.querySelector(
        'input[name="titulo"]',
      ) as HTMLInputElement;
      expect(after.value).toBe('Título editado');
      sub.unsubscribe();
    });

    it('no cierra el modal ante UNSUPPORTED_YAML_FORMAT y muestra el mensaje', async () => {
      updateTask.mockImplementation(async () => {
        error.set({
          code: 'UNSUPPORTED_YAML_FORMAT',
          message: 'el campo es multilínea',
          details: { path: 'tasks/T-001-tarea-de-ejemplo.md', field: 'titulo', reason: 'multilínea' },
        });
      });
      fixture.componentRef.setInput('mode', 'edit');
      fixture.componentRef.setInput('task', makeTask());
      fixture.detectChanges();

      const tituloInput = fixture.nativeElement.querySelector(
        'input[name="titulo"]',
      ) as HTMLInputElement;
      tituloInput.value = 'Nuevo título';
      tituloInput.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      const closed: unknown[] = [];
      const sub = component.close.subscribe(() => closed.push(true));

      findButton(fixture.nativeElement, 'Guardar').click();
      await flushAsync();
      fixture.detectChanges();

      expect(closed).toHaveLength(0);
      expect(fixture.nativeElement.textContent).toContain('el campo es multilínea');
      sub.unsubscribe();
    });
  });

  describe('modo creación', () => {
    it('deshabilita Crear tarea con el título vacío', () => {
      fixture.componentRef.setInput('mode', 'create');
      fixture.detectChanges();

      const crear = findButton(fixture.nativeElement, 'Crear tarea');
      expect(crear.disabled).toBe(true);
    });

    it('llama a createTask y cierra al crear con éxito', async () => {
      createTask.mockResolvedValue(makeTask({ id: 'T-002', titulo: 'Nueva' }));
      fixture.componentRef.setInput('mode', 'create');
      fixture.detectChanges();

      const tituloInput = fixture.nativeElement.querySelector(
        'input[name="titulo"]',
      ) as HTMLInputElement;
      tituloInput.value = 'Nueva tarea';
      tituloInput.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      const closed: unknown[] = [];
      const sub = component.close.subscribe(() => closed.push(true));

      findButton(fixture.nativeElement, 'Crear tarea').click();
      await flushAsync();

      expect(createTask).toHaveBeenCalledWith({
        projectId: 'p1',
        titulo: 'Nueva tarea',
        estado: 'pendiente',
        prioridad: 'media',
      });
      expect(closed).toHaveLength(1);
      sub.unsubscribe();
    });
  });

  describe('visor raw de solo lectura', () => {
    it('renderiza el contenido en <pre> y no permite editar ni guardar', async () => {
      readTaskRaw.mockResolvedValue('---\nid: T-001\n---\ncuerpo crudo');
      fixture.componentRef.setInput('mode', 'raw');
      fixture.componentRef.setInput(
        'errorItem',
        makeError({ code: 'INVALID_FRONTMATTER', message: 'falta cierre' }),
      );
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      expect(readTaskRaw).toHaveBeenCalledWith('tasks/roto.md');

      const pre = fixture.nativeElement.querySelector('pre') as HTMLElement;
      expect(pre).not.toBeNull();
      expect(pre.textContent).toContain('cuerpo crudo');

      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Frontmatter inválido');
      expect(text).toContain('falta cierre');

      // Modo solo lectura: sin campos editables ni botón Guardar.
      expect(fixture.nativeElement.querySelector('input')).toBeNull();
      expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
      expect(fixture.nativeElement.querySelector('select')).toBeNull();
      expect(findButton(fixture.nativeElement, 'Guardar')).toBeUndefined();
    });

    it('abre el visor raw de un archivo válido usando task.ruta', async () => {
      readTaskRaw.mockResolvedValue('---\nid: T-001\n---\ncontenido válido');
      fixture.componentRef.setInput('mode', 'raw');
      fixture.componentRef.setInput('task', makeTask());
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      expect(readTaskRaw).toHaveBeenCalledWith('tasks/T-001-tarea-de-ejemplo.md');
      expect(fixture.nativeElement.textContent).toContain('contenido válido');
      expect(fixture.nativeElement.querySelector('pre')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('input')).toBeNull();
    });

    it('muestra el mensaje de ID duplicado en el visor raw', async () => {
      readTaskRaw.mockResolvedValue('---\nid: T-001\n---\n');
      fixture.componentRef.setInput('mode', 'raw');
      fixture.componentRef.setInput(
        'errorItem',
        makeError({ code: 'DUPLICATE_TASK_ID', message: 'id repetido', duplicateId: 'T-001' }),
      );
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).toContain('ID duplicado: T-001');
      expect(fixture.nativeElement.textContent).toContain('id repetido');
    });
  });
});
