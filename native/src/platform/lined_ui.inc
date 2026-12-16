// ─────────────────────────────────────────────────────────────────────────────
// lined_ui.inc — homepage-styled HUD + menu for the native Lined client.
//
// HOW TO USE: in main.cpp, delete the old `drawHud(int, int)` and
// `drawMenu(int, int, double)` functions and put this line in their place
// (inside the anonymous namespace, after buildBotMesh):
//
//     #include "lined_ui.inc"
//
// It keeps the same two signatures, so renderFrame() is untouched. It only uses
// things main.cpp already has: pushQuad/addText/addTextCentered, textWidth,
// g_overlay, g_game, g_keys, g_fps, g_renderer, the Arena helpers.
//
// Look: the web homepage's deck style — near-black translucent panels with hairline
// borders, chamfered (cut-corner) plates, wide-tracked caps labels, cyan primary
// accent with fuchsia/emerald/amber secondaries, kbd key-chips, left accent bars.
// Everything scales with window height (reference 800 px).
// ─────────────────────────────────────────────────────────────────────────────

namespace ui {

// Homepage tokens (Tailwind cyan-300 / fuchsia-300 / emerald-300 / amber-300 / rose-400).
constexpr float kInkRgb[3]     = {0.031f, 0.043f, 0.063f};
constexpr float kCyanRgb[3]    = {0.404f, 0.910f, 0.976f};
constexpr float kFuchsiaRgb[3] = {0.941f, 0.671f, 0.988f};
constexpr float kEmeraldRgb[3] = {0.431f, 0.906f, 0.718f};
constexpr float kAmberRgb[3]   = {0.988f, 0.827f, 0.302f};
constexpr float kRoseRgb[3]    = {0.984f, 0.443f, 0.522f};
constexpr float kWhiteRgb[3]   = {1.0f, 1.0f, 1.0f};
constexpr float kBodyRgb[3]    = {0.945f, 0.965f, 0.980f};
constexpr float kMutedRgb[3]   = {0.545f, 0.596f, 0.659f};
constexpr float kFaintRgb[3]   = {0.360f, 0.404f, 0.470f};
const float* const kAccents[4] = {kCyanRgb, kFuchsiaRgb, kEmeraldRgb, kAmberRgb};

struct Col { float r, g, b, a; };
inline Col col(const float rgb[3], float a = 1.0f) { return {rgb[0], rgb[1], rgb[2], a}; }

float g_us = 1.0f;  // UI scale = window height / 800
inline float S(float v) { return v * g_us; }
inline float P(float n) {  // integer font pixel size
  const float p = std::floor(n * g_us + 0.5f);
  return p < 1.0f ? 1.0f : p;
}
inline float clamp01(float v) { return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v); }
inline float textH(float px) { return 7.0f * px; }

