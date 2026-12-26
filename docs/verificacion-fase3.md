# Verificación integral de Fase 3 — MarkBoard

- **Tarea**: `T-014-verificacion-fase3.md`
- **Fecha**: 2026-12-26
- **Criterio de aceptación** (`SPEC-gestor.md` §6): un prompt de cada agente se genera **sin variables sin rellenar**, con las variables automáticas resueltas desde el índice en memoria y sustitución en una sola pasada.

## Resultado global

| Suite | Comando | Resultado |
|---|---|---|
| Backend Rust (unit) | `cargo test --lib` (en `src-tauri/`) | ✅ 100 tests, 0 fallos |
| Backend Rust (integración prompts) | `cargo test --test prompts` | ✅ 8 tests, 0 fallos |
| Backend Rust (integración reglas núcleo) | `cargo test --test core_rules` | ✅ 8 tests, 0 fallos |
| Frontend (Vitest) | `npm test` | ✅ 73 tests en 8 archivos, 0 fallos |
| Build Angular | `npm run build` | ✅ bundle generado sin errores |

> **Entorno**: el binario `src-tauri/src/main.rs` está bloqueado por Windows Application Control, por lo que no se pudo levantar `npm run tauri dev`. La verificación real se hizo con las suites anteriores: el backend opera sobre carpetas temporales reales (`tempfile::tempdir()`) y el frontend renderiza `AppComponent` + stores reales con `MarkboardIpcService` simulado.

Los 6 checks de aceptación quedan **aprobados** con la evidencia descrita a continuación.

---

## Fixture de verificación

- **Backend (carpetas temporales reales por test)**:
  - `_plantillas/arquitecto.md` y `_plantillas/ejecutor.md` con variables `proyecto`, `id`, `titulo`, `ruta`, `contexto`/`restricciones`.
  - Proyecto con `project.md` (con `nombre`) y tarea `T-001` con frontmatter válido.
  - Las variantes de formato (LF/CRLF y BOM UTF-8) están cubiertas en `core_rules` y en los tests de `scanner`/`prompts`.
- **Frontend integrado (`app.component.spec.ts`)**:
  - Proyecto `p1` / `nombre: Generador de Videos`.
  - Tarea `T-001` / `titulo: Pipeline de render` / `ruta: tasks/T-001-pipeline-de-render.md` (con `/`).
  - Plantillas `arquitecto` y `ejecutor` con el mismo contrato que devuelve `list_templates`.

---

## Checks de aceptación

### Check 1 — `list_templates` muestra las 2 plantillas con variables en orden de primera aparición y sin duplicados

**Esperado**: dos plantillas (`arquitecto`, `ejecutor`), variables detectadas en orden de aparición y sin duplicados; las reservadas no se piden en el formulario.

**Evidencia (backend)**:

- `templates::tests::scan_templates_reads_md_sorted_and_ignores_non_md` — orden por `id`, `file_name` y variables detectadas.
- `templates::tests::find_variables_detects_in_first_appearance_order_and_dedupes` — `{{nombre}} y {{id}} y {{nombre}} otra vez` → `["nombre", "id"]`.
- `prompts::list_templates_reads_plantillas_from_root` — lee `_plantillas/*.md` y devuelve `arquitecto`/`ejecutor` con sus variables.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«abre Generar prompt, elige plantilla, rellena variables, ve la vista previa y copia (Fase 3)»*: el selector de plantilla contiene `arquitecto` y `ejecutor`; el formulario no muestra inputs para `proyecto`, `id`, `titulo` ni `ruta`.
- `prompt-modal.component.spec.ts` → *«carga plantillas, selecciona la primera tarea y muestra solo variables manuales»*: `manualVariables()` conserva el orden y excluye las reservadas.

✅ **Aprobado**.

### Check 2 — Prompt de `arquitecto`: variables automáticas resueltas y `{{ruta}}` con `/` en Windows

**Esperado**: `{{proyecto}}`, `{{id}}`, `{{titulo}}` y `{{ruta}}` se resuelven desde el índice; `{{ruta}}` usa `/` (ej. `tasks/T-001-pipeline-de-render.md`) incluso en Windows (Regla 8).

**Evidencia (backend)**:

- `templates::tests::render_resolves_automatic_variables` → `Generador/T-001/Demo/tasks/T-001-demo.md`.
- `prompts::render_prompt_resolves_automatic_vars_from_index` → `P:Generador|I:T-001|T:Demo|R:tasks/T-001-demo.md` y `assert!(!out.contains('\\'))`.

**Evidencia (frontend)**:

