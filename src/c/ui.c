// The one main screen: home, listening, thinking, acting, confirming, answer and error.
#include "ui.h"
#include "app.h"
#include "clock.h"
#include "orb.h"
#include "strings.h"

#define PERSIST_ANSWER 20  // and the text in the keys after it
#define TEXT_CHUNK 250
#define TEXT_CHUNKS 4
#define ANSWER_KEEP_S 600
#define SOON_S 900
#define CONFIRM_GUARD_MS 500  // a press in this time was meant for what the question covered

typedef enum { VIEW_HOME, VIEW_LISTEN, VIEW_THINK, VIEW_ACT, VIEW_CONFIRM, VIEW_ANSWER, VIEW_ERROR } View;

typedef struct {
  int32_t at;
  Card card;
} Answer;

typedef enum { HOME_CLOCK, HOME_ANSWER, HOME_WATCH_ALARM } HomeKind;
typedef struct {
  HomeKind kind;
  time_t when;
  ClockItem item;  // a copy, because the list can change behind the cards
} HomeCard;

static Window *s_window;
static Layer *s_canvas;
static DictationSession *s_dictation;
static View s_view;
static bool s_leave_on_back;  // opened by holding a button: Back on the answer leaves the app

static char s_question[512];
static char s_status[41], s_detail[41];
static Answer s_answer;
static char s_text[TEXT_CHUNK * TEXT_CHUNKS + 1];
static MsgIcon s_icon;
static ErrorKind s_error;
static char s_error_text[101];

static HomeCard s_cards[CLOCK_MAX + 2];
static int s_card_count;
static int s_card = -1;  // the card Select opens, or -1 for the stone, where it talks
static int s_scroll, s_scroll_max;
static GDrawCommandImage *s_icons[ICON_COUNT];
static GDrawCommandImage *s_pictures[2][10];  // of the weather, large and small

static ActionBarLayer *s_bar;  // only while it asks for a yes
static GBitmap *s_check, *s_cross;
static int s_confirm_id;
static uint32_t s_confirm_ms;
static char s_confirm[41], s_confirm_detail[161];
static View s_under;  // what the phone's question covers

// ------------------------------------------------------------ layout

typedef struct {
  GRect bounds;
  bool big;     // emery and gabbro
  int inset;    // text margin
  int top;      // below the status line
  GFont small, small_bold, body, body_bold, title;
} Layout;

static Layout prv_layout(void) {
  GRect bounds = layer_get_bounds(s_canvas);
  bool big = bounds.size.h >= 200;
  return (Layout){
    .bounds = bounds,
    .big = big,
    .inset = PBL_IF_ROUND_ELSE(28, big ? 10 : 6),
    .top = PBL_IF_ROUND_ELSE(30, big ? 22 : 16),
    .small = fonts_get_system_font(big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14),
    .small_bold = fonts_get_system_font(big ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD),
    .body = fonts_get_system_font(big ? FONT_KEY_GOTHIC_24 : FONT_KEY_GOTHIC_18),
    .body_bold = fonts_get_system_font(big ? FONT_KEY_GOTHIC_24_BOLD : FONT_KEY_GOTHIC_18_BOLD),
    .title = fonts_get_system_font(big ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_24_BOLD),
  };
}

static bool prv_hero_home(void) {
  return s_card_count == 0;
}

// Where the orb belongs in the current view.
static void prv_move_orb(bool jump) {
  GSize size = layer_get_bounds(s_canvas).size;
  int cx = size.w / 2, y, k;
  bool big = size.h >= 200;
  OrbState state;
  switch (s_view) {
    // Seen only while the system's voice window comes and goes.
    case VIEW_LISTEN: state = ORB_IDLE; y = size.h * 42 / 100; k = big ? 100 : 75; break;
    case VIEW_THINK: state = ORB_THINKING; y = size.h * 64 / 100; k = big ? 100 : 75; break;
    case VIEW_ACT: state = ORB_ACTING; y = size.h * 41 / 100; k = big ? 100 : 75; break;
    case VIEW_CONFIRM:
      state = ORB_LISTENING;
      cx = PBL_IF_ROUND_ELSE(24, 0) + (size.w - ACTION_BAR_WIDTH - PBL_IF_ROUND_ELSE(24, 0)) / 2;
      y = size.h * PBL_IF_ROUND_ELSE(27, 25) / 100;
      k = big ? 60 : 42;
      break;
    case VIEW_ANSWER: state = s_answer.card.more ? ORB_THINKING : ORB_ANSWERING; y = size.h - (big ? 24 : 17); k = big ? 55 : 40; break;
    case VIEW_ERROR: state = ORB_ERROR; y = size.h * 34 / 100; k = big ? 100 : 70; break;
    default:
      state = ORB_IDLE;
      y = prv_hero_home() ? size.h * 42 / 100 : size.h - PBL_IF_ROUND_ELSE(50, big ? 38 : 25);
      if (s_card >= 0) y = size.h + 50;  // out of sight
      k = prv_hero_home() ? (big ? 100 : 75) : (big ? 62 : 42);
      break;
  }
  if (jump) orb_place(state, GPoint(cx, y), k);
  else orb_set(state, GPoint(cx, y), k);
}

// ------------------------------------------------------------ home stack

static void prv_push_card(HomeKind kind, time_t when, const ClockItem *item) {
  HomeCard *card = &s_cards[s_card_count++];
  memset(card, 0, sizeof(*card));
  card->kind = kind;
  card->when = when;
  if (item) card->item = *item;
}

static void prv_collect_cards(void) {
  time_t now = time(NULL), soon = now + SOON_S, alarm = 0;
  // Before the first setup it would cover the line that says what to do.
  if (!g_settings.ready || !alarm_service_peek_next(&alarm) || alarm >= now + 86400) alarm = 0;
  HomeKind kind = s_cards[s_card < 0 ? 0 : s_card].kind;
  int id = s_cards[s_card < 0 ? 0 : s_card].item.id;
  s_card_count = 0;
  // Running timers and what is due soon, then the last answer, then the rest; each part by time.
  for (int later = 0; later < 2; later++) {
    for (int i = 0; i <= clock_count(); i++) {
      const ClockItem *item = i < clock_count() ? clock_get(i) : NULL;
      if (item && (item->kind != CLOCK_TIMER && item->when >= soon) != later) continue;
      if (alarm && (later || alarm < soon) && (!item || alarm < item->when)) {
        prv_push_card(HOME_WATCH_ALARM, alarm, NULL);
        alarm = 0;
      }
      if (item) prv_push_card(HOME_CLOCK, item->when, item);
    }
    if (!later && s_answer.at > now - ANSWER_KEEP_S && !s_answer.card.set_clock) prv_push_card(HOME_ANSWER, 0, NULL);
  }
  if (s_card < 0) return;
  // The selection stays with its card. Without it the stone comes back.
  s_card = s_card_count - 1;
  while (s_card >= 0 && (s_cards[s_card].kind != kind || s_cards[s_card].item.id != id)) s_card--;
}

static void prv_countdown(time_t when, char *buf, size_t size) {
  int left = when - time(NULL);
  if (left < 0) left = 0;
  if (left >= 3600) snprintf(buf, size, "%d:%02d:%02d", left / 3600, left / 60 % 60, left % 60);
  else snprintf(buf, size, "%d:%02d", left / 60, left % 60);
}

