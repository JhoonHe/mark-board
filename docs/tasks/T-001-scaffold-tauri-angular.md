---
id: T-001
titulo: Scaffold Tauri v2, Angular 22, Tailwind v4 y CDK
estado: pendiente
prioridad: alta
creada: 2026-12-25
fase: 1
---
## Objetivo
Inicializar la estructura mínima compilable del proyecto MarkBoard (Tauri v2 + Angular 22 + Tailwind CSS v4 + Angular CDK v22) con todas las dependencias fijadas en `docs/architecture.md`, sin implementar todavía lógica de negocio.

> Prerrequisito de entorno: verificar que `rustc >= 1.91.0` y `cargo` estén instalados en Windows (vía `rustup`), además de MSVC Build Tools y WebView2.

## Archivos que puede tocar
- `package.json`
- `angular.json`
- `tsconfig.json`
- `tsconfig.app.json`
- `.postcssrc.json`
- `src/index.html`
- `src/main.ts`
- `src/styles.css`
- `src/app/app.config.ts`
- `src/app/app.component.ts`
- `src-tauri/Cargo.toml`
- `src-tauri/build.rs`
- `src-tauri/tauri.conf.json`
- `src-tauri/capabilities/default.json`
- `src-tauri/src/main.rs`
- `src-tauri/src/lib.rs`

## Requisitos técnicos
- Seguir exactamente las versiones y configuración de `docs/architecture.md` §1, §2 y §3.1.
- Angular 22 standalone, zoneless, `ChangeDetectionStrategy.OnPush` y `Vitest` como runner de pruebas.
- Tailwind CSS v4 configurado con `.postcssrc.json` (`@tailwindcss/postcss`) y `@import "tailwindcss";` en `src/styles.css` (sin `tailwind.config.js`).
- Instalar `@angular/cdk` (`^22`), `@tauri-apps/api` (`^2.13.0`), `@tauri-apps/cli` (`^2.13.0`), `@tauri-apps/plugin-dialog` (`^2`).
- En `src-tauri/Cargo.toml`: `tauri = "2"`, `tauri-plugin-dialog = "2"`, `serde = { version = "1", features = ["derive"] }`, `serde_json = "1"`, `serde-saphyr = "3"`, `sha2 = "0.11"`, `tempfile = "3"`, `thiserror = "2"`. **No** añadir `serde_yaml` ni `tauri-plugin-store`.
- Registrar `tauri_plugin_dialog::init()` en `src-tauri/src/lib.rs`.
- Configurar `src-tauri/tauri.conf.json` con `devUrl: "http://localhost:4200"`, `frontendDist: "../dist/markboard/browser"`, `beforeDevCommand: "npm run start"`, `beforeBuildCommand: "npm run build"`.
- Crear `src-tauri/capabilities/default.json` con `core:default`, `core:event:default` y `dialog:allow-open`.
- No añadir comandos IPC de negocio ni lógica de archivos en esta tarea.

## Verificación
- `rustc --version` muestra `>= 1.91.0`.
- `npm run build` genera `dist/markboard/browser`.
- `cargo check` (en `src-tauri/`) finaliza sin errores ni warnings de dependencias faltantes.
- `Cargo.toml` no contiene `serde_yaml` ni `tauri-plugin-store`.
