// The `linedx` command layer, in C++.
//
// A port of `crates/lined_global_cli/src/commands/linedx.rs` and
// `linedx_script.rs`, with the same decisions and the same messages. The shared
// case table `crates/lined_global_cli/src/commands/linedx_script_cases.json`
// stays the single source of truth for behaviour, so the Rust, TypeScript and
// C++ implementations cannot drift apart.
#pragma once

#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace linedx {

namespace fs = std::filesystem;

/// Parsed `linedx` flags. Mirrors `LinedxFlags` in `commands/linedx.rs`.
struct LinedxFlags {
  /// Packages to install (from `--package` / `-p`).
  std::vector<std::string> packages;
  /// tsconfig for script mode (`--tsconfig`).
  std::optional<std::string> tsconfig;
  /// Execute within a shell environment (`-c` / `--shell-mode`).
  bool shell_mode = false;
  /// Suppress output (`-s` / `--silent`).
  bool silent = false;
  /// Show help (`-h` / `--help`).
  bool help = false;
  /// Show the Lined version (`-v` / `--version`).
  bool version = false;
};

struct ParsedArgs {
  LinedxFlags flags;
  std::vector<std::string> positional;
};

/// All flags must come before the first positional argument (npx style).
ParsedArgs parse_linedx_args(const std::vector<std::string>& args);

/// `eslint@9` names a version; `@vue/cli` does not.
bool has_version_spec(const std::string& spec);

/// `@vue/cli@5` -> `cli`, `eslint@9` -> `eslint`.
std::string extract_command_name(const std::string& spec);

// The lists the detection uses. They match the shared case table.
extern const std::vector<std::string> SCRIPT_EXTENSIONS;
extern const std::vector<std::string> TS_EXTENSIONS;
extern const std::vector<std::string> NODE_OPTIONS_WITH_VALUE;
extern const std::vector<std::string> NODE_OPTIONS_WITHOUT_ENTRY;
extern const std::vector<std::string> WATCH_OPTIONS_WITH_VALUE;

/// Whether `options` lists the option `name` (given without `=value`). Node.js
/// accepts `_` for `-` in long option names, as in `--redirect_warnings`.
bool lists_option(const std::vector<std::string>& options, const std::string& name);

/// Whether the option `name`, given without `=value`, takes `next` as its value.
bool takes_next_arg(const std::string& name, const std::string& next);

/// A `linedx` invocation that runs Node.js with the script loader.
struct ScriptInvocation {
  /// Node.js options, the script, and its arguments, in the order given.
  std::vector<std::string> node_args;
  /// `--tsconfig` given among the Node.js options.
  std::optional<std::string> tsconfig;
  /// `--watch` or `--watch-path` among the Node.js options.
  bool watch = false;
};

inline bool operator==(const ScriptInvocation& left, const ScriptInvocation& right) {
  return left.node_args == right.node_args && left.tsconfig == right.tsconfig &&
         left.watch == right.watch;
}

struct ScriptError {
  enum class Kind { NotFound, IsDirectory, MissingTsconfigValue };

  Kind kind = Kind::NotFound;
  /// The token as the user typed it.
  std::string script;

  /// `Script not found: x`, `Script is a directory: x`, `--tsconfig requires a path`.
  std::string message() const;
};

inline bool operator==(const ScriptError& left, const ScriptError& right) {
  return left.kind == right.kind && left.script == right.script;
}

/// The result of `detect`: package mode, script mode, or an error.
struct DetectResult {
  enum class Kind { Package, Script, Error };

  Kind kind = Kind::Package;
  ScriptInvocation invocation;
  ScriptError error;

  static DetectResult package();
  static DetectResult script(ScriptInvocation invocation);
  static DetectResult failure(ScriptError error);
};

/// Decide whether `positional` (the arguments after the `linedx` options) runs a
/// script. Package mode for a token that names no file. Never rewrites the
/// arguments except for removing `--tsconfig` and `--watch`.
DetectResult detect(const std::vector<std::string>& positional, const fs::path& cwd);

/// Why package mode cannot run an explicit path as a program.
struct ProgramError {
  std::string error;
  std::optional<std::string> note;
};

inline bool operator==(const ProgramError& left, const ProgramError& right) {
  return left.error == right.error && left.note == right.note;
}

/// Package mode runs an explicit path as a program. An existing file must be
/// executable, and a directory needs a `package.json`. Mirrors
/// `checkExplicitProgram` in `packages/cli/src/linedx-script.ts`.
std::optional<ProgramError> check_explicit_program(const std::string& token, const fs::path& cwd);

/// `./x`, `../x`, `/x`, and the Windows forms.
bool is_explicit_path(const std::string& token);

/// Whether the file starts with `#!` and names `linedx` in that line.
bool has_linedx_shebang(const fs::path& path);

/// What `linedx` decided to do, before it runs anything.
struct Plan {
  enum class Kind { Help, Version, RunScript, RunPackage, Error };

  Kind kind = Kind::Error;
  /// `RunScript`
  ScriptInvocation script;
  /// `RunPackage`: the binary to look for, and the arguments after the spec.
  std::string command;
  std::vector<std::string> args;
  /// `Error`: the text as printed, including the `linedx: ` prefix.
  std::string error;
  std::optional<std::string> note;