static void prv_clock_time(time_t when, char *buf, size_t size) {
  strftime(buf, size, clock_is_24h_style() ? "%H:%M" : "%I:%M", localtime(&when));
  if (buf[0] == '0') memmove(buf, buf + 1, strlen(buf));
}

// "in 48 min", "tomorrow", "Fri 2.1.", and with a 12-hour clock "PM, tomorrow"
static void prv_when_text(time_t when, char *buf, size_t size) {
  time_t now = time(NULL);
  int left = when - now;
  if (left < 0) left = 0;
  if (left < 3600) {
    snprintf(buf, size, S_IN_MIN, (left + 59) / 60);
    return;
  }
  struct tm at = *localtime(&when), today = *localtime(&now);
  // About noon, because a day can have 23 or 25 hours.
  time_t next = now + (36 - today.tm_hour) * 3600;
  struct tm tomorrow = *localtime(&next);
  bool is_today = at.tm_yday == today.tm_yday && at.tm_year == today.tm_year;
  if (is_today && left < 6 * 3600) {
    snprintf(buf, size, S_IN_H, left / 3600, left / 60 % 60);
    return;
  }
  // The large digits have no letters.
  size_t half = clock_is_24h_style() ? 0 : strftime(buf, size, "%p, ", &at);
  buf += half;
  size -= half;
  if (is_today) {
    snprintf(buf, size, "%s", S_TODAY);
  } else if (at.tm_yday == tomorrow.tm_yday && at.tm_year == tomorrow.tm_year) {
    snprintf(buf, size, "%s", S_TOMORROW);
  } else {
    snprintf(buf, size, "%s %d.%d.", day_name(at.tm_wday), at.tm_mday, at.tm_mon + 1);
  }
}

// Rows as plain lines: without the number of the picture, and a space for each other tab.
static void prv_flatten(char *text, bool forecast) {
  char *to = text;
  for (const char *from = text; *from; from++) {
    if (*from != '\t') {
      *to++ = *from;
      continue;
    }
    if (forecast && from[1] && from[2] == '\t') from += 2;
    if (to > text && to[-1] != '\n') *to++ = ' ';
  }
  *to = '\0';
}

static const char *prv_name(const ClockItem *item) {
  return item->label[0] ? item->label : item->kind == CLOCK_TIMER ? S_TIMER : item->kind == CLOCK_ALARM ? S_ALARM : S_REMINDER;
}

static void prv_card_texts(const HomeCard *card, char *title, size_t title_size, char *value, size_t value_size, char *sub, size_t sub_size) {
  sub[0] = value[0] = '\0';
  switch (card->kind) {
    case HOME_CLOCK: {
      const ClockItem *item = &card->item;
      copy_text(title, prv_name(item), title_size);
      if (item->kind == CLOCK_TIMER) {
        prv_countdown(item->when, value, value_size);
        return;
      }
      break;
    }
    case HOME_WATCH_ALARM: copy_text(title, S_WATCH_ALARM, title_size); break;
    case HOME_ANSWER:
      copy_text(title, s_answer.card.caption[0] ? s_answer.card.caption : S_LAST_ANSWER, title_size);
      if (s_answer.card.card == CARD_VALUE) snprintf(value, value_size, "%s", s_answer.card.value);
      copy_text(sub, s_answer.card.card == CARD_VALUE ? s_answer.card.unit : s_text, sub_size);
      prv_flatten(sub, s_answer.card.card == CARD_FORECAST);
      return;
  }
  prv_clock_time(card->when, value, value_size);
  prv_when_text(card->when, sub, sub_size);
}

// ------------------------------------------------------------ drawing

static void prv_text(GContext *ctx, const char *text, GFont font, GRect box, GColor color, GTextAlignment align) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeTrailingEllipsis, align, NULL);
}

static GSize prv_measure(const char *text, GFont font, int width) {
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, width, 4000), GTextOverflowModeWordWrap, GTextAlignmentLeft);
}

// The number font only has digits and a few signs.
static GFont prv_number_font(const char *value, int width, bool big) {
  static const char *const LADDER[] = { FONT_KEY_LECO_42_NUMBERS, FONT_KEY_LECO_32_BOLD_NUMBERS, FONT_KEY_LECO_26_BOLD_NUMBERS_AM_PM,
                                       PBL_IF_COLOR_ELSE(FONT_KEY_GOTHIC_28_BOLD, FONT_KEY_GOTHIC_24_BOLD), FONT_KEY_GOTHIC_18_BOLD };
  static const char *const WORDS[] = { FONT_KEY_GOTHIC_28_BOLD, FONT_KEY_GOTHIC_24_BOLD, FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_14_BOLD };
  bool plain = strspn(value, "0123456789:/.,- ") == strlen(value);
  GFont font = NULL;
  for (int i = big ? 0 : 1; i < (plain ? 5 : 4); i++) {
    font = fonts_get_system_font(plain ? LADDER[i] : WORDS[i]);
    GSize size = graphics_text_layout_get_content_size(value, font, GRect(0, 0, 1000, 60), GTextOverflowModeFill, GTextAlignmentLeft);
    if (size.w <= width) break;
  }
  return font;
}

static void prv_status_line(GContext *ctx, const Layout *l) {
  char now[8];
  prv_clock_time(time(NULL), now, sizeof(now));
  graphics_context_set_fill_color(ctx, g_theme.bg);
  graphics_fill_rect(ctx, GRect(0, 0, l->bounds.size.w, l->top), 0, GCornerNone);
  prv_text(ctx, now, l->small_bold, GRect(0, PBL_IF_ROUND_ELSE(6, l->big ? -2 : -1), l->bounds.size.w, 22), g_theme.fg, GTextAlignmentCenter);
}

static void prv_draw_big_card(GContext *ctx, const Layout *l, const HomeCard *card, GRect box) {
  // Static, like the points in orb.c: flint has 2 KB of stack.
  static char title[CLOCK_LABEL], value[24], sub[120];
  prv_card_texts(card, title, sizeof(title), value, sizeof(value), sub, sizeof(sub));
  GColor ink = PBL_IF_COLOR_ELSE(gcolor_legible_over(g_theme.accent), g_theme.bg);
  graphics_context_set_fill_color(ctx, g_theme.accent);
  graphics_fill_rect(ctx, box, 8, GCornersAll);
  GRect in = grect_inset(box, GEdgeInsets(0, PBL_IF_ROUND_ELSE(14, l->big ? 10 : 7)));
  prv_text(ctx, title, l->small_bold, GRect(in.origin.x, in.origin.y, in.size.w, 22), ink, GTextAlignmentLeft);
  int y = in.origin.y + (l->big ? 21 : 15);
  if (!value[0]) {
    prv_text(ctx, sub, l->body, GRect(in.origin.x, y - 3, in.size.w, box.origin.y + box.size.h - y - 1), ink, GTextAlignmentLeft);
    return;
  }
  GFont sub_font = l->big ? l->small_bold : l->small;
  int gap = l->big ? 8 : 5, beside = sub[0] ? prv_measure(sub, sub_font, 1000).w + gap : 0;
  if (beside > in.size.w * 2 / 3) beside = in.size.w * 2 / 3;
  GFont font = prv_number_font(value, in.size.w - beside, l->big);
  GSize size = graphics_text_layout_get_content_size(value, font, GRect(0, 0, in.size.w, 50), GTextOverflowModeFill, GTextAlignmentLeft);
  prv_text(ctx, value, font, GRect(in.origin.x, y, in.size.w, 50), ink, GTextAlignmentLeft);
  int x = in.origin.x + size.w + gap;
  if (sub[0]) {
    int lift = l->big ? 20 : 14;
    prv_text(ctx, sub, sub_font, GRect(x, y + size.h - lift, in.origin.x + in.size.w - x, 22), ink, GTextAlignmentLeft);
  }
}

