#include "ring.h"
#include "app.h"
#include "orb.h"
#include "strings.h"
#include "ui.h"

#define PULSE_MS 2500
#define PULSES 72  // three minutes, then it only counts
#define SNOOZE_S 300
#define NOTICE_MS 2000

static Window *s_window;
static Layer *s_canvas;
static ActionBarLayer *s_bar;
static GBitmap *s_again, *s_dismiss;
static AppTimer *s_pulse;
static int s_pulses;
// Everything that rings and was not dismissed. The newest is last and on the screen.
static ClockItem s_items[CLOCK_MAX];
static int s_count;
// Says for a moment what Up or Back has done.
static Window *s_notice;
static const char *s_notice_text;
static AppTimer *s_notice_timer;

static const uint32_t PATTERN[] = { 400, 200, 400, 200, 600 };

static void prv_draw(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  bool big = bounds.size.h >= 200;
  int left = PBL_IF_ROUND_ELSE(24, 6), width = bounds.size.w - ACTION_BAR_WIDTH - left - 4;
  orb_draw(ctx);

  const ClockItem *item = &s_items[s_count - 1];
  int over = time(NULL) - item->when;
  if (over < 0) over = 0;
  char count[16];
  if (over >= 3600) snprintf(count, sizeof(count), "+%d:%02d:%02d", over / 3600, over / 60 % 60, over % 60);
  else snprintf(count, sizeof(count), "+%d:%02d", over / 60, over % 60);
  const char *title = item->label[0] ? item->label
                      : item->kind == CLOCK_TIMER ? S_TIMER_DONE : item->kind == CLOCK_ALARM ? S_ALARM : S_REMINDER;
  int y = big ? bounds.size.h * 52 / 100 : 84, title_h = big ? 58 : 42;
  GFont font = fonts_get_system_font(big ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_18_BOLD);
  GRect room = GRect(0, 0, width, 1000);
  if (graphics_text_layout_get_content_size(title, font, room, GTextOverflowModeWordWrap, GTextAlignmentCenter).h > title_h) {
    font = fonts_get_system_font(big ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD);
  }
  graphics_context_set_text_color(ctx, g_theme.fg);
  graphics_draw_text(ctx, title, font, GRect(left, y, width, title_h), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_context_set_text_color(ctx, g_theme.muted);
  graphics_draw_text(ctx, count, fonts_get_system_font(big ? FONT_KEY_GOTHIC_24_BOLD : FONT_KEY_GOTHIC_18),
                     GRect(left, y + title_h + 4, width, 30), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_rest(void) {
  // The count goes on once a second without the animation.
  orb_animate(NULL);
}

static void prv_buzz(void *context) {
  s_pulse = NULL;
  if (s_pulses++ >= PULSES) {
    prv_rest();
    return;
  }
  vibes_enqueue_custom_pattern((VibePattern){ .durations = PATTERN, .num_segments = ARRAY_LENGTH(PATTERN) });
  light_enable_interaction();
  s_pulse = app_timer_register(PULSE_MS, prv_buzz, NULL);
}

static void prv_quiet(void) {
  if (s_pulse) app_timer_cancel(s_pulse);
  s_pulse = NULL;
  vibes_cancel();
}

static void prv_start(void) {
  s_pulses = 0;
  orb_animate(s_canvas);
  prv_quiet();
  prv_buzz(NULL);
}

// Takes the window away, and the app with it when it was only started to ring.
static void prv_finish(Window *window) {
  if (launch_reason() == APP_LAUNCH_WAKEUP && ui_home() && !clock_soon()) {
    exit_reason_set(APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY);
    window_stack_pop_all(true);
  } else {
    window_stack_remove(window, true);
  }
}

static void prv_close(ClickRecognizerRef recognizer, void *context) {
  if (s_count > 1) {
    s_count--;
    prv_start();
    return;
  }
  prv_quiet();
  prv_finish(s_window);
}

// ------------------------------------------------------------ the notice

static void prv_notice_draw(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  bool big = bounds.size.h >= 200;
  int margin = PBL_IF_ROUND_ELSE(28, 6), gap = big ? 8 : 2;
  GFont font = fonts_get_system_font(big ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_24_BOLD);
  GRect text = GRect(margin, 0, bounds.size.w - 2 * margin, 100);
  text.size.h = graphics_text_layout_get_content_size(s_notice_text, font, text, GTextOverflowModeWordWrap, GTextAlignmentCenter).h + 8;
  int y = (bounds.size.h - 80 - gap - text.size.h) / 2;
  text.origin.y = y + 80 + gap;
  GColor back = PBL_IF_COLOR_ELSE(g_theme.accent, GColorWhite);
  graphics_context_set_fill_color(ctx, back);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  GDrawCommandImage *picture = gdraw_command_image_create_with_resource(RESOURCE_ID_DONE);
  if (picture) {
    gdraw_command_image_draw(ctx, picture, GPoint((bounds.size.w - 80) / 2, y));
    gdraw_command_image_destroy(picture);
  }
  graphics_context_set_text_color(ctx, gcolor_legible_over(back));
  graphics_draw_text(ctx, s_notice_text, font, text, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

static void prv_notice_over(void *context) {
  s_notice_timer = NULL;
  prv_finish(s_notice);
}

static void prv_notice_back(ClickRecognizerRef recognizer, void *context) {
  app_timer_cancel(s_notice_timer);
  prv_notice_over(NULL);
}

// Any other button means that there is more to do, so the app stays.
static void prv_notice_stay(ClickRecognizerRef recognizer, void *context) {
  window_stack_remove(s_notice, true);
}

static void prv_notice_clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, prv_notice_stay);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_notice_stay);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_notice_stay);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_notice_back);
}

