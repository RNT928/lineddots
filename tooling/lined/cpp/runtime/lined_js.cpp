// `lined-js`: Lined's own JavaScript runtime.
//
// The engine is QuickJS, vendored in `runtime/quickjs` (MIT, see its LICENSE).
// This file is our part: the module loader, `console`, `process`, `fs`, and the
// command line. It is a start, not a copy of Node.js.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <map>
#include <random>
#include <thread>

#include "child.h"
#include "crypto.h"

#ifndef _WIN32
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#ifdef _WIN32
#include <malloc.h>
#elif defined(__GLIBC__)
#include <malloc.h>
#endif
#include <fstream>
#ifndef _WIN32
#include <poll.h>
#include <sys/wait.h>
#endif
#include <iostream>
#include <optional>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

#include "quickjs/quickjs.h"

/// Our JavaScript standard library: `runtime/stdlib.cpp`.
extern const char* LINED_STDLIB_JS;

namespace fs = std::filesystem;

namespace {

/// Installed once, before any user code: the module cache and the per-module
/// `require`, bound to that module's directory.
constexpr const char* kPrelude = R"LINED(
globalThis.__lined_cache = Object.create(null);
function __lined_make_require(dir) {
  return function (spec) { return __lined_require(spec, dir); };
}
)LINED";

void print_exception(JSContext* ctx);
std::optional<fs::path> resolve_spec(const std::string& spec, const fs::path& from_dir);

std::string read_text(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

void set_global_flag(JSContext* ctx, const char* name, bool value) {
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, name, JS_NewBool(ctx, value));
  JS_FreeValue(ctx, global);
}

std::string to_text(JSContext* ctx, JSValueConst value) {
  const char* text = JS_ToCString(ctx, value);
  std::string out = text != nullptr ? text : "";
  JS_FreeCString(ctx, text);
  return out;
}

/// How `console.log` shows one value: strings as they are, the rest as JSON.
std::string shown(JSContext* ctx, JSValueConst value) {
  if (JS_IsUndefined(value)) {
    return "undefined";
  }
  if (JS_IsNull(value)) {
    return "null";
  }
  if (JS_IsString(value) || JS_IsNumber(value) || JS_IsBool(value)) {
    return to_text(ctx, value);
  }
  if (JS_IsFunction(ctx, value)) {
    return "[function]";
  }
  JSValue json = JS_JSONStringify(ctx, value, JS_UNDEFINED, JS_UNDEFINED);
  if (!JS_IsException(json) && !JS_IsUndefined(json)) {
    const std::string out = to_text(ctx, json);
    JS_FreeValue(ctx, json);
    return out;
  }
  if (JS_IsException(json)) {
    // Clear the pending exception: a value that cannot be shown is not an error.
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
  JS_FreeValue(ctx, json);
  return "[object]";
}

/// Calls one of the printers in the JavaScript standard library: `__lined_show`
/// keeps a string as it is, `__lined_inspect` quotes it.
std::string js_print(JSContext* ctx, const char* name, JSValueConst value, int column = 0) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue function = JS_GetPropertyStr(ctx, global, name);
  JS_FreeValue(ctx, global);
  if (!JS_IsFunction(ctx, function)) {
    JS_FreeValue(ctx, function);
    return shown(ctx, value);
  }
  JSValue arguments[2] = {value, JS_NewInt32(ctx, column)};
  JSValue printed = JS_Call(ctx, function, JS_UNDEFINED, 2, arguments);
  JS_FreeValue(ctx, arguments[1]);
  JS_FreeValue(ctx, function);
  if (JS_IsException(printed)) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return shown(ctx, value);
  }
  const std::string text = to_text(ctx, printed);
  JS_FreeValue(ctx, printed);
  return text;
}

JSValue console_print(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, bool to_error) {
  std::ostream& out = to_error ? std::cerr : std::cout;
  std::string line;
  for (int index = 0; index < argc; ++index) {
    if (index != 0) {
      line += " ";
    }
    // Node.js inspects each argument on its own, so the column stays 0.
    line += js_print(ctx, "__lined_show", argv[index]);
  }
  out << line << "\n";
  out.flush();
  return JS_UNDEFINED;
}

JSValue js_log(JSContext* ctx, JSValueConst this_value, int argc, JSValueConst* argv) {
  return console_print(ctx, this_value, argc, argv, false);
}

JSValue js_error(JSContext* ctx, JSValueConst this_value, int argc, JSValueConst* argv) {
  return console_print(ctx, this_value, argc, argv, true);
}

JSValue js_read_file(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "fs.readFileSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::ifstream input(path, std::ios::binary);
  if (!input) {
    return JS_ThrowTypeError(ctx, "ENOENT: no such file, open '%s'", path.c_str());
  }
  std::ostringstream text;
  text << input.rdbuf();
  const std::string data = text.str();
  return JS_NewStringLen(ctx, data.data(), data.size());
}

JSValue js_write_file(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "fs.writeFileSync needs a path and data");
  }
  const std::string path = to_text(ctx, argv[0]);
  const std::string data = to_text(ctx, argv[1]);
  std::ofstream output(path, std::ios::binary);
  if (!output) {
    return JS_ThrowTypeError(ctx, "ENOENT: cannot write '%s'", path.c_str());
  }
  output << data;
  output.close();
  return JS_UNDEFINED;
}

JSValue js_exists(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "fs.existsSync needs a path");
  }
  std::error_code code;
  const bool found = fs::exists(fs::path(to_text(ctx, argv[0])), code);
  return JS_NewBool(ctx, found);
}

// ---------------------------------------------------------------------------
// `child_process`
// ---------------------------------------------------------------------------

struct Captured {
  int status = 1;
  std::string output;
};

/// Runs `command` through the system shell and keeps what it prints.
Captured run_shell(const std::string& command) {
  Captured result;
  FILE* pipe = popen(command.c_str(), "r");
  if (pipe == nullptr) {
    result.output = "cannot start the shell";
    return result;
  }
  char buffer[4096];
  while (std::fgets(buffer, sizeof buffer, pipe) != nullptr) {
    result.output += buffer;
  }
  const int status = pclose(pipe);
#ifdef _WIN32
  result.status = status;
#else
  result.status = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
#endif
  return result;
}

std::string shell_quote(const std::string& text) {
#ifdef _WIN32
  return "\"" + text + "\"";
#else
  std::string out = "'";
  for (const char character : text) {
    if (character == '\'') {
      out += "'\\''";
    } else {
      out += character;
    }
  }
  return out + "'";
#endif
}

JSValue js_exec_sync(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "execSync needs a command");
  }
  const std::string command = to_text(ctx, argv[0]);
  const Captured result = run_shell(command);
  if (result.status != 0) {
    JSValue error = JS_NewError(ctx);
    JS_SetPropertyStr(ctx, error, "message",
                      JS_NewString(ctx, ("Command failed: " + command).c_str()));
    JS_SetPropertyStr(ctx, error, "status", JS_NewInt32(ctx, result.status));
    JS_SetPropertyStr(ctx, error, "stdout", JS_NewString(ctx, result.output.c_str()));
    return JS_Throw(ctx, error);
  }
  return JS_NewString(ctx, result.output.c_str());
}

JSValue js_spawn_sync(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "spawnSync needs a command");
  }
  std::string command = shell_quote(to_text(ctx, argv[0]));
  if (argc > 1) {
    JSValue length_value = JS_GetPropertyStr(ctx, argv[1], "length");
    int32_t length = 0;
    JS_ToInt32(ctx, &length, length_value);
    JS_FreeValue(ctx, length_value);
    for (int32_t index = 0; index < length; ++index) {
      JSValue argument = JS_GetPropertyUint32(ctx, argv[1], static_cast<uint32_t>(index));
      command += " " + shell_quote(to_text(ctx, argument));
      JS_FreeValue(ctx, argument);
    }
  }
  const Captured result = run_shell(command);
  JSValue out = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, out, "status", JS_NewInt32(ctx, result.status));
  JS_SetPropertyStr(ctx, out, "stdout", JS_NewString(ctx, result.output.c_str()));
  JS_SetPropertyStr(ctx, out, "stderr", JS_NewString(ctx, ""));
  JS_SetPropertyStr(ctx, out, "signal", JS_NULL);
  return out;
}

// ---------------------------------------------------------------------------
// `child_process`: real programs, real pipes
// ---------------------------------------------------------------------------

int next_child_id = 1;

const char* signal_name(int number) {
  switch (number) {
    case 1:
      return "SIGHUP";
    case 2:
      return "SIGINT";
    case 3:
      return "SIGQUIT";
    case 4:
      return "SIGILL";
    case 6:
      return "SIGABRT";
    case 8:
      return "SIGFPE";
    case 9:
      return "SIGKILL";
    case 11:
      return "SIGSEGV";
    case 13:
      return "SIGPIPE";
    case 14:
      return "SIGALRM";
    case 15:
      return "SIGTERM";
    default:
      return "SIGTERM";
  }
}

JSValue process_error(JSContext* ctx, const std::string& message, const char* code,
                      int error_number, const char* syscall_name, const std::string& path) {
  JSValue error = JS_NewError(ctx);
  JS_SetPropertyStr(ctx, error, "message", JS_NewString(ctx, message.c_str()));
  if (code != nullptr) {
    JS_SetPropertyStr(ctx, error, "code", JS_NewString(ctx, code));
  }
  JS_SetPropertyStr(ctx, error, "errno", JS_NewInt32(ctx, -error_number));
  if (syscall_name != nullptr) {
    JS_SetPropertyStr(ctx, error, "syscall", JS_NewString(ctx, syscall_name));
  }
  if (!path.empty()) {
    JS_SetPropertyStr(ctx, error, "path", JS_NewString(ctx, path.c_str()));
  }
  return JS_Throw(ctx, error);
}

std::vector<std::string> string_array(JSContext* ctx, JSValueConst value) {
  std::vector<std::string> out;
  if (JS_IsUndefined(value) || JS_IsNull(value)) {
    return out;
  }
  JSValue length_value = JS_GetPropertyStr(ctx, value, "length");
  int32_t length = 0;
  JS_ToInt32(ctx, &length, length_value);
  JS_FreeValue(ctx, length_value);
  for (int32_t index = 0; index < length; ++index) {
    JSValue item = JS_GetPropertyUint32(ctx, value, static_cast<uint32_t>(index));
    out.push_back(to_text(ctx, item));
    JS_FreeValue(ctx, item);
  }
  return out;
}

