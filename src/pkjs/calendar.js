// The phone's calendars through the Pebble app's calendar plugin, with a list as a card.
const dates = require('./dates');
const link = require('./link');
const plugins = require('./plugins');

const SOURCE = 'calendar/event';
const ICON_CALENDAR = 5;
const LIST = 3;
const MAX_ROWS = 8;
const WINDOW_MS = 7 * 24 * 3600 * 1000;

const TEXTS = {
  en: { looking: 'Checking the calendar', allDay: 'all day', until: 'to', today: 'Today', soon: 'Coming up', more: (count) => `${count} more` },
  cs: { looking: 'Dívám se do kalendáře', allDay: 'celý den', until: 'do', today: 'Dnes', soon: 'Nejbližší události', more: (count) => `a další (${count})` }
};

const definition = {
  name: 'get_calendar',
  description: 'Events in the user\'s calendars that have not ended yet, for the next 7 days. It can only read.',
  schema: {
    type: 'object',
    properties: {
      day: { type: 'string', description: 'Only this day, YYYY-MM-DD. Leave out for all 7 days, also when looking for one event.' },
      show_list: { type: 'boolean', description: 'true to list the events on the watch, when the user asked what is on. false when they asked about one event.' }
    },
    required: ['show_list'],
    additionalProperties: false
  }
};

function parse(instance) {
  const property = (name, shape) => ((instance.properties[name] || {})[shape] || {});
  const allDay = property('all_day', 'boolean').value === true;
  const start = property('starts_at', 'timestamp').value * 1000;
  const end = property('ends_at', 'timestamp').value * 1000;
  // An all-day event runs from midnight to midnight in UTC, wherever the phone is.
  const moment = (ms) => {
    const date = new Date(ms);
    return allDay ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12) : date;
  };
  return {
    name: property('name', 'longText').text || property('name', 'shortText').text || '?',
    place: property('location', 'longText').text || '',
    calendar: property('calendar', 'shortText').text || '',
    allDay: allDay,
    start: moment(start),
    end: moment(Math.max(start, end - 1))
  };
}

const isOn = (event, day) => dates.localDay(event.start) <= dates.localDay(day) && dates.localDay(event.end) >= dates.localDay(day);

function describe(event) {
  const when = event.allDay
    ? `${dates.localDay(event.start)}${dates.localDay(event.end) === dates.localDay(event.start) ? '' : ` to ${dates.localDay(event.end)}`} all day`
    // One millisecond was taken off the end to keep midnight in the day before.
    : `${dates.localTime(event.start)} to ${dates.localTime(new Date(event.end.getTime() + 1))}`;
  return `- ${dates.weekday(event.start, 'en')} ${when}: ${event.name}${event.place && `, at ${event.place}`}${event.calendar && ` [${event.calendar}]`}`;
}

function makeCard(events, day, lang) {
  const texts = TEXTS[lang];
  const first = dates.localDay(day || new Date());
  const rows = events.slice(0, MAX_ROWS).map((event) => {
    const starts = dates.localDay(event.start);
    let time = event.allDay ? '' : dates.clockTime(event.start);
    // Its start would read as a time on the listed day.
    if (starts < first && time) time = dates.localDay(event.end) === first ? `${texts.until} ${dates.clockTime(new Date(event.end.getTime() + 1))}` : '';
    const name = day || starts <= first ? '' : dates.weekday(event.start, lang).slice(0, lang === 'cs' ? 2 : 3);
    return `${[name, time].filter(Boolean).join(' ') || texts.allDay}\t${link.shorten(event.name.replace(/\s+/g, ' '), 48)}\n`;
  });
  if (events.length > MAX_ROWS) rows.push(`\t${texts.more(events.length - MAX_ROWS)}\n`);
  const title = day ? dates.dayName(day, lang) || texts.today : texts.soon;
  return { CARD: LIST, CAPTION: title.charAt(0).toUpperCase() + title.slice(1), ROWS: rows.join('') };
}

function run(args, ctx) {
  const day = dates.parseDay(args.day);
  ctx.status(TEXTS[ctx.lang].looking, '', ICON_CALENDAR);
  return plugins.read(SOURCE, null, ['name', 'location', 'starts_at', 'ends_at', 'all_day', 'calendar'], ctx).then((instances) => {
    if (!instances.length) {
      return { content: 'The Pebble app gave no events at all: there are none in the next 7 days, or it has no access to the calendars on the phone.' };
    }
    const events = instances.map(parse).filter((event) => event.start > 0 && (!day || isOn(event, day)));
    // The window ends at this time of day, so its last day is only partly in it.
    const limit = new Date(Date.now() + WINDOW_MS);
    const unread = day && dates.localDay(day) >= dates.localDay(limit)
      ? `\nNothing that starts after ${dates.localTime(limit)} can be read here: tell the user that this day is not known in full.` : '';
    if (!events.length) return { content: `Nothing is in the calendar for that time.${unread}` };
    return {
      content: events.map(describe).join('\n') + unread,
      card: args.show_list ? makeCard(events, day, ctx.lang) : undefined
    };
  });
}

module.exports = Object.assign({ source: SOURCE, run: run }, definition);
