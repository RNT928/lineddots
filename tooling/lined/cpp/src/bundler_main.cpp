// `linedx-bundle <entry> [-o <output>]`: Lined's own bundler.
#include <filesystem>
#include <iostream>
#include <string>

#include "linedx/linedx.hpp"

namespace fs = std::filesystem;

namespace {

void usage() {
  std::cerr << "Usage: linedx-bundle <entry> [-o <output>]\n"
               "\n"
               "Bundles the entry module and its imports into one JavaScript file\n"
               "that Node.js runs. The default output is lined-bundle.js.\n";
}

}  // namespace

int main(int argc, char** argv) {
  std::string entry;
  fs::path output = "lined-bundle.js";

  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index];
    if (argument == "-h" || argument == "--help") {
      usage();
      return 0;
    }
    if (argument == "-o" || argument == "--out") {
      if (index + 1 >= argc) {
        std::cerr << "linedx-bundle: " << argument << " needs a file\n";
        return 2;
      }
      output = argv[++index];
      continue;
    }
    if (!entry.empty()) {
      std::cerr << "linedx-bundle: one entry at a time\n";
      return 2;
    }
    entry = argument;
  }

  if (entry.empty()) {
    usage();
    return 2;
  }

  const linedx::BundleResult result = linedx::bundle_project({entry, output});
  if (!result.ok) {
    std::cerr << "linedx-bundle: " << result.error << "\n";
    return 1;
  }
  std::cout << "linedx-bundle: " << result.modules << " modules -> " << output.string() << "\n";
  return 0;
}