lined::Stdio read_stdio(JSContext* ctx, JSValueConst stdio, uint32_t index, lined::Stdio fallback) {
  if (JS_IsUndefined(stdio) || JS_IsNull(stdio)) {
    return fallback;
  }
  JSValue value = JS_GetPropertyUint32(ctx, stdio, index);
  const std::string mode = to_text(ctx, value);
  JS_FreeValue(ctx, value);
  if (mode == "pipe") return lined::Stdio::Pipe;
  if (mode == "inherit") return lined::Stdio::Inherit;
  return lined::Stdio::Ignore;
}

/// `__lined_spawn(command, args, cwd, env, stdio, detached)`. Returns
/// `{ pid, id }`; on failure throws with Node.js's `code` and `errno`.
JSValue js_child_spawn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "spawn needs a command");
  }
  lined::SpawnOptions options;
  options.command = to_text(ctx, argv[0]);
  if (argc > 1) {
    options.args = string_array(ctx, argv[1]);
  }
  if (argc > 2) {
    options.cwd = to_text(ctx, argv[2]);
  }
  if (argc > 3 && !JS_IsNull(argv[3]) && !JS_IsUndefined(argv[3])) {
    options.has_env = true;
    options.env = string_array(ctx, argv[3]);
  }
  options.stdin_mode = read_stdio(ctx, argc > 4 ? argv[4] : JS_UNDEFINED, 0, lined::Stdio::Ignore);
  options.stdout_mode = read_stdio(ctx, argc > 4 ? argv[4] : JS_UNDEFINED, 1, lined::Stdio::Pipe);
  options.stderr_mode = read_stdio(ctx, argc > 4 ? argv[4] : JS_UNDEFINED, 2, lined::Stdio::Pipe);
  if (argc > 5) {
    options.detached = JS_ToBool(ctx, argv[5]) > 0;
  }
  lined::SpawnedProcess spawned;
  int error_number = 0;
  if (!lined::spawn_process(options, &spawned, &error_number)) {
    std::string problem = "spawn " + options.command + " " +
                          (error_number == ENOENT ? "ENOENT" : error_number == EACCES ? "EACCES"
                                                                                     : "EUNKNOWN");
    const char* code = error_number == ENOENT ? "ENOENT"
                       : error_number == EACCES ? "EACCES"
                                                : "UNKNOWN";
    return process_error(ctx, problem, code, error_number,
                         ("spawn " + options.command).c_str(), options.command);
  }
  const int id = next_child_id++;
  lined::track_child(id, spawned);
  JSValue out = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, out, "pid", JS_NewInt32(ctx, spawned.pid));
  JS_SetPropertyStr(ctx, out, "id", JS_NewInt32(ctx, id));
  return out;
}

JSValue js_child_kill(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_NewBool(ctx, false);
  }
  int32_t id = 0;
  JS_ToInt32(ctx, &id, argv[0]);
  int number = 15;
  if (argc > 1) {
    const std::string name = to_text(ctx, argv[1]);
    if (name == "SIGKILL") number = 9;
    if (name == "SIGINT") number = 2;
    if (name == "SIGHUP") number = 1;
    if (name == "SIGTERM" || name.empty()) number = 15;
  }
  return JS_NewBool(ctx, lined::kill_child(id, number));
}

JSValue js_child_stdin(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 3) {
    return JS_UNDEFINED;
  }
  int32_t id = 0;
  JS_ToInt32(ctx, &id, argv[0]);
  lined::write_child_stdin(id, to_text(ctx, argv[1]), JS_ToBool(ctx, argv[2]) > 0);
  return JS_UNDEFINED;
}

/// `__lined_exec_file_sync(command, args, cwd, env, timeoutMs)`: runs the
/// program, waits, and returns its stdout. Throws as Node.js throws.
JSValue js_exec_file_sync(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "execFileSync needs a command");
  }
  lined::SpawnOptions options;
  options.command = to_text(ctx, argv[0]);
  if (argc > 1) {
    options.args = string_array(ctx, argv[1]);
  }
  if (argc > 2) {
    options.cwd = to_text(ctx, argv[2]);
  }
  if (argc > 3 && !JS_IsNull(argv[3]) && !JS_IsUndefined(argv[3])) {
    options.has_env = true;
    options.env = string_array(ctx, argv[3]);
  }
  options.stdin_mode = lined::Stdio::Ignore;
  options.stdout_mode = lined::Stdio::Pipe;
  options.stderr_mode = lined::Stdio::Pipe;
  lined::SpawnedProcess spawned;
  int error_number = 0;
  if (!lined::spawn_process(options, &spawned, &error_number)) {
    const std::string problem = "spawnSync " + options.command + " " +
                                (error_number == ENOENT ? "ENOENT" : "EACCES");
    const char* code = error_number == ENOENT ? "ENOENT" : "EACCES";
    return process_error(ctx, problem, code, error_number,
                         ("spawnSync " + options.command).c_str(), options.command);
  }
  std::string out;
  std::string err;
  bool out_open = spawned.out_fd >= 0;
  bool err_open = spawned.err_fd >= 0;
  while (out_open || err_open) {
    struct pollfd polls[2] = {{spawned.out_fd, POLLIN, 0}, {spawned.err_fd, POLLIN, 0}};
    poll(polls, 2, 1000);
    for (int index = 0; index < 2; ++index) {
      if (polls[index].fd < 0 || polls[index].revents == 0) continue;
      char buffer[65536];
      const ssize_t count = read(polls[index].fd, buffer, sizeof(buffer));
      if (count > 0) {
        (index == 0 ? out : err).append(buffer, static_cast<size_t>(count));
      } else {
        close(polls[index].fd);
        if (index == 0) {
          spawned.out_fd = -1;
          out_open = false;
        } else {
          spawned.err_fd = -1;
          err_open = false;
        }
      }
    }
  }
  const int status = lined::wait_child(spawned.pid);
  if (WIFEXITED(status) && WEXITSTATUS(status) == 0) {
    return JS_NewString(ctx, out.c_str());
  }
  // Node.js writes the child's stderr through to ours when the call throws.
  if (!err.empty()) {
    std::fwrite(err.data(), 1, err.size(), stderr);
    std::fflush(stderr);
  }
  std::string command_line = options.command;
  for (const std::string& argument : options.args) command_line += " " + argument;
  std::string message = "Command failed: " + command_line + "\n" + err;
  JSValue error = JS_NewError(ctx);
  JS_SetPropertyStr(ctx, error, "message", JS_NewString(ctx, message.c_str()));
  if (WIFEXITED(status)) {
    JS_SetPropertyStr(ctx, error, "status", JS_NewInt32(ctx, WEXITSTATUS(status)));
    JS_SetPropertyStr(ctx, error, "signal", JS_NULL);
  } else {
    JS_SetPropertyStr(ctx, error, "status", JS_NULL);
    JS_SetPropertyStr(ctx, error, "signal", JS_NewString(ctx, signal_name(WTERMSIG(status))));
  }
  JS_SetPropertyStr(ctx, error, "stdout", JS_NewString(ctx, out.c_str()));
  JS_SetPropertyStr(ctx, error, "stderr", JS_NewString(ctx, err.c_str()));
  return JS_Throw(ctx, error);
}

// ---------------------------------------------------------------------------
// `util`
// ---------------------------------------------------------------------------

JSValue js_util_format(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_NewString(ctx, "");
  }
  const std::string format = to_text(ctx, argv[0]);
  std::string out;
  int next = 1;
  for (size_t index = 0; index < format.size(); ++index) {
    const char character = format[index];
    if (character != '%' || index + 1 >= format.size()) {
      out += character;
      continue;
    }
    const char kind = format[index + 1];
    if (kind == '%') {
      out += '%';
      index += 1;
      continue;
    }
    if (next >= argc) {
      out += character;
      continue;
    }
    if (kind == 's' || kind == 'd' || kind == 'i' || kind == 'f' || kind == 'j') {
      out += kind == 'j' ? shown(ctx, argv[next]) : to_text(ctx, argv[next]);
      next += 1;
      index += 1;
      continue;
    }
    out += character;
  }
  for (int index = next; index < argc; ++index) {
    out += " " + js_print(ctx, "__lined_show", argv[index]);
  }
  return JS_NewString(ctx, out.c_str());
}

JSValue js_util_inspect(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_NewString(ctx, "undefined");
  }
  return JS_NewString(ctx, js_print(ctx, "__lined_inspect", argv[0]).c_str());
}

// ---------------------------------------------------------------------------
// `crypto`: the hashes this repository uses
// ---------------------------------------------------------------------------

JSValue js_crypto_digest(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "The digest needs an algorithm and data");
  }
  const std::string algorithm = to_text(ctx, argv[0]);
  const std::string data = to_text(ctx, argv[1]);
  if (!lined::hash_known(algorithm)) {
    return JS_ThrowTypeError(ctx, "Digest method not supported");
  }
  const std::string bytes = lined::hash_bytes(algorithm, data);
  JSValue out = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, out, "hex", JS_NewString(ctx, lined::hex_text(bytes).c_str()));
  JS_SetPropertyStr(ctx, out, "base64", JS_NewString(ctx, lined::base64_text(bytes).c_str()));
  return out;
}

JSValue js_crypto_hmac(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 3) {
    return JS_ThrowTypeError(ctx, "The HMAC needs an algorithm, a key and data");
  }
  const std::string algorithm = to_text(ctx, argv[0]);
  const std::string key = to_text(ctx, argv[1]);
  const std::string data = to_text(ctx, argv[2]);
  if (!lined::hash_known(algorithm)) {
    return JS_ThrowTypeError(ctx, "Digest method not supported");
  }
  const std::string bytes = lined::hmac_bytes(algorithm, key, data);
  JSValue out = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, out, "hex", JS_NewString(ctx, lined::hex_text(bytes).c_str()));
  JS_SetPropertyStr(ctx, out, "base64", JS_NewString(ctx, lined::base64_text(bytes).c_str()));
  return out;
}

