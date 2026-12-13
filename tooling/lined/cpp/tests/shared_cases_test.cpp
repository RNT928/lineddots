// Replays `crates/lined_global_cli/src/commands/linedx_script_cases.json` against the
// C++ port. The same table drives the Rust command and the project-local bin, so a
// pass here means the three implementations decide the same way.
#include <algorithm>
#include <chrono>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "json.hpp"
#include "linedx/linedx.hpp"

namespace fs = std::filesystem;
using linedx::DetectResult;
using linedx::test::Json;
using linedx::test::parse_json;

/// `tests/execute_cases.cpp`: loader selection and the child environment.
bool check_execute();

/// `tests/bundle_cases.cpp`: the bundler, run through Node.js.
bool check_bundle();

namespace {

int failures = 0;

void fail(const std::string& what) {
  failures += 1;
  std::cerr << "FAIL: " << what << "\n";
}

std::string read_file(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

std::string join(const std::vector<std::string>& values) {
  std::string out = "[";
  for (size_t index = 0; index < values.size(); ++index) {
    if (index != 0) {
      out += ", ";
    }
    out += "\"" + values[index] + "\"";
  }
  return out + "]";
}

std::string optional_string(const std::optional<std::string>& value) {
  return value.has_value() ? "\"" + *value + "\"" : "none";
}

/// A fresh temporary project holding a case's `files`; the project directory is the cwd.
fs::path make_project(const Json* files) {
  static size_t counter = 0;
  counter += 1;
  const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
  const fs::path dir = fs::temp_directory_path() /
                       ("linedx-cpp-cases-" + std::to_string(stamp) + "-" +
                        std::to_string(counter));
  fs::create_directories(dir);
  if (files != nullptr && files->is_object()) {
    for (const auto& [name, content] : files->object) {
      const fs::path path = dir / name;
      if (path.has_parent_path()) {
        fs::create_directories(path.parent_path());
      }
      std::ofstream output(path, std::ios::binary);
      output << content.str;
    }
  }
  return dir;
}

void make_executable(const fs::path& path) {
#ifndef _WIN32
  fs::permissions(path, fs::perms::owner_all | fs::perms::group_read |
                            fs::perms::group_exec | fs::perms::others_read |
                            fs::perms::others_exec);
#else
  (void)path;
#endif
}

/// The strings of `value`, with `{cwd}` replaced by the project directory.
std::vector<std::string> strings_with_cwd(const Json& value, const std::string& root) {
  std::vector<std::string> out;
  if (!value.is_array()) {
    return out;
  }
  for (const Json& item : value.array) {
    std::string text = item.str;
    size_t position = text.find("{cwd}");
    while (position != std::string::npos) {
      text.replace(position, 5, root);
      position = text.find("{cwd}", position + root.size());
    }
    out.push_back(text);
  }
  return out;
}

void check_list(const std::string& key, const std::vector<std::string>& actual,
                const Json& table) {
  const Json* expected = table.get(key);
  if (expected == nullptr || !expected->is_array()) {
    fail("shared table has no list " + key);
    return;
  }
  std::vector<std::string> values;
  for (const Json& item : expected->array) {
    values.push_back(item.str);
  }
  if (values != actual) {
    fail(key + ": the C++ list is " + join(actual) + ", the shared table has " + join(values));
  }
}

void check_package_specs(const Json& table) {
  const Json* specs = table.get("packageSpecs");
  if (specs == nullptr || !specs->is_array() || specs->array.empty()) {
    fail("packageSpecs is missing or empty");
    return;
  }
  for (const Json& spec_case : specs->array) {
    const std::string spec = spec_case.get("spec")->str;
    const bool versioned = spec_case.get("versioned")->boolean;
    const std::string command = spec_case.get("command")->str;
    if (linedx::has_version_spec(spec) != versioned) {
      fail("has_version_spec(" + spec + ") is not " + (versioned ? "true" : "false"));
    }
    if (linedx::extract_command_name(spec) != command) {
      fail("extract_command_name(" + spec + ") is " +
           linedx::extract_command_name(spec) + ", not " + command);
    }
  }
}

void check_explicit_programs(const Json& table) {
  const Json* programs = table.get("explicitPrograms");
  if (programs == nullptr || !programs->is_array()) {
    fail("explicitPrograms is missing");
    return;
  }
  for (const Json& program_case : programs->array) {
    const std::string name = program_case.get("name")->str;
#ifndef _WIN32
    const bool unix_only = false;
#else
    const Json* unix_only_value = program_case.get("unixOnly");
    const bool unix_only = unix_only_value != nullptr && unix_only_value->boolean;
#endif
    if (unix_only) {
      continue;
    }
    const fs::path dir = make_project(program_case.get("files"));
    if (const Json* executables = program_case.get("executable")) {
      for (const Json& file : executables->array) {
        make_executable(dir / file.str);
      }
    }
    const Json* expect = program_case.get("expect");
    if (expect == nullptr) {
      fail(name + ": no expect");
      fs::remove_all(dir);
      continue;
    }
    std::optional<linedx::ProgramError> expected;
    if (!expect->is_string()) {
      linedx::ProgramError error;
      error.error = expect->get("error")->str;
      if (const Json* note = expect->get("note")) {
        error.note = note->str;
      }
      expected = error;
    }
    const std::optional<linedx::ProgramError> actual =
        linedx::check_explicit_program(program_case.get("token")->str, dir);
    if (!(actual == expected)) {
      fail(name + ": check_explicit_program says " +
           (actual.has_value() ? actual->error : "ok") + ", the table says " +
           (expected.has_value() ? expected->error : "ok"));
    }
    fs::remove_all(dir);
  }
}

void check_detection_cases(const Json& table) {
  const Json* cases = table.get("cases");
  if (cases == nullptr || !cases->is_array() || cases->array.size() <= 20) {
    fail("cases is missing or too small");
    return;
  }
  for (const Json& test_case : cases->array) {
    const std::string name = test_case.get("name")->str;
    const fs::path dir = make_project(test_case.get("files"));
    const std::string root = dir.string();

    enum class Mode { Package, Script, Error };
    Mode mode = Mode::Package;
    std::vector<std::string> expected_args;
    std::optional<std::string> expected_tsconfig;
    bool expected_watch = false;
    std::string expected_error;

    const Json* expect = test_case.get("expect");
    if (expect == nullptr) {
      fail(name + ": no expect");
      fs::remove_all(dir);
      continue;
    }
    if (expect->is_string()) {
      mode = Mode::Package;
    } else if (expect->get("error") != nullptr) {
      mode = Mode::Error;
      expected_error = expect->get("error")->str;
    } else {
      mode = Mode::Script;
      expected_args = strings_with_cwd(*expect->get("script"), root);
      if (const Json* tsconfig = expect->get("tsconfig")) {
        expected_tsconfig = tsconfig->str;
      }
      if (const Json* watch = expect->get("watch")) {
        expected_watch = watch->boolean;
      }
    }

    const std::vector<std::string> args = strings_with_cwd(*test_case.get("args"), root);
    const DetectResult actual = linedx::detect(args, dir);

    switch (mode) {
      case Mode::Package:
        if (actual.kind != DetectResult::Kind::Package) {
          fail(name + ": expected package mode, detect returned " +
               (actual.kind == DetectResult::Kind::Script ? "a script " + join(actual.invocation.node_args)
                                                          : "an error " + actual.error.message()));
        }
        break;
      case Mode::Error:
        if (actual.kind != DetectResult::Kind::Error) {
          fail(name + ": expected error \"" + expected_error + "\", detect returned another result");
        } else if (actual.error.message() != expected_error) {
          fail(name + ": expected error \"" + expected_error + "\", got \"" +
               actual.error.message() + "\"");
        }
        break;
      case Mode::Script:
        if (actual.kind != DetectResult::Kind::Script) {
          fail(name + ": expected a script, detect returned " +
               (actual.kind == DetectResult::Kind::Package ? "package mode"
                                                           : "the error " + actual.error.message()));
          break;
        }
        if (actual.invocation.node_args != expected_args) {
          fail(name + ": node args are " + join(actual.invocation.node_args) + ", not " +
               join(expected_args));
        }
        if (actual.invocation.tsconfig != expected_tsconfig) {
          fail(name + ": tsconfig is " + optional_string(actual.invocation.tsconfig) + ", not " +
               optional_string(expected_tsconfig));
        }
        if (actual.invocation.watch != expected_watch) {
          fail(name + ": watch is " + (actual.invocation.watch ? "true" : "false") + ", not " +
               (expected_watch ? "true" : "false"));
        }
        break;
    }

    fs::remove_all(dir);
  }
}

/// A few decisions of the whole command, which the case table does not cover.
void check_plans() {
  const fs::path dir = make_project(nullptr);

  if (linedx::plan_linedx({"-h"}, dir).kind != linedx::Plan::Kind::Help) {
    fail("plan: -h is not help");
  }
  if (linedx::plan_linedx({"-v"}, dir).kind != linedx::Plan::Kind::Version) {
    fail("plan: -v is not version");
  }
  const linedx::Plan empty = linedx::plan_linedx({}, dir);
  if (empty.kind != linedx::Plan::Kind::Error ||
      empty.error != "linedx requires a command to run") {
    fail("plan: no arguments is not the missing-command error");
  }
  const linedx::Plan package = linedx::plan_linedx({"eslint", "."}, dir);
  if (package.kind != linedx::Plan::Kind::RunPackage || package.command != "eslint" ||
      package.args != std::vector<std::string> {"."}) {
    fail("plan: eslint is not package mode");
  }
  const linedx::Plan tsconfig = linedx::plan_linedx({"--tsconfig", "x.json", "eslint"}, dir);
  if (tsconfig.kind != linedx::Plan::Kind::Error ||
      tsconfig.error != "linedx: --tsconfig can only be used when running a script") {
    fail("plan: --tsconfig in package mode is not an error");
  }
  const linedx::Plan shell = linedx::plan_linedx({"-c", "echo hi"}, dir);
  if (shell.kind != linedx::Plan::Kind::RunPackage) {
    fail("plan: -c with a shell command is not package mode");
  }
  const linedx::Plan missing = linedx::plan_linedx({"./missing.ts"}, dir);
  if (missing.kind != linedx::Plan::Kind::Error ||
      missing.error != "linedx: Script not found: ./missing.ts") {
    fail("plan: a missing explicit script is not an error");
  }
  const linedx::Plan missing_program = linedx::plan_linedx({"./tool"}, dir);
  if (missing_program.kind != linedx::Plan::Kind::Error ||
      missing_program.error != "linedx: Script not found: ./tool") {
    fail("plan: a missing explicit path is not an error");
  }

  {
    {
      std::ofstream out(dir / "main.ts");
      out << "";
    }
    const linedx::Plan script = linedx::plan_linedx({"--tsconfig=ts.json", "./main.ts"}, dir);
    if (script.kind != linedx::Plan::Kind::RunScript) {
      fail("plan: ./main.ts is not script mode");
    } else if (script.script.tsconfig != std::optional<std::string>("ts.json") ||
               script.script.node_args != std::vector<std::string> {"./main.ts"}) {
      fail("plan: script mode lost its tsconfig or arguments");
    }
  }

  fs::remove_all(dir);
}

}  // namespace

int main(int argc, char** argv) {
  const char* cases_path = argc > 1 ? argv[1] : LINEDX_CASES_JSON;
  Json table;
  try {
    table = parse_json(read_file(cases_path));
  } catch (const std::exception& error) {
    std::cerr << "cannot read " << cases_path << ": " << error.what() << "\n";
    return 2;
  }

  check_list("scriptExtensions", linedx::SCRIPT_EXTENSIONS, table);
  check_list("nodeOptionsWithValue", linedx::NODE_OPTIONS_WITH_VALUE, table);
  check_list("nodeOptionsWithoutEntry", linedx::NODE_OPTIONS_WITHOUT_ENTRY, table);
  check_list("watchOptionsWithValue", linedx::WATCH_OPTIONS_WITH_VALUE, table);
  check_package_specs(table);
  check_explicit_programs(table);
  check_detection_cases(table);
  check_plans();
  if (!check_execute()) {
    failures += 1;
  }
  if (!check_bundle()) {
    failures += 1;
  }

  if (failures != 0) {
    std::cerr << failures << " check(s) failed\n";
    return 1;
  }
  std::cout << "all shared cases pass\n";
  return 0;
}
