//! Shim module for intercepting Node.js, package-manager, and package binary commands.
//!
//! This module provides the functionality for the lined binary to act as a shim
//! when invoked as a managed tool or any globally installed package binary.
//!
//! Detection methods:
//! - Unix: Symlinks to lined binary preserve argv[0], allowing tool detection
//! - Windows: Trampoline `.exe` files set `LINED_SHIM_TOOL` env var and spawn lined.exe
//! - Legacy: `.cmd` wrappers call `lined env exec <tool>` directly (deprecated)

mod cache;
pub(crate) mod dispatch;
pub(crate) mod exec;

use std::fs;

pub(crate) use cache::invalidate_cache;
pub use dispatch::dispatch;
pub(crate) use dispatch::find_system_tool;
use lined_shared::env_vars;

/// Default shims created by `lined env setup`.
pub const DEFAULT_SHIM_TOOLS: &[&str] = &[
    "node", "npm", "npx", "pnpm", "pnpx", "pn", "pnx", "yarn", "yarnpkg", "bun", "bunx", "linedx",
    "linedr",
];

/// Extract the tool name from argv[0].
/// Core tool shims can live in either the main or fallback bin directory.
///
/// Handles various formats:
/// - `node` (Unix)
/// - `/usr/bin/node` (Unix full path)
/// - `node.exe` (Windows)
/// - `C:\path\node.exe` (Windows full path)
pub fn extract_tool_name(argv0: &str) -> String {
    let path = std::path::Path::new(argv0);

    // Handle Windows: strip .exe, .cmd extensions if present in stem
    // (file_stem already strips the extension)
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
    // Shims created by `lined env setup` and `lined` itself are always lowercase,
    // so their real file name needs no case-insensitive lookup.
    if stem == "lined" || DEFAULT_SHIM_TOOLS.contains(&stem.as_str()) {
        return stem;
    }
    if cfg!(target_os = "linux") {
        stem
    } else {
        let dirs = &lined_shared::EnvConfig::get().dirs;
        let fallback = dirs.fallback_bin();
        for bin_dir in [&dirs.bin, &fallback] {
            if let Ok(read_dir) = fs::read_dir(bin_dir) {
                for bin in read_dir.flatten() {
                    if bin.path().file_stem().unwrap_or_default().to_string_lossy().to_lowercase()
                        == stem.to_lowercase()
                    {
                        return bin
                            .path()
                            .file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string();
                    }
                }
            }
        }

        stem
    }
}

/// Check if the given tool name is managed directly by the core shim path.
#[must_use]
pub fn is_core_shim_tool(tool: &str) -> bool {
    tool == "node" || lined_pm_cli::PackageManagerType::from_tool(tool).is_some()
}

/// Check if the given tool name is a shim tool (core or package binary).
///
/// This is a quick check that returns true if:
/// 1. The tool is a core shim, OR
/// 2. The tool name is not "lined" (package binaries are detected later via metadata)
#[must_use]
pub fn is_shim_tool(tool: &str) -> bool {
    // Core tools are always shims
    if is_core_shim_tool(tool) {
        return true;
    }
    // "lined" is not a shim - it's the main CLI
    if tool == "lined" {
        return false;
    }
    // For other tools, we need to check if they're package binaries
    // This is a heuristic - we'll check metadata in dispatch
    // We assume anything invoked from the bin directory is a shim
    is_potential_package_binary(tool)
}

/// Check if the tool could be a package binary shim.
///
/// Returns true if a shim for the tool exists in the configured bin directory.
/// This check respects the LINED_HOME environment variable for custom home directories.
///
/// Note: We check the configured bin directory directly instead of using current_exe()
/// because when running through a wrapper script (e.g., current/bin/lined), the current_exe()
/// returns the wrapper's location, not the original shim's location.
fn is_potential_package_binary(tool: &str) -> bool {
    use crate::commands::env::config;

    // Get the configured bin directory (respects LINED_HOME env var)
    let Ok(configured_bin) = config::get_bin_dir() else {
        return false;
    };

    // Check if the shim exists in the configured bin directory.
    // Use symlink_metadata to detect symlinks (even broken ones).
    // On Windows, check .exe first (trampoline shims, the common case),
    // then fall back to extensionless (Unix symlinks or legacy).
    #[cfg(windows)]
    {
        let exe_path = configured_bin.join(format!("{tool}.exe"));
        if std::fs::symlink_metadata(&exe_path).is_ok() {
            return true;
        }
    }

    let shim_path = configured_bin.join(tool);
    if std::fs::symlink_metadata(&shim_path).is_ok() {
        return true;
    }

    false
}

