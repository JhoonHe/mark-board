//! Tarjeta de tarea del tablero Kanban: muestra `id`, `titulo`, badge de
//! `prioridad` y `creada` opcional. Emite `openTask` (con el `id`) al hacer clic.

import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { TaskItem, TaskPriority } from '../../core/models/markboard.models';

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  baja: 'Baja',
  media: 'Media',
  alta: 'Alta',
};

const PRIORITY_BADGE_CLASSES: Record<TaskPriority, string> = {
  baja: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-200',
  media: 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-200',
  alta: 'bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-200',
};

@Component({
  selector: 'app-task-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block cursor-grab rounded-lg border border-neutral-200 bg-white p-3 shadow-sm hover:border-blue-300 dark:border-neutral-700 dark:bg-neutral-800 dark:shadow-none dark:hover:border-blue-600',
    '(click)': 'onClick()',
  },
  template: `
    <div class="flex items-start justify-between gap-2">
      <span class="font-mono text-xs font-medium text-neutral-500 dark:text-neutral-400">{{ task().id }}</span>
      <span
        class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4"
        [class]="badgeClasses()"
      >
        {{ priorityLabel() }}
      </span>
    </div>
    <p class="mt-1 text-sm font-medium leading-snug text-neutral-900 dark:text-neutral-100">{{ task().titulo }}</p>
    @if (task().creada !== null) {
      <p class="mt-1 text-xs text-neutral-400 dark:text-neutral-500">Creada: {{ task().creada }}</p>
    }
  `,
})
export class TaskCardComponent {
  readonly task = input.required<TaskItem>();

  /** Emite el `id` de la tarea al hacer clic en la tarjeta. */
  readonly openTask = output<string>();

  protected readonly priorityLabel = (): string => PRIORITY_LABELS[this.task().prioridad];
  protected readonly badgeClasses = (): string => PRIORITY_BADGE_CLASSES[this.task().prioridad];

  onClick(): void {
    this.openTask.emit(this.task().id);
  }
}
