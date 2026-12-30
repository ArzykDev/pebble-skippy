# Skippy: design

A voice assistant watchapp for Pebble. The watch draws and keeps time; PebbleKit
JS on the phone talks to the model the user picked, with the user's own key.
There is no server of ours.

## Decisions

- **Look:** a pebble on water (Stone) is the assistant. Bars and Sphere are
  alternatives in settings. Accent colour and dark mode follow the watch's own
  settings and can be overridden.
- **Voice:** Pebble dictation (`dictation_session_*`, confirmation and error
  dialogs off) with the system's own recording screen, on every watch.
- **No look of our own while the watch records.** 0.4 had one, a layer over the
  system's voice window. It hid the system's microphone sign, depended on where the
  firmware puts that window, and could cost the voice itself: the system packs
  the sound at a lower priority than the app, so an app that draws all the time
  loses it. On a Pebble Time 2, 26 ms of drawing every 33 ms lost half of the
  sound, 15 ms every 66 ms none. Emulators lose none and hide this.
- **Raw microphone:** not used. It would need a second service that turns speech
  into text (Claude takes no audio), and the system draws a banner over the app.
  The sound itself arrives whole on a Pebble Time 2 with an iPhone.
- **Launch:** holding a quick-launch button starts listening at once. A tap or
  the launcher opens the home stack.
- **Home stack:** running timers and whatever is due within 15 minutes, then the
  last answer for 10 minutes, then later alarms, reminders and the next system
  alarm; the assistant waits below.
- **Conversation:** a follow-up within 5 minutes continues it, then it starts
  fresh. No history screen.
- **Timers and alarms live on the watch**, so they ring without the phone.
- **PebbleOS first:** what the system already has a place for goes there. Alarms
  and reminders are also pins in the timeline; Skippy still does the ringing. Its row
  in the launcher (app glance) says what is due next. The launcher counts timers down
  and moves on to the next item by itself, so Skippy writes the row only when it closes.
  After a change of time zone the hour there is the old one until Skippy is opened again.
- **Plugins:** every action of every installed plugin is a tool, and one tool
  reads their sources. Nothing is written for a particular plugin except the
  weather and calendar cards.
- **MCP servers:** the user adds one with a token, headers or a sign-in through the
  browser, and picks the tools.
  Every tool costs input tokens with each question (all of Todoist's about
  15,000), so a server with more than 20 starts with none on. The client speaks the
  protocol of 2026-07-28, without a handshake, and falls back to `initialize` and
  sessions for the versions before it. A server is saved only once it has answered.
  Back stops waiting for a tool, but a server of an older version still finishes it.
- **Sign-in through the browser** (OAuth 2.1 as in MCP's authorization spec of
  2026-07-28) works without a server of ours. `Pebble.oauth` is only for plugins, so
  the browser ends on `http://localhost/skippy`, which does not load, and the user
  copies that address into the settings page. Skippy registers itself with the
  service as a public client, with PKCE. The random values come from the settings
  page, because pkjs has no good source of them. What waits to be finished is
  stored, because the settings page closes together with Skippy on the watch. A token
  is renewed only after a 401, one renewal at a time, and stored before it is used:
  with Todoist a refresh token works once, and using it again ends the sign-in. All
  of it needs https, so a server at home without it can only have a token.
- **Rohlík** (a Czech online grocery, tried on 2026-12-30) registers such a client only
  with a `localhost` address, gives it a refresh token that can be used again, and
  access for 8 hours.
- **Removing a server** deletes its sign-in from the phone only. Skippy does not revoke
  it at the service, and the README says where to do that.
- **Cards** come from tools: weather, calendar, clock, currency and calculation
  bring their own. For everything else the model has `show_card`, a list or one
  large value. That call carries the text as well and ends the answer, so a card
  costs no extra round to the provider.
- **Answers are streamed** by the provider and put together on the phone, which shows
  only the finished text. An Android phone gives up a connection that is silent for ten
  seconds, and a model that thinks first is silent for longer. A server that refuses
  `stream` is asked again without it. A slow MCP tool can still run into the ten seconds.
- **Reading has a limit:** after 100,000 characters from tools in one question, the rest
  of the results are cut to 1000 bytes each and the model is told so. A mailbox or a
  large home would otherwise cost the user real money with each round.
