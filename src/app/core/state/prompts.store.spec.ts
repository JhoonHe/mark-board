import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PromptsStore } from './prompts.store';
import type { MarkboardIpcService } from '../ipc/markboard-ipc.service';
import type { AppError, TemplateSummary } from '../models/markboard.models';

function makeTemplate(overrides: Partial<TemplateSummary> = {}): TemplateSummary {
  return {
    id: 'arquitecto',
    fileName: 'arquitecto.md',
    variables: ['proyecto', 'id', 'titulo', 'ruta', 'contexto', 'restricciones'],
    ...overrides,
  };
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

describe('PromptsStore', () => {
  let listTemplates: ReturnType<typeof vi.fn>;
  let renderPrompt: ReturnType<typeof vi.fn>;
  let copyToClipboard: ReturnType<typeof vi.fn>;

  let store: PromptsStore;

  function buildIpc(): MarkboardIpcService {
    return {
      listTemplates,
      renderPrompt,
      copyToClipboard,
      normalizeAppError,
    } as unknown as MarkboardIpcService;
  }

  beforeEach(() => {
    listTemplates = vi.fn();
    renderPrompt = vi.fn();
    copyToClipboard = vi.fn();
    store = new PromptsStore(buildIpc());
  });

  describe('loadTemplates', () => {
    it('carga las plantillas y selecciona la primera', async () => {
      const templates = [
        makeTemplate(),
        makeTemplate({ id: 'ejecutor', fileName: 'ejecutor.md' }),
      ];
      listTemplates.mockResolvedValue(templates);

      await store.loadTemplates();

      expect(listTemplates).toHaveBeenCalledTimes(1);
      expect(store.templates()).toEqual(templates);
      expect(store.selectedTemplateId()).toBe('arquitecto');
      expect(store.selectedTemplate()?.id).toBe('arquitecto');
      expect(store.loading()).toBe(false);
    });

    it('no selecciona nada si no hay plantillas', async () => {
      listTemplates.mockResolvedValue([]);

      await store.loadTemplates();

      expect(store.templates()).toEqual([]);
      expect(store.selectedTemplateId()).toBeNull();
      expect(store.selectedTemplate()).toBeNull();
    });
  });

  describe('manualVariables', () => {
    it('excluye las 4 variables reservadas conservando el orden', () => {
      store.templates.set([
        makeTemplate({
          variables: ['proyecto', 'contexto', 'id', 'titulo', 'ruta', 'restricciones'],
        }),
      ]);
      store.selectedTemplateId.set('arquitecto');

      expect(store.manualVariables()).toEqual(['contexto', 'restricciones']);
    });
  });

  describe('renderPreview', () => {
    it('rellena rendered solo con las variables manuales', async () => {
      store.templates.set([makeTemplate({ variables: ['proyecto', 'contexto'] })]);
      store.selectedTemplateId.set('arquitecto');
      store.setValue('contexto', 'hola mundo');
      renderPrompt.mockResolvedValue('Prompt generado');

      await store.renderPreview('p1', 'T-001');

      expect(renderPrompt).toHaveBeenCalledWith({
        projectId: 'p1',
        taskId: 'T-001',
        templateId: 'arquitecto',
        values: { contexto: 'hola mundo' },
      });
      expect(store.rendered()).toBe('Prompt generado');
      expect(store.error()).toBeNull();
      expect(store.rendering()).toBe(false);
    });

    it('captura INVALID_INPUT y no pisa el rendered previo', async () => {
      store.templates.set([makeTemplate({ variables: ['proyecto', 'contexto'] })]);
      store.selectedTemplateId.set('arquitecto');
      store.setValue('contexto', 'hola mundo');
      renderPrompt.mockResolvedValueOnce('Primero');
      await store.renderPreview('p1', 'T-001');
      expect(store.rendered()).toBe('Primero');

      renderPrompt.mockRejectedValueOnce({
        code: 'INVALID_INPUT',
        message: 'valor de \'contexto\' vacío',
        details: { field: 'values.contexto', reason: 'vacío' },
      });

      await store.renderPreview('p1', 'T-001');

      expect(store.error()?.code).toBe('INVALID_INPUT');
      expect(store.error()?.message).toBe('valor de \'contexto\' vacío');
      expect(store.rendered()).toBe('Primero');
      expect(store.rendering()).toBe(false);
    });
  });

  describe('copy', () => {
    it('renderiza si hace falta y llama a copyToClipboard con el rendered', async () => {
      store.templates.set([makeTemplate({ variables: ['proyecto', 'contexto'] })]);
      store.selectedTemplateId.set('arquitecto');
      store.setValue('contexto', 'hola mundo');
      renderPrompt.mockResolvedValue('Prompt generado');
      copyToClipboard.mockResolvedValue(undefined);

      await store.copy('p1', 'T-001');

      expect(renderPrompt).toHaveBeenCalledTimes(1);
      expect(copyToClipboard).toHaveBeenCalledWith('Prompt generado');
      expect(store.copied()).toBe(true);
    });

    it('no re-renderiza si ya hay un rendered fresco', async () => {
      store.templates.set([makeTemplate({ variables: ['proyecto', 'contexto'] })]);
      store.selectedTemplateId.set('arquitecto');
      store.rendered.set('ya renderizado');
      copyToClipboard.mockResolvedValue(undefined);

      await store.copy('p1', 'T-001');

      expect(renderPrompt).not.toHaveBeenCalled();
      expect(copyToClipboard).toHaveBeenCalledWith('ya renderizado');
      expect(store.copied()).toBe(true);
    });
  });

  describe('canCopy', () => {
    it('es falso con una variable manual vacía y verdadero al rellenarla', () => {
      store.templates.set([makeTemplate({ variables: ['proyecto', 'contexto'] })]);
      store.selectedTemplateId.set('arquitecto');
      store.selectedTaskId.set('T-001');

      expect(store.canCopy()).toBe(false);

      store.setValue('contexto', '   ');
      expect(store.canCopy()).toBe(false);

      store.setValue('contexto', 'hola mundo');
      expect(store.canCopy()).toBe(true);
    });

    it('es falso sin plantilla o sin tarea seleccionada', () => {
      expect(store.canCopy()).toBe(false);

      store.templates.set([makeTemplate({ variables: ['proyecto'] })]);
      store.selectedTemplateId.set('arquitecto');
      expect(store.canCopy()).toBe(false);

      store.selectedTaskId.set('T-001');
      expect(store.canCopy()).toBe(true);
    });
  });
});
