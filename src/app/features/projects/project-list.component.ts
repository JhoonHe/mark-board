//! Lista de proyectos del workspace con conteo total, conteos resumidos por
//! estado, barra de progreso fina de tareas completadas e indicador de errores.
//! Cada tarjeta ofrece acciones discretas para minimizar/expandir métricas,
//! editar `project.md` y ocultar o eliminar el proyecto de forma segura.
//! Delega la selección y mutaciones en `WorkspaceStore`.

import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  inject,
  output,
  signal,
} from '@angular/core';

import type {
  ProjectSummary,
  TaskCounts,
  TaskStatus,
} from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';
import { IconComponent } from '../../shared/icon.component';

interface StatusBadge {
  key: TaskStatus;
  label: string;
  field: keyof TaskCounts;
}

const STATUSES: StatusBadge[] = [
  { key: 'pendiente', label: 'Pendientes', field: 'pendiente' },
  { key: 'en_curso', label: 'En curso', field: 'enCurso' },
  { key: 'en_revision', label: 'En revisión', field: 'enRevision' },
  { key: 'hecha', label: 'Hechas', field: 'hecha' },
];

const COLLAPSED_PROJECTS_STORAGE_KEY = 'markboard_collapsed_projects';

export interface ProjectListToast {
  message: string;
  kind: 'success' | 'error';
}

function readCollapsedProjectIds(): ReadonlySet<string> {
  const ids = new Set<string>();
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECTS_STORAGE_KEY);
    if (raw === null) {
      return ids;
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const value of parsed) {
        if (typeof value === 'string') {
          ids.add(value);
        }
      }
    } else if (typeof parsed === 'object' && parsed !== null) {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (value === true) {
          ids.add(key);
        }
      }
    }
  } catch {
    // Si localStorage no está disponible o contiene JSON inválido, todo expandido.
  }
  return ids;
}