/// `__lined_random_bytes(count)` gives random bytes as hex text.
JSValue js_random_bytes(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  int32_t count = 0;
  if (argc > 0) {
    JS_ToInt32(ctx, &count, argv[0]);
  }
  if (count < 0) {
    return JS_ThrowRangeError(ctx, "The size must be a positive number");
  }
  std::random_device device;
  std::string bytes;
  bytes.reserve(static_cast<size_t>(count));
  for (int32_t index = 0; index < count; ++index) {
    bytes.push_back(static_cast<char>(static_cast<unsigned char>(device())));
  }
  return JS_NewString(ctx, lined::hex_text(bytes).c_str());
}

JSValue js_random_uuid(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  std::random_device device;
  unsigned char bytes[16];
  for (unsigned char& byte : bytes) {
    byte = static_cast<unsigned char>(device());
  }
  bytes[6] = static_cast<unsigned char>((bytes[6] & 0x0f) | 0x40);
  bytes[8] = static_cast<unsigned char>((bytes[8] & 0x3f) | 0x80);
  const std::string digits = lined::hex_text(std::string(bytes, bytes + 16));
  const std::string uuid = digits.substr(0, 8) + "-" + digits.substr(8, 4) + "-" +
                           digits.substr(12, 4) + "-" + digits.substr(16, 4) + "-" +
                           digits.substr(20, 12);
  return JS_NewString(ctx, uuid.c_str());
}

// ---------------------------------------------------------------------------
// `os`
// ---------------------------------------------------------------------------

#ifndef _WIN32

struct AddressEntry {
  std::string address;
  std::string netmask;
  std::string family;
  bool internal = false;
};

std::map<std::string, std::vector<AddressEntry>> list_addresses() {
  std::map<std::string, std::vector<AddressEntry>> found;
  struct ifaddrs* list = nullptr;
  if (getifaddrs(&list) != 0) {
    return found;
  }
  for (struct ifaddrs* entry = list; entry != nullptr; entry = entry->ifa_next) {
    if (entry->ifa_addr == nullptr || entry->ifa_name == nullptr) {
      continue;
    }
    const int family = entry->ifa_addr->sa_family;
    if (family != AF_INET && family != AF_INET6) {
      continue;
    }
    const void* address = family == AF_INET
                              ? static_cast<const void*>(&reinterpret_cast<const sockaddr_in*>(
                                                             entry->ifa_addr)->sin_addr)
                              : static_cast<const void*>(&reinterpret_cast<const sockaddr_in6*>(
                                                             entry->ifa_addr)->sin6_addr);
    char text[INET6_ADDRSTRLEN] = {};
    if (inet_ntop(family, address, text, sizeof text) == nullptr) {
      continue;
    }
    AddressEntry item;
    item.address = text;
    item.family = family == AF_INET ? "IPv4" : "IPv6";
    item.internal = (entry->ifa_flags & IFF_LOOPBACK) != 0;
    if (entry->ifa_netmask != nullptr) {
      const void* mask = family == AF_INET
                             ? static_cast<const void*>(&reinterpret_cast<const sockaddr_in*>(
                                                            entry->ifa_netmask)->sin_addr)
                             : static_cast<const void*>(&reinterpret_cast<const sockaddr_in6*>(
                                                            entry->ifa_netmask)->sin6_addr);
      char mask_text[INET6_ADDRSTRLEN] = {};
      if (inet_ntop(family, mask, mask_text, sizeof mask_text) != nullptr) {
        item.netmask = mask_text;
      }
    }
    found[entry->ifa_name].push_back(item);
  }
  freeifaddrs(list);
  return found;
}

#endif

JSValue js_network_interfaces(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  JSValue object = JS_NewObject(ctx);
#ifndef _WIN32
  for (const auto& [name, entries] : list_addresses()) {
    JSValue array = JS_NewArray(ctx);
    for (size_t index = 0; index < entries.size(); ++index) {
      JSValue item = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, item, "address", JS_NewString(ctx, entries[index].address.c_str()));
      JS_SetPropertyStr(ctx, item, "netmask", JS_NewString(ctx, entries[index].netmask.c_str()));
      JS_SetPropertyStr(ctx, item, "family", JS_NewString(ctx, entries[index].family.c_str()));
      JS_SetPropertyStr(ctx, item, "internal", JS_NewBool(ctx, entries[index].internal));
      JS_SetPropertyUint32(ctx, array, static_cast<uint32_t>(index), item);
    }
    JS_SetPropertyStr(ctx, object, name.c_str(), array);
  }
#endif
  return object;
}

JSValue js_hostname(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  char name[256] = {};
#ifndef _WIN32
  if (gethostname(name, sizeof name - 1) != 0) {
    name[0] = '\0';
  }
#endif
  return JS_NewString(ctx, name);
}

JSValue js_platform(JSContext* ctx, JSValueConst, int, JSValueConst*) {
#if defined(_WIN32)
  return JS_NewString(ctx, "win32");
#elif defined(__APPLE__)
  return JS_NewString(ctx, "darwin");
#elif defined(__linux__)
  return JS_NewString(ctx, "linux");
#else
  return JS_NewString(ctx, "unknown");
#endif
}

JSValue js_tmpdir(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  const std::string text = fs::temp_directory_path().string();
  return JS_NewString(ctx, text.c_str());
}

JSValue js_homedir(JSContext* ctx, JSValueConst, int, JSValueConst*) {
#if defined(_WIN32)
  const char* home = std::getenv("USERPROFILE");
#else
  const char* home = std::getenv("HOME");
#endif
  return JS_NewString(ctx, home != nullptr ? home : "");
}

// ---------------------------------------------------------------------------
// File system: the sync calls, and promises over the same code
// ---------------------------------------------------------------------------

const char* error_text(const char* code) {
  const std::string name = code;
  if (name == "ENOENT") return "no such file or directory";
  if (name == "EEXIST") return "file already exists";
  if (name == "ENOTDIR") return "not a directory";
  if (name == "EISDIR") return "illegal operation on a directory";
  if (name == "EACCES") return "permission denied";
  return "operation failed";
}

int32_t error_number(const char* code) {
  const std::string name = code;
  if (name == "ENOENT") return -2;
  if (name == "EEXIST") return -17;
  if (name == "ENOTDIR") return -20;
  if (name == "EISDIR") return -21;
  if (name == "EACCES") return -13;
  return -1;
}

/// The shape Node.js gives: `code`, `errno`, `syscall`, `path`, and a message.
JSValue fs_error(JSContext* ctx, const char* code, const char* syscall,
                 const std::string& path) {
  JSValue error = JS_NewError(ctx);
  const std::string message = std::string(code) + ": " + error_text(code) + ", " + syscall +
                              " '" + path + "'";
  JS_SetPropertyStr(ctx, error, "message", JS_NewString(ctx, message.c_str()));
  JS_SetPropertyStr(ctx, error, "code", JS_NewString(ctx, code));
  JS_SetPropertyStr(ctx, error, "errno", JS_NewInt32(ctx, error_number(code)));
  JS_SetPropertyStr(ctx, error, "syscall", JS_NewString(ctx, syscall));
  JS_SetPropertyStr(ctx, error, "path", JS_NewString(ctx, path.c_str()));
  return JS_Throw(ctx, error);
}

/// Reading a directory. Node.js reports `read` as the call, carries no path, and
/// says no more than this, so we copy it exactly.
JSValue fs_error_read_directory(JSContext* ctx) {
  JSValue error = JS_NewError(ctx);
  JS_SetPropertyStr(ctx, error, "message",
                    JS_NewString(ctx, "EISDIR: illegal operation on a directory, read"));
  JS_SetPropertyStr(ctx, error, "code", JS_NewString(ctx, "EISDIR"));
  JS_SetPropertyStr(ctx, error, "errno", JS_NewInt32(ctx, -21));
  JS_SetPropertyStr(ctx, error, "syscall", JS_NewString(ctx, "read"));
  return JS_Throw(ctx, error);
}

JSValue call_global(JSContext* ctx, const char* name, int argc, JSValueConst* argv) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue function = JS_GetPropertyStr(ctx, global, name);
  JS_FreeValue(ctx, global);
  JSValue result = JS_Call(ctx, function, JS_UNDEFINED, argc, argv);
  JS_FreeValue(ctx, function);
  return result;
}

JSValue dirent_value(JSContext* ctx, const fs::path& path) {
  std::error_code code;
  const fs::file_status status = fs::symlink_status(path, code);
  const char* kind = "other";
  if (fs::is_regular_file(status)) {
    kind = "file";
  } else if (fs::is_directory(status)) {
    kind = "dir";
  } else if (fs::is_symlink(status)) {
    kind = "link";
  }
  JSValue arguments[2] = {JS_NewString(ctx, path.filename().string().c_str()),
                          JS_NewString(ctx, kind)};
  JSValue out = call_global(ctx, "__lined_dirent", 2, arguments);
  JS_FreeValue(ctx, arguments[0]);
  JS_FreeValue(ctx, arguments[1]);
  return out;
}

bool option_flag(JSContext* ctx, JSValueConst options, const char* name) {
  if (!JS_IsObject(options)) {
    return false;
  }
  JSValue value = JS_GetPropertyStr(ctx, options, name);
  const bool on = JS_ToBool(ctx, value) > 0;
  JS_FreeValue(ctx, value);
  return on;
}

std::string option_text(JSContext* ctx, JSValueConst options, const char* name) {
  if (JS_IsString(options)) {
    return to_text(ctx, options);
  }
  if (!JS_IsObject(options)) {
    return "";
  }
  JSValue value = JS_GetPropertyStr(ctx, options, name);
  std::string text;
  if (JS_IsString(value)) {
    text = to_text(ctx, value);
  }
  JS_FreeValue(ctx, value);
  return text;
}

JSValue js_stream_write(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc > 0) {
    const std::string text = to_text(ctx, argv[0]);
    std::cout.write(text.data(), static_cast<std::streamsize>(text.size()));
    std::cout.flush();
  }
  return JS_TRUE;
}