// ── primitives (overlay vertices: x,y + rgba, slot -1 = untextured) ─────────
inline Vertex vtx(float x, float y, const Col& c) {
  return {x, y, 0, 0, 0, 0, c.r, c.g, c.b, c.a, 0, 0, -1};
}
inline void tri(std::vector<Vertex>& o, float ax, float ay, float bx, float by, float cx, float cy,
                const Col& c) {
  // Keep a consistent winding so the overlay never depends on cull state.
  if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < 0.0f) {
    std::swap(bx, cx);
    std::swap(by, cy);
  }
  o.push_back(vtx(ax, ay, c));
  o.push_back(vtx(bx, by, c));
  o.push_back(vtx(cx, cy, c));
}
inline void quad(std::vector<Vertex>& o, float x, float y, float w, float h, const Col& c) {
  tri(o, x, y, x + w, y, x + w, y + h, c);
  tri(o, x, y, x + w, y + h, x, y + h, c);
}
inline void frame(std::vector<Vertex>& o, float x, float y, float w, float h, float th, const Col& c) {
  quad(o, x, y, w, th, c);
  quad(o, x, y + h - th, w, th, c);
  quad(o, x, y + th, th, h - 2 * th, c);
  quad(o, x + w - th, y + th, th, h - 2 * th, c);
}
inline void seg(std::vector<Vertex>& o, float x0, float y0, float x1, float y1, float th, const Col& c) {
  const float dx = x1 - x0, dy = y1 - y0;
  const float len = std::sqrt(dx * dx + dy * dy);
  if (len < 1e-4f) return;
  const float nx = -dy / len * th * 0.5f, ny = dx / len * th * 0.5f;
  tri(o, x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, c);
  tri(o, x0 + nx, y0 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny, c);
}
// "clip-deck" plate: top-left and bottom-right corners cut.
inline void chamferPts(float x, float y, float w, float h, float cut, float px[6], float py[6]) {
  const float X[6] = {x + cut, x + w, x + w, x + w - cut, x, x};
  const float Y[6] = {y, y, y + h - cut, y + h, y + h, y + cut};
  for (int i = 0; i < 6; ++i) { px[i] = X[i]; py[i] = Y[i]; }
}
inline void chamfer(std::vector<Vertex>& o, float x, float y, float w, float h, float cut, const Col& c) {
  float px[6], py[6];
  chamferPts(x, y, w, h, cut, px, py);
  for (int i = 1; i < 5; ++i) tri(o, px[0], py[0], px[i], py[i], px[i + 1], py[i + 1], c);
}
inline void chamferFrame(std::vector<Vertex>& o, float x, float y, float w, float h, float cut, float th,
                         const Col& c) {
  float px[6], py[6];
  chamferPts(x, y, w, h, cut, px, py);
  for (int i = 0; i < 6; ++i) seg(o, px[i], py[i], px[(i + 1) % 6], py[(i + 1) % 6], th, c);
}
// Pie from 12 o'clock, clockwise, fraction 0..1.
inline void pie(std::vector<Vertex>& o, float cx, float cy, float r, float frac, const Col& c, int seg_n = 48) {
  frac = clamp01(frac);
  const int n = static_cast<int>(std::ceil(frac * seg_n));
  for (int i = 0; i < n; ++i) {
    const float f0 = static_cast<float>(i) / seg_n;
    const float f1 = std::fmin(static_cast<float>(i + 1) / seg_n, frac);
    const float a0 = -1.5707963f + f0 * 6.2831853f, a1 = -1.5707963f + f1 * 6.2831853f;
    tri(o, cx, cy, cx + std::cos(a0) * r, cy + std::sin(a0) * r, cx + std::cos(a1) * r, cy + std::sin(a1) * r, c);
  }
}
inline void disc(std::vector<Vertex>& o, float cx, float cy, float r, const Col& c) { pie(o, cx, cy, r, 1.0f, c, 40); }
inline void ring(std::vector<Vertex>& o, float cx, float cy, float r, float th, const Col& c, float frac = 1.0f,
                 int seg_n = 48) {
  frac = clamp01(frac);
  const int n = static_cast<int>(std::ceil(frac * seg_n));
  const float r0 = r - th;
  for (int i = 0; i < n; ++i) {
    const float f0 = static_cast<float>(i) / seg_n;
    const float f1 = std::fmin(static_cast<float>(i + 1) / seg_n, frac);
    const float a0 = -1.5707963f + f0 * 6.2831853f, a1 = -1.5707963f + f1 * 6.2831853f;
    const float c0 = std::cos(a0), s0 = std::sin(a0), c1 = std::cos(a1), s1 = std::sin(a1);
    tri(o, cx + c0 * r0, cy + s0 * r0, cx + c0 * r, cy + s0 * r, cx + c1 * r, cy + s1 * r, c);
    tri(o, cx + c0 * r0, cy + s0 * r0, cx + c1 * r, cy + s1 * r, cx + c1 * r0, cy + s1 * r0, c);
  }
}
inline void hgrad(std::vector<Vertex>& o, float x, float y, float w, float h, const float rgb[3], float a0,
                  float a1, int steps = 28) {
  for (int i = 0; i < steps; ++i) {
    const float t = (static_cast<float>(i) + 0.5f) / steps;
    quad(o, x + w * i / steps, y, w / steps + 1.0f, h, col(rgb, a0 + (a1 - a0) * t));
  }
}
// Soft edge vignette: nested rings, strongest at the screen edge.
inline void edgeVignette(std::vector<Vertex>& o, float w, float h, const float rgb[3], float strength) {
  const int rings = 10;
  const float sx = w * 0.012f, sy = h * 0.02f;
  for (int i = 0; i < rings; ++i) {
    const float k = 1.0f - static_cast<float>(i) / rings;
    const Col c = col(rgb, strength * k * k);
    const float x0 = i * sx, y0 = i * sy;
    quad(o, x0, y0, w - 2 * x0, sy, c);
    quad(o, x0, h - y0 - sy, w - 2 * x0, sy, c);
    quad(o, x0, y0 + sy, sx, h - 2 * (y0 + sy), c);
    quad(o, w - x0 - sx, y0 + sy, sx, h - 2 * (y0 + sy), c);
  }
}

// ── text ────────────────────────────────────────────────────────────────────
inline float trackedWidth(const char* s, float px, float track) {
  float wsum = 0.0f;
  char b[2] = {0, 0};
  for (; *s; ++s) { b[0] = *s; wsum += textWidth(b, px) + track; }
  return wsum > 0.0f ? wsum - track : 0.0f;
}
inline void trackedText(std::vector<Vertex>& o, const char* s, float x, float y, float px, float track,
                        const float rgb[3], float alpha = 1.0f) {
  char b[2] = {0, 0};
  for (; *s; ++s) {
    b[0] = *s;
    if (*s != ' ') addText(o, b, x, y, px, rgb, alpha);
    x += textWidth(b, px) + track;
  }
}
inline void textRight(std::vector<Vertex>& o, const char* s, float rx, float y, float px, const float rgb[3],
                      float alpha = 1.0f) {
  addText(o, s, rx - textWidth(s, px), y, px, rgb, alpha);
}
// Key chip (the homepage's <kbd>). Returns its width.
inline float kbd(std::vector<Vertex>& o, const char* label, float x, float y, float alpha = 1.0f) {
  const float px = P(2);
  const float w = textWidth(label, px) + S(12), h = textH(px) + S(8);
  quad(o, x, y, w, h, Col{1, 1, 1, 0.06f * alpha});
  frame(o, x, y, w, h, 1.0f, Col{1, 1, 1, 0.26f * alpha});
  addText(o, label, x + S(6), y + S(4), px, kBodyRgb, 0.9f * alpha);
  return w;
}
// hud-panel: translucent plate with a hairline border.
inline void hudPanel(std::vector<Vertex>& o, float x, float y, float w, float h, float a = 0.62f) {
  quad(o, x, y, w, h, Col{0.031f, 0.043f, 0.063f, a});
  frame(o, x, y, w, h, 1.0f, Col{1, 1, 1, 0.10f});
}
inline void truncated(char* dst, size_t cap, const char* src, int maxChars) {
  std::snprintf(dst, cap, "%.*s", maxChars, src);
}

