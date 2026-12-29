#include "orb.h"
#include "app.h"

#define FRAME_MS PBL_IF_COLOR_ELSE(33, 66)
// The system packs the voice only while the app rests. On a Time 2, 26 ms of drawing in every frame lost half of
// the sound and 15 ms lost none, so this leaves room. shortcut: a guess on flint, measure it on a real one.
#define LISTEN_MS PBL_IF_COLOR_ELSE(66, 133)
#define TRANSITION_S 0.38f
#define IDLE_S 5  // a still orb after this saves the battery
#define TAU 6.2831853f

typedef struct { float x, y, k; } Place;

static OrbState s_from_state, s_state;
static Place s_from, s_to;
static float s_t = 3.3f, s_since;
static GDrawCommandImage *s_icon;
static Layer *s_layer;
static AppTimer *s_timer;

static int32_t prv_angle(float rad) {
  return (int32_t)(rad * (TRIG_MAX_ANGLE / TAU));
}

static float prv_sin(float rad) { return sin_lookup(prv_angle(rad)) / (float)TRIG_MAX_RATIO; }
static float prv_cos(float rad) { return cos_lookup(prv_angle(rad)) / (float)TRIG_MAX_RATIO; }

static float prv_abs(float v) { return v < 0 ? -v : v; }
static float prv_mix(float a, float b, float p) { return a + (b - a) * p; }
static int prv_round(float v) { return (int)(v < 0 ? v - 0.5f : v + 0.5f); }

static float prv_mod(float v, float m) {
  return v - m * (int)(v / m);
}

// Stands in for a voice level: dictation does not give one.
static float prv_level(float t, int i) {
  float v = (.5f + .5f * prv_sin(t * 2.3f)) * (.45f + .55f * prv_abs(prv_sin(t * 7.1f + i * 1.7f))) *
            (.6f + .4f * prv_sin(t * 3.7f + i * 2.9f)) * 1.35f;
  return v < .06f ? .06f : v > 1 ? 1 : v;
}

// Overshoots a little, like the system's own animations.
static float prv_ease(float p) {
  if (p >= 1) return 1;
  p -= 1;
  return p * p * (2.9f * p + 1.9f) + 1;
}

static float prv_progress(void) {
  float p = (s_t - s_since) / TRANSITION_S;
  return p > 1 ? 1 : p;
}

static Place prv_place(void) {
  float e = prv_ease(prv_progress());
  return (Place){ prv_mix(s_from.x, s_to.x, e), prv_mix(s_from.y, s_to.y, e), prv_mix(s_from.k, s_to.k, e) };
}

static void prv_stroke(GContext *ctx, GColor color, float width) {
  graphics_context_set_stroke_color(ctx, color);
  graphics_context_set_stroke_width(ctx, width < 1.5f ? 1 : (int)width | 1);
}

static void prv_icon(GContext *ctx, float x, float y) {
  if (!s_icon) return;
  GSize size = gdraw_command_image_get_bounds_size(s_icon);
  gdraw_command_image_draw(ctx, s_icon, GPoint(prv_round(x) - size.w / 2, prv_round(y) - size.h / 2));
}

// ------------------------------------------------------------ bars

typedef struct { float x, y, w, h, a; } Bar;

static Bar prv_bar(OrbState state, int i, float t) {
  switch (state) {
    case ORB_LISTENING:
      return (Bar){ (i - 2) * 17, 0, 11, 14 + prv_level(t, i) * 62 * (1 - (i < 2 ? 2 - i : i - 2) * .14f), 0 };
    case ORB_THINKING: {
      float p = prv_sin(t * 5 - i * .8f);
      if (p < 0) p = 0;
      return (Bar){ (i - 2) * 17, -12 * p, 11 + 3 * p, 11 + 3 * p, 0 };
    }
    case ORB_ACTING: {
      float a = t * 2.6f + i * TAU / 5;
      return (Bar){ prv_cos(a) * 38, prv_sin(a) * 38, 12, 12, 0 };
    }
    case ORB_ANSWERING:
      return (Bar){ 0, 0, 16, 16, 0 };
    case ORB_ERROR:
      return (Bar){ 0, 0, 12, i < 2 ? 56 : 12, i == 0 ? TAU / 8 : i == 1 ? -TAU / 8 : 0 };
    default: {
      float r = 54 + 3 * prv_sin(t * 2);
      return (Bar){ 0, 0, r, r, 0 };
    }
  }
}

