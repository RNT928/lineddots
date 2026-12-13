// Child processes: `node:child_process` runs a real program, with pipes.
//
// POSIX only for now. The parent keeps a read end of each pipe, never blocks on
// it, and reaps the child when it exits.
#pragma once

#include <functional>
#include <string>
#include <vector>

namespace lined {

enum class Stdio { Pipe, Inherit, Ignore };

struct SpawnOptions {
  std::string command;
  std::vector<std::string> args;
  std::string cwd;  // empty: the current directory
  bool has_env = false;
  std::vector<std::string> env;  // "NAME=value"
  Stdio stdin_mode = Stdio::Ignore;
  Stdio stdout_mode = Stdio::Pipe;
  Stdio stderr_mode = Stdio::Pipe;
  bool detached = false;
};

struct SpawnedProcess {
  int pid = -1;
  int in_fd = -1;
  int out_fd = -1;
  int err_fd = -1;
};

/// Starts the program. On failure returns false and puts `errno` in
/// `*error_number` (ENOENT for a missing binary, EACCES for one not executable).
bool spawn_process(const SpawnOptions& options, SpawnedProcess* spawned, int* error_number);

/// Takes ownership of the descriptors.
void track_child(int id, const SpawnedProcess& spawned);

void write_child_stdin(int id, const std::string& text, bool close);

/// Returns false when the child is gone.
bool kill_child(int id, int signal_number);

size_t live_children();

/// Blocks until the process ends and returns its wait status.
int wait_child(int pid);

/// Waits up to `timeout_ms` for output or an exit, then calls the matching
/// handler for each one. A handler may call back into the engine.
void pump_children(int timeout_ms,
                   const std::function<void(int, const std::string&, const std::string&)>& on_data,
                   const std::function<void(int, int, int)>& on_exit);

/// The number of milliseconds until the next moment worth checking.
int sleep_ceiling();

}  // namespace lined
