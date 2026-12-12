// Files on disk, the virus database folder, and the socket the engine answers
// on. Nothing here needs a runtime: plain Win32 and the C library.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601  // the start call keeps its output, which needs Vista or later
#endif
#include "core.h"

#include <shlobj.h>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <cwchar>
#include <cwctype>

namespace guard {
namespace {

std::string wide_to_utf8(const std::wstring& text) {
  if (text.empty()) return std::string();
  int need = WideCharToMultiByte(CP_UTF8, 0, text.c_str(), (int)text.size(), nullptr, 0, nullptr, nullptr);
  std::string out((size_t)need, '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.c_str(), (int)text.size(), &out[0], need, nullptr, nullptr);
  return out;
}

std::wstring utf8_to_wide(const std::string& text) {
  if (text.empty()) return std::wstring();
  int need = MultiByteToWideChar(CP_UTF8, 0, text.c_str(), (int)text.size(), nullptr, 0);
  std::wstring out((size_t)need, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.c_str(), (int)text.size(), &out[0], need);
  return out;
}

std::vector<std::string> split_tabs(const std::string& line) {
  std::vector<std::string> parts;
  size_t start = 0;
  for (;;) {
    size_t tab = line.find('\t', start);
    if (tab == std::string::npos) {
      parts.push_back(line.substr(start));
      return parts;
    }
    parts.push_back(line.substr(start, tab - start));
    start = tab + 1;
  }
}

long long to_number(const std::string& text) {
  return _strtoi64(text.c_str(), nullptr, 10);
}

std::vector<std::string> read_lines(const std::wstring& path) {
  std::vector<std::string> lines;
  FILE* file = nullptr;
  if (_wfopen_s(&file, path.c_str(), L"rb") != 0 || !file) return lines;
  std::string all;
  char buffer[8192];
  size_t got = 0;
  while ((got = fread(buffer, 1, sizeof buffer, file)) > 0) all.append(buffer, got);
  fclose(file);
  if (all.compare(0, 3, "\xEF\xBB\xBF") == 0) all.erase(0, 3);
  size_t start = 0;
  while (start < all.size()) {
    size_t end = all.find('\n', start);
    if (end == std::string::npos) end = all.size();
    std::string line = all.substr(start, end - start);
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (!line.empty()) lines.push_back(line);
    start = end + 1;
  }
  return lines;
}

void write_lines(const std::wstring& path, const std::string& text) {
  make_dirs(data_dir());
  FILE* file = nullptr;
  if (_wfopen_s(&file, path.c_str(), L"wb") != 0 || !file) return;
  fwrite(text.data(), 1, text.size(), file);
  fclose(file);
}

SOCKET connect_engine(int timeout_ms) {
  SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) return INVALID_SOCKET;
  DWORD wait = (DWORD)timeout_ms;
  setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, (const char*)&wait, sizeof wait);
  setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, (const char*)&wait, sizeof wait);

  sockaddr_in address{};
  address.sin_family = AF_INET;
  address.sin_port = htons((unsigned short)kEnginePort);
  inet_pton(AF_INET, "127.0.0.1", &address.sin_addr);
  if (connect(sock, (sockaddr*)&address, sizeof address) != 0) {
    closesocket(sock);
    return INVALID_SOCKET;
  }
  return sock;
}

bool send_all(SOCKET sock, const char* data, int length) {
  int sent = 0;
  while (sent < length) {
    int wrote = send(sock, data + sent, length - sent, 0);
    if (wrote <= 0) return false;
    sent += wrote;
  }
  return true;
}

// The engine ends every answer with a NUL byte.
bool read_reply(SOCKET sock, char* out, int size) {
  int used = 0;
  while (used < size - 1) {
    int got = recv(sock, out + used, size - 1 - used, 0);
    if (got <= 0) break;
    used += got;
    out[used] = '\0';
    if (memchr(out, 0, (size_t)used) != nullptr) return used > 0;
  }
  out[used] = '\0';
  return used > 0;
}

