#include "msg.h"
#include "app.h"
#include "clock.h"

#define INBOX 1400
#define OUTBOX 1700
#define ANSWER_MS 90000
#define PHONE_JS_MS 12000
#define RETRIES 2

enum { OP_ASK = 1, OP_CANCEL, OP_CLOCK_RESULT, OP_CLOCKS, OP_CONFIRM_RESULT,
       OP_SETTINGS = 10, OP_STATUS, OP_ANSWER, OP_ERROR, OP_CLOCK_ADD, OP_CLOCK_REMOVE, OP_CONFIRM };

static MsgHandlers s_handlers;
static int32_t s_seq;
static bool s_js_ready;   // the phone's JavaScript has spoken; before that messages get lost
static bool s_waiting;    // a question is open
static bool s_sending;
static bool s_set_clock;
static int s_retries;
static AppTimer *s_timeout;
static char s_question[512];

// What still has to go out. One slot each is enough: a new question replaces the old one, and
// the phone waits for a clock result before it sends the next clock message.
static bool s_send_ask, s_send_cancel, s_send_clocks;
static int s_send_result = -1, s_send_confirm = -1, s_confirm_id;
static int s_sent_op;
static int32_t s_sent_seq;

static void prv_fail(ErrorKind kind, const char *text) {
  if (!s_waiting) return;
  s_waiting = s_send_ask = false;
  if (s_timeout) app_timer_cancel(s_timeout);
  s_timeout = NULL;
  s_handlers.error(kind, text);
}

static void prv_timeout(void *context) {
  s_timeout = NULL;
  prv_fail(s_js_ready ? ERR_SLOW : ERR_NO_PHONE, "");
}

static void prv_expect(uint32_t ms) {
  if (s_timeout) app_timer_cancel(s_timeout);
  s_timeout = app_timer_register(ms, prv_timeout, NULL);
}

static void prv_pump(void) {
  if (s_sending || !s_js_ready) return;
  int op = s_send_result >= 0 ? OP_CLOCK_RESULT : s_send_cancel ? OP_CANCEL : s_send_ask ? OP_ASK
           : s_send_confirm >= 0 ? OP_CONFIRM_RESULT : s_send_clocks ? OP_CLOCKS : 0;
  DictionaryIterator *out;
  if (!op || app_message_outbox_begin(&out) != APP_MSG_OK) return;
  dict_write_uint8(out, MESSAGE_KEY_OP, op);
  // A cancel is for the question before the current number.
  dict_write_int32(out, MESSAGE_KEY_SEQ, op == OP_CANCEL ? s_seq - 1 : s_seq);
  if (op == OP_CLOCK_RESULT) {
    dict_write_uint8(out, MESSAGE_KEY_KIND, s_send_result);
  } else if (op == OP_CONFIRM_RESULT) {
    dict_write_uint8(out, MESSAGE_KEY_KIND, s_send_confirm);
    dict_write_int32(out, MESSAGE_KEY_ID, s_confirm_id);
  } else if (op != OP_CANCEL) {
    static char s_clocks[CLOCK_MAX * (CLOCK_LABEL + 18) + 1];  // 18 for the numbers, tabs and line break
    clock_list(s_clocks, sizeof(s_clocks));
    if (op == OP_ASK) {
      dict_write_cstring(out, MESSAGE_KEY_TEXT, s_question);
      dict_write_uint8(out, MESSAGE_KEY_HOURS12, !clock_is_24h_style());
    }
    dict_write_cstring(out, MESSAGE_KEY_CLOCKS, s_clocks);
  }
  if (app_message_outbox_send() == APP_MSG_OK) {
    s_sending = true;
    s_sent_op = op;
    s_sent_seq = s_seq;
    if (op == OP_CLOCKS) s_send_clocks = false;  // a change from now on has to go out again
  }
}

static void prv_sent(DictionaryIterator *iter, void *context) {
  s_sending = false;
  s_retries = 0;
  if (s_sent_op == OP_CLOCK_RESULT) s_send_result = -1;
  if (s_sent_op == OP_CANCEL) s_send_cancel = false;
  if (s_sent_op == OP_CONFIRM_RESULT) s_send_confirm = -1;
  if (s_sent_op == OP_ASK && s_send_ask && s_sent_seq == s_seq) {
    s_send_ask = false;
    prv_expect(ANSWER_MS);
  }
  prv_pump();
}

static void prv_retry(void *context) {
  prv_pump();
}

static void prv_not_sent(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  s_sending = false;
  if (s_sent_op == OP_CLOCKS) s_send_clocks = true;
  if (s_retries++ < RETRIES) {
    app_timer_register(500, prv_retry, NULL);
    return;
  }
  s_retries = 0;
  s_send_result = s_send_confirm = -1;
  s_send_cancel = false;
  prv_fail(ERR_NO_PHONE, "");
}

static int32_t prv_int(DictionaryIterator *iter, uint32_t key) {
  Tuple *t = dict_find(iter, key);
  if (!t || (t->type != TUPLE_INT && t->type != TUPLE_UINT)) return 0;
  return t->length == 1 ? t->value->uint8 : t->length == 2 ? t->value->uint16 : t->value->int32;
}