static void prv_draw_bars(GContext *ctx, Place o, float p) {
  float e = prv_ease(p);
  GColor color = s_state == ORB_ERROR && p > .5f ? PBL_IF_COLOR_ELSE(GColorRed, g_theme.fg) : g_theme.accent;
  if (s_state == ORB_ACTING && p > .4f) prv_icon(ctx, o.x, o.y);
  graphics_context_set_fill_color(ctx, color);
  for (int i = 0; i < 5; i++) {
    Bar a = prv_bar(s_from_state, i, s_t), b = prv_bar(s_state, i, s_t);
    float w = prv_mix(a.w, b.w, e) * o.k, h = prv_mix(a.h, b.h, e) * o.k, turn = prv_mix(a.a, b.a, e);
    float x = o.x + prv_mix(a.x, b.x, e) * o.k, y = o.y + prv_mix(a.y, b.y, e) * o.k;
    if (w < 2) w = 2;
    float half = (h - w) / 2;
    if (half < 1) {
      graphics_fill_circle(ctx, GPoint(prv_round(x), prv_round(y)), prv_round(w / 2));
      continue;
    }
    float dx = -prv_sin(turn) * half, dy = prv_cos(turn) * half;
    prv_stroke(ctx, color, w);
    graphics_draw_line(ctx, GPoint(prv_round(x - dx), prv_round(y - dy)), GPoint(prv_round(x + dx), prv_round(y + dy)));
  }
}

// ------------------------------------------------------------ sphere

static const uint8_t BAYER[16] = { 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 };

typedef struct { float r, speed; } Ball;

static Ball prv_ball(OrbState state, float t) {
  switch (state) {
    case ORB_LISTENING: return (Ball){ 34 + 14 * prv_level(t, 0), 1.2f };
    case ORB_THINKING: return (Ball){ 32 + 3 * prv_sin(t * 6), 4 };
    case ORB_ACTING: return (Ball){ 30, 2 };
    case ORB_ANSWERING: return (Ball){ 10, .6f };
    case ORB_ERROR: return (Ball){ 30, .2f };
    default: return (Ball){ 34 + 1.5f * prv_sin(t * 2), .6f };
  }
}

static int prv_isin(int32_t angle) {
  return sin_lookup(angle) >> 8;  // -256..256
}

// Light on the ball at (u, v), both -256..256 across the radius; 0..255.
static int prv_shade(int u, int v, int r2, int32_t q) {
  const int rad = 41;  // one 256th of a radian in trig units
  int z = 256 - r2 / 512 - (r2 >> 8) * (r2 >> 8) / 2048;         // near enough to sqrt(1 - r2)
  int s = 128 + (77 * prv_isin(((u * 26 / 10) * rad) + q * 17 / 10 + (prv_isin(v * 22 / 10 * rad + q) * 16 / 10) * rad) >> 8) +
          (61 * prv_isin((v * 34 / 10) * rad - q * 13 / 10 + (u * 14 / 10) * rad) >> 8) - u / 4 - v * 35 / 100 +
          (z - 179) * 45 / 100;
  return s < 0 ? 0 : s > 255 ? 255 : s;
}

