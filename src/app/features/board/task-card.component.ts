//! Tarjeta de tarea del tablero Kanban: ID, badge de prioridad, título, pie
//! discreto y acciones directas (copiar prompt, editar, menú rápido y aprobar
//! en revisión). No muestra `creada` en la columna; ese dato vive en el modal.

import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { TaskItem, TaskPriority } from '../../core/models/markboard.models';
import { IconComponent } from '../../shared/icon.component';

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  baja: 'Baja',
  media: 'Media',
  alta: 'Alta',
};

const PRIORITY_BADGE_CLASSES: Record<TaskPriority, string> = {
  baja:
    'bg-neutral-100 text-neutral-600 dark:bg-neutral-700/70 dark:text-neutral-300',
  media:
    'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70',
  alta:
    'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200/80 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-800/70',
};

const PRIORITY_DOT_CLASSES: Record<TaskPriority, string> = {
  baja: 'bg-neutral-400 dark:bg-neutral-500',
  media: 'bg-amber-500',
  alta: 'bg-red-500',
};

@Component({
  selector: 'app-task-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  host: {
    class: 'block cursor-grab select-none active:cursor-grabbing',
    '(click)': 'onClick()',
  },
  template: `
    <div
      class="group relative rounded-lg border bg-white p-3 shadow-sm transition-all duration-150 hover:shadow-md dark:bg-neutral-800/90 dark:shadow-none dark:hover:bg-neutral-800"
      [class]="cardClasses()"
    >
      <div class="flex items-start justify-between gap-1.5">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          @if (isRunning()) {
            <span
              class="inline-flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-500 ring-2 ring-amber-400/25"
              title="En ejecución"
              aria-hidden="true"
            ></span>
          }
          <span class="font-mono text-[11px] font-semibold tracking-tight text-neutral-500 dark:text-neutral-400">
            {{ task().id }}
          </span>
          <span
            class="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-4"
            [class]="badgeClasses()"
          >
            <span class="h-1.5 w-1.5 rounded-full" [class]="dotClasses()" aria-hidden="true"></span>
            {{ priorityLabel() }}
          </span>
        </div>

        <div
          class="-mr-1 -mt-1 flex shrink-0 items-center gap-0.5"
          (mousedown)="stop($event)"
        >
          @if (task().estado === 'en_revision') {
            <button
              type="button"
              class="flex h-5 w-5 items-center justify-center rounded-md text-emerald-600 transition-colors hover:bg-emerald-50 hover:text-emerald-700 dark:text-emerald-400 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
              title="Aprobar y marcar como hecha"
              aria-label="Aprobar y marcar como hecha"
              (click)="onApprove($event)"
            >
              <app-icon name="circle-check" [size]="15" />
            </button>
          }
          <button
            type="button"
            class="flex h-5 w-5 items-center justify-center rounded-md transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-700/70"
            [class]="
              copied()
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200'
            "
            [attr.title]="copyTooltip()"
            [attr.aria-label]="copyTooltip()"
            (click)="onCopyPrompt($event)"
          >
            <app-icon [name]="copied() ? 'check' : 'copy'" [size]="14" />
          </button>
          <button
            type="button"
            class="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-neutral-700/70 dark:hover:text-neutral-200"
            title="Editar tarea"
            aria-label="Editar tarea"
            (click)="onEdit($event)"
          >
            <app-icon name="pencil" [size]="14" />
          </button>
          <button
            type="button"
            class="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-neutral-700/70 dark:hover:text-neutral-200"
            title="Más acciones"
            aria-label="Más acciones"
            [attr.aria-expanded]="menuOpen()"
            (click)="toggleMenu($event)"
          >
            <app-icon name="more-horizontal" [size]="14" />
          </button>
        </div>
      </div>

      @if (isNext()) {
        <div class="mt-2 flex">
          <span
            class="inline-flex shrink-0 items-center rounded bg-sky-50 px-1.5 py-0.5 text-[9px] font-bold uppercase leading-4 tracking-wider text-sky-700 ring-1 ring-inset ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/70"
          >
            SIGUIENTE
          </span>
        </div>
      }

      <p
        class="break-words text-sm font-medium leading-snug text-neutral-900 dark:text-neutral-100"
        [class]="isNext() ? 'mt-1.5' : 'mt-2'"
      >
        {{ task().titulo }}
      </p>

      <div
        class="mt-2.5 flex items-center gap-1.5 border-t border-neutral-100 pt-2 text-[11px] text-neutral-400 dark:border-neutral-700/60 dark:text-neutral-500"
        [title]="task().ruta"
      >
        <app-icon name="file-text" [size]="12" />
        <span class="truncate font-mono"># {{ task().id }} · markdown</span>
      </div>

      @if (menuOpen()) {
        <button
          type="button"
          class="fixed inset-0 z-10 cursor-default"
          aria-label="Cerrar menú"
          tabindex="-1"
          (mousedown)="stop($event)"
          (click)="closeMenu($event)"
        ></button>
        <div
          class="absolute right-2 top-9 z-20 w-40 overflow-hidden rounded-lg border border-neutral-200 bg-white p-1 text-xs shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          role="menu"
          (mousedown)="stop($event)"
        >
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-neutral-700 transition-colors hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800"
            role="menuitem"
            (click)="onViewFile($event)"
          >
            <app-icon name="file-text" [size]="13" />
            Ver archivo
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-neutral-700 transition-colors hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800"
            role="menuitem"
            (click)="onCopyPath($event)"
          >
            <app-icon name="copy" [size]="13" />
            Copiar ruta
          </button>
        </div>
      }
    </div>
  `,
})
export class TaskCardComponent {
  readonly task = input.required<TaskItem>();
  /** Plantilla activa para el tooltip y la acción de copiar prompt. */
  readonly templateId = input<string | null>(null);
  /** `true` durante 1.5 s tras copiar el prompt de esta tarjeta. */
  readonly copied = input<boolean>(false);
  /** Marca la primera tarjeta de `Pendiente` como siguiente a ejecutar. */
  readonly isNext = input<boolean>(false);