  static Plan help();
  static Plan version();
  static Plan run_script(ScriptInvocation invocation);
  static Plan run_package(std::string command);
  static Plan failure(std::string error);
};

/// The decisions `execute_linedx` makes before it needs a process to run.
/// Resolution of an installed binary (local `node_modules/.bin`, global install,
/// `PATH`, remote download) is not part of this port yet: a token that is not a
/// script falls through to `RunPackage`.
Plan plan_linedx(const std::vector<std::string>& args, const fs::path& cwd);

// ---------------------------------------------------------------------------
// Running a script: the loader and the child environment.
// ---------------------------------------------------------------------------

/// What `linedx <script>` needs from `lined/dist`.
extern const std::vector<std::string> SCRIPT_ENTRIES;

/// What `linedx --watch <script>` needs from `lined/dist`.
extern const std::vector<std::string> WATCH_ENTRIES;

/// `dir` with symlinks resolved. `dir` itself when that fails.
fs::path real_dir(const fs::path& dir);

/// The project's `node_modules/lined`, found by walking up from `cwd`, with symlinks
/// resolved. Nothing when the project has no `lined` installed.
std::optional<fs::path> find_local_lined_package_dir(const fs::path& cwd);

/// The project's `dist` when it holds every entry in `entries`, else the `dist`
/// `global_dist` returns when that one does. `global_dist` runs only when the project
/// has no usable loader.
std::optional<fs::path> choose_loader_dir(std::optional<fs::path> local_package_dir,
                                          const std::function<std::optional<fs::path>()>& global_dist,
                                          const std::vector<std::string>& entries);

/// `choose_loader_dir` with the project lookup filled in.
std::optional<fs::path> resolve_loader_dir(const fs::path& cwd,
                                           const std::vector<std::string>& entries,
                                           const std::function<std::optional<fs::path>()>& global_dist);

/// `file:///a/b%20c.js` for a path.
std::string file_url(const fs::path& path);

/// The argv Node.js gets: the loader flags, or the watcher, then the invocation's own
/// arguments.
std::vector<std::string> build_node_args(const fs::path& loader_dir,
                                         const ScriptInvocation& invocation);

/// Every `node_modules/.bin` from `cwd` up that exists, nearest first.
std::vector<fs::path> local_bin_dirs(const fs::path& cwd);

/// `path_value` with `dirs` first, nearest first. A directory already on `PATH` moves
/// to the front instead of appearing twice.
std::string prepend_to_path(const std::string& path_value,
                            const std::vector<fs::path>& dirs,
                            char separator);


// ---------------------------------------------------------------------------
// Process spawn.
// ---------------------------------------------------------------------------

/// What the child gets.
struct ProcessOptions {
  /// The child's `PATH`. Nothing keeps the inherited one.
  std::optional<std::string> path;
  /// Working directory; empty keeps the current one.
  fs::path cwd;
  /// Environment changes: an empty value removes the variable.
  std::vector<std::pair<std::string, std::string>> env;
};

struct ProcessResult {
  /// The shell convention: 128 + the signal number when the child was killed.
  int exit_code = 1;
  /// Set when the process did not start at all.
  std::string error;
};

/// Runs `args` with inherited stdio and waits for it. Mirrors `exec_tool` in
/// `crates/lined_global_cli/src/shim/exec.rs`: the child owns the terminal, and its
/// exit code comes back unchanged.
ProcessResult run_process(const std::vector<std::string>& args, const ProcessOptions& options);

/// `args` as a Node.js run: `node` from `path_value`, in `cwd`. The shim selection
/// that `lined node` does is not part of this port yet.
ProcessResult run_node(const std::vector<std::string>& args,
                       const fs::path& cwd,
                       const std::string& path_value);

// ---------------------------------------------------------------------------
// Binary lookup.
// ---------------------------------------------------------------------------

/// The nearest `node_modules/.bin/<command>` from `cwd` up. On Windows the wrapper
/// is `<command>.cmd`, as in `find_local_binary`.
std::optional<fs::path> find_local_binary(const fs::path& cwd, const std::string& command);

/// The first `command` on `path_value`. On Windows the extensions `.exe`, `.cmd`,
/// `.bat` and `.com` count; on Unix the file must be executable.
std::optional<fs::path> find_in_path(const std::string& command,
                                     const std::string& path_value,
                                     char separator);

// ---------------------------------------------------------------------------
// Bundling.
// ---------------------------------------------------------------------------

struct BundleRequest {
  /// The module that starts the graph.
  fs::path entry;
  /// The one file to write.
  fs::path output;
};

struct BundleResult {
  bool ok = false;
  /// Why the bundle did not happen: an entry or an import that does not resolve,
  /// or an `export` form this bundler does not read.
  std::string error;
  /// The modules in the bundle, the entry included.
  std::size_t modules = 0;
};

/// Reads `request.entry`, follows its imports, and writes one file that Node.js
/// runs. ES module syntax is rewritten to a wrapper function per module; the
/// supported subset is listed in `cpp/src/bundle.cpp` and `cpp/README.md`.
BundleResult bundle_project(const BundleRequest& request);

}  // namespace linedx
