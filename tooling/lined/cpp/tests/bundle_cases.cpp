// `cpp/src/bundle.cpp`: bundle a small project, then run the output with Node.js
// and check what it prints.
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

#include "linedx/linedx.hpp"

namespace fs = std::filesystem;

namespace {

int failures = 0;

void fail(const std::string& what) {
  failures += 1;
  std::cerr << "FAIL: " << what << "\n";
}

void write_file(const fs::path& path, const std::string& text) {
  fs::create_directories(path.parent_path());
  std::ofstream out(path, std::ios::binary);
  out << text;
}

std::string read_file(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

}  // namespace

bool check_bundle() {
#ifdef _WIN32
  // The check runs Node.js through `/bin/sh`; the Windows path is not covered.
  return true;
#else
  const fs::path root = fs::temp_directory_path() / "linedx_bundle_cases";
  fs::remove_all(root);
  const fs::path app = root / "app";

  write_file(app / "index.js",
             "import greet, { name } from './lib/greet.js';\n"
             "import * as util from './lib/util';\n"
             "import { twice } from './lib/all.js';\n"
             "import pkg from 'demo-pkg';\n"
             "import data from './data.json';\n"
             "greet();\n"
             "console.log(name, util.twice(2), twice(3), pkg.version, data.answer);\n");
  write_file(app / "lib" / "all.js",
             "export * from './names.js';\n"
             "export { twice } from './util.js';\n");
  write_file(app / "lib" / "greet.js",
             "import { name as who } from './names.js';\n"
             "export const name = who;\n"
             "export default function greet() { console.log('hello', name); }\n");
  write_file(app / "lib" / "names.js", "export const name = 'lined';\n");
  write_file(app / "lib" / "util.js", "export function twice(n) { return n * 2; }\n");
  write_file(app / "data.json", "{\"answer\": 42}\n");
  write_file(app / "node_modules" / "demo-pkg" / "package.json",
             "{\"name\":\"demo-pkg\",\"main\":\"index.js\"}\n");
  write_file(app / "node_modules" / "demo-pkg" / "index.js",
             "export default { version: 'pkg-1' };\n");

  const fs::path output = root / "bundle.js";
  const linedx::BundleResult result = linedx::bundle_project({app / "index.js", output});
  if (!result.ok) {
    fail("bundle: " + result.error);
    fs::remove_all(root);
    return false;
  }
  if (result.modules != 7) {
    fail("bundle: module count is " + std::to_string(result.modules));
  }

  const fs::path printed = root / "stdout.txt";
  linedx::ProcessOptions options;
  options.cwd = app;
  const linedx::ProcessResult run = linedx::run_process(
      {"/bin/sh", "-c", "node " + output.string() + " > " + printed.string()}, options);
  if (run.exit_code != 0) {
    fail("bundle: the output exits " + std::to_string(run.exit_code) + " " + run.error);
  }
  const std::string text = read_file(printed);
  if (text != "hello lined\nlined 4 6 pkg-1 42\n") {
    fail("bundle: the output printed \"" + text + "\"");
  }

  // A missing import must stop the bundle, not produce an empty file.
  write_file(app / "broken.js", "import './nope.js';\n");
  const linedx::BundleResult broken =
      linedx::bundle_project({app / "broken.js", root / "broken.out.js"});
  if (broken.ok || broken.error.find("cannot resolve") == std::string::npos) {
    fail("bundle: a missing import is not an error");
  }

  fs::remove_all(root);
  return failures == 0;
#endif
}