@Component({
  selector: 'app-project-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <nav class="project-list-scroll min-h-0 flex-1 overflow-y-auto p-2" aria-label="Proyectos">
      @for (project of projects(); track project.id) {
        <div
          class="group relative mb-1.5 rounded-lg border text-neutral-900 transition-colors dark:text-night-text"
          [class]="itemClasses(project)"
          [attr.aria-current]="isActive(project) ? 'true' : null"
        >
          <button
            type="button"
            class="flex w-full flex-col gap-1.5 rounded-lg px-3 py-2.5 pr-14 text-left"
            (click)="selectProject(project.id)"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="flex min-w-0 items-center gap-2">
                <app-icon
                  name="folder-open"
                  [size]="15"
                  [class]="
                    isActive(project)
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-neutral-400 dark:text-night-muted'
                  "
                />
                <span class="truncate text-sm font-medium" [title]="project.nombre">
                  {{ project.nombre }}
                </span>
              </span>
              <span class="flex shrink-0 items-center gap-1.5">
                @if (isActive(project)) {
                  <span
                    class="h-1.5 w-1.5 rounded-full bg-blue-500 ring-2 ring-blue-200 dark:ring-blue-900"
                    title="Proyecto activo"
                    aria-hidden="true"
                  ></span>
                }
                <span
                  class="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-600 dark:bg-night-card dark:text-night-text"
                  [title]="totalCount(project) + ' tarea(s)'"
                >
                  {{ totalCount(project) }}
                </span>
              </span>
            </div>

            @if (!isCollapsed(project.id)) {
              <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs leading-4 text-neutral-500 dark:text-night-muted">
                @for (status of statuses; track status.key) {
                  <span class="truncate">{{ status.label }}: {{ project.taskCounts[status.field] }}</span>
                }
              </div>

              <div class="flex flex-col gap-1">
                <div
                  class="h-[3px] w-full overflow-hidden rounded-full bg-neutral-200/80 dark:bg-night-card-border"
                  role="progressbar"
                  [attr.aria-label]="'Progreso de ' + project.nombre"
                  [attr.aria-valuemin]="0"
                  [attr.aria-valuemax]="100"
                  [attr.aria-valuenow]="progressPercent(project)"
                >
                  <div
                    class="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    [style.width.%]="progressPercent(project)"
                  ></div>
                </div>
                <span class="text-xs font-medium tabular-nums text-neutral-400 dark:text-night-muted">
                  {{ completedCount(project) }}/{{ totalCount(project) }} completadas · {{ progressPercent(project) }}%
                </span>
              </div>

              @if (project.errorCount > 0 || project.projectFileError !== null) {
                <span
                  class="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400"
                  [title]="errorReason(project)"
                >
                  <app-icon name="alert-triangle" [size]="12" />
                  <span class="truncate">{{ errorReason(project) }}</span>
                </span>
              }
            }
          </button>

          <button
            type="button"
            class="absolute right-2 top-2.5 inline-flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 opacity-50 transition-all hover:bg-neutral-100 hover:text-neutral-700 group-hover:opacity-100 focus-visible:opacity-100 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
            [attr.aria-label]="'Acciones de ' + project.nombre"
            [attr.aria-expanded]="menuProjectId() === project.id"
            title="Acciones del proyecto"
            (click)="toggleMenu($event, project.id)"
          >
            <app-icon name="more-horizontal" [size]="15" />
          </button>

          <button
            type="button"
            class="absolute right-9 top-2.5 inline-flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 opacity-50 transition-all hover:bg-neutral-100 hover:text-neutral-700 group-hover:opacity-100 focus-visible:opacity-100 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
            [attr.aria-label]="isCollapsed(project.id) ? 'Expandir métricas' : 'Minimizar métricas'"
            [attr.title]="isCollapsed(project.id) ? 'Expandir métricas' : 'Minimizar métricas'"
            [attr.aria-expanded]="!isCollapsed(project.id)"
            (click)="toggleCollapse($event, project.id)"
          >
            <app-icon
              [name]="isCollapsed(project.id) ? 'chevron-down' : 'chevron-up'"
              [size]="15"
            />
          </button>

          @if (menuProjectId() === project.id) {
            <button
              type="button"
              class="fixed inset-0 z-10 cursor-default"
              aria-label="Cerrar menú"
              tabindex="-1"
              (click)="closeMenu($event)"
            ></button>
            <div
              class="absolute right-2 top-9 z-20 w-48 overflow-hidden rounded-lg border border-neutral-200 bg-white p-1 text-xs shadow-lg dark:border-night-card-border dark:bg-night-elevated"
              role="menu"
              aria-label="Acciones del proyecto"
            >
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-neutral-700 transition-colors hover:bg-neutral-100 dark:text-night-text dark:hover:bg-night-card-hover"
                role="menuitem"
                (click)="openEdit($event, project)"
              >
                <app-icon name="pencil" [size]="14" />
                Editar proyecto
              </button>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                role="menuitem"
                (click)="openDelete($event, project)"
              >
                <app-icon name="trash" [size]="14" />
                Eliminar proyecto
              </button>
            </div>
          }
        </div>
      } @empty {
        <p class="px-2 py-3 text-sm text-neutral-500 dark:text-night-muted">Sin proyectos.</p>
      }
    </nav>

    @if (editingProject(); as project) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
        (click)="closeEdit()"
      >
        <div
          class="flex w-full max-w-md flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
          role="dialog"
          aria-modal="true"
          aria-label="Editar proyecto"
          (click)="stop($event)"
        >
          <header
            class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border"
          >
            <h2 class="flex items-center gap-2 text-base font-semibold text-neutral-900 dark:text-night-text">
              <app-icon name="pencil" [size]="16" class="text-neutral-400 dark:text-night-muted" />
              Editar proyecto
            </h2>
            <button
              type="button"
              class="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
              aria-label="Cerrar"
              (click)="closeEdit()"
            >
              <app-icon name="x" [size]="16" />
            </button>
          </header>

          <form class="flex flex-col" (submit)="onEditFormSubmit($event)">
            <div class="flex flex-col gap-3 p-5">
              <p class="text-xs leading-5 text-neutral-500 dark:text-night-muted">
                Edita los metadatos de
                <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">project.md</code>
                en <span class="font-mono">{{ project.dirName }}</span>. Los conteos y estados se
                calculan automáticamente desde
                <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">tasks/*.md</code>
                y no se editan aquí.
              </p>

              @if (project.projectFileError !== null) {
                <div
                  class="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
                  role="alert"
                >
                  <app-icon name="alert-triangle" [size]="14" class="mt-0.5" />
                  <span>
                    El archivo project.md tiene un frontmatter inválido
                    ({{ project.projectFileError }}). Corrígelo manualmente antes de editarlo
                    desde aquí.
                  </span>
                </div>
              }

              @if (formError(); as message) {
                <div
                  class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                  role="alert"
                >
                  {{ message }}
                </div>
              }

              <label class="flex flex-col gap-1">
                <span class="text-xs font-medium text-neutral-700 dark:text-night-text">Nombre</span>
                <input
                  type="text"
                  name="projectNombre"
                  required
                  autocomplete="off"
                  class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="editNombre()"
                  (input)="onEditNombre($event)"
                />
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-xs font-medium text-neutral-700 dark:text-night-text">
                  Descripción
                  <span class="font-normal text-neutral-400 dark:text-night-muted">(opcional)</span>
                </span>
                <input
                  type="text"
                  name="projectDescripcion"
                  autocomplete="off"
                  class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="editDescripcion()"
                  (input)="onEditDescripcion($event)"
                />
              </label>

              <label class="flex flex-col gap-1">
                <span class="text-xs font-medium text-neutral-700 dark:text-night-text">
                  Creado
                  <span class="font-normal text-neutral-400 dark:text-night-muted">(opcional, YYYY-MM-DD)</span>
                </span>
                <input
                  type="date"
                  name="projectCreado"
                  class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-card dark:text-night-text"
                  [value]="editCreado()"
                  (input)="onEditCreado($event)"
                />
              </label>
            </div>

            <footer
              class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border"
            >
              <button
                type="button"
                class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
                [disabled]="saving()"
                (click)="closeEdit()"
              >
                Cancelar
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                [disabled]="editSaveDisabled()"
                (click)="saveEdit()"
              >
                @if (saving()) {
                  <app-icon name="loader" [size]="13" class="animate-spin" />
                }
                <span>Guardar cambios</span>
              </button>
            </footer>
          </form>
        </div>
      </div>
    }

    @if (deletingProject(); as project) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
        (click)="closeDelete()"
      >
        <div
          class="flex w-full max-w-md flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
          role="dialog"
          aria-modal="true"
          aria-label="Eliminar proyecto"
          (click)="stop($event)"
        >
          <header
            class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border"
          >
            <h2 class="flex items-center gap-2 text-base font-semibold text-neutral-900 dark:text-night-text">
              <app-icon name="trash" [size]="16" class="text-neutral-400 dark:text-night-muted" />
              Eliminar proyecto
            </h2>
            <button
              type="button"
              class="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
              aria-label="Cerrar"
              (click)="closeDelete()"
            >
              <app-icon name="x" [size]="16" />
            </button>
          </header>

          <div class="flex flex-col gap-3 p-5">
            <p class="text-sm leading-5 text-neutral-700 dark:text-night-text">
              Elige qué hacer con <strong class="font-semibold">{{ project.nombre }}</strong>
              <span class="font-mono text-xs text-neutral-500 dark:text-night-muted">
                ({{ project.dirName }})
              </span>
              .
            </p>

            @if (deleteError(); as message) {
              <div
                class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                role="alert"
              >
                {{ message }}
              </div>
            }

            @if (!deleteConfirmStep()) {
              <div class="flex flex-col gap-2">
                <button
                  type="button"
                  class="flex items-start gap-3 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-left transition-colors hover:border-neutral-300 hover:bg-neutral-100 disabled:opacity-50 dark:border-night-card-border dark:bg-night-card/60 dark:hover:border-night-card-border dark:hover:bg-night-card-hover"
                  aria-label="Solo ocultar de MarkBoard"
                  [disabled]="deleting()"
                  (click)="hideFromMarkboard()"
                >
                  <app-icon name="eye" [size]="16" class="mt-0.5 text-neutral-500 dark:text-night-muted" />
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-sm font-medium text-neutral-800 dark:text-night-text">
                      Solo ocultar de MarkBoard
                    </span>
                    <span class="text-xs leading-5 text-neutral-500 dark:text-night-muted">
                      No se borra nada en disco: los archivos .md del proyecto permanecen intactos.
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  class="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50/50 px-3 py-2.5 text-left transition-colors hover:border-red-300 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:bg-red-950/30 dark:hover:border-red-800 dark:hover:bg-red-950/50"
                  aria-label="Eliminar carpeta del proyecto en disco"
                  [disabled]="deleting()"
                  (click)="requestDiskDelete()"
                >
                  <app-icon name="trash" [size]="16" class="mt-0.5 text-red-500 dark:text-red-400" />
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-sm font-medium text-red-700 dark:text-red-300">
                      Eliminar carpeta del proyecto en disco
                    </span>
                    <span class="text-xs leading-5 text-red-600/80 dark:text-red-300/80">
                      Se borrarán <span class="font-mono">project.md</span>,
                      <span class="font-mono">tasks/*.md</span> y el resto de la carpeta. Requiere
                      confirmación.
                    </span>
                  </span>
                </button>
              </div>
            } @else {
              <div
                class="flex flex-col gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200"
                role="alert"
              >
                <span class="flex items-start gap-2">
                  <app-icon name="alert-triangle" [size]="16" class="mt-0.5" />
                  <span class="leading-5">
                    Se eliminará permanentemente la carpeta
                    <code class="font-mono">{{ project.dirName }}</code>: se borrarán
                    <code class="font-mono">project.md</code>,
                    <code class="font-mono">tasks/*.md</code> y cualquier otro archivo dentro de
                    ella. Esta acción no se puede deshacer.
                  </span>
                </span>
                <div class="flex justify-end">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                    [disabled]="deleting()"
                    (click)="confirmDiskDelete()"
                  >
                    @if (deleting()) {
                      <app-icon name="loader" [size]="13" class="animate-spin" />
                    }
                    <span>Confirmar eliminación</span>
                  </button>
                </div>
              </div>
            }
          </div>

          <footer
            class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border"
          >
            <button
              type="button"
              class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
              [disabled]="deleting()"
              (click)="closeDelete()"
            >
              Cancelar
            </button>
          </footer>
        </div>
      </div>
    }
  `,
})
export class ProjectListComponent {
  private readonly store = inject(WorkspaceStore);

  readonly projects = this.store.projects;
  readonly selectedProjectId = this.store.selectedProjectId;
  readonly statuses: StatusBadge[] = STATUSES;

  readonly collapsedProjectIds = signal<ReadonlySet<string>>(readCollapsedProjectIds());
  readonly menuProjectId = signal<string | null>(null);
  readonly editingProject = signal<ProjectSummary | null>(null);
  readonly deletingProject = signal<ProjectSummary | null>(null);
  readonly deleteConfirmStep = signal(false);
  readonly saving = signal(false);
  readonly deleting = signal(false);
  readonly formError = signal<string | null>(null);
  readonly deleteError = signal<string | null>(null);

  readonly editNombre = signal('');
  readonly editDescripcion = signal('');
  readonly editCreado = signal('');

  readonly notify = output<ProjectListToast>();

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.deletingProject() !== null) {
      this.closeDelete();
    } else if (this.editingProject() !== null) {
      this.closeEdit();
    } else if (this.menuProjectId() !== null) {
      this.menuProjectId.set(null);
    }
  }

  isActive(project: ProjectSummary): boolean {
    return this.selectedProjectId() === project.id;
  }

  itemClasses(project: ProjectSummary): string {
    return this.isActive(project)
      ? 'border-blue-500 bg-blue-50 shadow-sm dark:border-blue-400/70 dark:bg-blue-950/40'
      : 'border-neutral-200/80 hover:border-neutral-300 hover:bg-neutral-50 dark:border-night-border dark:hover:border-night-card-border dark:hover:bg-night-card/70';
  }

  totalCount(project: ProjectSummary): number {
    const c = project.taskCounts;
    return c.pendiente + c.enCurso + c.enRevision + c.hecha;
  }

  completedCount(project: ProjectSummary): number {
    return project.taskCounts.hecha;
  }

  progressPercent(project: ProjectSummary): number {
    const total = this.totalCount(project);
    if (total === 0) {
      return 0;
    }
    return Math.round((this.completedCount(project) / total) * 100);
  }

  errorReason(project: ProjectSummary): string {
    if (project.projectFileError !== null) {
      return project.projectFileError;
    }
    return `${project.errorCount} tarea(s) con error`;
  }

  selectProject(id: string): void {
    this.menuProjectId.set(null);
    void this.store.selectProject(id);
  }

  isCollapsed(projectId: string): boolean {
    return this.collapsedProjectIds().has(projectId);
  }

  toggleMenu(event: Event, projectId: string): void {
    event.stopPropagation();
    this.menuProjectId.update((current) => (current === projectId ? null : projectId));
  }

  closeMenu(event?: Event): void {
    event?.stopPropagation();
    this.menuProjectId.set(null);
  }

  toggleCollapse(event: Event, projectId: string): void {
    event.stopPropagation();
    const next = new Set(this.collapsedProjectIds());
    if (next.has(projectId)) {
      next.delete(projectId);
    } else {
      next.add(projectId);
    }
    this.collapsedProjectIds.set(next);
    this.persistCollapsed(next);
    this.menuProjectId.set(null);
  }

  openEdit(event: Event, project: ProjectSummary): void {
    event.stopPropagation();
    this.menuProjectId.set(null);
    this.formError.set(null);
    this.editNombre.set(project.nombre);
    this.editDescripcion.set(project.descripcion ?? '');
    this.editCreado.set(project.creado ?? '');
    this.editingProject.set(project);
  }

  closeEdit(): void {
    if (this.saving()) {
      return;
    }
    this.editingProject.set(null);
    this.formError.set(null);
  }

  onEditNombre(event: Event): void {
    this.editNombre.set((event.target as HTMLInputElement).value);
  }

  onEditDescripcion(event: Event): void {
    this.editDescripcion.set((event.target as HTMLInputElement).value);
  }

  onEditCreado(event: Event): void {
    this.editCreado.set((event.target as HTMLInputElement).value);
  }

  editSaveDisabled(): boolean {
    const project = this.editingProject();
    return (
      project === null ||
      this.saving() ||
      project.projectFileError !== null ||
      this.editNombre().trim() === ''
    );
  }

  onEditFormSubmit(event: Event): void {
    event.preventDefault();
    void this.saveEdit();
  }

  async saveEdit(): Promise<void> {
    if (this.editSaveDisabled()) {
      return;
    }
    const project = this.editingProject();
    if (project === null) {
      return;
    }
    const nombre = this.editNombre().trim();
    if (nombre === '') {
      this.formError.set('El nombre del proyecto es obligatorio.');
      return;
    }
    const creado = this.editCreado().trim();
    if (creado !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(creado)) {
      this.formError.set('La fecha de creación debe tener el formato YYYY-MM-DD.');
      return;
    }

    this.formError.set(null);
    this.saving.set(true);
    const updated = await this.store.updateProject({
      projectId: project.id,
      expectedHash: project.projectMdHash,
      nombre,
      descripcion: this.editDescripcion().trim(),
      creado,
    });
    this.saving.set(false);

    if (updated !== null && this.store.error() === null) {
      this.editingProject.set(null);
      this.notify.emit({
        message: `Proyecto «${updated.nombre}» actualizado.`,
        kind: 'success',
      });
      return;
    }
    this.formError.set(
      this.store.error()?.message ?? 'No se pudo actualizar project.md.',
    );
  }

  openDelete(event: Event, project: ProjectSummary): void {
    event.stopPropagation();
    this.menuProjectId.set(null);
    this.deleteError.set(null);
    this.deleteConfirmStep.set(false);
    this.deletingProject.set(project);
  }

  closeDelete(): void {
    if (this.deleting()) {
      return;
    }
    this.deletingProject.set(null);
    this.deleteConfirmStep.set(false);
    this.deleteError.set(null);
  }

  async hideFromMarkboard(): Promise<void> {
    const project = this.deletingProject();
    if (project === null || this.deleting()) {
      return;
    }
    this.deleting.set(true);
    this.deleteError.set(null);
    await this.store.hideProject(project.id);
    this.deleting.set(false);
    this.deletingProject.set(null);
    this.deleteConfirmStep.set(false);
    this.notify.emit({
      message: `Proyecto «${project.nombre}» oculto de MarkBoard.`,
      kind: 'success',
    });
  }

  requestDiskDelete(): void {
    this.deleteError.set(null);
    this.deleteConfirmStep.set(true);
  }

  async confirmDiskDelete(): Promise<void> {
    const project = this.deletingProject();
    if (project === null || this.deleting()) {
      return;
    }
    this.deleting.set(true);
    this.deleteError.set(null);
    const deleted = await this.store.deleteProject(project.id);
    this.deleting.set(false);
    if (deleted) {
      this.deletingProject.set(null);
      this.deleteConfirmStep.set(false);
      this.notify.emit({
        message: `Proyecto «${project.nombre}» eliminado del disco.`,
        kind: 'success',
      });
      return;
    }
    this.deleteError.set(
      this.store.error()?.message ?? 'No se pudo eliminar la carpeta del proyecto.',
    );
  }

  stop(event: Event): void {
    event.stopPropagation();
  }

  private persistCollapsed(ids: ReadonlySet<string>): void {
    try {
      localStorage.setItem(COLLAPSED_PROJECTS_STORAGE_KEY, JSON.stringify([...ids]));
    } catch {
      // Si localStorage no está disponible, el estado colapsado sigue en memoria.
    }
  }
}
