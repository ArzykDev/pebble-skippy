# Skippy

A voice assistant for Pebble watches with a microphone and SDK 4.44: Pebble
Time 2, Pebble Round 2 and Pebble 2 Duo. Hold a button, ask, and a stone
skipping over water brings the answer.

You bring your own key for Anthropic, OpenRouter, Google Gemini, OpenAI or any
OpenAI-compatible server. The Pebble app turns your speech into text, usually
through its cloud service, and the text goes from your phone straight to that
provider, along with the list of your plugins and tools and what they and the
watch report. There is no Skippy server.

## What it does

- Short answers in the language you ask in, with a web search when the provider
  offers one
- Currency (daily rates from [Frankfurter](https://frankfurter.dev)), unit and
  other calculations, shown in large type
- Timers, alarms and reminders that ring on the watch without the phone; alarms
  and reminders also show in the timeline
- [Plugins](https://developer.repebble.com/guides/plugins/preview/) installed in
  the Pebble app: what they know and what they can do, such as lights and locks
  in Home Assistant or new tasks in Todoist. Unlocking, deleting,
  sending, paying and opening a garage door or a gate wait for a button on the
  watch. A door is known by its Czech or English name, such as "vrata" or
  "gate". Blinds and other scenes and automations run at once
- Your own [MCP servers](https://modelcontextprotocol.io), tool by tool. The same
  risky things wait for a button on the watch
- Cards for the weather now, over several days or by the hour, for the calendar,
  and for any other list or value the model finds worth showing, such as which
  lights are on
- A home screen with what is due next and the last answer. The app menu shows what is
  due next under Skippy's name, and a timer counts down there
- Follow-up questions for five minutes, then a fresh start
- Three looks (Stone, Bars, Sphere), accent colour and dark mode taken from the
  watch, interface in English and Czech

## Setting it up

1. Open Skippy's settings in the Pebble app, pick a provider and paste its key.
2. In the Pebble app's settings, open Speech Recognition and set Spoken Language
   to the language you speak.
3. Put Skippy on a Quick Launch button. Holding it starts listening at once.
   Press Select when you have finished speaking; the watch stops by itself after
   15 seconds.
4. For your home and tasks, install the Home Assistant and Todoist plugins from
   the Pebble app store and set them up. The Pebble app asks before Skippy first
   controls something. Reading does not always ask.

The key, the sign-ins of MCP servers and the last conversation are stored
unencrypted on the phone, inside the Pebble app.

## MCP servers

Add a server under MCP servers in Skippy's settings with its address. If it wants a
token or headers of its own, fill them in too. Then switch on the tools you want. A
server with up to 20 tools starts with all of them on, a larger one with none,
because every tool that is on is described to the model with every question.

If the server wants you to sign in through the browser, leave the token empty and
Skippy shows the steps. The browser ends on a `localhost` page that does not load.
That is expected: copy its whole address and paste it into Skippy's settings. The
address works once and only together with what Skippy has stored, so it is of no use
to anyone else. Skippy renews the sign-in by itself, and offers to sign in again
when the service has ended it. Removing a server deletes its sign-in from the phone.
To end it at the service as well, look for connected apps in your account there.

Two servers to start with:

- Todoist, `https://ai.todoist.net/mcp`, can read and finish tasks, which its plugin
  cannot do. Useful tools are Find Tasks By Date, Find Tasks, Add Tasks, Complete
  Tasks and Reschedule Tasks. Instead of signing in through the browser you can use
  the token from todoist.com under Settings, Integrations, Developer.
- Rohlík, `https://mcp.rohlik.cz/mcp`, searches the shop and fills the cart. Its terms
  allow this only for your own shopping.

What does not work: the old HTTP+SSE transport, services that sign in only apps they
know or only when a tool is used, tools that ask something back, and pictures in
replies. The model gets at most 120 tools in total, the plugins first. The list of a
server's tools is read again once a day. To change an address or a token, remove the
server and add it again.

## Building

Needs the [Pebble SDK](https://developer.repebble.com/sdk/) and Node.js for the
tests.

```sh
pebble build
npm test
pebble install --emulator emery
pebble install --cloudpebble    # a real watch
```

[docs/design.md](docs/design.md) has the decisions, the messages between watch
and phone, and what comes next.

## Icons

The money, clock, calendar, weather and check mark pictures are system icons from
[PebbleOS](https://github.com/coredevices/PebbleOS), most of them converted to PDC
from the SVG sources in `resources/icon-src/`. `bar_snooze.png` and `bar_dismiss.png` come from
[Bobby](https://github.com/pebble-dev/bobby-assistant). Both projects are under
Apache-2.0. Everything else is under the [MIT licence](LICENSE).
