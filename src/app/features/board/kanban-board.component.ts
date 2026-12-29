//! Tablero Kanban de 4 columnas fijas (`pendiente`, `en_curso`, `en_revision`,
//! `hecha`) con arrastre entre columnas (solo cambia `estado`), estados vacíos
//! ilustrados, banner de conflicto y panel colapsable de archivos con error.
//! Delega toda la persistencia en `WorkspaceStore`.

import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { CdkDrag, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import type { CdkDragDrop } from '@angular/cdk/drag-drop';

import type { TaskErrorItem, TaskItem, TaskStatus } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import type { IconName } from '../../shared/icon.component';
import { IconComponent } from '../../shared/icon.component';
import { TaskCardComponent } from './task-card.component';

interface ColumnDef {
  status: TaskStatus;
  label: string;
}

const COLUMNS: ColumnDef[] = [
  { status: 'pendiente', label: 'Pendiente' },
  { status: 'en_curso', label: 'En curso' },
  { status: 'en_revision', label: 'En revisión' },
  { status: 'hecha', label: 'Hecha' },
];

const STATUS_KEYS: Record<TaskStatus, true> = {
  pendiente: true,
  en_curso: true,
  en_revision: true,
  hecha: true,
};

const EMPTY_TEXT: Record<TaskStatus, string> = {
  pendiente: 'Sin tareas pendientes',
  en_curso: 'Sin tareas en curso',
  en_revision: 'Sin tareas en revisión',
  hecha: 'Completadas',
};

const EMPTY_ICON: Record<TaskStatus, IconName> = {
  pendiente: 'inbox',
  en_curso: 'loader',
  en_revision: 'eye',
  hecha: 'circle-check',
};

const COLUMN_DOT_CLASSES: Record<TaskStatus, string> = {
  pendiente: 'bg-sky-500',
  en_curso: 'bg-amber-500',
  en_revision: 'bg-violet-500',
  hecha: 'bg-emerald-500',
};

/** Normaliza texto para búsquedas sin distinguir mayúsculas ni tildes. */
function normalizeFilterText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function matchesQuery(task: TaskItem, tokens: string[]): boolean {
  const haystack = normalizeFilterText(`${task.id} ${task.titulo}`);
  return tokens.every((token) => haystack.includes(token));
}

@Component({
  selector: 'app-kanban-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkDropListGroup, CdkDropList, CdkDrag, TaskCardComponent, IconComponent],
  template: `
    <div class="flex h-full min-h-0 flex-col gap-3">
      @if (conflict(); as c) {
        <div
          class="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200"
          role="alert"
        >
          <span class="flex min-w-0 items-center gap-2">
            <app-icon name="alert-triangle" [size]="15" />
            <span class="min-w-0 truncate">
              Conflicto:
              @if (conflictPath(); as path) {
                <code class="rounded bg-red-100 px-1 dark:bg-red-900/60 dark:text-red-100">{{ path }}</code>
              }
              {{ c.message }}
            </span>
          </span>
          <button
            type="button"
            class="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 font-medium text-red-700 hover:bg-red-100 dark:border-red-700 dark:bg-red-900/40 dark:text-red-200 dark:hover:bg-red-900/70"
            (click)="reloadFromDisk()"
          >
            Recargar desde disco
          </button>
        </div>
      }

      @if (selectedProjectId() === null) {
        <div
          class="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-neutral-300 text-sm text-neutral-400 dark:border-night-border dark:text-night-muted"
        >
          <app-icon name="layout-dashboard" [size]="24" />
          <span>Selecciona un proyecto para ver su tablero.</span>
        </div>
      } @else {
        <div cdkDropListGroup class="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-1">
          @for (column of columns; track column.status) {
            <section
              cdkDropList
              [id]="column.status"
              [cdkDropListData]="visibleTasksByStatus()[column.status]"
              [cdkDropListSortingDisabled]="true"
              (cdkDropListDropped)="onDrop($event)"
              class="kanban-column flex min-w-[14.5rem] flex-1 flex-col rounded-xl border border-neutral-200/80 bg-neutral-100/70 dark:border-night-border dark:bg-night-panel"
            >
              <header
                class="flex items-center justify-between border-b border-neutral-200/80 px-3 py-2.5 dark:border-night-border"
              >
                <h2 class="flex min-w-0 items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-neutral-600 dark:text-night-muted">
                  <span
                    class="h-2 w-2 shrink-0 rounded-full"
                    [class]="columnDotClasses(column.status)"
                    aria-hidden="true"
                  ></span>
                  <span class="truncate">{{ column.label }}</span>
                </h2>
                <span class="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-neutral-500 shadow-sm ring-1 ring-neutral-200/70 dark:bg-night-card dark:text-night-text dark:ring-night-card-border">
                  {{ visibleTasksByStatus()[column.status].length }}
                </span>
              </header>
              <div class="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto p-2">
                @for (task of visibleTasksByStatus()[column.status]; track task.id; let i = $index) {
                  <app-task-card
                    cdkDrag
                    [cdkDragData]="task"
                    [task]="task"
                    [templateId]="templateId()"
                    [copied]="copiedTaskId() === task.id"
                    [isNext]="column.status === 'pendiente' && i === 0"
                    (openTask)="openTaskCard($event)"
                    (copyPrompt)="copyPrompt.emit($event)"
                    (approveTask)="approveTask($event)"
                    (viewFile)="viewFile.emit($event)"
                    (copyPath)="copyPath.emit($event)"
                    (openComments)="openComments.emit($event)"
                  />
                } @empty {
                  <div
                    class="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-neutral-300/80 bg-white/50 px-3 py-8 text-center dark:border-night-border dark:bg-night-base/40"
                  >
                    <app-icon
                      [name]="hasFilter() ? 'search' : emptyIcon(column.status)"
                      [size]="20"
                      class="text-neutral-300 dark:text-night-muted"
                    />
                    <p class="text-xs font-medium text-neutral-400 dark:text-night-muted">
                      {{ hasFilter() ? 'Sin coincidencias' : emptyText(column.status) }}
                    </p>
                  </div>
                }
              </div>
            </section>
          }
        </div>
      }

      @if (taskErrors().length > 0) {
        <section class="shrink-0 rounded-lg border border-red-200 bg-white dark:border-red-900/60 dark:bg-night-panel">
          <button
            type="button"
            class="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold text-red-700 dark:text-red-300"
            [attr.aria-expanded]="errorPanelOpen()"
            (click)="toggleErrorPanel()"
          >
            <span class="flex items-center gap-2">
              <app-icon name="alert-triangle" [size]="15" />
              Archivos con error ({{ taskErrors().length }})
            </span>
            <app-icon [name]="errorPanelOpen() ? 'chevron-up' : 'chevron-down'" [size]="15" />
          </button>
          @if (errorPanelOpen()) {
            <ul class="max-h-48 overflow-y-auto border-t border-red-100 p-2 dark:border-red-900/50">
              @for (error of taskErrors(); track error.ruta) {
                <li class="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-sm">
                  <span class="min-w-0 truncate">
                    <span class="font-mono text-xs text-neutral-500 dark:text-night-muted">{{ error.fileName }}</span>
                    @if (error.code === 'DUPLICATE_TASK_ID') {
                      <span
                        class="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/60 dark:text-red-200"
                      >
                        ID duplicado: {{ error.duplicateId }}
                      </span>
                    } @else {
                      <span
                        class="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/50 dark:text-amber-200"
                      >
                        Frontmatter inválido
                      </span>
                    }
                    <span class="ml-2 text-xs text-neutral-500 dark:text-night-muted">{{ error.message }}</span>
                  </span>
                  <button
                    type="button"
                    class="shrink-0 text-xs font-medium text-blue-600 underline dark:text-blue-400"
                    (click)="viewRawFile(error)"
                  >
                    Ver archivo
                  </button>
                </li>
              }
            </ul>
          }
        </section>
      }
    </div>
  `,
})
export class KanbanBoardComponent {
  private readonly store = inject(WorkspaceStore);

  readonly columns: ColumnDef[] = COLUMNS;
  readonly tasksByStatus = this.store.tasksByStatus;
  readonly taskErrors = this.store.taskErrors;
  readonly conflict = this.store.conflict;
  readonly selectedProjectId = this.store.selectedProjectId;

  /** Plantilla activa del header, usada por las tarjetas para copiar prompts. */
  readonly templateId = input<string | null>(null);
  /** ID de la tarjeta que acaba de copiar su prompt (check temporal). */
  readonly copiedTaskId = input<string | null>(null);
  /** Texto del filtro rápido del header (filtra en memoria, sin tocar archivos). */
  readonly filterQuery = input<string>('');

  /** Emite el `id` de la tarea al hacer clic en una tarjeta (edición en T-009). */
  readonly openTask = output<string>();
  /** Emite la `ruta` de un archivo con error para abrir el visor raw (T-009). */
  readonly openRawFile = output<string>();
  /** Emite el `id` de la tarea al pedir copiar su prompt con la plantilla activa. */
  readonly copyPrompt = output<string>();
  /** Emite la tarea al pedir ver su archivo markdown crudo. */
  readonly viewFile = output<TaskItem>();
  /** Emite la tarea al pedir copiar su ruta relativa. */
  readonly copyPath = output<TaskItem>();
  /** Emite el `id` de la tarea al abrir el panel de comentarios. */
  readonly openComments = output<string>();

  readonly errorPanelOpen = signal<boolean>(true);

  private readonly filterTokens = computed<string[]>(() => {
    const query = normalizeFilterText(this.filterQuery().trim());
    return query === '' ? [] : query.split(/\s+/);
  });

  readonly hasFilter = computed<boolean>(() => this.filterTokens().length > 0);

  readonly visibleTasksByStatus = computed<Record<TaskStatus, TaskItem[]>>(() => {
    const grouped = this.tasksByStatus();
    const tokens = this.filterTokens();
    if (tokens.length === 0) {
      return grouped;
    }
    return {
      pendiente: grouped.pendiente.filter((task) => matchesQuery(task, tokens)),
      en_curso: grouped.en_curso.filter((task) => matchesQuery(task, tokens)),
      en_revision: grouped.en_revision.filter((task) => matchesQuery(task, tokens)),
      hecha: grouped.hecha.filter((task) => matchesQuery(task, tokens)),
    };
  });

  readonly conflictPath = computed<string | null>(() => {
    const c = this.conflict();
    if (c === null) {
      return null;
    }
    const path = c.details?.['path'];
    return typeof path === 'string' ? path : null;
  });

  onDrop(event: CdkDragDrop<TaskItem[]>): void {
    if (event.previousContainer === event.container) {
      return;
    }
    const task = event.item.data as TaskItem | undefined;
    const targetStatus = event.container.id as string;
    if (task === undefined || !this.isStatus(targetStatus)) {
      return;
    }
    void this.store.moveTaskStatus(task.id, targetStatus);
  }

  openTaskCard(id: string): void {
    this.openTask.emit(id);
  }

  approveTask(id: string): void {
    void this.store.moveTaskStatus(id, 'hecha');
  }

  viewRawFile(error: TaskErrorItem): void {
    this.openRawFile.emit(error.ruta);
  }

  reloadFromDisk(): void {
    void this.store.reloadSelectedProject().then(() => this.store.clearConflict());
  }

  toggleErrorPanel(): void {
    this.errorPanelOpen.update((open) => !open);
  }

  emptyText(status: TaskStatus): string {
    return EMPTY_TEXT[status];
  }

  emptyIcon(status: TaskStatus): IconName {
    return EMPTY_ICON[status];
  }

  columnDotClasses(status: TaskStatus): string {
    return COLUMN_DOT_CLASSES[status];
  }

  private isStatus(value: string): value is TaskStatus {
    return value in STATUS_KEYS;
  }
}