- **Risky actions** wait for a button on the watch: those the plugin marks with
  `requiresConfirmation` and those with a verb like unlock, delete, send, share or pay
  in the name. The watch shows the arguments as they will be sent: who gets it and how
  much first, then the short ones. `destructive` alone does not ask: Home Assistant
  marks every scene with it. Garage doors and gates ask too. Home Assistant opens them
  like blinds and does not say which is which, so before anything opens `gates.js` looks
  up the devices and goes by their names and rooms. The Pebble app hands over 200 at
  most; in a larger home, or when they cannot be read, it asks about everything that is
  not known to be harmless. Turning a lock off unlocks it, so that asks as well.
- **Risky MCP tools** go by the same verbs, also in an argument at any depth that says
  what to do (`action: "delete"`). One that controls things also asks when it is named
  after a door or gate or is given a lock, door, gate or cover. A tool that only runs
  other tools goes by the name of the one inside. `destructiveHint` alone does not ask,
  because Todoist has it on finishing a task. An id in the question is replaced with the
  name it had in an earlier reply.
- **Watches:** emery (Time 2) first, gabbro (Round 2) and flint (2 Duo) from the
  same code. The older microphone watches could follow. No aplite (no mic).
- **Languages:** interface in Czech and English; answers in the language spoken.

## Milestones

1. **0.1** dictation, model providers, timers/alarms/reminders, currency and
   calculation widgets, web search where the provider has it, settings page.
2. **0.2** Pebble plugins as tools (Home Assistant, Todoist, calendar, weather),
   calendar and weather cards, confirmation screen. **0.2.1** forecast for several
   days or hours, cards the model fills in itself.
3. **0.3** own MCP servers, also for reading and finishing Todoist tasks, which
   the plugin cannot do. Sign-in with a token or headers.
4. **0.4** recording starts without a delay, and the stone takes less work to
   draw. An own listening screen was tried and taken out again in **0.4.2**.
5. **0.5** sign-in through the browser for MCP servers, tested with Rohlík and Todoist.
   **0.5.1** no more boxes for characters the watch lacks, and a calmer screen while
   tools run.
6. **0.6** what is due next in the launcher. Says so when speech recognition is not
   available or the system has dropped a recording, keeps a recording when a later alarm
   is closed, and no longer loses a timer that ends just as Skippy closes or rings a
   short one late when it is repeated. **0.6.1** an alarm waits until a recording is over.
7. **1.0** the first in the appstore. Streaming, 12-hour clocks, a first start that says
   what to do, more actions that ask first, a privacy policy.

## Watch states

`HOME -> LISTEN -> THINK <-> ACT -> ANSWER | ERROR`, with CONFIRM over THINK, ACT or
ANSWER while the phone waits for a yes: Up is yes, Down is no, Back cancels the
whole question.

On HOME, Up and Down go round in a circle: the stone, then the cards from the first
to the last. With the stone in sight Select talks. On a card the stone is gone, the
card is in the middle beside the Select button, and a half circle at the edge says,
as in the system's notifications, that Select opens it: a timer, an alarm or a
reminder can be cancelled, the last answer is shown again. The selection stays with
its card when the order changes, and the stone comes back when the card is gone. The
next alarm of the watch itself is only shown and passed over. A tap on a small card
selects it, on the large one opens it, and elsewhere brings the stone back. Nothing
needs a tap.

When something rings, Up starts a timer over and lets an alarm or a reminder come
back in five minutes, Select silences it and Down ends it. Back snoozes an alarm, as
in the system's alarm window, and ends a timer or a reminder. What comes back is said
on a full screen for two seconds. When Skippy was only started to ring, it closes
after that, or at once with Back; any other button goes to HOME and stays there, so
that the alarm can be cancelled.

LISTEN is the system's voice window. Select ends the recording. So do 15 seconds,
and on firmware newer than 4.48.4 also two seconds of silence.

Once the phone has reported that something is missing (`READY` 0), HOME says to set
Skippy up in the Pebble app, and Select says where instead of listening.

Back cancels a running request. After a hold launch, Back on an answer or an
error leaves the app; otherwise it returns to HOME. Except on a card, Select
means "talk", and on an error it asks the same question again where that can help.

## Messages

AppMessage dictionaries, one message at a time, each queued until the previous
one was acknowledged. `OP` says what it is. `SEQ` is the question's number; the
watch raises it for each question and both sides drop messages for an old one.
All strings are UTF-8. The watch's text fonts have Latin letters and few signs, not even
`×`, so `link.js` replaces what they lack by something that says the same (`1x`,
`CO2`, `°C`). Emoji and other scripts go through unchanged: the system has fonts of
their own for emoji, and a language pack may bring a script.
The prompt also asks the model for plain characters, for symbols that have no such
replacement.

Watch to phone:

| OP | Name | Fields |
|---|---|---|
| 1 | ASK | `SEQ`, `TEXT` the transcript, `CLOCKS` see below, `HOURS12` 1 when the watch has a 12-hour clock |
| 2 | CANCEL | `SEQ` |
| 3 | CLOCK_RESULT | `SEQ`, `KIND` 0 ok, 1 time already passed, 2 list full, 3 no such item |
| 4 | CLOCKS | `CLOCKS` see below; at every start and after every change |
| 5 | CONFIRM_RESULT | `SEQ`, `ID` from CONFIRM, `KIND` 1 yes, 0 no |

`CLOCKS` lists what is set, one per line: `id<TAB>kind<TAB>unix seconds<TAB>label`.
Kinds: 1 timer, 2 alarm, 3 reminder. Empty string when nothing is set.

Phone to watch:

| OP | Name | Fields |
|---|---|---|
| 10 | SETTINGS | `ORB` 0 stone, 1 bars, 2 sphere; `ACCENT` 0xRRGGBB; `DARK` 0/1; `LANG` 0 English, 1 Czech; `READY` 1 when the chosen provider can be asked (key or own address, and a model) |
| 11 | STATUS | `SEQ`, `KIND` 1 thinking, 2 acting; `ICON` 0 none, 1 money, 2 calculation, 3 clock, 4 search, 5 calendar, 6 weather, 7 home; `TEXT` what (max 40 bytes), `DETAIL` where (max 40 bytes) |
| 12 | ANSWER | `SEQ`, `MORE` 1 when the text is still being written; `TEXT` (max 1000 bytes, may be empty with `MORE` or a card), `CARD` 0 none, 1 value, 2 countdown, 3 list, 4 forecast; `CAPTION` (max 40 bytes), `VALUE` (max 20 bytes), `UNIT` (max 16 bytes), `ICON` weather beside the value, `WHEN` unix seconds for a countdown |
| 13 | ERROR | `SEQ`, `KIND` 1 not set up, 2 no internet, 3 key refused, 4 out of credit or rate limited, 5 provider error, 6 took too long, 7 the model refused, 8 allow the connection on the phone; `TEXT` optional detail (max 100 bytes) |
| 14 | CLOCK_ADD | `SEQ`, `KIND` 1/2/3, `WHEN` unix seconds, `DURATION` seconds (timers), `TEXT` label (max 45 bytes) |
| 15 | CLOCK_REMOVE | `SEQ`, `ID` item id, or 0 for all of `KIND` (0 = every kind) |
| 16 | CONFIRM | `SEQ`, `ID` number of this confirmation, `TEXT` the question (max 40 bytes), `DETAIL` what it is about (max 160 bytes) |

- The phone sends SETTINGS when its JavaScript starts and after every change.
  The watch holds an ASK until SETTINGS arrived once, because messages sent
  before the JavaScript runs are lost.
- The watch answers each CLOCK_ADD and CLOCK_REMOVE with one CLOCK_RESULT; the
  phone sends one at a time and waits for it (5 s).
- STATUS 2 stays until something new arrives, also while the model thinks about what
  the tool returned. Most tools are so quick that their name would only flash. After a
  request to the user (allow it on the phone, yes or no) STATUS 1 takes it away.
- ANSWER comes with `MORE` for each card, as soon as a tool produced it, and
  once more with the finished text and the last card.
- The rows of a list are the first lines of `TEXT`: `left<TAB>name`, or
  `left<TAB>name<TAB>value` with the value at the right edge; `left` is a time or
  empty.
- The rows of a forecast likewise: `day or hour<TAB>picture<TAB>high/low`, for hours
  without `/low`. The picture has the numbers of `ICON`. Up to five stand side by
  side (four hours on a 12-hour watch), more than three with small pictures; a longer
  forecast is a list.
- `ICON` in ANSWER: 1 sun, 2 partly cloudy, 3 cloudy, 4 light rain, 5 heavy rain,
  6 light snow, 7 heavy snow, 8 rain and snow, 9 unknown.
- The phone waits 30 s for CONFIRM_RESULT, then tells the model there was no
  answer. The next message from the phone closes the question on the watch. The
  watch ignores its buttons for the first half second, because the press may have
  been meant for what was there before.
- The phone gives up after 75 s, the watch after 90 s.
- CLOCKS has the whole list, and the phone brings the timeline in line with it.
  A pin's "cancel" action opens the app with a launch code: the item's time
  shifted left by 8 bits, plus its id. "Remove", which the Pebble app adds
  to every pin, only hides the pin. A change made just before Skippy closes, or
  without the phone, reaches the timeline at the next start.

