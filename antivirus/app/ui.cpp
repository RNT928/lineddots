// The Lined Guard window: status, scan, quarantine and history, in one plain
// Win32 window. No browser, no script runtime.
#include "core.h"

#include <objbase.h>
#include <commctrl.h>
#include <commdlg.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shellapi.h>

#include <cstdio>
#include <map>
#include <string>
#include <string.h>
#include <utility>
#include <vector>
#include <wchar.h>

#pragma comment(lib, "comctl32.lib")
#pragma comment(lib, "comdlg32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "shlwapi.lib")

namespace {

enum : int {
  IDC_TITLE = 100,
  IDC_SUBTITLE,
  IDC_STATUS,
  IDC_PROGRESS,
  IDC_LIST,
  IDC_SCANFILE = 200,
  IDC_SCANFOLDER,
  IDC_UPDATE,
  IDC_STARTENGINE,
  IDC_STOP,
  IDC_REALTIME = 205,
  IDC_QUARANTINE = 210,
  IDC_RESTORE,
  IDC_REMOVE,
  IDC_OPENFOLDER,
  IDC_PAGE_RESULTS = 220,
  IDC_PAGE_QUARANTINE,
  IDC_PAGE_HISTORY
};

enum : UINT {
  WM_SCAN_PROGRESS = WM_APP + 1,
  WM_SCAN_THREAT,
  WM_SCAN_ERROR,
  WM_SCAN_DONE,
  WM_ENGINE_READY,
  WM_ENGINE_STEP,
  WM_UPDATE_DONE,
  WM_REALTIME_HIT
};

const wchar_t kClassName[] = L"LinedGuardWindow";

struct App {
  HWND window = nullptr;
  HWND list = nullptr;
  HWND title = nullptr;
  HWND subtitle = nullptr;
  HWND engineText = nullptr;
  HWND progress = nullptr;
  HWND statusText = nullptr;
  HWND nav[3] = {nullptr, nullptr, nullptr};
  HWND scanFile = nullptr;
  HWND scanFolder = nullptr;
  HWND update = nullptr;
  HWND startEngine = nullptr;
  HWND stopButton = nullptr;
  HWND realtime = nullptr;
  HWND quarantineButton = nullptr;
  HWND restoreButton = nullptr;
  HWND removeButton = nullptr;
  HWND openFolderButton = nullptr;

  HFONT font = nullptr;
  HFONT bold = nullptr;
  HFONT smallFont = nullptr;

  guard::Store store;
  guard::EngineStatus engine;

