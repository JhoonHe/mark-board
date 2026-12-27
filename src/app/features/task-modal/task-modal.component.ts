//! Modal reutilizable para crear tareas, editar tareas enviando solo los campos
//! modificados (junto a `expectedHash`) y visor raw de solo lectura para
//! archivos con error. Toda la persistencia se delega en `WorkspaceStore`.

import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import type {
  CreateTaskInput,
  TaskErrorItem,
  TaskItem,
  TaskPriority,
  TaskStatus,
  UpdateTaskInput,
} from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { IconComponent } from '../../shared/icon.component';

export type TaskModalMode = 'create' | 'edit' | 'raw';

/** Campos editables que pueden enviarse en un `UpdateTaskInput`. */
type EditableTaskFields = Pick<
  UpdateTaskInput,
  'titulo' | 'estado' | 'prioridad' | 'body'
>;

const STATUS_OPTIONS: ReadonlyArray<{ value: TaskStatus; label: string }> = [
  { value: 'pendiente', label: 'Pendiente' },
  { value: 'en_curso', label: 'En curso' },
  { value: 'en_revision', label: 'En revisión' },
  { value: 'hecha', label: 'Hecha' },
];

const PRIORITY_OPTIONS: ReadonlyArray<{ value: TaskPriority; label: string }> = [
  { value: 'baja', label: 'Baja' },
  { value: 'media', label: 'Media' },
  { value: 'alta', label: 'Alta' },
];

const BODY_PLACEHOLDER = '## Objetivo\n\n## Archivos que puede tocar\n\n## Verificación';

