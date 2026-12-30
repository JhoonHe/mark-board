# Formato de archivos y plantillas — MarkBoard

Especificación normativa de codificación, saltos de línea, hash, estructura de carpetas, frontmatter YAML y plantillas `{{nombre}}`.

---

## 1. Codificación, BOM UTF-8, CRLF/LF y hash (Regla 10)

### 1.1 Detección y preservación

- **Codificación**: UTF-8 estricto (archivos con bytes UTF-8 inválidos se reportan como `INVALID_FRONTMATTER` o `IO_ERROR`; nunca se sobrescriben).
- **BOM UTF-8**: si los primeros 3 bytes son `0xEF 0xBB 0xBF`, se marca `hasBom = true`. Al editar el archivo, **se conserva exactamente** la presencia o ausencia del BOM.
- **Salto de línea dominante (`eol`)**:
  - Se inspecciona la primera terminación de línea del archivo (tras el BOM opcional).
  - Si es `\r\n` → `eol = "crlf"`.
  - Si es `\n` (o el archivo tiene una sola línea) → `eol = "lf"`.
  - Al editar, **cada línea existente no modificada conserva su terminación original byte a byte**. Las líneas nuevas (campo insertado o `body` editado) usan el `eol` dominante del archivo.
- **Archivos nuevos** (creados por MarkBoard): siempre UTF-8 **sin BOM** y saltos de línea **LF** (`\n`).

### 1.2 Cálculo del hash

- Algoritmo: **SHA-256** en hexadecimal en minúsculas (64 caracteres).
- Entrada: **los bytes crudos exactos del archivo en disco**, incluyendo el BOM UTF-8 (si existe) y los bytes `\r\n` o `\n` originales.
- Un cambio de LF a CRLF o añadir/quitar un BOM **sí** cambia el hash.

### 1.3 Gramática de separación del frontmatter

Tras omitir el BOM opcional en memoria (sin descartarlo al escribir):

1. La **línea 1** debe ser exactamente `---` seguido únicamente de espacios/tabs opcionales y fin de línea (`\r\n` o `\n`).
2. Debe existir una **línea de cierre** posterior que sea exactamente `---` seguido únicamente de espacios/tabs opcionales y fin de línea (o EOF).
3. El texto entre la línea 1 y la línea de cierre es el bloque YAML.
4. Todo lo que sigue a la línea de cierre (incluyendo posibles líneas en blanco iniciales) es el `body` exacto.
5. Si en una tarea (`tasks/*.md`) falta la apertura, falta el cierre o el YAML no parsea → error `INVALID_FRONTMATTER` (Regla 5). Un archivo con `---\n---` (frontmatter vacío) también falla en tareas porque faltan los campos obligatorios.

---

## 2. Estructura del workspace gestionado (`MisProyectos/`)

```text
MisProyectos/
├── _plantillas/                 # Plantillas de prompts (Fase 3)
│   ├── arquitecto.md
│   └── ejecutor.md
└── <dirName>/                   # Cada subcarpeta con project.md es un proyecto
    ├── project.md               # Marcador y metadatos opcionales del proyecto
    ├── AGENTS.md                # Opcional (uso de agentes)
    ├── docs/                    # Opcional (documentación del proyecto)
    └── tasks/                   # Única carpeta escaneada para tareas del proyecto
        └── T-001-titulo-corto.md
```

- **Reglas de escaneo**:
  - Solo se consideran subcarpetas directas de `rootDir` (se excluye `_plantillas` y carpetas que empiezan por `.`).
  - Una subcarpeta es un proyecto **solo si** contiene `<dirName>/project.md`.
  - Si `<dirName>/tasks/` no existe todavía, el escaneo la crea vacía y el proyecto se lista con 0 tareas.
  - Se leen únicamente archivos `.md` directamente dentro de `<dirName>/tasks/` (no recursivo en MVP).
  - **Migración automática desde `docs/tasks/`**: al escanear un proyecto, los `.md` de `<dirName>/docs/tasks/` que tengan forma de tarea se mueven a `<dirName>/tasks/` adaptando los campos legados `title` → `titulo`, `status` → `estado` (`todo`→`pendiente`, `doing`/`in_progress`→`en_curso`, `review`/`in_review`→`en_revision`, `done`→`hecha`) y `priority` → `prioridad` (`high`→`alta`, `medium`→`media`, `low`→`baja`). Se preservan campos desconocidos, comentarios inline, EOL, BOM y cuerpo, y se re-valida con `serde-saphyr` antes de mover. Los archivos que no son tareas (README, sin frontmatter) se dejan intactos y no se sobrescriben tareas existentes con el mismo nombre.
