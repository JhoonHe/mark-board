//! Shell principal de MarkBoard: header compacto, banner de errores globales,
//! sidebar con la lista de proyectos y área principal (tablero Kanban en T-008).

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';
import type { UnlistenFn } from '@tauri-apps/api/event';

import { MarkboardIpcService } from './core/ipc/markboard-ipc.service';
import type { TaskErrorItem, TaskItem } from './core/models/markboard.models';
import { WorkspaceStore } from './core/state/workspace.store';
import { KanbanBoardComponent } from './features/board/kanban-board.component';
import { ProjectListComponent } from './features/projects/project-list.component';
import { PromptModalComponent } from './features/prompts/prompt-modal.component';
import { TaskModalComponent } from './features/task-modal/task-modal.component';
import type { TaskModalMode } from './features/task-modal/task-modal.component';

interface ModalState {
  mode: TaskModalMode;
  task: TaskItem | null;
  errorItem: TaskErrorItem | null;
}

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'markboard-theme';

function readStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
  } catch {
    // Si localStorage no está disponible, se usa el tema por defecto.
  }
  return 'dark';
}

@Component({
  selector: 'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProjectListComponent, KanbanBoardComponent, TaskModalComponent, PromptModalComponent],
  template: `
    <div class="flex h-screen flex-col bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <header
        class="flex shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4 py-3 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 class="text-lg font-bold tracking-tight">MarkBoard</h1>

        <div class="min-w-0 flex-1">
          @if (rootDir(); as dir) {
            <p class="truncate text-sm text-neutral-500 dark:text-neutral-400" [title]="dir">{{ dir }}</p>
          } @else {
            <p class="text-sm text-neutral-400 dark:text-neutral-500">Sin carpeta raíz seleccionada</p>
          }
        </div>

        <button
          type="button"
          class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          [disabled]="loading()"
          (click)="chooseRootDir()"
        >
          Elegir carpeta
        </button>
        <button
          type="button"
          class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
          [disabled]="loading()"
          (click)="rescan()"
        >
          Reescanear
        </button>
        <button
          type="button"
          class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          [disabled]="selectedProjectId() === null"
          (click)="newTask()"
        >
          Nueva tarea
        </button>
        <button
          type="button"
          class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
          [disabled]="!canOpenPrompt()"
          (click)="openPrompt()"
        >
          Generar prompt
        </button>
        <button
          type="button"
          class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
          [attr.aria-label]="theme() === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'"
          [title]="theme() === 'dark' ? 'Tema oscuro activo: cambiar a claro' : 'Tema claro activo: cambiar a oscuro'"
          (click)="toggleTheme()"
        >
          <span aria-hidden="true">{{ theme() === 'dark' ? '☀' : '☾' }}</span>
          <span class="ml-1">{{ theme() === 'dark' ? 'Claro' : 'Oscuro' }}</span>
        </button>
      </header>

      @if (error(); as err) {
        <div
          class="flex shrink-0 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
          role="alert"
        >
          <span class="min-w-0 truncate">{{ err.message }}</span>
          <button type="button" class="shrink-0 font-medium underline" (click)="clearError()">
            Cerrar
          </button>
        </div>
      }

      @if (watcherError(); as watcherMessage) {
        <div
          class="flex shrink-0 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
          role="alert"
        >
          <span class="min-w-0 truncate">{{ watcherMessage }}</span>
          <button
            type="button"
            class="shrink-0 font-medium underline"
            (click)="clearWatcherError()"
          >
            Cerrar
          </button>
        </div>
      }

      <div class="flex min-h-0 flex-1">
        <aside class="flex w-72 shrink-0 flex-col border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <div
            class="shrink-0 border-b border-neutral-200 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:border-neutral-800 dark:text-neutral-400"
          >
            Proyectos
          </div>
          <app-project-list class="block min-h-0 flex-1" />
        </aside>

        <main class="min-w-0 flex-1 overflow-auto p-6">
          @if (rootDir() === null) {
            <div class="flex h-full flex-col items-center justify-center gap-3 text-center">
              <p class="text-lg font-semibold">Elige una carpeta raíz</p>
              <p class="max-w-md text-sm text-neutral-500 dark:text-neutral-400">
                Cada subcarpeta que contenga un archivo
                <code class="rounded bg-neutral-100 px-1 dark:bg-neutral-800 dark:text-neutral-200">project.md</code> se tratará como un
                proyecto.
              </p>
              <button
                type="button"
                class="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                [disabled]="loading()"
                (click)="chooseRootDir()"
              >
                Elegir carpeta
              </button>
            </div>
          } @else if (projectCount() === 0) {
            <div class="flex h-full flex-col items-center justify-center gap-3 text-center">
              <p class="text-lg font-semibold">No se detectaron proyectos</p>
              <p class="max-w-md text-sm text-neutral-500 dark:text-neutral-400">
                Cada subcarpeta de la carpeta raíz que contenga un archivo
                <code class="rounded bg-neutral-100 px-1 dark:bg-neutral-800 dark:text-neutral-200">project.md</code> se tratará como un
                proyecto. Crea una subcarpeta con su
                <code class="rounded bg-neutral-100 px-1 dark:bg-neutral-800 dark:text-neutral-200">project.md</code> y pulsa «Reescanear».
              </p>
            </div>
          } @else {
            <app-kanban-board
              class="block h-full"
              (openTask)="openTask($event)"
              (openRawFile)="openRawFile($event)"
            />
          }
        </main>
      </div>

      @if (modal(); as m) {
        <app-task-modal
          [mode]="m.mode"
          [task]="m.task"
          [errorItem]="m.errorItem"
          (close)="closeModal()"
        />
      }

      @if (promptModalOpen()) {
        <app-prompt-modal
          [initialTaskId]="lastOpenedTaskId()"
          (close)="closePromptModal()"
        />
      }
    </div>
  `,
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly store = inject(WorkspaceStore);
  private readonly ipc = inject(MarkboardIpcService);

  readonly error = this.store.error;
  readonly watcherError = this.store.watcherError;
  readonly loading = this.store.loading;
  readonly rootDir = computed(() => this.store.config()?.rootDir ?? null);
  readonly projectCount = computed(() => this.store.projects().length);
  readonly selectedProjectId = this.store.selectedProjectId;
  readonly canOpenPrompt = computed(
    () => this.selectedProjectId() !== null && this.store.tasks().length > 0,
  );

  /** Estado del modal (crear/editar/visor raw); `null` significa cerrado. */
  readonly modal = signal<ModalState | null>(null);
  /** Estado de apertura del modal de prompts. */
  readonly promptModalOpen = signal<boolean>(false);
  /** Última tarea abierta/actualmente seleccionada en el tablero. */
  readonly lastOpenedTaskId = signal<string | null>(null);

  /** Tema activo de la interfaz (arranca en oscuro salvo preferencia guardada). */
  readonly theme = signal<Theme>(readStoredTheme());

  private readonly unlisteners: UnlistenFn[] = [];
  private destroyed = false;

  constructor() {
    this.applyTheme(this.theme());
  }

  ngOnInit(): void {
    void this.store.init();
    this.registerListener(() =>
      this.ipc.onWorkspaceChanged((payload) => {
        void this.store.applyWorkspaceChanged(payload);
      }),
    );
    this.registerListener(() =>
      this.ipc.onWatcherError((payload) => {
        this.store.setWatcherError(payload.message);
      }),
    );
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    for (const unlisten of this.unlisteners.splice(0)) {
      this.callUnlisten(unlisten);
    }
  }

  async chooseRootDir(): Promise<void> {
    const path = await this.ipc.pickRootDirectory();
    if (path !== null) {
      await this.store.selectRootDir(path);
    }
  }

  rescan(): void {
    void this.store.rescan();
  }

  newTask(): void {
    this.modal.set({ mode: 'create', task: null, errorItem: null });
  }

  openTask(taskId: string): void {
    const task = this.store.tasks().find((t) => t.id === taskId);
    if (task !== undefined) {
      this.lastOpenedTaskId.set(taskId);
      this.modal.set({ mode: 'edit', task, errorItem: null });
    }
  }

  openRawFile(ruta: string): void {
    const errorItem = this.store.taskErrors().find((e) => e.ruta === ruta);
    if (errorItem !== undefined) {
      this.modal.set({ mode: 'raw', task: null, errorItem });
    }
  }

  closeModal(): void {
    this.modal.set(null);
  }

  openPrompt(): void {
    if (this.canOpenPrompt()) {
      this.promptModalOpen.set(true);
    }
  }

  closePromptModal(): void {
    this.promptModalOpen.set(false);
  }

  clearError(): void {
    this.store.clearError();
  }

  clearWatcherError(): void {
    this.store.clearWatcherError();
  }

  toggleTheme(): void {
    const next: Theme = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    this.applyTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Si localStorage no está disponible, el tema sigue activo en memoria.
    }
  }

  private applyTheme(theme: Theme): void {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }
  }

  private registerListener(start: () => Promise<UnlistenFn>): void {
    try {
      void start().then(
        (unlisten) => {
          if (this.destroyed) {
            this.callUnlisten(unlisten);
          } else {
            this.unlisteners.push(unlisten);
          }
        },
        (err: unknown) => {
          if (!this.destroyed) {
            this.store.setWatcherError(this.ipc.normalizeAppError(err).message);
          }
        },
      );
    } catch (err) {
      this.store.setWatcherError(this.ipc.normalizeAppError(err).message);
    }
  }

  private callUnlisten(unlisten: UnlistenFn): void {
    try {
      unlisten();
    } catch {
      // Ignorar fallos al desuscribirse durante la destrucción.
    }
  }
}
