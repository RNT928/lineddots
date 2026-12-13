// Flag parsing and package specs: the C++ port of the same functions in
// `crates/lined_global_cli/src/commands/linedx.rs`.
#include "linedx/linedx.hpp"

namespace linedx {

ParsedArgs parse_linedx_args(const std::vector<std::string>& args) {
  ParsedArgs parsed;
  LinedxFlags& flags = parsed.flags;
  std::vector<std::string>& positional = parsed.positional;

  size_t index = 0;
  while (index < args.size()) {
    const std::string& arg = args[index];

    // Once a non-option argument appears, everything else is positional.
    if (arg.empty() || arg.front() != '-') {
      positional.insert(positional.end(), args.begin() + static_cast<long>(index), args.end());
      break;
    }

    if (arg == "-p" || arg == "--package") {
      index += 1;
      if (index < args.size()) {
        flags.packages.push_back(args[index]);
      }
    } else if (arg == "-c" || arg == "--shell-mode") {
      flags.shell_mode = true;
    } else if (arg == "-s" || arg == "--silent") {
      flags.silent = true;
    } else if (arg == "--tsconfig" && index + 1 == args.size()) {
      // Without a value, `--tsconfig` stays positional, where script detection
      // reports the missing path as it does after Node.js options.
      positional.insert(positional.end(), args.begin() + static_cast<long>(index), args.end());
      break;
    } else if (arg == "--tsconfig") {
      index += 1;
      flags.tsconfig = args[index];
    } else if (arg == "-h" || arg == "--help") {
      flags.help = true;
    } else if (arg == "-v" || arg == "--version") {
      flags.version = true;
    } else if (arg.rfind("--package=", 0) == 0) {
      flags.packages.push_back(arg.substr(std::string("--package=").size()));
    } else if (arg.rfind("-p=", 0) == 0) {
      flags.packages.push_back(arg.substr(std::string("-p=").size()));
    } else if (arg.rfind("--tsconfig=", 0) == 0) {
      flags.tsconfig = arg.substr(std::string("--tsconfig=").size());
    } else {
      // Unknown flag: treat it as the start of the positional arguments.
      positional.insert(positional.end(), args.begin() + static_cast<long>(index), args.end());
      break;
    }

    index += 1;
  }

  return parsed;
}

bool has_version_spec(const std::string& spec) {
  if (!spec.empty() && spec.front() == '@') {
    // Scoped package: `@scope/pkg@version`.
    const size_t slash = spec.find('/');
    if (slash == std::string::npos) {
      // Just `@scope` with no slash: not a valid spec, so no version.
      return false;
    }
    return spec.find('@', slash + 1) != std::string::npos;
  }
  return spec.find('@') != std::string::npos;
}

std::string extract_command_name(const std::string& spec) {
  if (!spec.empty() && spec.front() == '@') {
    const size_t slash = spec.find('/');
    if (slash == std::string::npos) {
      return spec;
    }
    const std::string after_slash = spec.substr(slash + 1);
    const size_t at = after_slash.find('@');
    if (at == std::string::npos) {
      return after_slash;
    }
    return after_slash.substr(0, at);
  }
  const size_t at = spec.find('@');
  if (at == std::string::npos) {
    return spec;
  }
  return spec.substr(0, at);
}

std::string ScriptError::message() const {
  switch (kind) {
    case Kind::NotFound:
      return "Script not found: " + script;
    case Kind::IsDirectory:
      return "Script is a directory: " + script;
    case Kind::MissingTsconfigValue:
      return "--tsconfig requires a path";
  }
  return "--tsconfig requires a path";
}

}  // namespace linedx