// Cooldown / charge pip: dim track, a pie that fills as it recharges, a bright rim
// arc, and a lit disc when ready (the homepage's CooldownPip).
inline void pip(std::vector<Vertex>& o, float cx, float cy, float r, float frac, bool ready,
                const float rgb[3], const char* label) {
  disc(o, cx, cy, r, Col{0, 0, 0, 0.45f});
  ring(o, cx, cy, r, S(3), col(rgb, 0.22f));
  if (ready) {
    ring(o, cx, cy, r + S(1.2f), S(2.5f), col(rgb, 0.22f));
    disc(o, cx, cy, r - S(1.5f), col(rgb, 0.32f));
    ring(o, cx, cy, r, S(3), col(rgb, 1.0f));
  } else {
    pie(o, cx, cy, r - S(1.5f), frac, col(rgb, 0.38f));
    ring(o, cx, cy, r, S(3), col(rgb, 1.0f), frac);
  }
  const float px = P(2);
  addText(o, label, cx - textWidth(label, px) * 0.5f, cy + r + S(7), px, kMutedRgb, 0.85f);
}

// Scoreboard order: highest frags first (stable).
inline int scoreOrder(int* order, int cap) {
  int n = g_game.scoreboardSize();
  if (n > cap) n = cap;
  for (int i = 0; i < n; ++i) order[i] = i;
  for (int i = 1; i < n; ++i) {
    const int v = order[i];
    int j = i - 1;
    while (j >= 0 && g_game.scoreFrags(order[j]) < g_game.scoreFrags(v)) { order[j + 1] = order[j]; --j; }
    order[j + 1] = v;
  }
  return n;
}

bool g_menuShown = false;
double g_menuEnter = 0.0;

}  // namespace ui

// ═════════════════════════════════════ HUD ═══════════════════════════════════

