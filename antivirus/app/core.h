// Shared pieces of the Lined Guard desktop app: the engine socket, the files on
// disk and the small helpers the window uses.
#pragma once

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <string>
#include <vector>

namespace guard {

constexpr int kEnginePort = 3310;

// One file the engine called a threat.
struct Threat {
  std::wstring path;
  std::wstring signature;
  unsigned long long size = 0;
  long long at = 0;      // FILETIME ticks, 100 ns since 1601
  int state = 0;         // 0 = found, 1 = in quarantine, 2 = removed
};

// One file moved out of its folder.
struct QuarantineItem {
  std::wstring id;
  std::wstring original;   // where it came from
  std::wstring signature;
  unsigned long long size = 0;
  long long at = 0;
};

// One finished scan.
struct HistoryItem {
  std::wstring target;
  long long startedAt = 0;
  long long finishedAt = 0;
  int files = 0;
  int threats = 0;
  int errors = 0;
  bool cancelled = false;
};

// What the engine says about itself.
struct EngineStatus {
  bool running = false;
  std::wstring product;
  std::wstring version;
  std::wstring signatures;
  std::wstring databaseDate;
  std::wstring error;
};

enum class ScanOutcome { Clean, Infected, Error };

// ---------------------------------------------------------------- paths and files

std::wstring exe_dir();
std::wstring engine_dir();       // <exe>\engine, where the engine programs sit
std::wstring data_dir();         // %LOCALAPPDATA%\LinedGuard
std::wstring db_dir();           // <data>\db
std::wstring config_path();      // <data>\guardd.conf
std::wstring join_path(const std::wstring& dir, const std::wstring& name);

long long now_ticks();
std::wstring format_time(long long ticks);
std::wstring format_size(unsigned long long bytes);

bool file_exists(const std::wstring& path);
std::vector<std::wstring> list_files(const std::wstring& root, volatile LONG* cancel);
std::wstring file_name(const std::wstring& path);

// Move a file, with the retries Windows sometimes needs while a scanner, the
// indexer or a virus checker still holds it.
bool move_file(const std::wstring& from, const std::wstring& to);
bool make_dirs(const std::wstring& path);

// ---------------------------------------------------------------- the engine

EngineStatus engine_status();
ScanOutcome engine_scan(const std::wstring& file, std::wstring& signature, std::wstring& error);
bool engine_start(std::wstring& error);          // writes the config, starts guardd
bool engine_wait_ready(int seconds);
bool engine_has_database();                      // is there a signature file in db_dir?
std::wstring engine_log_tail();                  // the last lines the engine wrote
bool engine_update(std::wstring& output);        // copies our own signatures into db_dir

// ---------------------------------------------------------------- the store

struct Store {
  std::vector<Threat> threats;
  std::vector<QuarantineItem> quarantine;
  std::vector<HistoryItem> history;

  void load();
  void save_threats() const;
  void save_quarantine() const;
  void save_history() const;
  std::wstring payload_path(const std::wstring& id) const;
};

std::wstring new_id();

}  // namespace guard
