//! Shell principal de MarkBoard: header compacto con breadcrumb del proyecto
//! activo, estado del watcher, selector de plantilla activa y acciones con
//! íconos SVG; banner de errores globales; sidebar de proyectos; tablero
//! Kanban; modal de tareas y toast flotante para acciones rápidas.

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  HostListener,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import { MarkboardIpcService } from './core/ipc/markboard-ipc.service';
import type {
  CreateProjectMdResult,
  TaskErrorItem,
  TaskItem,
} from './core/models/markboard.models';
import { PromptsStore } from './core/state/prompts.store';
import { WorkspaceStore } from './core/state/workspace.store';
import { KanbanBoardComponent } from './features/board/kanban-board.component';
import { TaskCommentsComponent } from './features/comments/task-comments.component';
import { HelpModalComponent } from './features/help/help-modal.component';
import { ProjectListComponent } from './features/projects/project-list.component';
import type { ProjectListToast } from './features/projects/project-list.component';
import { TaskModalComponent } from './features/task-modal/task-modal.component';
import type { TaskModalMode } from './features/task-modal/task-modal.component';
import { IconComponent } from './shared/icon.component';

interface ModalState {
  mode: TaskModalMode;
  task: TaskItem | null;
  errorItem: TaskErrorItem | null;
}

interface ToastState {
  message: string;
  kind: 'success' | 'error';
}

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'markboard-theme';
const SIDEBAR_STORAGE_KEY = 'markboard-sidebar-open';
const ZOOM_STORAGE_KEY = 'markboard_zoom_level';
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.5;
const ZOOM_STEP = 0.1;
const ZOOM_DEFAULT = 1;
const ZOOM_FEEDBACK_MS = 1200;
const COPIED_HIGHLIGHT_MS = 1500;
const TOAST_SUCCESS_MS = 2600;
const TOAST_ERROR_MS = 4500;
const RESCAN_MIN_MS = 400;
const RESCAN_FEEDBACK_MS = 2000;
const RESCAN_FADE_MS = 300;

type ZoomAction = 'in' | 'out' | 'reset';

function normalizeZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return ZOOM_DEFAULT;
  }
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
  return Math.round(clamped * 10) / 10;
}

function readStoredZoom(): number {
  try {
    const stored = localStorage.getItem(ZOOM_STORAGE_KEY);
    if (stored !== null) {
      const parsed = Number(stored);
      if (Number.isFinite(parsed)) {
        return normalizeZoom(parsed);
      }
    }
  } catch {
    // Si localStorage no está disponible, se usa el zoom por defecto.
  }
  return ZOOM_DEFAULT;
}

function resolveZoomAction(event: KeyboardEvent): ZoomAction | null {
  if (event.key === '0' || event.code === 'Numpad0') {
    return 'reset';
  }
  if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
    return 'in';
  }
  if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') {
    return 'out';
  }
  return null;
}

function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return isTauri() || '__TAURI_INTERNALS__' in window;
}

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

function readStoredSidebarOpen(): boolean {
  try {
    const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored === 'closed') {
      return false;
    }
    if (stored === 'open') {
      return true;
    }
  } catch {
    // Si localStorage no está disponible, la barra lateral arranca visible.
  }
  return true;
}

