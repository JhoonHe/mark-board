import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkboardIpcService } from '../../core/ipc/markboard-ipc.service';
import type { AppError, TaskItem, TemplateSummary } from '../../core/models/markboard.models';
import { PromptsStore } from '../../core/state/prompts.store';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { PromptModalComponent } from './prompt-modal.component';

function makeTemplate(overrides: Partial<TemplateSummary> = {}): TemplateSummary {
  return {
    id: 'arquitecto',
    fileName: 'arquitecto.md',
    variables: ['proyecto', 'id', 'titulo', 'ruta', 'contexto', 'restricciones'],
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
    body: '## Objetivo\n',
    hasBom: false,
    eol: 'lf',
    comentarios: [],
    ...overrides,
  };
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function waitDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 320));
}

function findButton(el: HTMLElement, label: string): HTMLButtonElement {
  return Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  ) as HTMLButtonElement;
}

describe('PromptModalComponent', () => {
  let listTemplates: ReturnType<typeof vi.fn>;
  let renderPrompt: ReturnType<typeof vi.fn>;
  let copyToClipboard: ReturnType<typeof vi.fn>;
  let workspace: WorkspaceStore;
  let prompts: PromptsStore;
  let fixture: ComponentFixture<PromptModalComponent>;

  beforeEach(async () => {
    listTemplates = vi.fn().mockResolvedValue([
      makeTemplate(),
      makeTemplate({
        id: 'ejecutor',
        fileName: 'ejecutor.md',
        variables: ['proyecto', 'id', 'titulo', 'ruta', 'contexto'],
      }),
    ]);
    renderPrompt = vi.fn().mockResolvedValue('Prompt generado');
    copyToClipboard = vi.fn().mockResolvedValue(undefined);
    const real = new MarkboardIpcService();
    const ipcMock = {
      listTemplates,
      renderPrompt,
      copyToClipboard,
      normalizeAppError: (err: unknown): AppError => real.normalizeAppError(err),
    };

    await TestBed.configureTestingModule({
      imports: [PromptModalComponent],
      providers: [{ provide: MarkboardIpcService, useValue: ipcMock }],
    }).compileComponents();

    workspace = TestBed.inject(WorkspaceStore);
    prompts = TestBed.inject(PromptsStore);
    workspace.selectedProjectId.set('p1');
    workspace.tasks.set([makeTask(), makeTask({ id: 'T-002', titulo: 'Segunda tarea' })]);

    fixture = TestBed.createComponent(PromptModalComponent);
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('carga plantillas, selecciona la primera tarea y muestra solo variables manuales', async () => {
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(listTemplates).toHaveBeenCalledTimes(1);
    expect(prompts.templates()).toHaveLength(2);
    expect(prompts.selectedTemplateId()).toBe('arquitecto');
    expect(prompts.selectedTaskId()).toBe('T-001');

    const templateSelect = fixture.nativeElement.querySelector(
      'select[name="templateId"]',
    ) as HTMLSelectElement;
    const taskSelect = fixture.nativeElement.querySelector(
      'select[name="taskId"]',
    ) as HTMLSelectElement;
    expect(templateSelect.value).toBe('arquitecto');
    expect(taskSelect.value).toBe('T-001');
    expect(templateSelect.options).toHaveLength(2);
    expect(taskSelect.options).toHaveLength(2);

    // Variables manuales sin las reservadas (proyecto, id, titulo, ruta).
    expect(prompts.manualVariables()).toEqual(['contexto', 'restricciones']);
    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    const restrictionsInput = fixture.nativeElement.querySelector(
      'input[name="restricciones"]',
    ) as HTMLInputElement;
    expect(contextInput).not.toBeNull();
    expect(restrictionsInput).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="proyecto"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="id"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="titulo"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[name="ruta"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('{{contexto}}');
    expect(fixture.nativeElement.textContent).toContain('{{restricciones}}');

    const pre = fixture.nativeElement.querySelector('pre') as HTMLElement;
    expect(pre.textContent).toContain('La vista previa aparece aquí');
  });

  it('usa la tarea abierta en el tablero como tarea por defecto si existe', async () => {
    fixture.componentRef.setInput('initialTaskId', 'T-002');
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(prompts.selectedTaskId()).toBe('T-002');
    const taskSelect = fixture.nativeElement.querySelector(
      'select[name="taskId"]',
    ) as HTMLSelectElement;
    expect(taskSelect.value).toBe('T-002');
  });

  it('deshabilita Copiar con variables vacías y copia el prompt renderizado al rellenarlas', async () => {
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const copyButton = findButton(fixture.nativeElement, 'Copiar');
    expect(copyButton.disabled).toBe(true);

    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    const restrictionsInput = fixture.nativeElement.querySelector(
      'input[name="restricciones"]',
    ) as HTMLInputElement;

    contextInput.value = 'hola mundo';
    contextInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(prompts.manualVariables()).toEqual(['contexto', 'restricciones']);
    expect(findButton(fixture.nativeElement, 'Copiar').disabled).toBe(true);

    restrictionsInput.value = 'solo src';
    restrictionsInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    await waitDebounce();
    fixture.detectChanges();

    expect(renderPrompt).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-001',
      templateId: 'arquitecto',
      values: { contexto: 'hola mundo', restricciones: 'solo src' },
    });

    const pre = fixture.nativeElement.querySelector('pre') as HTMLElement;
    expect(pre.textContent).toContain('Prompt generado');

    const enabledCopy = findButton(fixture.nativeElement, 'Copiar');
    expect(enabledCopy.disabled).toBe(false);

    enabledCopy.click();
    await flushAsync();
    fixture.detectChanges();

    expect(copyToClipboard).toHaveBeenCalledWith('Prompt generado');
    expect(fixture.nativeElement.textContent).toContain('Copiado');
  });

  it('muestra el error inline ante renderPrompt fallido sin cerrar el modal', async () => {
    renderPrompt.mockRejectedValue({
      code: 'INVALID_INPUT',
      message: "valor de 'contexto' no proporcionado o vacío",
      details: { field: 'values.contexto', reason: 'vacío' },
    });

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const contextInput = fixture.nativeElement.querySelector(
      'input[name="contexto"]',
    ) as HTMLInputElement;
    const restrictionsInput = fixture.nativeElement.querySelector(
      'input[name="restricciones"]',
    ) as HTMLInputElement;
    contextInput.value = 'hola mundo';
    contextInput.dispatchEvent(new Event('input'));
    restrictionsInput.value = 'solo src';
    restrictionsInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    await waitDebounce();
    fixture.detectChanges();

    expect(renderPrompt).toHaveBeenCalledTimes(1);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('INVALID_INPUT');
    expect(text).toContain("valor de 'contexto' no proporcionado o vacío");
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('vuelve a renderizar al cambiar de tarea con debounce', async () => {
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const taskSelect = fixture.nativeElement.querySelector(
      'select[name="taskId"]',
    ) as HTMLSelectElement;
    taskSelect.value = 'T-002';
    taskSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(prompts.selectedTaskId()).toBe('T-002');
    expect(renderPrompt).not.toHaveBeenCalled();

    await waitDebounce();
    fixture.detectChanges();

    expect(renderPrompt).toHaveBeenCalledWith({
      projectId: 'p1',
      taskId: 'T-002',
      templateId: 'arquitecto',
      values: { contexto: '', restricciones: '' },
    });
  });
});
