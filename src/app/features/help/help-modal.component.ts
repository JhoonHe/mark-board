//! Modal informativo con la guía de estructura de proyectos para MarkBoard y
//! un pequeño generador asistido de `project.md` en una carpeta elegida.
//! Documenta las rutas y el frontmatter que el parser real del backend acepta.

import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import { MarkboardIpcService } from '../../core/ipc/markboard-ipc.service';
import type { CreateProjectMdResult } from '../../core/models/markboard.models';
import { IconComponent } from '../../shared/icon.component';

export const HELP_FOLDER_STRUCTURE = `Desktop/Proyectos/              # carpeta raíz configurada
├── _plantillas/                # plantillas de prompts (<raíz>/_plantillas/*.md)
│   └── ejemplo.md
└── <nombre-proyecto>/
    ├── project.md              # obligatorio para detectar el proyecto
    └── tasks/                  # carpeta de tareas (docs/tasks se migra aquí)
        └── T-001-ejemplo.md    # una tarea por archivo .md`;

export const HELP_PROJECT_EXAMPLE = `---
nombre: Generador de Videos
descripcion: Pipeline local para videos verticales
creado: 2026-12-25
---
Notas libres del proyecto.`;

export const HELP_TASK_EXAMPLE = `---
id: T-001
titulo: Ejemplo de tarea
estado: pendiente
prioridad: media
creada: 2026-12-29
---
## Objetivo
Describe el resultado esperado.

## Archivos que puede tocar
- \`ruta/del/archivo\`

## Verificación
- Comando o criterio de verificación

## Comentarios
- **2026-12-29 10:00:** Primer comentario`;

export const HELP_COMMENT_FORMAT = '- **YYYY-MM-DD HH:mm:** <texto>';

interface ProjectFormState {
  dirPath: string;
  dirName: string;
  projectMdExists: boolean;
  tasksDirExists: boolean;
  tasksDirs: string[];
  nombre: string;
  descripcion: string;
  creado: string;
  createTasksDir: boolean;
  overwrite: boolean;
}