- **Nota**: en el repositorio del propio MarkBoard, `docs/tasks/` se usa para el desarrollo interno de MarkBoard y **no** es la carpeta `tasks/` de los proyectos gestionados.

---

## 3. Esquema de `project.md`

El frontmatter de `project.md` es **opcional**:

| Campo | Tipo | Requerido | Fallback / validación |
|---|---|---|---|
| `nombre` | string (1 línea) | No | Si falta o está vacío, usa `dirName`. |
| `descripcion` | string | No | `null` si falta. |
| `creado` | string (`YYYY-MM-DD`) | No | Ignorado si falta; si existe debe ser fecha válida `YYYY-MM-DD`. |

- Campos desconocidos se permiten y se ignoran.
- Si `project.md` **no** empieza con `---`, es válido y usa `nombre = dirName` y `descripcion = null`.
- Si `project.md` **sí** empieza con `---` pero el cierre falta o el YAML es inválido, el proyecto sigue apareciendo con `nombre = dirName` y `projectFileError` con el motivo (nunca se borra ni corrige).

Ejemplo:

```md
---
nombre: Generador de Videos
descripcion: Pipeline local para videos verticales
creado: 2026-12-25
---
Notas libres del proyecto.
```

---

## 4. Esquema del frontmatter de tareas (`tasks/*.md`)

### 4.1 Campos normativos

| Campo | Tipo | Obligatorio al leer | Escrito al crear | Reglas y valores permitidos |
|---|---|---|---|---|
| `id` | string (escalar 1 línea) | Sí | Sí (`T-NNN`) | No vacío tras trim. Único dentro del proyecto; independiente del nombre de archivo (Regla 6). |
| `titulo` | string (escalar 1 línea) | Sí | Sí | No vacío tras trim. No admite `\r` ni `\n`. No renombra el archivo al editarse. |
| `estado` | enum string | Sí | Sí (`pendiente`) | Exactamente uno de: `pendiente`, `en_curso`, `en_revision`, `hecha`. |
| `prioridad` | enum string | No (default `media`) | Sí (`media`) | Exactamente uno de: `baja`, `media`, `alta`. Si falta en un archivo externo se interpreta como `media` sin reescribir el archivo; si está presente con otro valor → `INVALID_FRONTMATTER`. |
| `creada` | string fecha ISO | No | Sí (`YYYY-MM-DD`) | Si está presente debe cumplir `YYYY-MM-DD` (fecha calendario válida). |

### 4.2 Campos extra, claves duplicadas y colisión de ID

- **Campos desconocidos**: permitidos al leer y preservados intactos byte a byte al editar (Regla 7).
- **Claves YAML duplicadas**: rechazadas por `serde-saphyr` → `INVALID_FRONTMATTER`.
- **Colisión de `id`**: si dos o más archivos válidos dentro de `<proyecto>/tasks/` declaran el mismo `id`, **todos** los archivos involucrados se reportan en `errors` con `code: "DUPLICATE_TASK_ID"` y `duplicateId`. Ninguno se edita ni elimina hasta que el usuario lo resuelva externamente.
- **Orden en tablero Kanban**: no existe campo `orden`; las tarjetas dentro de cada columna se ordenan por `prioridad` (`alta` > `media` > `baja`) y luego por `id` ascendente (orden natural numérico si sigue patrón `T-NNN`, lexicográfico en caso contrario).

### 4.3 Ejemplos de tareas

Válida (con comentario inline y campo desconocido):

```md
---
id: T-001
titulo: "Fix #123: preservar comentarios" # nota de contexto
estado: pendiente # mover al empezar
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Descripción de ejemplo.

## Archivos que puede tocar
- `src-tauri/src/surgical_edit.rs`

## Verificación
- `cargo test`
```

