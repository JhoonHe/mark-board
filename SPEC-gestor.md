# SPEC: MarkBoard — Gestor local de proyectos y prompts para agentes

## 0. Instrucciones para agy (arquitecto)
- Tu rol: arquitectura, contratos y tareas en Markdown. La implementación la hace OpenCode.
- No escribas código de producto todavía.
- Verifica versiones y APIs en la documentación oficial antes de fijarlas.
- Si algo no es viable o sobra, dilo con la razón y una alternativa.
- Primera entrega: `AGENTS.md` (máx. 1 página), `docs/architecture.md`, `docs/formato.md` (esquema del frontmatter y de las plantillas) y `docs/tasks/` solo para las fases 1 y 2.

## 1. Contexto y objetivo
**MarkBoard** es una app de escritorio para Windows, de uso personal, para gestionar varios proyectos desde cero: crear tareas, seguir su estado y generar prompts parametrizados para copiar y pegar entre un agente arquitecto (agy) y un agente ejecutor (OpenCode).
Se construye antes que un segundo proyecto (un generador local de videos verticales), que se gestionará con MarkBoard. Prioridad: MVP pequeño, código modular y bajo consumo de tokens.

## 2. Stack
- Tauri v2: toda la lógica de archivos en Rust.
- Angular + TypeScript + Tailwind CSS + Angular CDK (arrastrar tareas).
- Persistencia: solo archivos `.md` con frontmatter YAML. Sin base de datos, sin backend Python, sin procesos auxiliares.
- Vigilancia de archivos: crate `notify`.

## 3. Estructura de datos
```
MisProyectos/
  _plantillas/
    arquitecto.md
    ejecutor.md
  nombre-proyecto/
    project.md
    AGENTS.md
    docs/
    tasks/
      T-001-titulo-corto.md
```
- El usuario elige la carpeta raíz. Cada subcarpeta con `project.md` es un proyecto.
- La configuración de la app solo guarda esa ruta y preferencias de interfaz.

Tarea:
```md
---
id: T-001
titulo: Ejemplo
estado: pendiente        # pendiente | en_curso | en_revision | hecha
prioridad: media         # baja | media | alta
creada: 2026-12-25
---
## Objetivo
## Archivos que puede tocar
## Verificación
```

## 4. Reglas
1. Los `.md` son la única fuente de verdad. Lo que está en memoria se reconstruye leyendo la carpeta.
2. Al guardar, comparar el hash con el leído. Si el archivo cambió fuera, avisar y no sobrescribir.
3. Escritura segura: archivo temporal y luego renombrar.
4. Cambios externos: agrupar eventos (debounce) y reescanear al abrir.
5. Frontmatter inválido: mostrar el archivo con error. Nunca borrarlo ni corregirlo solo.
6. El `id` es único dentro del proyecto y no depende del nombre del archivo. Detectar duplicados.
7. Al cambiar un campo, editar solo su línea en el frontmatter. Conservar intactos el cuerpo, los campos desconocidos, el orden, los comentarios (también el de la misma línea) y los saltos de línea. No reserializar el YAML completo. Verificar que la librería YAML elegida siga mantenida (`serde_yaml` está descontinuada).
8. La ruta de una tarea (`{{ruta}}`) no se guarda: se toma del índice en memoria, ya actualizado, al generar el prompt.
9. Eco de escritura: si el hash del archivo coincide con el último que escribió la app, ignorar el evento. No pausar la vigilancia.
10. Aceptar CRLF y LF (y BOM UTF-8) al separar el bloque `---`, y conservar el formato original. El hash se calcula sobre los bytes del archivo.

## 5. Plantillas de prompts
- Archivos `.md` con variables `{{nombre}}`, sin lógica ni condicionales.
- Variables automáticas: proyecto, id, título y ruta de la tarea. Las demás se piden en un formulario.
- Vista previa antes de copiar.
- Preferir referencias a archivos ("Lee `tasks/T-001-titulo-corto.md`") en vez de pegar su contenido.

## 6. Fases y criterios de aceptación
| Fase | Entrega | Se aprueba cuando |
|---|---|---|
| 1. Núcleo | Leer y escribir proyectos y tareas en Rust | Las pruebas cubren las reglas 2, 3, 5, 6, 7 y 10, con archivos CRLF y LF |
| 2. Interfaz | Lista de proyectos, tablero, crear y editar tareas | Mover una tarjeta cambia solo `estado` en el archivo |
| 3. Prompts | Plantillas, formulario, vista previa, copiar | Un prompt de cada agente se genera sin variables sin rellenar |
| 4. Sincronización | Vigilancia de cambios externos y conflictos | Una edición de un agente aparece sola, no se pierde nada y guardar desde la app no dispara avisos falsos (reglas 8 y 9) |
| 5. Empaquetado | Instalador `.exe` | Funciona en un Windows limpio |

## 7. Fuera del MVP
Lanzar agentes desde la app, nube, varios usuarios, editor Markdown avanzado, plugins, SQLite (solo como índice reconstruible si algún día hace falta).