static void prv_draw_small_card(GContext *ctx, const Layout *l, const HomeCard *card, GRect box) {
  static char title[CLOCK_LABEL], value[24], sub[120];
  prv_card_texts(card, title, sizeof(title), value, sizeof(value), sub, sizeof(sub));
  graphics_context_set_stroke_color(ctx, g_theme.muted);
  graphics_context_set_stroke_width(ctx, l->big ? 2 : 1);
  graphics_draw_round_rect(ctx, box, 8);
  GRect in = grect_inset(box, GEdgeInsets(0, PBL_IF_ROUND_ELSE(14, l->big ? 9 : 6)));
  int value_w = 0;
  if (value[0]) {
    value_w = graphics_text_layout_get_content_size(value, l->body_bold, in, GTextOverflowModeFill, GTextAlignmentRight).w + 6;
    prv_text(ctx, value, l->body_bold, GRect(in.origin.x, in.origin.y + (box.size.h - (l->big ? 34 : 26)) / 2, in.size.w, 30), g_theme.fg, GTextAlignmentRight);
  }
  int line = l->big ? 18 : 14, y = box.origin.y + (sub[0] ? (box.size.h - 2 * line) / 2 - 3 : (box.size.h - line) / 2 - 3);
  prv_text(ctx, title, l->small_bold, GRect(in.origin.x, y, in.size.w - value_w, line + 4), g_theme.fg, GTextAlignmentLeft);
  if (sub[0]) prv_text(ctx, sub, l->small, GRect(in.origin.x, y + line, in.size.w - value_w, line + 4), g_theme.muted, GTextAlignmentLeft);
}

// The large card, or the small one before (-1) or after it (1). A selected card is in the middle, beside
// the Select button, otherwise the first one is at the top and leaves the stone its place.
static GRect prv_card_box(const Layout *l, int place) {
  bool selected = s_card >= 0;
  int side = PBL_IF_ROUND_ELSE(selected ? (place ? 42 : 22) : (place ? 30 : 34), l->big ? 8 : 5);
  int top = PBL_IF_ROUND_ELSE(40, l->big ? 24 : 18), gap = l->big ? 7 : 5;
  int large = PBL_IF_ROUND_ELSE(78, l->big ? 74 : 56), small = PBL_IF_ROUND_ELSE(44, l->big ? 46 : 36);
  int y = top + (selected && place >= 0 ? small + gap : 0) + (place > 0 ? large + gap : 0);
  int aside = PBL_IF_ROUND_ELSE(0, selected && !place ? (l->big ? 4 : 3) : 0);  // makes room for the mark
  return GRect(side - aside, y, l->bounds.size.w - 2 * side, place ? small : large);
}

static void prv_draw_home(GContext *ctx, const Layout *l) {
  if (prv_hero_home()) {
    int y = l->bounds.size.h * 70 / 100;
    prv_text(ctx, g_settings.ready ? S_ASK : S_SETUP, l->body_bold, GRect(l->inset, y, l->bounds.size.w - 2 * l->inset, l->bounds.size.h - y),
             g_theme.fg, GTextAlignmentCenter);
    return;
  }
  int large = s_card < 0 ? 0 : s_card;
  prv_draw_big_card(ctx, l, &s_cards[large], prv_card_box(l, 0));
  if (large > 0) prv_draw_small_card(ctx, l, &s_cards[large - 1], prv_card_box(l, -1));
  if (large + 1 < s_card_count) prv_draw_small_card(ctx, l, &s_cards[large + 1], prv_card_box(l, 1));
  if (s_card >= 0) {
    // The mark with which the system says, as in notifications, that Select has something to offer.
    // shortcut: also on the right when the watch is set to left-handed, until the SDK tells apps about it
    graphics_context_set_fill_color(ctx, g_theme.fg);
    graphics_fill_circle(ctx, GPoint(l->bounds.size.w + (l->big ? 4 : 8), l->bounds.size.h / 2), PBL_IF_ROUND_ELSE(12, 13));
  }
}

static void prv_draw_question(GContext *ctx, const Layout *l) {
  // The round screen is narrower at the first line.
  int inset = PBL_IF_ROUND_ELSE(44, l->inset);
  int width = l->bounds.size.w - 2 * inset, space = l->bounds.size.h * (PBL_IF_ROUND_ELSE(42, 40)) / 100 - l->top;
  GFont font = prv_measure(s_question, l->body_bold, width).h <= space ? l->body_bold : l->small_bold;
  prv_text(ctx, s_question, font, GRect(inset, l->top - 2, width, space + 4), g_theme.fg, GTextAlignmentCenter);
}

static void prv_draw_labels(GContext *ctx, const Layout *l, const char *title, const char *detail, int y) {
  int width = l->bounds.size.w - 2 * l->inset;
  int h = prv_measure(title, l->body_bold, width).h;
  if (h > (l->big ? 56 : 40)) h = l->big ? 56 : 40;
  prv_text(ctx, title, l->body_bold, GRect(l->inset, y, width, h + 6), g_theme.fg, GTextAlignmentCenter);
  y += h + (l->big ? 4 : 2);
  prv_text(ctx, detail, l->small, GRect(l->inset, y, width, l->bounds.size.h - y - PBL_IF_ROUND_ELSE(12, 0)), g_theme.muted, GTextAlignmentCenter);
}

static const char *prv_error_title(void) {
  switch (s_error) {
    case ERR_NO_PHONE: return S_E_NO_PHONE;
    case ERR_NO_KEY: return S_E_NO_KEY;
    case ERR_INTERNET: return S_E_INTERNET;
    case ERR_KEY: return S_E_KEY;
    case ERR_CREDIT: return S_E_CREDIT;
    case ERR_SLOW: return S_E_SLOW;
    case ERR_REFUSED: return S_E_REFUSED;
    case ERR_ALLOW: return S_E_ALLOW;
    case ERR_DICTATION: return S_E_DICTATION;
    case ERR_VOICE: return S_E_VOICE;
    default: return S_E_PROVIDER;
  }
}

static const char *prv_error_detail(void) {
  switch (s_error) {
    case ERR_NO_PHONE: return S_E_NO_PHONE_HINT;
    case ERR_NO_KEY: return S_E_NO_KEY_HINT;
    case ERR_KEY: return S_E_KEY_HINT;
    case ERR_CREDIT: return S_E_CREDIT_HINT;
    case ERR_REFUSED: return "";
    case ERR_ALLOW: return S_E_ALLOW_HINT;
    case ERR_DICTATION: return S_E_DICTATION_HINT;
    case ERR_VOICE: return S_E_VOICE_HINT;
    case ERR_PROVIDER: return s_error_text[0] ? s_error_text : S_E_RETRY;
    default: return S_E_RETRY;
  }
}