- `app.component.spec.ts` → flujo integrado: la vista previa muestra `Generador de Videos`, `T-001`, `Pipeline de render` y `tasks/T-001-pipeline-de-render.md`; no contiene `\` ni `{{`.

✅ **Aprobado**.

### Check 3 — Copiar deshabilitado con variables manuales vacías; luego copia el prompt final sin `{{...}}` residual

**Esperado**: el botón **Copiar** permanece deshabilitado mientras `{{restricciones}}` (o `{{contexto}}`) esté vacía; al rellenarla, el portapapeles recibe el prompt final sin variables pendientes.

**Evidencia (frontend)**:

- `app.component.spec.ts` → flujo integrado: con `arquitecto` y con `ejecutor` recién elegido, `findButton(..., 'Copiar').disabled === true`; tras escribir `restricciones = 'solo src/app'` y esperar el debounce, `render_prompt` se invoca con `{ proyecto: 'p1', taskId: 'T-001', templateId: 'ejecutor', values: { restricciones: 'solo src/app' } }`; la vista previa no contiene `{{`; al pulsar **Copiar**, `copyToClipboard` recibe exactamente ese texto y aparece `Copiado`.
- `prompts.store.spec.ts` → `canCopy` es falso con variable vacía o solo espacios y verdadero al rellenarla.
- `prompt-modal.component.spec.ts` → *«deshabilita Copiar con variables vacías y copia el prompt renderizado al rellenarlas»*.

**Evidencia (backend)**:

- `templates::tests::render_empty_custom_var_is_invalid_input` y `prompts::render_prompt_missing_custom_var_is_invalid_input` — el backend rechaza valores vacíos (`INVALID_INPUT`), evitando prompts incompletos aunque se llame fuera de la UI.

✅ **Aprobado**.

### Check 4 — Un valor de usuario con `{{otra}}` no se re-expande (una sola pasada)

**Esperado**: si el valor de una variable manual contiene llaves, se inserta literal y no se sustituye recursivamente.

**Evidencia (backend)**:

- `templates::tests::render_is_non_recursive` — `{{a}}` con valor `{{b}}` devuelve `{{b}}`.
- `prompts::render_prompt_resolves_custom_vars_non_recursively` — `contexto = "lee {{ruta}} otra vez"` devuelve exactamente `lee {{ruta}} otra vez`.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«no re-expande un valor de usuario que contiene {{otra}} (sustitución en una sola pasada)»*: con `contexto = 'lee {{ruta}} y {{otra}} sin expandir'`, la vista previa y el portapapeles conservan el literal `lee {{ruta}} y {{otra}} sin expandir`; no se sustituye por `tasks/T-001-pipeline-de-render.md`.

✅ **Aprobado**.

### Check 5 — Plantilla con variable no válida la deja literal sin error y no la pide en el formulario

**Esperado**: `{{Nombre}}`, `{{dos palabras}}` y `{{}}` no son variables; se copian literales y no aparecen como campos manuales.

**Evidencia (backend)**:

- `templates::tests::find_variables_ignores_invalid_braces` — `{{}} {{Nombre}} {{dos palabras}} {uno} {{sin_cierre` → lista vacía.
- `templates::tests::render_invalid_braces_are_literal` — el render devuelve el texto idéntico sin error.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«deja literales las variables no válidas y no las pide en el formulario»*: la plantilla `{{proyecto}} | {{}} | {{Nombre}} | {{dos palabras}} | {{contexto}}` muestra un único input (`contexto`), ningún input para `Nombre` ni `dos palabras`, sin alerta `INVALID_INPUT`, y la vista previa es `Generador de Videos | {{}} | {{Nombre}} | {{dos palabras}} | ok`.

✅ **Aprobado**.

### Check 6 — Render sobre proyecto/tarea inexistentes devuelve `NOT_FOUND` y no rompe la UI

**Esperado**: error `NOT_FOUND` con mensaje claro; la UI lo muestra inline sin cerrar el modal ni inutilizar el tablero.

**Evidencia (backend)**:

- `prompts::render_prompt_not_found_for_missing_project_or_task` — proyecto inexistente → `NOT_FOUND` con `details.target = "project"`; tarea inexistente → `NOT_FOUND` con `details.target = "task"`.
- `prompts::render_prompt_not_found_for_invalid_or_missing_template` y `render_prompt_not_found_workspace_when_no_root` — mismo código para plantilla inválida/inexistente y workspace sin raíz.

**Evidencia (frontend)**:

- `app.component.spec.ts` → *«muestra NOT_FOUND al renderizar una tarea inexistente sin romper la UI»*: al rechazar `render_prompt` con `{ code: 'NOT_FOUND', message: 'recurso no encontrado: task', details: { target: 'task' } }`, el modal muestra `NOT_FOUND` y `recurso no encontrado: task`, el diálogo permanece abierto, se puede cerrar y el tablero sigue mostrando `T-001` / `Tarea de ejemplo`.

✅ **Aprobado**.

---

## Cómo reproducir la verificación automatizada

Desde la raíz del repositorio:

```powershell
npm test
npm run build
cd src-tauri
cargo test --lib
cargo test --test prompts
cargo test --test core_rules
```

> Ejecutar los comandos de `cargo` de forma secuencial: lanzarlos en paralelo sobre el mismo `target` puede provocar `LNK1318` por contención del PDB en Windows.

## Archivos creados/modificados en esta tarea

- `src/app/app.component.spec.ts` — ampliado con el flujo integrado de Fase 3 (plantillas, variables manuales, vista previa, copia, una sola pasada, llaves inválidas y `NOT_FOUND`) sobre `AppComponent`, `PromptsStore` y `WorkspaceStore` reales con `MarkboardIpcService` simulado.
- `docs/verificacion-fase3.md` — nuevo: este documento de evidencia.

> No se modificó ningún archivo Rust, ni `src/app/` de producción, ni `docs/tasks/` ni `SPEC-gestor.md`.
