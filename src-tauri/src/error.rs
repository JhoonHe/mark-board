//! `AppError`: error tipado y serializable para los comandos IPC.
//!
//! Todos los errores se serializan con la forma `{ code, message, details }`
//! (véase `docs/architecture.md` §4).

use serde::ser::{Serialize, SerializeMap, Serializer};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    /// Proyecto o tarea inexistente en el índice/disco.
    #[error("recurso no encontrado: {target}")]
    NotFound { target: String },

    /// El SHA-256 en disco difiere de `expected_hash` (Regla 2).
    #[error("El archivo fue modificado externamente antes de guardar.")]
    Conflict {
        path: String,
        expected_hash: String,
        current_hash: String,
    },

    /// YAML inválido, delimitador faltante o campo obligatorio incorrecto (Regla 5).
    #[error("frontmatter inválido: {reason}")]
    InvalidFrontmatter { path: String, reason: String },

    /// Dos o más archivos comparten el mismo `id` en el proyecto (Regla 6).
    #[error("id de tarea duplicado: {id}")]
    DuplicateTaskId { id: String, paths: Vec<String> },

    /// Campo multilínea/anidado o validación post-parche fallida (Regla 7).
    #[error("formato YAML no soportado para edición ({field}): {reason}")]
    UnsupportedYamlFormat {
        path: String,
        field: String,
        reason: String,
    },

    /// Validación de entrada (título vacío, salto de línea, ruta inválida, etc.).
    #[error("entrada inválida ({field}): {reason}")]
    InvalidInput { field: String, reason: String },

    /// Fallo de lectura, permisos o `persist` tras reintentos.
    #[error("error de entrada/salida ({path}): {reason}")]
    IoError { path: String, reason: String },

    /// Fallo al leer/escribir `config.json` o `rootDir` inválido.
    #[error("error de configuración: {reason}")]
    ConfigError { reason: String },
}

impl AppError {
    /// Código estable del error (contrato IPC).
    pub fn code(&self) -> &'static str {
        match self {
            AppError::NotFound { .. } => "NOT_FOUND",
            AppError::Conflict { .. } => "CONFLICT",
            AppError::InvalidFrontmatter { .. } => "INVALID_FRONTMATTER",
            AppError::DuplicateTaskId { .. } => "DUPLICATE_TASK_ID",
            AppError::UnsupportedYamlFormat { .. } => "UNSUPPORTED_YAML_FORMAT",
            AppError::InvalidInput { .. } => "INVALID_INPUT",
            AppError::IoError { .. } => "IO_ERROR",
            AppError::ConfigError { .. } => "CONFIG_ERROR",
        }
    }

    /// Detalles estructurados con claves en `camelCase` (contrato IPC).
    fn details(&self) -> serde_json::Value {
        use serde_json::json;

        match self {
            AppError::NotFound { target } => json!({ "target": target }),
            AppError::Conflict {
                path,
                expected_hash,
                current_hash,
            } => json!({
                "path": path,
                "expectedHash": expected_hash,
                "currentHash": current_hash,
            }),
            AppError::InvalidFrontmatter { path, reason } => {
                json!({ "path": path, "reason": reason })
            }
            AppError::DuplicateTaskId { id, paths } => json!({ "id": id, "paths": paths }),
            AppError::UnsupportedYamlFormat {
                path,
                field,
                reason,
            } => json!({ "path": path, "field": field, "reason": reason }),
            AppError::InvalidInput { field, reason } => json!({ "field": field, "reason": reason }),
            AppError::IoError { path, reason } => json!({ "path": path, "reason": reason }),
            AppError::ConfigError { reason } => json!({ "reason": reason }),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(Some(3))?;
        map.serialize_entry("code", self.code())?;
        map.serialize_entry("message", &self.to_string())?;
        map.serialize_entry("details", &self.details())?;
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_serializes_expected_shape() {
        let err = AppError::Conflict {
            path: "tasks/T-001-ejemplo.md".into(),
            expected_hash: "a1b2".into(),
            current_hash: "c3d4".into(),
        };
        let v = serde_json::to_value(&err).unwrap();

        assert_eq!(v["code"], "CONFLICT");
        assert!(v["message"].is_string());
        assert!(v["message"].as_str().unwrap().contains("modificado"));
        assert_eq!(v["details"]["path"], "tasks/T-001-ejemplo.md");
        assert_eq!(v["details"]["expectedHash"], "a1b2");
        assert_eq!(v["details"]["currentHash"], "c3d4");
    }

    #[test]
    fn every_variant_reports_its_code() {
        assert_eq!(AppError::NotFound { target: "x".into() }.code(), "NOT_FOUND");
        assert_eq!(
            AppError::Conflict {
                path: "p".into(),
                expected_hash: "e".into(),
                current_hash: "c".into(),
            }
            .code(),
            "CONFLICT"
        );
        assert_eq!(
            AppError::InvalidFrontmatter {
                path: "p".into(),
                reason: "r".into(),
            }
            .code(),
            "INVALID_FRONTMATTER"
        );
        assert_eq!(
            AppError::DuplicateTaskId {
                id: "T-001".into(),
                paths: vec!["p".into()],
            }
            .code(),
            "DUPLICATE_TASK_ID"
        );
        assert_eq!(
            AppError::UnsupportedYamlFormat {
                path: "p".into(),
                field: "estado".into(),
                reason: "multilínea".into(),
            }
            .code(),
            "UNSUPPORTED_YAML_FORMAT"
        );
        assert_eq!(
            AppError::InvalidInput {
                field: "titulo".into(),
                reason: "vacío".into(),
            }
            .code(),
            "INVALID_INPUT"
        );
        assert_eq!(
            AppError::IoError {
                path: "p".into(),
                reason: "r".into(),
            }
            .code(),
            "IO_ERROR"
        );
        assert_eq!(AppError::ConfigError { reason: "r".into() }.code(), "CONFIG_ERROR");
    }

    #[test]
    fn every_variant_serializes_code_message_and_details() {
        let variants: Vec<AppError> = vec![
            AppError::NotFound {
                target: "t".into(),
            },
            AppError::Conflict {
                path: "p".into(),
                expected_hash: "e".into(),
                current_hash: "c".into(),
            },
            AppError::InvalidFrontmatter {
                path: "p".into(),
                reason: "r".into(),
            },
            AppError::DuplicateTaskId {
                id: "i".into(),
                paths: vec![],
            },
            AppError::UnsupportedYamlFormat {
                path: "p".into(),
                field: "f".into(),
                reason: "r".into(),
            },
            AppError::InvalidInput {
                field: "f".into(),
                reason: "r".into(),
            },
            AppError::IoError {
                path: "p".into(),
                reason: "r".into(),
            },
            AppError::ConfigError { reason: "r".into() },
        ];

        for err in variants {
            let v = serde_json::to_value(&err).unwrap();
            assert!(v["code"].is_string(), "code debe ser string: {v}");
            assert!(v["message"].is_string(), "message debe ser string: {v}");
            assert!(v["details"].is_object(), "details debe ser objeto: {v}");
        }
    }
}
