// The one main screen: home, listening, thinking, acting, answer and error.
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
#define LISTEN_DELAY_MS 380  // lets the orb arrive before the system's voice screen covers it

typedef enum { VIEW_HOME, VIEW_LISTEN, VIEW_THINK, VIEW_ACT, VIEW_ANSWER, VIEW_ERROR } View;

typedef struct {
  int32_t at;
  Card card;
} Answer;

typedef enum { HOME_CLOCK, HOME_ANSWER, HOME_WATCH_ALARM } HomeKind;
typedef struct {
  HomeKind kind;
  const ClockItem *item;
  time_t when;
} HomeCard;

static Window *s_window;
static Layer *s_canvas;
static DictationSession *s_dictation;
static AppTimer *s_listen_timer;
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
static int s_card_count, s_first_card;
static int s_scroll, s_scroll_max;
static GDrawCommandImage *s_icons[ICON_SEARCH + 1];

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
    case VIEW_LISTEN: state = ORB_LISTENING; y = size.h * 42 / 100; k = big ? 100 : 75; break;
    case VIEW_THINK: state = ORB_THINKING; y = size.h * 64 / 100; k = big ? 100 : 75; break;
    case VIEW_ACT: state = ORB_ACTING; y = size.h * 41 / 100; k = big ? 100 : 75; break;
    case VIEW_ANSWER: state = s_answer.card.more ? ORB_THINKING : ORB_ANSWERING; y = size.h - (big ? 24 : 17); k = big ? 55 : 40; break;
    case VIEW_ERROR: state = ORB_ERROR; y = size.h * 34 / 100; k = big ? 100 : 70; break;
    default:
      state = ORB_IDLE;
      y = prv_hero_home() ? size.h * 42 / 100 : size.h - PBL_IF_ROUND_ELSE(50, big ? 38 : 25);
      k = prv_hero_home() ? (big ? 100 : 75) : (big ? 62 : 42);
      break;
  }
  if (jump) orb_place(state, GPoint(cx, y), k);
  else orb_set(state, GPoint(cx, y), k);
}

// ------------------------------------------------------------ home stack

static void prv_push_card(HomeCard card) {
  s_cards[s_card_count++] = card;
}

