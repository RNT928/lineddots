// The Lined Guard window: a dark sidebar, a protection card, counters and the
// lists. All of it is drawn with GDI: no browser, no script runtime.
#include "core.h"

#include <objbase.h>
#include <commctrl.h>
#include <commdlg.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shellapi.h>

#include <algorithm>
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
  IDC_PROGRESS = 100,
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
const wchar_t kButtonClass[] = L"LinedGuardButton";

// The colours: a dark rail, a light page and one accent.
const COLORREF kPage = RGB(0xF3, 0xF5, 0xF9);
const COLORREF kCard = RGB(0xFF, 0xFF, 0xFF);
const COLORREF kBorder = RGB(0xE1, 0xE7, 0xEF);
const COLORREF kShadow = RGB(0xE8, 0xEC, 0xF2);
const COLORREF kText = RGB(0x10, 0x1B, 0x2D);
const COLORREF kMuted = RGB(0x66, 0x75, 0x8B);
const COLORREF kAccent = RGB(0x2F, 0x6F, 0xED);
const COLORREF kAccentDark = RGB(0x24, 0x58, 0xC4);
const COLORREF kAccentSoft = RGB(0xE8, 0xF0, 0xFE);
const COLORREF kGreen = RGB(0x16, 0xA3, 0x4A);
const COLORREF kGreenSoft = RGB(0xE7, 0xF7, 0xEC);
const COLORREF kRed = RGB(0xDC, 0x26, 0x26);
const COLORREF kRedSoft = RGB(0xFD, 0xEC, 0xEC);
const COLORREF kRail = RGB(0x0E, 0x16, 0x28);
const COLORREF kRailLine = RGB(0x24, 0x2F, 0x45);
const COLORREF kRailText = RGB(0xE8, 0xEE, 0xF8);
const COLORREF kRailMuted = RGB(0x8A, 0x99, 0xB2);

// The kinds of button this window draws itself.
enum ButtonKind {
  kPrimary = 0,
  kSecondary,
  kDanger,
  kNav,
  kSwitch
};

struct ButtonState {
  std::wstring text;
  int id = 0;
  int kind = kSecondary;
  bool selected = false;
  bool hover = false;
  bool pressed = false;
};

struct App {
  HWND window = nullptr;
  HWND list = nullptr;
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

  HFONT font = nullptr;      // 13 px, body text
  HFONT semibold = nullptr;  // 13 px, button text
  HFONT smallFont = nullptr;  // 12 px, muted text
  HFONT headline = nullptr;  // 21 px, the protection line
  HFONT pageTitle = nullptr;  // 17 px, the page name
  HFONT number = nullptr;     // 26 px, the counters

  int dpi = 96;
  std::vector<HWND> buttons;

  guard::Store store;
  guard::EngineStatus engine;
  std::wstring engineLine;

