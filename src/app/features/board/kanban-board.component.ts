//! Tablero Kanban de 4 columnas fijas (`pendiente`, `en_curso`, `en_revision`,
//! `hecha`) con arrastre entre columnas (solo cambia `estado`), banner de
//! conflicto y panel colapsable de archivos con error. Delega toda la
//! persistencia en `WorkspaceStore`.

import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { CdkDrag, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import type { CdkDragDrop } from '@angular/cdk/drag-drop';

import type { TaskErrorItem, TaskItem, TaskStatus } from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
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

@Component({
  selector: 'app-kanban-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkDropListGroup, CdkDropList, CdkDrag, TaskCardComponent],
  template: `
    <div class="flex h-full min-h-0 flex-col gap-3">
      @if (conflict(); as c) {
        <div
          class="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200"
          role="alert"
        >
          <span class="min-w-0 truncate">
            Conflicto:
            @if (conflictPath(); as path) {
              <code class="rounded bg-red-100 px-1 dark:bg-red-900/60 dark:text-red-100">{{ path }}</code>
            }
            {{ c.message }}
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
          class="flex flex-1 items-center justify-center rounded-lg border border-dashed border-neutral-300 text-sm text-neutral-400 dark:border-neutral-700 dark:text-neutral-500"
        >
          Selecciona un proyecto para ver su tablero.
        </div>
      } @else {
        <div cdkDropListGroup class="flex min-h-0 flex-1 gap-4 overflow-x-auto">
          @for (column of columns; track column.status) {
            <section
              cdkDropList
              [id]="column.status"
              [cdkDropListData]="tasksByStatus()[column.status]"
              [cdkDropListSortingDisabled]="true"
              (cdkDropListDropped)="onDrop($event)"
              class="kanban-column flex w-72 shrink-0 flex-col rounded-xl border border-neutral-200 bg-neutral-100/60 dark:border-neutral-800 dark:bg-neutral-900/70"
            >
              <header
                class="flex items-center justify-between border-b border-neutral-200 px-3 py-2 dark:border-neutral-800"
              >
                <h2 class="text-sm font-semibold text-neutral-700 dark:text-neutral-200">{{ column.label }}</h2>
                <span class="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300">
                  {{ tasksByStatus()[column.status].length }}
                </span>
              </header>
              <div class="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto p-2">
                @for (task of tasksByStatus()[column.status]; track task.id) {
                  <app-task-card
                    cdkDrag
                    [cdkDragData]="task"
                    [task]="task"
                    (openTask)="openTaskCard($event)"
                  />
                } @empty {
                  <p
                    class="rounded-lg border border-dashed border-neutral-300 px-2 py-4 text-center text-xs text-neutral-400 dark:border-neutral-700 dark:text-neutral-500"
                  >
                    Sin tareas
                  </p>
                }
              </div>
            </section>
          }
        </div>
      }

      @if (taskErrors().length > 0) {
        <section class="shrink-0 rounded-lg border border-red-200 bg-white dark:border-red-900/60 dark:bg-neutral-900">
          <button
            type="button"
            class="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold text-red-700 dark:text-red-300"
            [attr.aria-expanded]="errorPanelOpen()"
            (click)="toggleErrorPanel()"
          >
            <span>Archivos con error ({{ taskErrors().length }})</span>
            <span aria-hidden="true">{{ errorPanelOpen() ? '▲' : '▼' }}</span>
          </button>
          @if (errorPanelOpen()) {
            <ul class="max-h-48 overflow-y-auto border-t border-red-100 p-2 dark:border-red-900/50">
              @for (error of taskErrors(); track error.ruta) {
                <li class="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-sm">
                  <span class="min-w-0 truncate">
                    <span class="font-mono text-xs text-neutral-500 dark:text-neutral-400">{{ error.fileName }}</span>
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
                    <span class="ml-2 text-xs text-neutral-500 dark:text-neutral-400">{{ error.message }}</span>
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

  /** Emite el `id` de la tarea al hacer clic en una tarjeta (edición en T-009). */
  readonly openTask = output<string>();
  /** Emite la `ruta` de un archivo con error para abrir el visor raw (T-009). */
  readonly openRawFile = output<string>();

  readonly errorPanelOpen = signal<boolean>(true);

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

  viewRawFile(error: TaskErrorItem): void {
    this.openRawFile.emit(error.ruta);
  }

  reloadFromDisk(): void {
    void this.store.reloadSelectedProject().then(() => this.store.clearConflict());
  }

  toggleErrorPanel(): void {
    this.errorPanelOpen.update((open) => !open);
  }

  private isStatus(value: string): value is TaskStatus {
    return value in STATUS_KEYS;
  }
}