std::wstring trim(const std::wstring& text) {
  size_t first = text.find_first_not_of(L" \t\r\n");
  if (first == std::wstring::npos) return std::wstring();
  size_t last = text.find_last_not_of(L" \t\r\n");
  return text.substr(first, last - first + 1);
}

bool ends_with(const std::wstring& text, const wchar_t* tail) {
  size_t length = wcslen(tail);
  return text.size() >= length && text.compare(text.size() - length, length, tail) == 0;
}

void parse_version(const std::wstring& reply, EngineStatus& status) {
  // "ClamAV 1.5.5/27555/Thu Dec 11 09:00:00 2026"
  std::wstring text = reply;
  size_t space = text.find(L' ');
  if (space == std::wstring::npos) {
    status.product = text;
    status.version = text;
    return;
  }
  status.product = text.substr(0, space);
  std::wstring rest = text.substr(space + 1);
  std::vector<std::wstring> parts;
  size_t start = 0;
  for (;;) {
    size_t slash = rest.find(L'/', start);
    if (slash == std::wstring::npos) {
      parts.push_back(rest.substr(start));
      break;
    }
    parts.push_back(rest.substr(start, slash - start));
    start = slash + 1;
  }
  if (parts.size() > 0) status.version = parts[0];
  if (parts.size() > 1) status.signatures = parts[1];
  if (parts.size() > 2) {
    std::wstring date = parts[2];
    for (size_t i = 3; i < parts.size(); ++i) date += L"/" + parts[i];
    status.databaseDate = date;
  }
}

void walk_into(const std::wstring& dir, std::vector<std::wstring>& out, volatile LONG* cancel) {
  if (out.size() > 200000) return;
  std::wstring pattern = dir;
  if (!pattern.empty() && pattern.back() != L'\\') pattern += L'\\';
  pattern += L"*";

  WIN32_FIND_DATAW found{};
  HANDLE search = FindFirstFileW(pattern.c_str(), &found);
  if (search == INVALID_HANDLE_VALUE) return;
  do {
    if (cancel != nullptr && InterlockedCompareExchange(cancel, 0, 0) != 0) break;
    std::wstring name = found.cFileName;
    if (name == L"." || name == L"..") continue;
    std::wstring full = join_path(dir, name);
    if ((found.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) continue;
    if ((found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
      walk_into(full, out, cancel);
    } else {
      out.push_back(full);
    }
  } while (FindNextFileW(search, &found));
  FindClose(search);
}

// The last lines of a log file, on one line, so it fits in the status bar.
std::wstring last_lines(const std::wstring& path, int count) {
  std::vector<std::string> lines = read_lines(path);
  if (lines.empty()) return std::wstring();
  size_t start = lines.size() > (size_t)count ? lines.size() - (size_t)count : 0;
  std::string joined;
  for (size_t i = start; i < lines.size(); ++i) {
    if (!joined.empty()) joined += " | ";
    joined += lines[i];
  }
  return trim(utf8_to_wide(joined));
}

std::wstring tail_of(const std::wstring& path) {
  std::wstring text = last_lines(path, 4);
  return text;
}

}  // namespace

// ---------------------------------------------------------------- paths

std::wstring join_path(const std::wstring& dir, const std::wstring& name) {
  if (dir.empty()) return name;
  if (dir.back() == L'\\') return dir + name;
  return dir + L"\\" + name;
}

std::wstring exe_dir() {
  std::vector<wchar_t> buffer(MAX_PATH);
  for (;;) {
    DWORD got = GetModuleFileNameW(nullptr, buffer.data(), (DWORD)buffer.size());
    if (got == 0) return L".";
    if (got < buffer.size()) break;
    buffer.resize(buffer.size() * 2);
  }
  std::wstring full(buffer.data());
  size_t slash = full.find_last_of(L'\\');
  if (slash == std::wstring::npos) return L".";
  return full.substr(0, slash);
}

std::wstring engine_dir() { return join_path(exe_dir(), L"engine"); }

std::wstring data_dir() {
  static std::wstring cached;
  if (!cached.empty()) return cached;
  wchar_t base[MAX_PATH] = {0};
  std::wstring root;
  if (SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, base))) {
    root = base;
  } else {
    root = exe_dir();
  }
  cached = join_path(root, L"LinedGuard");
  make_dirs(cached);
  return cached;
}

