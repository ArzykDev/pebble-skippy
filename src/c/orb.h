// The assistant itself: a stone, five bars or a sphere, drawn from the same six states.
#pragma once
#include <pebble.h>

typedef enum { ORB_IDLE, ORB_LISTENING, ORB_THINKING, ORB_ACTING, ORB_ANSWERING, ORB_ERROR } OrbState;

// Animates into a state, place and size (percent; 100 is a stone 88 px wide).
void orb_set(OrbState state, GPoint center, int percent);
// The same without the move, for a screen that has just opened.
void orb_place(OrbState state, GPoint center, int percent);
// Drawn inside the orb while acting; NULL for none.
void orb_set_icon(GDrawCommandImage *icon);
void orb_draw(GContext *ctx);
// Redraws `layer` while there is something to animate and its window is on top. NULL stops.
// Returns whether it did not redraw this layer already.
bool orb_animate(Layer *layer);
