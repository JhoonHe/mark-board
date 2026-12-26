---
id: T-014
titulo: Verificación integral y criterios de aceptación de Fase 3
estado: pendiente
prioridad: media
creada: 2026-12-25
fase: 3
---
## Objetivo
Validar de extremo a extremo el criterio de aceptación de Fase 3 (`SPEC-gestor.md` §6): un prompt de cada agente se genera **sin variables sin rellenar**, con las variables automáticas resueltas desde el índice en memoria y sustitución en una sola pasada.

## Archivos que puede tocar
- `src/app/app.component.spec.ts` (prueba de flujo integrado con IPC simulado)
- `docs/verificacion-fase3.md` (nuevo; evidencia breve de resultados)

## Requisitos técnicos
- Crear en `app.component.spec.ts` una prueba de flujo de UI (abrir "Generar prompt" → elegir plantilla → rellenar variables manuales → ver vista previa → copiar) con `MarkboardIpcService` simulado.
- Ejecutar verificación real con `npm run tauri dev` sobre una carpeta temporal con:
  - `_plantillas/arquitecto.md` (variables `proyecto`, `id`, `titulo`, `ruta`, `contexto`).
  - `_plantillas/ejecutor.md` (variables `proyecto`, `id`, `titulo`, `ruta`, `restricciones`).
  - Un proyecto con `project.md` (con `nombre`) y al menos una tarea `T-001` (incluir una variante con CRLF y otra con BOM UTF-8 en proyectos distintos o tareas distintas).
- Comprobar manualmente y registrar en `docs/verificacion-fase3.md`:
  1. `list_templates` muestra las 2 plantillas con sus variables en orden de primera aparición y sin duplicados.
  2. Generar el prompt de `arquitecto`: `{{proyecto}}`, `{{id}}`, `{{titulo}}` y `{{ruta}}` se resuelven correctamente; `{{ruta}}` usa `/` (ej. `tasks/T-001-...md`) incluso en Windows (Regla 8).
  3. El botón **copiar** permanece deshabilitado mientras `{{contexto}}` (o `{{restricciones}}`) esté vacía; tras rellenarla, el portapapeles contiene el prompt final sin ningún `{{...}}` residual.
  4. Un valor de usuario que contenga `{{otra}}` **no** se re-expande (sustitución en una sola pasada).
  5. Una plantilla con variable no válida (`{{Nombre}}`, `{{dos palabras}}`, `{{}}`) la deja literal sin error y no la pide en el formulario.
  6. Render sobre proyecto/tarea inexistentes devuelve `NOT_FOUND` con mensaje claro y no rompe la UI.
- Corregir únicamente bugs menores detectados en `src/app/` si hicieran fallar el criterio de aceptación (si afecta contratos Rust/IPC o esquema, escalar al arquitecto antes).

## Verificación
- `cargo test` (en `src-tauri/`), `npm test` y `npm run build` pasan todos en verde.
- `docs/verificacion-fase3.md` documenta los 6 checks anteriores como aprobados con evidencia concreta.