static void prv_draw_sphere(GContext *ctx, Place o, float p) {
  static float s_phase;
  static float s_last_t;
  float e = prv_ease(p);
  Ball a = prv_ball(s_from_state, s_t), b = prv_ball(s_state, s_t);
  int r = prv_round(prv_mix(a.r, b.r, e) * o.k);
  if (r < 3) r = 3;
  s_phase = prv_mod(s_phase + (s_t - s_last_t) * (.6f + prv_mix(a.speed, b.speed, p) * .7f), TAU * 10);
  s_last_t = s_t;
  int32_t q = prv_angle(s_phase);
  int cx = prv_round(o.x), cy = prv_round(o.y);
  bool error = s_state == ORB_ERROR && p > .4f;

  if (s_state == ORB_ACTING && p > .4f) {
    prv_stroke(ctx, g_theme.accent, 4 * o.k);
    int ring = r + prv_round(10 * o.k);
    int32_t turn = prv_angle(prv_mod(s_t * 3.4f, TAU));
    for (int i = 0; i < 2; i++) {
      int32_t start = turn + i * TRIG_MAX_ANGLE / 2;
      graphics_draw_arc(ctx, GRect(cx - ring, cy - ring, 2 * ring, 2 * ring), GOvalScaleModeFitCircle, start,
                        start + TRIG_MAX_ANGLE / 4);
    }
  }

#ifdef PBL_COLOR
  GColor ramp[4] = { g_theme.accent_dark, g_theme.accent, g_theme.accent_light, GColorWhite };
  if (error) {
    ramp[0] = GColorBulgarianRose;
    ramp[1] = GColorRed;
    ramp[2] = GColorSunsetOrange;
  }
#else
  (void)error;
#endif
  GBitmap *fb = graphics_capture_frame_buffer(ctx);
  if (!fb) return;
  GRect bounds = gbitmap_get_bounds(fb);
  // Light is worked out once per 2x2 block and dithered per pixel.
  for (int by = -r & ~1; by <= r; by += 2) {
    int v = by * 256 / r;
    for (int bx = -r & ~1; bx <= r; bx += 2) {
      int u = bx * 256 / r;
      int r2 = u * u + v * v;
      if (r2 > 90000) continue;
      int s = prv_shade(u, v, r2 > 65536 ? 65536 : r2, q);
      int hu = u + 90, hv = v + 115, shine = 256 - (hu * hu + hv * hv) * 9 / 256;
      for (int py = by; py < by + 2; py++) {
        int y = cy + py;
        if (y < 0 || y >= bounds.size.h) continue;
        GBitmapDataRowInfo row = gbitmap_get_data_row_info(fb, y);
        for (int px = bx; px < bx + 2; px++) {
          int x = cx + px;
          if (px * px + py * py >= r * r || x < row.min_x || x > row.max_x) continue;
          int noise = BAYER[(py & 3) * 4 + (px & 3)];
#ifdef PBL_COLOR
          int level = shine > noise * 16 ? 3 : (s * 2 + noise * 16 - 120) >> 8;
          row.data[x] = ramp[level < 0 ? 0 : level > 3 ? 3 : level].argb;
#else
          bool white = shine > noise * 16 || s > noise * 16;
          if (white) row.data[x / 8] |= 1 << (x % 8);
          else row.data[x / 8] &= ~(1 << (x % 8));
#endif
        }
      }
    }
  }
  graphics_release_frame_buffer(ctx, fb);
#ifndef PBL_COLOR
  prv_stroke(ctx, g_theme.fg, 1);
  graphics_draw_circle(ctx, GPoint(cx, cy), r);
#endif
  if (s_state == ORB_ACTING && p > .4f) prv_icon(ctx, o.x, o.y);
}

// ------------------------------------------------------------ stone

#define STONE_POINTS 36
#define RING_POINTS 28
#define HOP_S 1.9f
#define RIM 1.7f

typedef struct { float x, y, scale, turn, squash; } Stone;

// One skip across the water, left to right: three shrinking bounces.
static Stone prv_hop(float t) {
  static const float SEGMENTS[3][3] = { { 0, .42f, 46 }, { .42f, .72f, 28 }, { .72f, .92f, 14 } };
  float u = prv_mod(t, HOP_S) / HOP_S;
  Stone stone = { -66 + 132 * u, 16, .42f, 0, 1 };
  for (int i = 0; i < 3; i++) {
    if (u >= SEGMENTS[i][1]) continue;
    float q = (u - SEGMENTS[i][0]) / (SEGMENTS[i][1] - SEGMENTS[i][0]);
    stone.y -= 4 * SEGMENTS[i][2] * q * (1 - q);
    stone.turn = (q - .5f) * .5f;
    break;
  }
  return stone;
}

static Stone prv_stone(OrbState state, float t) {
  switch (state) {
    case ORB_LISTENING: {
      float level = prv_level(t, 0);
      return (Stone){ 0, 10, 1 + .1f * level, .05f * prv_sin(t * 5), 1 - .16f * level };
    }
    case ORB_THINKING: return prv_hop(t);
    case ORB_ACTING: return (Stone){ 0, -4 + 4 * prv_sin(t * 4), .98f, .12f * prv_sin(t * 4), 1 };
    case ORB_ANSWERING: return (Stone){ 0, 4, .36f, 0, 1 };
    case ORB_ERROR: return (Stone){ 0, 20 + 2 * prv_sin(t * 2), 1, .42f, 1 };
    default: return (Stone){ 0, 10, 1, 0, 1 + .03f * prv_sin(t * 2) };
  }
}