static void prv_collect_cards(void) {
  time_t now = time(NULL), soon = now + SOON_S, alarm = 0;
  if (!alarm_service_peek_next(&alarm) || alarm >= now + 86400) alarm = 0;
  s_card_count = 0;
  // Running timers and what is due soon, then the last answer, then the rest; each part by time.
  for (int later = 0; later < 2; later++) {
    for (int i = 0; i <= clock_count(); i++) {
      const ClockItem *item = i < clock_count() ? clock_get(i) : NULL;
      if (item && (item->kind != CLOCK_TIMER && item->when >= soon) != later) continue;
      if (alarm && (later || alarm < soon) && (!item || alarm < item->when)) {
        prv_push_card((HomeCard){ HOME_WATCH_ALARM, NULL, alarm });
        alarm = 0;
      }
      if (item) prv_push_card((HomeCard){ HOME_CLOCK, item, item->when });
    }
    if (!later && s_answer.at > now - ANSWER_KEEP_S && !s_answer.card.set_clock) prv_push_card((HomeCard){ HOME_ANSWER, NULL, 0 });
  }
  if (s_first_card >= s_card_count) s_first_card = s_card_count ? s_card_count - 1 : 0;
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

// "in 48 min", "tomorrow", "Fri 2.1."
static void prv_when_text(time_t when, char *buf, size_t size) {
  time_t now = time(NULL);
  int left = when - now;
  if (left < 0) left = 0;
  if (left < 3600) {
    snprintf(buf, size, S_IN_MIN, (left + 59) / 60);
    return;
  }
  struct tm at = *localtime(&when), today = *localtime(&now);
  time_t next = now + 86400;
  struct tm tomorrow = *localtime(&next);
  if (at.tm_yday == today.tm_yday && at.tm_year == today.tm_year) {
    if (left < 6 * 3600) snprintf(buf, size, S_IN_H, left / 3600, left / 60 % 60);
    else snprintf(buf, size, "%s", S_TODAY);
  } else if (at.tm_yday == tomorrow.tm_yday && at.tm_year == tomorrow.tm_year) {
    snprintf(buf, size, "%s", S_TOMORROW);
  } else {
    snprintf(buf, size, "%s %d.%d.", day_name(at.tm_wday), at.tm_mday, at.tm_mon + 1);
  }
}

static void prv_card_texts(const HomeCard *card, char *title, size_t title_size, char *value, size_t value_size, char *sub, size_t sub_size) {
  sub[0] = value[0] = '\0';
  switch (card->kind) {
    case HOME_CLOCK: {
      const ClockItem *item = card->item;
      copy_text(title, item->label[0] ? item->label : item->kind == CLOCK_TIMER ? S_TIMER : item->kind == CLOCK_ALARM ? S_ALARM : S_REMINDER, title_size);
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
  static const char *const LADDER[] = { FONT_KEY_LECO_42_NUMBERS, FONT_KEY_LECO_32_BOLD_NUMBERS, FONT_KEY_LECO_26_BOLD_NUMBERS_AM_PM };
  static const char *const WORDS[] = { FONT_KEY_GOTHIC_28_BOLD, FONT_KEY_GOTHIC_24_BOLD, FONT_KEY_GOTHIC_18_BOLD };
  bool plain = strspn(value, "0123456789:/.,- ") == strlen(value);
  GFont font = NULL;
  for (int i = big ? 0 : 1; i < 3; i++) {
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
  if (beside > in.size.w / 2) beside = in.size.w / 2;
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

static void prv_card_boxes(const Layout *l, GRect *first, GRect *second) {
#ifdef PBL_ROUND
  *first = GRect(34, 40, l->bounds.size.w - 68, 78);
  *second = GRect(30, 125, l->bounds.size.w - 60, 44);
#else
  int w = l->bounds.size.w;
  *first = l->big ? GRect(8, 24, w - 16, 74) : GRect(5, 18, w - 10, 56);
  *second = l->big ? GRect(8, 105, w - 16, 46) : GRect(5, 79, w - 10, 36);
#endif
}

static void prv_draw_home(GContext *ctx, const Layout *l) {
  if (prv_hero_home()) {
    int y = l->bounds.size.h * 70 / 100;
    prv_text(ctx, g_settings.ready ? S_ASK : S_SETUP, l->body_bold, GRect(l->inset, y, l->bounds.size.w - 2 * l->inset, l->bounds.size.h - y),
             g_theme.fg, GTextAlignmentCenter);
    return;
  }
  GRect first, second;
  prv_card_boxes(l, &first, &second);
  prv_draw_big_card(ctx, l, &s_cards[s_first_card], first);
  if (s_first_card + 1 < s_card_count) prv_draw_small_card(ctx, l, &s_cards[s_first_card + 1], second);
}

static void prv_draw_question(GContext *ctx, const Layout *l) {
  int width = l->bounds.size.w - 2 * l->inset, space = l->bounds.size.h * (PBL_IF_ROUND_ELSE(42, 40)) / 100 - l->top;
  GFont font = prv_measure(s_question, l->body_bold, width).h <= space ? l->body_bold : l->small_bold;
  prv_text(ctx, s_question, font, GRect(l->inset, l->top - 2, width, space + 4), g_theme.fg, GTextAlignmentCenter);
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
    case ERR_PROVIDER: return s_error_text[0] ? s_error_text : S_E_RETRY;
    default: return S_E_RETRY;
  }
}

static void prv_draw_answer(GContext *ctx, const Layout *l) {
  int width = l->bounds.size.w - 2 * l->inset, foot = PBL_IF_ROUND_ELSE(46, l->big ? 40 : 28);
  int visible = l->bounds.size.h - l->top - foot, y = l->top - s_scroll;
  const Card *card = &s_answer.card;
  GTextAlignment align = PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft);
  int start = y;
  if (card->card != CARD_NONE) {
    char value[24];
    if (card->card == CARD_COUNTDOWN) prv_countdown(card->when, value, sizeof(value));
    else snprintf(value, sizeof(value), "%s", card->value);
    int line = l->big ? 24 : 18;
    if (card->caption[0]) {
      prv_text(ctx, card->caption, l->body, GRect(l->inset, y - 2, width, line + 4), g_theme.muted, align);
      y += line + (l->big ? 4 : 2);
    }
    GSize unit = { 0, 0 };
    if (card->unit[0]) unit = graphics_text_layout_get_content_size(card->unit, l->title, GRect(0, 0, width, 40), GTextOverflowModeFill, GTextAlignmentLeft);
    int gap = unit.w ? 7 : 0;
    GFont font = prv_number_font(value, width - unit.w - gap, l->big);
    GSize size = graphics_text_layout_get_content_size(value, font, GRect(0, 0, width, 60), GTextOverflowModeFill, GTextAlignmentLeft);
    int x = l->inset + PBL_IF_ROUND_ELSE((width - size.w - gap - unit.w) / 2, 0);
    prv_text(ctx, value, font, GRect(x, y, size.w + 4, size.h + 8), g_theme.fg, GTextAlignmentLeft);
    // Sits the unit on the number's baseline.
    if (unit.w) prv_text(ctx, card->unit, l->title, GRect(x + size.w + gap, y + size.h - unit.h + (l->big ? 1 : 0), unit.w + 4, unit.h + 8), g_theme.fg, GTextAlignmentLeft);
    y += size.h + (l->big ? 11 : 7);
    graphics_context_set_fill_color(ctx, g_theme.accent);
    int rule = PBL_IF_ROUND_ELSE(width / 3, width);
    graphics_fill_rect(ctx, GRect(l->inset + (width - rule) / 2, y, rule, l->big ? 3 : 2), 0, GCornerNone);
    y += l->big ? 5 : 3;
  }
  GFont font = l->title;
  if (card->card != CARD_NONE || prv_measure(s_text, font, width).h > visible) font = l->body;
  int h = prv_measure(s_text, font, width).h;
  prv_text(ctx, s_text, font, GRect(l->inset, y, width, h + 10), g_theme.fg, align);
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
    case VIEW_LISTEN: prv_draw_labels(ctx, &l, S_LISTENING, "", h * 74 / 100); break;
    case VIEW_THINK: prv_draw_question(ctx, &l); break;
    case VIEW_ACT: prv_draw_labels(ctx, &l, s_status, s_detail, h * 72 / 100); break;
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
    bool hero = prv_hero_home();
    prv_collect_cards();
    if (hero != prv_hero_home()) prv_move_orb(false);
  }
  layer_mark_dirty(s_canvas);
}

static void prv_show(View view) {
  if (view == VIEW_ANSWER && s_answer.card.card == CARD_COUNTDOWN && s_answer.card.when <= time(NULL)) view = VIEW_HOME;
  s_view = view;
  // The ring window shares the orb and the tick with this one, which catches up when it appears again.
  if (window_stack_get_top_window() != s_window) return;
  ui_set_icon(s_icon);
  if (view == VIEW_HOME) prv_collect_cards();
  bool seconds = view == VIEW_ANSWER && s_answer.card.card == CARD_COUNTDOWN;
  for (int i = 0; view == VIEW_HOME && i < s_card_count; i++) {
    seconds |= s_cards[i].kind == HOME_CLOCK && s_cards[i].item->kind == CLOCK_TIMER;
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
  static const uint32_t RESOURCES[] = { 0, RESOURCE_ID_ICON_MONEY, 0, RESOURCE_ID_ICON_CLOCK, 0 };
  if (icon > ICON_SEARCH || !RESOURCES[icon]) icon = ICON_NONE;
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
    default:
      prv_show_error(ERR_DICTATION, "");
      break;
  }
}

static void prv_dictate(void *context) {
  s_listen_timer = NULL;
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

void ui_listen(void) {
  if (s_listen_timer) return;
  msg_cancel();
  prv_show(VIEW_LISTEN);
  s_listen_timer = app_timer_register(LISTEN_DELAY_MS, prv_dictate, NULL);
}

// ------------------------------------------------------------ from the phone

static void prv_on_settings(void) {
  window_set_background_color(s_window, g_theme.bg);
  layer_mark_dirty(s_canvas);
}

static void prv_on_status(bool acting, MsgIcon icon, const char *text, const char *detail) {
  if (s_view != VIEW_THINK && s_view != VIEW_ACT) return;  // a card is already showing
  copy_text(s_status, text, sizeof(s_status));
  copy_text(s_detail, detail, sizeof(s_detail));
  s_icon = icon;
  prv_show(acting ? VIEW_ACT : VIEW_THINK);
}

static void prv_on_answer(const Card *card, const char *text) {
  bool first = s_view != VIEW_ANSWER;
  s_answer.card = *card;
  s_answer.at = time(NULL);
  memset(s_text, 0, sizeof(s_text));
  copy_text(s_text, text, sizeof(s_text));
  if (first) {
    s_scroll = 0;
    vibes_short_pulse();
    light_enable_interaction();
  }
  prv_show(VIEW_ANSWER);
  if (!card->more) prv_save_answer();
}

static void prv_on_error(ErrorKind kind, const char *text) {
  if (s_view != VIEW_ANSWER) {
    prv_show_error(kind, text);
    return;
  }
  // A card is up, so something was done already. An error screen would hide that and offer to repeat it.
  s_error = kind;
  copy_text(s_error_text, text, sizeof(s_error_text));
  memset(s_text, 0, sizeof(s_text));
  copy_text(s_text, prv_error_title(), sizeof(s_text));
  s_answer.card.more = false;
  prv_show(VIEW_ANSWER);
  prv_save_answer();
}

MsgHandlers ui_handlers(void) {
  return (MsgHandlers){ prv_on_settings, prv_on_status, prv_on_answer, prv_on_error };
}

// ------------------------------------------------------------ buttons and touch

static void prv_menu_done(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  int id = (int)(uintptr_t)action_menu_item_get_action_data(action);
  if (id) {
    clock_remove(id, 0);
    vibes_short_pulse();
    prv_show(VIEW_HOME);
  } else {
    s_scroll = 0;
    s_answer.card.more = false;  // it was cancelled before the rest came
    prv_show(VIEW_ANSWER);
  }
}

static void prv_menu_closed(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
}

// What can be done with the card on top without speaking.
static void prv_card_menu(void) {
  if (s_first_card >= s_card_count || s_cards[s_first_card].kind == HOME_WATCH_ALARM) return;
  const HomeCard *card = &s_cards[s_first_card];
  ActionMenuLevel *level = action_menu_level_create(1);
  bool clock = card->kind == HOME_CLOCK;
  action_menu_level_add_action(level, clock ? S_CANCEL : S_SHOW, prv_menu_done, (void *)(uintptr_t)(clock ? card->item->id : 0));
  ActionMenuConfig config = {
    .root_level = level,
    .colors = { .background = g_theme.accent, .foreground = gcolor_legible_over(g_theme.accent) },
    .align = ActionMenuAlignCenter,
    .did_close = prv_menu_closed,
  };
  action_menu_open(&config);
}

static void prv_select(ClickRecognizerRef recognizer, void *context) {
  bool can_repeat = s_error != ERR_REFUSED && s_error != ERR_NO_KEY && s_question[0];
  if (s_view == VIEW_ERROR && can_repeat) prv_ask();
  else ui_listen();
}

static void prv_select_long(ClickRecognizerRef recognizer, void *context) {
  if (s_view == VIEW_HOME) prv_card_menu();
}

static void prv_scroll_to(int offset) {
  s_scroll = offset < 0 ? 0 : offset > s_scroll_max ? s_scroll_max : offset;
  layer_mark_dirty(s_canvas);
}

static void prv_step(int by) {
  if (s_view == VIEW_ANSWER) {
    prv_scroll_to(s_scroll + by * layer_get_bounds(s_canvas).size.h / 4);
  } else if (s_view == VIEW_HOME && s_first_card + by >= 0 && s_first_card + by < s_card_count) {
    s_first_card += by;
    layer_mark_dirty(s_canvas);
  }
}

static void prv_up(ClickRecognizerRef recognizer, void *context) {
  prv_step(-1);
}

static void prv_down(ClickRecognizerRef recognizer, void *context) {
  prv_step(1);
}

static void prv_go_back(void) {
  if (s_view == VIEW_HOME || (s_leave_on_back && (s_view == VIEW_ANSWER || s_view == VIEW_ERROR))) {
    window_stack_pop_all(true);
    return;
  }
  if (s_listen_timer) app_timer_cancel(s_listen_timer);
  s_listen_timer = NULL;
  msg_cancel();
  prv_show(VIEW_HOME);
}

static void prv_back(ClickRecognizerRef recognizer, void *context) {
  prv_go_back();
}

static void prv_clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_long_click_subscribe(BUTTON_ID_SELECT, 500, prv_select_long, NULL);
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 150, prv_up);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 150, prv_down);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

#ifdef PBL_TOUCH
static void prv_tap(const Recognizer *recognizer, RecognizerEvent event) {
  if (event != RecognizerEvent_Completed) return;
  if (s_view == VIEW_HOME && !prv_hero_home()) {
    GPoint at = tap_recognizer_get_tap_point(recognizer);
    Layout l = prv_layout();
    GRect first, second;
    prv_card_boxes(&l, &first, &second);
    if (grect_contains_point(&first, &at)) {
      prv_card_menu();
      return;
    }
    if (grect_contains_point(&second, &at)) {
      prv_step(1);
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
  layer_destroy(s_canvas);
  for (int i = 0; i <= ICON_SEARCH; i++) {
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

bool ui_idle(void) {
  return s_view == VIEW_HOME && window_stack_get_top_window() == s_window;
}
