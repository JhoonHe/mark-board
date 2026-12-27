//! Modal de generación de prompts (Fase 3): selección de plantilla y tarea,
//! formulario para variables manuales, vista previa en vivo renderizada por
//! Rust y copia al portapapeles. Toda la lógica de estado vive en
//! `PromptsStore` y `WorkspaceStore`.

import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
} from '@angular/core';

import { WorkspaceStore } from '../../core/state/workspace.store';
import { PromptsStore } from '../../core/state/prompts.store';
import { IconComponent } from '../../shared/icon.component';

const RENDER_DEBOUNCE_MS = 250;
const PREVIEW_PLACEHOLDER = 'La vista previa aparece aquí';

@Component({
  selector: 'app-prompt-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
      (click)="close.emit()"
    >
      <div
        class="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
        role="dialog"
        aria-modal="true"
        aria-label="Generar prompt"
        (click)="onDialogClick($event)"
      >
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border">
          <h2 class="text-base font-semibold text-neutral-900 dark:text-night-text">Generar prompt</h2>
          <button
            type="button"
            class="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
            aria-label="Cerrar"
            (click)="close.emit()"
          >
            <app-icon name="x" [size]="16" />
          </button>
        </header>

        <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
          @if (error(); as err) {
            <div
              class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
              role="alert"
            >
              <span class="font-mono text-xs">{{ err.code }}</span>
              <span class="ml-2">{{ err.message }}</span>
            </div>
          }

          <div class="grid gap-4 sm:grid-cols-2">
            <label class="flex flex-col gap-1">
              <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Plantilla</span>
              <select
                name="templateId"
                class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                [value]="selectedTemplateId() ?? ''"
                [disabled]="loading() || templates().length === 0"
                (change)="onTemplateChange($event)"
              >
                @if (templates().length === 0) {
                  <option value="">Sin plantillas</option>
                }
                @for (template of templates(); track template.id) {
                  <option [value]="template.id" [selected]="template.id === selectedTemplateId()">
                    {{ template.id }}
                  </option>
                }
              </select>
            </label>

            <label class="flex flex-col gap-1">
              <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Tarea</span>
              <select
                name="taskId"
                class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                [value]="selectedTaskId() ?? ''"
                [disabled]="tasks().length === 0"
                (change)="onTaskChange($event)"
              >
                @if (tasks().length === 0) {
                  <option value="">Sin tareas</option>
                }
                @for (task of tasks(); track task.id) {
                  <option [value]="task.id" [selected]="task.id === selectedTaskId()">
                    {{ task.id }} — {{ task.titulo }}
                  </option>
                }
              </select>
            </label>
          </div>

          @if (manualVariables().length > 0) {
            <div class="flex flex-col gap-3">
              <h3 class="text-sm font-semibold text-neutral-700 dark:text-night-text">Variables</h3>
              @for (name of manualVariables(); track name) {
                <label class="flex flex-col gap-1">
                  <span class="font-mono text-xs text-neutral-600 dark:text-night-muted">{{ variableLabel(name) }}</span>
                  <input
                    type="text"
                    class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                    [attr.name]="name"
                    [value]="valueFor(name)"
                    (input)="onValueInput(name, $event)"
                  />
                </label>
              }
            </div>
          }

          <div class="flex flex-col gap-1">
            <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Vista previa</span>
            <pre
              class="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs text-neutral-800 dark:border-night-card-border dark:bg-night-base dark:text-night-text"
            >{{ previewText() }}</pre>
          </div>
        </div>

        <footer class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border">
          @if (copied()) {
            <span class="text-sm font-medium text-green-700 dark:text-green-400" role="status">Copiado</span>
          }
          @if (rendering()) {
            <span class="text-xs text-neutral-500 dark:text-night-muted">Renderizando…</span>
          }
          <button
            type="button"
            class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
            (click)="close.emit()"
          >
            Cerrar
          </button>
          <button
            type="button"
            class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            [disabled]="!canCopy()"
            (click)="onCopy()"
          >
            Copiar
          </button>
        </footer>
      </div>
    </div>
  `,
})
export class PromptModalComponent implements OnInit {
  private readonly promptsStore = inject(PromptsStore);
  private readonly workspaceStore = inject(WorkspaceStore);
  private readonly destroyRef = inject(DestroyRef);

  /** Tarea abierta/seleccionada en el tablero, si la hay, como valor por defecto. */
  readonly initialTaskId = input<string | null>(null);

  /** Se emite al cerrar el modal. */
  readonly close = output<void>();

  readonly templates = this.promptsStore.templates;
  readonly selectedTemplateId = this.promptsStore.selectedTemplateId;
  readonly selectedTaskId = this.promptsStore.selectedTaskId;
  readonly manualVariables = this.promptsStore.manualVariables;
  readonly rendered = this.promptsStore.rendered;
  readonly loading = this.promptsStore.loading;
  readonly rendering = this.promptsStore.rendering;
  readonly error = this.promptsStore.error;
  readonly copied = this.promptsStore.copied;
  readonly tasks = this.workspaceStore.tasks;

  readonly canCopy = computed<boolean>(() => {
    if (this.workspaceStore.selectedProjectId() === null) {
      return false;
    }
    return this.promptsStore.canCopy();
  });

  readonly previewText = computed<string>(() => this.rendered() ?? PREVIEW_PLACEHOLDER);

  private renderTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.cancelScheduledRender());

    effect((onCleanup) => {
      const projectId = this.workspaceStore.selectedProjectId();
      const loading = this.promptsStore.loading();
      const templateId = this.promptsStore.selectedTemplateId();
      const taskId = this.promptsStore.selectedTaskId();
      // Leer `values` registra la dependencia para re-renderizar al editar variables.
      this.promptsStore.values();

      this.cancelScheduledRender();

      if (loading || projectId === null || templateId === null || taskId === null) {
        return;
      }

      this.renderTimer = setTimeout(() => {
        this.renderTimer = null;
        void this.promptsStore.renderPreview(projectId, taskId);
      }, RENDER_DEBOUNCE_MS);

      onCleanup(() => this.cancelScheduledRender());
    });
  }

  ngOnInit(): void {
    const tasks = this.workspaceStore.tasks();
    const preferred = this.initialTaskId();
    const defaultTaskId =
      preferred !== null && tasks.some((task) => task.id === preferred)
        ? preferred
        : (tasks[0]?.id ?? null);

    if (defaultTaskId !== null) {
      this.promptsStore.selectTask(defaultTaskId);
    } else {
      this.promptsStore.selectedTaskId.set(null);
      this.promptsStore.rendered.set(null);
    }

    void this.promptsStore.loadTemplates();
  }

  onDialogClick(event: Event): void {
    event.stopPropagation();
  }

  onTemplateChange(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    if (id !== '') {
      this.promptsStore.selectTemplate(id);
    }
  }

  onTaskChange(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    if (id !== '') {
      this.promptsStore.selectTask(id);
    }
  }

  onValueInput(name: string, event: Event): void {
    this.promptsStore.setValue(name, (event.target as HTMLInputElement).value);
  }

  onCopy(): void {
    const projectId = this.workspaceStore.selectedProjectId();
    const taskId = this.promptsStore.selectedTaskId();
    if (projectId === null || taskId === null || !this.canCopy()) {
      return;
    }
    this.cancelScheduledRender();
    void this.promptsStore.copy(projectId, taskId);
  }

  variableLabel(name: string): string {
    return `{{${name}}}`;
  }

  valueFor(name: string): string {
    return this.promptsStore.values()[name] ?? '';
  }

  private cancelScheduledRender(): void {
    if (this.renderTimer !== null) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
  }
}