// A wide ring is three thin ones: a wide line takes nine times as long to draw as a thin one.
static void prv_ripple(GContext *ctx, float x, float y, float r, float width) {
  static GPoint points[RING_POINTS];
  for (int i = 0; i < RING_POINTS; i++) {
    float a = i * TAU / RING_POINTS;
    points[i] = GPoint(prv_round(x + prv_cos(a) * r), prv_round(y + prv_sin(a) * r * .3f));
  }
  GPath path = { .num_points = RING_POINTS, .points = points };
  prv_stroke(ctx, g_theme.accent, 1);
  int rings = width < 2 ? 1 : 3;
  for (int i = 0; i < rings; i++) {
    path.offset.y = i - rings / 2;
    gpath_draw_outline(ctx, &path);
  }
}

static void prv_ripples(GContext *ctx, Place o, float water) {
  float k = o.k, t = s_t;
  switch (s_state) {
    case ORB_LISTENING:
      for (int i = 0; i < 3; i++) {
        float q = prv_mod(t * .75f + i / 3.0f, 1);
        prv_ripple(ctx, o.x, water, (48 + q * (18 + 34 * prv_level(t, 0))) * k, 4 * (1 - q) * k);
      }
      break;
    case ORB_THINKING: {
      static const float TOUCHES[4] = { 0, .42f, .72f, .92f };
      float u = prv_mod(t, HOP_S) / HOP_S;
      for (int i = 0; i < 4; i++) {
        float q = u - TOUCHES[i];
        if (q < 0) q += 1;
        if (q < .5f) prv_ripple(ctx, o.x + (-66 + 132 * TOUCHES[i]) * k, o.y + 26 * k, (6 + q * 46) * k, 3.5f * (1 - q * 2) * k);
      }
      break;
    }
    case ORB_ACTING: prv_ripple(ctx, o.x, water, (36 + 4 * prv_sin(t * 4)) * k, 3 * k); break;
    case ORB_ANSWERING: {
      float q = prv_mod(t * .5f, 1);
      prv_ripple(ctx, o.x, o.y + 8 * k, (16 + q * 16) * k, 3 * (1 - q) * k);
      break;
    }
    case ORB_ERROR: prv_ripple(ctx, o.x, water - 4 * k, (58 + 2 * prv_sin(t * 2)) * k, 3 * k); break;
    default: prv_ripple(ctx, o.x, water, (50 + 2 * prv_sin(t * 2)) * k, 2 * k); break;
  }
}

typedef struct { float x, y, sin, cos; } Frame;

static GPoint prv_at(const Frame *f, float x, float y) {
  return GPoint(prv_round(f->x + x * f->cos - y * f->sin), prv_round(f->y + x * f->sin + y * f->cos));
}