static void prv_draw_confirm(GContext *ctx, const Layout *l) {
  // The round screen is narrower at the last line.
  int x = PBL_IF_ROUND_ELSE(34, l->inset), y = l->bounds.size.h * PBL_IF_ROUND_ELSE(43, 42) / 100;
  int width = l->bounds.size.w - ACTION_BAR_WIDTH - x - PBL_IF_ROUND_ELSE(14, 4), bottom = l->bounds.size.h - PBL_IF_ROUND_ELSE(36, 0);
  GFont font = prv_measure(s_confirm, l->title, width).h < (l->big ? 40 : 34) ? l->title : l->body_bold;
  int h = prv_measure(s_confirm, font, width).h;
  if (h > (l->big ? 56 : 40)) h = l->big ? 56 : 40;
  prv_text(ctx, s_confirm, font, GRect(x, y, width, h + 8), g_theme.fg, GTextAlignmentCenter);
  y += h + (l->big ? 6 : 3);
  font = prv_measure(s_confirm_detail, l->body, width).h <= bottom - y ? l->body : l->small;
  prv_text(ctx, s_confirm_detail, font, GRect(x, y, width, bottom - y), g_theme.fg, GTextAlignmentCenter);
}

#ifdef PBL_COLOR
#define PICTURE_FILL g_theme.accent
#else
#define PICTURE_FILL g_theme.bg
#endif

static bool prv_colour_command(GDrawCommand *command, uint32_t index, void *context) {
  if (gdraw_command_get_stroke_color(command).a) gdraw_command_set_stroke_color(command, g_theme.fg);
  if (gdraw_command_get_fill_color(command).a) gdraw_command_set_fill_color(command, PICTURE_FILL);
  return true;
}

// A picture of the weather, or NULL.
static GDrawCommandImage *prv_picture(int weather, bool small) {
#define PICTURES(size) { 0, RESOURCE_ID_WEATHER##size##_SUN, RESOURCE_ID_WEATHER##size##_PARTLY_CLOUDY, \
    RESOURCE_ID_WEATHER##size##_CLOUDY, RESOURCE_ID_WEATHER##size##_LIGHT_RAIN, RESOURCE_ID_WEATHER##size##_HEAVY_RAIN, \
    RESOURCE_ID_WEATHER##size##_LIGHT_SNOW, RESOURCE_ID_WEATHER##size##_HEAVY_SNOW, RESOURCE_ID_WEATHER##size##_RAIN_AND_SNOW, \
    RESOURCE_ID_WEATHER##size##_UNKNOWN }
#ifdef PBL_COLOR
  static const uint32_t RESOURCES[2][10] = { PICTURES(), PICTURES(_SMALL) };
#else  // all are small already
  static const uint32_t RESOURCES[2][10] = { PICTURES(), PICTURES() };
#endif
  if (weather <= 0 || weather >= (int)ARRAY_LENGTH(RESOURCES[0])) return NULL;
  GDrawCommandImage **picture = &s_pictures[small][weather];
  if (!*picture) *picture = gdraw_command_image_create_with_resource(RESOURCES[small][weather]);
  // Each time, because the theme can change.
  if (*picture) gdraw_command_list_iterate(gdraw_command_image_get_command_list(*picture), prv_colour_command, NULL);
  return *picture;
}

// The lines "left<TAB>name" or "left<TAB>name<TAB>value" at the start of the text. Returns what follows them.
static const char *prv_draw_rows(GContext *ctx, const Layout *l, int *y, int width) {
  char *row = s_text, *end, *name;
  int column = 0;
  for (int draw = 0; draw < 2; draw++) {
    for (row = s_text; (end = strchr(row, '\n')) && (name = strchr(row, '\t')) && name < end; row = end + 1) {
      *name = *end = '\0';
      char *value = strchr(name + 1, '\t');
      if (value) *value = '\0';
      if (!draw) {
        int w = prv_measure(row, l->small_bold, 1000).w;
        if (w > width * 3 / 5) w = width * 3 / 5;
        if (w > column) column = w;
      } else {
        int x = l->inset + (column ? column + (l->big ? 8 : 5) : 0), room = l->inset + width - x, line = l->big ? 18 : 14;
        if (row[0]) prv_text(ctx, row, l->small_bold, GRect(l->inset, *y, column + 2, line + 4), g_theme.fg, GTextAlignmentLeft);
        if (value) {
          // As wide as the name leaves it, but at least half.
          int gap = l->big ? 8 : 5, w = prv_measure(value + 1, l->small_bold, 1000).w;
          int most = room - gap - prv_measure(name + 1, l->small, 1000).w;
          if (most < room / 2) most = room / 2;
          if (w > most) w = most;
          prv_text(ctx, value + 1, l->small_bold, GRect(x + room - w - 2, *y, w + 2, line + 4), g_theme.fg, GTextAlignmentRight);
          room -= w + gap;
        }
        int lines = (prv_measure(name + 1, l->small, room).h + line / 2) / line;
        // Only the steps of the model may be long.
        if (lines > 2 && (column || value)) lines = 2;
        int h = lines > 1 ? lines * line : line;
        prv_text(ctx, name + 1, l->small, GRect(x, *y, room, h + 4), g_theme.fg, GTextAlignmentLeft);
        *y += h + (l->big ? 5 : 3);
      }
      *name = '\t';
      *end = '\n';
      if (value) *value = '\t';
    }
  }
  return row;
}

