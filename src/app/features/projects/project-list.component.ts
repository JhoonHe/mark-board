//! Lista de proyectos del workspace con conteo total, conteos resumidos por
//! estado, barra de progreso fina de tareas completadas e indicador de errores.
//! Delega la selección en `WorkspaceStore`.

import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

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

@Component({
  selector: 'app-project-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <nav class="h-full overflow-y-auto p-2" aria-label="Proyectos">
      @for (project of projects(); track project.id) {
        <button
          type="button"
          class="mb-1.5 flex w-full flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left text-neutral-900 transition-colors dark:text-neutral-100"
          [class]="itemClasses(project)"
          [attr.aria-current]="isActive(project) ? 'true' : null"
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
                    : 'text-neutral-400 dark:text-neutral-500'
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
              <span class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                {{ totalCount(project) }}
              </span>
            </span>
          </div>

          <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] leading-4 text-neutral-500 dark:text-neutral-400">
            @for (status of statuses; track status.key) {
              <span class="truncate">{{ status.label }}: {{ project.taskCounts[status.field] }}</span>
            }
          </div>

          <div class="flex flex-col gap-1">
            <div
              class="h-[3px] w-full overflow-hidden rounded-full bg-neutral-200/80 dark:bg-neutral-700/70"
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
            <span class="text-[10px] font-medium tabular-nums text-neutral-400 dark:text-neutral-500">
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
        </button>
      } @empty {
        <p class="px-2 py-3 text-sm text-neutral-500 dark:text-neutral-400">Sin proyectos.</p>
      }
    </nav>
  `,
})
export class ProjectListComponent {
  private readonly store = inject(WorkspaceStore);

  readonly projects = this.store.projects;
  readonly selectedProjectId = this.store.selectedProjectId;
  readonly statuses: StatusBadge[] = STATUSES;

  isActive(project: ProjectSummary): boolean {
    return this.selectedProjectId() === project.id;
  }

  itemClasses(project: ProjectSummary): string {
    return this.isActive(project)
      ? 'border-blue-500 bg-blue-50 shadow-sm dark:border-blue-400 dark:bg-blue-950/50'
      : 'border-neutral-200/80 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60';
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
    void this.store.selectProject(id);
  }
}