@Component({
  selector: 'app-help-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 dark:bg-black/60"
      (click)="close.emit()"
    >
      <div
        class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-night-panel dark:ring-1 dark:ring-night-border"
        role="dialog"
        aria-modal="true"
        aria-label="Cómo configurar un proyecto"
        (click)="onDialogClick($event)"
      >
        <header
          class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 dark:border-night-border"
        >
          <h2 class="flex items-center gap-2 text-base font-semibold text-neutral-900 dark:text-night-text">
            <span
              class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white"
              aria-hidden="true"
            >
              <app-icon name="circle-help" [size]="16" />
            </span>
            Cómo configurar un proyecto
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

        <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
          <section class="flex flex-col gap-2">
            <h3 class="text-sm font-semibold text-neutral-800 dark:text-night-text">
              Estructura de carpetas
            </h3>
            <p class="text-xs leading-5 text-neutral-500 dark:text-night-muted">
              Dentro de la carpeta raíz configurada (por ejemplo,
              <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">Desktop/Proyectos</code>).
              Cada subcarpeta con
              <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">project.md</code>
              se detecta como proyecto; las plantillas viven en la raíz. MarkBoard
              escanea <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">tasks/</code>
              en la raíz del proyecto y crea la carpeta vacía si no existe. Si encuentra tareas
              en <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">docs/tasks/</code>,
              las mueve automáticamente a <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">tasks/</code>
              al escanear y adapta su frontmatter (<code class="font-mono">title</code>,
              <code class="font-mono">status</code>, <code class="font-mono">priority</code>) al formato MarkBoard.
            </p>
            <pre
              class="overflow-x-auto rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs leading-5 text-neutral-800 dark:border-night-card-border dark:bg-night-base dark:text-night-text"
            >{{ folderStructure }}</pre>
          </section>

          <section class="flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex min-w-0 flex-col">
                <h3 class="text-sm font-semibold text-neutral-800 dark:text-night-text">
                  Ejemplo de archivo de tarea
                </h3>
                <span class="font-mono text-[11px] text-neutral-500 dark:text-night-muted">
                  tasks/T-001-ejemplo.md
                </span>
              </div>
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
                (click)="onCopyExample()"
              >
                <app-icon name="copy" [size]="13" />
                <span>Copiar ejemplo</span>
              </button>
            </div>
            <pre
              class="max-h-[34vh] overflow-auto rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs leading-5 text-neutral-800 dark:border-night-card-border dark:bg-night-base dark:text-night-text"
            >{{ exampleMarkdown }}</pre>
          </section>

          <section class="flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex min-w-0 flex-col">
                <h3 class="text-sm font-semibold text-neutral-800 dark:text-night-text">
                  Archivo de proyecto
                </h3>
                <span class="font-mono text-[11px] text-neutral-500 dark:text-night-muted">
                  project.md
                </span>
              </div>
              <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
                  (click)="onCopyProjectExample()"
                >
                  <app-icon name="copy" [size]="13" />
                  <span>Copiar ejemplo</span>
                </button>
                @if (projectForm() === null) {
                  <button
                    type="button"
                    class="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-default disabled:opacity-60"
                    [disabled]="picking() || submitting()"
                    (click)="onStartCreateProject()"
                  >
                    <app-icon
                      [name]="picking() ? 'loader' : 'file-text'"
                      [size]="13"
                      [class.animate-spin]="picking()"
                    />
                    <span>Crear project.md</span>
                  </button>
                }
              </div>
            </div>

            <p class="text-xs leading-5 text-neutral-500 dark:text-night-muted">
              <code class="rounded bg-neutral-100 px-1 dark:bg-night-card dark:text-night-text">project.md</code>
              es obligatorio para que MarkBoard detecte la carpeta como proyecto. Su frontmatter es
              opcional y los campos que lee el parser son:
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">nombre</code>
              (opcional; si falta o está vacío usa el nombre de la carpeta),
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">descripcion</code>
              (opcional) y
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">creado</code>
              (opcional, fecha válida <code class="font-mono">YYYY-MM-DD</code>). Los campos
              desconocidos se ignoran.
            </p>
            <pre
              class="overflow-auto rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs leading-5 text-neutral-800 dark:border-night-card-border dark:bg-night-base dark:text-night-text"
            >{{ projectExample }}</pre>

            @if (projectError(); as errorMessage) {
              <div
                class="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                role="alert"
              >
                <app-icon name="alert-triangle" [size]="14" class="mt-0.5" />
                <span>{{ errorMessage }}</span>
              </div>
            }

            @if (projectForm(); as form) {
              <form
                class="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-night-card-border dark:bg-night-card/60"
                (submit)="onSubmitProject()"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <p class="text-xs font-semibold text-neutral-800 dark:text-night-text">
                      Nuevo project.md
                    </p>
                    <p
                      class="truncate font-mono text-[11px] text-neutral-500 dark:text-night-muted"
                      [title]="form.dirPath"
                    >
                      {{ form.dirPath }}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-700 dark:text-night-muted dark:hover:bg-night-card-hover dark:hover:text-night-text"
                    aria-label="Cancelar creación de project.md"
                    (click)="cancelProjectForm()"
                  >
                    <app-icon name="x" [size]="13" />
                  </button>
                </div>

                @if (form.projectMdExists) {
                  <div
                    class="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
                    role="alert"
                  >
                    <span class="flex items-start gap-2">
                      <app-icon name="alert-triangle" [size]="14" class="mt-0.5" />
                      <span>
                        Ya existe un
                        <code class="font-mono">project.md</code>
                        en esta carpeta. No se sobrescribirá sin tu confirmación.
                      </span>
                    </span>
                    <label class="flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        name="overwriteProjectMd"
                        class="h-3.5 w-3.5 accent-amber-600 dark:accent-amber-400"
                        [checked]="form.overwrite"
                        (change)="onOverwriteChange($event)"
                      />
                      <span>Sobrescribir el project.md existente</span>
                    </label>
                  </div>
                }

                @if (form.tasksDirExists) {
                  <p
                    class="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
                  >
                    Carpeta <code class="font-mono">tasks/</code> detectada en la raíz del proyecto.
                  </p>
                } @else if (nestedTasksDirs(form).length > 0) {
                  <div
                    class="flex flex-col gap-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
                    role="alert"
                  >
                    <span class="flex items-start gap-2">
                      <app-icon name="alert-triangle" [size]="14" class="mt-0.5" />
                      <span>
                        Se encontró
                        <code class="font-mono">{{ nestedTasksDirs(form).join(', ') }}</code>
                        dentro del proyecto. Al escanear, sus tareas se moverán automáticamente
                        a <code class="font-mono">tasks/</code> en la raíz y se adaptará su
                        frontmatter. Los archivos que no sean tareas (como
                        <code class="font-mono">README.md</code>) se quedan donde están.
                      </span>
                    </span>
                    <span>
                      Se creará <code class="font-mono">tasks/</code> en la raíz para que puedas
                      crear tareas desde MarkBoard.
                    </span>
                  </div>
                } @else {
                  <p
                    class="rounded-md border border-neutral-200 bg-white px-3 py-2 text-xs leading-5 text-neutral-600 dark:border-night-card-border dark:bg-night-base dark:text-night-muted"
                  >
                    No hay carpeta <code class="font-mono">tasks/</code>. Se creará
                    automáticamente en la raíz para que puedas crear la primera tarea desde
                    MarkBoard.
                  </p>
                }

                <div class="grid gap-2.5 sm:grid-cols-2">
                  <label class="flex flex-col gap-1">
                    <span class="text-xs font-medium text-neutral-700 dark:text-night-text">
                      Nombre
                    </span>
                    <input
                      type="text"
                      name="nombre"
                      required
                      autocomplete="off"
                      class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-base dark:text-night-text dark:focus:border-blue-500"
                      [value]="form.nombre"
                      (input)="onProjectNombreInput($event)"
                    />
                  </label>

                  <label class="flex flex-col gap-1">
                    <span class="text-xs font-medium text-neutral-700 dark:text-night-text">
                      Creado
                      <span class="font-normal text-neutral-400 dark:text-night-muted">
                        (opcional, YYYY-MM-DD)
                      </span>
                    </span>
                    <input
                      type="date"
                      name="creado"
                      class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-base dark:text-night-text dark:focus:border-blue-500"
                      [value]="form.creado"
                      (input)="onProjectCreadoInput($event)"
                    />
                  </label>

                  <label class="flex flex-col gap-1 sm:col-span-2">
                    <span class="text-xs font-medium text-neutral-700 dark:text-night-text">
                      Descripción
                      <span class="font-normal text-neutral-400 dark:text-night-muted">
                        (opcional)
                      </span>
                    </span>
                    <input
                      type="text"
                      name="descripcion"
                      autocomplete="off"
                      class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-night-card-border dark:bg-night-base dark:text-night-text dark:focus:border-blue-500"
                      [value]="form.descripcion"
                      (input)="onProjectDescripcionInput($event)"
                    />
                  </label>
                </div>

                <label class="flex items-center gap-2 text-xs text-neutral-700 dark:text-night-text">
                  <input
                    type="checkbox"
                    name="createTasksDir"
                    class="h-3.5 w-3.5 accent-blue-600 dark:accent-blue-500"
                    [checked]="form.createTasksDir"
                    (change)="onCreateTasksDirChange($event)"
                  />
                  <span>Crear carpeta tasks/ en la raíz</span>
                  @if (form.tasksDirExists) {
                    <span class="text-neutral-400 dark:text-night-muted">(ya existe)</span>
                  }
                </label>

                <div class="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    class="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
                    (click)="cancelProjectForm()"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    class="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-default disabled:opacity-50"
                    [disabled]="projectSubmitDisabled()"
                  >
                    @if (submitting()) {
                      <app-icon name="loader" [size]="13" class="animate-spin" />
                    }
                    <span>Crear project.md</span>
                  </button>
                </div>
              </form>
            }
          </section>

          <section class="flex flex-col gap-3">
            <h3 class="text-sm font-semibold text-neutral-800 dark:text-night-text">
              Valores válidos y secciones especiales
            </h3>
            <p class="text-xs leading-5 text-neutral-500 dark:text-night-muted">
              Obligatorios en el frontmatter:
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">id</code>,
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">titulo</code>,
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">estado</code>.
              Opcionales:
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">prioridad</code>
              (por defecto
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">media</code>) y
              <code class="rounded bg-neutral-100 px-1 font-mono dark:bg-night-card dark:text-night-text">creada</code>
              (<code class="font-mono">YYYY-MM-DD</code>).
            </p>

            <div class="grid gap-3 sm:grid-cols-2">
              <div class="rounded-lg border border-neutral-200 p-3 dark:border-night-card-border">
                <h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-night-muted">
                  Estado y columna
                </h4>
                <ul class="flex flex-col gap-1.5">
                  @for (status of statuses; track status.value) {
                    <li class="flex items-center justify-between gap-2 text-xs">
                      <code class="font-mono text-neutral-800 dark:text-night-text">{{ status.value }}</code>
                      <span class="text-neutral-500 dark:text-night-muted">{{ status.label }}</span>
                    </li>
                  }
                </ul>
              </div>

              <div class="rounded-lg border border-neutral-200 p-3 dark:border-night-card-border">
                <h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-night-muted">
                  Prioridad
                </h4>
                <ul class="flex flex-col gap-1.5">
                  @for (priority of priorities; track priority.value) {
                    <li class="flex items-center justify-between gap-2 text-xs">
                      <code class="font-mono text-neutral-800 dark:text-night-text">{{ priority.value }}</code>
                      <span class="text-neutral-500 dark:text-night-muted">{{ priority.label }}</span>
                    </li>
                  }
                </ul>
              </div>
            </div>

            <div
              class="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs leading-5 text-neutral-600 dark:border-night-card-border dark:bg-night-card/60 dark:text-night-muted"
            >
              <p>
                <span class="font-semibold text-neutral-800 dark:text-night-text">## Comentarios</span>
                es una sección opcional al final del cuerpo. Cada comentario ocupa una línea con el formato:
              </p>
              <code class="mt-1 block overflow-x-auto whitespace-pre font-mono text-neutral-800 dark:text-night-text">{{ commentFormat }}</code>
            </div>
          </section>
        </div>

        <footer
          class="flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-night-border"
        >
          <button
            type="button"
            class="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-night-card-border dark:bg-night-card dark:text-night-text dark:hover:bg-night-card-hover"
            (click)="close.emit()"
          >
            Cerrar
          </button>
        </footer>
      </div>
    </div>
  `,
})
export class HelpModalComponent implements OnInit {
  private readonly ipc = inject(MarkboardIpcService);

  /** Al abrirse desde el botón «Nuevo proyecto», arranca directamente el selector de carpeta. */
  readonly autoStartCreate = input<boolean>(false);

  readonly close = output<void>();
  readonly copyExample = output<string>();
  readonly copyProjectExample = output<string>();
  readonly projectCreated = output<CreateProjectMdResult>();

  readonly folderStructure = HELP_FOLDER_STRUCTURE;
  readonly exampleMarkdown = HELP_TASK_EXAMPLE;
  readonly projectExample = HELP_PROJECT_EXAMPLE;
  readonly commentFormat = HELP_COMMENT_FORMAT;

  readonly picking = signal(false);
  readonly submitting = signal(false);
  readonly projectError = signal<string | null>(null);
  readonly projectForm = signal<ProjectFormState | null>(null);

  readonly projectSubmitDisabled = computed<boolean>(() => {
    const form = this.projectForm();
    if (form === null || this.submitting()) {
      return true;
    }
    return form.nombre.trim() === '' || (form.projectMdExists && !form.overwrite);
  });

  readonly statuses = [
    { value: 'pendiente', label: 'Pendiente' },
    { value: 'en_curso', label: 'En curso' },
    { value: 'en_revision', label: 'En revisión' },
    { value: 'hecha', label: 'Hecha' },
  ] as const;

  readonly priorities = [
    { value: 'alta', label: 'Alta' },
    { value: 'media', label: 'Media' },
    { value: 'baja', label: 'Baja' },
  ] as const;

  ngOnInit(): void {
    if (this.autoStartCreate()) {
      void this.onStartCreateProject();
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close.emit();
  }

  onDialogClick(event: Event): void {
    event.stopPropagation();
  }

  onCopyExample(): void {
    this.copyExample.emit(this.exampleMarkdown);
  }

  onCopyProjectExample(): void {
    this.copyProjectExample.emit(this.projectExample);
  }

  async onStartCreateProject(): Promise<void> {
    if (this.picking() || this.submitting()) {
      return;
    }
    this.projectError.set(null);
    this.picking.set(true);
    try {
      const path = await this.ipc.pickRootDirectory();
      if (path === null) {
        return;
      }
      const info = await this.ipc.inspectProjectDir(path);
      this.projectForm.set({
        dirPath: path,
        dirName: info.dirName,
        projectMdExists: info.projectMdExists,
        tasksDirExists: info.tasksDirExists,
        tasksDirs: Array.isArray(info.tasksDirs) ? info.tasksDirs : [],
        nombre: info.dirName,
        descripcion: '',
        creado: '',
        createTasksDir: true,
        overwrite: false,
      });
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      this.projectError.set(`No se pudo preparar el proyecto: ${appError.message}`);
    } finally {
      this.picking.set(false);
    }
  }

  onProjectNombreInput(event: Event): void {
    this.patchForm({ nombre: (event.target as HTMLInputElement).value });
  }

  onProjectDescripcionInput(event: Event): void {
    this.patchForm({ descripcion: (event.target as HTMLInputElement).value });
  }

  onProjectCreadoInput(event: Event): void {
    this.patchForm({ creado: (event.target as HTMLInputElement).value });
  }

  onCreateTasksDirChange(event: Event): void {
    this.patchForm({ createTasksDir: (event.target as HTMLInputElement).checked });
  }

  onOverwriteChange(event: Event): void {
    this.patchForm({ overwrite: (event.target as HTMLInputElement).checked });
  }

  cancelProjectForm(): void {
    this.projectForm.set(null);
    this.projectError.set(null);
  }

  async onSubmitProject(): Promise<void> {
    const form = this.projectForm();
    if (form === null || this.projectSubmitDisabled()) {
      return;
    }
    const nombre = form.nombre.trim();
    if (nombre === '') {
      this.projectError.set('El nombre del proyecto es obligatorio.');
      return;
    }
    const creado = form.creado.trim();
    if (creado !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(creado)) {
      this.projectError.set('La fecha de creación debe tener el formato YYYY-MM-DD.');
      return;
    }

    this.projectError.set(null);
    this.submitting.set(true);
    try {
      const descripcion = form.descripcion.trim();
      const result = await this.ipc.createProjectMd({
        dirPath: form.dirPath,
        nombre,
        descripcion: descripcion === '' ? null : descripcion,
        creado: creado === '' ? null : creado,
        createTasksDir: form.createTasksDir,
        overwrite: form.overwrite,
      });
      this.projectForm.set(null);
      this.projectCreated.emit(result);
    } catch (err) {
      const appError = this.ipc.normalizeAppError(err);
      this.projectError.set(`No se pudo crear project.md: ${appError.message}`);
      if (appError.code === 'CONFLICT') {
        const current = this.projectForm();
        if (current !== null) {
          this.projectForm.set({ ...current, projectMdExists: true, overwrite: false });
        }
      }
    } finally {
      this.submitting.set(false);
    }
  }

  nestedTasksDirs(form: ProjectFormState): string[] {
    return form.tasksDirs.filter((dir) => dir !== 'tasks');
  }

  private patchForm(patch: Partial<ProjectFormState>): void {
    const current = this.projectForm();
    if (current !== null) {
      this.projectForm.set({ ...current, ...patch });
    }
  }
}