// The lines "day<TAB>picture<TAB>high/low" at the start of the text, side by side when there is
// room: up to three with large pictures, five with small ones. The low is left out for hours.
// Returns what follows them.
static const char *prv_draw_forecast(GContext *ctx, const Layout *l, int *y, int width) {
  int count = 0, line = l->big ? 18 : 14;
  const char *row = s_text, *end;
  for (; (end = strchr(row, '\n')) && memchr(row, '\t', end - row); row = end + 1) count++;
  const char *rest = row;
  bool columns = count <= 5, small = count > 3, roomy = l->big && !small;
  int cell = columns && count ? width / count : 0, height = 0;
  row = s_text;
  for (int i = 0; i < count; i++, row = strchr(row, '\n') + 1) {
    static char name[24], high[8], low[8];
    const char *tab = strchr(row, '\t'), *degrees = strchr(tab + 1, '\t');
    if (!degrees || degrees > strchr(row, '\n')) continue;
    size_t length = strcspn(row, "\t"), high_length = strcspn(degrees + 1, "/\n");
    snprintf(name, sizeof(name), "%.*s", (int)length, row);
    snprintf(high, sizeof(high), "%.*s", (int)high_length, degrees + 1);
    const char *slash = degrees + 1 + high_length;
    snprintf(low, sizeof(low), "%.*s", *slash == '/' ? (int)strcspn(slash + 1, "\n") : 0, slash + 1);
    GDrawCommandImage *picture = prv_picture(atoi(tab + 1), small);
    GSize pic = picture ? gdraw_command_image_get_bounds_size(picture) : GSizeZero;
    if (columns) {
      int x = l->inset + i * cell, at = *y;
      prv_text(ctx, name, l->small_bold, GRect(x - 4, at, cell + 8, line + 4), g_theme.fg, GTextAlignmentCenter);
      // The large pictures bring a margin of their own.
      at += line + (roomy ? 3 : 5);
      if (picture) gdraw_command_image_draw(ctx, picture, GPoint(x + (cell - pic.w) / 2, at));
      at += pic.h - (roomy ? 4 : 0);
      prv_text(ctx, high, small ? l->small_bold : l->body_bold, GRect(x, at, cell, 30), g_theme.fg, GTextAlignmentCenter);
      at += roomy ? 23 : small ? line + 1 : 19;
      if (low[0]) {
        prv_text(ctx, low, l->small, GRect(x, at, cell, line + 4), g_theme.muted, GTextAlignmentCenter);
        at += line;
      }
      if (at - *y > height) height = at - *y;
    } else {
      int tall = l->big ? 31 : 28, side = l->big ? 42 : 30, right = l->inset + width;
      prv_text(ctx, name, l->small_bold, GRect(l->inset, *y + (tall - line) / 2 - 3, width / 2, line + 4), g_theme.fg, GTextAlignmentLeft);
      if (picture) gdraw_command_image_draw(ctx, picture, GPoint(l->inset + (width - pic.w) * 2 / 5, *y + (tall - pic.h) / 2));
      if (low[0]) {
        prv_text(ctx, low, l->small, GRect(right - side, *y + (tall - line) / 2 - 3, side, line + 4), g_theme.muted, GTextAlignmentRight);
        right -= side;
      }
      prv_text(ctx, high, l->body_bold, GRect(right - 60, *y + (l->big ? -1 : 1), 60, 30), g_theme.fg, GTextAlignmentRight);
      *y += tall;
    }
  }
  *y += height + (l->big ? 3 : 4);
  return rest;
}

static void prv_draw_answer(GContext *ctx, const Layout *l) {
  int width = l->bounds.size.w - 2 * l->inset, foot = PBL_IF_ROUND_ELSE(46, l->big ? 40 : 28);
  int visible = l->bounds.size.h - l->top - foot, y = l->top - s_scroll;
  const Card *card = &s_answer.card;
  GTextAlignment align = PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft);
  int start = y;
  // The top of a round screen is too narrow for a full line.
  if (card->card == CARD_NONE) y += PBL_IF_ROUND_ELSE(18, 0);
  const char *text = s_text;
  if (card->card == CARD_LIST || card->card == CARD_FORECAST) {
    prv_text(ctx, card->caption, l->body_bold, GRect(l->inset, y - 2, width, l->big ? 28 : 22), g_theme.fg, align);
    y += l->big ? 30 : 22;
    text = (card->card == CARD_LIST ? prv_draw_rows : prv_draw_forecast)(ctx, l, &y, width);
  } else if (card->card != CARD_NONE) {
    char value[24];
    if (card->card == CARD_COUNTDOWN) prv_countdown(card->when, value, sizeof(value));
    else snprintf(value, sizeof(value), "%s", card->value);
    int line = l->big ? 24 : 18;
    GDrawCommandImage *picture = card->card == CARD_VALUE ? prv_picture(card->picture, false) : NULL;
    GSize pic = picture ? gdraw_command_image_get_bounds_size(picture) : GSizeZero;
    int beside = pic.w ? pic.w + 6 : 0, caption_w = width - PBL_IF_ROUND_ELSE(0, beside);
    if (card->caption[0]) {
      prv_text(ctx, card->caption, l->body, GRect(l->inset, y - 2, caption_w, line + 4), g_theme.muted, align);
      y += line + (l->big ? 4 : 2);
    }
    GSize unit = { 0, 0 };
    GFont unit_font = l->title;
    if (card->unit[0]) unit = graphics_text_layout_get_content_size(card->unit, unit_font, GRect(0, 0, 1000, 40), GTextOverflowModeFill, GTextAlignmentLeft);
    // A long one in large type would leave no room for a large number.
    if (unit.w > (width - beside) / 2) {
      unit_font = l->small_bold;
      unit = graphics_text_layout_get_content_size(card->unit, unit_font, GRect(0, 0, 1000, 40), GTextOverflowModeFill, GTextAlignmentLeft);
    }
    int gap = unit.w ? 7 : 0;
    GFont font = prv_number_font(value, width - beside - unit.w - gap, l->big);
    GSize size = graphics_text_layout_get_content_size(value, font, GRect(0, 0, width, 60), GTextOverflowModeFill, GTextAlignmentLeft);
    int left = width - beside - size.w - gap;
    // It must not look larger than the number either.
    if (unit.w > left || size.h + 5 < unit.h) {
      unit_font = l->small_bold;
      unit = graphics_text_layout_get_content_size(card->unit, unit_font, GRect(0, 0, 1000, 40), GTextOverflowModeFill, GTextAlignmentLeft);
      if (unit.w > left) unit.w = left > 0 ? left : 0;
    }
    int x = l->inset + PBL_IF_ROUND_ELSE((width - beside - size.w - gap - unit.w) / 2 + beside, 0);
    if (picture) {
      GPoint at = PBL_IF_ROUND_ELSE(GPoint(x - beside, y + (size.h + 6 - pic.h) / 2),
                                    GPoint(l->inset + width - pic.w, start + (y + size.h + 6 - start - pic.h) / 2));
      gdraw_command_image_draw(ctx, picture, at);
    }
    prv_text(ctx, value, font, GRect(x, y, size.w + 4, size.h + 8), g_theme.fg, GTextAlignmentLeft);
    // Sits the unit on the number's baseline.
    if (unit.w) prv_text(ctx, card->unit, unit_font, GRect(x + size.w + gap, y + size.h - unit.h + (l->big ? 1 : 0), unit.w + 4, unit.h + 8), g_theme.fg, GTextAlignmentLeft);
    y += size.h + (l->big ? 11 : 7);
    graphics_context_set_fill_color(ctx, g_theme.accent);
    int rule = PBL_IF_ROUND_ELSE(width / 3, width);
    graphics_fill_rect(ctx, GRect(l->inset + (width - rule) / 2, y, rule, l->big ? 3 : 2), 0, GCornerNone);
    y += l->big ? 5 : 3;
  }
  GFont font = l->title;
  if (card->card != CARD_NONE || prv_measure(text, font, width).h > visible) font = l->body;
  int h = prv_measure(text, font, width).h;
  prv_text(ctx, text, font, GRect(l->inset, y, width, h + 10), g_theme.fg, align);
  y += h + 4;  // the measured height ends at the baseline
  s_scroll_max = y - start - visible;
  if (s_scroll_max < 0) s_scroll_max = 0;
  graphics_context_set_fill_color(ctx, g_theme.bg);
  graphics_fill_rect(ctx, GRect(0, l->bounds.size.h - foot, l->bounds.size.w, foot), 0, GCornerNone);
}

