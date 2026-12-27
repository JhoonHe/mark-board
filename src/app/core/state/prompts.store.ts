//! Store reactivo de prompts (Fase 3) con Signals. Sin lógica de archivos,
//! YAML ni hash: el render se resuelve en Rust (Regla 8). Toda la comunicación
//! se delega en `MarkboardIpcService`.

import { Injectable, computed, signal } from '@angular/core';

import { MarkboardIpcService } from '../ipc/markboard-ipc.service';
import { RESERVED_PROMPT_VARS } from '../models/markboard.models';
import type { AppError, TemplateSummary } from '../models/markboard.models';

/** Duración del estado transitorio `copied` antes de volver a `false`. */
const COPIED_RESET_MS = 1500;

/** Plantilla activa por defecto cuando existe en el workspace. */
export const DEFAULT_TEMPLATE_ID = 'opencode-implementar';

@Injectable({ providedIn: 'root' })
export class PromptsStore {
  readonly templates = signal<TemplateSummary[]>([]);
  readonly selectedTemplateId = signal<string | null>(null);
  readonly selectedTaskId = signal<string | null>(null);
  readonly values = signal<Record<string, string>>({});
  readonly rendered = signal<string | null>(null);
  readonly loading = signal<boolean>(false);
  readonly rendering = signal<boolean>(false);
  readonly error = signal<AppError | null>(null);
  readonly copied = signal<boolean>(false);

  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Plantilla actualmente seleccionada, o `null` si no hay selección. */
  readonly selectedTemplate = computed<TemplateSummary | null>(() => {
    const id = this.selectedTemplateId();
    if (id === null) {
      return null;
    }
    return this.templates().find((t) => t.id === id) ?? null;
  });

  /** Variables personalizadas (no reservadas) en el orden de la plantilla. */
  readonly manualVariables = computed<string[]>(() => {
    const template = this.selectedTemplate();
    if (template === null) {
      return [];
    }
    return template.variables.filter((v) => !RESERVED_PROMPT_VARS.includes(v));
  });

  /** `true` si se puede copiar: plantilla y tarea seleccionadas, variables no
   * vacías (tras trim) y no se está renderizando. */
  readonly canCopy = computed<boolean>(() => {
    if (this.rendering()) {
      return false;
    }
    if (this.selectedTemplate() === null) {
      return false;
    }
    if (this.selectedTaskId() === null) {
      return false;
    }
    return this.manualVariables().every((name) => {
      const value = this.values()[name];
      return typeof value === 'string' && value.trim() !== '';
    });
  });

  constructor(private readonly ipc: MarkboardIpcService) {}

  /** Carga las plantillas conservando la selección actual si sigue existiendo.
   * En la carga inicial prefiere `opencode-implementar`; si no está, la primera. */
  async loadTemplates(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const listed = await this.ipc.listTemplates();
      const templates = Array.isArray(listed) ? listed : [];
      this.templates.set(templates);
      const current = this.selectedTemplateId();
      const kept = current === null ? undefined : templates.find((t) => t.id === current);
      const preferred = templates.find((t) => t.id === DEFAULT_TEMPLATE_ID);
      const next = (current === null ? preferred : (kept ?? preferred)) ?? templates[0] ?? null;
      this.selectedTemplateId.set(next?.id ?? null);
      this.values.set({});
      this.rendered.set(null);
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    } finally {
      this.loading.set(false);
    }
  }

  /** Selecciona una plantilla y reinicia los valores y el render previo. */
  selectTemplate(id: string): void {
    this.selectedTemplateId.set(id);
    this.values.set({});
    this.rendered.set(null);
    this.error.set(null);
  }

  /** Selecciona la tarea destino y descarta el render previo. */
  selectTask(taskId: string): void {
    this.selectedTaskId.set(taskId);
    this.rendered.set(null);
    this.error.set(null);
  }

  /** Asigna un valor de variable personalizada y descarta el render previo. */
  setValue(name: string, value: string): void {
    this.values.update((current) => ({ ...current, [name]: value }));
    this.rendered.set(null);
    this.error.set(null);
  }

  /** Renderiza el prompt para `projectId`/`taskId` usando solo las variables
   * manuales. Ante error deja el `rendered` previo intacto y rellena `error`. */
  async renderPreview(projectId: string, taskId: string): Promise<void> {
    const template = this.selectedTemplate();
    if (template === null) {
      this.error.set({
        code: 'INVALID_INPUT',
        message: 'no hay plantilla seleccionada',
        details: { field: 'templateId', reason: 'no hay plantilla seleccionada' },
      });
      return;
    }

    const values: Record<string, string> = {};
    for (const name of this.manualVariables()) {
      values[name] = this.values()[name] ?? '';
    }

    this.rendering.set(true);
    this.error.set(null);
    try {
      const rendered = await this.ipc.renderPrompt({
        projectId,
        taskId,
        templateId: template.id,
        values,
      });
      this.rendered.set(rendered);
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    } finally {
      this.rendering.set(false);
    }
  }

  /** Copia el prompt al portapapeles, renderizándolo primero si hace falta. */
  async copy(projectId: string, taskId: string): Promise<void> {
    if (this.rendered() === null) {
      await this.renderPreview(projectId, taskId);
    }
    const rendered = this.rendered();
    if (rendered === null) {
      return;
    }
    try {
      await this.ipc.copyToClipboard(rendered);
      this.copied.set(true);
      this.scheduleCopiedReset();
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
    }
  }

  /**
   * Renderiza el prompt de una tarea con la plantilla activa (sin variables
   * manuales) y lo copia al portapapeles. Devuelve el id de la plantilla usada
   * o `null` si falló (el error queda en `error`).
   */
  async copyTaskPrompt(projectId: string, taskId: string): Promise<string | null> {
    const templateId = this.selectedTemplateId();
    if (templateId === null) {
      this.error.set({
        code: 'INVALID_INPUT',
        message: 'no hay plantilla activa',
        details: { field: 'templateId', reason: 'no hay plantilla activa' },
      });
      return null;
    }

    this.error.set(null);
    try {
      const rendered = await this.ipc.renderPrompt({
        projectId,
        taskId,
        templateId,
        values: {},
      });
      await this.ipc.copyToClipboard(rendered);
      this.copied.set(true);
      this.scheduleCopiedReset();
      return templateId;
    } catch (err) {
      this.error.set(this.ipc.normalizeAppError(err));
      return null;
    }
  }

  private scheduleCopiedReset(): void {
    if (this.copiedTimer !== null) {
      clearTimeout(this.copiedTimer);
    }
    this.copiedTimer = setTimeout(() => this.copied.set(false), COPIED_RESET_MS);
  }
}
