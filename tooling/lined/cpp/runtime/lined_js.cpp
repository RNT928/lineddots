// `lined-js`: Lined's own JavaScript runtime.
//
// The engine is QuickJS, vendored in `runtime/quickjs` (MIT, see its LICENSE).
// This file is our part: the module loader, `console`, `process`, `fs`, and the
// command line. It is a start, not a copy of Node.js.
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "quickjs/quickjs.h"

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

std::string read_text(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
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

JSValue console_print(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, bool to_error) {
  std::ostream& out = to_error ? std::cerr : std::cout;
  std::string line;
  for (int index = 0; index < argc; ++index) {
    if (index != 0) {
      line += " ";
    }
    line += shown(ctx, argv[index]);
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

JSValue js_exit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  int32_t code = 0;
  if (argc > 0) {
    JS_ToInt32(ctx, &code, argv[0]);
  }
  std::cout.flush();
  std::cerr.flush();
  std::exit(code);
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
  return std::nullopt;
}

JSValue load_module(JSContext* ctx, const fs::path& path);

/// `require(spec, dir)`: resolve from the module's directory and load it.
JSValue js_require(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "require needs a specifier and a directory");
  }
  const std::string spec = to_text(ctx, argv[0]);
  const std::string dir = to_text(ctx, argv[1]);
  // The modules we ship ourselves: `fs` is the same object as the global.
  if (spec == "fs") {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue builtin = JS_GetPropertyStr(ctx, global, "fs");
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
    text = to_text(ctx, exception);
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
  JS_SetPropertyStr(ctx, process, "exit", JS_NewCFunction(ctx, js_exit, "exit", 1));
  JS_SetPropertyStr(
      ctx, process, "cwd",
      JS_NewCFunction(ctx, [](JSContext* inner, JSValueConst, int, JSValueConst*) -> JSValue {
        return JS_NewString(inner, fs::current_path().string().c_str());
      }, "cwd", 0));
  JS_SetPropertyStr(ctx, global, "process", process);

  JSValue file_system = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, file_system, "readFileSync",
                    JS_NewCFunction(ctx, js_read_file, "readFileSync", 1));
  JS_SetPropertyStr(ctx, file_system, "writeFileSync",
                    JS_NewCFunction(ctx, js_write_file, "writeFileSync", 2));
  JS_SetPropertyStr(ctx, file_system, "existsSync",
                    JS_NewCFunction(ctx, js_exists, "existsSync", 1));
  JS_SetPropertyStr(ctx, global, "fs", file_system);

  JS_SetPropertyStr(ctx, global, "__lined_require",
                    JS_NewCFunction(ctx, js_require, "__lined_require", 2));
  JS_FreeValue(ctx, global);

  JSValue prelude = JS_Eval(ctx, kPrelude, std::strlen(kPrelude), "<lined>", JS_EVAL_TYPE_GLOBAL);
  int status = 0;
  if (JS_IsException(prelude)) {
    print_exception(ctx);
    status = 1;
  } else {
    JS_FreeValue(ctx, prelude);
    JSValue result = load_module(ctx, entry);
    if (JS_IsException(result)) {
      print_exception(ctx);
      status = 1;
    }
    JS_FreeValue(ctx, result);
  }

  JS_FreeContext(ctx);
  JS_FreeRuntime(runtime);
  return status;
}
