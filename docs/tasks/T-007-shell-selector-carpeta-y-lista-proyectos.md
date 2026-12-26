---
id: T-007
titulo: Shell principal, selector de carpeta raíz y lista de proyectos
estado: pendiente
prioridad: media
creada: 2026-12-25
fase: 2
---
## Objetivo
Implementar el layout principal de MarkBoard (header + sidebar + área principal), la selección/reescaneo de carpeta raíz con estado vacío inicial, y el componente de lista de proyectos con conteo de tareas por estado y badge de errores.

## Archivos que puede tocar
- `src/app/app.component.ts`
- `src/app/features/projects/project-list.component.ts`
- `src/app/features/projects/project-list.component.spec.ts`

## Requisitos técnicos
- Componentes standalone, `ChangeDetectionStrategy.OnPush`, control flow nativo (`@if`, `@for` con `track`), estilos con Tailwind CSS v4.
- `app.component.ts`:
  - Llama `store.init()` al arrancar.
  - Header compacto con nombre **MarkBoard**, ruta raíz truncada, botón **Elegir carpeta** (usa `ipc.pickRootDirectory()` + `store.selectRootDir(path)`), y botón **Reescanear** (`store.rescan()`).
  - Banner no bloqueante para errores globales (`store.error()`) con botón de cerrar.
  - Estado vacío claro cuando `rootDir === null` o no hay proyectos detectados (explicando que cada subcarpeta con `project.md` es un proyecto).
  - Espacio principal reservado para el tablero Kanban (`T-008`).
- `project-list.component.ts`:
  - Lista los proyectos de `projects` mostrando `nombre`, conteo total y mini-conteos por estado (`pendiente`, `en_curso`, `en_revision`, `hecha`).
  - Indicador visual destacado cuando `errorCount > 0` o `projectFileError !== null` (tooltip/texto con el motivo).
  - Resalta el proyecto activo y emite/llama `store.selectProject(project.id)`.
- Test unitario Vitest para `ProjectListComponent` verificando renderizado de proyectos, badge de error y selección.

## Verificación
- `npm test` aprueba `project-list.component.spec.ts` y los tests existentes.
- `npm run build` compila limpio sin warnings de template ni tipos.
