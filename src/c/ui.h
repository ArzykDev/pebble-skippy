#pragma once
#include "msg.h"

void ui_push(void);
// Goes straight to listening, as after a hold launch.
void ui_listen(void);
// Puts the icon for a kind of work into the orb.
void ui_set_icon(MsgIcon icon);
MsgHandlers ui_handlers(void);