## Phone side

```
src/pkjs/index.js      Pebble events, one running question, settings page messages
src/pkjs/link.js       AppMessage queue, byte-safe text limits
src/pkjs/mcp.js        MCP client, the user's servers and their tools
src/pkjs/oauth.js      sign-in through the browser for MCP servers
src/pkjs/storage.js    localStorage as JSON
src/pkjs/settings.js   settings, follows the watch's accent, dark mode, language
src/pkjs/agent.js      conversation store and the model/tool loop
src/pkjs/providers.js  provider table (URL, default model, quirks)
src/pkjs/anthropic.js  adapter: Anthropic Messages API
src/pkjs/gemini.js     adapter: Google's Interactions API
src/pkjs/openai.js     adapter: Chat Completions (OpenRouter, OpenAI, custom)
src/pkjs/tools.js      own tools, and all tools on offer for a question
src/pkjs/plugins.js    actions and sources of installed plugins as tools, permissions
src/pkjs/gates.js      which garage doors and gates an action would open
src/pkjs/card.js       show_card, the model's own list or value
src/pkjs/weather.js    weather tool and card, from the plugin that serves it
src/pkjs/calendar.js   calendar tool and card, likewise
src/pkjs/dates.js      day and time formats
src/pkjs/pins.js       alarms and reminders in the timeline
src/pkjs/calc.js       arithmetic parser
src/pkjs/http.js       XHR with a real timeout
config.html            settings page, bundled in the app
```

JavaScript limits: ES2015 syntax only (no async/await, object spread, `?.`,
`??`). On the iPhone there is no fetch, URL, TextEncoder or crypto; XHR delivers
the whole body at once and ignores `timeout`. `localeCompare` breaks in the
emulator.

Keys are stored in the app's own localStorage on the phone, unencrypted, and are
only sent to the chosen provider. The settings page only ever learns that a key
is set. The same goes for MCP servers: their address and headers stay on the phone
side, and the page gets the host name. Of a sign-in the page gets only the address to
open, and it hands back the one the browser ended on.

## Settings page messages

Page to phone (`Pebble.sendMessage("pkjs", …)`), each answered:

| Message | Answer |
|---|---|
| `{type:"get"}` | the state below |
| `{type:"set", values:{…}}` | the state after saving; keys: `provider`, `model`, `baseUrl`, `orb`, `accent`, `theme`, `lang`, `about`, `search` |
| `{type:"setKey", provider, key}` | the state (empty key removes it) |
| `{type:"models"}` | `{models:[{id,name}]}` or `{error}` |
| `{type:"test"}` | `{ok:true, text, noSearch}` or `{error}`; `noSearch` only when Gemini refused to search |
| `{type:"addServer", name, url, token, headers, random}` | the state once the server has listed its tools, or with `signIn` when it wants a sign-in through the browser, or `{error}`; `headers` is text, one `Name: value` to a line; `random` is 96 hex digits |
| `{type:"signIn", server, random}` | the same for a server that is already there and `signedOut` |
| `{type:"finishSignIn", address}` | the state once the server has listed its tools, or `{error}`; `address` is where the browser ended |
| `{type:"cancelSignIn"}` | the state |
| `{type:"setTools", server, tools:{name:bool}}` | the state |
| `{type:"removeServer", server}` | the state |

State: `{provider, providers:[{id,name,defaultModel,suggestions:[{id,note}],hasKey,needsUrl,keyUrl,canSearch}], model, baseUrl, orb, accent, theme, lang, about, search, searchRefused, following:{accent,dark,lang}, plugins:[name], servers:[{id,name,host,signedOut,tools:[{name,title,hint,on}]}], signIn:{id,name,host,url}}`

- `provider`: `anthropic`, `openrouter`, `gemini`, `openai`, `custom`; `model` and
  `baseUrl` belong to the chosen provider and are stored per provider.
- `orb`: `stone`, `bars`, `sphere`. `accent`: `pebble` or `#RRGGBB`. `theme`:
  `pebble`, `light`, `dark`. `lang`: `auto`, `cs`, `en`.
- `about`: up to 500 characters the user wants the assistant to know (home town,
  currency, units). It goes into the system prompt.
- `searchRefused`: Gemini searches only for keys with billing and says so just by
  refusing the question. Skippy then asks again without the search, leaves the search
  out for an hour and says so on the page. The test and a new key start over.
- `signIn` is the sign-in that waits to be finished, or null; `id` and `host` are the
  server's.
- `following` is what "follow Pebble" currently resolves to.
