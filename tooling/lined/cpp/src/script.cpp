// Script detection: the C++ port of
// `crates/lined_global_cli/src/commands/linedx_script.rs`.
#include <algorithm>
#include <array>
#include <cctype>
#include <fstream>
#include <string_view>

#ifndef _WIN32
#include <sys/stat.h>
#endif

#include "linedx/linedx.hpp"

namespace linedx {

const std::vector<std::string> SCRIPT_EXTENSIONS = {
    ".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"};

/// A missing file with one of these is an error, never a package name.
const std::vector<std::string> TS_EXTENSIONS = {".ts", ".mts", ".cts", ".tsx"};

/// Node.js options that take a required value, which may come as the next argument.
const std::vector<std::string> NODE_OPTIONS_WITH_VALUE = {
    "-C",
    "-e",
    "-p",
    "-pe",
    "-r",
    "--allow-fs-read",
    "--allow-fs-write",
    "--build-sea",
    "--build-snapshot-config",
    "--conditions",
    "--cpu-prof-dir",
    "--cpu-prof-interval",
    "--cpu-prof-name",
    "--debug-port",
    "--diagnostic-dir",
    "--disable-proto",
    "--disable-warning",
    "--dns-result-order",
    "--env-file",
    "--env-file-if-exists",
    "--eval",
    "--experimental-config-file",
    "--experimental-default-type",
    "--experimental-loader",
    "--experimental-package-map",
    "--experimental-sea-config",
    "--experimental-test-isolation",
    "--experimental-test-tag-filter",
    "--heap-prof-dir",
    "--heap-prof-interval",
    "--heap-prof-name",
    "--heapsnapshot-near-heap-limit",
    "--heapsnapshot-signal",
    "--icu-data-dir",
    "--import",
    "--input-type",
    "--inspect-port",
    "--inspect-publish-uid",
    "--loader",
    "--localstorage-file",
    "--max-http-header-size",
    "--max-old-space-size-percentage",
    "--network-family-autoselection-attempt-timeout",
    "--openssl-config",
    "--print",
    "--redirect-warnings",
    "--report-dir",
    "--report-directory",
    "--report-filename",
    "--report-signal",
    "--require",
    "--run",
    "--secure-heap",
    "--secure-heap-min",
    "--snapshot-blob",
    "--test-concurrency",
    "--test-coverage-branches",
    "--test-coverage-exclude",
    "--test-coverage-functions",
    "--test-coverage-include",
    "--test-coverage-lines",
    "--test-global-setup",
    "--test-isolation",
    "--test-name-pattern",
    "--test-random-seed",
    "--test-reporter",
    "--test-reporter-destination",
    "--test-rerun-failures",
    "--test-shard",
    "--test-skip-pattern",
    "--test-timeout",
    "--title",
    "--tls-cipher-list",
    "--tls-keylog",
    "--trace-event-categories",
    "--trace-event-file-pattern",
    "--trace-require-module",
    "--unhandled-rejections",
    "--use-largepages",
    "--v8-pool-size",
    "--watch-kill-signal",
    "--watch-path",
};

/// Node.js options after which positionals are not an entry file.
const std::vector<std::string> NODE_OPTIONS_WITHOUT_ENTRY = {
    "-e", "--eval", "-p", "-pe", "--print", "--run", "--test"};

/// The watcher's options that take a value, which may come as the next argument.
const std::vector<std::string> WATCH_OPTIONS_WITH_VALUE = {
    "--exclude", "--ignore", "--include", "--kill-signal", "--kill-timeout"};

namespace {

bool starts_with(const std::string& value, std::string_view prefix) {
  return value.size() >= prefix.size() && value.compare(0, prefix.size(), prefix) == 0;
}

bool ends_with(const std::string& value, const std::string& suffix) {
  return value.size() >= suffix.size() &&
         value.compare(value.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool contains(const std::vector<std::string>& values, const std::string& value) {
  return std::find(values.begin(), values.end(), value) != values.end();
}

bool is_space(char byte) {
  return std::isspace(static_cast<unsigned char>(byte)) != 0;
}

/// A path test that never throws: a path the file system rejects is not a file.
bool regular_file(const fs::path& path) {
  std::error_code error;
  return fs::is_regular_file(path, error);
}

bool directory_path(const fs::path& path) {
  std::error_code error;
  return fs::is_directory(path, error);
}

bool path_exists(const fs::path& path) {
  std::error_code error;
  return fs::exists(path, error);
}

/// An executable mode bit; always true on Windows.
bool is_executable(const fs::path& path) {
#ifdef _WIN32
  (void)path;
  return true;
#else
  struct stat info {};
  if (::stat(path.c_str(), &info) != 0) {
    return false;
  }
  return (info.st_mode & 0111) != 0;
#endif
}

/// The error for a script path that is not a file.
ScriptError missing_script(const std::string& token, const fs::path& path) {
  ScriptError error;
  error.script = token;
  error.kind = directory_path(path) ? ScriptError::Kind::IsDirectory
                                  : ScriptError::Kind::NotFound;
  return error;
}

/// After Node.js options, only a missing explicit path is an error. A bare name may
/// be the value of an option missing from `NODE_OPTIONS_WITH_VALUE`, and this
/// position never falls back to a package, so Node.js reports a missing one itself.
std::optional<ScriptError> check_script_after_options(const std::string& token,
                                                     const fs::path& cwd) {
  if (!is_explicit_path(token)) {
    return std::nullopt;
  }
  const bool has_script_extension =
      std::any_of(SCRIPT_EXTENSIONS.begin(), SCRIPT_EXTENSIONS.end(),
                  [&](const std::string& extension) { return ends_with(token, extension); });
  const fs::path path = cwd / token;
  if (has_script_extension && !regular_file(path)) {
    return missing_script(token, path);
  }
  return std::nullopt;
}

/// Whether `token` names a script. A missing explicit path, or a missing file with a
/// TypeScript extension, is an error: it must never fall through to a remote package
/// download. Package mode returns a `DetectResult` of kind `Package`.
DetectResult is_script(const std::string& token, const fs::path& cwd) {
  const fs::path path = cwd / token;
  const auto extension =
      std::find_if(SCRIPT_EXTENSIONS.begin(), SCRIPT_EXTENSIONS.end(),
                   [&](const std::string& candidate) { return ends_with(token, candidate); });
  if (extension != SCRIPT_EXTENSIONS.end()) {
    if (regular_file(path)) {
      return DetectResult::script({});
    }
    if (is_explicit_path(token) || contains(TS_EXTENSIONS, *extension)) {
      return DetectResult::failure(missing_script(token, path));
    }
    return DetectResult::package();
  }
  if (!is_explicit_path(token)) {
    return DetectResult::package();
  }
  // A missing explicit path never falls through to a package download.
  if (!path_exists(path)) {
    ScriptError error;
    error.script = token;
    error.kind = ScriptError::Kind::NotFound;
    return DetectResult::failure(error);
  }
  // `#!/usr/bin/env linedx` in an extensionless file. Without this, the `PATH`
  // lookup would exec the file, which re-enters `linedx` forever.
  if (regular_file(path) && has_linedx_shebang(path)) {
    return DetectResult::script({});
  }
  return DetectResult::package();
}

}  // namespace

DetectResult DetectResult::package() {
  DetectResult result;
  result.kind = Kind::Package;
  return result;
}

DetectResult DetectResult::script(ScriptInvocation invocation) {
  DetectResult result;
  result.kind = Kind::Script;
  result.invocation = std::move(invocation);
  return result;
}

DetectResult DetectResult::failure(ScriptError error) {
  DetectResult result;
  result.kind = Kind::Error;
  result.error = std::move(error);
  return result;
}

bool lists_option(const std::vector<std::string>& options, const std::string& name) {
  return std::any_of(options.begin(), options.end(), [&](const std::string& option) {
    if (option.size() != name.size()) {
      return false;
    }
    for (size_t index = 0; index < option.size(); ++index) {
      const char expected = option[index];
      const char actual = name[index];
      if (expected == actual) {
        continue;
      }
      if (index >= 2 && expected == '-' && actual == '_') {
        continue;
      }
      return false;
    }
    return true;
  });
}

bool takes_next_arg(const std::string& name, const std::string& next) {
  static const std::vector<std::string> CONFIG_FILE = {"--experimental-config-file"};
  if (lists_option(CONFIG_FILE, name)) {
    // Node.js 24.19, 26.1, and later read a bare `--experimental-config-file` as
    // `node.config.json`, and older releases take the next argument as the config
    // file, so that argument is its value only when it is a `.json` file.
    return ends_with(next, ".json") && !starts_with(next, "-");
  }
  return lists_option(NODE_OPTIONS_WITH_VALUE, name) ||
         lists_option(WATCH_OPTIONS_WITH_VALUE, name);
}

bool is_explicit_path(const std::string& token) {
  if (starts_with(token, "./") || starts_with(token, "../") || starts_with(token, "/")) {
    return true;
  }
#ifdef _WIN32
  if (starts_with(token, ".\\") || starts_with(token, "..\\") || starts_with(token, "\\\\")) {
    return true;
  }
  if (token.size() >= 3 && std::isalpha(static_cast<unsigned char>(token[0])) != 0 &&
      token[1] == ':' && (token[2] == '\\' || token[2] == '/')) {
    return true;
  }
#endif
  return false;
}

bool has_linedx_shebang(const fs::path& path) {
  std::ifstream file(path, std::ios::binary);
  if (!file) {
    return false;
  }
  std::array<char, 256> buffer {};
  file.read(buffer.data(), static_cast<std::streamsize>(buffer.size()));
  const std::streamsize read = file.gcount();
  if (read < 2) {
    return false;
  }
  std::string_view head(buffer.data(), static_cast<size_t>(read));
  if (!head.starts_with("#!")) {
    return false;
  }
  head.remove_prefix(2);
  const size_t newline = head.find('\n');
  if (newline != std::string_view::npos) {
    head = head.substr(0, newline);
  }

  size_t index = 0;
  while (index < head.size()) {
    while (index < head.size() && is_space(head[index])) {
      index += 1;
    }
    const size_t start = index;
    while (index < head.size() && !is_space(head[index])) {
      index += 1;
    }
    if (index == start) {
      continue;
    }
    const std::string word(head.substr(start, index - start));
    const size_t slash = word.find_last_of("/\\");
    const std::string name = slash == std::string::npos ? word : word.substr(slash + 1);
    if (name == "linedx" || name == "linedx.exe") {
      return true;
    }
  }
  return false;
}

DetectResult detect(const std::vector<std::string>& positional, const fs::path& cwd) {
  if (positional.empty()) {
    return DetectResult::package();
  }

  const std::string& first = positional.front();
  if (first.empty() || first.front() != '-') {
    const DetectResult result = is_script(first, cwd);
    if (result.kind == DetectResult::Kind::Script) {
      ScriptInvocation invocation;
      invocation.node_args = positional;
      return DetectResult::script(std::move(invocation));
    }
    return result;
  }

  // A leading option never named a package bin, so this always runs Node.js. The
  // first non-option token is the script (or `-` for stdin); everything from it on
  // belongs to the script.
  ScriptInvocation invocation;
  invocation.node_args.reserve(positional.size());
  bool entry = true;
  size_t index = 0;
  while (index < positional.size()) {
    const std::string& arg = positional[index];
    if (arg == "--" || arg == "-" || arg.empty() || arg.front() != '-') {
      const bool has_script = arg == "--" ? index + 1 < positional.size() : true;
      if (has_script && entry) {
        const std::string& script = arg == "--" ? positional[index + 1] : arg;
        if (const std::optional<ScriptError> error = check_script_after_options(script, cwd)) {
          return DetectResult::failure(*error);
        }
      }
      invocation.node_args.insert(invocation.node_args.end(),
                                  positional.begin() + static_cast<long>(index),
                                  positional.end());
      break;
    }
    if (arg == "--tsconfig") {
      if (index + 1 >= positional.size()) {
        ScriptError error;
        error.kind = ScriptError::Kind::MissingTsconfigValue;
        return DetectResult::failure(error);
      }
      invocation.tsconfig = positional[index + 1];
      index += 2;
      continue;
    }
    if (starts_with(arg, "--tsconfig=")) {
      invocation.tsconfig = arg.substr(std::string("--tsconfig=").size());
      index += 1;
      continue;
    }
    if (arg == "--watch") {
      invocation.watch = true;
      index += 1;
      continue;
    }
    const size_t equals = arg.find('=');
    const std::string name = equals == std::string::npos ? arg : arg.substr(0, equals);
    static const std::vector<std::string> WATCH_PATH = {"--watch-path"};
    if (lists_option(WATCH_PATH, name)) {
      invocation.watch = true;
    }
    if (lists_option(NODE_OPTIONS_WITHOUT_ENTRY, name)) {
      entry = false;
    }
    invocation.node_args.push_back(arg);
    if (name.size() == arg.size() && index + 1 < positional.size() &&
        takes_next_arg(name, positional[index + 1])) {
      invocation.node_args.push_back(positional[index + 1]);
      index += 1;
    }
    index += 1;
  }

  return DetectResult::script(std::move(invocation));
}

std::optional<ProgramError> check_explicit_program(const std::string& token,
                                                   const fs::path& cwd) {
  if (!is_explicit_path(token)) {
    return std::nullopt;
  }
  const fs::path path = cwd / token;
  std::error_code error;
  const fs::file_status status = fs::status(path, error);
  if (error || !fs::exists(status)) {
    return std::nullopt;
  }
  if (fs::is_directory(status) && !regular_file(path / "package.json")) {
    return ProgramError {"'" + token + "' is a directory without a package.json", std::nullopt};
  }
  if (fs::is_regular_file(status) && !is_executable(path)) {
    return ProgramError {"'" + token + "' is not executable",
                         "Make it executable with `chmod +x " + token + "`."};
  }
  return std::nullopt;
}

}  // namespace linedx
