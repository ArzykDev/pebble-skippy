// Puts the watch's alarms and reminders into the timeline. The watch sends its whole list after
// every change and at every start, so whatever was missed is put right the next time.
const settings = require('./settings');
const storage = require('./storage');

const RETRY_MS = 5000;
// A pin whose time is this close is left alone: it is ringing rather than cancelled.
const RINGING_S = 60;
const ICONS = { 2: 'ALARM_CLOCK', 3: 'NOTIFICATION_REMINDER' };
const TEXTS = {
  en: { 2: ['Alarm', 'Cancel alarm'], 3: ['Reminder', 'Cancel reminder'] },
  cs: { 2: ['Budík', 'Zrušit budík'], 3: ['Připomínka', 'Zrušit připomínku'] }
};

let clocks = '';
let retry = null;

function makePin(line, lang) {
  const [id, kind, when, label] = line.split('\t');
  const [name, cancel] = TEXTS[lang][kind];
  return {
    // The id of a deleted pin can't be used again, and the watch does reuse its own.
    id: `${id}-${Date.now()}`,
    time: new Date(when * 1000).toISOString(),
    layout: Object.assign(
      { type: 'genericPin', title: label || name, tinyIcon: `system://images/${ICONS[kind]}` },
      label ? { subtitle: name } : {}
    ),
    // "Remove", which every pin has, only hides it. main.c takes the code apart again.
    actions: [{ type: 'openWatchApp', title: cancel, launchCode: ((when << 8) | id) >>> 0 }]
  };
}

function update(permission) {
  const lines = clocks.split('\n').filter((line) => /^\d+\t[23]\t\d+\t/.test(line));
  const pinned = storage.read('pins') || {};
  const soon = Date.now() / 1000 + RINGING_S;
  Object.keys(pinned).filter((line) => lines.indexOf(line) < 0).forEach((line) => {
    if (line.split('\t')[2] > soon) Pebble.deleteTimelinePin(pinned[line]);
    delete pinned[line];
  });
  const lang = settings.config().lang;
  const missing = lines.filter((line) => !pinned[line]).map((line) => ({ line: line, pin: makePin(line, lang) }));
  if (permission === 'granted') missing.forEach((item) => { pinned[item.line] = item.pin.id; });
  // Pins that can't be remembered would be added again at every start.
  if (!storage.write('pins', pinned)) return;
  missing.forEach((item) => Pebble.insertTimelinePin(item.pin));
  // Until the user allows it, inserting only makes the Pebble app ask and the pin is lost.
  if (missing.length && permission === 'prompt') retry = setTimeout(check, RETRY_MS);
}

function check() {
  clearTimeout(retry);
  if (!Pebble.insertTimelinePin) return;
  const known = Pebble.permissions && Pebble.permissions.query;
  (known ? Pebble.permissions.query('Timeline') : Promise.resolve('granted')).then(update)
    .catch((error) => console.log(`Timeline: ${error.message || error}`));
}

function sync(list) {
  clocks = String(list || '');
  check();
}

module.exports = { sync };