static void prv_draw(Layer *layer, GContext *ctx) {
  static Layout l;
  l = prv_layout();
  int h = l.bounds.size.h;
  switch (s_view) {
    case VIEW_HOME: prv_draw_home(ctx, &l); break;
    case VIEW_THINK: prv_draw_question(ctx, &l); break;
    case VIEW_ACT: prv_draw_labels(ctx, &l, s_status, s_detail, h * 72 / 100); break;
    case VIEW_CONFIRM: prv_draw_confirm(ctx, &l); break;
    case VIEW_ANSWER: prv_draw_answer(ctx, &l); break;
    default: break;
  }
  orb_draw(ctx);
  // The sinking stone's water line would cut into text drawn before it.
  if (s_view == VIEW_ERROR) prv_draw_labels(ctx, &l, prv_error_title(), prv_error_detail(), h * 57 / 100);
  prv_status_line(ctx, &l);
}

// ------------------------------------------------------------ views

static void prv_tick(struct tm *now, TimeUnits changed) {
  if (s_view == VIEW_HOME) {
    prv_collect_cards();
    prv_move_orb(false);
  }
  layer_mark_dirty(s_canvas);
}

static void prv_clicks(void *context);
static void prv_confirm_clicks(void *context);

static uint32_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return (uint32_t)s * 1000 + ms;
}

static void prv_show_bar(bool show) {
  if (show == (s_bar != NULL)) return;
  if (show) {
    s_check = gbitmap_create_with_resource(RESOURCE_ID_BAR_CHECK);
    s_cross = gbitmap_create_with_resource(RESOURCE_ID_BAR_DISMISS);
    s_bar = action_bar_layer_create();
    action_bar_layer_set_background_color(s_bar, GColorBlack);
    action_bar_layer_set_icon(s_bar, BUTTON_ID_UP, s_check);
    action_bar_layer_set_icon(s_bar, BUTTON_ID_DOWN, s_cross);
    action_bar_layer_set_click_config_provider(s_bar, prv_confirm_clicks);
    action_bar_layer_add_to_window(s_bar, s_window);
    return;
  }
  action_bar_layer_remove_from_window(s_bar);
  action_bar_layer_destroy(s_bar);
  s_bar = NULL;
  gbitmap_destroy(s_check);
  gbitmap_destroy(s_cross);
  window_set_click_config_provider(s_window, prv_clicks);
}

// A countdown that has run out has nothing left to show, so it counts as home.
static bool prv_run_out(View view) {
  return view == VIEW_ANSWER && s_answer.card.card == CARD_COUNTDOWN && s_answer.card.when <= time(NULL);
}

static void prv_show(View view) {
  if (prv_run_out(view)) view = VIEW_HOME;
  if (s_view != VIEW_HOME) s_card = -1;
  s_view = view;
  // The ring window shares the orb and the tick with this one, which catches up when it appears again.
  if (window_stack_get_top_window() != s_window) return;
  prv_show_bar(view == VIEW_CONFIRM);
  if (view == VIEW_CONFIRM) s_confirm_ms = prv_now_ms();
  ui_set_icon(s_icon);
  if (view == VIEW_HOME) prv_collect_cards();
  bool seconds = view == VIEW_ANSWER && s_answer.card.card == CARD_COUNTDOWN;
  for (int i = 0; view == VIEW_HOME && i < s_card_count; i++) {
    seconds |= s_cards[i].kind == HOME_CLOCK && s_cards[i].item.kind == CLOCK_TIMER;
  }
  tick_timer_service_subscribe(seconds ? SECOND_UNIT : MINUTE_UNIT, prv_tick);
  prv_move_orb(false);
  layer_mark_dirty(s_canvas);
}

static void prv_show_error(ErrorKind kind, const char *text) {
  s_error = kind;
  copy_text(s_error_text, text, sizeof(s_error_text));
  vibes_double_pulse();
  prv_show(VIEW_ERROR);
}

void ui_set_icon(MsgIcon icon) {
  // Calculating and searching have no picture yet: the first is instant, the second runs at the provider.
  static const uint32_t RESOURCES[ICON_COUNT] = {
    0, RESOURCE_ID_ICON_MONEY, 0, RESOURCE_ID_ICON_CLOCK, 0, RESOURCE_ID_ICON_CALENDAR, RESOURCE_ID_ICON_WEATHER, RESOURCE_ID_ICON_HOME,
  };
  if (icon >= ICON_COUNT || !RESOURCES[icon]) icon = ICON_NONE;
  if (icon && !s_icons[icon]) s_icons[icon] = gdraw_command_image_create_with_resource(RESOURCES[icon]);
  orb_set_icon(s_icons[icon]);
}

// ------------------------------------------------------------ the last answer

static void prv_save_answer(void) {
  persist_write_data(PERSIST_ANSWER, &s_answer, sizeof(s_answer));
  for (int i = 0; i < TEXT_CHUNKS; i++) persist_write_data(PERSIST_ANSWER + 1 + i, s_text + i * TEXT_CHUNK, TEXT_CHUNK);
}

static void prv_load_answer(void) {
  if (persist_read_data(PERSIST_ANSWER, &s_answer, sizeof(s_answer)) != sizeof(s_answer)) memset(&s_answer, 0, sizeof(s_answer));
  for (int i = 0; i < TEXT_CHUNKS; i++) persist_read_data(PERSIST_ANSWER + 1 + i, s_text + i * TEXT_CHUNK, TEXT_CHUNK);
}

// ------------------------------------------------------------ talking

static void prv_ask(void) {
  s_status[0] = s_detail[0] = '\0';
  prv_show(VIEW_THINK);
  msg_ask(s_question);
}

static void prv_dictated(DictationSession *session, DictationSessionStatus status, char *text, void *context) {
  if (status == DictationSessionStatusSuccess && text && text[0]) {
    copy_text(s_question, text, sizeof(s_question));
    prv_ask();
    return;
  }
  s_question[0] = '\0';
  switch (status) {
    case DictationSessionStatusFailureTranscriptionRejected:
    case DictationSessionStatusFailureTranscriptionRejectedWithError:
      prv_show(VIEW_HOME);
      break;
    case DictationSessionStatusFailureConnectivityError:
      prv_show_error(connection_service_peek_pebble_app_connection() ? ERR_INTERNET : ERR_NO_PHONE, "");
      break;
    case DictationSessionStatusFailureDisabled:
      prv_show_error(ERR_VOICE, "");
      break;
    default:
      prv_show_error(ERR_DICTATION, "");
      break;
  }
}

void ui_listen(void) {
  msg_cancel();
  s_question[0] = '\0';
  prv_show(VIEW_LISTEN);
  // Still going means that the system dropped its result (see prv_focus), and it would never start again.
  if (s_dictation && dictation_session_stop(s_dictation) == DictationSessionStatusSuccess) {
    dictation_session_destroy(s_dictation);
    s_dictation = NULL;
  }
  // Fails without a phone, so it is made when needed and not at launch.
  if (!s_dictation) s_dictation = dictation_session_create(sizeof(s_question), prv_dictated, NULL);
  if (!s_dictation) {
    prv_show_error(ERR_NO_PHONE, "");
    return;
  }
  dictation_session_enable_confirmation(s_dictation, false);
  dictation_session_enable_error_dialogs(s_dictation, false);
  // Without a phone it only returns this and never calls back.
  DictationSessionStatus status = dictation_session_start(s_dictation);
  if (status != DictationSessionStatusSuccess) prv_dictated(s_dictation, status, NULL, NULL);
}