  int page = 0;  // 0 results, 1 quarantine, 2 history
  bool scanning = false;
  bool starting = false;         // the engine start runs in the background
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
std::map<HWND, ButtonState> g_buttonStates;

// ---------------------------------------------------------------- scaling

int S(int value) {
  return MulDiv(value, g.dpi, 96);
}

HFONT make_font(int pixels, int weight) {
  return CreateFontW(-S(pixels), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                     CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
}

void make_fonts() {
  if (g.font) DeleteObject(g.font);
  if (g.semibold) DeleteObject(g.semibold);
  if (g.smallFont) DeleteObject(g.smallFont);
  if (g.headline) DeleteObject(g.headline);
  if (g.pageTitle) DeleteObject(g.pageTitle);
  if (g.number) DeleteObject(g.number);

  g.font = make_font(13, FW_NORMAL);
  g.semibold = make_font(13, FW_SEMIBOLD);
  g.smallFont = make_font(12, FW_NORMAL);
  g.headline = make_font(21, FW_SEMIBOLD);
  g.pageTitle = make_font(17, FW_SEMIBOLD);
  g.number = make_font(26, FW_SEMIBOLD);
}

// ---------------------------------------------------------------- drawing

// RoundRect takes the width and height of the corner ellipse, so the radius is
// doubled here and every caller can give a radius.
void fill_round(HDC dc, const RECT& box, int radius, COLORREF fill, COLORREF border) {
  HBRUSH brush = CreateSolidBrush(fill);
  HPEN pen = CreatePen(PS_SOLID, 1, border);
  HGDIOBJ oldBrush = SelectObject(dc, brush);
  HGDIOBJ oldPen = SelectObject(dc, pen);
  RoundRect(dc, box.left, box.top, box.right, box.bottom, radius * 2, radius * 2);
  SelectObject(dc, oldBrush);
  SelectObject(dc, oldPen);
  DeleteObject(brush);
  DeleteObject(pen);
}

void fill_rect(HDC dc, const RECT& box, COLORREF color) {
  HBRUSH brush = CreateSolidBrush(color);
  FillRect(dc, &box, brush);
  DeleteObject(brush);
}

RECT inset(const RECT& box, int left, int top, int right, int bottom) {
  RECT out = box;
  out.left += left;
  out.top += top;
  out.right -= right;
  out.bottom -= bottom;
  return out;
}

void draw_text(HDC dc, const std::wstring& text, RECT box, HFONT font, COLORREF color, UINT format) {
  HGDIOBJ old = SelectObject(dc, font);
  SetBkMode(dc, TRANSPARENT);
  SetTextColor(dc, color);
  DrawTextW(dc, text.c_str(), -1, &box, format);
  SelectObject(dc, old);
}

// The shield, drawn from a small path so the window needs no picture files.
void draw_shield(HDC dc, int x, int y, int size, COLORREF body, COLORREF mark) {
  const int points[][2] = {{50, 4}, {92, 20}, {92, 52}, {84, 74}, {68, 90}, {50, 97}, {32, 90}, {16, 74}, {8, 52}, {8, 20}};

  POINT shape[10];
  for (int i = 0; i < 10; ++i) {
    shape[i].x = x + MulDiv(points[i][0], size, 100);
    shape[i].y = y + MulDiv(points[i][1], size, 100);
  }

  HBRUSH brush = CreateSolidBrush(body);
  HPEN pen = CreatePen(PS_SOLID, 1, body);
  HGDIOBJ oldBrush = SelectObject(dc, brush);
  HGDIOBJ oldPen = SelectObject(dc, pen);
  Polygon(dc, shape, 10);
  SelectObject(dc, oldBrush);
  SelectObject(dc, oldPen);
  DeleteObject(brush);
  DeleteObject(pen);

  // The check mark.
  POINT tick[3];
  tick[0].x = x + MulDiv(30, size, 100);
  tick[0].y = y + MulDiv(52, size, 100);
  tick[1].x = x + MulDiv(45, size, 100);
  tick[1].y = y + MulDiv(66, size, 100);
  tick[2].x = x + MulDiv(72, size, 100);
  tick[2].y = y + MulDiv(36, size, 100);
  int weight = MulDiv(9, size, 100);
  if (weight < 2) weight = 2;
  HPEN tickPen = CreatePen(PS_SOLID, weight, mark);
  oldPen = SelectObject(dc, tickPen);
  Polyline(dc, tick, 3);
  SelectObject(dc, oldPen);
  DeleteObject(tickPen);
}

void draw_card(HDC dc, const RECT& box) {
  RECT shadow = box;
  shadow.top += S(2);
  shadow.bottom += S(2);
  fill_round(dc, shadow, S(14), kShadow, kShadow);
  fill_round(dc, box, S(14), kCard, kBorder);
}

// The little pill that says whether the engine runs.
void draw_engine_chip(HDC dc, RECT box, bool on, const std::wstring& label) {
  fill_round(dc, box, (box.bottom - box.top) / 2, on ? kGreenSoft : kRedSoft,
             on ? kGreenSoft : kRedSoft);

  int dot = S(8);
  int center = (box.top + box.bottom) / 2;
  int left = box.left + S(14);
  HBRUSH brush = CreateSolidBrush(on ? kGreen : kRed);
  HPEN pen = CreatePen(PS_SOLID, 1, on ? kGreen : kRed);
  HGDIOBJ oldBrush = SelectObject(dc, brush);
  HGDIOBJ oldPen = SelectObject(dc, pen);
  Ellipse(dc, left, center - dot / 2, left + dot, center + dot / 2);
  SelectObject(dc, oldBrush);
  SelectObject(dc, oldPen);
  DeleteObject(brush);
  DeleteObject(pen);

  RECT text = box;
  text.left = left + dot + S(8);
  text.right -= S(14);
  draw_text(dc, label, text, g.smallFont, on ? RGB(0x14, 0x6B, 0x36) : RGB(0x99, 0x1B, 0x1B),
            DT_SINGLELINE | DT_VCENTER | DT_LEFT | DT_END_ELLIPSIS);
}

const wchar_t* page_name() {
  if (g.page == 1) return L"Quarantine";
  if (g.page == 2) return L"History";
  return L"Scan results";
}

std::wstring page_note() {
  if (g.page == 1) {
    size_t count = g.store.quarantine.size();
    return std::to_wstring(count) + (count == 1 ? L" file kept out of reach" : L" files kept out of reach");
  }
  if (g.page == 2) {
    size_t count = g.store.history.size();
    return std::to_wstring(count) + (count == 1 ? L" finished scan" : L" finished scans");
  }
  size_t count = g.store.threats.size();
  return std::to_wstring(count) + (count == 1 ? L" file found" : L" files found");
}

void draw_counter(HDC dc, const RECT& box, const std::wstring& number, const std::wstring& label, COLORREF accent) {
  draw_card(dc, box);

  RECT value = inset(box, S(18), S(16), S(18), S(44));
  draw_text(dc, number, value, g.number, accent, DT_SINGLELINE | DT_LEFT | DT_TOP | DT_END_ELLIPSIS);

  RECT caption = inset(box, S(18), S(52), S(18), S(12));
  draw_text(dc, label, caption, g.smallFont, kMuted, DT_SINGLELINE | DT_LEFT | DT_TOP | DT_END_ELLIPSIS);
}

// ---------------------------------------------------------------- custom buttons

void button_paint(HWND window) {
  PAINTSTRUCT paint{};
  HDC dc = BeginPaint(window, &paint);
  RECT box{};
  GetClientRect(window, &box);

  ButtonState state;
  std::map<HWND, ButtonState>::iterator found = g_buttonStates.find(window);
  if (found != g_buttonStates.end()) state = found->second;

  bool enabled = IsWindowEnabled(window) != FALSE;
  COLORREF backdrop = (state.kind == kNav || state.kind == kSwitch) ? kRail : kCard;
  fill_rect(dc, box, backdrop);

  if (state.kind == kSwitch) {
    bool on = InterlockedCompareExchange(&g.realtimeOn, 0, 0) != 0;
    RECT text = box;
    text.right -= S(56);
    draw_text(dc, state.text, text, g.font, enabled ? kRailText : kRailMuted,
              DT_SINGLELINE | DT_VCENTER | DT_LEFT | DT_END_ELLIPSIS);

    int pillW = S(40);
    int pillH = S(22);
    RECT pill = box;
    pill.left = box.right - S(12) - pillW;
    pill.right = pill.left + pillW;
    pill.top = (box.top + box.bottom) / 2 - pillH / 2;
    pill.bottom = pill.top + pillH;
    fill_round(dc, pill, pillH / 2, on ? kAccent : RGB(0x39, 0x46, 0x5C), on ? kAccent : RGB(0x39, 0x46, 0x5C));

    int knob = pillH - S(6);
    int center = (pill.top + pill.bottom) / 2;
    int knobLeft = on ? pill.right - S(3) - knob : pill.left + S(3);
    HBRUSH brush = CreateSolidBrush(RGB(0xFF, 0xFF, 0xFF));
    HPEN pen = CreatePen(PS_SOLID, 1, RGB(0xFF, 0xFF, 0xFF));
    HGDIOBJ oldBrush = SelectObject(dc, brush);
    HGDIOBJ oldPen = SelectObject(dc, pen);
    Ellipse(dc, knobLeft, center - knob / 2, knobLeft + knob, center + knob / 2);
    SelectObject(dc, oldBrush);
    SelectObject(dc, oldPen);
    DeleteObject(brush);
    DeleteObject(pen);

    EndPaint(window, &paint);
    return;
  }

  COLORREF fill = kCard;
  COLORREF border = kBorder;
  COLORREF textColor = kText;

  if (state.kind == kNav) {
    fill = state.selected ? kRailLine : kRail;
    border = fill;
    textColor = state.selected ? RGB(0xFF, 0xFF, 0xFF) : kRailMuted;
    if (state.hover && !state.selected) {
      fill = RGB(0x18, 0x22, 0x36);
      border = fill;
      textColor = kRailText;
    }
  } else if (state.kind == kPrimary) {
    fill = state.hover && enabled ? kAccentDark : kAccent;
    border = fill;
    textColor = RGB(0xFF, 0xFF, 0xFF);
  } else if (state.kind == kDanger) {
    fill = state.hover && enabled ? kRedSoft : kCard;
    border = enabled ? RGB(0xF3, 0xC2, 0xC2) : kBorder;
    textColor = enabled ? kRed : kMuted;
  } else {
    // A secondary button: white with a border.
    if (state.hover && enabled) {
      fill = RGB(0xF6, 0xF8, 0xFC);
      border = RGB(0xCF, 0xD8, 0xE6);
    }
  }

  if (!enabled) {
    textColor = state.kind == kPrimary ? RGB(0xC7, 0xD2, 0xE2) : kMuted;
    if (state.kind == kPrimary) {
      fill = RGB(0xA9, 0xBE, 0xE6);
      border = fill;
    }
  }
  if (state.pressed && enabled && state.kind != kNav) {
    fill = state.kind == kPrimary ? kAccentDark : RGB(0xEC, 0xF0, 0xF7);
  }

  RECT body = box;
  fill_round(dc, body, S(9), fill, border);

  if (state.kind == kNav && state.selected) {
    RECT bar = box;
    bar.left += S(1);
    bar.right = bar.left + S(3);
    bar.top += S(9);
    bar.bottom -= S(9);
    fill_round(dc, bar, S(2), kAccent, kAccent);
  }

  RECT text = box;
  if (state.kind == kNav) text.left += S(14);
  UINT format = DT_SINGLELINE | DT_VCENTER | DT_CENTER | DT_END_ELLIPSIS;
  if (state.kind == kNav) format = DT_SINGLELINE | DT_VCENTER | DT_LEFT | DT_END_ELLIPSIS;
  draw_text(dc, state.text, text, state.kind == kNav ? g.font : g.semibold, textColor, format);

  if (GetFocus() == window) {
    RECT ring = inset(box, S(2), S(2), S(2), S(2));
    HBRUSH brush = (HBRUSH)GetStockObject(NULL_BRUSH);
    HPEN pen = CreatePen(PS_DOT, 1, state.kind == kNav ? kRailMuted : kAccent);
    HGDIOBJ oldBrush = SelectObject(dc, brush);
    HGDIOBJ oldPen = SelectObject(dc, pen);
    RoundRect(dc, ring.left, ring.top, ring.right, ring.bottom, S(8), S(8));
    SelectObject(dc, oldBrush);
    SelectObject(dc, oldPen);
    DeleteObject(pen);
  }

  EndPaint(window, &paint);
}

// Tab and Shift+Tab move to the next button that can be used.
void focus_next(HWND from, bool back) {
  size_t count = g.buttons.size();
  if (count == 0) return;
  size_t start = 0;
  for (size_t i = 0; i < count; ++i) {
    if (g.buttons[i] == from) start = i;
  }
  for (size_t step = 1; step <= count; ++step) {
    size_t next = back ? (start + count - step + 1) % count : (start + step) % count;
    HWND candidate = g.buttons[next];
    if (IsWindowVisible(candidate) && IsWindowEnabled(candidate)) {
      SetFocus(candidate);
      return;
    }
  }
}

void button_click(HWND window) {
  std::map<HWND, ButtonState>::iterator found = g_buttonStates.find(window);
  if (found == g_buttonStates.end() || !IsWindowEnabled(window)) return;
  SendMessageW(GetParent(window), WM_COMMAND, MAKEWPARAM(found->second.id, BN_CLICKED), (LPARAM)window);
}

LRESULT CALLBACK button_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_PAINT:
      button_paint(window);
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_MOUSEMOVE: {
      ButtonState& state = g_buttonStates[window];
      if (!state.hover) {
        state.hover = true;
        TRACKMOUSEEVENT track{};
        track.cbSize = sizeof track;
        track.dwFlags = TME_LEAVE;
        track.hwndTrack = window;
        TrackMouseEvent(&track);
        InvalidateRect(window, nullptr, FALSE);
      }
      return 0;
    }
    case WM_MOUSELEAVE: {
      ButtonState& state = g_buttonStates[window];
      state.hover = false;
      InvalidateRect(window, nullptr, FALSE);
      return 0;
    }
    case WM_SETCURSOR: {
      SetCursor(LoadCursorW(nullptr, IDC_HAND));
      return TRUE;
    }
    case WM_LBUTTONDOWN: {
      ButtonState& state = g_buttonStates[window];
      state.pressed = true;
      SetCapture(window);
      SetFocus(window);
      InvalidateRect(window, nullptr, FALSE);
      return 0;
    }
    case WM_LBUTTONUP: {
      ButtonState& state = g_buttonStates[window];
      if (GetCapture() == window) ReleaseCapture();
      bool inside = false;
      if (state.pressed) {
        POINT point{};
        GetCursorPos(&point);
        ScreenToClient(window, &point);
        RECT box{};
        GetClientRect(window, &box);
        inside = PtInRect(&box, point) != FALSE;
      }
      state.pressed = false;
      InvalidateRect(window, nullptr, FALSE);
      if (inside) button_click(window);
      return 0;
    }
    case WM_KEYDOWN: {
      if (wparam == VK_SPACE || wparam == VK_RETURN) {
        button_click(window);
        return 0;
      }
      if (wparam == VK_TAB) {
        focus_next(window, (GetKeyState(VK_SHIFT) & 0x8000) != 0);
        return 0;
      }
      break;
    }
    case WM_SETFOCUS:
    case WM_KILLFOCUS:
    case WM_ENABLE:
    case WM_SETTEXT: {
      if (message == WM_SETTEXT) {
        g_buttonStates[window].text = lparam ? (const wchar_t*)lparam : L"";
        return TRUE;
      }
      InvalidateRect(window, nullptr, FALSE);
      return 0;
    }
    case WM_GETDLGCODE:
      return DLGC_BUTTON;
    case WM_NCHITTEST:
      return HTCLIENT;
    default:
      break;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

HWND make_button(HWND parent, const wchar_t* text, int id, int kind) {
  HWND button = CreateWindowExW(0, kButtonClass, text, WS_CHILD | WS_VISIBLE | WS_TABSTOP, 0, 0, 10, 10,
                                parent, (HMENU)(INT_PTR)id, nullptr, nullptr);
  ButtonState state;
  state.text = text;
  state.id = id;
  state.kind = kind;
  g_buttonStates[button] = state;
  g.buttons.push_back(button);
  SendMessageW(button, WM_SETFONT, (WPARAM)g.font, TRUE);
  return button;
}

void select_nav(int page) {
  for (int i = 0; i < 3; ++i) {
    g_buttonStates[g.nav[i]].selected = (i == page);
    InvalidateRect(g.nav[i], nullptr, FALSE);
  }
}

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
    line = g.engine.product.empty() ? L"Engine running" : g.engine.product + L" " + g.engine.version;
    if (!g.engine.signatures.empty()) line += L"  \u00B7  " + g.engine.signatures + L" signatures";
    if (!g.engine.databaseDate.empty()) line += L"  \u00B7  " + g.engine.databaseDate;
  } else {
    line = g.engine.error.empty() ? L"The engine is not running, so files cannot be checked."
                                  : L"The engine is not running: " + g.engine.error;
  }
  g.engineLine = line;
  InvalidateRect(g.window, nullptr, FALSE);
}

