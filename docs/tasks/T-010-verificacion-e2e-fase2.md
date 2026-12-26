---
id: T-010
titulo: Verificación integral y criterios de aceptación de Fase 2
estado: pendiente
prioridad: media
creada: 2026-12-25
fase: 2
---
## Objetivo
Validar de extremo a extremo el criterio de aceptación de Fase 2 (`SPEC-gestor.md` §6): al mover una tarjeta en el tablero, cambia únicamente la línea `estado` del archivo `.md`, preservando intactos cuerpo, campos desconocidos, orden, comentarios inline, BOM y CRLF/LF.

## Archivos que puede tocar
- `src/app/app.component.spec.ts` (pruebas de flujo integrado con IPC simulado)
- `docs/verificacion-fase2.md` (evidencia breve de resultados; no modificar archivos de `docs/tasks/` ni `SPEC-gestor.md`)

## Requisitos técnicos
- Crear pruebas en `app.component.spec.ts` que verifiquen el flujo completo de UI (elegir carpeta → listar proyectos → seleccionar → arrastrar tarjeta → abrir modal editar → ver conflicto → ver archivo raw).
- Ejecutar verificación real con `npm run tauri dev` sobre una carpeta temporal de prueba que contenga:
  - Un proyecto con `project.md` (con y sin frontmatter).
  - Tarea A con LF, comentario inline en `estado` y campo desconocido `fase: 2`.
  - Tarea B con CRLF + BOM UTF-8.
  - Tarea C con frontmatter inválido (`estado: bloqueada`).
  - Tareas D y E con el mismo `id: T-099`.
- Comprobar manualmente y registrar en `docs/verificacion-fase2.md`:
  1. Arrastrar Tarea A de `pendiente` a `en_curso`: `git diff --no-index` (o comparación byte a byte) confirma que solo cambió el valor de la línea `estado`, preservando comentario inline, `fase: 2`, cuerpo y LF.
  2. Arrastrar Tarea B a `hecha`: conserva BOM UTF-8 y CRLF byte a byte.
  3. Crear una tarea nueva: genera `T-NNN-slug.md` en LF sin BOM y aparece en la columna correcta.
  4. Modificar externamente una tarea abierta y pulsar **Guardar**: aparece `CONFLICT`, no se sobrescribe y **Recargar desde disco** recupera el contenido externo.
  5. Tareas C, D y E aparecen en el panel de errores sin borrarse ni modificarse y se pueden leer en el visor raw.
- Corregir únicamente bugs menores detectados dentro de `src/app/` si hicieran fallar el criterio de aceptación (en caso de afectar contratos Rust/IPC, escalar antes).

## Verificación
- `cargo test` (en `src-tauri/`), `npm test` y `npm run build` pasan todos en verde.
- `docs/verificacion-fase2.md` documenta los 5 checks anteriores como aprobados con evidencia concreta.
