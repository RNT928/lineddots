//! The Lined runtime binary that this checkout builds.
//!
//! Lined runs on its own Node.js fork (`tooling/lined/engine`), built by
//! `engine/build.sh` and installed as `tooling/lined/runtime/node`. When that
//! binary is present, the toolchain runs it directly: it never asks
//! `nodejs.org` for a version index and never downloads an upstream archive.
//!
//! Two settings change the search:
//!
//! - `LINED_NODE_BINARY` names a different local binary.
//! - `LINED_NODE_DIST_MIRROR` asks for downloaded runtimes, so the search stops
//!   and the download path runs exactly as before.

use std::path::{Path, PathBuf};

use vt_path::AbsolutePathBuf;

/// Environment variable with the path to the Lined runtime binary.
pub const RUNTIME_BINARY_ENV_VAR: &str = "LINED_NODE_BINARY";

/// Runtime binary path, relative to the repository root.
///
/// The file is named `node` and sits alone in its directory: the toolchain puts
/// that directory on PATH for `node`, so a `lined` beside it would shadow the
/// `lined` command.
const REPO_RUNTIME_BINARY: &str = "tooling/lined/runtime/node";

/// Find the Lined runtime binary.
///
/// Search order:
/// 1. `LINED_NODE_BINARY`, when it names an existing file (a relative value is
///    taken from the current directory).
/// 2. `tooling/lined/runtime/node` in the current directory or any parent of
///    it.
///
/// # Returns
/// The absolute path of the binary, or `None` when it is not there, or when a
/// distribution mirror is configured.
#[must_use]
pub fn find_runtime_binary() -> Option<AbsolutePathBuf> {
    // An explicit mirror is a request for downloaded runtimes.
    if lined_shared::EnvConfig::get().node_dist_mirror.is_some() {
        return None;
    }

    if let Some(named) = std::env::var_os(RUNTIME_BINARY_ENV_VAR) {
        let named = PathBuf::from(named);
        let path = if named.is_absolute() {
            named
        } else {
            std::env::current_dir().ok()?.join(named)
        };
        return existing(&path);
    }

    let mut dir = std::env::current_dir().ok()?;
    loop {
        if let Some(found) = existing(&dir.join(REPO_RUNTIME_BINARY)) {
            return Some(found);
        }
        if !dir.pop() {
            return None;
        }
    }
}

/// `path` as an absolute path buffer, when it names a file.
fn existing(path: &Path) -> Option<AbsolutePathBuf> {
    if !path.is_file() {
        return None;
    }
    AbsolutePathBuf::new(path.to_path_buf())
}