JSValue js_stream_write_error(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc > 0) {
    const std::string text = to_text(ctx, argv[0]);
    std::cerr.write(text.data(), static_cast<std::streamsize>(text.size()));
    std::cerr.flush();
  }
  return JS_TRUE;
}

JSValue js_fs_read(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "readFileSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (fs::is_directory(path, code)) {
    return fs_error_read_directory(ctx);
  }
  std::ifstream input(path, std::ios::binary);
  if (!input) {
    return fs_error(ctx, "ENOENT", "open", path);
  }
  std::ostringstream text;
  text << input.rdbuf();
  const std::string data = text.str();
  return JS_NewStringLen(ctx, data.data(), data.size());
}

JSValue js_fs_write(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "writeFileSync needs a path and data");
  }
  const std::string path = to_text(ctx, argv[0]);
  const std::string data = to_text(ctx, argv[1]);
  std::string flag = option_text(ctx, argc > 2 ? argv[2] : JS_UNDEFINED, "flag");
  if (flag.empty() && argc > 2 && JS_IsString(argv[2])) {
    flag = "";
  }
  std::error_code code;
  if (fs::is_directory(path, code)) {
    return fs_error(ctx, "EISDIR", "open", path);
  }
  std::ofstream output(path,
                       flag == "a" ? (std::ios::binary | std::ios::app) : std::ios::binary);
  if (!output) {
    return fs_error(ctx, "ENOENT", "open", path);
  }
  output << data;
  output.close();
  return JS_UNDEFINED;
}

JSValue js_fs_readdir(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "readdirSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (!fs::exists(path, code)) {
    return fs_error(ctx, "ENOENT", "scandir", path);
  }
  if (!fs::is_directory(path, code)) {
    return fs_error(ctx, "ENOTDIR", "scandir", path);
  }
  const bool with_types = argc > 1 && option_flag(ctx, argv[1], "withFileTypes");
  JSValue out = JS_NewArray(ctx);
  uint32_t index = 0;
  std::vector<fs::path> entries;
  for (const fs::directory_entry& entry : fs::directory_iterator(path, code)) {
    entries.push_back(entry.path());
  }
  std::sort(entries.begin(), entries.end());
  for (const fs::path& entry : entries) {
    JS_SetPropertyUint32(ctx, out, index++,
                         with_types ? dirent_value(ctx, entry)
                                    : JS_NewString(ctx, entry.filename().string().c_str()));
  }
  return out;
}

JSValue js_fs_mkdir(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "mkdirSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  const bool recursive = argc > 1 && option_flag(ctx, argv[1], "recursive");
  std::error_code code;
  if (recursive) {
    fs::create_directories(path, code);
    if (code) {
      return fs_error(ctx, "ENOENT", "mkdir", path);
    }
    return JS_UNDEFINED;
  }
  if (fs::exists(path, code)) {
    return fs_error(ctx, "EEXIST", "mkdir", path);
  }
  fs::create_directory(path, code);
  if (code) {
    return fs_error(ctx, "ENOENT", "mkdir", path);
  }
  return JS_UNDEFINED;
}

/// The three times of a file in milliseconds, as Node.js reports them.
void file_time_ms(const std::string& path, double& atime_ms, double& mtime_ms,
                  double& ctime_ms) {
#if defined(_WIN32)
  std::error_code code;
  const auto written = fs::last_write_time(path, code);
  mtime_ms = ctime_ms = atime_ms =
      code ? 0
           : std::chrono::duration<double, std::milli>(
                 written.time_since_epoch() - fs::file_time_type::clock::now().time_since_epoch() +
                 std::chrono::system_clock::now().time_since_epoch())
                 .count();
#else
  struct ::stat info {};
  if (::stat(path.c_str(), &info) != 0) {
    return;
  }
  atime_ms = static_cast<double>(info.st_atim.tv_sec) * 1000.0 +
             static_cast<double>(info.st_atim.tv_nsec) / 1000000.0;
  mtime_ms = static_cast<double>(info.st_mtim.tv_sec) * 1000.0 +
             static_cast<double>(info.st_mtim.tv_nsec) / 1000000.0;
  ctime_ms = static_cast<double>(info.st_ctim.tv_sec) * 1000.0 +
             static_cast<double>(info.st_ctim.tv_nsec) / 1000000.0;
#endif
}

JSValue js_fs_stat(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "statSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (!fs::exists(path, code)) {
    return fs_error(ctx, "ENOENT", "stat", path);
  }
  const fs::file_status status = fs::status(path, code);
  const char* kind = "other";
  if (fs::is_regular_file(status)) {
    kind = "file";
  } else if (fs::is_directory(status)) {
    kind = "dir";
  }
  const uintmax_t size = fs::file_size(path, code);
  double atime_ms = 0;
  double mtime_ms = 0;
  double ctime_ms = 0;
  file_time_ms(path, atime_ms, mtime_ms, ctime_ms);
  JSValue arguments[5] = {JS_NewFloat64(ctx, code ? 0 : static_cast<double>(size)),
                          JS_NewString(ctx, kind), JS_NewFloat64(ctx, mtime_ms),
                          JS_NewFloat64(ctx, ctime_ms), JS_NewFloat64(ctx, atime_ms)};
  JSValue out = call_global(ctx, "__lined_stat", 5, arguments);
  for (JSValue& argument : arguments) {
    JS_FreeValue(ctx, argument);
  }
  return out;
}

JSValue js_fs_rm(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "rmSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  const bool recursive = argc > 1 && option_flag(ctx, argv[1], "recursive");
  const bool force = argc > 1 && option_flag(ctx, argv[1], "force");
  std::error_code code;
  if (!fs::exists(path, code)) {
    if (force) {
      return JS_UNDEFINED;
    }
    // Node.js reports `lstat` for a path that is not there.
    return fs_error(ctx, "ENOENT", "lstat", path);
  }
  if (fs::is_directory(path, code) && !recursive) {
    return fs_error(ctx, "EISDIR", "rm", path);
  }
  fs::remove_all(path, code);
  if (code) {
    return fs_error(ctx, "EACCES", "rm", path);
  }
  return JS_UNDEFINED;
}

JSValue js_fs_access(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "accessSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (!fs::exists(path, code)) {
    return fs_error(ctx, "ENOENT", "access", path);
  }
  return JS_UNDEFINED;
}

JSValue js_fs_copy(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "copyFileSync needs a source and a destination");
  }
  const std::string from = to_text(ctx, argv[0]);
  const std::string to = to_text(ctx, argv[1]);
  std::error_code code;
  if (!fs::exists(from, code)) {
    return fs_error(ctx, "ENOENT", "copyfile", from);
  }
  fs::copy_file(from, to, fs::copy_options::overwrite_existing, code);
  if (code) {
    return fs_error(ctx, "ENOENT", "copyfile", from);
  }
  return JS_UNDEFINED;
}

JSValue js_fs_realpath(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "realpathSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (!fs::exists(path, code)) {
    return fs_error(ctx, "ENOENT", "realpath", path);
  }
  const fs::path real = fs::weakly_canonical(path, code);
  return JS_NewString(ctx, real.string().c_str());
}

JSValue js_fs_unlink(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "unlinkSync needs a path");
  }
  const std::string path = to_text(ctx, argv[0]);
  std::error_code code;
  if (!fs::exists(path, code)) {
    return fs_error(ctx, "ENOENT", "unlink", path);
  }
  fs::remove(path, code);
  return JS_UNDEFINED;
}

/// Runs one of the file calls and returns a promise: what Node.js gives here.
JSValue promised(JSContext* ctx, JSValue (*call)(JSContext*, JSValueConst, int, JSValueConst*),
                 int argc, JSValueConst* argv) {
  JSValue result = call(ctx, JS_UNDEFINED, argc, argv);
  JSValue resolving[2];
  JSValue promise = JS_NewPromiseCapability(ctx, resolving);
  if (JS_IsException(result)) {
    JSValue reason = JS_GetException(ctx);
    JS_FreeValue(ctx, result);
    JSValue ignored = JS_Call(ctx, resolving[1], JS_UNDEFINED, 1, &reason);
    JS_FreeValue(ctx, ignored);
    JS_FreeValue(ctx, reason);
  } else {
    JSValue ignored = JS_Call(ctx, resolving[0], JS_UNDEFINED, 1, &result);
    JS_FreeValue(ctx, ignored);
    JS_FreeValue(ctx, result);
  }
  JS_FreeValue(ctx, resolving[0]);
  JS_FreeValue(ctx, resolving[1]);
  return promise;
}

JSValue js_fsp_read(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_read, argc, argv);
}
JSValue js_fsp_write(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_write, argc, argv);
}
JSValue js_fsp_readdir(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_readdir, argc, argv);
}
JSValue js_fsp_mkdir(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_mkdir, argc, argv);
}
JSValue js_fsp_stat(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_stat, argc, argv);
}
JSValue js_fsp_rm(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_rm, argc, argv);
}
JSValue js_fsp_access(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return promised(ctx, js_fs_access, argc, argv);
}

// ---------------------------------------------------------------------------
// `require.resolve`
// ---------------------------------------------------------------------------

JSValue js_resolve(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "resolve needs a specifier and a directory");
  }
  const std::string spec = to_text(ctx, argv[0]);
  const std::string dir = to_text(ctx, argv[1]);
  const std::optional<fs::path> found = resolve_spec(spec, dir);
  if (!found.has_value()) {
    return JS_ThrowInternalError(ctx, "Cannot find module '%s'", spec.c_str());
  }
  return JS_NewString(ctx, found->string().c_str());
}

JSValue js_exit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  int32_t code = 0;
  if (argc > 0) {
    JS_ToInt32(ctx, &code, argv[0]);
  }
  std::cout.flush();
  std::cerr.flush();
  std::exit(code);
}

// ---------------------------------------------------------------------------
// `path`
// ---------------------------------------------------------------------------

constexpr const char* kSeparator =
#ifdef _WIN32
    "\\";
#else
    "/";
#endif

