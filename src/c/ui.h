#pragma once
#include "msg.h"

void ui_push(void);
// Goes straight to listening, as after a hold launch.
void ui_listen(void);
// From the start of a recording until its text is there.
bool ui_listening(void);
// Puts the icon for a kind of work into the orb.
void ui_set_icon(MsgIcon icon);
// Home is on the screen and nothing covers it.
bool ui_idle(void);
// The same, but something may cover it.
bool ui_home(void);
// Tells the launcher what is due next.
void ui_glance(void);
MsgHandlers ui_handlers(void);