  /** Emite el `id` de la tarea al abrirla para editar. */
  readonly openTask = output<string>();
  /** Emite el `id` de la tarea al pedir copiar su prompt. */
  readonly copyPrompt = output<string>();
  /** Emite el `id` de la tarea al aprobarla desde `En revisión`. */
  readonly approveTask = output<string>();
  /** Emite la tarea al pedir ver su archivo markdown crudo. */
  readonly viewFile = output<TaskItem>();
  /** Emite la tarea al pedir copiar su ruta relativa. */
  readonly copyPath = output<TaskItem>();

  readonly menuOpen = signal<boolean>(false);

  protected readonly priorityLabel = computed<string>(() => PRIORITY_LABELS[this.task().prioridad]);
  protected readonly badgeClasses = computed<string>(
    () => PRIORITY_BADGE_CLASSES[this.task().prioridad],
  );
  protected readonly dotClasses = computed<string>(
    () => PRIORITY_DOT_CLASSES[this.task().prioridad],
  );
  protected readonly isRunning = computed<boolean>(() => this.task().estado === 'en_curso');
  protected readonly copyTooltip = computed<string>(
    () => `Copiar prompt (${this.templateId() ?? 'sin plantilla'})`,
  );
  protected readonly cardClasses = computed<string>(() => {
    const base =
      'border-neutral-200 hover:border-sky-300 dark:border-neutral-700/80 dark:hover:border-sky-600/70';
    if (this.task().estado === 'en_curso') {
      return 'border-amber-300/90 ring-1 ring-amber-200/70 hover:border-amber-400 dark:border-amber-500/50 dark:ring-amber-500/20 dark:hover:border-amber-400/70';
    }
    if (this.isNext()) {
      return 'border-sky-200 border-l-[3px] border-l-sky-500 hover:border-l-sky-600 dark:border-sky-900/70 dark:border-l-sky-400 dark:hover:border-l-sky-300';
    }
    return base;
  });

  onClick(): void {
    if (this.menuOpen()) {
      this.menuOpen.set(false);
      return;
    }
    this.openTask.emit(this.task().id);
  }

  stop(event: Event): void {
    event.stopPropagation();
  }

  onCopyPrompt(event: Event): void {
    event.stopPropagation();
    this.copyPrompt.emit(this.task().id);
  }

  onEdit(event: Event): void {
    event.stopPropagation();
    this.openTask.emit(this.task().id);
  }

  onApprove(event: Event): void {
    event.stopPropagation();
    this.approveTask.emit(this.task().id);
  }

  toggleMenu(event: Event): void {
    event.stopPropagation();
    this.menuOpen.update((open) => !open);
  }

  closeMenu(event: Event): void {
    event.stopPropagation();
    this.menuOpen.set(false);
  }

  onViewFile(event: Event): void {
    event.stopPropagation();
    this.menuOpen.set(false);
    this.viewFile.emit(this.task());
  }

  onCopyPath(event: Event): void {
    event.stopPropagation();
    this.menuOpen.set(false);
    this.copyPath.emit(this.task());
  }
}
