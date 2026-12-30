//! Pruebas del modal de ayuda: contenido de la guía, copia del ejemplo y
//! cierre mediante botón, clic fuera del diálogo o tecla Esc.

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkboardIpcService } from '../../core/ipc/markboard-ipc.service';
import {
  HELP_COMMENT_FORMAT,
  HELP_FOLDER_STRUCTURE,
  HELP_PROJECT_EXAMPLE,
  HELP_TASK_EXAMPLE,
  HelpModalComponent,
} from './help-modal.component';

function findButton(el: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(el.querySelectorAll('button')).find((b) =>
    (b as HTMLElement).textContent?.includes(label),
  );
  expect(btn, `botón "${label}"`).toBeDefined();
  return btn as HTMLButtonElement;
}

function makeIpcMock() {
  const real = new MarkboardIpcService();
  return {
    pickRootDirectory: vi.fn(),
    inspectProjectDir: vi.fn(),
    createProjectMd: vi.fn(),
    normalizeAppError: (err: unknown) => real.normalizeAppError(err),
  };
}

describe('HelpModalComponent', () => {
  let fixture: ComponentFixture<HelpModalComponent>;
  let component: HelpModalComponent;
  let ipc: ReturnType<typeof makeIpcMock>;

  beforeEach(async () => {
    ipc = makeIpcMock();
    await TestBed.configureTestingModule({
      imports: [HelpModalComponent],
      providers: [{ provide: MarkboardIpcService, useValue: ipc }],
    }).compileComponents();

    fixture = TestBed.createComponent(HelpModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('muestra la estructura de carpetas y el ejemplo con el frontmatter exacto', () => {
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Cómo configurar un proyecto');
    expect(text).toContain('Estructura de carpetas');
    expect(text).toContain(HELP_FOLDER_STRUCTURE);
    expect(text).toContain('_plantillas');
    expect(text).toContain('project.md');
    expect(text).toContain('Ejemplo de archivo de tarea');
    expect(text).toContain('tasks/T-001-ejemplo.md');
    expect(text).toContain(HELP_TASK_EXAMPLE);

    const example = HELP_TASK_EXAMPLE;
    expect(example).toContain('id: T-001');
    expect(example).toContain('titulo: Ejemplo de tarea');
    expect(example).toContain('estado: pendiente');
    expect(example).toContain('prioridad: media');
    expect(example).toContain('creada: 2026-12-29');
  });

  it('lista los valores válidos de estado y prioridad y la sección Comentarios', () => {
    const text = fixture.nativeElement.textContent as string;

    for (const value of ['pendiente', 'en_curso', 'en_revision', 'hecha']) {
      expect(text).toContain(value);
    }
    for (const label of ['Pendiente', 'En curso', 'En revisión', 'Hecha']) {
      expect(text).toContain(label);
    }
    for (const value of ['alta', 'media', 'baja']) {
      expect(text).toContain(value);
    }
    for (const label of ['Alta', 'Media', 'Baja']) {
      expect(text).toContain(label);
    }
    expect(text).toContain('## Comentarios');
    expect(text).toContain(HELP_COMMENT_FORMAT);
  });

  it('emite copyExample con el Markdown del ejemplo al pulsar Copiar ejemplo', () => {
    const copied = vi.fn();
    component.copyExample.subscribe(copied);

    findButton(fixture.nativeElement, 'Copiar ejemplo').click();

    expect(copied).toHaveBeenCalledTimes(1);
    expect(copied).toHaveBeenCalledWith(HELP_TASK_EXAMPLE);
  });

  it('emite close al pulsar Cerrar', () => {
    const closed = vi.fn();
    component.close.subscribe(closed);

    findButton(fixture.nativeElement, 'Cerrar').click();

    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('emite close al hacer clic fuera del diálogo', () => {
    const closed = vi.fn();
    component.close.subscribe(closed);

    const backdrop = fixture.nativeElement.querySelector('.fixed.inset-0') as HTMLElement;
    backdrop.click();

    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('no emite close al hacer clic dentro del diálogo', () => {
    const closed = vi.fn();
    component.close.subscribe(closed);

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    dialog.click();

    expect(closed).not.toHaveBeenCalled();
  });

  it('emite close al pulsar Escape', () => {
    const closed = vi.fn();
    component.close.subscribe(closed);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('no contiene emojis en su contenido', () => {
    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('muestra la sección de project.md con campos exactos del parser y copia su ejemplo', () => {
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain(HELP_PROJECT_EXAMPLE);
    expect(text).toContain('Archivo de proyecto');
    expect(text).toContain('nombre');
    expect(text).toContain('descripcion');
    expect(text).toContain('creado');
    expect(text).toContain('Crear project.md');

    const copied = vi.fn();
    component.copyProjectExample.subscribe(copied);
    const copyButtons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).filter((b) => (b as HTMLElement).textContent?.includes('Copiar ejemplo'));
    expect(copyButtons).toHaveLength(2);
    (copyButtons[1] as HTMLButtonElement).click();
    expect(copied).toHaveBeenCalledWith(HELP_PROJECT_EXAMPLE);
  });

  it('crea project.md en la carpeta elegida con el formulario compacto', async () => {
    ipc.pickRootDirectory.mockResolvedValue('C:\\MisProyectos\\nuevo-proyecto');
    ipc.inspectProjectDir.mockResolvedValue({
      dirName: 'nuevo-proyecto',
      projectMdExists: false,
      tasksDirExists: false,
      tasksDirs: [],
    });
    ipc.createProjectMd.mockResolvedValue({
      dirPath: 'C:\\MisProyectos\\nuevo-proyecto',
      dirName: 'nuevo-proyecto',
      nombre: 'Nuevo Proyecto',
      createdTasksDir: true,
      overwritten: false,
    });

    const created = vi.fn();
    component.projectCreated.subscribe(created);

    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(ipc.inspectProjectDir).toHaveBeenCalledWith('C:\\MisProyectos\\nuevo-proyecto');

    const nameInput = fixture.nativeElement.querySelector(
      'input[name="nombre"]',
    ) as HTMLInputElement;
    expect(nameInput.value).toBe('nuevo-proyecto');
    const tasksCheckbox = fixture.nativeElement.querySelector(
      'input[name="createTasksDir"]',
    ) as HTMLInputElement;
    expect(tasksCheckbox.checked).toBe(true);

    nameInput.value = 'Nuevo Proyecto';
    nameInput.dispatchEvent(new Event('input'));
    const descInput = fixture.nativeElement.querySelector(
      'input[name="descripcion"]',
    ) as HTMLInputElement;
    descInput.value = 'Descripción de prueba';
    descInput.dispatchEvent(new Event('input'));
    const creadoInput = fixture.nativeElement.querySelector(
      'input[name="creado"]',
    ) as HTMLInputElement;
    creadoInput.value = '2026-12-29';
    creadoInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));

    expect(ipc.createProjectMd).toHaveBeenCalledWith({
      dirPath: 'C:\\MisProyectos\\nuevo-proyecto',
      nombre: 'Nuevo Proyecto',
      descripcion: 'Descripción de prueba',
      creado: '2026-12-29',
      createTasksDir: true,
      overwrite: false,
    });
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('avisa si ya existe project.md y exige confirmación para sobrescribir', async () => {
    ipc.pickRootDirectory.mockResolvedValue('C:\\MisProyectos\\existente');
    ipc.inspectProjectDir.mockResolvedValue({
      dirName: 'existente',
      projectMdExists: true,
      tasksDirExists: true,
      tasksDirs: ['tasks'],
    });
    ipc.createProjectMd.mockResolvedValue({
      dirPath: 'C:\\MisProyectos\\existente',
      dirName: 'existente',
      nombre: 'existente',
      createdTasksDir: false,
      overwritten: true,
    });

    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Ya existe un');
    expect(text).toContain('Sobrescribir el project.md existente');

    const submit = findButton(fixture.nativeElement, 'Crear project.md');
    expect(submit.disabled).toBe(true);

    const overwrite = fixture.nativeElement.querySelector(
      'input[name="overwriteProjectMd"]',
    ) as HTMLInputElement;
    overwrite.checked = true;
    overwrite.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(findButton(fixture.nativeElement, 'Crear project.md').disabled).toBe(false);
    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(ipc.createProjectMd).toHaveBeenCalledWith(
      expect.objectContaining({ overwrite: true }),
    );
  });

  it('avisa que docs/tasks se migrará automáticamente a tasks/ al escanear', async () => {
    ipc.pickRootDirectory.mockResolvedValue('C:\\MisProyectos\\kartadocs');
    ipc.inspectProjectDir.mockResolvedValue({
      dirName: 'kartadocs',
      projectMdExists: false,
      tasksDirExists: false,
      tasksDirs: ['docs/tasks'],
    });

    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('docs/tasks');
    expect(text).toContain('se moverán automáticamente');
    expect(text).toContain('README.md');
    expect(
      (fixture.nativeElement.querySelector('input[name="createTasksDir"]') as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it('indica que tasks/ no existe y se creará en la raíz', async () => {
    ipc.pickRootDirectory.mockResolvedValue('C:\\MisProyectos\\vacio');
    ipc.inspectProjectDir.mockResolvedValue({
      dirName: 'vacio',
      projectMdExists: false,
      tasksDirExists: false,
      tasksDirs: [],
    });

    findButton(fixture.nativeElement, 'Crear project.md').click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      'No hay carpeta',
    );
    expect(fixture.nativeElement.textContent).toContain('Se creará');
    expect(fixture.nativeElement.textContent).toContain('automáticamente');
  });
});
