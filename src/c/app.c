#include "app.h"

#define PERSIST_SETTINGS 1

Settings g_settings;
Theme g_theme;

#ifdef PBL_COLOR
static GColor prv_shift(GColor c, int by) {
  int r = c.r + by, g = c.g + by, b = c.b + by;
  c.r = r < 0 ? 0 : r > 3 ? 3 : r;
  c.g = g < 0 ? 0 : g > 3 ? 3 : g;
  c.b = b < 0 ? 0 : b > 3 ? 3 : b;
  return c;
}
#endif

static void prv_apply_theme(void) {
  bool dark = g_settings.dark;
  g_theme.bg = dark ? GColorBlack : GColorWhite;
  g_theme.fg = dark ? GColorWhite : GColorBlack;
#ifdef PBL_COLOR
  g_theme.muted = dark ? GColorLightGray : GColorDarkGray;
  g_theme.accent = g_settings.accent;
  g_theme.accent_dark = prv_shift(g_settings.accent, -1);
  g_theme.accent_light = prv_shift(g_settings.accent, 1);
#else
  // Text can't be grey on a 1-bit screen; greys here are fill patterns.
  g_theme.muted = g_theme.fg;
  g_theme.accent = g_theme.fg;
#endif
}

void settings_load(void) {
  if (persist_read_data(PERSIST_SETTINGS, &g_settings, sizeof(g_settings)) != sizeof(g_settings)) {
    g_settings = (Settings){ .accent = GColorVividCerulean, .ready = 1 };
    const char *locale = i18n_get_system_locale();
    g_settings.lang = strncmp(locale, "cs", 2) == 0 || strncmp(locale, "sk", 2) == 0;
  }
  prv_apply_theme();
}

void settings_save(const Settings *settings) {
  if (memcmp(settings, &g_settings, sizeof(g_settings)) == 0) return;
  g_settings = *settings;
  persist_write_data(PERSIST_SETTINGS, &g_settings, sizeof(g_settings));
  prv_apply_theme();
}

void copy_text(char *dst, const char *src, size_t size) {
  size_t n = strlen(src);
  if (n >= size) {
    n = size - 1;
    while (n && (src[n] & 0xC0) == 0x80) n--;
  }
  memmove(dst, src, n);
  dst[n] = '\0';
}
