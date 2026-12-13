// Process spawn: the C++ replacement for the `exec_tool` calls in
// `crates/lined_global_cli/src/shim/exec.rs`. Standard library only, plus the
// system headers each platform needs.
#include <cerrno>
#include <cstring>
#include <string>
#include <vector>

#include "linedx/linedx.hpp"

#ifdef _WIN32
#include <cstdlib>
#include <direct.h>
#include <process.h>
#else
#include <fcntl.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace linedx {

namespace {

#ifdef _WIN32

/// Windows has no `fork`, so the child inherits changes to this process. Each
/// holder puts the previous value back when it goes out of scope.
struct SavedEnv {
  std::string name;
  bool had_value = false;
  std::string previous;

  SavedEnv(std::string variable, const std::optional<std::string>& value)
      : name(std::move(variable)) {
    if (const char* existing = std::getenv(name.c_str())) {
      had_value = true;
      previous = existing;
    }
    _putenv_s(name.c_str(), value.has_value() ? value->c_str() : "");
  }

  ~SavedEnv() { _putenv_s(name.c_str(), had_value ? previous.c_str() : ""); }
};

std::string current_directory() {
  char buffer[4096] = {};
  return _getcwd(buffer, sizeof buffer) != nullptr ? std::string(buffer) : std::string();
}

#endif

}  // namespace

ProcessResult run_process(const std::vector<std::string>& args, const ProcessOptions& options) {
  ProcessResult result;
  if (args.empty()) {
    result.error = "no command given";
    return result;
  }

#ifdef _WIN32
  SavedEnv path("PATH", options.path);
  std::vector<SavedEnv> env;
  env.reserve(options.env.size());
  for (const auto& [name, value] : options.env) {
    env.emplace_back(name, value.empty() ? std::nullopt : std::optional<std::string>(value));
  }
  const std::string previous_directory = current_directory();
  if (!options.cwd.empty() && _chdir(options.cwd.string().c_str()) != 0) {
    result.error = "cannot change directory to " + options.cwd.string();
    return result;
  }
  std::vector<const char*> argv;
  argv.reserve(args.size() + 1);
  for (const std::string& arg : args) {
    argv.push_back(arg.c_str());
  }
  argv.push_back(nullptr);
  const intptr_t status = _spawnvp(_P_WAIT, argv.front(), argv.data());
  if (!previous_directory.empty()) {
    _chdir(previous_directory.c_str());
  }
  if (status < 0) {
    result.error = args.front() + ": " + std::strerror(errno);
    result.exit_code = 127;
    return result;
  }
  result.exit_code = static_cast<int>(status);
  return result;
#else
  int channel[2] = {-1, -1};
  if (::pipe(channel) != 0) {
    result.error = std::strerror(errno);
    return result;
  }
  // The child writes `errno` here when `exec` fails; the write end closes on success.
  ::fcntl(channel[1], F_SETFD, FD_CLOEXEC);

  const pid_t pid = ::fork();
  if (pid < 0) {
    result.error = std::strerror(errno);
    ::close(channel[0]);
    ::close(channel[1]);
    return result;
  }
  if (pid == 0) {
    // Child: never returns.
    if (!options.cwd.empty() && ::chdir(options.cwd.c_str()) != 0) {
      const int code = errno;
      const ssize_t wrote = ::write(channel[1], &code, sizeof code);
      (void)wrote;
      ::_exit(127);
    }
    if (options.path.has_value()) {
      ::setenv("PATH", options.path->c_str(), 1);
    }
    for (const auto& [name, value] : options.env) {
      if (value.empty()) {
        ::unsetenv(name.c_str());
      } else {
        ::setenv(name.c_str(), value.c_str(), 1);
      }
    }
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (const std::string& arg : args) {
      argv.push_back(const_cast<char*>(arg.c_str()));
    }
    argv.push_back(nullptr);
    ::execvp(argv.front(), argv.data());
    const int code = errno;
    const ssize_t wrote = ::write(channel[1], &code, sizeof code);
    (void)wrote;
    ::_exit(127);
  }

  // Parent: end-of-file on the channel means `exec` worked.
  ::close(channel[1]);
  int child_errno = 0;
  const ssize_t read = ::read(channel[0], &child_errno, sizeof child_errno);
  ::close(channel[0]);
  if (read == static_cast<ssize_t>(sizeof child_errno) && child_errno != 0) {
    int status = 0;
    ::waitpid(pid, &status, 0);
    result.error = args.front() + ": " + std::strerror(child_errno);
    result.exit_code = 127;
    return result;
  }

  int status = 0;
  while (::waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) {
      result.error = std::strerror(errno);
      result.exit_code = 1;
      return result;
    }
  }
  if (WIFEXITED(status)) {
    result.exit_code = WEXITSTATUS(status);
  } else if (WIFSIGNALED(status)) {
    // The shell convention, which Node.js and `lined` use too.
    result.exit_code = 128 + WTERMSIG(status);
  } else {
    result.exit_code = 1;
  }
  return result;
#endif
}

}  // namespace linedx