static void prv_notice_unload(Window *window) {
  if (s_notice_timer) app_timer_cancel(s_notice_timer);
  s_notice_timer = NULL;
  window_destroy(s_notice);
  s_notice = NULL;
}

static void prv_notice(const char *text) {
  s_notice_text = text;
  s_notice = window_create();
  layer_set_update_proc(window_get_root_layer(s_notice), prv_notice_draw);
  window_set_click_config_provider(s_notice, prv_notice_clicks);
  window_set_window_handlers(s_notice, (WindowHandlers){ .unload = prv_notice_unload });
  window_stack_push(s_notice, true);
  s_notice_timer = app_timer_register(NOTICE_MS, prv_notice_over, NULL);
}

// ------------------------------------------------------------ buttons

// A timer starts over, an alarm or reminder comes back in five minutes.
static void prv_repeat(ClickRecognizerRef recognizer, void *context) {
  const ClockItem *item = &s_items[s_count - 1];
  bool again = item->kind == CLOCK_TIMER && item->duration > 0;
  if (clock_add(item->kind, time(NULL) + (again ? item->duration : SNOOZE_S), item->duration, item->label) != CLOCK_OK) {
    vibes_double_pulse();
  } else if (s_count > 1) {
    prv_close(NULL, NULL);
  } else {
    // Meanwhile the phone hears of the new time for the timeline.
    prv_notice(again ? S_TIMER_AGAIN : S_SNOOZED);
    window_stack_remove(s_window, true);
  }
}

// As in the system, where Back snoozes an alarm but only closes a reminder.
static void prv_back(ClickRecognizerRef recognizer, void *context) {
  if (s_items[s_count - 1].kind == CLOCK_ALARM) prv_repeat(recognizer, context);
  else prv_close(recognizer, context);
}

static void prv_silence(ClickRecognizerRef recognizer, void *context) {
  prv_quiet();
  prv_rest();
}

static void prv_tick(struct tm *now, TimeUnits changed) {
  if (!s_canvas) return;
  // The phone may have sent another theme since the window was made.
  window_set_background_color(s_window, g_theme.bg);
  layer_mark_dirty(s_canvas);
}

static void prv_clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, prv_repeat);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_silence);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_close);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

static void prv_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);
  window_set_background_color(window, g_theme.bg);
  s_canvas = layer_create(bounds);
  layer_set_update_proc(s_canvas, prv_draw);
  layer_add_child(root, s_canvas);

  s_again = gbitmap_create_with_resource(RESOURCE_ID_BAR_SNOOZE);
  s_dismiss = gbitmap_create_with_resource(RESOURCE_ID_BAR_DISMISS);
  s_bar = action_bar_layer_create();
  action_bar_layer_set_background_color(s_bar, GColorBlack);
  action_bar_layer_set_icon(s_bar, BUTTON_ID_UP, s_again);
  action_bar_layer_set_icon(s_bar, BUTTON_ID_DOWN, s_dismiss);
  action_bar_layer_set_click_config_provider(s_bar, prv_clicks);
  action_bar_layer_add_to_window(s_bar, window);
}

static void prv_appear(Window *window) {
  GRect bounds = layer_get_bounds(s_canvas);
  bool big = bounds.size.h >= 200;
  int left = PBL_IF_ROUND_ELSE(24, 0);
  ui_set_icon(ICON_CLOCK);
  orb_place(ORB_ACTING, GPoint(left + (bounds.size.w - ACTION_BAR_WIDTH - left) / 2, big ? bounds.size.h * 30 / 100 : 44), big ? 85 : 60);
  orb_animate(s_canvas);
  tick_timer_service_subscribe(SECOND_UNIT, prv_tick);
}

// What comes up below may be a system window, and then nothing else takes the orb off this layer.
static void prv_disappear(Window *window) {
  orb_animate(NULL);
}

static void prv_unload(Window *window) {
  prv_quiet();
  action_bar_layer_destroy(s_bar);
  layer_destroy(s_canvas);
  s_canvas = NULL;
  gbitmap_destroy(s_again);
  gbitmap_destroy(s_dismiss);
  window_destroy(s_window);
  s_window = NULL;
  s_count = 0;
}

void ring_push(const ClockItem *item) {
  if (s_count == CLOCK_MAX) return;
  s_items[s_count++] = *item;
  if (!s_window) {
    s_window = window_create();
    window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .appear = prv_appear, .disappear = prv_disappear, .unload = prv_unload });
    window_stack_push(s_window, true);
    if (s_notice) window_stack_remove(s_notice, false);
  }
  prv_start();
}