// The system drops a result that arrives just as a notification covers the app, and tells nobody.
static void prv_focus(bool in_focus) {
  if (in_focus && s_view == VIEW_LISTEN && window_stack_get_top_window() == s_window) prv_show_error(ERR_DICTATION, "");
}

// ------------------------------------------------------------ from the phone

static void prv_on_settings(void) {
  window_set_background_color(s_window, g_theme.bg);
  layer_mark_dirty(s_canvas);
  if (s_view == VIEW_HOME || (s_view == VIEW_ERROR && s_error == ERR_NO_KEY && g_settings.ready)) prv_show(VIEW_HOME);
}

// The phone waits half a minute for the answer and then goes on without it.
static void prv_end_confirm(void) {
  if (s_view == VIEW_CONFIRM) prv_show(s_under);
}

static void prv_on_confirm(int id, const char *question, const char *detail) {
  if (s_view != VIEW_CONFIRM) s_under = s_view == VIEW_ANSWER ? VIEW_ANSWER : VIEW_THINK;
  s_confirm_id = id;
  copy_text(s_confirm, question, sizeof(s_confirm));
  copy_text(s_confirm_detail, detail, sizeof(s_confirm_detail));
  vibes_short_pulse();
  light_enable_interaction();
  prv_show(VIEW_CONFIRM);
}

static void prv_on_status(bool acting, MsgIcon icon, const char *text, const char *detail) {
  prv_end_confirm();
  if (s_view != VIEW_THINK && s_view != VIEW_ACT) return;  // a card is already showing
  copy_text(s_status, text, sizeof(s_status));
  copy_text(s_detail, detail, sizeof(s_detail));
  s_icon = icon;
  prv_show(acting ? VIEW_ACT : VIEW_THINK);
}

static void prv_on_answer(const Card *card, const char *text) {
  prv_end_confirm();
  bool first = s_view != VIEW_ANSWER;
  // What was scrolled to stays only when the text goes on under the same card.
  if (first || card->card != s_answer.card.card || strcmp(card->caption, s_answer.card.caption) ||
      strncmp(text, s_text, strlen(s_text))) s_scroll = 0;
  s_answer.card = *card;
  // A timer that has rung by now would hide the text behind home.
  if (!card->more && text[0] && card->card == CARD_COUNTDOWN && card->when <= time(NULL)) s_answer.card.card = CARD_NONE;
  s_answer.at = time(NULL);
  memset(s_text, 0, sizeof(s_text));
  copy_text(s_text, text, sizeof(s_text));
  if (first) {
    vibes_short_pulse();
    light_enable_interaction();
  }
  prv_show(VIEW_ANSWER);
  if (!card->more) prv_save_answer();
}

static void prv_on_error(ErrorKind kind, const char *text) {
  prv_end_confirm();
  if (s_view != VIEW_ANSWER) {
    prv_show_error(kind, text);
    return;
  }
  // A card is up, so something was done already. An error screen would hide that and offer to repeat it.
  s_error = kind;
  copy_text(s_error_text, text, sizeof(s_error_text));
  size_t used = strlen(s_text);  // the rows of a list
  copy_text(s_text + used, prv_error_title(), sizeof(s_text) - used);
  s_answer.card.more = false;
  prv_show(VIEW_ANSWER);
  prv_save_answer();
}

MsgHandlers ui_handlers(void) {
  return (MsgHandlers){ prv_on_settings, prv_on_status, prv_on_answer, prv_on_error, prv_on_confirm };
}

// ------------------------------------------------------------ buttons and touch

static void prv_menu_done(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  int id = (int)(uintptr_t)action_menu_item_get_action_data(action);
  // It may have rung in the meantime.
  if (clock_remove(id, 0) == CLOCK_OK) vibes_short_pulse();
  prv_show(VIEW_HOME);
}

static void prv_menu_closed(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
}

static void prv_pick_card(int card) {
  s_card = card;
  prv_move_orb(false);
  layer_mark_dirty(s_canvas);
}

static void prv_open_card(void) {
  const HomeCard *card = &s_cards[s_card];
  if (card->kind == HOME_ANSWER) {
    s_scroll = 0;
    s_leave_on_back = false;
    s_answer.card.more = false;  // it was cancelled before the rest came
    prv_show(VIEW_ANSWER);
    return;
  }
  int kind = card->item.kind;
  const char *cancel = kind == CLOCK_TIMER ? S_CANCEL_TIMER : kind == CLOCK_ALARM ? S_CANCEL_ALARM : S_CANCEL_REMINDER;
  ActionMenuLevel *level = action_menu_level_create(1);
  action_menu_level_add_action(level, cancel, prv_menu_done, (void *)(uintptr_t)card->item.id);
  ActionMenuConfig config = {
    .root_level = level,
    .colors = { .background = g_theme.accent, .foreground = gcolor_legible_over(g_theme.accent) },
    .align = ActionMenuAlignCenter,
    .did_close = prv_menu_closed,
  };
  action_menu_open(&config);
}

static void prv_select(ClickRecognizerRef recognizer, void *context) {
  if (s_view == VIEW_HOME && s_card >= 0) {
    prv_open_card();
    return;
  }
  // Nobody should speak for nothing. A held button still listens, because this can be out of date at launch.
  if (!g_settings.ready && (s_view == VIEW_HOME || s_view == VIEW_ERROR)) {
    prv_show_error(ERR_NO_KEY, "");
    return;
  }
  bool can_repeat = s_error != ERR_REFUSED && s_error != ERR_NO_KEY && s_question[0];
  if (s_view == VIEW_ERROR && can_repeat) prv_ask();
  else ui_listen();
}

static void prv_scroll_to(int offset) {
  s_scroll = offset < 0 ? 0 : offset > s_scroll_max ? s_scroll_max : offset;
  layer_mark_dirty(s_canvas);
}

static void prv_step(int by) {
  if (s_view == VIEW_ANSWER) {
    prv_scroll_to(s_scroll + by * layer_get_bounds(s_canvas).size.h / 4);
  } else if (s_view == VIEW_HOME) {
    // Around in a circle: the stone, then the cards from the first to the last. Only the system can
    // change the watch's own alarm, so there is nothing to select it for.
    int card = s_card, places = s_card_count + 1;
    do card = (card + 1 + by + places) % places - 1;
    while (card >= 0 && s_cards[card].kind == HOME_WATCH_ALARM);
    prv_pick_card(card);
  }
}

// Holding the button scrolls an answer, but would only run in circles on home.
static void prv_up(ClickRecognizerRef recognizer, void *context) {
  if (s_view != VIEW_HOME || !click_recognizer_is_repeating(recognizer)) prv_step(-1);
}

static void prv_down(ClickRecognizerRef recognizer, void *context) {
  if (s_view != VIEW_HOME || !click_recognizer_is_repeating(recognizer)) prv_step(1);
}