static void prv_draw_stone(GContext *ctx, Place o, float p) {
  float e = prv_ease(p);
  Stone a = prv_stone(s_from_state, s_t), b = prv_stone(s_state, s_t);
  float s = prv_mix(a.scale, b.scale, e) * o.k, squash = prv_mix(a.squash, b.squash, e);
  float turn = prv_mix(a.turn, b.turn, e), water = o.y + 34 * o.k;
  Frame f = { o.x + prv_mix(a.x, b.x, e) * o.k, o.y + prv_mix(a.y, b.y, e) * o.k, prv_sin(turn), prv_cos(turn) };
  bool sunk = s_state == ORB_ERROR && p > .5f;
  if (p > .35f && !sunk) prv_ripples(ctx, o, water);

  // Static because flint's 2 KB stack is too small for them and the path drawing below.
  static GPoint rim[STONE_POINTS], body[STONE_POINTS], shade[STONE_POINTS * 2];
  static float edge_x[STONE_POINTS];
  int edge = 0;
  for (int i = 0; i < STONE_POINTS; i++) {
    // From the right, clockwise: the first half of the points is the lower side.
    float th = i * TAU / STONE_POINTS;
    float wobble = s_state == ORB_LISTENING ? prv_level(s_t, 0) * 2.4f * prv_sin(th * 3 + s_t * 9) : prv_sin(th * 3 + s_t * 1.5f);
    float r = 1 + .05f * prv_sin(th * 2 + .7f) + .035f * prv_cos(th * 3 + .4f);
    float x = (prv_cos(th) * r * 44 / squash + wobble) * s;
    float y = (prv_sin(th) * r * 30 * squash + wobble * .6f - prv_cos(th) * 2.5f) * s;
    rim[i] = prv_at(&f, x + prv_cos(th) * RIM, y + prv_sin(th) * RIM);
    x -= prv_cos(th) * RIM;
    y -= prv_sin(th) * RIM;
    body[i] = prv_at(&f, x, y);
    float u = (x / s - 4) / 52;
    if (y > (34 * squash - 20 + 14 * u * u) * s) {
      shade[edge] = body[i];
      edge_x[edge++] = x;
    }
  }
  int n = edge;
  for (int i = edge - 1; i >= 0; i--) {
    float u = (edge_x[i] / s - 4) / 52;
    shade[n++] = prv_at(&f, edge_x[i], (34 * squash - 20 + 14 * u * u) * s);
  }

  // The outline is a larger shape underneath: a wide line takes five times as long to draw.
  GPath path = { .num_points = STONE_POINTS, .points = rim };
  graphics_context_set_fill_color(ctx, g_theme.fg);
  gpath_draw_filled(ctx, &path);
  path.points = body;
#ifdef PBL_COLOR
  GColor fill = sunk ? GColorLightGray : g_theme.accent, low = sunk ? GColorDarkGray : g_theme.accent_dark;
#else
  GColor fill = GColorWhite, low = GColorLightGray;
#endif
  graphics_context_set_fill_color(ctx, fill);
  gpath_draw_filled(ctx, &path);
  if (n > 5) {
    GPath lower = { .num_points = n, .points = shade };
    graphics_context_set_fill_color(ctx, low);
    gpath_draw_filled(ctx, &lower);
  }
  if (s > .3f) {
    GPoint shine[6];
    for (int i = 0; i < 6; i++) {
      float th = TAU * (.56f + .03f * i);
      shine[i] = prv_at(&f, prv_cos(th) * 32 * s, (prv_sin(th) * 19 * squash - 1) * s);
    }
    GPath light = { .num_points = 6, .points = shine };
    prv_stroke(ctx, PBL_IF_COLOR_ELSE(GColorWhite, GColorBlack), PBL_IF_COLOR_ELSE(4 * s, 1));
    gpath_draw_outline_open(ctx, &light);
  }
  if (s_state == ORB_ACTING && p > .4f) prv_icon(ctx, f.x, f.y - s);
  if (sunk) {
    // Water hides what is under the surface.
    int top = prv_round(water - 4 * o.k), wide = prv_round(62 * o.k);
    graphics_context_set_fill_color(ctx, g_theme.bg);
    graphics_fill_rect(ctx, GRect(prv_round(o.x) - wide, top, 2 * wide, prv_round(40 * o.k)), 0, GCornerNone);
    prv_ripples(ctx, o, water);
  }
}

// ------------------------------------------------------------ state and time

void orb_draw(GContext *ctx) {
  Place o = prv_place();
  float p = prv_progress();
  graphics_context_set_antialiased(ctx, true);
  if (g_settings.orb == ORB_BARS) prv_draw_bars(ctx, o, p);
  else if (g_settings.orb == ORB_SPHERE) prv_draw_sphere(ctx, o, p);
  else prv_draw_stone(ctx, o, p);
  graphics_context_set_stroke_width(ctx, 1);
}

static int prv_frame_ms(void) {
  return s_state == ORB_LISTENING ? LISTEN_MS : FRAME_MS;
}

static void prv_frame(void *context) {
  s_timer = NULL;
  // A window of the system may have come up over ours, which nobody reports.
  if (s_layer && layer_get_window(s_layer) != window_stack_get_top_window()) s_layer = NULL;
  if (!s_layer) return;
  s_t += prv_frame_ms() / 1000.0f;
  layer_mark_dirty(s_layer);
  bool still = s_state == ORB_IDLE || s_state == ORB_ANSWERING || s_state == ORB_ERROR;
  if (still && s_t - s_since > IDLE_S) return;
  s_timer = app_timer_register(prv_frame_ms(), prv_frame, NULL);
}

static void prv_run(void) {
  if (s_layer && !s_timer) s_timer = app_timer_register(prv_frame_ms(), prv_frame, NULL);
}

void orb_set(OrbState state, GPoint center, int percent) {
  Place to = { center.x, center.y, percent / 100.0f };
  if (state == s_state && to.x == s_to.x && to.y == s_to.y && to.k == s_to.k) return;
  s_from = prv_place();
  s_from_state = s_state;
  s_state = state;
  s_to = to;
  s_since = s_t;
  prv_run();
}

void orb_place(OrbState state, GPoint center, int percent) {
  s_from_state = s_state = state;
  s_from = s_to = (Place){ center.x, center.y, percent / 100.0f };
  s_since = s_t;
  prv_run();
}

void orb_set_icon(GDrawCommandImage *icon) {
  s_icon = icon;
}

bool orb_animate(Layer *layer) {
  if (layer == s_layer) return false;
  s_layer = layer;
  s_since = s_t - TRANSITION_S;
  prv_run();
  return true;
}
