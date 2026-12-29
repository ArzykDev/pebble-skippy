#include "app.h"
#include "clock.h"
#include "ring.h"
#include "ui.h"

int main(void) {
  settings_load();
  msg_init(ui_handlers());
  clock_init(ring_push);
  ui_push();
  if (launch_get_quick_launch_action() == APP_QUICK_LAUNCH_ACTION_HOLD) ui_listen();
  app_event_loop();
}
