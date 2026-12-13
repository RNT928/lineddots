// The decisions `execute_linedx` makes, ported from
// `crates/lined_global_cli/src/commands/linedx.rs`.
#include "linedx/linedx.hpp"

namespace linedx {

Plan Plan::help() {
  Plan plan;
  plan.kind = Kind::Help;
  return plan;
}

Plan Plan::version() {
  Plan plan;
  plan.kind = Kind::Version;
  return plan;
}

Plan Plan::run_script(ScriptInvocation invocation) {
  Plan plan;
  plan.kind = Kind::RunScript;
  plan.script = std::move(invocation);
  return plan;
}

Plan Plan::run_package(std::string command) {
  Plan plan;
  plan.kind = Kind::RunPackage;
  plan.command = std::move(command);
  return plan;
}

Plan Plan::failure(std::string error) {
  Plan plan;
  plan.kind = Kind::Error;
  plan.error = std::move(error);
  return plan;
}

Plan plan_linedx(const std::vector<std::string>& args, const fs::path& cwd) {
  const ParsedArgs parsed = parse_linedx_args(args);
  const LinedxFlags& flags = parsed.flags;
  const std::vector<std::string>& positional = parsed.positional;

  if (flags.help) {
    return Plan::help();
  }
  // Same report as `lined --version`; `lined node --version` prints the Node.js
  // version instead.
  if (flags.version) {
    return Plan::version();
  }
  if (positional.empty()) {
    return Plan::failure("linedx requires a command to run");
  }

  const std::string& cmd_spec = positional.front();
  // Script mode is decided before package-spec parsing: script paths can contain `@`.
  const bool package_flags = !flags.packages.empty() || flags.shell_mode;
  if (!package_flags || cmd_spec.front() != '-') {
    const DetectResult detected = detect(positional, cwd);
    if (detected.kind == DetectResult::Kind::Script && package_flags) {
      const std::string flag = flags.shell_mode ? "--shell-mode" : "--package";
      return Plan::failure("linedx: " + flag + " cannot be used when running a script");
    }
    if (detected.kind == DetectResult::Kind::Script) {
      ScriptInvocation invocation = detected.invocation;
      if (!invocation.tsconfig.has_value() && flags.tsconfig.has_value()) {
        invocation.tsconfig = flags.tsconfig;
      }
      return Plan::run_script(std::move(invocation));
    }
    // A missing script never falls through to `dlx`, `--package` or not. With
    // `--shell-mode` the token is a shell command, not a path.
    if (detected.kind == DetectResult::Kind::Error && !flags.shell_mode) {
      return Plan::failure("linedx: " + detected.error.message());
    }
  }
  if (flags.tsconfig.has_value()) {
    return Plan::failure("linedx: --tsconfig can only be used when running a script");
  }

  // If no version spec and no --package flag, an explicit path runs as a program;
  // fail clearly here rather than in `lined dlx`.
  if (!has_version_spec(cmd_spec) && !package_flags) {
    if (const std::optional<ProgramError> program_error = check_explicit_program(cmd_spec, cwd)) {
      Plan plan = Plan::failure("linedx: " + program_error->error);
      plan.note = program_error->note;
      return plan;
    }
  }

  Plan plan = Plan::run_package(extract_command_name(cmd_spec));
  plan.args.assign(positional.begin() + 1, positional.end());
  return plan;
}

}  // namespace linedx
