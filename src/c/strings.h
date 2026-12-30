// Every text the watch itself shows, English and Czech.
#pragma once
#include "app.h"

#define S_ASK tr("Ask me anything", "Zeptej se na cokoli")
#define S_SETUP tr("Set me up in the Pebble app", "Nastav mě v aplikaci Pebble")
#define S_LAST_ANSWER tr("Last answer", "Poslední odpověď")
#define S_TIMER tr("Timer", "Časovač")
#define S_ALARM tr("Alarm", "Budík")
#define S_REMINDER tr("Reminder", "Připomínka")
#define S_WATCH_ALARM tr("Watch alarm", "Budík v hodinkách")
#define S_TIMER_DONE tr("Time's up", "Čas vypršel")
#define S_TIMER_AGAIN tr("Timer started again", "Časovač běží znovu")
#define S_SNOOZED tr("Snoozed for 5 minutes", "Odloženo o 5 minut")
#define S_CANCEL_TIMER tr("Cancel timer", "Zrušit časovač")
#define S_CANCEL_ALARM tr("Cancel alarm", "Zrušit budík")
#define S_CANCEL_REMINDER tr("Cancel reminder", "Zrušit připomínku")
#define S_TODAY tr("today", "dnes")
#define S_TOMORROW tr("tomorrow", "zítra")
#define S_IN_MIN tr("in %d min", "za %d min")
#define S_IN_H tr("in %d:%02d h", "za %d:%02d h")

#define S_E_NO_PHONE tr("Phone not connected", "Telefon není připojený")
#define S_E_NO_PHONE_HINT tr("Timers still ring without it.", "Časovače zazvoní i bez něj.")
#define S_E_NO_KEY tr("Not set up yet", "Chybí nastavení")
#define S_E_NO_KEY_HINT tr("Finish it in the Pebble app: Apps, Skippy, Settings.", "Dokonči to v aplikaci Pebble: Apps, Skippy, Settings.")
#define S_E_INTERNET tr("No internet", "Bez internetu")
#define S_E_KEY tr("Key refused", "Klíč neplatí")
#define S_E_KEY_HINT tr("Check it in Skippy's settings.", "Zkontroluj ho v nastavení Skippyho.")
#define S_E_CREDIT tr("Limit reached", "Vyčerpaný limit")
#define S_E_CREDIT_HINT tr("No credit left at your provider, or too many requests.", "Došel kredit u poskytovatele, nebo je moc požadavků.")
#define S_E_PROVIDER tr("Something went wrong", "Něco se pokazilo")
#define S_E_SLOW tr("That took too long", "Trvalo to moc dlouho")
#define S_E_REFUSED tr("I can't help with that", "S tímhle nepomůžu")
#define S_E_ALLOW tr("Allow it on your phone", "Povol to v telefonu")
#define S_E_ALLOW_HINT tr("Pebble app, Apps, Skippy. Then press Select.", "V aplikaci Pebble: Apps, Skippy. Pak stiskni Select.")
#define S_E_DICTATION tr("Didn't catch that", "Nerozuměl jsem")
#define S_E_DICTATION_HINT tr("Press Select to try again, or check the phone's internet.", "Stiskni Select znovu, nebo zkontroluj internet v telefonu.")
#define S_E_VOICE tr("Speech recognition is not available", "Rozpoznávání řeči není k dispozici")
#define S_E_VOICE_HINT tr("Check it in the Pebble app.", "Zkontroluj ho v aplikaci Pebble.")
#define S_E_RETRY tr("Press Select to try again.", "Stiskni Select a zkus to znovu.")

static inline const char *day_name(int weekday) {
  static const char *const EN[] = { "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" };
  static const char *const CS[] = { "ne", "po", "út", "st", "čt", "pá", "so" };
  return tr(EN[weekday], CS[weekday]);
}
