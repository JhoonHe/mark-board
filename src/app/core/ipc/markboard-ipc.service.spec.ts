import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkboardIpcService } from './markboard-ipc.service';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import type {
  WatcherErrorPayload,
  WorkspaceChangedPayload,
} from '../models/markboard.models';

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);
const openMock = vi.mocked(open);
const writeTextMock = vi.mocked(writeText);

describe('MarkboardIpcService', () => {
  let service: MarkboardIpcService;

  beforeEach(() => {
    service = new MarkboardIpcService();
    invokeMock.mockReset();
    listenMock.mockReset();
    openMock.mockReset();
    writeTextMock.mockReset();
  });

  describe('comandos IPC', () => {
    it('getAppConfig invoca get_app_config', async () => {
      const config = { rootDir: null, uiPrefs: { selectedProjectId: null, theme: 'system' } };
      invokeMock.mockResolvedValue(config);
      await expect(service.getAppConfig()).resolves.toEqual(config);
      expect(invokeMock).toHaveBeenCalledWith('get_app_config');
    });

    it('setRootDir invoca set_root_dir con { path }', async () => {
      invokeMock.mockResolvedValue({});
      await service.setRootDir('C:\\MisProyectos');
      expect(invokeMock).toHaveBeenCalledWith('set_root_dir', { path: 'C:\\MisProyectos' });
    });

    it('updateUiPrefs invoca update_ui_prefs con { prefs }', async () => {
      const prefs = { selectedProjectId: 'p1', theme: 'dark' as const };
      invokeMock.mockResolvedValue({});
      await service.updateUiPrefs(prefs);
      expect(invokeMock).toHaveBeenCalledWith('update_ui_prefs', { prefs });
    });

    it('scanWorkspace invoca scan_workspace', async () => {
      invokeMock.mockResolvedValue([]);
      await expect(service.scanWorkspace()).resolves.toEqual([]);
      expect(invokeMock).toHaveBeenCalledWith('scan_workspace');
    });

    it('listProjects invoca list_projects', async () => {
      invokeMock.mockResolvedValue([]);
      await expect(service.listProjects()).resolves.toEqual([]);
      expect(invokeMock).toHaveBeenCalledWith('list_projects');
    });

    it('getProjectTasks invoca get_project_tasks con { projectId }', async () => {
      invokeMock.mockResolvedValue({});
      await service.getProjectTasks('p1');
      expect(invokeMock).toHaveBeenCalledWith('get_project_tasks', { projectId: 'p1' });
    });

    it('createTask invoca create_task con { input }', async () => {
      const input = { projectId: 'p1', titulo: 'Nueva tarea' };
      invokeMock.mockResolvedValue({});
      await service.createTask(input);
      expect(invokeMock).toHaveBeenCalledWith('create_task', { input });
    });

    it('updateTaskStatus invoca update_task_status con { input }', async () => {
      const input = {
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'abc',
        estado: 'en_curso' as const,
      };
      invokeMock.mockResolvedValue({});
      await service.updateTaskStatus(input);
      expect(invokeMock).toHaveBeenCalledWith('update_task_status', { input });
    });

    it('updateTask invoca update_task con { input }', async () => {
      const input = { projectId: 'p1', taskId: 'T-001', expectedHash: 'abc', titulo: 'Otro' };
      invokeMock.mockResolvedValue({});
      await service.updateTask(input);
      expect(invokeMock).toHaveBeenCalledWith('update_task', { input });
    });

    it('addTaskComment invoca add_task_comment con { input }', async () => {
      const input = {
        projectId: 'p1',
        taskId: 'T-001',
        expectedHash: 'abc',
        texto: 'hola',
        timestamp: '2026-12-29 14:30',
      };
      invokeMock.mockResolvedValue({});
      await service.addTaskComment(input);
      expect(invokeMock).toHaveBeenCalledWith('add_task_comment', { input });
    });

    it('removeTaskComment invoca remove_task_comment con { input }', async () => {
      const input = { projectId: 'p1', taskId: 'T-001', expectedHash: 'abc', index: 1 };
      invokeMock.mockResolvedValue({});
      await service.removeTaskComment(input);
      expect(invokeMock).toHaveBeenCalledWith('remove_task_comment', { input });
    });

    it('readTaskRaw invoca read_task_raw con { projectId, ruta }', async () => {
      invokeMock.mockResolvedValue('---\nid: T-001\n---\n');
      await service.readTaskRaw('p1', 'tasks/T-001-x.md');
      expect(invokeMock).toHaveBeenCalledWith('read_task_raw', {
        projectId: 'p1',
        ruta: 'tasks/T-001-x.md',
      });
    });

    it('listTemplates invoca list_templates', async () => {
      invokeMock.mockResolvedValue([]);
      await expect(service.listTemplates()).resolves.toEqual([]);
      expect(invokeMock).toHaveBeenCalledWith('list_templates');
    });

    it('renderPrompt invoca render_prompt con { input }', async () => {
      const input = {
        projectId: 'p1',
        taskId: 'T-001',
        templateId: 'arquitecto',
        values: { contexto: 'hola' },
      };
      invokeMock.mockResolvedValue('Prompt generado');
      await expect(service.renderPrompt(input)).resolves.toBe('Prompt generado');
      expect(invokeMock).toHaveBeenCalledWith('render_prompt', { input });
    });

    it('inspectProjectDir invoca inspect_project_dir con { path }', async () => {
      const info = { dirName: 'p', projectMdExists: false, tasksDirExists: false };
      invokeMock.mockResolvedValue(info);
      await expect(service.inspectProjectDir('C:\\MisProyectos\\p')).resolves.toEqual(info);
      expect(invokeMock).toHaveBeenCalledWith('inspect_project_dir', {
        path: 'C:\\MisProyectos\\p',
      });
    });

    it('createProjectMd invoca create_project_md con { input }', async () => {
      const input = {
        dirPath: 'C:\\MisProyectos\\p',
        nombre: 'Proyecto',
        descripcion: null,
        creado: '2026-12-29',
        createTasksDir: true,
        overwrite: false,
      };
      invokeMock.mockResolvedValue({});
      await service.createProjectMd(input);
      expect(invokeMock).toHaveBeenCalledWith('create_project_md', { input });
    });
  });

  describe('pickRootDirectory', () => {
    it('devuelve la ruta seleccionada', async () => {
      openMock.mockResolvedValue('C:\\MisProyectos');
      await expect(service.pickRootDirectory()).resolves.toBe('C:\\MisProyectos');
      expect(openMock).toHaveBeenCalledWith({ directory: true, multiple: false });
    });

    it('devuelve null al cancelar', async () => {
      openMock.mockResolvedValue(null);
      await expect(service.pickRootDirectory()).resolves.toBeNull();
    });
  });

  describe('copyToClipboard', () => {
    it('delega en writeText del plugin de portapapeles', async () => {
      writeTextMock.mockResolvedValue(undefined);
      await expect(service.copyToClipboard('hola mundo')).resolves.toBeUndefined();
      expect(writeTextMock).toHaveBeenCalledWith('hola mundo');
    });
  });

  describe('suscripción a eventos del watcher', () => {
    it('onWorkspaceChanged escucha markboard://workspace-changed, reenvía el payload y devuelve unlisten', async () => {
      const unlisten = vi.fn();
      listenMock.mockResolvedValue(unlisten);
      const handler = vi.fn<(payload: WorkspaceChangedPayload) => void>();

      await expect(service.onWorkspaceChanged(handler)).resolves.toBe(unlisten);
      expect(listenMock).toHaveBeenCalledWith(
        'markboard://workspace-changed',
        expect.any(Function),
      );

      const payload: WorkspaceChangedPayload = {
        kind: 'incremental',
        affectedProjects: ['p1'],
      };
      const eventCallback = listenMock.mock.calls[0]?.[1] as (event: {
        payload: WorkspaceChangedPayload;
      }) => void;
      eventCallback({ payload });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(payload);
      expect(handler.mock.calls[0]?.[0]).toBe(payload);
    });

    it('onWatcherError escucha markboard://watcher-error y reenvía { message }', async () => {
      const unlisten = vi.fn();
      listenMock.mockResolvedValue(unlisten);
      const handler = vi.fn<(payload: WatcherErrorPayload) => void>();

      await expect(service.onWatcherError(handler)).resolves.toBe(unlisten);
      expect(listenMock).toHaveBeenCalledWith(
        'markboard://watcher-error',
        expect.any(Function),
      );

      const payload: WatcherErrorPayload = { message: 'fallo del watcher' };
      const eventCallback = listenMock.mock.calls[0]?.[1] as (event: {
        payload: WatcherErrorPayload;
      }) => void;
      eventCallback({ payload });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(payload);
      expect(handler.mock.calls[0]?.[0]).toBe(payload);
    });
  });

  describe('normalizeAppError', () => {
    it('normaliza un rechazo con forma { code, message, details }', () => {
      const appError = service.normalizeAppError({
        code: 'CONFLICT',
        message: 'modificado externamente',
        details: { path: 'x.md', expectedHash: 'a', currentHash: 'b' },
      });
      expect(appError).toEqual({
        code: 'CONFLICT',
        message: 'modificado externamente',
        details: { path: 'x.md', expectedHash: 'a', currentHash: 'b' },
      });
    });

    it('convierte un string en IO_ERROR', () => {
      expect(service.normalizeAppError('boom')).toEqual({
        code: 'IO_ERROR',
        message: 'boom',
        details: null,
      });
    });

    it('convierte un Error en IO_ERROR', () => {
      expect(service.normalizeAppError(new Error('fallo'))).toEqual({
        code: 'IO_ERROR',
        message: 'fallo',
        details: null,
      });
    });

    it('mapea un código desconocido a IO_ERROR conservando el mensaje', () => {
      const appError = service.normalizeAppError({ code: 'RARO', message: 'algo' });
      expect(appError.code).toBe('IO_ERROR');
      expect(appError.message).toBe('algo');
    });
  });

  describe('normalización en errores de invoke', () => {
    it('rechaza con un AppError normalizado', async () => {
      invokeMock.mockRejectedValue({
        code: 'INVALID_FRONTMATTER',
        message: 'yaml roto',
        details: { path: 'tasks/x.md', reason: 'sin cierre' },
      });

      await expect(service.getProjectTasks('p1')).rejects.toMatchObject({
        code: 'INVALID_FRONTMATTER',
        message: 'yaml roto',
        details: { path: 'tasks/x.md', reason: 'sin cierre' },
      });
    });
  });
});