/// Environment variable used for shim tool detection via shell wrapper scripts.
const SHIM_TOOL_ENV_VAR: &str = env_vars::LINED_SHIM_TOOL;

/// Legacy environment variable name, kept for backward compatibility with
/// older trampoline binaries that still set `LINED_SHIM_TOOL`.
const LEGACY_SHIM_TOOL_ENV_VAR: &str = "LINED_SHIM_TOOL";

/// Detect the shim tool from environment and argv.
///
/// Detection priority:
/// 1. Check `LINED_SHIM_TOOL` env var (set by trampoline exe on Windows)
/// 2. Fall back to `LINED_SHIM_TOOL` for older trampoline compatibility
/// 3. If argv[0] is "lined" or "lined.exe", this is a direct CLI invocation - NOT shim mode
/// 4. Fall back to argv[0] detection (primary method on Unix with symlinks)
///
/// IMPORTANT: This function clears both env vars after reading to
/// prevent them from leaking to child processes.
pub fn detect_shim_tool(argv0: &str) -> Option<String> {
    let tool = peek_shim_tool(argv0);
    // Always clear both env vars to prevent them from leaking to child processes.
    // SAFETY: We're at program startup before any threads are spawned.
    unsafe {
        std::env::remove_var(SHIM_TOOL_ENV_VAR);
        std::env::remove_var(LEGACY_SHIM_TOOL_ENV_VAR);
    }
    tool
}

/// Inspect shim mode before setup without consuming an installer's re-exec environment.
pub(crate) fn peek_shim_tool(argv0: &str) -> Option<String> {
    let env_tool = std::env::var(SHIM_TOOL_ENV_VAR)
        .ok()
        .or_else(|| std::env::var(LEGACY_SHIM_TOOL_ENV_VAR).ok());

    // Check LINED_SHIM_TOOL env var first (set by trampoline exe on Windows).
    // This takes priority over argv[0] because the trampoline spawns lined.exe
    // (so argv[0] would be "lined"), but the env var carries the real tool name.
    if let Some(tool) = env_tool {
        if !tool.is_empty() {
            let tool = extract_tool_name(&tool);
            // Accept any tool from env var (could be core or package binary)
            if tool != "lined" {
                return Some(tool);
            }
        }
    }

    // If argv[0] is explicitly "lined" or "lined.exe", this is a direct CLI invocation.
    let argv0_tool = extract_tool_name(argv0);
    if argv0_tool == "lined" {
        return None; // Direct lined invocation, not shim mode
    }
    if argv0_tool == "linedx" {
        return Some("linedx".to_string());
    }
    if argv0_tool == "linedr" {
        return Some("linedr".to_string());
    }

    // Fall back to argv[0] detection (Unix symlinks)
    if is_shim_tool(&argv0_tool) { Some(argv0_tool) } else { None }
}

#[cfg(test)]
mod tests {
    use serial_test::serial;

    use super::*;

    #[test]
    fn test_extract_tool_name() {
        assert_eq!(extract_tool_name("node"), "node");
        assert_eq!(extract_tool_name("/usr/bin/node"), "node");
        assert_eq!(extract_tool_name("/home/user/.lined/bin/node"), "node");
        assert_eq!(extract_tool_name("npm"), "npm");
        assert_eq!(extract_tool_name("npx"), "npx");
        assert_eq!(extract_tool_name("lined"), "lined");

        // Files with extensions (works on all platforms)
        assert_eq!(extract_tool_name("node.exe"), "node");
        assert_eq!(extract_tool_name("npm.cmd"), "npm");

        // Windows paths - only test on Windows
        #[cfg(windows)]
        {
            assert_eq!(extract_tool_name("C:\\Users\\user\\.lined\\bin\\node.exe"), "node");
        }
    }

