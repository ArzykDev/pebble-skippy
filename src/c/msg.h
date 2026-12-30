// All AppMessage traffic with the phone. The contract is in docs/design.md.
#pragma once
#include <pebble.h>

typedef enum { ICON_NONE, ICON_MONEY, ICON_CALC, ICON_CLOCK, ICON_SEARCH, ICON_CALENDAR, ICON_WEATHER, ICON_HOME, ICON_COUNT } MsgIcon;
typedef enum { CARD_NONE, CARD_VALUE, CARD_COUNTDOWN, CARD_LIST, CARD_FORECAST } CardKind;
typedef enum {
  ERR_NO_PHONE = 0,  // found out by the watch itself, never sent
  ERR_NO_KEY, ERR_INTERNET, ERR_KEY, ERR_CREDIT, ERR_PROVIDER, ERR_SLOW, ERR_REFUSED, ERR_ALLOW,
  ERR_DICTATION = 20, ERR_VOICE,
} ErrorKind;

typedef struct {
  uint8_t card;
  bool more;
  bool set_clock;  // the question set or removed a timer, which has its own card at home
  uint8_t picture;  // of the weather, beside the value; 0 for none
  int32_t when;
  char caption[41];
  char value[21];
  char unit[17];
} Card;

typedef struct {
  void (*settings)(void);
  void (*status)(bool acting, MsgIcon icon, const char *text, const char *detail);
  void (*answer)(const Card *card, const char *text);
  void (*error)(ErrorKind kind, const char *text);
  void (*confirm)(int id, const char *question, const char *detail);
} MsgHandlers;

void msg_init(MsgHandlers handlers);
// Sends a question and makes any earlier one stale.
void msg_ask(const char *text);
void msg_cancel(void);
void msg_confirm(int id, bool yes);
// Tells the phone what is set now, as soon as it listens.
void msg_clocks(void);