std::wstring db_dir() { return join_path(data_dir(), L"db"); }

std::wstring config_path() { return join_path(data_dir(), L"guardd.conf"); }

long long now_ticks() {
  FILETIME now{};
  GetSystemTimeAsFileTime(&now);
  long long ticks = ((long long)now.dwHighDateTime << 32) | now.dwLowDateTime;
  return ticks;
}

std::wstring format_time(long long ticks) {
  FILETIME utc{};
  utc.dwLowDateTime = (DWORD)(ticks & 0xffffffff);
  utc.dwHighDateTime = (DWORD)(ticks >> 32);
  FILETIME local{};
  SYSTEMTIME parts{};
  if (ticks <= 0 || !FileTimeToLocalFileTime(&utc, &local) || !FileTimeToSystemTime(&local, &parts)) {
    return L"";
  }
  wchar_t text[64] = {0};
  swprintf_s(text, L"%04d-%02d-%02d %02d:%02d", parts.wYear, parts.wMonth, parts.wDay, parts.wHour,
             parts.wMinute);
  return text;
}

std::wstring format_size(unsigned long long bytes) {
  wchar_t text[64] = {0};
  if (bytes >= 1024ull * 1024ull * 1024ull) {
    swprintf_s(text, L"%.2f GB", (double)bytes / (1024.0 * 1024.0 * 1024.0));
  } else if (bytes >= 1024ull * 1024ull) {
    swprintf_s(text, L"%.1f MB", (double)bytes / (1024.0 * 1024.0));
  } else if (bytes >= 1024ull) {
    swprintf_s(text, L"%.1f KB", (double)bytes / 1024.0);
  } else {
    swprintf_s(text, L"%llu bytes", bytes);
  }
  return text;
}

bool file_exists(const std::wstring& path) {
  return GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES;
}

bool make_dirs(const std::wstring& path) {
  if (path.empty()) return false;
  if (file_exists(path)) return true;
  std::wstring built;
  for (size_t i = 0; i < path.size(); ++i) {
    built += path[i];
    if (path[i] == L'\\' && built.size() > 3) CreateDirectoryW(built.c_str(), nullptr);
  }
  CreateDirectoryW(path.c_str(), nullptr);
  return file_exists(path);
}