std::string join_paths(JSContext* ctx, int argc, JSValueConst* argv) {
  fs::path out;
  for (int index = 0; index < argc; ++index) {
    const std::string part = to_text(ctx, argv[index]);
    if (!part.empty()) {
      out /= fs::path(part);
    }
  }
  return out.lexically_normal().string();
}

JSValue js_path_join(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return JS_NewString(ctx, join_paths(ctx, argc, argv).c_str());
}

JSValue js_path_dirname(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "path.dirname needs a path");
  }
  const std::string name = fs::path(to_text(ctx, argv[0])).parent_path().string();
  return JS_NewString(ctx, name.empty() ? "." : name.c_str());
}

JSValue js_path_basename(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "path.basename needs a path");
  }
  std::string name = fs::path(to_text(ctx, argv[0])).filename().string();
  if (argc > 1) {
    const std::string suffix = to_text(ctx, argv[1]);
    if (!suffix.empty() && name.size() > suffix.size() &&
        name.compare(name.size() - suffix.size(), suffix.size(), suffix) == 0) {
      name.resize(name.size() - suffix.size());
    }
  }
  return JS_NewString(ctx, name.c_str());
}

JSValue js_path_normalize(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "path.normalize needs a path");
  }
  const std::string text = fs::path(to_text(ctx, argv[0])).lexically_normal().string();
  return JS_NewString(ctx, text.empty() ? "." : text.c_str());
}

JSValue js_path_relative(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "path.relative needs two paths");
  }
  std::error_code code;
  const fs::path from = fs::absolute(to_text(ctx, argv[0]), code).lexically_normal();
  const fs::path to = fs::absolute(to_text(ctx, argv[1]), code).lexically_normal();
  fs::path relative = to.lexically_relative(from);
  const std::string text = relative.empty() || relative == "." ? "" : relative.string();
  return JS_NewString(ctx, text.c_str());
}

JSValue js_path_extname(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "path.extname needs a path");
  }
  return JS_NewString(ctx, fs::path(to_text(ctx, argv[0])).extension().string().c_str());
}

JSValue js_path_resolve(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  std::error_code code;
  const fs::path absolute = fs::absolute(fs::path(join_paths(ctx, argc, argv)), code);
  const std::string text = absolute.lexically_normal().string();
  return JS_NewString(ctx, text.c_str());
}

JSValue js_path_is_absolute(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "path.isAbsolute needs a path");
  }
  return JS_NewBool(ctx, fs::path(to_text(ctx, argv[0])).is_absolute());
}

// ---------------------------------------------------------------------------
// Timers
// ---------------------------------------------------------------------------

struct Timer {
  int32_t id = 0;
  std::chrono::steady_clock::time_point due;
  /// Milliseconds for a repeating timer, 0 for one shot.
  int32_t interval = 0;
  JSValue callback = JS_UNDEFINED;
  /// The extra arguments, as an array, or `undefined`.
  JSValue arguments = JS_UNDEFINED;
};

/// One context per process, so one list of timers.
std::vector<Timer> timers;
int32_t next_timer_id = 1;

JSValue make_timer(JSContext* ctx, int argc, JSValueConst* argv, bool repeating) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "a timer needs a function");
  }
  int32_t delay = 0;
  if (argc > 1) {
    JS_ToInt32(ctx, &delay, argv[1]);
  }
  if (delay < 0) {
    delay = 0;
  }
  Timer timer;
  timer.id = next_timer_id++;
  timer.due = std::chrono::steady_clock::now() + std::chrono::milliseconds(delay);
  timer.interval = repeating ? (delay > 0 ? delay : 1) : 0;
  timer.callback = JS_DupValue(ctx, argv[0]);
  if (argc > 2) {
    JSValue extras = JS_NewArray(ctx);
    for (int index = 2; index < argc; ++index) {
      JS_SetPropertyUint32(ctx, extras, static_cast<uint32_t>(index - 2),
                           JS_DupValue(ctx, argv[index]));
    }
    timer.arguments = extras;
  }
  timers.push_back(timer);
  return JS_NewInt32(ctx, timer.id);
}

JSValue js_set_timeout(JSContext* ctx, JSValueConst this_value, int argc, JSValueConst* argv) {
  return make_timer(ctx, argc, argv, false);
}

JSValue js_set_interval(JSContext* ctx, JSValueConst this_value, int argc, JSValueConst* argv) {
  return make_timer(ctx, argc, argv, true);
}

JSValue js_clear_timer(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_UNDEFINED;
  }
  int32_t id = 0;
  JS_ToInt32(ctx, &id, argv[0]);
  for (size_t index = 0; index < timers.size(); ++index) {
    if (timers[index].id == id) {
      JS_FreeValue(ctx, timers[index].callback);
      JS_FreeValue(ctx, timers[index].arguments);
      timers.erase(timers.begin() + static_cast<std::ptrdiff_t>(index));
      break;
    }
  }
  return JS_UNDEFINED;
}

/// Runs one timer. With `only_due`, it returns without sleeping when the next
/// timer is not due yet.
int run_timer_step(JSContext* ctx, bool only_due, bool* ran) {
  *ran = false;
  if (timers.empty()) {
    return 0;
  }
  size_t next = 0;
  for (size_t index = 1; index < timers.size(); ++index) {
    if (timers[index].due < timers[next].due) {
      next = index;
    }
  }
  const auto now = std::chrono::steady_clock::now();
  if (timers[next].due > now) {
    if (only_due) {
      return 0;
    }
    std::this_thread::sleep_until(timers[next].due);
  }
  const Timer timer = timers[next];
  if (timer.interval > 0) {
    timers[next].due = timer.due + std::chrono::milliseconds(timer.interval);
  } else {
    timers.erase(timers.begin() + static_cast<std::ptrdiff_t>(next));
  }

  std::vector<JSValue> arguments;
  if (!JS_IsUndefined(timer.arguments)) {
    JSValue length_value = JS_GetPropertyStr(ctx, timer.arguments, "length");
    int32_t length = 0;
    JS_ToInt32(ctx, &length, length_value);
    JS_FreeValue(ctx, length_value);
    for (int32_t index = 0; index < length; ++index) {
      arguments.push_back(JS_GetPropertyUint32(ctx, timer.arguments, static_cast<uint32_t>(index)));
    }
  }

  JSValue result = JS_Call(ctx, timer.callback, JS_UNDEFINED, static_cast<int>(arguments.size()),
                           arguments.data());
  for (JSValue& argument : arguments) {
    JS_FreeValue(ctx, argument);
  }
  const bool failed = JS_IsException(result);
  JS_FreeValue(ctx, result);
  JS_FreeValue(ctx, timer.callback);
  JS_FreeValue(ctx, timer.arguments);
  *ran = true;
  if (failed) {
    print_exception(ctx);
    return 1;
  }
  return 0;
}

/// Runs the timers in due order, after the entry module. A repeating timer that
/// never stops is cut off after 10,000 runs, so the process cannot hang forever.
int run_timers(JSContext* ctx) {
  int runs = 0;
  while (!timers.empty() && runs < 10000) {
    bool ran = false;
    if (run_timer_step(ctx, false, &ran) != 0) {
      return 1;
    }
    runs += 1;
  }
  return 0;
}

std::optional<fs::path> resolve_spec(const std::string& spec, const fs::path& from_dir) {
  const auto file = [](const fs::path& candidate) -> std::optional<fs::path> {
    std::error_code code;
    if (!fs::is_regular_file(candidate, code)) {
      return std::nullopt;
    }
    const fs::path real = fs::weakly_canonical(candidate, code);
    return code ? candidate : real;
  };
  const fs::path base = from_dir / spec;
  if (auto hit = file(base)) {
    return hit;
  }
  for (const char* extension : {".js", ".mjs", ".cjs", ".json"}) {
    if (auto hit = file(fs::path(base.string() + extension))) {
      return hit;
    }
  }
  for (const char* index : {"index.js", "index.json", "index.mjs"}) {
    if (auto hit = file(base / index)) {
      return hit;
    }
  }

  // A bare name: walk up for `node_modules/<name>`, then read `main`.
  const bool bare = !spec.empty() && spec[0] != '.' && spec[0] != '/' && spec[0] != '\\' &&
                    spec.find(':') == std::string::npos;
  if (bare) {
    fs::path directory = fs::absolute(from_dir);
    while (true) {
      const fs::path package = directory / "node_modules" / spec;
      if (auto hit = file(package)) {
        return hit;
      }
      for (const char* extension : {".js", ".json"}) {
        if (auto hit = file(fs::path(package.string() + extension))) {
          return hit;
        }
      }
      for (const char* index : {"index.js", "index.json"}) {
        if (auto hit = file(package / index)) {
          return hit;
        }
      }
      if (const auto manifest = file(package / "package.json")) {
        const std::string text = read_text(*manifest);
        for (const char* key : {"main", "module"}) {
          const std::string needle = std::string("\"") + key + "\"";
          const size_t position = text.find(needle);
          if (position == std::string::npos) {
            continue;
          }
          const size_t colon = text.find(':', position + needle.size());
          const size_t quote = colon == std::string::npos ? std::string::npos : text.find('"', colon);
          if (quote == std::string::npos) {
            continue;
          }
          const size_t close = text.find('"', quote + 1);
          if (close == std::string::npos) {
            continue;
          }
          if (auto hit = file(package / text.substr(quote + 1, close - quote - 1))) {
            return hit;
          }
        }
      }
      if (!directory.has_parent_path() || directory.parent_path() == directory) {
        return std::nullopt;
      }
      directory = directory.parent_path();
    }
  }
  return std::nullopt;
}

JSValue load_module(JSContext* ctx, const fs::path& path);

// ---------------------------------------------------------------------------
// `import` and `export`: the engine does the work, we resolve the names.
// ---------------------------------------------------------------------------