    /// A package binary keeps its real file-name casing on case-insensitive
    /// file systems, so dispatch can find it in the package metadata (#1963).
    #[cfg(not(target_os = "linux"))]
    #[test]
    fn test_extract_tool_name_restores_package_binary_case() {
        let temp = tempfile::TempDir::new().unwrap();
        lined_shared::EnvConfig::with_vars([(env_vars::LINED_HOME, temp.path())], |config| {
            std::fs::create_dir_all(&config.dirs.bin).unwrap();
            std::fs::write(config.dirs.bin.join("lined"), "").unwrap();
            assert_eq!(extract_tool_name("lined"), "lined");
        });
    }

    /// Test that is_potential_package_binary checks the configured bin directory.
    ///
    /// The function now checks if a shim exists in the configured bin directory
    /// (from LINED_HOME/bin) instead of relying on current_exe().
    /// This allows it to work correctly with wrapper scripts.
    #[test]
    fn test_is_potential_package_binary_checks_configured_bin() {
        // The function checks config::get_bin_dir() which respects LINED_HOME.
        // Without setting LINED_HOME, it defaults to ~/.lined/bin.
        //
        // Since we can't easily create test shims in the actual bin directory,
        // we just verify the function doesn't panic and returns false for
        // non-existent tools.
        assert!(!is_potential_package_binary("nonexistent-tool-12345"));
        assert!(!is_potential_package_binary("another-fake-tool"));
    }

    /// Clear both shim env vars to isolate tests.
    /// SAFETY: caller must be `#[serial]` since this mutates process-global state.
    unsafe fn clear_shim_env_vars() {
        unsafe {
            std::env::remove_var(SHIM_TOOL_ENV_VAR);
            std::env::remove_var(LEGACY_SHIM_TOOL_ENV_VAR);
        }
    }

    #[test]
    #[serial]
    fn test_detect_shim_tool_from_env_var() {
        unsafe {
            std::env::set_var(SHIM_TOOL_ENV_VAR, "node");
            std::env::remove_var(LEGACY_SHIM_TOOL_ENV_VAR);
        }
        assert_eq!(peek_shim_tool("lined"), Some("node".to_string()));
        assert_eq!(std::env::var(SHIM_TOOL_ENV_VAR).as_deref(), Ok("node"));
        let result = detect_shim_tool("lined");
        assert_eq!(result, Some("node".to_string()));
        // Env var should be cleared after detection
        assert!(std::env::var(SHIM_TOOL_ENV_VAR).is_err());
    }

    #[test]
    #[serial]
    fn test_detect_shim_tool_from_legacy_env_var() {
        // When only LINED_SHIM_TOOL is set (older trampoline), it should
        // fall back to reading the legacy env var.
        unsafe {
            std::env::remove_var(SHIM_TOOL_ENV_VAR);
            std::env::set_var(LEGACY_SHIM_TOOL_ENV_VAR, "npm");
        }
        let result = detect_shim_tool("lined");
        assert_eq!(result, Some("npm".to_string()));
        // Both env vars should be cleared after detection
        assert!(std::env::var(LEGACY_SHIM_TOOL_ENV_VAR).is_err());
    }

    /// Tests that argv0-based tool detection works for a given tool name,
    /// including full path and .exe extension variants.
    fn assert_detect_shim_tool_from_argv0(tool: &str) {
        unsafe { clear_shim_env_vars() };

        assert_eq!(detect_shim_tool(tool), Some(tool.to_string()));
        assert_eq!(
            detect_shim_tool(&vt_str::format!("/home/user/.lined/bin/{tool}")),
            Some(tool.to_string()),
        );
        assert_eq!(detect_shim_tool(&vt_str::format!("{tool}.exe")), Some(tool.to_string()),);
    }

    #[test]
    #[serial]
    fn test_detect_shim_tool_linedx() {
        assert_detect_shim_tool_from_argv0("linedx");
    }

    #[test]
    #[serial]
    fn test_detect_shim_tool_linedr() {
        assert_detect_shim_tool_from_argv0("linedr");
    }

    #[test]
    #[serial]
    fn test_detect_shim_tool_pnpm_short_aliases() {
        assert_detect_shim_tool_from_argv0("pn");
        assert_detect_shim_tool_from_argv0("pnx");
    }
}