const wchar_t* threat_state(int state) {
  if (state == 1) return L"In quarantine";
  if (state == 2) return L"Removed";
  return L"Found";
}

void add_column(const wchar_t* text, int width) {
  LVCOLUMNW column{};
  column.mask = LVCF_TEXT | LVCF_WIDTH | LVCF_SUBITEM;
  column.pszText = (LPWSTR)text;
  column.cx = S(width);
  SendMessageW(g.list, LVM_INSERTCOLUMNW, 0, (LPARAM)&column);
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

int selected_row() {
  return (int)SendMessageW(g.list, LVM_GETNEXTITEM, (WPARAM)-1, LVNI_SELECTED);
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
  ShowWindow(g.stopButton, g.scanning ? SW_SHOW : SW_HIDE);
  InvalidateRect(g.window, nullptr, FALSE);
}

// The column widths follow the width of the list, so the rows fill the card.
void size_columns() {
  if (SendMessageW(g.list, LVM_GETITEMCOUNT, 0, 0) == 0 &&
      SendMessageW(g.list, LVM_GETCOLUMNWIDTH, 0, 0) == 0) {
    return;
  }
  RECT box{};
  GetClientRect(g.list, &box);
  int width = std::max<int>(S(600), box.right - box.left - S(6));
  const int parts[5] = {30, 33, 10, 15, 12};
  for (int i = 0; i < 5; ++i) {
    SendMessageW(g.list, LVM_SETCOLUMNWIDTH, (WPARAM)i, (LPARAM)MulDiv(width, parts[i], 100));
  }
}

void refresh_list() {
  while (SendMessageW(g.list, LVM_DELETECOLUMN, 0, 0) != 0) {
  }
  SendMessageW(g.list, LVM_DELETEALLITEMS, 0, 0);

  RECT box{};
  GetClientRect(g.list, &box);
  int width = std::max<int>(S(600), box.right - box.left - S(24));

  if (g.page == 0) {
    add_column(L"File", MulDiv(width, 30, 100));
    add_column(L"Threat", MulDiv(width, 33, 100));
    add_column(L"Size", MulDiv(width, 10, 100));
    add_column(L"When", MulDiv(width, 15, 100));
    add_column(L"State", MulDiv(width, 12, 100));
    for (const guard::Threat& item : g.store.threats) {
      add_row(guard::file_name(item.path), item.signature, guard::format_size(item.size),
              guard::format_time(item.at), threat_state(item.state));
    }
  } else if (g.page == 1) {
    add_column(L"File", MulDiv(width, 30, 100));
    add_column(L"Threat", MulDiv(width, 33, 100));
    add_column(L"Size", MulDiv(width, 10, 100));
    add_column(L"Quarantined", MulDiv(width, 17, 100));
    add_column(L"", MulDiv(width, 10, 100));
    for (const guard::QuarantineItem& item : g.store.quarantine) {
      add_row(guard::file_name(item.original), item.signature, guard::format_size(item.size),
              guard::format_time(item.at), L"");
    }
  } else {
    add_column(L"Target", MulDiv(width, 40, 100));
    add_column(L"Files", MulDiv(width, 12, 100));
    add_column(L"Threats", MulDiv(width, 12, 100));
    add_column(L"Problems", MulDiv(width, 12, 100));
    add_column(L"Started", MulDiv(width, 24, 100));
    for (const guard::HistoryItem& item : g.store.history) {
      std::wstring result = item.cancelled ? L"Stopped" : L"Finished";
      add_row(item.target, std::to_wstring(item.files), std::to_wstring(item.threats),
              std::to_wstring(item.errors), guard::format_time(item.startedAt) + L"  " + result);
    }
  }

  select_nav(g.page);
  update_buttons();
  InvalidateRect(g.window, nullptr, FALSE);
}

void show_page(int page) {
  g.page = page;
  refresh_list();
}

// ---------------------------------------------------------------- layout

void layout_controls(HWND window) {
  RECT client{};
  GetClientRect(window, &client);
  const int width = client.right - client.left;
  const int height = client.bottom - client.top;

  const int rail = S(236);
  const int pad = S(26);
  const int gap = S(16);

  // The rail: the views, the switch and the engine buttons.
  int x = S(12);
  int navY = S(112);
  for (int i = 0; i < 3; ++i) {
    MoveWindow(g.nav[i], x, navY + i * S(44), rail - S(24), S(36), TRUE);
  }

  int switchY = navY + 3 * S(44) + S(46);
  MoveWindow(g.realtime, x, switchY, rail - S(24), S(42), TRUE);
  MoveWindow(g.startEngine, x, switchY + S(52), rail - S(24), S(38), TRUE);
  MoveWindow(g.update, x, switchY + S(52) + S(46), rail - S(24), S(38), TRUE);

  // The page header.
  int contentX = rail + pad;
  int contentW = width - contentX - pad;
  if (contentW < S(520)) contentW = S(520);

  // The protection card.
  int heroY = S(94);
  int heroH = S(148);
  int buttonW = S(126);
  int buttonH = S(38);
  int buttonsRight = contentX + contentW - S(22);
  MoveWindow(g.stopButton, buttonsRight - buttonW, heroY + (heroH - buttonH) / 2, buttonW, buttonH, TRUE);
  MoveWindow(g.scanFolder, buttonsRight - buttonW * 2 - S(10), heroY + (heroH - buttonH) / 2, buttonW, buttonH, TRUE);
  MoveWindow(g.scanFile, buttonsRight - buttonW * 3 - S(20), heroY + (heroH - buttonH) / 2, buttonW, buttonH, TRUE);

  // Three counters under it.
  int tilesY = heroY + heroH + gap;
  int tilesH = S(92);
  int tileW = (contentW - gap * 2) / 3;

  // The list card, from under the counters to the message line.
  int cardY = tilesY + tilesH + gap;
  int cardH = height - cardY - S(44);
  if (cardH < S(200)) cardH = S(200);

  int actionsRight = contentX + contentW - S(18);
  int smallW = S(118);
  int actionY = cardY + S(16);
  MoveWindow(g.openFolderButton, actionsRight - smallW, actionY, smallW, S(32), TRUE);
  MoveWindow(g.removeButton, actionsRight - smallW * 2 - S(8), actionY, smallW, S(32), TRUE);
  MoveWindow(g.restoreButton, actionsRight - smallW * 3 - S(16), actionY, smallW, S(32), TRUE);
  MoveWindow(g.quarantineButton, actionsRight - smallW * 3 - S(16), actionY, smallW, S(32), TRUE);

  MoveWindow(g.progress, contentX + S(20), cardY + S(56), contentW - S(40), S(6), TRUE);

  int listY = cardY + S(70);
  int listH = cardH - (listY - cardY) - S(14);
  if (listH < S(100)) listH = S(100);
  MoveWindow(g.list, contentX + S(18), listY, contentW - S(36), listH, TRUE);
  size_columns();

  MoveWindow(g.statusText, contentX, height - S(34), contentW, S(20), TRUE);

  (void)tileW;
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
  InvalidateRect(g.realtime, nullptr, FALSE);
  InvalidateRect(g.window, nullptr, FALSE);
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

// ---------------------------------------------------------------- the window

void create_controls(HWND window) {
  HINSTANCE instance = (HINSTANCE)GetWindowLongPtrW(window, GWLP_HINSTANCE);

  g.nav[0] = make_button(window, L"Scan results", IDC_PAGE_RESULTS, kNav);
  g.nav[1] = make_button(window, L"Quarantine", IDC_PAGE_QUARANTINE, kNav);
  g.nav[2] = make_button(window, L"History", IDC_PAGE_HISTORY, kNav);

  g.scanFile = make_button(window, L"Scan a file", IDC_SCANFILE, kPrimary);
  g.scanFolder = make_button(window, L"Scan a folder", IDC_SCANFOLDER, kSecondary);
  g.stopButton = make_button(window, L"Stop scan", IDC_STOP, kSecondary);
  ShowWindow(g.stopButton, SW_HIDE);

  g.realtime = make_button(window, L"Real-time guard", IDC_REALTIME, kSwitch);
  g.startEngine = make_button(window, L"Start engine", IDC_STARTENGINE, kSecondary);
  g.update = make_button(window, L"Update database", IDC_UPDATE, kSecondary);

  g.quarantineButton = make_button(window, L"Quarantine", IDC_QUARANTINE, kSecondary);
  g.restoreButton = make_button(window, L"Put back", IDC_RESTORE, kSecondary);
  g.removeButton = make_button(window, L"Delete", IDC_REMOVE, kDanger);
  g.openFolderButton = make_button(window, L"Show in folder", IDC_OPENFOLDER, kSecondary);

  g.progress = CreateWindowExW(0, PROGRESS_CLASSW, L"", WS_CHILD | PBS_MARQUEE, 0, 0, 10, 10, window,
                               (HMENU)(INT_PTR)IDC_PROGRESS, instance, nullptr);
  SendMessageW(g.progress, PBM_SETMARQUEE, FALSE, 0);

  g.list = CreateWindowExW(0, WC_LISTVIEWW, L"",
                           WS_CHILD | WS_VISIBLE | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL |
                               LVS_SHOWSELALWAYS | LVS_NOSORTHEADER,
                           0, 0, 10, 10, window, (HMENU)(INT_PTR)IDC_LIST, instance, nullptr);
  SendMessageW(g.list, LVM_SETEXTENDEDLISTVIEWSTYLE, 0,
               LVS_EX_FULLROWSELECT | LVS_EX_DOUBLEBUFFER | LVS_EX_LABELTIP);
  SendMessageW(g.list, LVM_SETBKCOLOR, 0, (LPARAM)kCard);
  SendMessageW(g.list, LVM_SETTEXTBKCOLOR, 0, (LPARAM)kCard);
  SendMessageW(g.list, WM_SETFONT, (WPARAM)g.font, TRUE);

  // Taller rows, so the list does not look cramped.
  HIMAGELIST spacer = ImageList_Create(1, S(28), ILC_COLOR32, 1, 1);
  SendMessageW(g.list, LVM_SETIMAGELIST, LVSIL_SMALL, (LPARAM)spacer);

  g.statusText = CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_LEFT | SS_ENDELLIPSIS,
                                 0, 0, 10, 10, window, nullptr, instance, nullptr);
  SendMessageW(g.statusText, WM_SETFONT, (WPARAM)g.font, TRUE);
}

void paint_window(HWND window) {
  PAINTSTRUCT paint{};
  HDC target = BeginPaint(window, &paint);

  RECT client{};
  GetClientRect(window, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;

  HDC dc = CreateCompatibleDC(target);
  HBITMAP canvas = CreateCompatibleBitmap(target, width, height);
  HGDIOBJ oldBitmap = SelectObject(dc, canvas);

  fill_rect(dc, client, kPage);

  const int rail = S(236);
  const int pad = S(26);

  // The rail.
  RECT railBox{0, 0, rail, height};
  fill_rect(dc, railBox, kRail);

  // Brand.
  draw_shield(dc, S(20), S(22), S(28), kAccent, RGB(0xFF, 0xFF, 0xFF));
  draw_text(dc, L"Lined Guard", RECT{S(58), S(20), rail - S(12), S(42)}, g.pageTitle, kRailText,
            DT_SINGLELINE | DT_LEFT | DT_VCENTER);
  draw_text(dc, L"Windows protection", RECT{S(58), S(42), rail - S(12), S(62)}, g.smallFont, kRailMuted,
            DT_SINGLELINE | DT_LEFT | DT_VCENTER);

  // Rail labels and lines.
  draw_text(dc, L"VIEWS", RECT{S(22), S(86), rail - S(20), S(104)}, g.smallFont, RGB(0x6B, 0x7A, 0x93),
            DT_SINGLELINE | DT_LEFT | DT_VCENTER);

  int switchY = S(112) + 3 * S(44) + S(46);
  RECT line{ S(20), switchY - S(24), rail - S(20), switchY - S(23) };
  fill_rect(dc, line, kRailLine);

  draw_text(dc, L"PROTECTION", RECT{S(22), switchY - S(20), rail - S(20), switchY - S(2)}, g.smallFont,
            RGB(0x6B, 0x7A, 0x93), DT_SINGLELINE | DT_LEFT | DT_VCENTER);

  // What the guard has done, in the rail's foot.
  wchar_t guardLine[128] = {0};
  swprintf_s(guardLine, L"%ld files checked  \u00B7  %ld stopped",
             InterlockedCompareExchange(&g.realtimeFiles, 0, 0),
             InterlockedCompareExchange(&g.realtimeThreats, 0, 0));
  draw_text(dc, guardLine, RECT{S(22), height - S(46), rail - S(20), height - S(24)}, g.smallFont,
            kRailMuted, DT_SINGLELINE | DT_LEFT | DT_VCENTER | DT_END_ELLIPSIS);

  // The page header.
  int contentX = rail + pad;
  int contentW = width - contentX - pad;

  draw_text(dc, page_name(), RECT{contentX, S(28), contentX + contentW - S(280), S(58)}, g.headline, kText,
            DT_SINGLELINE | DT_LEFT | DT_VCENTER);
  draw_text(dc, page_note(), RECT{contentX, S(58), contentX + contentW - S(280), S(80)}, g.smallFont, kMuted,
            DT_SINGLELINE | DT_LEFT | DT_VCENTER);

  bool running = g.engine.running;
  RECT chip;
  chip.right = contentX + contentW;
  chip.left = chip.right - S(196);
  chip.top = S(30);
  chip.bottom = chip.top + S(30);
  draw_engine_chip(dc, chip, running, running ? L"Engine running" : L"Engine off");

  // The protection card.
  RECT hero{contentX, S(94), contentX + contentW, S(94) + S(148)};
  draw_card(dc, hero);

  COLORREF stateColor = kRed;
  std::wstring headline = L"Protection is off";
  std::wstring detail = g.engineLine;
  if (g.scanning) {
    stateColor = kAccent;
    headline = L"Scanning now";
    detail = std::to_wstring(g.scanFiles) + L" files checked  \u00B7  " + std::to_wstring(g.scanThreats) +
             L" threats";
  } else if (running) {
    stateColor = kGreen;
    headline = L"Your PC is protected";
  }

  draw_shield(dc, contentX + S(26), S(126), S(76), stateColor, RGB(0xFF, 0xFF, 0xFF));

  draw_text(dc, headline, RECT{contentX + S(122), S(120), contentX + contentW - S(430), S(150)}, g.headline,
            kText, DT_SINGLELINE | DT_LEFT | DT_VCENTER | DT_END_ELLIPSIS);
  draw_text(dc, detail, RECT{contentX + S(122), S(150), contentX + contentW - S(430), S(196)}, g.smallFont,
            kMuted, DT_WORDBREAK | DT_LEFT | DT_TOP);

  // The counters.
  int tilesY = S(94) + S(148) + S(16);
  int gap = S(16);
  int tileW = (contentW - gap * 2) / 3;

  std::wstring lastScan = L"Never";
  if (!g.store.history.empty()) lastScan = guard::format_time(g.store.history.front().startedAt);

  std::wstring found = std::to_wstring(g.store.threats.size());
  std::wstring kept = std::to_wstring(g.store.quarantine.size());

  draw_counter(dc, RECT{contentX, tilesY, contentX + tileW, tilesY + S(92)}, found, L"Files found",
               g.store.threats.empty() ? kText : kRed);
  draw_counter(dc, RECT{contentX + tileW + gap, tilesY, contentX + tileW * 2 + gap, tilesY + S(92)}, kept,
               L"In quarantine", g.store.quarantine.empty() ? kText : kAccent);
  draw_counter(dc, RECT{contentX + (tileW + gap) * 2, tilesY, contentX + tileW * 3 + gap * 2,
                        tilesY + S(92)},
               lastScan, L"Last scan", kText);

  // The list card.
  int cardY = tilesY + S(92) + gap;
  int cardH = height - cardY - S(44);
  if (cardH < S(200)) cardH = S(200);
  RECT card{contentX, cardY, contentX + contentW, cardY + cardH};
  draw_card(dc, card);

  draw_text(dc, page_name(), RECT{contentX + S(20), cardY + S(16), contentX + contentW - S(400),
                                  cardY + S(44)},
            g.pageTitle, kText, DT_SINGLELINE | DT_LEFT | DT_VCENTER);

  BitBlt(target, 0, 0, width, height, dc, 0, 0, SRCCOPY);
  SelectObject(dc, oldBitmap);
  DeleteObject(canvas);
  DeleteDC(dc);
  EndPaint(window, &paint);
}

LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_CREATE: {
      g.window = window;
      HDC dc = GetDC(window);
      g.dpi = GetDeviceCaps(dc, LOGPIXELSX);
      ReleaseDC(window, dc);
      if (g.dpi <= 0) g.dpi = 96;
      make_fonts();
      create_controls(window);
      layout_controls(window);
      g.store.load();
      show_page(0);
      g.realtimeWanted = read_realtime_setting();
      show_realtime_button();
      set_message(L"Ready. Start the engine to check files.");
      CloseHandle(CreateThread(nullptr, 0, engine_watch_thread, nullptr, 0, nullptr));
      return 0;
    }
    case WM_PAINT:
      paint_window(window);
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_CTLCOLORSTATIC: {
      HDC dc = (HDC)wparam;
      SetBkMode(dc, TRANSPARENT);
      SetTextColor(dc, kMuted);
      return (LRESULT)GetStockObject(NULL_BRUSH);
    }
    case WM_SIZE:
      layout_controls(window);
      InvalidateRect(window, nullptr, FALSE);
      return 0;
    case WM_DPICHANGED: {
      g.dpi = HIWORD(wparam);
      make_fonts();
      for (HWND button : g.buttons) SendMessageW(button, WM_SETFONT, (WPARAM)g.font, TRUE);
      SendMessageW(g.list, WM_SETFONT, (WPARAM)g.font, TRUE);
      SendMessageW(g.statusText, WM_SETFONT, (WPARAM)g.font, TRUE);
      RECT* suggested = (RECT*)lparam;
      SetWindowPos(window, nullptr, suggested->left, suggested->top, suggested->right - suggested->left,
                   suggested->bottom - suggested->top, SWP_NOZORDER | SWP_NOACTIVATE);
      layout_controls(window);
      InvalidateRect(window, nullptr, TRUE);
      return 0;
    }
    case WM_GETMINMAXINFO: {
      MINMAXINFO* info = (MINMAXINFO*)lparam;
      info->ptMinTrackSize.x = S(1040);
      info->ptMinTrackSize.y = S(700);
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
      InvalidateRect(window, nullptr, FALSE);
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
        MessageBoxW(window, text.c_str(), L"Lined Guard: the engine did not start", MB_ICONWARNING);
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
        MessageBoxW(window, shortText.c_str(), L"Lined Guard: the update failed", MB_ICONWARNING);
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
      InvalidateRect(window, nullptr, FALSE);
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

  // The buttons paint themselves, so they look the same on every Windows.
  WNDCLASSEXW button_class{};
  button_class.cbSize = sizeof button_class;
  button_class.lpfnWndProc = button_proc;
  button_class.hInstance = instance;
  button_class.hCursor = LoadCursorW(nullptr, IDC_HAND);
  button_class.lpszClassName = kButtonClass;
  if (!RegisterClassExW(&button_class)) return 1;

  WNDCLASSEXW window_class{};
  window_class.cbSize = sizeof window_class;
  window_class.lpfnWndProc = window_proc;
  window_class.hInstance = instance;
  window_class.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  window_class.hbrBackground = nullptr;
  window_class.lpszClassName = kClassName;
  if (!RegisterClassExW(&window_class)) return 1;

  HWND window = CreateWindowExW(0, kClassName, L"Lined Guard", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT,
                                CW_USEDEFAULT, 1180, 780, nullptr, nullptr, instance, nullptr);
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
