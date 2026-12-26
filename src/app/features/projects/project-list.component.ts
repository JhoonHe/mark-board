//! Lista de proyectos del workspace con conteo total, mini-conteos por estado
//! y badge de errores. Delega la selección en `WorkspaceStore`.

import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import type {
  ProjectSummary,
  TaskCounts,
  TaskStatus,
} from '../../core/models/markboard.models';
import { WorkspaceStore } from '../../core/state/workspace.store';

interface StatusBadge {
  key: TaskStatus;
  label: string;
  field: keyof TaskCounts;
}

const STATUSES: StatusBadge[] = [
  { key: 'pendiente', label: 'Pendiente', field: 'pendiente' },
  { key: 'en_curso', label: 'En curso', field: 'enCurso' },
  { key: 'en_revision', label: 'En revisión', field: 'enRevision' },
  { key: 'hecha', label: 'Hecha', field: 'hecha' },
];

@Component({
  selector: 'app-project-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="h-full overflow-y-auto p-2" aria-label="Proyectos">
      @for (project of projects(); track project.id) {
        <button
          type="button"
          class="mb-1 flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left text-neutral-900 transition-colors dark:text-neutral-100"
          [class]="itemClasses(project)"
          (click)="selectProject(project.id)"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-sm font-medium" [title]="project.nombre">
              {{ project.nombre }}
            </span>
            <span class="shrink-0 rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
              {{ totalCount(project) }}
            </span>
          </div>

          <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            @for (status of statuses; track status.key) {
              <span>{{ status.label }}: {{ project.taskCounts[status.field] }}</span>
            }
          </div>

          @if (project.errorCount > 0 || project.projectFileError !== null) {
            <span
              class="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400"
              [title]="errorReason(project)"
            >
              <span aria-hidden="true">⚠</span>{{ errorReason(project) }}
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
      ? 'border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/50'
      : 'border-neutral-200 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/60';
  }

  totalCount(project: ProjectSummary): number {
    const c = project.taskCounts;
    return c.pendiente + c.enCurso + c.enRevision + c.hecha;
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