@Component({
  selector: 'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ProjectListComponent,
    KanbanBoardComponent,
    TaskModalComponent,
    TaskCommentsComponent,
    HelpModalComponent,
    IconComponent,
  ],
  template: `
    <div class="flex h-screen flex-col overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-night-base dark:text-night-text">
      <header
        class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-neutral-200 bg-white/95 px-4 py-2 backdrop-blur dark:border-night-border dark:bg-night-panel/95"
      >
        <div class="flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-transparent text-neutral-400 transition-colors hover:border-neutral-200 hover:bg-neutral-100 hover:text-neutral-700 dark:text-night-muted dark:hover:border-night-card-border dark:hover:bg-night-card dark:hover:text-night-text"
            [title]="(sidebarOpen() ? 'Ocultar barra lateral' : 'Mostrar barra lateral') + ' (Ctrl+B)'"
            [attr.aria-label]="sidebarOpen() ? 'Ocultar barra lateral' : 'Mostrar barra lateral'"
            (click)="toggleSidebar()"
          >
            <app-icon
              [name]="sidebarOpen() ? 'panel-left-close' : 'panel-left-open'"
              [size]="16"
            />
          </button>
          <img
            src="/markboard-logo.png"
            alt="Logo de MarkBoard"
            width="28"
            height="28"
            class="h-7 w-7 shrink-0 rounded-lg object-contain"
          />
          <div class="flex min-w-0 flex-col gap-0.5">
            <div class="flex min-w-0 items-center gap-1.5 text-sm font-semibold tracking-tight">
              <span class="shrink-0">MarkBoard</span>
              <span class="shrink-0 text-neutral-300 dark:text-night-muted/60" aria-hidden="true">/</span>
              <span
                class="truncate text-neutral-600 dark:text-night-muted"
                [title]="activeProjectTitle()"
              >
                {{ activeProjectName() }}
              </span>
            </div>
            @if (rootDir() !== null) {
              <div class="flex items-center gap-2">
                @if (watcherError() !== null) {
                  <span
                    class="inline-flex items-center gap-1.5 text-[11px] font-medium leading-none text-amber-600 dark:text-amber-400"
                    title="El watcher reportó un error"
                  >
                    <span class="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true"></span>
                    Watcher con error
                  </span>
                } @else {
                  <span
                    class="inline-flex items-center gap-1.5 text-[11px] font-medium leading-none text-emerald-600 dark:text-emerald-400"
                    title="Escuchando cambios en tasks/"
                  >
                    <span
                      class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
                      aria-hidden="true"
                    ></span>
                    En directo
                  </span>
                }
                <button
                  type="button"
                  class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-transparent text-neutral-400 transition-colors hover:border-neutral-200 hover:bg-neutral-100 hover:text-neutral-700 disabled:cursor-default disabled:opacity-60 disabled:hover:border-transparent disabled:hover:bg-transparent dark:text-night-muted dark:hover:border-night-card-border dark:hover:bg-night-card dark:hover:text-night-text"
                  title="Reescanear tareas"
                  aria-label="Reescanear tareas"
                  [attr.aria-busy]="isRescanning()"
                  [disabled]="loading() || isRescanning()"
                  (click)="rescan()"
                >
                  <app-icon
                    name="refresh-cw"
                    [size]="12"
                    [class.animate-spin]="isRescanning()"
                  />
                </button>
                @if (isRescanning()) {
                  <span
                    class="inline-flex items-center text-[11px] font-medium leading-none text-neutral-400 dark:text-night-muted"
                    role="status"
                  >
                    Actualizando...
                  </span>
                } @else if (rescanDone()) {
                  <span
                    class="inline-flex items-center gap-1 text-[11px] font-medium leading-none text-emerald-600 transition-opacity duration-300 dark:text-emerald-400"
                    [class.opacity-0]="rescanFading()"
                    role="status"
                  >
                    <app-icon name="check" [size]="11" />
                    Tablero actualizado
                  </span>
                }
              </div>
            } @else {
              <span
                class="inline-flex items-center gap-1.5 text-[11px] font-medium leading-none text-neutral-400 dark:text-night-muted"
              >
                <span class="h-1.5 w-1.5 rounded-full bg-neutral-300 dark:bg-night-muted/60" aria-hidden="true"></span>
                Sin carpeta
              </span>
            }
          </div>
        </div>

        <div class="order-last flex w-full min-w-0 items-center md:order-none md:w-auto md:flex-1 md:justify-center">
          <div class="relative flex h-8 w-full max-w-xs items-center">
            <span
              class="pointer-events-none absolute left-2.5 text-neutral-400 dark:text-night-muted"
              aria-hidden="true"
            >
              <app-icon name="search" [size]="14" />
            </span>
            <input
              type="text"
              name="quickFilter"
              autocomplete="off"
              spellcheck="false"
              class="quick-filter-input h-8 w-full rounded-lg border pl-8 pr-8 text-xs transition-colors"
              placeholder="Filtrar por ID o título..."
              aria-label="Filtrar tareas por ID o título"
              [value]="quickFilter()"
              (input)="onQuickFilterInput($event)"
              (keydown.escape)="clearQuickFilter()"
            />
            @if (quickFilter().length > 0) {
              <button
                type="button"
                class="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
                title="Limpiar filtro"
                aria-label="Limpiar filtro"
                (click)="clearQuickFilter()"
              >
                <app-icon name="x" [size]="12" />
              </button>
            }
          </div>
        </div>

        <div class="ml-auto flex shrink-0 items-center justify-end gap-2">
          <div
            class="flex h-8 items-center text-neutral-500 dark:text-night-muted"
            role="group"
            aria-label="Controles de zoom"
          >
            <button
              type="button"
              class="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-neutral-100 hover:text-neutral-800 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-night-card-hover dark:hover:text-night-text"
              title="Alejar zoom (Ctrl+-)"
              aria-label="Alejar zoom"
              [disabled]="zoom() <= zoomMin"
              (click)="zoomOut()"
            >
              <app-icon name="minus" [size]="12" />
            </button>
            <button
              type="button"
              class="inline-flex h-7 min-w-12 items-center justify-center rounded-md px-1.5 text-xs font-medium tabular-nums text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
              title="Restablecer zoom a 100% (Ctrl+0)"
              aria-label="Restablecer zoom al 100%"
              (click)="resetZoom()"
            >
              {{ zoomPercent() }}%
            </button>
            <button
              type="button"
              class="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-neutral-100 hover:text-neutral-800 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-night-card-hover dark:hover:text-night-text"
              title="Acercar zoom (Ctrl+=)"
              aria-label="Acercar zoom"
              [disabled]="zoom() >= zoomMax"
              (click)="zoomIn()"
            >
              <app-icon name="plus" [size]="12" />
            </button>
          </div>

          <span
            class="h-5 w-px shrink-0 bg-neutral-200 dark:bg-night-border"
            aria-hidden="true"
          ></span>

          <label
            class="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-2 text-xs text-neutral-500 dark:border-night-card-border dark:bg-night-card dark:text-night-muted"
            [title]="activeTemplateTitle()"
          >
            <span class="shrink-0 whitespace-nowrap">Plantilla activa:</span>
            <select
              name="activeTemplateId"
              class="h-full min-w-0 max-w-[10.5rem] cursor-pointer truncate bg-transparent text-xs font-semibold text-neutral-800 outline-none disabled:cursor-default dark:text-night-text"
              [value]="activeTemplateId() ?? ''"
              [disabled]="templates().length === 0"
              (change)="onActiveTemplateChange($event)"
            >
              @if (templates().length === 0) {
                <option value="">Sin plantillas</option>
              }
              @for (template of templates(); track template.id) {
                <option [value]="template.id" [selected]="template.id === activeTemplateId()">
                  {{ template.id }}
                </option>
              }
            </select>
          </label>

          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-[13px] font-semibold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:opacity-50"
            title="Nueva tarea"
            [disabled]="selectedProjectId() === null"
            (click)="newTask()"
          >
            <app-icon name="plus" [size]="15" />
            <span>Nueva tarea</span>
          </button>
        </div>
      </header>

      @if (error(); as err) {
        <div
          class="flex shrink-0 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
          role="alert"
        >
          <span class="flex min-w-0 items-center gap-2">
            <app-icon name="alert-triangle" [size]="15" />
            <span class="min-w-0 truncate">{{ err.message }}</span>
          </span>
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
          <span class="flex min-w-0 items-center gap-2">
            <app-icon name="alert-triangle" [size]="15" />
            <span class="min-w-0 truncate">{{ watcherMessage }}</span>
          </span>
          <button
            type="button"
            class="shrink-0 font-medium underline"
            (click)="clearWatcherError()"
          >
            Cerrar
          </button>
        </div>
      }

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside
          class="flex h-full shrink-0 flex-col overflow-hidden border-neutral-200 bg-white transition-[width] duration-200 ease-out dark:border-night-border dark:bg-night-panel"
          [class.w-64]="sidebarOpen()"
          [class.w-0]="!sidebarOpen()"
          [class.border-r]="sidebarOpen()"
          [attr.aria-hidden]="sidebarOpen() ? null : 'true'"
          [attr.inert]="sidebarOpen() ? null : ''"
        >
          <div class="flex h-full w-64 shrink-0 flex-col overflow-hidden">
            <div
              class="flex shrink-0 items-center justify-between border-b border-neutral-200 px-3 py-2.5 dark:border-night-border"
            >
              <span
                class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-night-muted"
              >
                <app-icon name="folder-open" [size]="14" />
                Proyectos
              </span>
              <div class="flex items-center gap-1.5">
                <span class="rounded-full bg-neutral-100 px-1.5 py-0.5 text-xs font-medium text-neutral-500 dark:bg-night-card dark:text-night-text">
                  {{ projectCount() }}
                </span>
                <button
                  type="button"
                  class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 disabled:cursor-default disabled:opacity-50 dark:text-night-muted dark:hover:bg-night-card dark:hover:text-night-text"
                  title="Elegir carpeta raíz"
                  aria-label="Elegir carpeta raíz"
                  [disabled]="loading()"
                  (click)="chooseRootDir()"
                >
                  <app-icon name="folder-open" [size]="14" />
                </button>
              </div>
            </div>
            <div class="shrink-0 px-3 pt-2">
              <button
                type="button"
                class="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-default disabled:opacity-50"
                title="Crear project.md en una carpeta (nuevo proyecto)"
                aria-label="Nuevo proyecto (crear project.md)"
                [disabled]="loading()"
                (click)="openNewProject()"
              >
                <app-icon name="plus" [size]="13" />
                <span>Nuevo proyecto</span>
              </button>
            </div>
            <app-project-list
              class="flex min-h-0 flex-1 flex-col overflow-hidden"
              (notify)="onProjectToast($event)"
            />
            <footer
              class="flex shrink-0 items-center gap-2 border-t border-neutral-200 px-3 py-2 dark:border-night-border"
            >
            <button
              type="button"
              class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-neutral-50 text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:border-night-card-border dark:bg-night-card dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
              title="Cambiar tema"
              [attr.aria-label]="theme() === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'"
              (click)="toggleTheme()"
            >
              <app-icon [name]="theme() === 'dark' ? 'sun' : 'moon'" [size]="15" />
            </button>
            <button
              type="button"
              class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-neutral-50 text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:border-night-card-border dark:bg-night-card dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
              title="Cómo configurar un proyecto"
              aria-label="Cómo configurar un proyecto"
              (click)="openHelp()"
            >
              <app-icon name="circle-help" [size]="15" />
            </button>
            @if (shortRootPath() !== '') {
              <span
                class="ml-auto min-w-0 truncate text-right text-[11px] leading-none text-neutral-400 dark:text-night-muted"
                [title]="rootDir() ?? ''"
              >
                {{ shortRootPath() }}
              </span>
            }
            </footer>
          </div>
        </aside>

        <main class="min-w-0 flex-1 overflow-hidden p-4">
          @if (rootDir() === null) {
            <div class="flex h-full flex-col items-center justify-center gap-3 text-center">
              <span
                class="flex h-12 w-12 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-400 dark:bg-night-panel dark:text-night-muted"
              >
                <app-icon name="folder-open" [size]="24" />
              </span>
              <p class="text-lg font-semibold">Elige una carpeta raíz</p>
              <p class="max-w-md text-sm text-neutral-500 dark:text-night-muted">
                Cada subcarpeta que contenga un archivo
                <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">project.md</code> se tratará como un
                proyecto.
              </p>
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                [disabled]="loading()"
                (click)="chooseRootDir()"
              >
                <app-icon name="folder-open" [size]="14" />
                Elegir carpeta
              </button>
            </div>
          } @else if (projectCount() === 0) {
            <div class="flex h-full flex-col items-center justify-center gap-3 text-center">
              <span
                class="flex h-12 w-12 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-400 dark:bg-night-panel dark:text-night-muted"
              >
                <app-icon name="folder-open" [size]="24" />
              </span>
              <p class="text-lg font-semibold">No se detectaron proyectos</p>
              <p class="max-w-md text-sm text-neutral-500 dark:text-night-muted">
                Cada subcarpeta de la carpeta raíz que contenga un archivo
                <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">project.md</code> se tratará como un
                proyecto. Crea una subcarpeta con su
                <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">project.md</code> y pulsa «Reescanear».
              </p>
              <div class="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  [disabled]="loading()"
                  (click)="openNewProject()"
                >
                  <app-icon name="plus" [size]="14" />
                  Nuevo proyecto
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
                  [disabled]="loading()"
                  (click)="chooseRootDir()"
                >
                  <app-icon name="folder-open" [size]="14" />
                  Elegir carpeta
                </button>
              </div>
            </div>
          } @else {
            <app-kanban-board
              class="block h-full"
              [templateId]="activeTemplateId()"
              [copiedTaskId]="copiedTaskId()"
              [filterQuery]="quickFilter()"
              (openTask)="openTask($event)"
              (openRawFile)="openRawFile($event)"
              (copyPrompt)="copyTaskPrompt($event)"
              (viewFile)="openTaskFile($event)"
              (copyPath)="copyTaskPath($event)"
              (openComments)="openComments($event)"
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

      @if (commentsTaskId(); as taskId) {
        <app-task-comments [taskId]="taskId" (close)="closeComments()" />
      }

      @if (helpOpen()) {
        <app-help-modal
          [autoStartCreate]="helpStartCreate()"
          (close)="closeHelp()"
          (copyExample)="copyTaskExample($event)"
          (copyProjectExample)="copyProjectExample($event)"
          (projectCreated)="onProjectCreated($event)"
        />
      }

      @if (toast(); as t) {
        <div
          class="pointer-events-none fixed bottom-4 right-4 z-[70] flex max-w-[min(24rem,calc(100vw-2rem))] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium shadow-lg backdrop-blur"
          [class]="
            t.kind === 'success'
              ? 'border-neutral-200 bg-white/95 text-neutral-800 dark:border-night-card-border dark:bg-night-card dark:text-night-text'
              : 'border-red-200 bg-white/95 text-red-700 dark:border-red-900/70 dark:bg-night-card dark:text-red-300'
          "
          [attr.role]="t.kind === 'success' ? 'status' : 'alert'"
          aria-live="polite"
        >
          <app-icon
            [name]="t.kind === 'success' ? 'circle-check' : 'alert-triangle'"
            [size]="14"
            [class]="
              t.kind === 'success'
                ? 'text-emerald-500 dark:text-emerald-400'
                : 'text-red-500 dark:text-red-400'
            "
          />
          <span class="truncate">{{ t.message }}</span>
        </div>
      }

      @if (zoomFeedback(); as percent) {
        <div
          class="pointer-events-none fixed bottom-4 right-4 z-[80] rounded-lg border border-neutral-200 bg-white/95 px-2.5 py-1 text-xs font-semibold text-neutral-700 shadow-lg backdrop-blur dark:border-night-card-border dark:bg-night-card dark:text-night-text"
          [style.bottom.px]="toast() !== null ? 64 : null"
          role="status"
          aria-live="polite"
        >
          {{ percent }}%
        </div>
      }
    </div>
  `,
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly store = inject(WorkspaceStore);
  private readonly ipc = inject(MarkboardIpcService);
  private readonly promptsStore = inject(PromptsStore);

  readonly error = this.store.error;
  readonly watcherError = this.store.watcherError;
  readonly loading = this.store.loading;
  readonly rootDir = computed(() => this.store.config()?.rootDir ?? null);
  readonly projectCount = computed(() => this.store.projects().length);
  readonly selectedProjectId = this.store.selectedProjectId;

  /** Nombre del proyecto activo para el breadcrumb del header. */
  readonly activeProjectName = computed<string>(() => {
    const project = this.store.selectedProject();
    if (project !== null) {
      return project.nombre;
    }
    return this.rootDir() === null ? 'Sin carpeta' : 'Sin proyecto';
  });

  readonly activeProjectTitle = computed<string>(() => {
    const project = this.store.selectedProject();
    if (project !== null) {
      return `${project.nombre} (${project.dirName})`;
    }
    return this.rootDir() ?? 'Sin carpeta raíz seleccionada';
  });

  /** Ruta corta de la carpeta raíz para el pie discreto del sidebar. */
  readonly shortRootPath = computed<string>(() => {
    const dir = this.rootDir();
    if (dir === null) {
      return '';
    }
    const parts = dir.split(/[\\/]+/).filter((part) => part.length > 0);
    if (parts.length === 0) {
      return dir;
    }
    const lastTwo = parts.slice(-2);
    return lastTwo.join('/');
  });

  readonly templates = this.promptsStore.templates;

  /** Plantilla activa del proyecto seleccionado (con fallback por defecto). */
  readonly activeTemplateId = computed<string | null>(() =>
    this.promptsStore.templateIdForProject(this.store.selectedProjectId()),
  );

  readonly activeTemplateTitle = computed<string>(() => {
    const id = this.activeTemplateId();
    return id === null ? 'Sin plantilla activa' : `Plantilla activa: ${id}`;
  });

  /** Estado del modal (crear/editar/visor raw); `null` significa cerrado. */
  readonly modal = signal<ModalState | null>(null);
  /** `id` de la tarea cuyo panel de comentarios está abierto; `null` cerrado. */
  readonly commentsTaskId = signal<string | null>(null);
  /** `true` mientras el modal de ayuda está abierto. */
  readonly helpOpen = signal(false);
  /** `true` si el modal de ayuda debe iniciar directamente «Crear project.md». */
  readonly helpStartCreate = signal(false);
  /** Toast flotante inferior para feedback rápido (copiar prompt/ruta). */
  readonly toast = signal<ToastState | null>(null);
  /** ID de la tarjeta que muestra el check temporal de prompt copiado. */
  readonly copiedTaskId = signal<string | null>(null);
  /** `true` mientras se ejecuta un reescaneo manual (spinner y botón deshabilitado). */
  readonly isRescanning = signal(false);
  /** `true` mientras se muestra el indicador inline de reescaneo completado. */
  readonly rescanDone = signal(false);
  /** `true` durante el fade-out del indicador inline de reescaneo. */
  readonly rescanFading = signal(false);
  /** Texto del filtro rápido del header (solo filtra en memoria, no toca `.md`). */
  readonly quickFilter = signal('');

  /** Tema activo de la interfaz (arranca en oscuro salvo preferencia guardada). */
  readonly theme = signal<Theme>(readStoredTheme());
  /** Visibilidad de la barra lateral de proyectos (persistida en localStorage). */
  readonly sidebarOpen = signal<boolean>(readStoredSidebarOpen());
  /** Nivel de zoom global de la interfaz (persistido en localStorage). */
  readonly zoom = signal<number>(readStoredZoom());
  readonly zoomMin = ZOOM_MIN;
  readonly zoomMax = ZOOM_MAX;
  readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));
  /** Porcentaje mostrado brevemente tras cambiar el zoom; `null` oculto. */
  readonly zoomFeedback = signal<number | null>(null);

  private readonly unlisteners: UnlistenFn[] = [];
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private rescanFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private rescanFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private zoomFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  private readonly onDocumentWheel = (event: WheelEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    this.setZoom(this.zoom() + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
  };

  constructor() {
    this.applyTheme(this.theme());
    this.applyZoom(this.zoom());
  }

  ngOnInit(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('wheel', this.onDocumentWheel, { passive: false });
    }
    void this.store.init();
    void this.promptsStore.loadTemplates();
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
    if (typeof window !== 'undefined') {
      window.removeEventListener('wheel', this.onDocumentWheel);
    }
    this.clearToastTimer();
    this.clearCopiedTimer();
    this.clearRescanFeedbackTimers();
    this.clearZoomFeedbackTimer();
    if (typeof document !== 'undefined') {
      document.documentElement.style.zoom = '';
    }
    for (const unlisten of this.unlisteners.splice(0)) {
      this.callUnlisten(unlisten);
    }
  }

  async chooseRootDir(): Promise<void> {
    const path = await this.ipc.pickRootDirectory();
    if (path !== null) {
      await this.store.selectRootDir(path);
      await this.promptsStore.loadTemplates();
    }
  }

  async rescan(): Promise<void> {
    if (this.isRescanning()) {
      return;
    }
    this.clearRescanFeedbackTimers();
    this.rescanDone.set(false);
    this.rescanFading.set(false);
    this.isRescanning.set(true);
    const startedAt = Date.now();
    try {
      await this.store.rescan();
      if (this.store.selectedProjectId() !== null) {
        await this.store.reloadSelectedProject();
      }
      await this.promptsStore.loadTemplates();
    } finally {
      const remaining = RESCAN_MIN_MS - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      }
      this.isRescanning.set(false);
    }
    if (!this.destroyed && this.store.error() === null) {
      this.showRescanDone();
    }
  }

  newTask(): void {
    this.modal.set({ mode: 'create', task: null, errorItem: null });
  }

  openTask(taskId: string): void {
    const task = this.store.tasks().find((t) => t.id === taskId);
    if (task !== undefined) {
      this.modal.set({ mode: 'edit', task, errorItem: null });
    }
  }

  openRawFile(ruta: string): void {
    const errorItem = this.store.taskErrors().find((e) => e.ruta === ruta);
    if (errorItem !== undefined) {
      this.modal.set({ mode: 'raw', task: null, errorItem });
    }
  }

  openTaskFile(task: TaskItem): void {
    this.modal.set({ mode: 'raw', task, errorItem: null });
  }

  openComments(taskId: string): void {
    this.commentsTaskId.set(taskId);
  }

  closeComments(): void {
    this.commentsTaskId.set(null);
  }

  closeModal(): void {
    this.modal.set(null);
  }

  openHelp(): void {
    this.helpStartCreate.set(false);
    this.helpOpen.set(true);
  }

  /** Abre el asistente y lanza directamente la elección de carpeta para `project.md`. */
  openNewProject(): void {
    if (this.loading()) {
      return;
    }
    this.helpStartCreate.set(true);
    this.helpOpen.set(true);
  }

  closeHelp(): void {
    this.helpOpen.set(false);
    this.helpStartCreate.set(false);
  }

  async copyTaskExample(markdown: string): Promise<void> {
    try {
      await this.ipc.copyToClipboard(markdown);
      this.showToast('Ejemplo de tarea copiado', 'success');
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      this.showToast(`No se pudo copiar el ejemplo: ${appError.message}`, 'error');
    }
  }

  async copyProjectExample(markdown: string): Promise<void> {
    try {
      await this.ipc.copyToClipboard(markdown);
      this.showToast('Ejemplo de project.md copiado', 'success');
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      this.showToast(`No se pudo copiar el ejemplo: ${appError.message}`, 'error');
    }
  }

  async onProjectCreated(result: CreateProjectMdResult): Promise<void> {
    this.closeHelp();
    await this.store.rescan();
    if (this.store.error() !== null) {
      const reason = this.store.error()?.message ?? 'error desconocido';
      this.showToast(`project.md creado, pero falló el reescaneo: ${reason}`, 'error');
      return;
    }
    const created = this.store.projects().find((p) => p.dirName === result.dirName);
    if (created === undefined) {
      this.showToast(
        `project.md creado para «${result.nombre}», pero la carpeta no está dentro de la raíz configurada; no aparecerá en la lista.`,
        'error',
      );
      return;
    }
    await this.store.selectProject(created.id);
    if (this.store.error() !== null) {
      const reason = this.store.error()?.message ?? 'error desconocido';
      this.showToast(`Proyecto creado, pero falló la carga de tareas: ${reason}`, 'error');
      return;
    }
    this.showToast(`Proyecto «${result.nombre}» creado. Crea su primera tarea.`, 'success');
    this.newTask();
  }

  onActiveTemplateChange(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const projectId = this.store.selectedProjectId();
    if (id !== '' && projectId !== null) {
      this.promptsStore.selectTemplateForProject(projectId, id);
    }
  }

  onProjectToast(event: ProjectListToast): void {
    this.showToast(event.message, event.kind);
  }

  onQuickFilterInput(event: Event): void {
    this.quickFilter.set((event.target as HTMLInputElement).value);
  }

  clearQuickFilter(): void {
    this.quickFilter.set('');
  }

  async copyTaskPrompt(taskId: string): Promise<void> {
    const projectId = this.store.selectedProjectId();
    if (projectId === null) {
      this.showToast('Selecciona un proyecto para copiar el prompt.', 'error');
      return;
    }
    const templateId = await this.promptsStore.copyTaskPrompt(
      projectId,
      taskId,
      this.activeTemplateId(),
    );
    if (templateId === null) {
      const reason = this.promptsStore.error()?.message ?? 'error desconocido';
      this.showToast(`No se pudo copiar el prompt de ${taskId}: ${reason}`, 'error');
      return;
    }

    this.copiedTaskId.set(taskId);
    this.clearCopiedTimer();
    this.copiedTimer = setTimeout(() => {
      this.copiedTimer = null;
      if (this.copiedTaskId() === taskId) {
        this.copiedTaskId.set(null);
      }
    }, COPIED_HIGHLIGHT_MS);

    this.showToast(`Prompt copiado para ${taskId} (${templateId})`, 'success');
  }

  async copyTaskPath(task: TaskItem): Promise<void> {
    try {
      await this.ipc.copyToClipboard(task.ruta);
      this.showToast(`Ruta copiada: ${task.ruta}`, 'success');
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      this.showToast(`No se pudo copiar la ruta: ${appError.message}`, 'error');
    }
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

  toggleSidebar(): void {
    const next = !this.sidebarOpen();
    this.sidebarOpen.set(next);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? 'open' : 'closed');
    } catch {
      // Si localStorage no está disponible, el estado sigue activo en memoria.
    }
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) {
      return;
    }
    if (event.key.toLowerCase() === 'b') {
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName.toLowerCase();
      if (tagName === 'input' || tagName === 'textarea' || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      this.toggleSidebar();
      return;
    }
    const zoomAction = resolveZoomAction(event);
    if (zoomAction === null) {
      return;
    }
    event.preventDefault();
    if (zoomAction === 'in') {
      this.zoomIn();
    } else if (zoomAction === 'out') {
      this.zoomOut();
    } else {
      this.resetZoom();
    }
  }

  zoomIn(): void {
    this.setZoom(this.zoom() + ZOOM_STEP);
  }

  zoomOut(): void {
    this.setZoom(this.zoom() - ZOOM_STEP);
  }

  resetZoom(): void {
    this.setZoom(ZOOM_DEFAULT);
  }

  private setZoom(next: number): void {
    const normalized = normalizeZoom(next);
    if (normalized === this.zoom()) {
      return;
    }
    this.zoom.set(normalized);
    this.applyZoom(normalized);
    try {
      localStorage.setItem(ZOOM_STORAGE_KEY, String(normalized));
    } catch {
      // Si localStorage no está disponible, el zoom sigue activo en memoria.
    }
    this.showZoomFeedback(normalized);
  }

  private applyZoom(level: number): void {
    if (isTauriRuntime()) {
      void getCurrentWebview()
        .setZoom(level)
        .catch(() => {
          this.applyDomZoom(level);
        });
      return;
    }
    this.applyDomZoom(level);
  }

  private applyDomZoom(level: number): void {
    if (typeof document !== 'undefined') {
      document.documentElement.style.zoom = String(level);
    }
  }

  private showZoomFeedback(level: number): void {
    this.clearZoomFeedbackTimer();
    this.zoomFeedback.set(Math.round(level * 100));
    this.zoomFeedbackTimer = setTimeout(() => {
      this.zoomFeedbackTimer = null;
      if (!this.destroyed) {
        this.zoomFeedback.set(null);
      }
    }, ZOOM_FEEDBACK_MS);
  }

  private clearZoomFeedbackTimer(): void {
    if (this.zoomFeedbackTimer !== null) {
      clearTimeout(this.zoomFeedbackTimer);
      this.zoomFeedbackTimer = null;
    }
  }

  private showToast(message: string, kind: ToastState['kind']): void {
    this.clearToastTimer();
    this.toast.set({ message, kind });
    const duration = kind === 'success' ? TOAST_SUCCESS_MS : TOAST_ERROR_MS;
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.toast.set(null);
    }, duration);
  }

  private clearToastTimer(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  private clearCopiedTimer(): void {
    if (this.copiedTimer !== null) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  private showRescanDone(): void {
    this.clearRescanFeedbackTimers();
    this.rescanDone.set(true);
    this.rescanFading.set(false);
    this.rescanFeedbackTimer = setTimeout(() => {
      this.rescanFeedbackTimer = null;
      this.rescanFading.set(true);
      this.rescanFadeTimer = setTimeout(() => {
        this.rescanFadeTimer = null;
        if (!this.destroyed) {
          this.rescanDone.set(false);
          this.rescanFading.set(false);
        }
      }, RESCAN_FADE_MS);
    }, RESCAN_FEEDBACK_MS);
  }

  private clearRescanFeedbackTimers(): void {
    if (this.rescanFeedbackTimer !== null) {
      clearTimeout(this.rescanFeedbackTimer);
      this.rescanFeedbackTimer = null;
    }
    if (this.rescanFadeTimer !== null) {
      clearTimeout(this.rescanFadeTimer);
      this.rescanFadeTimer = null;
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
