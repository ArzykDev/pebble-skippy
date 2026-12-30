#include "clock.h"
#include "app.h"
#include "msg.h"
#include "ui.h"

#define PERSIST_ITEMS 10  // and the keys after it
#define PER_KEY 4         // a persist key holds 256 bytes
#define WAKEUPS 8         // what PebbleOS lets one app have
#define LATE_S 3600       // an item found later than this is dropped instead of rung
#define CLOSE_S 2         // the end of the app takes less, and a wakeup during it is lost
#define SPACING_S 30      // what PebbleOS keeps between two wakeups
#define HOLD_S 30         // the longest recording and the wait for its text

static ClockItem s_items[CLOCK_MAX];
static int s_count;
static uint8_t s_last_id;
static ClockRing s_ring;
static AppTimer *s_timer;

static void prv_due(void *context);

// PebbleOS refuses a wakeup within a minute of another one of the same app. Arming from the
// soonest means only the later of such a pair is left out, and it is armed when the first rings.
static void prv_arm(void) {
  time_t now = time(NULL);
  wakeup_cancel_all();
  for (int i = 0, armed = 0; i < s_count && armed < WAKEUPS; i++) {
    time_t at = s_items[i].when > now + CLOSE_S ? s_items[i].when : now + CLOSE_S;
    if (wakeup_schedule(at, s_items[i].id, true) >= 0) armed++;
  }
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
  if (s_count) {
    int32_t wait = s_items[0].when - now;
    wait = wait < 0 ? 0 : wait > 86400 ? 86400 : wait;
    s_timer = app_timer_register(wait * 1000 + 50, prv_due, NULL);
  }
}

static void prv_save(void) {
  for (int k = 0; k * PER_KEY < CLOCK_MAX; k++) {
    if (k * PER_KEY < s_count) persist_write_data(PERSIST_ITEMS + k, &s_items[k * PER_KEY], sizeof(ClockItem) * PER_KEY);
    else persist_delete(PERSIST_ITEMS + k);
  }
  prv_arm();
  msg_clocks();
}

static void prv_remove_at(int index) {
  s_count--;
  memmove(&s_items[index], &s_items[index + 1], sizeof(ClockItem) * (s_count - index));
  memset(&s_items[s_count], 0, sizeof(ClockItem));
}

static void prv_due(void *context) {
  s_timer = NULL;
  // The last window is gone: nobody would hear it, and clock_close arms it again.
  if (!window_stack_get_top_window()) return;
  time_t now = time(NULL);
  // A ring would break the recording off. PebbleOS then starts another one, which hangs if the text
  // of the first half still arrives.
  if (ui_listening() && s_count && s_items[0].when <= now && s_items[0].when > now - HOLD_S) {
    s_timer = app_timer_register(500, prv_due, NULL);
    return;
  }
  while (s_count && s_items[0].when <= now) {
    ClockItem item = s_items[0];
    prv_remove_at(0);
    if (item.when > now - LATE_S) s_ring(&item);
  }
  prv_save();
}

static void prv_wakeup(WakeupId id, int32_t cookie) {
  if (s_timer) app_timer_cancel(s_timer);
  prv_due(NULL);
}

void clock_init(ClockRing ring) {
  s_ring = ring;
  for (int k = 0; k * PER_KEY < CLOCK_MAX; k++) {
    persist_read_data(PERSIST_ITEMS + k, &s_items[k * PER_KEY], sizeof(ClockItem) * PER_KEY);
  }
  while (s_count < CLOCK_MAX && s_items[s_count].id) {
    s_items[s_count].label[CLOCK_LABEL - 1] = '\0';
    if (s_items[s_count].id > s_last_id) s_last_id = s_items[s_count].id;
    s_count++;
  }
  wakeup_service_subscribe(prv_wakeup);
  // Not at once: something that is due opens the ring, and the main window has to be there first.
  s_timer = app_timer_register(0, prv_due, NULL);
}

static uint8_t prv_new_id(void) {
  for (;;) {
    if (++s_last_id == 0) continue;
    bool used = false;
    for (int i = 0; i < s_count; i++) used |= s_items[i].id == s_last_id;
    if (!used) return s_last_id;
  }
}

ClockResult clock_add(ClockKind kind, time_t when, int32_t duration, const char *label) {
  if (when <= time(NULL)) return CLOCK_PAST;
  // The phone sends it again when the acknowledgement got lost.
  for (int i = 0; i < s_count; i++) {
    if (s_items[i].kind == kind && s_items[i].when == when && !strcmp(s_items[i].label, label)) return CLOCK_OK;
  }
  if (s_count >= CLOCK_MAX) return CLOCK_FULL;
  ClockItem item = { .when = when, .duration = duration, .id = prv_new_id(), .kind = kind };
  copy_text(item.label, label, sizeof(item.label));
  int at = s_count;
  while (at > 0 && s_items[at - 1].when > item.when) at--;
  memmove(&s_items[at + 1], &s_items[at], sizeof(ClockItem) * (s_count - at));
  s_items[at] = item;
  s_count++;
  prv_save();
  return CLOCK_OK;
}

ClockResult clock_remove(int id, int kind) {
  int before = s_count;
  for (int i = s_count - 1; i >= 0; i--) {
    if (id ? s_items[i].id == id : !kind || s_items[i].kind == kind) prv_remove_at(i);
  }
  if (s_count == before) return CLOCK_MISSING;
  prv_save();
  return CLOCK_OK;
}

void clock_close(void) {
  if (s_count && s_items[0].when <= time(NULL) + CLOSE_S) prv_arm();
}

bool clock_soon(void) {
  return s_count && s_items[0].when < time(NULL) + SPACING_S;
}

int clock_count(void) {
  return s_count;
}

const ClockItem *clock_get(int index) {
  return &s_items[index];
}

void clock_list(char *buf, size_t size) {
  size_t used = 0;
  buf[0] = '\0';
  for (int i = 0; i < s_count && used < size; i++) {
    used += snprintf(buf + used, size - used, "%s%d\t%d\t%ld\t%s", i ? "\n" : "", s_items[i].id,
                     s_items[i].kind, (long)s_items[i].when, s_items[i].label);
  }
}
