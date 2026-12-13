// Loader selection and the Node.js environment, the C++ port of the parts of
// `crates/lined_global_cli/src/commands/linedx_script.rs` and `linedx.rs` that run a
// script: which `lined/dist` holds the loader, the argv handed to Node.js, and the
// `node_modules/.bin` directories a run sees first on `PATH`.
#include <algorithm>
#include <cctype>
#include <string>
#include <string_view>
#include <vector>

#ifndef _WIN32
#include <unistd.h>
#endif

#include "linedx/linedx.hpp"

namespace linedx {

/// What `linedx <script>` needs from `lined/dist`.
const std::vector<std::string> SCRIPT_ENTRIES = {"script-preload.cjs", "script-register.js"};

/// What `linedx --watch <script>` needs from `lined/dist`.
const std::vector<std::string> WATCH_ENTRIES = {
    "script-preload.cjs", "script-register.js", "script-watch.js"};

namespace {

/// `dir` with symlinks resolved, and the Windows `\\?\` prefix removed as
/// `dunce::canonicalize` does. `dir` itself when that fails.
fs::path canonical_dir(const fs::path& dir) {
  std::error_code code;
  fs::path real = fs::canonical(dir, code);
  if (code || real.empty()) {
    return dir;
  }
#ifdef _WIN32
  const std::wstring text = real.wstring();
  if (text.rfind(L"\\\\?\\", 0) == 0) {
    real = fs::path(text.substr(4));
  }
#endif
  return real;
}

/// Whether `dist` holds every entry: a project `lined` too old for `linedx <script>`
/// or `linedx --watch` lacks one, and falls back to the global install.
bool has_entries(const fs::path& dist, const std::vector<std::string>& entries) {
  std::error_code code;
  return std::all_of(entries.begin(), entries.end(), [&](const std::string& entry) {
    return fs::is_regular_file(dist / entry, code);
  });
}

}  // namespace

fs::path real_dir(const fs::path& dir) { return canonical_dir(dir); }

std::optional<fs::path> find_local_lined_package_dir(const fs::path& cwd) {
  std::error_code code;
  fs::path current = fs::absolute(cwd, code);
  if (code) {
    return std::nullopt;
  }
  while (true) {
    const fs::path package = current / "node_modules" / "lined";
    if (fs::is_regular_file(package / "package.json", code)) {
      // pnpm links the package into its store, where the binding sits next to it.
      return canonical_dir(package);
    }
    code.clear();
    if (!current.has_parent_path() || current.parent_path() == current) {
      return std::nullopt;
    }
    current = current.parent_path();
  }
}

std::optional<fs::path> choose_loader_dir(std::optional<fs::path> local_package_dir,
                                          const std::function<std::optional<fs::path>()>& global_dist,
                                          const std::vector<std::string>& entries) {
  if (local_package_dir.has_value()) {
    const fs::path dist = *local_package_dir / "dist";
    if (has_entries(dist, entries)) {
      return canonical_dir(dist);
    }
  }
  // `global_dist` is called only when the project has no usable loader, as in Rust.
  if (const std::optional<fs::path> global = global_dist();
      global.has_value() && has_entries(*global, entries)) {
    return canonical_dir(*global);
  }
  return std::nullopt;
}

std::optional<fs::path> resolve_loader_dir(const fs::path& cwd,
                                           const std::vector<std::string>& entries,
                                           const std::function<std::optional<fs::path>()>& global_dist) {
  return choose_loader_dir(find_local_lined_package_dir(cwd), global_dist, entries);
}

std::string file_url(const fs::path& path) {
  const std::string text = path.generic_string();
  std::string url = "file://";
#ifdef _WIN32
  if (text.size() >= 2 && text[1] == ':') {
    url += '/';
  }
#else
  if (text.empty() || text.front() != '/') {
    url += '/';
  }
#endif
  static constexpr char kHex[] = "0123456789ABCDEF";
  for (const char character : text) {
    const auto byte = static_cast<unsigned char>(character);
    const bool plain = std::isalnum(byte) != 0 || byte == '/' || byte == ':' || byte == '-' ||
                       byte == '.' || byte == '_' || byte == '~';
    if (plain) {
      url += static_cast<char>(byte);
    } else {
      url += '%';
      url += kHex[byte >> 4];
      url += kHex[byte & 0xF];
    }
  }
  return url;
}

std::vector<std::string> build_node_args(const fs::path& loader_dir,
                                         const ScriptInvocation& invocation) {
  std::vector<std::string> args;
  if (invocation.watch) {
    // The watcher passes the loader entries next to it to each run.
    args.push_back((loader_dir / "script-watch.js").string());
  } else {
    // The preload registers the hooks before any user `--require`; the `--import`
    // registers the off-thread hooks on older Node.js and routes the entry point.
    args.push_back("--require");
    args.push_back((loader_dir / "script-preload.cjs").string());
    args.push_back("--import");
    args.push_back(file_url(loader_dir / "script-register.js"));
  }
  args.insert(args.end(), invocation.node_args.begin(), invocation.node_args.end());
  return args;
}

std::vector<fs::path> local_bin_dirs(const fs::path& cwd) {
  std::vector<fs::path> dirs;
  std::error_code code;
  fs::path current = fs::absolute(cwd, code);
  if (code) {
    return dirs;
  }
  while (true) {
    const fs::path bin = current / "node_modules" / ".bin";
    if (fs::is_directory(bin, code)) {
      dirs.push_back(bin);
    }
    code.clear();
    if (!current.has_parent_path() || current.parent_path() == current) {
      break;
    }
    current = current.parent_path();
  }
  // Walking up already gives the nearest directory first.
  return dirs;
}

namespace {

/// A file this system can run: an executable on Unix, a regular file on Windows,
/// where the extension decides.
bool is_runnable(const fs::path& path) {
#ifdef _WIN32
  std::error_code code;
  return fs::is_regular_file(path, code);
#else
  return ::access(path.c_str(), X_OK) == 0;
#endif
}

/// The names a command can have: Windows resolves the extensions itself.
std::vector<std::string> candidate_names(const std::string& command) {
#ifdef _WIN32
  return {command, command + ".exe", command + ".cmd", command + ".bat", command + ".com"};
#else
  return {command};
#endif
}

}  // namespace

std::optional<fs::path> find_local_binary(const fs::path& cwd, const std::string& command) {
  std::error_code code;
  fs::path current = fs::absolute(cwd, code);
  if (code) {
    return std::nullopt;
  }
  while (true) {
    const fs::path bin_dir = current / "node_modules" / ".bin";
#ifdef _WIN32
    // Windows installs `.cmd` wrappers, not the bare name.
    const fs::path candidate = bin_dir / (command + ".cmd");
#else
    const fs::path candidate = bin_dir / command;
#endif
    if (fs::exists(candidate, code)) {
      return candidate;
    }
    code.clear();
    if (!current.has_parent_path() || current.parent_path() == current) {
      return std::nullopt;
    }
    current = current.parent_path();
  }
}

std::optional<fs::path> find_in_path(const std::string& command,
                                     const std::string& path_value,
                                     char separator) {
  std::vector<std::string> dirs;
  std::string part;
  for (const char character : path_value) {
    if (character == separator) {
      dirs.push_back(part);
      part.clear();
    } else {
      part += character;
    }
  }
  if (!part.empty()) {
    dirs.push_back(part);
  }

  const std::vector<std::string> names = candidate_names(command);
  for (const std::string& dir : dirs) {
    // An empty PATH entry would mean "this directory", which `lined` never wants.
    if (dir.empty()) {
      continue;
    }
    for (const std::string& name : names) {
      const fs::path candidate = fs::path(dir) / name;
      if (is_runnable(candidate)) {
        return candidate;
      }
    }
  }
  return std::nullopt;
}

ProcessResult run_node(const std::vector<std::string>& args,
                       const fs::path& cwd,
                       const std::string& path_value) {
  ProcessOptions options;
  options.path = path_value;
  options.cwd = cwd;
  return run_process(args, options);
}

std::string prepend_to_path(const std::string& path_value,
                            const std::vector<fs::path>& dirs,
                            char separator) {
  std::vector<std::string> parts;
  std::string part;
  for (const char character : path_value) {
    if (character == separator) {
      parts.push_back(part);
      part.clear();
    } else {
      part += character;
    }
  }
  if (!part.empty() || !path_value.empty()) {
    parts.push_back(part);
  }

  std::vector<std::string> prepended;
  for (const fs::path& dir : dirs) {
    prepended.push_back(dir.string());
  }
  // A directory already on PATH moves to the front instead of appearing twice.
  parts.erase(std::remove_if(parts.begin(), parts.end(),
                             [&](const std::string& value) {
                               return value.empty() || std::find(prepended.begin(), prepended.end(),
                                                                 value) != prepended.end();
                             }),
              parts.end());

  std::string out;
  for (const std::string& entry : prepended) {
    if (!out.empty()) {
      out += separator;
    }
    out += entry;
  }
  for (const std::string& entry : parts) {
    if (!out.empty()) {
      out += separator;
    }
    out += entry;
  }
  return out;
}

}  // namespace linedx