/// The names each built-in module exports. `nullopt` means "not a built-in".
std::optional<std::string> builtin_exports(const std::string& name) {
  if (name == "fs") {
    return "readFileSync writeFileSync existsSync readdirSync mkdirSync statSync "
           "rmSync copyFileSync realpathSync unlinkSync accessSync";
  }
  if (name == "path") {
    return "join dirname basename extname normalize relative resolve isAbsolute sep delimiter";
  }
  if (name == "os") {
    return "networkInterfaces hostname platform tmpdir homedir";
  }
  if (name == "child_process") {
    return "execSync spawnSync execFileSync spawn";
  }
  if (name == "util") {
    return "format inspect isDeepStrictEqual";
  }
  if (name == "assert") {
    return "ok equal notEqual strictEqual notStrictEqual deepEqual notDeepEqual deepStrictEqual "
           "notDeepStrictEqual throws doesNotThrow fail ifError strict";
  }
  if (name == "assert/strict") {
    return "ok equal notEqual strictEqual notStrictEqual deepEqual notDeepEqual deepStrictEqual "
           "notDeepStrictEqual throws doesNotThrow fail ifError";
  }
  if (name == "url") {
    return "URL URLSearchParams fileURLToPath pathToFileURL";
  }
  if (name == "module") {
    return "createRequire builtinModules isBuiltin";
  }
  if (name == "fs/promises") {
    return "readFile writeFile readdir mkdir stat rm access";
  }
  if (name == "crypto") {
    return "createHash createHmac randomUUID randomBytes timingSafeEqual";
  }
  return std::nullopt;
}

/// `node:fs` and the rest become a small module over the global object.
/// A `file://` URL for a path, with the escapes a URL needs.
std::string file_url(const fs::path& path) {
  std::string out = "file://";
  for (const char character : path.string()) {
    if (character == ' ') {
      out += "%20";
    } else if (character == '%') {
      out += "%25";
    } else if (character == '#') {
      out += "%23";
    } else if (character == '?') {
      out += "%3F";
    } else {
      out += character;
    }
  }
  return out;
}

/// A `#!` line is only legal at the very start, and the prologue goes before
/// the source, so drop it.
std::string strip_shebang(std::string source) {
  if (source.rfind("#!", 0) == 0) {
    const size_t end = source.find('\n');
    source = end == std::string::npos ? std::string() : source.substr(end + 1);
  }
  return source;
}

/// The engine does not fill `import.meta.url`; the module name does.
std::string module_prologue(const std::string& url) {
  return "import.meta.url = \"" + url + "\";\n";
}

std::string builtin_module_source(const std::string& name, const std::string& names) {
  std::string source =
      "const __b = globalThis.__lined_builtins[\"" + name + "\"];\nexport default __b;\n";
  size_t begin = 0;
  while (begin < names.size()) {
    const size_t end = names.find(' ', begin);
    const std::string word = names.substr(begin, end == std::string::npos ? end : end - begin);
    if (!word.empty()) {
      source += "export const " + word + " = __b." + word + ";\n";
    }
    if (end == std::string::npos) {
      break;
    }
    begin = end + 1;
  }
  return source;
}

/// Compiles one module for the engine. The engine resolves a relative specifier
/// against the importing module's path, and this resolves what is left: the
/// extension, an `index` file, `node_modules`, and JSON.
JSModuleDef* load_module_source(JSContext* ctx, const char* name, void*) {
  if (name == nullptr) {
    return nullptr;
  }
  const std::string requested = name;
  std::string builtin = requested;
  if (builtin.rfind("node:", 0) == 0) {
    builtin = builtin.substr(5);
  }
  std::string filename = requested;
  std::string source;
  if (const std::optional<std::string> names = builtin_exports(builtin)) {
    source = builtin_module_source(builtin, *names);
    filename = "<" + requested + ">";
  } else {
    const std::optional<fs::path> found = resolve_spec(requested, fs::current_path());
    if (!found.has_value()) {
      JS_ThrowInternalError(ctx, "cannot find module '%s'", requested.c_str());
      return nullptr;
    }
    filename = found->string();
    source = read_text(filename);
    if (found->extension() == ".json") {
      source = "export default " + source + ";";
    } else if (found->extension() == ".cjs") {
      // An `import` of a CommonJS file gets its `module.exports` as the default.
      source = "const __exports = __lined_require(\"" + found->string() + "\", \"" +
               found->parent_path().string() + "\");\nexport default __exports;\n";
    } else {
      source = module_prologue(file_url(*found)) + strip_shebang(source);
    }
  }
  JSValue compiled = JS_Eval(ctx, source.c_str(), source.size(), filename.c_str(),
                             JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
  if (JS_IsException(compiled)) {
    return nullptr;
  }
  JSModuleDef* module = reinterpret_cast<JSModuleDef*>(JS_VALUE_GET_PTR(compiled));
  JS_FreeValue(ctx, compiled);
  return module;
}

void on_rejection(JSContext* ctx, JSValueConst, JSValueConst reason, bool handled, void* opaque) {
  if (handled) {
    return;
  }
  std::cerr << "Unhandled promise rejection: " << shown(ctx, reason) << "\n";
  if (opaque != nullptr) {
    *static_cast<bool*>(opaque) = true;
  }
}

bool module_failed = false;

JSValue js_report_rejection(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  module_failed = true;
  if (argc > 0) {
    JSValue text = JS_ToString(ctx, argv[0]);
    const char* message = JS_ToCString(ctx, text);
    std::cerr << (message != nullptr ? message : "uncaught error") << "\n";
    JS_FreeCString(ctx, message);
    JS_FreeValue(ctx, text);
  }
  return JS_UNDEFINED;
}

/// Runs a `.mjs` entry as a module, then drains the job queue so top-level
/// `await` finishes its work.
int run_module_entry(JSContext* ctx, JSRuntime* rt, const fs::path& entry) {
  const std::string source = module_prologue(file_url(entry)) + strip_shebang(read_text(entry));
  JSValue compiled =
      JS_Eval(ctx, source.c_str(), source.size(), entry.string().c_str(),
              JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
  if (JS_IsException(compiled)) {
    print_exception(ctx);
    return 1;
  }
  // Node.js adds its module-entry frames to a stack while the synchronous part
  // of the module runs, and drops them once an `await` resumes it.
  set_global_flag(ctx, "__lined_module_entry", true);
  // `JS_EvalFunction` takes ownership of the compiled module.
  JSValue promise = JS_EvalFunction(ctx, compiled);
  set_global_flag(ctx, "__lined_module_entry", false);
  if (JS_IsException(promise)) {
    print_exception(ctx);
    return 1;
  }

  // Catch a failure of the module itself: a rejected entry promise must end the
  // run, not disappear with the queue.
  JSValue catch_function = JS_GetPropertyStr(ctx, promise, "catch");
  JSValue handler = JS_NewCFunction(ctx, js_report_rejection, "catch", 1);
  JSValue chained = JS_Call(ctx, catch_function, promise, 1, &handler);
  JS_FreeValue(ctx, chained);
  JS_FreeValue(ctx, handler);
  JS_FreeValue(ctx, catch_function);

  JSContext* job_context = nullptr;
  while (JS_ExecutePendingJob(rt, &job_context) > 0) {
  }
  JS_FreeValue(ctx, promise);
  return module_failed ? 1 : 0;
}

bool child_failed = false;

/// Asks the JavaScript side to deliver one child-process event.
void call_child_handler(JSContext* ctx, const char* name, int argc, JSValueConst* argv) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue handler = JS_GetPropertyStr(ctx, global, name);
  JS_FreeValue(ctx, global);
  if (JS_IsFunction(ctx, handler)) {
    JSValue result = JS_Call(ctx, handler, JS_UNDEFINED, argc, argv);
    if (JS_IsException(result)) {
      print_exception(ctx);
      child_failed = true;
    }
    JS_FreeValue(ctx, result);
  }
  JS_FreeValue(ctx, handler);
}

/// Waits up to `timeout_ms` for child output, then hands every event to the
/// JavaScript side. That call can queue promise jobs, so the caller drains them.
void child_pump(JSContext* ctx, int timeout_ms) {
  lined::pump_children(
      timeout_ms,
      [ctx](int id, const std::string& stream, const std::string& text) {
        JSValue arguments[3] = {JS_NewInt32(ctx, id),
                                JS_NewString(ctx, stream.c_str()),
                                JS_NewString(ctx, text.c_str())};
        call_child_handler(ctx, "__lined_child_event", 3, arguments);
        for (JSValue& argument : arguments) {
          JS_FreeValue(ctx, argument);
        }
      },
      [ctx](int id, int code, int signal_number) {
        // Node.js reports a signalled child as `(null, 'SIGTERM')`, not a code.
        JSValue arguments[3] = {JS_NewInt32(ctx, id),
                                signal_number == 0 ? JS_NewInt32(ctx, code) : JS_NULL,
                                signal_number == 0
                                    ? JS_NULL
                                    : JS_NewString(ctx, signal_name(signal_number))};
        call_child_handler(ctx, "__lined_child_exit", 3, arguments);
        for (JSValue& argument : arguments) {
          JS_FreeValue(ctx, argument);
        }
      });
}

/// The event loop: promise jobs, child processes and timers, until nothing is
/// left to wait for.
int run_event_loop(JSContext* ctx, JSRuntime* rt) {
  for (;;) {
    JSContext* job_context = nullptr;
    while (JS_ExecutePendingJob(rt, &job_context) > 0) {
    }
    if (module_failed || child_failed) {
      return 1;
    }
    if (lined::live_children() > 0) {
      child_pump(ctx, lined::sleep_ceiling());
      bool ran = false;
      if (run_timer_step(ctx, true, &ran) != 0) {
        return 1;
      }
      continue;
    }
    if (!timers.empty()) {
      if (run_timers(ctx) != 0) {
        return 1;
      }
      continue;
    }
    break;
  }
  return 0;
}

/// `require(spec, dir)`: resolve from the module's directory and load it.
JSValue js_require(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "require needs a specifier and a directory");
  }
  const std::string spec = to_text(ctx, argv[0]);
  const std::string dir = to_text(ctx, argv[1]);
  // The modules we ship ourselves: the same objects as the globals.
  std::string builtin_name = spec;
  if (builtin_name.rfind("node:", 0) == 0) {
    builtin_name = builtin_name.substr(5);
  }
  if (builtin_exports(builtin_name).has_value()) {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue builtins = JS_GetPropertyStr(ctx, global, "__lined_builtins");
    JSValue builtin = JS_GetPropertyStr(ctx, builtins, builtin_name.c_str());
    JS_FreeValue(ctx, builtins);
    JS_FreeValue(ctx, global);
    return builtin;
  }
  const std::optional<fs::path> resolved = resolve_spec(spec, dir);
  if (!resolved.has_value()) {
    return JS_ThrowInternalError(ctx, "Cannot find module '%s'", spec.c_str());
  }
  return load_module(ctx, *resolved);
}

