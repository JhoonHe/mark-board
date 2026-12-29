//! Panel de comentarios rápidos de una tarea. Lista los comentarios existentes
//! (extraídos por el backend desde la sección `## Comentarios`), permite añadir
//! uno nuevo (con atajo `Ctrl+Enter`) y eliminar individualmente. Toda la
//! persistencia se delega en `WorkspaceStore`, que actualiza el `TaskItem` y,
//! con ello, el contador de la tarjeta Kanban.

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';

import { WorkspaceStore } from '../../core/state/workspace.store';
import { IconComponent } from '../../shared/icon.component';

/** Marca de tiempo local `YYYY-MM-DD HH:mm` para el nuevo comentario. */
function nowTimestamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

@Component({
  selector: 'app-task-comments',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
      (click)="close.emit()"
    >
      <div
        class="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="title()"
        (click)="onDialogClick($event)"
      >
        <header
          class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border"
        >
          <h2 class="flex min-w-0 items-center gap-2 text-base font-semibold text-neutral-900 dark:text-night-text">
            <app-icon name="message-circle" [size]="16" class="text-neutral-400 dark:text-night-muted" />
            <span class="truncate">{{ title() }}</span>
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
          @if (conflict(); as c) {
            <div
              class="mb-3 flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200"
              role="alert"
            >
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

          @if (error(); as err) {
            <div
              class="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
              role="alert"
            >
              {{ err.message }}
            </div>
          }

          @if (comments().length === 0) {
            <div class="flex flex-col items-center justify-center gap-2 py-8 text-center">
              <app-icon name="message-circle" [size]="22" class="text-neutral-300 dark:text-night-muted" />
              <p class="text-sm text-neutral-400 dark:text-night-muted">Sin comentarios todavía.</p>
            </div>
          } @else {
            <ul class="flex flex-col gap-2">
              @for (comment of comments(); track $index; let i = $index) {
                <li
                  class="group flex items-start justify-between gap-3 rounded-lg border border-neutral-200 px-3 py-2 dark:border-night-card-border"
                >
                  <div class="min-w-0">
                    <span class="block font-mono text-[11px] text-neutral-400 dark:text-night-muted">
                      {{ comment.timestamp }}
                    </span>
                    <p class="break-words text-sm leading-[1.4] text-neutral-800 dark:text-night-text">
                      {{ comment.text }}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="-mr-1 -mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-night-muted dark:hover:bg-red-950/50 dark:hover:text-red-400"
                    title="Eliminar comentario"
                    [attr.aria-label]="'Eliminar comentario ' + (i + 1)"
                    (click)="remove(i)"
                  >
                    <app-icon name="trash" [size]="14" />
                  </button>
                </li>
              }
            </ul>
          }
        </div>

        <footer class="flex shrink-0 flex-col gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border">
          <textarea
            rows="2"
            class="resize-y rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:placeholder:text-night-muted"
            placeholder="Escribir un comentario… (Ctrl+Enter para agregar)"
            [value]="draft()"
            (input)="onDraftInput($event)"
            (keydown)="onKeydown($event)"
          ></textarea>
          <div class="flex items-center justify-end gap-2">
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
              [disabled]="!canAdd()"
              (click)="add()"
            >
              Agregar
            </button>
          </div>
        </footer>
      </div>
    </div>
  `,
})
export class TaskCommentsComponent implements OnInit {
  private readonly store = inject(WorkspaceStore);

  /** `id` de la tarea cuyos comentarios se muestran. */
  readonly taskId = input.required<string>();

  /** Se emite al cerrar el panel. */
  readonly close = output<void>();

  readonly draft = signal('');

  /** Señales globales del store para el aviso inline de errores y conflicto. */
  readonly error = this.store.error;
  readonly conflict = this.store.conflict;

  /** Tarea actual (siempre fresca, derivada del store). */
  readonly task = computed(() => this.store.tasks().find((t) => t.id === this.taskId()) ?? null);
  readonly comments = computed(() => this.task()?.comentarios ?? []);
  readonly canAdd = computed(() => this.draft().trim().length > 0);
  readonly title = computed(() => `Comentarios · ${this.task()?.id ?? this.taskId()}`);

  ngOnInit(): void {
    this.store.clearError();
    this.store.clearConflict();
  }

  onDialogClick(event: Event): void {
    event.stopPropagation();
  }

  onDraftInput(event: Event): void {
    this.draft.set((event.target as HTMLTextAreaElement).value);
  }

  onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void this.add();
    }
  }

  add(): void {
    const texto = this.draft().trim();
    if (texto === '') {
      return;
    }
    void this.store.addComment(this.taskId(), texto, nowTimestamp()).then(() => {
      if (this.store.error() === null && this.store.conflict() === null) {
        this.draft.set('');
      }
    });
  }

  remove(index: number): void {
    void this.store.removeComment(this.taskId(), index);
  }

  reloadFromDisk(): void {
    void this.store.reloadSelectedProject().then(() => this.store.clearConflict());
  }
}
