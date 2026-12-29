#pragma once
#include <pebble.h>

typedef enum { ORB_STONE, ORB_BARS, ORB_SPHERE } OrbStyle;

typedef struct {
  uint8_t orb;
  uint8_t dark;
  uint8_t lang;
  uint8_t ready;  // the phone has all it needs to ask the chosen provider
  GColor8 accent;
} Settings;

extern Settings g_settings;

typedef struct {
  GColor bg, fg, muted, accent, accent_dark, accent_light;
} Theme;

extern Theme g_theme;

void settings_load(void);
void settings_save(const Settings *settings);

// Copies at most size-1 bytes and never cuts a UTF-8 character in half.
void copy_text(char *dst, const char *src, size_t size);

static inline const char *tr(const char *en, const char *cs) {
  return g_settings.lang ? cs : en;
}