/// Runs one module and returns its `exports`. The cache is filled before the body
/// runs, so two modules that import each other see the other's first exports.
JSValue load_module(JSContext* ctx, const fs::path& path) {
  const std::string key = path.string();
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue cache = JS_GetPropertyStr(ctx, global, "__lined_cache");
  JSValue known = JS_GetPropertyStr(ctx, cache, key.c_str());
  if (!JS_IsUndefined(known)) {
    JS_FreeValue(ctx, cache);
    JS_FreeValue(ctx, global);
    return known;
  }
  JS_FreeValue(ctx, known);

  const std::string source = read_text(path);
  if (path.extension() == ".json") {
    JSValue parsed = JS_ParseJSON(ctx, source.c_str(), source.size(), path.c_str());
    if (!JS_IsException(parsed)) {
      JS_SetPropertyStr(ctx, cache, key.c_str(), JS_DupValue(ctx, parsed));
    }
    JS_FreeValue(ctx, cache);
    JS_FreeValue(ctx, global);
    return parsed;
  }

  // A function body: `import`/`export` are not read yet, CommonJS is.
  const std::string wrapped =
      "(function (module, exports, require, __dirname) {\n" + source + "\n})";
  JSValue function = JS_Eval(ctx, wrapped.c_str(), wrapped.size(), path.c_str(),
                             JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(function)) {
    JS_FreeValue(ctx, cache);
    JS_FreeValue(ctx, global);
    return function;
  }

  JSValue module = JS_NewObject(ctx);
  JSValue exports = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, module, "exports", JS_DupValue(ctx, exports));
  JS_SetPropertyStr(ctx, cache, key.c_str(), JS_DupValue(ctx, exports));

  JSValue maker = JS_GetPropertyStr(ctx, global, "__lined_make_require");
  JSValue directory = JS_NewString(ctx, path.parent_path().string().c_str());
  JSValue require = JS_Call(ctx, maker, JS_UNDEFINED, 1, &directory);
  JS_FreeValue(ctx, maker);

  JSValue arguments[4] = {module, exports, require, directory};
  JSValue result = JS_Call(ctx, function, JS_UNDEFINED, 4, arguments);
  const bool failed = JS_IsException(result);
  JS_FreeValue(ctx, result);

  JSValue final_exports = JS_EXCEPTION;
  if (!failed) {
    final_exports = JS_GetPropertyStr(ctx, module, "exports");
    if (!JS_IsException(final_exports)) {
      JS_SetPropertyStr(ctx, cache, key.c_str(), JS_DupValue(ctx, final_exports));
    }
  }

  JS_FreeValue(ctx, function);
  JS_FreeValue(ctx, module);
  JS_FreeValue(ctx, exports);
  JS_FreeValue(ctx, require);
  JS_FreeValue(ctx, directory);
  JS_FreeValue(ctx, cache);
  JS_FreeValue(ctx, global);
  return final_exports;
}

void print_exception(JSContext* ctx) {
  JSValue exception = JS_GetException(ctx);
  std::string text;
  if (JS_IsObject(exception)) {
    JSValue name = JS_GetPropertyStr(ctx, exception, "name");
    JSValue message = JS_GetPropertyStr(ctx, exception, "message");
    if (!JS_IsUndefined(name) || !JS_IsUndefined(message)) {
      text = to_text(ctx, name) + " " + to_text(ctx, message);
    }
    JS_FreeValue(ctx, name);
    JS_FreeValue(ctx, message);
    JSValue stack = JS_GetPropertyStr(ctx, exception, "stack");
    if (!JS_IsUndefined(stack)) {
      const std::string frames = to_text(ctx, stack);
      if (!frames.empty()) {
        text += "\n" + frames;
      }
    }
    JS_FreeValue(ctx, stack);
  }
  if (text.empty()) {
    JSValue printed = JS_ToString(ctx, exception);
    text = to_text(ctx, printed);
    JS_FreeValue(ctx, printed);
  }
  std::cerr << text << "\n";
  JS_FreeValue(ctx, exception);
}

void usage() {
  std::cerr << "Usage: lined-js <file.js> [arguments...]\n"
               "\n"
               "Saves its module cache in memory only. It reads CommonJS modules,\n"
               "JSON files and `fs`, `console` and `process`. It does not read\n"
               "TypeScript, `import` statements, or the network.\n";
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2 || std::strcmp(argv[1], "-h") == 0 || std::strcmp(argv[1], "--help") == 0) {
    usage();
    return argc < 2 ? 2 : 0;
  }

  std::error_code code;
  const fs::path entry = fs::weakly_canonical(fs::absolute(argv[1], code), code);
  if (code || !fs::is_regular_file(entry, code)) {
    std::cerr << "lined-js: cannot read " << argv[1] << "\n";
    return 2;
  }

  JSRuntime* runtime = JS_NewRuntime();
  if (runtime == nullptr) {
    std::cerr << "lined-js: cannot start the JavaScript engine\n";
    return 2;
  }
  JSContext* ctx = JS_NewContext(runtime);
  if (ctx == nullptr) {
    std::cerr << "lined-js: cannot start the JavaScript engine\n";
    JS_FreeRuntime(runtime);
    return 2;
  }
  JS_SetMaxStackSize(runtime, 1024 * 1024);
  // The engine's own name resolution handles relative specifiers; the loader
  // finishes the job: extension, `index`, `node_modules`, JSON.
  JS_SetModuleLoaderFunc(runtime, nullptr, load_module_source, nullptr);

  JSValue global = JS_GetGlobalObject(ctx);

  JSValue console = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, console, "log", JS_NewCFunction(ctx, js_log, "log", 1));
  JS_SetPropertyStr(ctx, console, "info", JS_NewCFunction(ctx, js_log, "info", 1));
  JS_SetPropertyStr(ctx, console, "warn", JS_NewCFunction(ctx, js_error, "warn", 1));
  JS_SetPropertyStr(ctx, console, "error", JS_NewCFunction(ctx, js_error, "error", 1));
  JS_SetPropertyStr(ctx, global, "console", console);

  JSValue process = JS_NewObject(ctx);
  JSValue arguments = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, arguments, 0, JS_NewString(ctx, "lined"));
  JS_SetPropertyUint32(ctx, arguments, 1, JS_NewString(ctx, entry.string().c_str()));
  for (int index = 2; index < argc; ++index) {
    JS_SetPropertyUint32(ctx, arguments, static_cast<uint32_t>(index),
                         JS_NewString(ctx, argv[index]));
  }
  JS_SetPropertyStr(ctx, process, "argv", arguments);
#ifdef _WIN32
  JS_SetPropertyStr(ctx, process, "pid", JS_NewInt32(ctx, static_cast<int32_t>(_getpid())));
#else
  JS_SetPropertyStr(ctx, process, "pid", JS_NewInt32(ctx, static_cast<int32_t>(getpid())));
#endif
  JSValue environment = JS_NewObject(ctx);
