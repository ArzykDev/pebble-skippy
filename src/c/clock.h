// Timers, alarms and reminders, kept on the watch so they ring without the phone.
#pragma once
#include <pebble.h>

#define CLOCK_MAX 16
#define CLOCK_LABEL 46

typedef enum { CLOCK_TIMER = 1, CLOCK_ALARM, CLOCK_REMINDER } ClockKind;

// The values are the KIND of a CLOCK_RESULT message (docs/design.md).
typedef enum { CLOCK_OK, CLOCK_PAST, CLOCK_FULL, CLOCK_MISSING } ClockResult;

typedef struct {
  int32_t when;
  int32_t duration;  // a timer's length, so it can be repeated
  uint8_t id;
  uint8_t kind;
  char label[CLOCK_LABEL];
} ClockItem;

typedef void (*ClockRing)(const ClockItem *item);

// `ring` is called for every item that comes due, also for one that launched the app.
void clock_init(ClockRing ring);
ClockResult clock_add(ClockKind kind, time_t when, int32_t duration, const char *label);
// Id 0 removes every item of `kind`, kind 0 every item.
ClockResult clock_remove(int id, int kind);
// The last thing before the app ends. A wakeup that fires while it closes reaches nobody, so what
// is due about then gets a later one.
void clock_close(void);
// The next item is so close that a wakeup could be late, so it needs the app to stay open.
bool clock_soon(void);
int clock_count(void);
const ClockItem *clock_get(int index);
// One "id<TAB>kind<TAB>when<TAB>label" line per item.
void clock_list(char *buf, size_t size);