@Component({
  selector: 'app-task-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
      (click)="close.emit()"
    >
      <div
        class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="title()"
        (click)="onDialogClick($event)"
      >
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border">
          <h2 class="flex items-center gap-2 text-base font-semibold text-neutral-900 dark:text-night-text">
            <app-icon
              [name]="mode() === 'raw' ? 'file-text' : mode() === 'create' ? 'plus' : 'pencil'"
              [size]="16"
              class="text-neutral-400 dark:text-night-muted"
            />
            {{ title() }}
          </h2>
          <button
            type="button"
            class="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
            aria-label="Cerrar"
            (click)="close.emit()"
          >
            <app-icon name="x" [size]="16" />
          </button>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto p-5">
          @if (mode() === 'raw') {
            <div class="flex flex-col gap-3">
              @if (errorMessage(); as msg) {
                <div class="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                  <app-icon name="alert-triangle" [size]="15" class="mt-0.5" />
                  <span>{{ msg }}</span>
                </div>
              }
              <p class="font-mono text-xs text-neutral-500 dark:text-night-muted">
                {{ rawRuta() }}
              </p>
              <pre
                class="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs text-neutral-800 dark:border-night-card-border dark:bg-night-base dark:text-night-text"
              >{{ rawContent() }}</pre>
            </div>
          } @else {
            <form class="flex flex-col gap-4" (submit)="save()">
              @if (mode() === 'edit') {
                <div class="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs leading-5 text-neutral-600 dark:border-night-card-border dark:bg-night-card/60 dark:text-night-muted">
                  <p>ID: <span class="font-mono">{{ task()?.id }}</span></p>
                  <p>Ruta: <span class="font-mono">{{ task()?.ruta }}</span></p>
                  <p>
                    Creada: <span class="font-mono">{{ task()?.creada ?? '—' }}</span>
                    · EOL: <span class="font-mono">{{ task()?.eol }}</span>
                    · BOM: {{ task()?.hasBom ? 'sí' : 'no' }}
                  </p>
                </div>
              }

              @if (error(); as err) {
                <div class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
                  {{ err.message }}
                </div>
              }

              @if (conflict(); as c) {
                <div class="flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200" role="alert">
                  <span>Conflicto: {{ c.message }}</span>
                  <button
                    type="button"
                    class="self-start rounded-md border border-red-300 bg-white px-3 py-1 font-medium text-red-700 hover:bg-red-100 dark:border-red-700 dark:bg-red-900/40 dark:text-red-200 dark:hover:bg-red-900/70"
                    (click)="reloadFromDisk()"
                  >
                    Recargar desde disco
                  </button>
                </div>
              }

              <label class="flex flex-col gap-1">
                <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Título</span>
                <input
                  type="text"
                  name="titulo"
                  class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="titulo()"
                  (input)="onTitulo($event)"
                />
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Estado</span>
                <select
                  name="estado"
                  class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="estado()"
                  (change)="onEstado($event)"
                >
                  @for (option of statusOptions; track option.value) {
                    <option [value]="option.value">{{ option.label }}</option>
                  }
                </select>
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Prioridad</span>
                <select
                  name="prioridad"
                  class="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="prioridad()"
                  (change)="onPrioridad($event)"
                >
                  @for (option of priorityOptions; track option.value) {
                    <option [value]="option.value">{{ option.label }}</option>
                  }
                </select>
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-sm font-medium text-neutral-700 dark:text-night-text">Cuerpo</span>
                <textarea
                  name="body"
                  rows="10"
                  class="resize-y rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:placeholder:text-night-muted"
                  [placeholder]="bodyPlaceholder()"
                  [value]="body()"
                  (input)="onBody($event)"
                ></textarea>
              </label>
            </form>
          }
        </div>

        @if (mode() !== 'raw') {
          <footer class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border">
            <button
              type="button"
              class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
              (click)="close.emit()"
            >
              Cancelar
            </button>
            <button
              type="button"
              class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              [disabled]="saveDisabled()"
              (click)="save()"
            >
              {{ saveLabel() }}
            </button>
          </footer>
        }
      </div>
    </div>
  `,
})
export class TaskModalComponent implements OnInit {
  private readonly store = inject(WorkspaceStore);

  /** Modo del modal: crear tarea, editar tarea o visor raw de solo lectura. */
  readonly mode = input.required<TaskModalMode>();
  /** Tarea a editar (solo en modo `edit`). */
  readonly task = input<TaskItem | null>(null);
  /** Archivo con error a visualizar (solo en modo `raw`). */
  readonly errorItem = input<TaskErrorItem | null>(null);

  /** Se emite al cerrar el modal (cancelar, éxito o recarga desde disco). */
  readonly close = output<void>();

  readonly statusOptions = STATUS_OPTIONS;
  readonly priorityOptions = PRIORITY_OPTIONS;

  readonly titulo = signal('');
  readonly estado = signal<TaskStatus>('pendiente');
  readonly prioridad = signal<TaskPriority>('media');
  readonly body = signal('');

  readonly rawContent = signal('');

  /** Señales globales del store expuestas para el aviso inline de errores. */
  readonly error = this.store.error;
  readonly conflict = this.store.conflict;

  readonly title = computed<string>(() => {
    switch (this.mode()) {
      case 'create':
        return 'Nueva tarea';
      case 'edit':
        return 'Editar tarea';
      case 'raw':
        return this.errorItem() !== null ? 'Archivo con error' : 'Archivo';
    }
  });

  readonly rawRuta = computed<string>(() => {
    const item = this.errorItem();
    if (item !== null) {
      return item.ruta;
    }
    return this.task()?.ruta ?? '';
  });

  readonly saveLabel = computed<string>(() =>
    this.mode() === 'create' ? 'Crear tarea' : 'Guardar',
  );

  readonly bodyPlaceholder = computed<string>(() =>
    this.mode() === 'create' ? BODY_PLACEHOLDER : '',
  );

  readonly errorMessage = computed<string>(() => {
    const item = this.errorItem();
    if (item === null) {
      return '';
    }
    return item.code === 'DUPLICATE_TASK_ID'
      ? `ID duplicado: ${item.duplicateId ?? ''} — ${item.message}`
      : `Frontmatter inválido — ${item.message}`;
  });

  /** Solo los campos que difieren del `TaskItem` inicial (Regla 7). */
  readonly changedFields = computed<EditableTaskFields>(() => {
    const task = this.task();
    if (this.mode() !== 'edit' || task === null) {
      return {};
    }
    const fields: EditableTaskFields = {};
    const titulo = this.titulo().trim();
    if (titulo !== task.titulo) {
      fields.titulo = titulo;
    }
    if (this.estado() !== task.estado) {
      fields.estado = this.estado();
    }
    if (this.prioridad() !== task.prioridad) {
      fields.prioridad = this.prioridad();
    }
    if (this.body() !== task.body) {
      fields.body = this.body();
    }
    return fields;
  });

  readonly hasChanges = computed<boolean>(() => Object.keys(this.changedFields()).length > 0);

  readonly saveDisabled = computed<boolean>(() => {
    if (this.mode() === 'create') {
      return this.titulo().trim().length === 0;
    }
    return this.titulo().trim().length === 0 || !this.hasChanges();
  });

  ngOnInit(): void {
    this.store.clearError();
    this.store.clearConflict();
    if (this.mode() === 'raw') {
      void this.loadRaw();
      return;
    }
    this.resetDraft();
  }

  onDialogClick(event: Event): void {
    event.stopPropagation();
  }

  onTitulo(event: Event): void {
    this.titulo.set((event.target as HTMLInputElement).value);
  }

  onEstado(event: Event): void {
    this.estado.set((event.target as HTMLSelectElement).value as TaskStatus);
  }

  onPrioridad(event: Event): void {
    this.prioridad.set((event.target as HTMLSelectElement).value as TaskPriority);
  }

  onBody(event: Event): void {
    this.body.set((event.target as HTMLTextAreaElement).value);
  }

  save(): void {
    if (this.saveDisabled()) {
      return;
    }
    if (this.mode() === 'create') {
      void this.create();
    } else {
      void this.edit();
    }
  }

  reloadFromDisk(): void {
    void this.store.reloadSelectedProject().then(() => {
      this.store.clearConflict();
      this.close.emit();
    });
  }

  private resetDraft(): void {
    const task = this.task();
    if (this.mode() === 'edit' && task !== null) {
      this.titulo.set(task.titulo);
      this.estado.set(task.estado);
      this.prioridad.set(task.prioridad);
      this.body.set(task.body);
    } else {
      this.titulo.set('');
      this.estado.set('pendiente');
      this.prioridad.set('media');
      this.body.set('');
    }
  }

  private async create(): Promise<void> {
    const projectId = this.store.selectedProjectId();
    if (projectId === null) {
      return;
    }
    const input: CreateTaskInput = {
      projectId,
      titulo: this.titulo().trim(),
      estado: this.estado(),
      prioridad: this.prioridad(),
    };
    const body = this.body();
    if (body !== '') {
      input.body = body;
    }
    const created = await this.store.createTask(input);
    if (created !== null) {
      this.close.emit();
    }
  }

  private async edit(): Promise<void> {
    const task = this.task();
    const projectId = this.store.selectedProjectId();
    if (task === null || projectId === null) {
      return;
    }
    const input: UpdateTaskInput = {
      projectId,
      taskId: task.id,
      expectedHash: task.hash,
      ...this.changedFields(),
    };
    await this.store.updateTask(input);
    if (this.store.conflict() === null && this.store.error() === null) {
      this.close.emit();
    }
  }

  private async loadRaw(): Promise<void> {
    const ruta = this.rawRuta();
    if (ruta === '') {
      return;
    }
    const content = await this.store.readTaskRaw(ruta);
    this.rawContent.set(content ?? '');
  }
}
