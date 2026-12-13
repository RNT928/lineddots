//! `linedr` command implementation.
//!
//! Standalone shorthand for `lined run`. Delegates to the local or global
//! lined CLI to execute tasks.

use lined_shared::{exit_code_from_status, output};
use vt_path::AbsolutePath;

/// Main entry point for linedr execution.
///
/// Called from shim dispatch when `argv[0]` is `linedr`.
pub async fn execute_linedr(args: &[String], cwd: &AbsolutePath) -> i32 {
    // `linedr -C <dir> <task>` mirrors `lined -C <dir> run <task>`: consume the
    // global flag before treating the rest as run arguments. There is no
    // clap parse on this path, so a missing value is reported here.
    let (cwd_buf, args) = match crate::parse_leading_chdir(args) {
        Some((dir, consumed)) => match crate::apply_chdir(cwd, &dir) {
            Ok(target) => (target, &args[consumed..]),
            Err(message) => {
                output::raw_stderr(&message);
                return 1;
            }
        },
        None if args.first().is_some_and(|arg| arg.starts_with("-C")) => {
            output::raw_stderr("-C requires a directory argument");
            return 1;
        }
        None => (cwd.to_absolute_path_buf(), args),
    };

    // `linedr` is a shim, not a subcommand, so no subcommand was written.
    match super::delegate::execute(cwd_buf, "run", args, None).await {
        Ok(status) => exit_code_from_status(status),
        Err(e) => {
            output::error(&e.to_string());
            1
        }
    }
}