static const char *prv_str(DictionaryIterator *iter, uint32_t key) {
  Tuple *t = dict_find(iter, key);
  return t && t->type == TUPLE_CSTRING && t->length ? t->value->cstring : "";
}

static void prv_received(DictionaryIterator *iter, void *context) {
  int op = prv_int(iter, MESSAGE_KEY_OP);
  if (op == OP_SETTINGS) {
    int32_t accent = prv_int(iter, MESSAGE_KEY_ACCENT);
    Settings settings = {
      .orb = prv_int(iter, MESSAGE_KEY_ORB),
      .dark = prv_int(iter, MESSAGE_KEY_DARK),
      .lang = prv_int(iter, MESSAGE_KEY_LANG),
      .ready = prv_int(iter, MESSAGE_KEY_READY),
      .accent = GColorFromHEX(accent),
    };
    settings_save(&settings);
    s_handlers.settings();
    s_js_ready = true;
    prv_pump();
    return;
  }
  if (!s_waiting || prv_int(iter, MESSAGE_KEY_SEQ) != s_seq) return;
  int kind = prv_int(iter, MESSAGE_KEY_KIND);
  const char *text = prv_str(iter, MESSAGE_KEY_TEXT);
  switch (op) {
    case OP_STATUS:
      s_handlers.status(kind == 2, prv_int(iter, MESSAGE_KEY_ICON), text, prv_str(iter, MESSAGE_KEY_DETAIL));
      break;
    case OP_ANSWER: {
      Card card = { .card = prv_int(iter, MESSAGE_KEY_CARD), .more = prv_int(iter, MESSAGE_KEY_MORE),
                    .set_clock = s_set_clock, .picture = prv_int(iter, MESSAGE_KEY_ICON), .when = prv_int(iter, MESSAGE_KEY_WHEN) };
      copy_text(card.caption, prv_str(iter, MESSAGE_KEY_CAPTION), sizeof(card.caption));
      copy_text(card.value, prv_str(iter, MESSAGE_KEY_VALUE), sizeof(card.value));
      copy_text(card.unit, prv_str(iter, MESSAGE_KEY_UNIT), sizeof(card.unit));
      if (!card.more) {
        s_waiting = false;
        if (s_timeout) app_timer_cancel(s_timeout);
        s_timeout = NULL;
      }
      s_handlers.answer(&card, text);
      break;
    }
    case OP_ERROR:
      prv_fail(kind, text);
      break;
    case OP_CLOCK_ADD:
      s_set_clock = true;
      s_send_result = clock_add(kind, prv_int(iter, MESSAGE_KEY_WHEN), prv_int(iter, MESSAGE_KEY_DURATION), text);
      prv_pump();
      break;
    case OP_CLOCK_REMOVE:
      s_set_clock = true;
      s_send_result = clock_remove(prv_int(iter, MESSAGE_KEY_ID), kind);
      prv_pump();
      break;
    case OP_CONFIRM:
      s_handlers.confirm(prv_int(iter, MESSAGE_KEY_ID), text, prv_str(iter, MESSAGE_KEY_DETAIL));
      break;
  }
}

// The phone stops the JavaScript when it loses the watch, and the question with it.
static void prv_connection(bool connected) {
  if (connected) return;
  s_js_ready = false;
  prv_fail(ERR_NO_PHONE, "");
}

void msg_init(MsgHandlers handlers) {
  s_handlers = handlers;
  app_message_register_inbox_received(prv_received);
  app_message_register_outbox_sent(prv_sent);
  app_message_register_outbox_failed(prv_not_sent);
  app_message_open(INBOX, OUTBOX);
  connection_service_subscribe((ConnectionHandlers){ .pebble_app_connection_handler = prv_connection });
  // Numbers must not repeat between launches: the phone may still hold an old answer.
  s_seq = time(NULL) & 0xFFFFFF;
}

void msg_ask(const char *text) {
  copy_text(s_question, text, sizeof(s_question));
  s_seq++;
  s_waiting = s_send_ask = true;
  s_send_cancel = s_set_clock = false;
  s_send_result = s_send_confirm = -1;
  prv_expect(PHONE_JS_MS + (s_js_ready ? ANSWER_MS : 0));
  prv_pump();
}

void msg_cancel(void) {
  if (!s_waiting) return;
  s_waiting = false;
  if (s_timeout) app_timer_cancel(s_timeout);
  s_timeout = NULL;
  bool never_left = s_send_ask && !s_sending;
  s_send_ask = false;
  s_send_result = s_send_confirm = -1;
  s_seq++;
  s_send_cancel = !never_left;
  prv_pump();
}

void msg_confirm(int id, bool yes) {
  s_confirm_id = id;
  s_send_confirm = yes;
  prv_pump();
}

void msg_clocks(void) {
  s_send_clocks = true;
  // Later, because a change the phone asked for is answered first.
  app_timer_register(0, prv_retry, NULL);
}
