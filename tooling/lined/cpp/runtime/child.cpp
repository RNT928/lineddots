#include "child.h"

#include <cerrno>
#include <cstring>

#ifndef _WIN32
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace lined {
namespace {

struct Tracked {
  int id = 0;
  int pid = -1;
  int in_fd = -1;
  int out_fd = -1;
  int err_fd = -1;
  bool exited = false;
  int status = 0;
};

std::vector<Tracked> tracked;

Tracked* find(int id) {
  for (Tracked& child : tracked) {
    if (child.id == id) return &child;
  }
  return nullptr;
}

int exit_code(int status) {
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  return 0;
}

int exit_signal(int status) {
  if (WIFSIGNALED(status)) return WTERMSIG(status);
  return 0;
}

}  // namespace

#ifndef _WIN32

bool spawn_process(const SpawnOptions& options, SpawnedProcess* spawned, int* error_number) {
  int out_pipe[2] = {-1, -1};
  int err_pipe[2] = {-1, -1};
  int in_pipe[2] = {-1, -1};
  int status_pipe[2] = {-1, -1};
  const bool want_out = options.stdout_mode == Stdio::Pipe;
  const bool want_err = options.stderr_mode == Stdio::Pipe;
  const bool want_in = options.stdin_mode == Stdio::Pipe;
  if ((want_out && pipe(out_pipe) != 0) || (want_err && pipe(err_pipe) != 0) ||
      (want_in && pipe(in_pipe) != 0) || pipe(status_pipe) != 0) {
    *error_number = errno;
    for (int fd : {out_pipe[0], out_pipe[1], err_pipe[0], err_pipe[1], in_pipe[0], in_pipe[1],
                   status_pipe[0], status_pipe[1]}) {
      if (fd >= 0) close(fd);
    }
    return false;
  }
  // The read ends belong to the parent only; the child must not hold them open.
  for (int fd : {out_pipe[0], err_pipe[0], in_pipe[1], status_pipe[0]}) {
    if (fd >= 0) fcntl(fd, F_SETFD, FD_CLOEXEC);
  }
  // The child keeps the write end of the status pipe, and `exec` must close it,
  // so the parent's read ends at exec: an error number means exec failed.
  if (status_pipe[1] >= 0) fcntl(status_pipe[1], F_SETFD, FD_CLOEXEC);

  const pid_t pid = fork();
  if (pid < 0) {
    *error_number = errno;
    for (int fd : {out_pipe[0], out_pipe[1], err_pipe[0], err_pipe[1], in_pipe[0], in_pipe[1],
                   status_pipe[0], status_pipe[1]}) {
      if (fd >= 0) close(fd);
    }
    return false;
  }

  if (pid == 0) {
    if (options.detached) {
      setsid();
    }
    // The three standard streams: a pipe, our own, or /dev/null.
    if (want_out) {
      dup2(out_pipe[1], STDOUT_FILENO);
    } else if (options.stdout_mode == Stdio::Ignore) {
      const int quiet = open("/dev/null", O_WRONLY);
      if (quiet >= 0) {
        dup2(quiet, STDOUT_FILENO);
        close(quiet);
      }
    }
    if (want_err) {
      dup2(err_pipe[1], STDERR_FILENO);
    } else if (options.stderr_mode == Stdio::Ignore) {
      const int quiet = open("/dev/null", O_WRONLY);
      if (quiet >= 0) {
        dup2(quiet, STDERR_FILENO);
        close(quiet);
      }
    }
    if (want_in) {
      dup2(in_pipe[0], STDIN_FILENO);
    } else if (options.stdin_mode == Stdio::Ignore) {
      const int quiet = open("/dev/null", O_RDONLY);
      if (quiet >= 0) {
        dup2(quiet, STDIN_FILENO);
        close(quiet);
      }
    }
    for (int fd : {out_pipe[0], out_pipe[1], err_pipe[0], err_pipe[1], in_pipe[0], in_pipe[1],
                   status_pipe[0]}) {
      if (fd >= 0) close(fd);
    }
    if (!options.cwd.empty() && chdir(options.cwd.c_str()) != 0) {
      const int failed = errno;
      ssize_t ignored = write(status_pipe[1], &failed, sizeof(failed));
      (void)ignored;
      _exit(127);
    }
    std::vector<std::string> environment;
    char** environment_list = nullptr;
    if (options.has_env) {
      environment = options.env;
      environment_list = new char*[environment.size() + 1];
      for (size_t index = 0; index < environment.size(); ++index) {
        environment_list[index] = const_cast<char*>(environment[index].c_str());
      }
      environment_list[environment.size()] = nullptr;
    }
    std::vector<std::string> arguments;
    arguments.push_back(options.command);
    for (const std::string& argument : options.args) arguments.push_back(argument);
    std::vector<char*> argv;
    for (std::string& argument : arguments) argv.push_back(const_cast<char*>(argument.c_str()));
    argv.push_back(nullptr);
    if (environment_list != nullptr) {
      execvpe(options.command.c_str(), argv.data(), environment_list);
    } else {
      execvp(options.command.c_str(), argv.data());
    }
    const int failed = errno;
    ssize_t ignored = write(status_pipe[1], &failed, sizeof(failed));
    (void)ignored;
    _exit(127);
  }

  // The parent.
  if (out_pipe[1] >= 0) close(out_pipe[1]);
  if (err_pipe[1] >= 0) close(err_pipe[1]);
  if (in_pipe[0] >= 0) close(in_pipe[0]);
  close(status_pipe[1]);

  int failed = 0;
  ssize_t count = read(status_pipe[0], &failed, sizeof(failed));
  close(status_pipe[0]);
  if (count == static_cast<ssize_t>(sizeof(failed))) {
    int status = 0;
    waitpid(pid, &status, 0);
    if (out_pipe[0] >= 0) close(out_pipe[0]);
    if (err_pipe[0] >= 0) close(err_pipe[0]);
    if (in_pipe[1] >= 0) close(in_pipe[1]);
    *error_number = failed;
    return false;
  }

  for (int fd : {out_pipe[0], err_pipe[0], in_pipe[1]}) {
    if (fd >= 0) fcntl(fd, F_SETFL, O_NONBLOCK);
  }
  spawned->pid = pid;
  spawned->out_fd = out_pipe[0];
  spawned->err_fd = err_pipe[0];
  spawned->in_fd = in_pipe[1];
  return true;
}

void track_child(int id, const SpawnedProcess& spawned) {
  Tracked child;
  child.id = id;
  child.pid = spawned.pid;
  child.out_fd = spawned.out_fd;
  child.err_fd = spawned.err_fd;
  child.in_fd = spawned.in_fd;
  tracked.push_back(child);
}

void write_child_stdin(int id, const std::string& text, bool finish) {
  Tracked* child = find(id);
  if (child == nullptr || child->in_fd < 0) return;
  if (!text.empty()) {
    ssize_t ignored = write(child->in_fd, text.data(), text.size());
    (void)ignored;
  }
  if (finish) {
    close(child->in_fd);
    child->in_fd = -1;
  }
}

bool kill_child(int id, int signal_number) {
  Tracked* child = find(id);
  if (child == nullptr || child->exited) return false;
  if (child->in_fd >= 0) {
    close(child->in_fd);
    child->in_fd = -1;
  }
  return kill(child->pid, signal_number) == 0;
}

size_t live_children() { return tracked.size(); }

int wait_child(int pid) {
  int status = 0;
  waitpid(pid, &status, 0);
  return status;
}

int sleep_ceiling() { return 10; }

void pump_children(int timeout_ms,
                   const std::function<void(int, const std::string&, const std::string&)>& on_data,
                   const std::function<void(int, int, int)>& on_exit) {
  std::vector<pollfd> polls;
  std::vector<std::pair<int, std::string>> owners;
  for (const Tracked& child : tracked) {
    if (child.out_fd >= 0) {
      polls.push_back({child.out_fd, POLLIN, 0});
      owners.emplace_back(child.id, "stdout");
    }
    if (child.err_fd >= 0) {
      polls.push_back({child.err_fd, POLLIN, 0});
      owners.emplace_back(child.id, "stderr");
    }
  }
  if (!polls.empty()) {
    poll(polls.data(), static_cast<nfds_t>(polls.size()), timeout_ms);
  } else if (timeout_ms > 0) {
    poll(nullptr, 0, timeout_ms);
  }

  std::vector<std::string> closed;
  for (size_t index = 0; index < polls.size(); ++index) {
    if (polls[index].revents == 0) continue;
    char buffer[65536];
    const ssize_t count = read(polls[index].fd, buffer, sizeof(buffer));
    if (count > 0) {
      on_data(owners[index].first, owners[index].second, std::string(buffer, count));
    } else if (count == 0) {
      closed.push_back(owners[index].second + ":" + std::to_string(owners[index].first));
      close(polls[index].fd);
      for (Tracked& child : tracked) {
        if (child.id != owners[index].first) continue;
        if (owners[index].second == "stdout") child.out_fd = -1;
        if (owners[index].second == "stderr") child.err_fd = -1;
      }
    }
  }

  for (Tracked& child : tracked) {
    if (child.exited) continue;
    int status = 0;
    const pid_t reaped = waitpid(child.pid, &status, WNOHANG);
    if (reaped == child.pid) {
      child.exited = true;
      child.status = status;
    }
  }
  for (size_t index = 0; index < tracked.size();) {
    Tracked& child = tracked[index];
    if (child.exited && child.out_fd < 0 && child.err_fd < 0) {
      on_exit(child.id, exit_code(child.status), exit_signal(child.status));
      if (child.in_fd >= 0) close(child.in_fd);
      tracked.erase(tracked.begin() + static_cast<std::ptrdiff_t>(index));
      continue;
    }
    index += 1;
  }
}

#else

bool spawn_process(const SpawnOptions&, SpawnedProcess*, int* error_number) {
  *error_number = ENOSYS;
  return false;
}

void track_child(int, const SpawnedProcess&) {}
void write_child_stdin(int, const std::string&, bool) {}
bool kill_child(int, int) { return false; }
size_t live_children() { return 0; }
int wait_child(int) { return 0; }
int sleep_ceiling() { return 10; }
void pump_children(int, const std::function<void(int, const std::string&, const std::string&)>&,
                   const std::function<void(int, int, int)>&) {}

#endif

}  // namespace lined
