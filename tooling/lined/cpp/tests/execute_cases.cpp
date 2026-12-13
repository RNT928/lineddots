// Checks for loader selection and the child environment, mirroring the Rust unit
// tests in `linedx_script.rs` (`choose_loader_dir`) and `linedx.rs`
// (`prepend_node_modules_bin_to_path`).
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <string>
#include <vector>

#include "linedx/linedx.hpp"

namespace fs = std::filesystem;

namespace {

int failures = 0;

void fail(const std::string& what) {
  failures += 1;
  std::cerr << "FAIL: " << what << "\n";
}

void write_file(const fs::path& path) {
  fs::create_directories(path.parent_path());
  std::ofstream out(path);
  out << "";
}

std::string read_file(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  return std::string(std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>());
}

/// A `lined/dist` holding `entries`, and its `dist` path.
fs::path make_dist(const fs::path& package_dir, const std::vector<std::string>& entries) {
  for (const std::string& entry : entries) {
    write_file(package_dir / "dist" / entry);
  }
  fs::create_directories(package_dir / "dist");
  return package_dir / "dist";
}

}  // namespace

/// True when every check passes.
bool check_execute() {
  const fs::path root = fs::temp_directory_path() / "linedx-cpp-execute";
  fs::remove_all(root);
  const fs::path project = root / "project" / "a" / "b";
  fs::create_directories(project);

  const fs::path local_package = root / "node_modules" / "lined";
  write_file(local_package / "package.json");
  const fs::path local_dist = make_dist(local_package, linedx::SCRIPT_ENTRIES);

  const fs::path old_package = root / "old" / "node_modules" / "lined";
  write_file(old_package / "package.json");
  make_dist(old_package, {"script-preload.cjs"});

  const fs::path full_package = root / "global" / "lined";
  const fs::path global_dist = make_dist(full_package, linedx::WATCH_ENTRIES);

  // The project package is found by walking up from a nested directory.
  if (linedx::find_local_lined_package_dir(project) !=
      std::optional<fs::path>(linedx::real_dir(local_package))) {
    fail("the project lined package was not found from a nested directory");
  }

  // The project loader wins when it ships both entries.
  if (linedx::choose_loader_dir(local_package, [] { return std::nullopt; },
                                linedx::SCRIPT_ENTRIES) !=
      std::optional<fs::path>(linedx::real_dir(local_dist))) {
    fail("the project loader was not chosen");
  }

  // A project lined from before `linedx <script>`, or with one entry, falls back.
  for (const std::vector<std::string>& entries :
       std::vector<std::vector<std::string>>({{}, {"script-register.js"}})) {
    const fs::path partial = root / "partial" / "lined";
    make_dist(partial, entries);
    const std::optional<fs::path> chosen = linedx::choose_loader_dir(
        partial, [&] { return std::optional<fs::path>(global_dist); }, linedx::SCRIPT_ENTRIES);
    if (chosen != std::optional<fs::path>(linedx::real_dir(global_dist))) {
      fail("an incomplete project loader did not fall back to the global install");
    }
  }

  // A project without the watcher keeps its own loader for a plain run, and takes
  // the global watcher for `--watch`.
  if (linedx::choose_loader_dir(local_package, [&] { return std::optional<fs::path>(global_dist); },
                                linedx::WATCH_ENTRIES) !=
      std::optional<fs::path>(linedx::real_dir(global_dist))) {
    fail("the watcher did not come from the global install");
  }
  if (linedx::choose_loader_dir(local_package, [&] { return std::optional<fs::path>(global_dist); },
                                linedx::SCRIPT_ENTRIES) !=
      std::optional<fs::path>(linedx::real_dir(local_dist))) {
    fail("a plain run took the loader from the global install");
  }

  // Neither install ships the loader.
  if (linedx::choose_loader_dir(old_package, [] { return std::nullopt; }, linedx::SCRIPT_ENTRIES)
          .has_value()) {
    fail("a missing loader was reported as found");
  }

  // The global lookup runs only when the project has no loader.
  bool asked_global = false;
  linedx::choose_loader_dir(local_package,
                            [&] {
                              asked_global = true;
                              return std::optional<fs::path>(global_dist);
                            },
                            linedx::SCRIPT_ENTRIES);
  if (asked_global) {
    fail("the global install was asked for a loader the project ships");
  }

#ifndef _WIN32
  if (linedx::file_url("/a/b c.js") != "file:///a/b%20c.js") {
    fail("file_url did not percent-encode a space: " + linedx::file_url("/a/b c.js"));
  }
  if (linedx::file_url("/a/b.js") != "file:///a/b.js") {
    fail("file_url changed a plain path: " + linedx::file_url("/a/b.js"));
  }
#endif

  // The argv: loader flags then the script, or the watcher then the arguments.
  linedx::ScriptInvocation plain;
  plain.node_args = {"./seed.ts", "--flag"};
  const std::vector<std::string> args = linedx::build_node_args(local_dist, plain);
  const std::vector<std::string> expected = {
      "--require",
      (local_dist / "script-preload.cjs").string(),
      "--import",
      linedx::file_url(local_dist / "script-register.js"),
      "./seed.ts",
      "--flag",
  };
  if (args != expected) {
    fail("the script argv does not start with the loader flags");
  }
  linedx::ScriptInvocation watch;
  watch.node_args = {"./seed.ts"};
  watch.watch = true;
  if (linedx::build_node_args(local_dist, watch) !=
      std::vector<std::string> {(local_dist / "script-watch.js").string(), "./seed.ts"}) {
    fail("the watch argv does not start with the watcher");
  }

  // Every node_modules/.bin from the cwd up, nearest first.
  fs::create_directories(project.parent_path() / "node_modules" / ".bin");  // project/a
  fs::create_directories(root / "node_modules" / ".bin");                   // root
  const std::vector<fs::path> bins = linedx::local_bin_dirs(project);
  if (bins.size() != 2 || bins[0] != linedx::real_dir(project.parent_path() / "node_modules" / ".bin") ||
      bins[1] != linedx::real_dir(root / "node_modules" / ".bin")) {
    fail("the local bin directories are not nearest first");
  }

  // PATH gains the directories first, and a directory already on PATH moves.
  const std::string moved =
      linedx::prepend_to_path("/usr/bin:" + bins[1].string() + ":" + bins[0].string(), bins, ':');
  const std::string expected_path =
      bins[0].string() + ":" + bins[1].string() + ":/usr/bin";
  if (moved != expected_path) {
    fail("prepend_to_path did not move an existing directory: " + moved);
  }
  if (linedx::prepend_to_path("", bins, ':') != bins[0].string() + ":" + bins[1].string()) {
    fail("prepend_to_path did not build a PATH from an empty value");
  }

#ifndef _WIN32
  // A child's exit code comes back unchanged.
  const linedx::ProcessOptions none;
  const linedx::ProcessResult exit_seven =
      linedx::run_process({"/bin/sh", "-c", "exit 7"}, none);
  if (exit_seven.exit_code != 7 || !exit_seven.error.empty()) {
    fail("a child exit code did not come back: " + exit_seven.error);
  }

  // A command that does not exist is reported, with the shell's 127.
  const linedx::ProcessResult missing =
      linedx::run_process({"linedx-no-such-command"}, none);
  if (missing.error.empty() || missing.exit_code != 127) {
    fail("a missing command was not reported");
  }

  // The child gets the PATH and the working directory the caller sets.
  const fs::path bin_a = root / "binA";
  const fs::path bin_b = root / "binB";
  const fs::path mark = root / "mark.txt";
  for (const auto& [dir, word] : std::vector<std::pair<fs::path, std::string>>{{bin_a, "local"},
                                                                             {bin_b, "global"}}) {
    fs::create_directories(dir);
    const fs::path tool = dir / "tool";
    {
      std::ofstream script(tool);
      script << "#!/bin/sh\nprintf " << word << " > \"$MARK\"\n";
    }
    fs::permissions(tool, fs::perms::owner_all);
  }
  linedx::ProcessOptions with_path;
  with_path.path = bin_a.string() + ":" + bin_b.string();
  with_path.env = {{"MARK", mark.string()}};
  const linedx::ProcessResult local =
      linedx::run_process({"tool"}, with_path);
  if (local.exit_code != 0 || read_file(mark) != "local") {
    fail("the child did not see the first PATH directory: " + local.error);
  }
  with_path.path = bin_b.string() + ":" + bin_a.string();
  linedx::run_process({"tool"}, with_path);
  if (read_file(mark) != "global") {
    fail("the child ignored the PATH order");
  }
  linedx::ProcessOptions with_cwd;
  with_cwd.cwd = project;
  const fs::path printed = root / "printed.txt";
  linedx::run_process({"/bin/sh", "-c", "pwd > " + printed.string()}, with_cwd);
  if (linedx::real_dir(read_file(printed).substr(0, read_file(printed).find('\n'))) !=
      linedx::real_dir(project)) {
    fail("the child did not start in the working directory we set");
  }

  // The nearest node_modules/.bin wins, and PATH lookup follows its order.
  const fs::path project_bin = project.parent_path() / "node_modules" / ".bin";
  fs::create_directories(project_bin);
  write_file(project_bin / "tool");
  if (linedx::find_local_binary(project, "tool") !=
      std::optional<fs::path>(linedx::real_dir(project_bin / "tool"))) {
    fail("find_local_binary did not find the nearest node_modules/.bin entry");
  }
  if (linedx::find_local_binary(project, "absent").has_value()) {
    fail("find_local_binary found a binary that does not exist");
  }
  if (linedx::find_in_path("tool", bin_a.string() + ":" + bin_b.string(), ':') !=
      std::optional<fs::path>(linedx::real_dir(bin_a / "tool"))) {
    fail("find_in_path did not take the first match");
  }
  if (linedx::find_in_path("tool", bin_b.string() + ":" + bin_a.string(), ':') !=
      std::optional<fs::path>(linedx::real_dir(bin_b / "tool"))) {
    fail("find_in_path ignored the PATH order");
  }
  if (linedx::find_in_path("absent", bin_a.string(), ':').has_value()) {
    fail("find_in_path found a command that does not exist");
  }
#endif

  fs::remove_all(root);
  return failures == 0;
}