#ifdef _WIN32
  for (char** entry = _environ; entry != nullptr && *entry != nullptr; ++entry) {
#else
  for (char** entry = environ; entry != nullptr && *entry != nullptr; ++entry) {
#endif
    const std::string pair = *entry;
    const size_t equals = pair.find('=');
    if (equals == std::string::npos) {
      continue;
    }
    JS_SetPropertyStr(ctx, environment, pair.substr(0, equals).c_str(),
                      JS_NewString(ctx, pair.substr(equals + 1).c_str()));
  }
  JS_SetPropertyStr(ctx, process, "env", environment);
  JS_SetPropertyStr(ctx, process, "exit", JS_NewCFunction(ctx, js_exit, "exit", 1));
  JS_SetPropertyStr(
      ctx, process, "cwd",
      JS_NewCFunction(ctx, [](JSContext* inner, JSValueConst, int, JSValueConst*) -> JSValue {
        return JS_NewString(inner, fs::current_path().string().c_str());
      }, "cwd", 0));
  JSValue stdout_object = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, stdout_object, "write",
                    JS_NewCFunction(ctx, js_stream_write, "write", 1));
  JSValue stderr_object = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, stderr_object, "write",
                    JS_NewCFunction(ctx, js_stream_write_error, "write", 1));
  JS_SetPropertyStr(ctx, process, "stdout", stdout_object);
  JS_SetPropertyStr(ctx, process, "stderr", stderr_object);
  JS_SetPropertyStr(ctx, global, "process", process);

  JSValue file_system = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, file_system, "readFileSync",
                    JS_NewCFunction(ctx, js_read_file, "readFileSync", 1));
  JS_SetPropertyStr(ctx, file_system, "writeFileSync",
                    JS_NewCFunction(ctx, js_write_file, "writeFileSync", 2));
  JS_SetPropertyStr(ctx, file_system, "existsSync",
                    JS_NewCFunction(ctx, js_exists, "existsSync", 1));
  JS_SetPropertyStr(ctx, file_system, "readFileSync",
                    JS_NewCFunction(ctx, js_fs_read, "readFileSync", 1));
  JS_SetPropertyStr(ctx, file_system, "writeFileSync",
                    JS_NewCFunction(ctx, js_fs_write, "writeFileSync", 2));
  JS_SetPropertyStr(ctx, file_system, "readdirSync",
                    JS_NewCFunction(ctx, js_fs_readdir, "readdirSync", 1));
  JS_SetPropertyStr(ctx, file_system, "mkdirSync",
                    JS_NewCFunction(ctx, js_fs_mkdir, "mkdirSync", 1));
  JS_SetPropertyStr(ctx, file_system, "statSync",
                    JS_NewCFunction(ctx, js_fs_stat, "statSync", 1));
  JS_SetPropertyStr(ctx, file_system, "rmSync", JS_NewCFunction(ctx, js_fs_rm, "rmSync", 1));
  JS_SetPropertyStr(ctx, file_system, "accessSync",
                    JS_NewCFunction(ctx, js_fs_access, "accessSync", 1));
  JS_SetPropertyStr(ctx, file_system, "copyFileSync",
                    JS_NewCFunction(ctx, js_fs_copy, "copyFileSync", 2));
  JS_SetPropertyStr(ctx, file_system, "realpathSync",
                    JS_NewCFunction(ctx, js_fs_realpath, "realpathSync", 1));
  JS_SetPropertyStr(ctx, file_system, "unlinkSync",
                    JS_NewCFunction(ctx, js_fs_unlink, "unlinkSync", 1));
  JS_SetPropertyStr(ctx, global, "fs", file_system);

  JSValue fs_promises = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, fs_promises, "readFile",
                    JS_NewCFunction(ctx, js_fsp_read, "readFile", 1));
  JS_SetPropertyStr(ctx, fs_promises, "writeFile",
                    JS_NewCFunction(ctx, js_fsp_write, "writeFile", 2));
  JS_SetPropertyStr(ctx, fs_promises, "readdir",
                    JS_NewCFunction(ctx, js_fsp_readdir, "readdir", 1));
  JS_SetPropertyStr(ctx, fs_promises, "mkdir",
                    JS_NewCFunction(ctx, js_fsp_mkdir, "mkdir", 1));
  JS_SetPropertyStr(ctx, fs_promises, "stat",
                    JS_NewCFunction(ctx, js_fsp_stat, "stat", 1));
  JS_SetPropertyStr(ctx, fs_promises, "rm", JS_NewCFunction(ctx, js_fsp_rm, "rm", 1));
  JS_SetPropertyStr(ctx, fs_promises, "access",
                    JS_NewCFunction(ctx, js_fsp_access, "access", 1));
  JS_SetPropertyStr(ctx, global, "fs_promises", fs_promises);

  JSValue path = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, path, "join", JS_NewCFunction(ctx, js_path_join, "join", 1));
  JS_SetPropertyStr(ctx, path, "dirname", JS_NewCFunction(ctx, js_path_dirname, "dirname", 1));
  JS_SetPropertyStr(ctx, path, "basename", JS_NewCFunction(ctx, js_path_basename, "basename", 1));
  JS_SetPropertyStr(ctx, path, "extname", JS_NewCFunction(ctx, js_path_extname, "extname", 1));
  JS_SetPropertyStr(ctx, path, "normalize",
                    JS_NewCFunction(ctx, js_path_normalize, "normalize", 1));
  JS_SetPropertyStr(ctx, path, "relative", JS_NewCFunction(ctx, js_path_relative, "relative", 2));
  JS_SetPropertyStr(ctx, path, "resolve", JS_NewCFunction(ctx, js_path_resolve, "resolve", 1));
  JS_SetPropertyStr(ctx, path, "isAbsolute",
                    JS_NewCFunction(ctx, js_path_is_absolute, "isAbsolute", 1));
  JS_SetPropertyStr(ctx, path, "sep", JS_NewString(ctx, kSeparator));
#ifdef _WIN32
  JS_SetPropertyStr(ctx, path, "delimiter", JS_NewString(ctx, ";"));
#else
  JS_SetPropertyStr(ctx, path, "delimiter", JS_NewString(ctx, ":"));
#endif
  JS_SetPropertyStr(ctx, global, "path", path);

  JSValue os = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, os, "networkInterfaces",
                    JS_NewCFunction(ctx, js_network_interfaces, "networkInterfaces", 0));
  JS_SetPropertyStr(ctx, os, "hostname", JS_NewCFunction(ctx, js_hostname, "hostname", 0));
  JS_SetPropertyStr(ctx, os, "platform", JS_NewCFunction(ctx, js_platform, "platform", 0));
  JS_SetPropertyStr(ctx, os, "tmpdir", JS_NewCFunction(ctx, js_tmpdir, "tmpdir", 0));
  JS_SetPropertyStr(ctx, os, "homedir", JS_NewCFunction(ctx, js_homedir, "homedir", 0));
  JS_SetPropertyStr(ctx, global, "os", os);

  JSValue child_process = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, child_process, "execSync",
                    JS_NewCFunction(ctx, js_exec_sync, "execSync", 1));
  JS_SetPropertyStr(ctx, child_process, "spawnSync",
                    JS_NewCFunction(ctx, js_spawn_sync, "spawnSync", 1));
  JS_SetPropertyStr(ctx, global, "child_process", child_process);

  JSValue util = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, util, "format", JS_NewCFunction(ctx, js_util_format, "format", 1));
  JS_SetPropertyStr(ctx, util, "inspect", JS_NewCFunction(ctx, js_util_inspect, "inspect", 1));
  JS_SetPropertyStr(ctx, global, "util", util);

  JSValue builtins = JS_NewObject(ctx);
  JSValue global_now = JS_GetGlobalObject(ctx);
  for (const char* name : {"fs", "path", "os", "child_process", "util"}) {
    JSValue value = JS_GetPropertyStr(ctx, global_now, name);
    JS_SetPropertyStr(ctx, builtins, name, value);
  }
  {
    JSValue promises = JS_GetPropertyStr(ctx, global_now, "fs_promises");
    JS_SetPropertyStr(ctx, builtins, "fs/promises", promises);
  }
  JS_FreeValue(ctx, global_now);
  JS_SetPropertyStr(ctx, global, "__lined_builtins", builtins);

  JS_SetPropertyStr(ctx, global, "setTimeout", JS_NewCFunction(ctx, js_set_timeout, "setTimeout", 2));
  JS_SetPropertyStr(ctx, global, "setInterval",
                    JS_NewCFunction(ctx, js_set_interval, "setInterval", 2));
  JS_SetPropertyStr(ctx, global, "clearTimeout",
                    JS_NewCFunction(ctx, js_clear_timer, "clearTimeout", 1));
  JS_SetPropertyStr(ctx, global, "clearInterval",
                    JS_NewCFunction(ctx, js_clear_timer, "clearInterval", 1));

  JS_SetPropertyStr(ctx, global, "__lined_spawn",
                    JS_NewCFunction(ctx, js_child_spawn, "__lined_spawn", 6));
  JS_SetPropertyStr(ctx, global, "__lined_child_kill",
                    JS_NewCFunction(ctx, js_child_kill, "__lined_child_kill", 2));
  JS_SetPropertyStr(ctx, global, "__lined_child_stdin",
                    JS_NewCFunction(ctx, js_child_stdin, "__lined_child_stdin", 3));
  JS_SetPropertyStr(ctx, global, "__lined_exec_file_sync",
                    JS_NewCFunction(ctx, js_exec_file_sync, "__lined_exec_file_sync", 5));
  JS_SetPropertyStr(ctx, global, "__lined_hash",
                    JS_NewCFunction(ctx, js_crypto_digest, "__lined_hash", 2));
  JS_SetPropertyStr(ctx, global, "__lined_hmac",
                    JS_NewCFunction(ctx, js_crypto_hmac, "__lined_hmac", 3));
  JS_SetPropertyStr(ctx, global, "__lined_random_bytes",
                    JS_NewCFunction(ctx, js_random_bytes, "__lined_random_bytes", 1));
  JS_SetPropertyStr(ctx, global, "__lined_random_uuid",
                    JS_NewCFunction(ctx, js_random_uuid, "__lined_random_uuid", 0));
  JS_SetPropertyStr(ctx, global, "__lined_require",
                    JS_NewCFunction(ctx, js_require, "__lined_require", 2));
  JS_SetPropertyStr(ctx, global, "__lined_resolve",
                    JS_NewCFunction(ctx, js_resolve, "__lined_resolve", 2));
  JS_FreeValue(ctx, global);

  JSValue prelude = JS_Eval(ctx, kPrelude, std::strlen(kPrelude), "<lined>", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(prelude)) {
    print_exception(ctx);
  }
  JSValue standard = JS_IsException(prelude)
                         ? JS_EXCEPTION
                         : JS_Eval(ctx, LINED_STDLIB_JS, std::strlen(LINED_STDLIB_JS),
                                   "<lined-stdlib>", JS_EVAL_TYPE_GLOBAL);
  int status = 0;
  if (JS_IsException(prelude) || JS_IsException(standard)) {
    if (JS_IsException(standard)) {
      print_exception(ctx);
    }
    status = 1;
  } else {
    JS_FreeValue(ctx, prelude);
    JS_FreeValue(ctx, standard);
    // `node:url` and `node:module` are written in JavaScript: add them to the
    // built-in table now that they exist.
    JSValue global_now = JS_GetGlobalObject(ctx);
    JSValue builtins_now = JS_GetPropertyStr(ctx, global_now, "__lined_builtins");
    const std::pair<const char*, const char*> java_script_modules[] = {
        {"url", "__lined_url"},
        {"module", "__lined_module"},
        {"assert", "__lined_assert"},
        {"crypto", "__lined_crypto"},
        {"assert/strict", "__lined_assert_strict"},
    };
    for (const auto& [name, global_name] : java_script_modules) {
      JS_SetPropertyStr(ctx, builtins_now, name,
                        JS_GetPropertyStr(ctx, global_now, global_name));
    }
    JS_FreeValue(ctx, builtins_now);
    JS_FreeValue(ctx, global_now);
  }
  if (status == 0) {
    // A `.js` file with module syntax runs as a module, as Node.js decides it.
    bool as_module = entry.extension() == ".mjs";
    if (!as_module && entry.extension() == ".js") {
      const std::string source = read_text(entry);
      static const std::regex module_syntax(R"((^|\n)\s*(import|export)\s)");
      as_module = std::regex_search(source, module_syntax);
    }
    if (as_module) {
      status = run_module_entry(ctx, runtime, entry);
    } else {
      JSValue result = load_module(ctx, entry);
      if (JS_IsException(result)) {
        print_exception(ctx);
        status = 1;
      }
      JS_FreeValue(ctx, result);
    }
    if (status == 0) {
      status = run_event_loop(ctx, runtime);
    }
  }

  JS_FreeContext(ctx);
  JS_FreeRuntime(runtime);
  return status;
}