static void prv_go_back(void) {
  if (s_view == VIEW_HOME || (s_leave_on_back && (s_view == VIEW_ANSWER || s_view == VIEW_ERROR))) {
    window_stack_pop_all(true);
    return;
  }
  msg_cancel();
  prv_show(VIEW_HOME);
}

static void prv_back(ClickRecognizerRef recognizer, void *context) {
  prv_go_back();
}

static void prv_clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 150, prv_up);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 150, prv_down);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

static void prv_confirm(bool yes) {
  if (prv_now_ms() - s_confirm_ms < CONFIRM_GUARD_MS) return;
  msg_confirm(s_confirm_id, yes);
  prv_end_confirm();
}

static void prv_yes(ClickRecognizerRef recognizer, void *context) {
  prv_confirm(true);
}

static void prv_no(ClickRecognizerRef recognizer, void *context) {
  prv_confirm(false);
}

static void prv_confirm_clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, prv_yes);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_no);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

#ifdef PBL_TOUCH
static void prv_tap(const Recognizer *recognizer, RecognizerEvent event) {
  if (event != RecognizerEvent_Completed) return;
  if (s_view == VIEW_CONFIRM) {
    GPoint at = tap_recognizer_get_tap_point(recognizer);
    GSize size = layer_get_bounds(s_canvas).size;
    if (at.x >= size.w - ACTION_BAR_WIDTH) prv_confirm(at.y < size.h / 2);
    return;
  }
  if (s_view == VIEW_HOME && !prv_hero_home()) {
    GPoint at = tap_recognizer_get_tap_point(recognizer);
    Layout l = prv_layout();
    for (int place = -1; place <= 1; place++) {
      int card = (s_card < 0 ? 0 : s_card) + place;
      GRect box = prv_card_box(&l, place);
      if (!place && s_card >= 0) box.size.w = l.bounds.size.w - box.origin.x;  // the mark as well
      if (card < 0 || card >= s_card_count || !grect_contains_point(&box, &at)) continue;
      if (s_cards[card].kind == HOME_WATCH_ALARM) return;
      prv_pick_card(card);
      if (!place) prv_open_card();
      return;
    }
    if (s_card >= 0) {
      prv_pick_card(-1);
      return;
    }
  }
  if (s_view != VIEW_THINK && s_view != VIEW_ACT) prv_select(NULL, NULL);
}

static void prv_pan(const Recognizer *recognizer, RecognizerEvent event) {
  static int s_pan_start;
  int dy = pan_recognizer_get_delta_since_start(recognizer).y;
  if (event == RecognizerEvent_Started) s_pan_start = s_scroll;
  if (s_view == VIEW_ANSWER && event == RecognizerEvent_Updated) prv_scroll_to(s_pan_start - dy);
  if (s_view == VIEW_HOME && event == RecognizerEvent_Completed) prv_step(dy < 0 ? 1 : -1);
}

static void prv_swipe(const Recognizer *recognizer, RecognizerEvent event) {
  if (event == RecognizerEvent_Completed) prv_go_back();
}
#endif

// ------------------------------------------------------------ window

static void prv_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  window_set_background_color(window, g_theme.bg);
  s_canvas = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_canvas, prv_draw);
  layer_add_child(root, s_canvas);
  prv_load_answer();
  prv_collect_cards();
  app_focus_service_subscribe_handlers((AppFocusHandlers){ .did_focus = prv_focus });
#ifdef PBL_TOUCH
  app_touch_navigation_enable(true);
  window_set_touch_bridge_disabled(window, true);
  window_attach_recognizer(window, tap_recognizer_create(prv_tap, NULL));
  window_attach_recognizer(window, pan_recognizer_create(prv_pan, NULL, PanAxis_Vertical));
  window_attach_recognizer(window, swipe_recognizer_create(prv_swipe, NULL, SwipeDirection_Right));
#endif
}

static void prv_appear(Window *window) {
  prv_show(s_view);
  prv_move_orb(true);
  orb_animate(s_canvas);
}

static void prv_disappear(Window *window) {
  orb_animate(NULL);
}

static void prv_unload(Window *window) {
  orb_animate(NULL);
  if (s_dictation) dictation_session_destroy(s_dictation);
  prv_show_bar(false);
  layer_destroy(s_canvas);
  for (int i = 0; i < 2 * (int)ARRAY_LENGTH(s_pictures[0]); i++) {
    GDrawCommandImage *picture = s_pictures[i % 2][i / 2];
    if (picture) gdraw_command_image_destroy(picture);
  }
  for (int i = 0; i < ICON_COUNT; i++) {
    if (s_icons[i]) gdraw_command_image_destroy(s_icons[i]);
  }
  window_destroy(s_window);
}

void ui_push(void) {
  s_leave_on_back = launch_get_quick_launch_action() == APP_QUICK_LAUNCH_ACTION_HOLD;
  s_window = window_create();
  window_set_click_config_provider(s_window, prv_clicks);
  window_set_window_handlers(s_window, (WindowHandlers){
    .load = prv_load, .appear = prv_appear, .disappear = prv_disappear, .unload = prv_unload,
  });
  window_stack_push(s_window, true);
}

bool ui_listening(void) {
  return s_view == VIEW_LISTEN;
}

bool ui_home(void) {
  return s_view == VIEW_HOME || prv_run_out(s_view);
}

bool ui_idle(void) {
  return ui_home() && s_card < 0 && window_stack_get_top_window() == s_window;
}

// ------------------------------------------------------------ the row in the launcher

// The launcher shows the first of these that is not over yet. It works out what is in braces
// itself, so a timer counts down there and "tomorrow" goes away at midnight.
static void prv_glance(AppGlanceReloadSession *session, size_t limit, void *context) {
  for (int i = 0; i < clock_count() && i < (int)limit; i++) {
    const ClockItem *item = clock_get(i);
    static char text[151], name[CLOCK_LABEL];
    copy_text(name, prv_name(item), sizeof(name));
    for (size_t at; name[at = strcspn(name, "{}\\")];) name[at] = ' ';
    time_t when = item->when;
    if (item->kind == CLOCK_TIMER) {
      snprintf(text, sizeof(text), "{time_until(%ld)|format(>=1M:'%%T','0:%%0S')} %s", (long)when, name);
    } else {
      struct tm at = *localtime(&when);
      char hour[10];
      strftime(hour, sizeof(hour), clock_is_24h_style() ? "%H:%M" : "%I:%M %p", &at);
      // shortcut: the day can be wrong for an hour when the clocks change, use mktime if that ever matters
      long midnight = when - at.tm_hour * 3600 - at.tm_min * 60 - at.tm_sec;
      snprintf(text, sizeof(text), "{time_until(%ld)|format(>1d:'%s %d.%d. ',>0S:'%s ','')}%s %s", midnight,
               day_name(at.tm_wday), at.tm_mday, at.tm_mon + 1, S_TOMORROW, hour + (hour[0] == '0'), name);
    }
    app_glance_add_slice(session, (AppGlanceSlice){
      .layout = { .icon = APP_GLANCE_SLICE_DEFAULT_ICON, .subtitle_template_string = text },
      .expiration_time = when,
    });
  }
}

void ui_glance(void) {
  app_glance_reload(prv_glance, NULL);
}