  int page = 0;  // 0 results, 1 quarantine, 2 history
  bool scanning = false;
  bool starting = false;      // the engine start runs in the background
  volatile LONG realtimeOn = 0;  // the watcher thread runs
  volatile LONG realtimeFiles = 0;
  volatile LONG realtimeThreats = 0;
  bool realtimeWanted = false;  // start it again when the engine comes up
  volatile LONG cancel = 0;
  long long scanStart = 0;
  int scanFiles = 0;
  int scanThreats = 0;
  int scanErrors = 0;
  std::wstring firstError;
  std::wstring message;  // the line at the bottom
};

App g;

// ---------------------------------------------------------------- helpers

void set_message(const std::wstring& text) {
  g.message = text;
  SetWindowTextW(g.statusText, text.c_str());
}

// The last lines of a program's output: a failure says what went wrong at the
// end, and the whole of a fresh clam database log is too long to show.
std::wstring short_output(const std::wstring& text) {
  std::vector<std::wstring> lines;
  size_t start = 0;
  while (start < text.size()) {
    size_t end = text.find(L'\n', start);
    if (end == std::wstring::npos) end = text.size();
    std::wstring line = text.substr(start, end - start);
    while (!line.empty() && (line.back() == L'\r' || line.back() == L' ')) line.pop_back();
    if (!line.empty()) lines.push_back(line);
    start = end + 1;
  }
  size_t first = lines.size() > 4 ? lines.size() - 4 : 0;
  std::wstring joined;
  for (size_t i = first; i < lines.size(); ++i) {
    if (!joined.empty()) joined += L"\n";
    joined += lines[i];
  }
  if (joined.size() > 1200) joined = joined.substr(joined.size() - 1200);
  return joined;
}

void set_engine_line() {
  std::wstring line;
  if (g.engine.running) {
    line = L"Engine running: " + g.engine.product + L" " + g.engine.version;
    if (!g.engine.signatures.empty()) line += L", " + g.engine.signatures + L" signatures";
    if (!g.engine.databaseDate.empty()) line += L", " + g.engine.databaseDate;
  } else {
    line = g.engine.error.empty() ? L"Engine not running" : L"Engine not running: " + g.engine.error;
  }
  SetWindowTextW(g.engineText, line.c_str());
}

void layout_controls(HWND window) {
  RECT client{};
  GetClientRect(window, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  const int margin = 16;
  const int button = 132;
  const int gap = 8;

  MoveWindow(g.title, margin, 10, width - margin * 2 - 360, 30, TRUE);
  MoveWindow(g.subtitle, margin, 40, width - margin * 2 - 360, 20, TRUE);
  MoveWindow(g.engineText, width - margin - 350, 16, 350, 44, TRUE);

  int nav_y = 72;
  for (int i = 0; i < 3; ++i) {
    MoveWindow(g.nav[i], margin + i * (button + gap), nav_y, button, 28, TRUE);
  }
  MoveWindow(g.progress, margin, nav_y + 40, width - margin * 2, 8, TRUE);

  int list_y = nav_y + 56;
  int list_height = height - list_y - 120;
  if (list_height < 120) list_height = 120;
  MoveWindow(g.list, margin, list_y, width - margin * 2, list_height, TRUE);

  int row2 = height - margin - 30;
  int row1 = row2 - 38;
  HWND first[6] = {g.scanFile, g.scanFolder, g.update, g.startEngine, g.stopButton, g.realtime};
  for (int i = 0; i < 6; ++i) {
    MoveWindow(first[i], margin + i * (button + gap), row1, button, 30, TRUE);
  }
  HWND second[4] = {g.quarantineButton, g.restoreButton, g.removeButton, g.openFolderButton};
  for (int i = 0; i < 4; ++i) {
    MoveWindow(second[i], margin + i * (button + gap), row2, button, 30, TRUE);
  }
  MoveWindow(g.statusText, margin, height - 22, width - margin * 2, 18, TRUE);
}

void set_font(HWND control, HFONT font) {
  SendMessageW(control, WM_SETFONT, (WPARAM)font, TRUE);
}

HWND make_button(HWND parent, const wchar_t* text, int id) {
  HWND button = CreateWindowExW(0, L"BUTTON", text, WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, 0,
                                0, 10, 10, parent, (HMENU)(INT_PTR)id, nullptr, nullptr);
  set_font(button, g.font);
  return button;
}

void update_buttons() {
  bool results = g.page == 0;
  bool quarantined = g.page == 1;
  bool can_act = !g.scanning;

  EnableWindow(g.scanFile, can_act);
  EnableWindow(g.scanFolder, can_act);
  EnableWindow(g.update, can_act);
  EnableWindow(g.startEngine, can_act && !g.engine.running && !g.starting);
  EnableWindow(g.stopButton, g.scanning);
  EnableWindow(g.quarantineButton, can_act && results);
  EnableWindow(g.restoreButton, can_act && quarantined);
  EnableWindow(g.removeButton, can_act && (results || quarantined));
  EnableWindow(g.openFolderButton, can_act && (results || quarantined));
}

void add_row(const std::wstring& a, const std::wstring& b, const std::wstring& c, const std::wstring& d,
             const std::wstring& e) {
  int index = (int)SendMessageW(g.list, LVM_GETITEMCOUNT, 0, 0);
  LVITEMW item{};
  item.mask = LVIF_TEXT;
  item.iItem = index;
  item.iSubItem = 0;
  item.pszText = (LPWSTR)a.c_str();
  SendMessageW(g.list, LVM_INSERTITEMW, 0, (LPARAM)&item);
  const std::wstring* rest[4] = {&b, &c, &d, &e};
  for (int i = 0; i < 4; ++i) {
    LVITEMW sub{};
    sub.iSubItem = i + 1;
    sub.pszText = (LPWSTR)rest[i]->c_str();
    SendMessageW(g.list, LVM_SETITEMTEXTW, (WPARAM)index, (LPARAM)&sub);
  }
}

void add_column(const wchar_t* text, int width) {
  LVCOLUMNW column{};
  column.mask = LVCF_TEXT | LVCF_WIDTH | LVCF_SUBITEM;
  column.pszText = (LPWSTR)text;
  column.cx = width;
  SendMessageW(g.list, LVM_INSERTCOLUMNW, 0, (LPARAM)&column);
}

const wchar_t* threat_state(int state) {
  if (state == 1) return L"In quarantine";
  if (state == 2) return L"Removed";
  return L"Found";
}

void refresh_list() {
  while (SendMessageW(g.list, LVM_DELETECOLUMN, 0, 0) != 0) {
  }
  SendMessageW(g.list, LVM_DELETEALLITEMS, 0, 0);

  if (g.page == 0) {
    add_column(L"File", 300);
    add_column(L"Threat", 260);
    add_column(L"Size", 90);
    add_column(L"When", 130);
    add_column(L"State", 110);
    for (const guard::Threat& item : g.store.threats) {
      add_row(guard::file_name(item.path), item.signature, guard::format_size(item.size),
              guard::format_time(item.at), threat_state(item.state));
    }
  } else if (g.page == 1) {
    add_column(L"File", 300);
    add_column(L"Threat", 260);
    add_column(L"Size", 90);
    add_column(L"Quarantined", 180);
    for (const guard::QuarantineItem& item : g.store.quarantine) {
      add_row(guard::file_name(item.original), item.signature, guard::format_size(item.size),
              guard::format_time(item.at), L"");
    }
  } else {
    add_column(L"Target", 330);
    add_column(L"Files", 70);
    add_column(L"Threats", 70);
    add_column(L"Errors", 70);
    add_column(L"Started", 140);
  }
  if (g.page == 2) {
    for (const guard::HistoryItem& item : g.store.history) {
      std::wstring result = item.cancelled ? L"Stopped" : L"Finished";
      add_row(item.target, std::to_wstring(item.files), std::to_wstring(item.threats),
              std::to_wstring(item.errors), guard::format_time(item.startedAt) + L" " + result);
    }
  }

  for (int i = 0; i < 3; ++i) {
    EnableWindow(g.nav[i], i != g.page);
  }
  update_buttons();
}

void show_page(int page) {
  g.page = page;
  refresh_list();
}

int selected_row() {
  return (int)SendMessageW(g.list, LVM_GETNEXTITEM, (WPARAM)-1, LVNI_SELECTED);
}

// ---------------------------------------------------------------- work

struct ScanJob {
  std::wstring root;
};

DWORD WINAPI scan_thread(LPVOID parameter) {
  ScanJob* job = (ScanJob*)parameter;
  std::wstring root = job->root;
  delete job;

  std::vector<std::wstring> files = guard::list_files(root, &g.cancel);
  for (const std::wstring& file : files) {
    if (InterlockedCompareExchange(&g.cancel, 0, 0) != 0) break;
    PostMessageW(g.window, WM_SCAN_PROGRESS, 0, (LPARAM)new std::wstring(file));

    std::wstring signature;
    std::wstring error;
    guard::ScanOutcome outcome = guard::engine_scan(file, signature, error);
    if (outcome == guard::ScanOutcome::Infected) {
      guard::Threat* threat = new guard::Threat();
      threat->path = file;
      threat->signature = signature;
      threat->at = guard::now_ticks();
      WIN32_FILE_ATTRIBUTE_DATA data{};
      if (GetFileAttributesExW(file.c_str(), GetFileExInfoStandard, &data)) {
        threat->size = ((unsigned long long)data.nFileSizeHigh << 32) | data.nFileSizeLow;
      }
      PostMessageW(g.window, WM_SCAN_THREAT, 0, (LPARAM)threat);
    } else if (outcome == guard::ScanOutcome::Error) {
      PostMessageW(g.window, WM_SCAN_ERROR, 0, (LPARAM)new std::wstring(error));
    }
  }

  bool cancelled = InterlockedCompareExchange(&g.cancel, 0, 0) != 0;
  PostMessageW(g.window, WM_SCAN_DONE, cancelled ? 1 : 0, (LPARAM)new std::wstring(root));
  return 0;
}

DWORD WINAPI engine_watch_thread(LPVOID) {
  // A short wait: the answer is either "there is an engine" or "there is not".
  guard::engine_wait_ready(2);
  PostMessageW(g.window, WM_ENGINE_READY, 0, 0);
  return 0;
}

// Starts the engine on a worker thread: our database is copied first, then the
// engine needs time to load it.
DWORD WINAPI start_engine_thread(LPVOID) {
  PostMessageW(g.window, WM_ENGINE_STEP, 0,
               (LPARAM)new std::wstring(L"Installing the virus database..."));
  std::wstring output;
  if (!guard::engine_update(output)) {
    std::wstring text = L"The virus database could not be installed.";
    if (!output.empty()) text += L"\n\n" + short_output(output);
    PostMessageW(g.window, WM_ENGINE_READY, 0, (LPARAM)new std::wstring(text));
    return 0;
  }

  PostMessageW(g.window, WM_ENGINE_STEP, 0, (LPARAM)new std::wstring(L"Starting the engine..."));
  std::wstring error;
  if (!guard::engine_start(error)) {
    PostMessageW(g.window, WM_ENGINE_READY, 0, (LPARAM)new std::wstring(error));
    return 0;
  }

  // The engine loads the database first, then opens the port.
  if (!guard::engine_wait_ready(120)) {
    std::wstring text = L"The engine opened no answer on 127.0.0.1:3310 after two minutes.";
    std::wstring detail = guard::engine_log_tail();
    if (!detail.empty()) text += L" " + detail;
    PostMessageW(g.window, WM_ENGINE_READY, 0, (LPARAM)new std::wstring(text));
    return 0;
  }
  PostMessageW(g.window, WM_ENGINE_READY, 0, 0);
  return 0;
}

void begin_start_engine() {
  if (g.starting) {
    set_message(L"The engine is starting...");
    return;
  }
  g.starting = true;
  update_buttons();
  set_message(L"Starting the engine...");
  CloseHandle(CreateThread(nullptr, 0, start_engine_thread, nullptr, 0, nullptr));
}

DWORD WINAPI update_thread(LPVOID) {
  std::wstring output;
  bool ok = guard::engine_update(output);
  PostMessageW(g.window, WM_UPDATE_DONE, ok ? 1 : 0, (LPARAM)new std::wstring(output));
  return 0;
}

// ---------------------------------------------------------------- real-time

// A file is checked only after it stops changing: a download arrives in pieces,
// and a half-written file is either a false alarm or a miss.
struct FileStamp {
  unsigned long long size = 0;
  unsigned long long written = 0;
};

struct RealtimeHit {
  std::wstring path;
  std::wstring signature;
  unsigned long long size = 0;
  bool moved = false;  // it is in quarantine now
  guard::QuarantineItem item;
};

unsigned long long file_ticks() {
  FILETIME now{};
  GetSystemTimeAsFileTime(&now);
  return ((unsigned long long)now.dwHighDateTime << 32) | now.dwLowDateTime;
}

bool under_folder(const std::wstring& path, const std::wstring& folder) {
  if (folder.empty() || path.size() <= folder.size()) return false;
  return _wcsnicmp(path.c_str(), folder.c_str(), folder.size()) == 0;
}

// Where new files land: a download, a mail attachment saved from a mail
// program, something dropped on the desktop, and a temporary copy.
std::vector<std::wstring> watched_folders() {
  std::vector<std::wstring> folders;
  wchar_t home[MAX_PATH] = {0};
  DWORD got = GetEnvironmentVariableW(L"USERPROFILE", home, MAX_PATH);
  if (got > 0 && got < MAX_PATH) {
    std::wstring root = home;
    for (const wchar_t* name : {L"Downloads", L"Desktop", L"Documents"}) {
      std::wstring path = guard::join_path(root, name);
      if (guard::file_exists(path)) folders.push_back(path);
    }
  }
  wchar_t temporary[MAX_PATH] = {0};
  DWORD length = GetTempPathW(MAX_PATH, temporary);
  if (length > 0 && length < MAX_PATH) {
    std::wstring path = temporary;
    while (!path.empty() && (path.back() == L'\\' || path.back() == L'/')) path.pop_back();
    if (!path.empty()) folders.push_back(path);
  }
  return folders;
}

void stamp_scan(const std::wstring& folder, int depth, std::map<std::wstring, FileStamp>& seen,
                std::vector<std::pair<std::wstring, FileStamp>>& fresh, unsigned long long now, bool report) {
  WIN32_FIND_DATAW found{};
  HANDLE search = FindFirstFileW(guard::join_path(folder, L"*").c_str(), &found);
  if (search == INVALID_HANDLE_VALUE) return;
  do {
    std::wstring name = found.cFileName;
    if (name == L"." || name == L"..") continue;
    std::wstring path = folder + L"\\" + name;
    if ((found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
      if (depth > 0 && (found.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0)
        stamp_scan(path, depth - 1, seen, fresh, now, report);
      continue;
    }
    if ((found.dwFileAttributes & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_DEVICE)) != 0) continue;
    FileStamp stamp;
    stamp.size = ((unsigned long long)found.nFileSizeHigh << 32) | found.nFileSizeLow;
    stamp.written =
        ((unsigned long long)found.ftLastWriteTime.dwHighDateTime << 32) | found.ftLastWriteTime.dwLowDateTime;
    // Still being written in the last second, or too big to check in the background.
    if (stamp.size == 0 || stamp.written + 10000000ULL > now) continue;
    std::map<std::wstring, FileStamp>::iterator known = seen.find(path);
    bool changed =
        known == seen.end() || known->second.size != stamp.size || known->second.written != stamp.written;
    seen[path] = stamp;
    if (report && changed && stamp.size <= 64ULL * 1024 * 1024) fresh.push_back(std::make_pair(path, stamp));
  } while (FindNextFileW(search, &found));
  FindClose(search);
}

DWORD WINAPI realtime_thread(LPVOID) {
  std::map<std::wstring, FileStamp> seen;
  std::vector<std::wstring> folders = watched_folders();
  std::wstring skipData = guard::data_dir();
  std::wstring skipEngine = guard::engine_dir();

  {
    // What is already there is not new.
    std::vector<std::pair<std::wstring, FileStamp>> old;
    unsigned long long now = file_ticks();
    for (const std::wstring& folder : folders) stamp_scan(folder, 3, seen, old, now, false);
  }

  while (InterlockedCompareExchange(&g.realtimeOn, 1, 1) == 1) {
    Sleep(1500);
    if (InterlockedCompareExchange(&g.realtimeOn, 1, 1) != 1) break;

    std::vector<std::pair<std::wstring, FileStamp>> fresh;
    unsigned long long now = file_ticks();
    for (const std::wstring& folder : folders) stamp_scan(folder, 3, seen, fresh, now, true);

    for (const std::pair<std::wstring, FileStamp>& item : fresh) {
      if (InterlockedCompareExchange(&g.realtimeOn, 1, 1) != 1) break;
      if (under_folder(item.first, skipData) || under_folder(item.first, skipEngine)) continue;

      std::wstring signature;
      std::wstring error;
      guard::ScanOutcome outcome = guard::engine_scan(item.first, signature, error);
      if (outcome == guard::ScanOutcome::Clean) {
        InterlockedIncrement(&g.realtimeFiles);
        continue;
      }
      if (outcome != guard::ScanOutcome::Infected) continue;

      InterlockedIncrement(&g.realtimeThreats);
      RealtimeHit* hit = new RealtimeHit();
      hit->path = item.first;
      hit->signature = signature;
      hit->size = item.second.size;
      hit->item.id = guard::new_id();
      hit->item.original = item.first;
      hit->item.signature = signature;
      hit->item.size = item.second.size;
      hit->item.at = guard::now_ticks();
      // The file goes to quarantine before the window hears about it, so a
      // newer, faster copy cannot slip in.
      hit->moved = guard::move_file(item.first, g.store.payload_path(hit->item.id));
      PostMessageW(g.window, WM_REALTIME_HIT, 0, (LPARAM)hit);
    }
  }
  return 0;
}

bool read_realtime_setting() {
  FILE* file = nullptr;
  if (_wfopen_s(&file, guard::join_path(guard::data_dir(), L"realtime.txt").c_str(), L"rb") != 0 || !file)
    return false;
  char text[8] = {0};
  size_t got = fread(text, 1, sizeof text - 1, file);
  fclose(file);
  return got > 0 && text[0] == '1';
}

void save_realtime_setting(bool on) {
  guard::make_dirs(guard::data_dir());
  FILE* file = nullptr;
  if (_wfopen_s(&file, guard::join_path(guard::data_dir(), L"realtime.txt").c_str(), L"wb") != 0 || !file) return;
  fputs(on ? "1" : "0", file);
  fclose(file);
}

void show_realtime_button() {
  SetWindowTextW(g.realtime, g.realtimeOn ? L"Real-time: on" : L"Real-time: off");
}

void start_realtime() {
  if (InterlockedCompareExchange(&g.realtimeOn, 0, 0) != 0) return;
  if (!g.engine.running) {
    set_message(L"Start the engine first. Real-time protection needs it.");
    return;
  }
  g.realtimeWanted = true;
  save_realtime_setting(true);
  InterlockedExchange(&g.realtimeFiles, 0);
  InterlockedExchange(&g.realtimeThreats, 0);
  InterlockedExchange(&g.realtimeOn, 1);
  show_realtime_button();
  CloseHandle(CreateThread(nullptr, 0, realtime_thread, nullptr, 0, nullptr));
  set_message(L"Real-time protection is on: Downloads, Desktop, Documents and Temp.");
}

void stop_realtime() {
  InterlockedExchange(&g.realtimeOn, 0);
  g.realtimeWanted = false;
  save_realtime_setting(false);
  show_realtime_button();
  wchar_t line[176] = {0};
  swprintf_s(line, L"Real-time protection is off. It checked %ld files and stopped %ld threats.",
             InterlockedCompareExchange(&g.realtimeFiles, 0, 0),
             InterlockedCompareExchange(&g.realtimeThreats, 0, 0));
  set_message(line);
}

void toggle_realtime() {
  if (InterlockedCompareExchange(&g.realtimeOn, 0, 0) != 0)
    stop_realtime();
  else
    start_realtime();
}

void start_scan(const std::wstring& root) {
  if (g.scanning) {
    set_message(L"A scan is already running.");
    return;
  }
  if (!guard::file_exists(root)) {
    MessageBoxW(g.window, L"That file or folder is not there any more.", L"Lined Guard", MB_ICONINFORMATION);
    return;
  }
  if (!g.engine.running) {
    int answer = MessageBoxW(g.window, L"The engine is not running. Start it now?", L"Lined Guard",
                             MB_ICONQUESTION | MB_YESNO);
    if (answer != IDYES) return;
    begin_start_engine();
    return;
  }

  g.scanning = true;
  InterlockedExchange(&g.cancel, 0);
  g.scanStart = guard::now_ticks();
  g.scanFiles = 0;
  g.scanThreats = 0;
  g.scanErrors = 0;
  g.firstError.clear();
  ShowWindow(g.progress, SW_SHOW);
  SendMessageW(g.progress, PBM_SETMARQUEE, TRUE, 30);
  set_message(L"Scanning " + root);
  update_buttons();

  ScanJob* job = new ScanJob();
  job->root = root;
  CloseHandle(CreateThread(nullptr, 0, scan_thread, job, 0, nullptr));
}

void quarantine_selected() {
  int index = selected_row();
  if (index < 0 || index >= (int)g.store.threats.size()) {
    set_message(L"Pick a file in the list first.");
    return;
  }
  guard::Threat& threat = g.store.threats[(size_t)index];
  if (threat.state == 1) {
    set_message(L"That file is already in quarantine.");
    return;
  }
  guard::QuarantineItem item;
  item.id = guard::new_id();
  item.original = threat.path;
  item.signature = threat.signature;
  item.size = threat.size;
  item.at = guard::now_ticks();
  if (!guard::move_file(threat.path, g.store.payload_path(item.id))) {
    MessageBoxW(g.window, L"The file could not be moved. It may be in use.", L"Lined Guard",
                MB_ICONWARNING);
    return;
  }
  threat.state = 1;
  g.store.quarantine.insert(g.store.quarantine.begin(), item);
  g.store.save_threats();
  g.store.save_quarantine();
  refresh_list();
  set_message(L"Moved to quarantine: " + guard::file_name(item.original));
}

void restore_selected() {
  int index = selected_row();
  if (index < 0 || index >= (int)g.store.quarantine.size()) {
    set_message(L"Pick a file in the list first.");
    return;
  }
  guard::QuarantineItem item = g.store.quarantine[(size_t)index];
  if (!guard::move_file(g.store.payload_path(item.id), item.original)) {
    MessageBoxW(g.window, L"The file could not be put back. It may be in use.", L"Lined Guard",
                MB_ICONWARNING);
    return;
  }
  g.store.quarantine.erase(g.store.quarantine.begin() + index);
  for (guard::Threat& threat : g.store.threats) {
    if (threat.path == item.original && threat.state == 1) threat.state = 0;
  }
  g.store.save_threats();
  g.store.save_quarantine();
  refresh_list();
  set_message(L"Put back: " + item.original);
}

void remove_selected() {
  int index = selected_row();
  if (index < 0) {
    set_message(L"Pick a file in the list first.");
    return;
  }
  if (g.page == 1) {
    if (index >= (int)g.store.quarantine.size()) return;
    guard::QuarantineItem item = g.store.quarantine[(size_t)index];
    DeleteFileW(g.store.payload_path(item.id).c_str());
    g.store.quarantine.erase(g.store.quarantine.begin() + index);
    g.store.save_quarantine();
    refresh_list();
    set_message(L"Deleted from quarantine: " + guard::file_name(item.original));
    return;
  }
  if (g.page != 0 || index >= (int)g.store.threats.size()) return;
  guard::Threat& threat = g.store.threats[(size_t)index];
  if (threat.state == 1) {
    set_message(L"That file is in quarantine. Delete it from the quarantine list.");
    return;
  }
  int answer = MessageBoxW(g.window, (L"Delete " + threat.path + L"?").c_str(), L"Lined Guard",
                           MB_ICONWARNING | MB_YESNO);
  if (answer != IDYES) return;
  if (!DeleteFileW(threat.path.c_str())) {
    MessageBoxW(g.window, L"The file could not be deleted. It may be in use.", L"Lined Guard",
                MB_ICONWARNING);
    return;
  }
  threat.state = 2;
  g.store.save_threats();
  refresh_list();
  set_message(L"Deleted: " + threat.path);
}

void open_containing_folder() {
  int index = selected_row();
  if (index < 0) return;
  std::wstring path;
  if (g.page == 0 && index < (int)g.store.threats.size()) {
    path = g.store.threats[(size_t)index].path;
  } else if (g.page == 1 && index < (int)g.store.quarantine.size()) {
    path = g.store.quarantine[(size_t)index].original;
  }
  if (path.empty()) return;
  std::wstring args = L"/select,\"" + path + L"\"";
  if (!guard::file_exists(path)) {
    size_t slash = path.find_last_of(L'\\');
    path = slash == std::wstring::npos ? path : path.substr(0, slash);
    args = L"\"" + path + L"\"";
  }
  ShellExecuteW(nullptr, L"open", L"explorer.exe", args.c_str(), nullptr, SW_SHOWNORMAL);
}

void choose_file() {
  wchar_t file[MAX_PATH] = {0};
  OPENFILENAMEW dialog{};
  dialog.lStructSize = sizeof dialog;
  dialog.hwndOwner = g.window;
  dialog.lpstrFilter = L"All files\0*.*\0";
  dialog.lpstrFile = file;
  dialog.nMaxFile = MAX_PATH;
  dialog.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST;
  dialog.lpstrTitle = L"Choose a file to scan";
  if (GetOpenFileNameW(&dialog)) start_scan(file);
}

void choose_folder() {
  wchar_t folder[MAX_PATH] = {0};
  BROWSEINFOW browse{};
  browse.hwndOwner = g.window;
  browse.lpszTitle = L"Choose a folder to scan";
  browse.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
  LPITEMIDLIST id = SHBrowseForFolderW(&browse);
  if (!id) return;
  if (SHGetPathFromIDListW(id, folder)) start_scan(folder);
  CoTaskMemFree(id);
}

void start_engine_now() {
  if (g.engine.running) {
    set_message(L"The engine is already running.");
    return;
  }
  if (g.starting) {
    set_message(L"The engine is starting...");
    return;
  }
  begin_start_engine();
}

void update_signatures() {
  if (g.scanning) return;
  set_message(L"Installing signatures...");
  EnableWindow(g.update, FALSE);
  CloseHandle(CreateThread(nullptr, 0, update_thread, nullptr, 0, nullptr));
}

// ---------------------------------------------------------------- window

void create_controls(HWND window) {
  HINSTANCE instance = (HINSTANCE)GetWindowLongPtrW(window, GWLP_HINSTANCE);
  g.font = CreateFontW(-15, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                       CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
  g.bold = CreateFontW(-26, 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                       CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
  g.smallFont = CreateFontW(-13, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                        CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");

  g.title = CreateWindowExW(0, L"STATIC", L"Lined Guard", WS_CHILD | WS_VISIBLE | SS_LEFT, 0, 0, 10, 10,
                            window, (HMENU)(INT_PTR)IDC_TITLE, instance, nullptr);
  set_font(g.title, g.bold);

  g.subtitle = CreateWindowExW(0, L"STATIC", L"Antivirus for Windows", WS_CHILD | WS_VISIBLE | SS_LEFT, 0, 0,
                               10, 10, window, (HMENU)(INT_PTR)IDC_SUBTITLE, instance, nullptr);
  set_font(g.subtitle, g.smallFont);

  g.engineText = CreateWindowExW(0, L"STATIC", L"Engine: checking...",
                                 WS_CHILD | WS_VISIBLE | SS_RIGHT, 0, 0, 10, 10, window,
                                 (HMENU)(INT_PTR)IDC_STATUS, instance, nullptr);
  set_font(g.engineText, g.smallFont);

  g.nav[0] = make_button(window, L"Scan results", IDC_PAGE_RESULTS);
  g.nav[1] = make_button(window, L"Quarantine", IDC_PAGE_QUARANTINE);
  g.nav[2] = make_button(window, L"History", IDC_PAGE_HISTORY);

  g.progress = CreateWindowExW(0, PROGRESS_CLASSW, L"", WS_CHILD | PBS_MARQUEE, 0, 0, 10, 10, window,
                               (HMENU)(INT_PTR)IDC_PROGRESS, instance, nullptr);

  g.list = CreateWindowExW(WS_EX_CLIENTEDGE, WC_LISTVIEWW, L"",
                           WS_CHILD | WS_VISIBLE | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL |
                               LVS_SHOWSELALWAYS,
                           0, 0, 10, 10, window, (HMENU)(INT_PTR)IDC_LIST, instance, nullptr);
  SendMessageW(g.list, LVM_SETEXTENDEDLISTVIEWSTYLE, 0,
               LVS_EX_FULLROWSELECT | LVS_EX_DOUBLEBUFFER | LVS_EX_GRIDLINES);
  set_font(g.list, g.font);

  g.scanFile = make_button(window, L"Scan a file...", IDC_SCANFILE);
  g.scanFolder = make_button(window, L"Scan a folder...", IDC_SCANFOLDER);
  g.update = make_button(window, L"Update signatures", IDC_UPDATE);
  g.startEngine = make_button(window, L"Start engine", IDC_STARTENGINE);
  g.stopButton = make_button(window, L"Stop", IDC_STOP);
  g.realtime = make_button(window, L"Real-time: off", IDC_REALTIME);

  g.quarantineButton = make_button(window, L"Quarantine", IDC_QUARANTINE);
  g.restoreButton = make_button(window, L"Put back", IDC_RESTORE);
  g.removeButton = make_button(window, L"Delete", IDC_REMOVE);
  g.openFolderButton = make_button(window, L"Show in folder", IDC_OPENFOLDER);

  g.statusText = CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_LEFT | SS_ENDELLIPSIS, 0, 0,
                                 10, 10, window, nullptr, instance, nullptr);
  set_font(g.statusText, g.smallFont);
}

LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_CREATE: {
      g.window = window;
      create_controls(window);
      g.store.load();
      show_page(0);
      g.realtimeWanted = read_realtime_setting();
      show_realtime_button();
      set_message(L"Ready. The engine answers on 127.0.0.1:3310.");
      CloseHandle(CreateThread(nullptr, 0, engine_watch_thread, nullptr, 0, nullptr));
      return 0;
    }
    case WM_SIZE:
      layout_controls(window);
      return 0;
    case WM_GETMINMAXINFO: {
      MINMAXINFO* info = (MINMAXINFO*)lparam;
      info->ptMinTrackSize.x = 900;
      info->ptMinTrackSize.y = 620;
      return 0;
    }
    case WM_COMMAND: {
      switch (LOWORD(wparam)) {
        case IDC_PAGE_RESULTS:
          show_page(0);
          return 0;
        case IDC_PAGE_QUARANTINE:
          show_page(1);
          return 0;
        case IDC_PAGE_HISTORY:
          show_page(2);
          return 0;
        case IDC_SCANFILE:
          choose_file();
          return 0;
        case IDC_SCANFOLDER:
          choose_folder();
          return 0;
        case IDC_UPDATE:
          update_signatures();
          return 0;
        case IDC_STARTENGINE:
          start_engine_now();
          return 0;
        case IDC_STOP:
          if (g.scanning) {
            InterlockedExchange(&g.cancel, 1);
            set_message(L"Stopping...");
          }
          return 0;
        case IDC_REALTIME:
          toggle_realtime();
          return 0;
        case IDC_QUARANTINE:
          quarantine_selected();
          return 0;
        case IDC_RESTORE:
          restore_selected();
          return 0;
        case IDC_REMOVE:
          remove_selected();
          return 0;
        case IDC_OPENFOLDER:
          open_containing_folder();
          return 0;
        default:
          break;
      }
      break;
    }
    case WM_NOTIFY: {
      NMHDR* header = (NMHDR*)lparam;
      if (header->idFrom == IDC_LIST && header->code == NM_DBLCLK) {
        open_containing_folder();
        return 0;
      }
      break;
    }
    case WM_SCAN_PROGRESS: {
      std::wstring* file = (std::wstring*)lparam;
      g.scanFiles += 1;
      set_message(L"Scanning " + std::to_wstring(g.scanFiles) + L" files, " +
                  std::to_wstring(g.scanThreats) + L" threats: " + guard::file_name(*file));
      delete file;
      return 0;
    }
    case WM_SCAN_THREAT: {
      guard::Threat* threat = (guard::Threat*)lparam;
      g.scanThreats += 1;
      g.store.threats.insert(g.store.threats.begin(), *threat);
      delete threat;
      g.store.save_threats();
      if (g.page == 0) refresh_list();
      return 0;
    }
    case WM_SCAN_ERROR: {
      std::wstring* error = (std::wstring*)lparam;
      g.scanErrors += 1;
      if (g.firstError.empty()) g.firstError = *error;
      delete error;
      return 0;
    }
    case WM_SCAN_DONE: {
      std::wstring* target = (std::wstring*)lparam;
      bool cancelled = wparam != 0;

      guard::HistoryItem item;
      item.target = *target;
      item.startedAt = g.scanStart;
      item.finishedAt = guard::now_ticks();
      item.files = g.scanFiles;
      item.threats = g.scanThreats;
      item.errors = g.scanErrors;
      item.cancelled = cancelled;
      g.store.history.insert(g.store.history.begin(), item);
      g.store.save_history();

      g.scanning = false;
      SendMessageW(g.progress, PBM_SETMARQUEE, FALSE, 0);
      ShowWindow(g.progress, SW_HIDE);

      std::wstring line = (cancelled ? L"Stopped after " : L"Finished: ") +
                          std::to_wstring(g.scanFiles) + L" files, " +
                          std::to_wstring(g.scanThreats) + L" threats, " +
                          std::to_wstring(g.scanErrors) + L" problems";
      if (!g.firstError.empty()) line += L". First problem: " + g.firstError;
      set_message(line);
      refresh_list();
      delete target;
      return 0;
    }
    case WM_ENGINE_READY: {
      std::wstring* failure = (std::wstring*)lparam;
      g.starting = false;
      g.engine = guard::engine_status();
      set_engine_line();
      update_buttons();
      if (failure != nullptr) {
        std::wstring text = *failure;
        delete failure;
        if (text.empty()) text = L"The engine did not start, and it said nothing about why.";
        set_message(L"Engine start failed: " + text);
        MessageBoxW(g.window, text.c_str(), L"Lined Guard: the engine did not start", MB_ICONWARNING);
        return 0;
      }
      if (g.engine.running) {
        if (g.realtimeWanted && InterlockedCompareExchange(&g.realtimeOn, 0, 0) == 0)
          start_realtime();
        else
          set_message(L"The engine is running.");
      }
      return 0;
    }
    case WM_ENGINE_STEP: {
      std::wstring* step = (std::wstring*)lparam;
      set_message(*step);
      delete step;
      return 0;
    }
    case WM_UPDATE_DONE: {
      std::wstring* output = (std::wstring*)lparam;
      std::wstring text = *output;
      delete output;
      g.engine = guard::engine_status();
      set_engine_line();
      update_buttons();
      if (wparam == 0) {
        std::wstring shortText = short_output(text);
        if (shortText.empty()) shortText = L"The updater gave no reason.";
        set_message(L"Update failed: " + shortText);
        MessageBoxW(g.window, shortText.c_str(), L"Lined Guard: the update failed", MB_ICONWARNING);
        return 0;
      }
      size_t line_end = text.find(L'\n');
      if (line_end != std::wstring::npos) text = text.substr(0, line_end);
      if (text.empty()) text = L"Update finished.";
      set_message(L"Signatures: " + text);
      return 0;
    }
    case WM_REALTIME_HIT: {
      RealtimeHit* hit = (RealtimeHit*)lparam;
      guard::Threat threat;
      threat.path = hit->path;
      threat.signature = hit->signature;
      threat.size = hit->size;
      threat.at = guard::now_ticks();
      threat.state = hit->moved ? 1 : 0;
      g.store.threats.insert(g.store.threats.begin(), threat);
      if (hit->moved) g.store.quarantine.insert(g.store.quarantine.begin(), hit->item);
      g.store.save_threats();
      if (hit->moved) g.store.save_quarantine();
      if (g.page == 0) refresh_list();
      if (hit->moved)
        set_message(L"Real-time: stopped " + guard::file_name(hit->path) + L" (" + hit->signature + L")");
      else
        set_message(L"Real-time: found " + guard::file_name(hit->path) + L" (" + hit->signature +
                    L"), but the file is in use and could not be moved.");
      delete hit;
      return 0;
    }
    case WM_CLOSE:
      // The choice is kept for the next start; only the thread stops.
      InterlockedExchange(&g.realtimeOn, 0);
      DestroyWindow(window);
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
    default:
      break;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  INITCOMMONCONTROLSEX controls{};
  controls.dwSize = sizeof controls;
  controls.dwICC = ICC_STANDARD_CLASSES | ICC_LISTVIEW_CLASSES | ICC_PROGRESS_CLASS;
  InitCommonControlsEx(&controls);

  WSADATA winsock{};
  WSAStartup(MAKEWORD(2, 2), &winsock);

  WNDCLASSEXW window_class{};
  window_class.cbSize = sizeof window_class;
  window_class.lpfnWndProc = window_proc;
  window_class.hInstance = instance;
  window_class.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  window_class.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  window_class.lpszClassName = kClassName;
  if (!RegisterClassExW(&window_class)) return 1;

  HWND window = CreateWindowExW(0, kClassName, L"Lined Guard", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT,
                                CW_USEDEFAULT, 1020, 700, nullptr, nullptr, instance, nullptr);
  if (!window) return 1;

  ShowWindow(window, show);
  UpdateWindow(window);

  MSG message{};
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }

  WSACleanup();
  CoUninitialize();
  return 0;
}