void drawHud(int width, int height) {
  using namespace ui;
  g_menuShown = false;
  g_overlay.clear();
  std::vector<Vertex>& o = g_overlay;
  const float w = static_cast<float>(width), h = static_cast<float>(height);
  const float cx = w * 0.5f, cy = h * 0.5f;
  g_us = std::fmin(2.5f, std::fmax(0.8f, h / 800.0f));
  const float pad = S(20), px2 = P(2), px3 = P(3);
  const bool dead = !g_game.alive && !g_game.matchOver;
  char line[192];

  // Damage: red edge vignette.
  if (g_game.damageFlash > 0.01f) {
    static const float red[3] = {0.86f, 0.15f, 0.15f};
    edgeVignette(o, w, h, red, std::fmin(0.55f, g_game.damageFlash * 0.55f));
  }

  // Crosshair: outlined cyan ticks with a soft glow (the homepage CrosshairGraphic).
  if (!dead) {
    const float gap = S(5), len = S(9), t = S(2), ol = S(1);
    const Col outline = {0, 0, 0, 0.55f}, cc = col(kCyanRgb, 0.95f), glow = col(kCyanRgb, 0.10f);
    disc(o, cx, cy, gap + len + S(2), glow);
    const float arms[4][4] = {{cx - gap - len, cy - t / 2, len, t}, {cx + gap, cy - t / 2, len, t},
                              {cx - t / 2, cy - gap - len, t, len}, {cx - t / 2, cy + gap, t, len}};
    for (const auto& a : arms) quad(o, a[0] - ol, a[1] - ol, a[2] + 2 * ol, a[3] + 2 * ol, outline);
    for (const auto& a : arms) quad(o, a[0], a[1], a[2], a[3], cc);

    if (g_game.hitMarker > 0.0f) {  // pop-and-fade X
      const float k = clamp01(g_game.hitMarker * 4.0f);
      const float d = S(8) + (1.0f - k) * S(3), l = S(8), th = S(2.5f);
      const Col m = {1.0f, 0.97f, 0.92f, k};
      for (int sx = -1; sx <= 1; sx += 2)
        for (int sy = -1; sy <= 1; sy += 2)
          seg(o, cx + sx * d, cy + sy * d, cx + sx * (d + l), cy + sy * (d + l), th, m);
    }
  }

  // Top-left: compact leaderboard (top 5, your row pinned if you're lower).
  {
    int order[32];
    const int n = scoreOrder(order, 32);
    const float lbW = S(228), rowH = S(24), gap = S(3);
    float y = pad;
    int localPos = -1;
    for (int i = 0; i < n; ++i) if (g_game.scoreLocal(order[i])) localPos = i;
    auto row = [&](int rank, int idx, float ry) {
      const bool local = g_game.scoreLocal(idx);
      hudPanel(o, pad, ry, lbW, rowH);
      if (local) {
        quad(o, pad, ry, lbW, rowH, col(kCyanRgb, 0.15f));
        quad(o, pad, ry, S(3), rowH, col(kCyanRgb));
        frame(o, pad, ry, lbW, rowH, 1.0f, col(kCyanRgb, 0.40f));
      }
      const float ty = ry + (rowH - textH(px2)) * 0.5f;
      char b[24];
      std::snprintf(b, sizeof(b), "%d", rank);
      textRight(o, b, pad + S(24), ty, px2, kMutedRgb, 0.7f);
      truncated(b, sizeof(b), g_game.scoreName(idx), 13);
      addText(o, b, pad + S(32), ty, px2, local ? kCyanRgb : kBodyRgb, local ? 1.0f : 0.85f);
      std::snprintf(b, sizeof(b), "%d", g_game.scoreFrags(idx));
      textRight(o, b, pad + lbW - S(8), ty, px2, kWhiteRgb);
    };
    const int shown = n < 5 ? n : 5;
    for (int i = 0; i < shown; ++i) { row(i + 1, order[i], y); y += rowH + gap; }
    if (localPos >= 5) { y += gap; row(localPos + 1, order[localPos], y); y += rowH + gap; }
    const float kw = kbd(o, "TAB", pad, y + S(3), 0.9f);
    trackedText(o, "SCOREBOARD", pad + kw + S(8), y + S(3) + (textH(px2) + S(8) - textH(px2)) * 0.5f, px2, S(1.5f),
                kMutedRgb, 0.8f);
  }

  // Top-centre: score boxes (your frags | limit).
  {
    const float bw = S(224), bh = S(58), bx = cx - bw * 0.5f, by = pad;
    hudPanel(o, bx, by, bw, bh);
    quad(o, bx, by, bw * 0.5f, S(2), col(kCyanRgb));
    quad(o, cx, by, S(1), bh, Col{1, 1, 1, 0.10f});
    trackedText(o, "FRAGS", bx + S(14), by + S(9), px2, S(2), kCyanRgb, 0.9f);
    std::snprintf(line, sizeof(line), "%d", g_game.frags);
    addText(o, line, bx + S(14), by + S(26), P(4), kWhiteRgb);
    trackedText(o, "LIMIT", cx + S(14), by + S(9), px2, S(2), kMutedRgb, 0.9f);
    std::snprintf(line, sizeof(line), "%d", Game::kFragLimitInt);
    addText(o, line, cx + S(14), by + S(26), P(4), kBodyRgb, 0.75f);

    if (g_game.invuln > 0.0f) {  // spawn shield pill
      const float pw = S(200), ph = S(28), py = by + bh + S(8);
      hudPanel(o, cx - pw * 0.5f, py, pw, ph);
      quad(o, cx - pw * 0.5f, py, pw, S(2), col(kCyanRgb));
      std::snprintf(line, sizeof(line), "%.1fS", g_game.invuln);
      trackedText(o, "SPAWN SHIELD", cx - pw * 0.5f + S(12), py + S(8), px2, S(1.5f), kCyanRgb);
      textRight(o, line, cx + pw * 0.5f - S(12), py + S(8), px2, kWhiteRgb, 0.9f);
    }
  }

  // Top-right: FPS chip, then the kill feed.
  {
    std::snprintf(line, sizeof(line), "%d", g_fps);
    const float fw = textWidth(line, px2) + textWidth("FPS", px2) + S(22), fh = textH(px2) + S(6);
    hudPanel(o, w - pad - fw, S(4), fw, fh);
    addText(o, line, w - pad - fw + S(8), S(7), px2, g_fps >= 55 ? kEmeraldRgb : (g_fps >= 30 ? kAmberRgb : kRoseRgb));
    addText(o, "FPS", w - pad - fw + S(14) + textWidth(line, px2), S(7), px2, kFaintRgb);

    float fy = S(4) + fh + S(10);
    for (int i = 0; i < g_game.feed.count; ++i) {
      const KillFeed::Entry& e = g_game.feed.entries[i];
      const float fade = clamp01(1.0f - (e.age - 4.2f) / 1.3f);
      const bool youKill = std::strcmp(e.killer, "YOU") == 0;
      const bool youDie = std::strcmp(e.victim, "YOU") == 0;
      const char* mid = e.headshot ? "HS" : ">";
      const float gap = S(8);
      const float tw = textWidth(e.killer, px2) + gap + textWidth(mid, px2) + gap + textWidth(e.victim, px2);
      const float ew = tw + S(24), eh = S(26);
      const float ex = w - pad - ew;
      hudPanel(o, ex, fy, ew, eh, 0.62f * fade);
      if (youKill || youDie) quad(o, ex, fy, S(3), eh, col(youKill ? kCyanRgb : kRoseRgb, fade));
      float tx = ex + S(12);
      const float ty = fy + (eh - textH(px2)) * 0.5f;
      addText(o, e.killer, tx, ty, px2, youKill ? kCyanRgb : kBodyRgb, fade);
      tx += textWidth(e.killer, px2) + gap;
      addText(o, mid, tx, ty, px2, e.headshot ? kAmberRgb : kMutedRgb, fade);
      tx += textWidth(mid, px2) + gap;
      addText(o, e.victim, tx, ty, px2, youDie ? kRoseRgb : kBodyRgb, fade);
      fy += eh + S(4);
    }
  }
  // Bottom-centre: vitals plate (health | weapon + charge) and frag status.
  if (!dead) {
    const float vw = S(330), vh = S(70), vx = cx - vw * 0.5f, vy = h - S(116);
    chamfer(o, vx, vy, vw, vh, S(10), Col{0.031f, 0.043f, 0.063f, 0.66f});
    chamferFrame(o, vx, vy, vw, vh, S(10), 1.0f, Col{1, 1, 1, 0.12f});
    quad(o, vx + S(10), vy, S(3), vh - S(10), col(kCyanRgb));  // accent bar

    const float hf = clamp01(static_cast<float>(g_game.health) / 100.0f);
    const float* hc = hf > 0.5f ? kBodyRgb : (hf > 0.25f ? kAmberRgb : kRoseRgb);
    std::snprintf(line, sizeof(line), "%d", g_game.health);
    addText(o, line, vx + S(24), vy + S(10), P(6), hc);
    addText(o, "HP", vx + S(24) + textWidth(line, P(6)) + S(8), vy + S(10) + S(28), px2, kMutedRgb);
    quad(o, vx + S(24), vy + vh - S(14), S(124), S(4), Col{1, 1, 1, 0.12f});
    quad(o, vx + S(24), vy + vh - S(14), S(124) * hf, S(4), col(hc, 0.95f));

    quad(o, vx + S(168), vy + S(10), S(1), vh - S(26), Col{1, 1, 1, 0.10f});
    const char* wl = g_game.weaponLabel();
    const float wpx = textWidth(wl, px3) <= S(140) ? px3 : px2;
    addText(o, wl, vx + S(184), vy + S(12), wpx, kWhiteRgb);
    const float charge = clamp01(g_game.weaponCharge());
    const float cw = S(130);
    quad(o, vx + S(184), vy + S(42), cw, S(4), Col{1, 1, 1, 0.12f});
    quad(o, vx + S(184), vy + S(42), cw * charge, S(4), col(charge >= 0.999f ? kEmeraldRgb : kCyanRgb, 0.95f));
    trackedText(o, charge >= 0.999f ? "READY" : "CHARGING", vx + S(184), vy + S(50), px2, S(1.5f),
                charge >= 0.999f ? kEmeraldRgb : kMutedRgb, 0.9f);
  }

  // Bottom-right: pips (weapon charge, frag).
  if (!dead) {
    const float r = S(26);
    const float py = h - pad - r - S(22);
    pip(o, w - pad - r, py, r, 1.0f, g_game.fragReady, kAmberRgb, "FRAG");
    pip(o, w - pad - r - S(78), py, r, clamp01(g_game.weaponCharge()), g_game.weaponCharge() >= 0.999f, kCyanRgb, "FIRE");
  }

  // Control hint — fades away after the first seconds of a match.
  {
    const float a = clamp01((14.0f - static_cast<float>(g_game.matchTime)) / 2.0f);
    if (a > 0.0f && !dead && !g_game.matchOver) {
      static const struct { const char* k; const char* l; } hints[] = {
          {"1-4", "WEAPON"}, {"G", "FRAG"}, {"RMB", "BOOST"}, {"TAB", "SCORES"}, {"ESC", "MENU"}};
      float total = 0.0f;
      for (const auto& hnt : hints) total += textWidth(hnt.k, px2) + S(12) + S(8) + trackedWidth(hnt.l, px2, S(1.5f)) + S(20);
      float x = cx - (total - S(20)) * 0.5f;
      const float y = h - S(30);
      for (const auto& hnt : hints) {
        x += kbd(o, hnt.k, x, y, a) + S(8);
        trackedText(o, hnt.l, x, y + S(4), px2, S(1.5f), kMutedRgb, 0.9f * a);
        x += trackedWidth(hnt.l, px2, S(1.5f)) + S(20);
      }
    }
  }

  // Scoreboard (hold Tab): the Quake-style table.
  if (g_keys[VK_TAB]) {
    int order[32];
    const int n = scoreOrder(order, 32);
    const float rowH = S(30), pw = S(560), ph = rowH * n + S(96);
    const float x = cx - pw * 0.5f, y = cy - ph * 0.5f;
    chamfer(o, x, y, pw, ph, S(14), Col{0.016f, 0.024f, 0.039f, 0.93f});
    chamferFrame(o, x, y, pw, ph, S(14), 1.0f, Col{1, 1, 1, 0.14f});
    quad(o, x + S(14), y, S(60), S(3), col(kCyanRgb));
    trackedText(o, "FREE FOR ALL", x + S(24), y + S(18), px3, S(3), kBodyRgb);
    const Arena& arena = g_game.currentArena();
    trackedText(o, arena.label, x + S(24), y + S(18) + textH(px3) + S(6), px2, S(2), kCyanRgb, 0.9f);
    std::snprintf(line, sizeof(line), "%d BOTS ALIVE", g_game.livingBots());
    textRight(o, line, x + pw - S(24), y + S(24), px2, kMutedRgb, 0.9f);
    const float hy = y + S(70);
    trackedText(o, "PLAYER", x + S(48), hy, px2, S(2), kFaintRgb);
    textRight(o, "FRAGS", x + pw - S(120), hy, px2, kFaintRgb);
    textRight(o, "DEATHS", x + pw - S(28), hy, px2, kFaintRgb);
    quad(o, x + S(20), hy + textH(px2) + S(6), pw - S(40), S(1), Col{1, 1, 1, 0.12f});
    for (int i = 0; i < n; ++i) {
      const int idx = order[i];
      const float ry = hy + S(26) + i * rowH;
      const bool local = g_game.scoreLocal(idx), isDead = !g_game.scoreAlive(idx);
      if (local) {
        quad(o, x + S(14), ry - S(5), pw - S(28), rowH - S(4), col(kCyanRgb, 0.13f));
        quad(o, x + S(14), ry - S(5), S(3), rowH - S(4), col(kCyanRgb));
      }
      const float* nc = isDead ? kFaintRgb : (local ? kCyanRgb : kBodyRgb);
      std::snprintf(line, sizeof(line), "%d", i + 1);
      textRight(o, line, x + S(40), ry, px2, kMutedRgb, 0.7f);
      addText(o, g_game.scoreName(idx), x + S(48), ry, px2, nc);
      if (isDead) addText(o, "DEAD", x + S(48) + textWidth(g_game.scoreName(idx), px2) + S(10), ry, px2, kRoseRgb, 0.9f);
      std::snprintf(line, sizeof(line), "%d", g_game.scoreFrags(idx));
      textRight(o, line, x + pw - S(120), ry, px2, kWhiteRgb);
      std::snprintf(line, sizeof(line), "%d", g_game.scoreDeaths(idx));
      textRight(o, line, x + pw - S(28), ry, px2, kMutedRgb);
    }
  }

  // Death: lower-third print (the homepage killcam card).
  if (dead) {
    quad(o, 0, 0, w, h, Col{0.02f, 0.01f, 0.01f, 0.35f});
    edgeVignette(o, w, h, kRoseRgb, 0.30f);
    const float x = w * 0.05f, y = h - S(190);
    quad(o, x - S(14), y, S(4), S(120), col(kRoseRgb));
    trackedText(o, "YOU WERE FRAGGED", x, y + S(4), px2, S(4), kMutedRgb);
    addText(o, "FRAGGED", x, y + S(26), P(7), kRoseRgb);
    std::snprintf(line, sizeof(line), "RESPAWNING IN %.1fS", std::fmax(0.0f, g_game.respawnTimer));
    const float cw = textWidth(line, px2) + S(24), ch = textH(px2) + S(14);
    quad(o, x, y + S(92), cw, ch, Col{0, 0, 0, 0.58f});
    addText(o, line, x + S(12), y + S(92) + S(7), px2, kBodyRgb);
  }

  // Match over: centre plate.
  if (g_game.matchOver) {
    quad(o, 0, 0, w, h, Col{0.01f, 0.015f, 0.03f, 0.72f});
    const bool won = g_game.winner == 0;
    const float pw = S(520), ph = S(300), x = cx - pw * 0.5f, y = cy - ph * 0.5f;
    chamfer(o, x, y, pw, ph, S(16), Col{0.016f, 0.024f, 0.039f, 0.95f});
    chamferFrame(o, x, y, pw, ph, S(16), 1.0f, col(won ? kEmeraldRgb : kRoseRgb, 0.45f));
    quad(o, x + S(16), y, S(80), S(3), col(won ? kEmeraldRgb : kRoseRgb));
    trackedText(o, "MATCH OVER", x + S(28), y + S(24), px2, S(4), kMutedRgb);
    const char* verdict = won ? "VICTORY" : "DEFEAT";
    addText(o, verdict, cx - textWidth(verdict, P(8)) * 0.5f, y + S(56), P(8), won ? kEmeraldRgb : kRoseRgb);
    std::snprintf(line, sizeof(line), "%s TAKES THE ARENA", g_game.scoreName(g_game.winner));
    addTextCentered(o, line, cx, y + S(138), px2, kBodyRgb, 0.9f);
    std::snprintf(line, sizeof(line), "%d / %d FRAGS", g_game.frags, Game::kFragLimitInt);
    addTextCentered(o, line, cx, y + S(162), px2, kMutedRgb, 0.9f);
    const float t1 = trackedWidth("PLAY AGAIN", px2, S(1.5f)), t2 = trackedWidth("MENU", px2, S(1.5f));
    const float k1 = textWidth("SPACE", px2) + S(12), k2 = textWidth("ESC", px2) + S(12);
    const float total = k1 + S(8) + t1 + S(28) + k2 + S(8) + t2;
    float bx = cx - total * 0.5f;
    const float by = y + ph - S(58);
    bx += kbd(o, "SPACE", bx, by) + S(8);
    trackedText(o, "PLAY AGAIN", bx, by + S(4), px2, S(1.5f), kBodyRgb);
    bx += t1 + S(28);
    bx += kbd(o, "ESC", bx, by) + S(8);
    trackedText(o, "MENU", bx, by + S(4), px2, S(1.5f), kBodyRgb);
  }

  g_renderer.drawOverlay(g_overlay.data(), static_cast<int>(g_overlay.size()));
}

