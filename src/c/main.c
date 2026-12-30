#include "app.h"
#include "clock.h"
#include "ring.h"
#include "ui.h"

// From a pin in the timeline. The code is made in pins.js; an id alone gets used again.
static void prv_cancel(uint32_t code) {
  for (int i = 0; i < clock_count(); i++) {
    const ClockItem *item = clock_get(i);
    if ((((uint32_t)item->when << 8) | item->id) != code) continue;
    clock_remove(item->id, 0);
    vibes_short_pulse();
    return;
  }
}

int main(void) {
  settings_load();
  msg_init(ui_handlers());
  clock_init(ring_push);
  if (launch_reason() == APP_LAUNCH_TIMELINE_ACTION) prv_cancel(launch_get_args());
  ui_push();
  if (launch_get_quick_launch_action() == APP_QUICK_LAUNCH_ACTION_HOLD) ui_listen();
  app_event_loop();
  // Once and at the end, because the system refuses a second one within the same second.
  ui_glance();
  clock_close();
}
