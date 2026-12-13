// `linedx-decide <cwd> [args...]` prints what `linedx` would do, without running it.
// Useful on a machine with no Rust toolchain, and to compare the C++ port with the
// Rust command.
#include <iostream>
#include <string>
#include <vector>

#include "linedx/linedx.hpp"

namespace {

void print(const linedx::Plan& plan) {
  using Kind = linedx::Plan::Kind;
  switch (plan.kind) {
    case Kind::Help:
      std::cout << "help\n";
      break;
    case Kind::Version:
      std::cout << "version\n";
      break;
    case Kind::RunScript:
      std::cout << "run-script\n";
      for (const std::string& arg : plan.script.node_args) {
        std::cout << "arg\t" << arg << "\n";
      }
      if (plan.script.tsconfig.has_value()) {
        std::cout << "tsconfig\t" << *plan.script.tsconfig << "\n";
      }
      std::cout << "watch\t" << (plan.script.watch ? "true" : "false") << "\n";
      break;
    case Kind::RunPackage:
      std::cout << "run-package\t" << plan.command << "\n";
      for (const std::string& arg : plan.args) {
        std::cout << "arg\t" << arg << "\n";
      }
      break;
    case Kind::Error:
      std::cout << "error\t" << plan.error << "\n";
      if (plan.note.has_value()) {
        std::cout << "note\t" << *plan.note << "\n";
      }
      break;
  }
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::cerr << "usage: linedx-decide <cwd> [args...]\n";
    return 2;
  }
  const std::filesystem::path cwd = argv[1];
  const std::vector<std::string> args(argv + 2, argv + argc);
  print(linedx::plan_linedx(args, cwd));
  return 0;
}
