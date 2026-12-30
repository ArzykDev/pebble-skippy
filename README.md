# Skippy

<img src="store/emery_1_ask.gif" alt="Skippy on a Pebble Time 2 answers whether it will be nice this weekend" width="200">

A voice assistant for Pebble watches with a microphone and firmware 4.44 or later:
Pebble Time 2, Pebble Round 2 and Pebble 2 Duo. Hold a button, ask, and a stone
skipping over water brings the answer.

You bring your own key for Anthropic, OpenRouter, Google Gemini, OpenAI or any
OpenAI-compatible server. The Pebble app turns your speech into text, by default
through a cloud service, and the text goes from your phone straight to that
provider, along with the list of your plugins and tools and what they and the
watch report. Plugins and MCP servers get what you ask them for. There is no Skippy
server. The [privacy policy](PRIVACY.md) has all of it.

Tried on a Pebble Time 2 with an iPhone. The other two watches have only been tried
in the emulator, and Android not at all.

## What it does

- Short answers in the language you ask in, with a web search when the provider
  offers one (Google only for keys with billing)
- Currency (daily rates from [Frankfurter](https://frankfurter.dev)), unit and
  other calculations, shown in large type
- Timers, alarms and reminders that ring on the watch without the phone; alarms
  and reminders also show in the timeline
- [Plugins](https://developer.repebble.com/guides/plugins/preview/) installed in
  the Pebble app: what they know and what they can do, such as lights and locks
  in Home Assistant or new tasks in Todoist
- Your own [MCP servers](https://modelcontextprotocol.io), tool by tool
- Risky things wait for a button on the watch: unlocking, deleting, sending, paying,
  and opening a garage door or a gate. Skippy goes by the names of tools, actions
  and doors, in English and for doors also in Czech ("gate", "vrata"), so it can miss
  one with an unusual name. With the Home Assistant plugin, blinds and other scenes and
  automations run at once; over an MCP server, moving blinds and locking a door can ask
  too
- Cards for the weather now, over several days or by the hour, for the calendar,
  and for any other list or value the model finds worth showing, such as which
  lights are on
- A home screen with what is due next and the last answer. Up and Down pick a card, and
  Select offers to cancel it or shows the answer again. The app menu shows what is due
  next under Skippy's name, and a timer counts down there
- Follow-up questions for five minutes, then a fresh start
- Three looks (Stone, Bars, Sphere), accent colour and dark mode taken from the
  watch, interface in English and Czech

## Setting it up

1. Open Skippy's settings in the Pebble app, pick a provider, paste its key and press
   Test. The first time, the Pebble app has to allow the connection: tap Review in the
   bar that appears, or the shield at the top right.
2. Open Skippy on the watch, press Select and ask. Press Select again when you have
   finished speaking; the watch stops by itself after 15 seconds.
3. If it mishears you, open Speech Recognition in the Pebble app's settings and set
   Spoken Language to the language you speak. With Skippy on a Quick Launch button,
   holding that button starts listening at once (Settings, Watch, Quick Launch, one of
   the Hold buttons).
4. For your home and tasks, install the Home Assistant and Todoist plugins from
   the Pebble app store and set them up. The Pebble app asks before Skippy first
   controls something. Reading does not always ask.

The key, the sign-ins of MCP servers and the last conversation are stored
unencrypted on the phone, inside the Pebble app, and the phone's backup may contain
them.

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
- Rohlík, a Czech online grocery, `https://mcp.rohlik.cz/mcp`, searches the shop and
  fills the cart. Its terms allow this only for your own shopping.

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

[docs/design.md](docs/design.md) has the decisions and the messages between watch
and phone. `store/` has the text and pictures for the appstore.

## Licence

The star, money, clock, calendar, weather, check mark, snooze and dismiss pictures are
system icons from [PebbleOS](https://github.com/coredevices/PebbleOS), under the
[Apache License 2.0](LICENSE-APACHE). The first five were changed: they are converted to
PDC from the SVG sources in `resources/icon-src/`. Everything else, also `home.svg`, is
under the [MIT licence](LICENSE).