std::vector<std::wstring> list_files(const std::wstring& root, volatile LONG* cancel) {
  std::vector<std::wstring> files;
  DWORD attributes = GetFileAttributesW(root.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES) return files;
  if ((attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
    walk_into(root, files, cancel);
  } else {
    files.push_back(root);
  }
  return files;
}

std::wstring file_name(const std::wstring& path) {
  size_t slash = path.find_last_of(L'\\');
  if (slash == std::wstring::npos) return path;
  return path.substr(slash + 1);
}

bool move_file(const std::wstring& from, const std::wstring& to) {
  size_t slash = to.find_last_of(L'\\');
  if (slash != std::wstring::npos) make_dirs(to.substr(0, slash));
  for (int attempt = 0; attempt < 6; ++attempt) {
    if (MoveFileW(from.c_str(), to.c_str())) return true;
    if (CopyFileW(from.c_str(), to.c_str(), FALSE)) {
      if (DeleteFileW(from.c_str())) return true;
      DeleteFileW(to.c_str());
      return false;
    }
    Sleep(200);
  }
  return false;
}

// ---------------------------------------------------------------- the engine

EngineStatus engine_status() {
  EngineStatus status;
  SOCKET sock = connect_engine(1500);
  if (sock == INVALID_SOCKET) {
    status.error = L"No engine is listening on 127.0.0.1:3310.";
    return status;
  }
  char reply[4096] = {0};
  if (!send_all(sock, "VERSION\0", 8) || !read_reply(sock, reply, sizeof reply)) {
    closesocket(sock);
    status.error = L"The engine did not answer.";
    return status;
  }
  closesocket(sock);
  status.running = true;
  parse_version(trim(utf8_to_wide(reply)), status);
  return status;
}

ScanOutcome engine_scan(const std::wstring& file, std::wstring& signature, std::wstring& error) {
  SOCKET sock = connect_engine(4000);
  if (sock == INVALID_SOCKET) {
    error = L"No engine is listening on 127.0.0.1:3310.";
    return ScanOutcome::Error;
  }
  HANDLE handle = CreateFileW(file.c_str(), GENERIC_READ,
                              FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                              OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    // The engine can still read it under its own rights for some files, but a
    // plain "cannot open" is the honest answer for the app.
    if (!send_all(sock, "INSTREAM\0", 9)) {
      closesocket(sock);
      error = L"The engine closed the connection.";
      return ScanOutcome::Error;
    }
    unsigned int zero = 0;
    char reply[4096] = {0};
    if (!send_all(sock, (const char*)&zero, 4) || !read_reply(sock, reply, sizeof reply)) {
      closesocket(sock);
      error = L"The engine closed the connection.";
      return ScanOutcome::Error;
    }
    closesocket(sock);
    error = L"The file could not be opened.";
    return ScanOutcome::Error;
  }

  if (!send_all(sock, "INSTREAM\0", 9)) {
    CloseHandle(handle);
    closesocket(sock);
    error = L"The engine closed the connection.";
    return ScanOutcome::Error;
  }

  bool sent_ok = true;
  std::vector<char> chunk(64 * 1024);
  for (;;) {
    DWORD got = 0;
    if (!ReadFile(handle, chunk.data(), (DWORD)chunk.size(), &got, nullptr) || got == 0) break;
    unsigned int length = htonl((unsigned int)got);
    if (!send_all(sock, (const char*)&length, 4) || !send_all(sock, chunk.data(), (int)got)) {
      sent_ok = false;
      break;
    }
  }
  CloseHandle(handle);

  unsigned int zero = 0;
  char reply[4096] = {0};
  bool reply_ok = sent_ok && send_all(sock, (const char*)&zero, 4) && read_reply(sock, reply, sizeof reply);
  closesocket(sock);

  if (!reply_ok) {
    error = L"The engine closed the connection.";
    return ScanOutcome::Error;
  }

  std::wstring text = trim(utf8_to_wide(reply));
  if (text.compare(0, 7, L"stream:") == 0) text = trim(text.substr(7));
  if (ends_with(text, L"FOUND")) {
    signature = trim(text.substr(0, text.size() - 5));
    return ScanOutcome::Infected;
  }
  if (text == L"OK") return ScanOutcome::Clean;
  error = text.empty() ? L"The engine gave no answer." : text;
  return ScanOutcome::Error;
}

bool engine_has_database() {
  static const wchar_t* kSignatures[] = {L".cvd", L".cld", L".cud", L".cdb", L".hdb", L".hsb",
                                         L".mdb", L".msb", L".ndb", L".ldb", L".sdb", L".idb",
                                         L".pdb", L".wdb", L".crb"};
  WIN32_FIND_DATAW found{};
  std::wstring pattern = join_path(db_dir(), L"*");
  HANDLE search = FindFirstFileW(pattern.c_str(), &found);
  if (search == INVALID_HANDLE_VALUE) return false;
  bool any = false;
  do {
    if ((found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) continue;
    std::wstring name = found.cFileName;
    for (wchar_t& letter : name) letter = (wchar_t)towlower(letter);
    for (const wchar_t* tail : kSignatures) {
      if (ends_with(name, tail)) {
        any = true;
        break;
      }
    }
  } while (!any && FindNextFileW(search, &found));
  FindClose(search);
  return any;
}

std::wstring engine_log_tail() {
  std::wstring text = tail_of(join_path(data_dir(), L"guardd.out.log"));
  std::wstring log = tail_of(join_path(data_dir(), L"guardd.log"));
  if (!log.empty()) {
    if (!text.empty()) text += L" | ";
    text += log;
  }
  return text;
}

bool engine_start(std::wstring& error) {
  std::wstring program = join_path(engine_dir(), L"guardd.exe");
  if (!file_exists(program)) {
    error = L"engine\\guardd.exe is missing. Unzip the Lined Guard package again.";
    return false;
  }
  make_dirs(data_dir());
  make_dirs(db_dir());

  // Written on every start, so an old or half-written file is never reused.
  // The paths are quoted: the engine splits a line at the first space, and a
  // user name can hold one.
  std::wstring conf = config_path();
  std::wstring settings = L"TCPSocket 3310\nTCPAddr 127.0.0.1\n"
                          L"DatabaseDirectory \"" +
                          db_dir() + L"\"\nLogFile \"" + join_path(data_dir(), L"guardd.log") +
                          L"\"\nPidFile \"" + join_path(data_dir(), L"guardd.pid") + L"\"\n";
  std::string settings_utf8 = wide_to_utf8(settings);
  FILE* file = nullptr;
  if (_wfopen_s(&file, conf.c_str(), L"wb") != 0 || !file) {
    error = L"The engine settings could not be written to " + conf + L".";
    return false;
  }
  fwrite(settings_utf8.data(), 1, settings_utf8.size(), file);
  fclose(file);

  // Whatever the engine prints while it loads goes into a file. A start that
  // fails leaves its reason there, and the window shows it.
  std::wstring output_path = join_path(data_dir(), L"guardd.out.log");
  SECURITY_ATTRIBUTES inherit{};
  inherit.nLength = sizeof inherit;
  inherit.bInheritHandle = TRUE;
  HANDLE log_file = CreateFileW(output_path.c_str(), GENERIC_WRITE, FILE_SHARE_READ, &inherit,
                                CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (log_file == INVALID_HANDLE_VALUE) log_file = nullptr;

  HANDLE quiet_input = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit,
                                   OPEN_EXISTING, 0, nullptr);
  if (quiet_input == INVALID_HANDLE_VALUE) quiet_input = nullptr;

  // Only the output file goes to the engine; the app's own sockets stay here.
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof startup;
  startup.StartupInfo.dwFlags = STARTF_USESHOWWINDOW;
  startup.StartupInfo.wShowWindow = SW_HIDE;
  if (log_file != nullptr) {
    startup.StartupInfo.dwFlags |= STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = quiet_input != nullptr ? quiet_input : log_file;
    startup.StartupInfo.hStdOutput = log_file;
    startup.StartupInfo.hStdError = log_file;
  }

  HANDLE handed_over[1] = {log_file};
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  std::vector<char> storage(size > 0 ? size : 1);
  LPPROC_THREAD_ATTRIBUTE_LIST attributes = (LPPROC_THREAD_ATTRIBUTE_LIST)storage.data();
  bool attributes_ok =
      log_file != nullptr && InitializeProcThreadAttributeList(attributes, 1, 0, &size) != FALSE &&
      UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handed_over,
                                sizeof handed_over, nullptr, nullptr) != FALSE;

  DWORD flags = CREATE_NO_WINDOW;
  std::wstring command = L"\"" + program + L"\" -c \"" + conf + L"\"";
  std::vector<wchar_t> mutable_command(command.begin(), command.end());
  mutable_command.push_back(L'\0');

  PROCESS_INFORMATION process{};
  BOOL started = FALSE;
  if (attributes_ok) {
    startup.lpAttributeList = attributes;
    started = CreateProcessW(nullptr, mutable_command.data(), nullptr, nullptr, TRUE,
                             flags | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr,
                             &startup.StartupInfo, &process);
  }
  if (attributes_ok) DeleteProcThreadAttributeList(attributes);
  if (!started) {
    // No handle list, so no output file: the engine runs the same, it just has
    // nowhere to write. This path is rare.
    startup.StartupInfo.dwFlags &= ~STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = nullptr;
    startup.StartupInfo.hStdOutput = nullptr;
    startup.StartupInfo.hStdError = nullptr;
    started = CreateProcessW(nullptr, mutable_command.data(), nullptr, nullptr, FALSE, flags, nullptr,
                             nullptr, &startup.StartupInfo, &process);
  }
  if (log_file != nullptr) CloseHandle(log_file);
  if (quiet_input != nullptr) CloseHandle(quiet_input);

  if (!started) {
    DWORD code = GetLastError();
    wchar_t text[96] = {0};
    swprintf_s(text, L"Windows did not run engine\\guardd.exe (code %lu).", code);
    error = text;
    return false;
  }

  // A program that dies at once has a reason, and it is now in the log.
  bool ok = true;
  if (WaitForSingleObject(process.hProcess, 2000) == WAIT_OBJECT_0) {
    DWORD code = 0;
    GetExitCodeProcess(process.hProcess, &code);
    wchar_t text[128] = {0};
    swprintf_s(text, L"The engine stopped at once (code 0x%08X).", code);
    error = text;
    std::wstring detail = engine_log_tail();
    if (!detail.empty()) {
      error += L" " + detail;
    } else if (code == 0xC0000135u || code == 0xC000007Bu) {
      error += L" A library that the engine needs is missing from engine\\.";
    }
    if (detail.empty() && !engine_has_database()) {
      error += L" The virus database folder is empty. Press Update signatures.";
    }
    ok = false;
  }
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  return ok;
}

bool engine_wait_ready(int seconds) {
  for (int i = 0; i < seconds * 2; ++i) {
    SOCKET sock = connect_engine(500);
    if (sock != INVALID_SOCKET) {
      closesocket(sock);
      return true;
    }
    Sleep(500);
  }
  return false;
}

// Our own database ships next to the programs, in <exe>\signatures. The engine
// reads it from the data folder, so the app copies it there, and asks an engine
// that is already running to read the files again. Nothing is downloaded.
bool engine_update(std::wstring& output) {
  make_dirs(data_dir());
  make_dirs(db_dir());

  std::wstring source = join_path(exe_dir(), L"signatures");
  WIN32_FIND_DATAW found{};
  HANDLE search = FindFirstFileW(join_path(source, L"*").c_str(), &found);
  if (search == INVALID_HANDLE_VALUE) {
    output = L"The package has no signatures folder: " + source + L". Unzip the Lined Guard package again.";
    return false;
  }

  std::vector<std::wstring> names;
  int copied = 0;
  do {
    if ((found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) continue;
    names.push_back(found.cFileName);
    std::wstring from = join_path(source, found.cFileName);
    std::wstring to = join_path(db_dir(), found.cFileName);
    if (CopyFileW(from.c_str(), to.c_str(), FALSE)) ++copied;
  } while (FindNextFileW(search, &found));
  FindClose(search);

  // The package decides what the engine loads: a file the engine finds here and
  // the package does not hold is an old database, and it goes.
  WIN32_FIND_DATAW old{};
  HANDLE scan = FindFirstFileW(join_path(db_dir(), L"*").c_str(), &old);
  if (scan != INVALID_HANDLE_VALUE) {
    do {
      if ((old.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) continue;
      std::wstring name = old.cFileName;
      std::wstring lower = name;
      for (wchar_t& letter : lower) letter = (wchar_t)towlower(letter);
      bool wanted = false;
      for (const std::wstring& kept : names) {
        std::wstring kept_lower = kept;
        for (wchar_t& letter : kept_lower) letter = (wchar_t)towlower(letter);
        if (kept_lower == lower) {
          wanted = true;
          break;
        }
      }
      if (!wanted) DeleteFileW(join_path(db_dir(), name).c_str());
    } while (FindNextFileW(scan, &old));
    FindClose(scan);
  }

  if (copied == 0 || !engine_has_database()) {
    output = L"No signature file could be copied from " + source + L".";
    return false;
  }
  wchar_t line[64] = {0};
  if (copied == 1)
    swprintf_s(line, L"1 signature file is ready.");
  else
    swprintf_s(line, L"%d signature files are ready.", copied);
  output = line;

  EngineStatus status = engine_status();
  if (status.running) {
    SOCKET sock = connect_engine(30000);
    if (sock != INVALID_SOCKET) {
      char answer[256] = {0};
      if (send_all(sock, "RELOAD\0", 7) && read_reply(sock, answer, sizeof answer)) {
        std::wstring reply = trim(utf8_to_wide(answer));
        if (!reply.empty()) output += L" Engine says: " + reply;
      }
      closesocket(sock);
    }
  }
  return true;
}

// ---------------------------------------------------------------- the store

std::wstring Store::payload_path(const std::wstring& id) const {
  return join_path(join_path(data_dir(), L"quarantine"), id + L".bin");
}

void Store::load() {
  threats.clear();
  quarantine.clear();
  history.clear();

  for (const std::string& line : read_lines(join_path(data_dir(), L"threats.tsv"))) {
    std::vector<std::string> parts = split_tabs(line);
    if (parts.size() < 5) continue;
    Threat item;
    item.path = utf8_to_wide(parts[0]);
    item.signature = utf8_to_wide(parts[1]);
    item.size = (unsigned long long)to_number(parts[2]);
    item.at = to_number(parts[3]);
    item.state = (int)to_number(parts[4]);
    threats.push_back(item);
  }

  for (const std::string& line : read_lines(join_path(data_dir(), L"quarantine.tsv"))) {
    std::vector<std::string> parts = split_tabs(line);
    if (parts.size() < 5) continue;
    QuarantineItem item;
    item.id = utf8_to_wide(parts[0]);
    item.original = utf8_to_wide(parts[1]);
    item.signature = utf8_to_wide(parts[2]);
    item.size = (unsigned long long)to_number(parts[3]);
    item.at = to_number(parts[4]);
    if (file_exists(payload_path(item.id))) quarantine.push_back(item);
  }

  for (const std::string& line : read_lines(join_path(data_dir(), L"history.tsv"))) {
    std::vector<std::string> parts = split_tabs(line);
    if (parts.size() < 7) continue;
    HistoryItem item;
    item.target = utf8_to_wide(parts[0]);
    item.startedAt = to_number(parts[1]);
    item.finishedAt = to_number(parts[2]);
    item.files = (int)to_number(parts[3]);
    item.threats = (int)to_number(parts[4]);
    item.errors = (int)to_number(parts[5]);
    item.cancelled = to_number(parts[6]) != 0;
    history.push_back(item);
  }
}

void Store::save_threats() const {
  std::string text;
  size_t keep = threats.size() < 500 ? threats.size() : 500;
  for (size_t i = 0; i < keep; ++i) {
    const Threat& item = threats[i];
    text += wide_to_utf8(item.path) + "\t" + wide_to_utf8(item.signature) + "\t" +
            std::to_string(item.size) + "\t" + std::to_string(item.at) + "\t" +
            std::to_string(item.state) + "\n";
  }
  write_lines(join_path(data_dir(), L"threats.tsv"), text);
}

void Store::save_quarantine() const {
  std::string text;
  for (const QuarantineItem& item : quarantine) {
    text += wide_to_utf8(item.id) + "\t" + wide_to_utf8(item.original) + "\t" +
            wide_to_utf8(item.signature) + "\t" + std::to_string(item.size) + "\t" +
            std::to_string(item.at) + "\n";
  }
  write_lines(join_path(data_dir(), L"quarantine.tsv"), text);
}

void Store::save_history() const {
  std::string text;
  size_t keep = history.size() < 40 ? history.size() : 40;
  for (size_t i = 0; i < keep; ++i) {
    const HistoryItem& item = history[i];
    text += wide_to_utf8(item.target) + "\t" + std::to_string(item.startedAt) + "\t" +
            std::to_string(item.finishedAt) + "\t" + std::to_string(item.files) + "\t" +
            std::to_string(item.threats) + "\t" + std::to_string(item.errors) + "\t" +
            std::to_string(item.cancelled ? 1 : 0) + "\n";
  }
  write_lines(join_path(data_dir(), L"history.tsv"), text);
}

std::wstring new_id() {
  static unsigned int counter = 0;
  counter += 1;
  wchar_t text[64] = {0};
  swprintf_s(text, L"%llx-%x", (unsigned long long)GetTickCount64() * 1000ull + (counter % 1000),
             (unsigned int)GetCurrentProcessId());
  return text;
}

}  // namespace guard