Inválida (espera `INVALID_FRONTMATTER`):

- Falta `---` de cierre.
- `estado: bloqueada` (fuera del enum).
- Falta `id` o `titulo`.
- Clave `estado:` repetida dos veces.
- `prioridad: urgente` (presente pero fuera del enum).

### 4.4 Generación de ID, nombre de archivo y cuerpo al crear

- **Siguiente `id`**: buscar el mayor entero `N` entre los `id` existentes con formato `T-<dígitos>` dentro del proyecto (incluyendo `duplicateId` detectados); asignar `T-{:03}` (ej. `T-001`, `T-010`, `T-1000`). Si no hay tareas, `T-001`.
- **Nombre de archivo**: `<id>-<slug>.md`
  - `<slug>`: pasar `titulo` a minúsculas, transliterar vocales/ñ básicas a ASCII (`á→a`, `é→e`, `í→i`, `ó→o`, `ú→u`, `ü→u`, `ñ→n`), reemplazar secuencias fuera de `[a-z0-9]` por `-`, recortar `-` extremos y truncar a **40 caracteres** (si queda vacío, usar `tarea`).
  - Si `<id>-<slug>.md` ya existe, probar `<id>-<slug>-2.md`, `-3.md`, etc.
- **Plantilla de cuerpo por defecto** (cuando `body` no se envía o está vacío):

```md
## Objetivo

## Archivos que puede tocar

## Verificación
```

---

## 5. Plantillas de prompts (`_plantillas/*.md`) y variables `{{nombre}}`

*(Implementación en Fase 3; contrato fijado desde ahora para mantener coherencia.)*

### 5.1 Reglas de sintaxis

- Ubicación: `<rootDir>/_plantillas/*.md`.
- Identificador de plantilla: nombre de archivo sin `.md` (ej. `arquitecto`, `ejecutor`).
- Sin lógica, sin condicionales, sin bucles ni filtros.
- Sintaxis exacta de variable: `{{nombre}}`, donde `nombre` cumple `^[a-z0-9_]+$` (minúsculas ASCII, dígitos y guión bajo, **sin espacios internos**, sensible a mayúsculas/minúsculas).
- Cualquier texto con llaves que no cumpla ese patrón se deja literal sin error.

### 5.2 Variables automáticas reservadas

| Variable | Origen | Formato |
|---|---|---|
| `{{proyecto}}` | `ProjectSummary.nombre` | String (del `project.md` o `dirName`). |
| `{{id}}` | `TaskItem.id` | String (ej. `T-001`). |
| `{{titulo}}` | `TaskItem.titulo` | String. |
| `{{ruta}}` | Índice en memoria actualizado (Regla 8) | Ruta relativa al proyecto, **siempre con `/`** (ej. `tasks/T-001-titulo-corto.md`). Nunca se persiste en el `.md`. |

### 5.3 Variables personalizadas y resolución

- Toda variable `{{nombre}}` que no esté en la tabla anterior se pide al usuario en el formulario de Fase 3, en el **orden de primera aparición** y **sin duplicados**.
- No se permite copiar el prompt mientras haya alguna variable requerida vacía (criterio de aceptación de Fase 3).
- Sustitución en **una sola pasada** (no recursiva): si el valor introducido por el usuario contiene `{{otra}}`, **no** se vuelve a expandir.
- Las plantillas deben preferir referencias a archivos (``Lee `{{ruta}}` ``) antes que pegar contenido completo.

### 5.4 Ejemplos de plantillas

`_plantillas/arquitecto.md`:

```md
Actúa como arquitecto del proyecto **{{proyecto}}**.
Revisa la tarea `{{id}}` ({{titulo}}). Lee `{{ruta}}` y `docs/architecture.md`.

Contexto adicional: {{contexto}}

Entrega solo la decisión de diseño y criterios de verificación concretos.
```

`_plantillas/ejecutor.md`:

```md
Implementa la tarea `{{id}}` ({{titulo}}) en el proyecto **{{proyecto}}**.
Lee `AGENTS.md` y `{{ruta}}`. Toca únicamente los archivos indicados.

Restricciones: {{restricciones}}

Al finalizar ejecuta las verificaciones indicadas y resume los cambios.
```