// ═════════════════════════════════════ MENU ══════════════════════════════════
// Homepage layout: profile + server chip on top, wordmark / tagline / big PLAY plate /
// "ways to play" list down the left over a dark scrim, controls + match cards on the
// right, quiet option links and key legend along the bottom.

void drawMenu(int width, int height, double time) {
  using namespace ui;
  if (!g_menuShown) { g_menuShown = true; g_menuEnter = time; }
  g_overlay.clear();
  std::vector<Vertex>& o = g_overlay;
  const float w = static_cast<float>(width), h = static_cast<float>(height);
  g_us = std::fmin(2.5f, std::fmax(0.8f, h / 800.0f));
  const float px2 = P(2), px3 = P(3);
  const float t = static_cast<float>(time - g_menuEnter);
  auto reveal = [&](int delay) { return clamp01((t - 0.06f * delay) / 0.35f); };  // menu-in stagger
  char line[160];

  // Scrim: whole-screen tint + a left-to-right fade so the orbiting arena shows on the right.
  quad(o, 0, 0, w, h, col(kInkRgb, 0.30f));
  hgrad(o, 0, 0, w * 0.66f, h, kInkRgb, 0.88f, 0.0f);

  const float x0 = std::fmax(S(44), w * 0.05f);
  const float colW = S(460);
  const Arena& cur = g_game.currentArena();

  // ── top bar ─────────────────────────────────────────────
  {
    const float a = reveal(0), y = S(22);
    const float av = S(46);
    chamfer(o, x0, y, av, av, S(8), col(kCyanRgb, 0.14f * a));
    chamferFrame(o, x0, y, av, av, S(8), 1.5f, col(kCyanRgb, 0.7f * a));
    addTextCentered(o, "P", x0 + av * 0.5f, y + (av - textH(P(4))) * 0.5f, P(4), kCyanRgb, a);
    addText(o, "PLAYER", x0 + av + S(14), y + S(5), px3, kWhiteRgb, a);
    trackedText(o, "NATIVE CLIENT", x0 + av + S(14), y + S(5) + textH(px3) + S(5), px2, S(2), kMutedRgb, 0.9f * a);

    const char* st = "OFFLINE  VS BOTS";
    const float cw = trackedWidth(st, px2, S(1.5f)) + S(44), chh = S(28);
    const float cx0 = w - S(24) - cw, cy0 = y + S(4);
    chamfer(o, cx0, cy0, cw, chh, S(6), Col{0, 0, 0, 0.40f * a});
    chamferFrame(o, cx0, cy0, cw, chh, S(6), 1.0f, Col{1, 1, 1, 0.16f * a});
    const float pulse = 0.55f + 0.45f * std::sin(static_cast<float>(time) * 3.0f);
    disc(o, cx0 + S(14), cy0 + chh * 0.5f, S(4), col(kAmberRgb, a * pulse));
    trackedText(o, st, cx0 + S(28), cy0 + (chh - textH(px2)) * 0.5f, px2, S(1.5f), kBodyRgb, 0.85f * a);
  }

  // ── wordmark + tagline ──────────────────────────────────
  float y = S(104);
  {
    const float a = reveal(1), dx = (1.0f - a) * -S(18);
    addText(o, "LINED", x0 + dx, y, P(14), kWhiteRgb, a);
    const float tw = textWidth("LINED", P(14));
    quad(o, x0 + dx, y + textH(P(14)) + S(8), tw, S(4), col(kCyanRgb, a));
    quad(o, x0 + dx + tw + S(8), y + textH(P(14)) + S(8), S(16), S(4), col(kFuchsiaRgb, a));
    y += textH(P(14)) + S(26);
    trackedText(o, "RAILGUN. PULSE RIFLE. SHOTGUN. ONE ARENA.", x0 + dx, y, px2, S(2), kMutedRgb, 0.95f * a);
    y += textH(px2) + S(26);
  }

  // ── PLAY plate ──────────────────────────────────────────
  {
    const float a = reveal(2), dx = (1.0f - a) * -S(18), ph = S(70);
    const float pulse = 0.5f + 0.5f * std::sin(static_cast<float>(time) * 2.2f);
    chamfer(o, x0 + dx - S(3), y - S(3), colW + S(6), ph + S(6), S(14), col(kCyanRgb, (0.10f + 0.10f * pulse) * a));  // glow
    chamfer(o, x0 + dx, y, colW, ph, S(14), col(kCyanRgb, 0.96f * a));
    quad(o, x0 + dx + S(20), y + ph - S(5), colW - S(60), S(2), col(kInkRgb, 0.25f * a));
    addText(o, "PLAY", x0 + dx + S(26), y + S(10), P(5), kInkRgb, a);
    std::snprintf(line, sizeof(line), "DEPLOY TO %s", cur.label);
    trackedText(o, line, x0 + dx + S(28), y + S(10) + textH(P(5)) + S(6), px2, S(2), kInkRgb, 0.75f * a);
    const float kx = x0 + dx + colW - S(26) - (textWidth("ENTER", px2) + S(12));
    const float ky = y + (ph - (textH(px2) + S(8))) * 0.5f;
    const float kw = textWidth("ENTER", px2) + S(12), kh = textH(px2) + S(8);
    quad(o, kx, ky, kw, kh, col(kInkRgb, 0.14f * a));
    frame(o, kx, ky, kw, kh, 1.0f, col(kInkRgb, 0.55f * a));
    addText(o, "ENTER", kx + S(6), ky + S(4), px2, kInkRgb, 0.9f * a);
    y += ph + S(18);
  }

  // ── ways to play: the arena list ────────────────────────
  {
    const int count = arenaCount();
    const float bottomLimit = h - S(150);
    float rowH = S(46);
    int visible = static_cast<int>((bottomLimit - y) / rowH);
    if (visible < 1) visible = 1;
    if (visible > count) visible = count;
    int start = g_game.menuIndex - visible / 2;
    if (start < 0) start = 0;
    if (start > count - visible) start = count - visible;
    trackedText(o, "ARENAS", x0, y - S(2), px2, S(3), kFaintRgb, reveal(3));
    y += textH(px2) + S(10);
    for (int k = 0; k < visible; ++k) {
      const int i = start + k;
      const Arena& a = arenaAt(i);
      const bool sel = i == g_game.menuIndex;
      const float* ac = kAccents[i % 4];
      const float ra = reveal(4 + k), dx = (1.0f - ra) * -S(18);
      const float ry = y + k * rowH;
      if (sel) {
        hgrad(o, x0 + dx, ry, colW, rowH - S(6), ac, 0.18f * ra, 0.0f);
        quad(o, x0 + dx, ry, S(3), rowH - S(6), col(ac, ra));
      } else {
        quad(o, x0 + dx, ry + S(10), S(2), rowH - S(26), col(ac, 0.35f * ra));
      }
      addText(o, a.label, x0 + dx + S(18), ry + S(5), px3, sel ? kWhiteRgb : kMutedRgb, ra);
      if (a.theme) {
        std::snprintf(line, sizeof(line), "%.0fX%.0f M  %d LIGHTS  %d SPAWNS", a.maxX - a.minX, a.maxZ - a.minZ,
                      a.lightCount, a.spawnCount);
        trackedText(o, line, x0 + dx + S(18), ry + S(5) + textH(px3) + S(3), px2, S(1), sel ? kBodyRgb : kFaintRgb, 0.75f * ra);
      }
      std::snprintf(line, sizeof(line), "%02d", i + 1);
      textRight(o, line, x0 + dx + colW - S(10), ry + S(8), px2, sel ? ac : kFaintRgb, ra);
    }
    if (start > 0) addText(o, "^", x0 + colW - S(40), y - S(6), px2, kFaintRgb);
    if (start + visible < count) addText(o, "V", x0 + colW - S(40), y + visible * rowH - S(8), px2, kFaintRgb);
    y += visible * rowH + S(6);
  }

  // ── quiet option links (match settings) ─────────────────
  {
    const float a = reveal(10);
    quad(o, x0, y, colW, S(1), Col{1, 1, 1, 0.10f * a});
    y += S(12);
    float x = x0;
    std::snprintf(line, sizeof(line), "BOTS %d", g_game.botCount);
    trackedText(o, line, x, y, px2, S(2), kBodyRgb, a);
    x += trackedWidth(line, px2, S(2)) + S(10);
    x += kbd(o, "< >", x, y - S(4), a) + S(28);
    std::snprintf(line, sizeof(line), "DIFFICULTY %s", g_game.difficultyLabel());
    trackedText(o, line, x, y, px2, S(2), kAmberRgb, a);
    x += trackedWidth(line, px2, S(2)) + S(10);
    kbd(o, "D", x, y - S(4), a);
  }

  // ── right column: controls + match cards ────────────────
  if (w >= S(1100)) {
    const float cw = S(300), cx0 = w - S(24) - cw;
    float cy0 = S(96);
    const float a = reveal(3), dx = (1.0f - a) * S(18);
    {
      static const struct { const char* k; const char* l; } rows[] = {
          {"WASD", "MOVE"}, {"SPACE", "JUMP"}, {"SHIFT", "DASH"}, {"CTRL", "SLIDE"}, {"LMB", "FIRE"},
          {"RMB", "BOOST"}, {"1-4", "WEAPONS"}, {"G", "FRAG"}, {"TAB", "SCORES"}};
      const float rowH = S(28), chh = rowH * 9 + S(52);
      chamfer(o, cx0 + dx, cy0, cw, chh, S(12), Col{0.031f, 0.043f, 0.063f, 0.66f * a});
      chamferFrame(o, cx0 + dx, cy0, cw, chh, S(12), 1.0f, Col{1, 1, 1, 0.12f * a});
      quad(o, cx0 + dx + S(12), cy0, S(40), S(3), col(kCyanRgb, a));
      trackedText(o, "CONTROLS", cx0 + dx + S(18), cy0 + S(16), px2, S(3), kBodyRgb, a);
      for (int i = 0; i < 9; ++i) {
        const float ry = cy0 + S(44) + i * rowH;
        kbd(o, rows[i].k, cx0 + dx + S(18), ry, a);
        trackedText(o, rows[i].l, cx0 + dx + S(124), ry + S(4), px2, S(2), kMutedRgb, 0.95f * a);
      }
      cy0 += chh + S(14);
    }
    {
      const float chh = S(104);
      chamfer(o, cx0 + dx, cy0, cw, chh, S(12), Col{0.031f, 0.043f, 0.063f, 0.66f * a});
      chamferFrame(o, cx0 + dx, cy0, cw, chh, S(12), 1.0f, Col{1, 1, 1, 0.12f * a});
      quad(o, cx0 + dx + S(12), cy0, S(40), S(3), col(kAmberRgb, a));
      trackedText(o, "MATCH", cx0 + dx + S(18), cy0 + S(16), px2, S(3), kBodyRgb, a);
      std::snprintf(line, sizeof(line), "FREE FOR ALL  FIRST TO %d", Game::kFragLimitInt);
      addText(o, line, cx0 + dx + S(18), cy0 + S(44), px2, kBodyRgb, 0.9f * a);
      std::snprintf(line, sizeof(line), "%d BOTS  %s", g_game.botCount, g_game.difficultyLabel());
      addText(o, line, cx0 + dx + S(18), cy0 + S(68), px2, kMutedRgb, 0.9f * a);
    }
  }

  // ── footer: key legend + arena ──────────────────────────
  {
    const float a = reveal(11), fy = h - S(40);
    static const struct { const char* k; const char* l; } hints[] = {
        {"UP DOWN", "ARENA"}, {"LEFT RIGHT", "BOTS"}, {"D", "DIFFICULTY"}, {"ESC", "QUIT"}};
    float x = x0;
    for (const auto& hnt : hints) {
      x += kbd(o, hnt.k, x, fy, a) + S(8);
      trackedText(o, hnt.l, x, fy + S(4), px2, S(1.5f), kMutedRgb, 0.9f * a);
      x += trackedWidth(hnt.l, px2, S(1.5f)) + S(22);
    }
    std::snprintf(line, sizeof(line), "ARENA  %s", cur.label);
    trackedText(o, line, w - S(24) - trackedWidth(line, px2, S(1.5f)), fy + S(4), px2, S(1.5f), kFaintRgb, a);
  }

  g_renderer.drawOverlay(g_overlay.data(), static_cast<int>(g_overlay.size()));
}
