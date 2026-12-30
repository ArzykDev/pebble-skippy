// The forecast from the Pebble app's weather plugin, with a card.
const dates = require('./dates');
const plugins = require('./plugins');

const SOURCE = 'weather/location';
const ICON_WEATHER = 6;
const VALUE = 1;
const FORECAST = 4;
const MAX_DAYS = 8;
const MAX_HOURS = 5;  // side by side on the watch
const HOUR_MS = 3600 * 1000;
// The number of the picture on the watch.
const CODES = ['', 'sun', 'partly_cloudy', 'cloudy', 'light_rain', 'heavy_rain', 'light_snow', 'heavy_snow', 'rain_and_snow', 'unknown'];
const UNKNOWN = 9;

const TEXTS = {
  en: { looking: 'Checking the weather', today: 'today' },
  cs: { looking: 'Zjišťuju počasí', today: 'dnes' }
};

const definition = {
  name: 'get_weather',
  description: 'Weather now, by the hour for today and tomorrow, and by the day for about a week, for the places the user has set in the Pebble app. Shows a card on the watch.',
  schema: {
    type: 'object',
    properties: {
      place: { type: 'string', description: 'Name of the place in its base form. Leave out for the user\'s first place, which is usually home.' },
      day: { type: 'string', description: 'The day that was asked about, or the first of several, YYYY-MM-DD. Leave out for the weather now.' },
      last_day: { type: 'string', description: 'The last day when several were asked about, for example the Sunday of a weekend or the end of the week, YYYY-MM-DD.' },
      from_hour: { type: 'integer', description: 'For a part of today or tomorrow, such as the evening, or when the weather will change: its first hour, 0 to 23, in the place\'s own time. Not together with last_day.' },
      to_hour: { type: 'integer', description: 'Its last hour, 0 to 23. Before from_hour it is on the next day.' }
    },
    required: [],
    additionalProperties: false
  }
};

const nameOf = (instance) => ((instance.properties.name || {}).shortText || {}).text || '';

// shortcut: only places set in the Pebble app, the plugin takes no other; pass the name on when
// subscriptions get parameters.
function find(instances, place) {
  if (!instances.length) throw new Error('There is no forecast: no place is set in the weather settings of the Pebble app, or it has not been downloaded yet.');
  if (!place) return instances[0];
  const wanted = String(place).toLowerCase();
  const found = instances.find((instance) => nameOf(instance).toLowerCase() === wanted) ||
    instances.find((instance) => nameOf(instance).toLowerCase().indexOf(wanted) >= 0);
  if (!found) throw new Error(`There is no forecast for that place here, only for: ${instances.map(nameOf).join(', ')}. For any other place search the web if you can.`);
  return found;
}

// The value of a series at a moment.
function pointAt(property, date) {
  const series = property && property.series;
  if (!series || !series.start || !series.stepSec) return undefined;
  const values = (series.numericValue || series.longText || {}).values || [];
  return values[Math.floor((date.getTime() / 1000 - series.start) / series.stepSec)];
}

const picture = (code) => Math.max(0, CODES.indexOf(code));
const inDays = (day, count) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + count, 12);

function dayAt(properties, day) {
  // A day starts at midnight of the place, and at this hour it has the same date nearly everywhere.
  const at = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), 10));
  const high = pointAt(properties.daily_high, at);
  const low = pointAt(properties.daily_low, at);
  if (typeof high !== 'number' || typeof low !== 'number') return undefined;
  return { day: day, picture: picture(pointAt(properties.daily_condition_code, at)), high: Math.round(high), low: Math.round(low) };
}

const forecast = (caption, rows) => ({ CARD: FORECAST, CAPTION: caption, ROWS: rows.map((row) => `${row.join('\t')}\n`).join('') });

function dayCard(properties, name, day, lang) {
  if (!day || dates.localDay(day) === dates.localDay(new Date())) {
    const temperature = (properties.temperature || {}).numericValue;
    if (!temperature) return undefined;
    const code = ((properties.condition_code || {}).longText || {}).text;
    return { CARD: VALUE, ICON: picture(code), CAPTION: name, VALUE: String(Math.round(temperature.value)), UNIT: temperature.unit || '' };
  }
  const found = dayAt(properties, day);
  return found && {
    CARD: VALUE, ICON: found.picture, CAPTION: `${name}, ${dates.dayName(day, lang)}`,
    VALUE: `${found.high}/${found.low}`, UNIT: properties.daily_high.series.numericValue.unit || ''
  };
}

function daysCard(properties, name, first, last, lang) {
  const days = [];
  for (let i = 0; i < MAX_DAYS && inDays(first, i) <= last; i += 1) {
    const found = dayAt(properties, inDays(first, i));
    if (found) days.push(found);
  }
  if (days.length < 2) return days.length ? dayCard(properties, name, days[0].day, lang) : undefined;
  return forecast(name, days.map((one) => {
    const isToday = dates.localDay(one.day) === dates.localDay(new Date());
    const title = isToday ? TEXTS[lang].today : days.length === 2 ? dates.weekday(one.day, lang) : dates.shortDay(one.day, lang);
    return [dates.capital(title), one.picture || UNKNOWN, `${one.high}°/${one.low}°`];
  }));
}

// How far the clocks of the place are ahead of the phone's.
function aheadMs(properties) {
  const offset = ((properties.utc_offset || {}).numericValue || {}).value;
  return typeof offset === 'number' ? (offset + new Date().getTimezoneOffset()) * 60000 : 0;
}

// `day`, `from` and `to` are the place's own time.
function hoursCard(properties, name, day, from, to, ctx) {
  const hours = [];
  for (let i = 0; i <= (to - from + 24) % 24; i += 1) {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), from + i);
    // The night the clocks go forward has no such hour.
    if (at.getHours() !== (from + i) % 24) continue;
    const moment = new Date(at.getTime() - aheadMs(properties));
    const degrees = pointAt(properties.hourly_temperature, moment);
    if (moment.getTime() + HOUR_MS > Date.now() && typeof degrees === 'number') {
      hours.push({ at: at, picture: picture(pointAt(properties.hourly_condition_code, moment)), degrees: Math.round(degrees) });
    }
  }
  if (!hours.length) return undefined;
  // "12PM" is wider than "12 h".
  const step = Math.ceil(hours.length / (ctx.hours12 ? MAX_HOURS - 1 : MAX_HOURS));
  const rows = hours.filter((one, index) => index % step === 0).map((one, index) => {
    // The worst of the hours it stands for, so that no rain is skipped. Sorted like that in CODES.
    const worst = hours.slice(index * step, (index + 1) * step).reduce((most, other) => Math.max(most, other.picture % UNKNOWN), 0);
    const time = dates.clockTime(one.at, ctx.hours12);
    return [ctx.hours12 ? time.replace(':00 ', '') : hours.length > 3 ? `${one.at.getHours()} h` : time, worst || UNKNOWN, `${one.degrees}°`];
  });
  return forecast([name, dates.dayName(day, ctx.lang)].filter(Boolean).join(', '), rows);
}

// The model is told not to repeat the card, so it has to know what is on it.
function shown(card, ahead) {
  if (!card) return 'There is no forecast for that day.';
  if (card.CARD === VALUE) return `The card has only ${card.VALUE.indexOf('/') > 0 ? 'the picture, high and low of the whole day' : 'the picture and temperature of now'}.`;
  const names = card.ROWS.split('\n').filter(Boolean).map((row) => row.split('\t')[0]);
  const hours = card.ROWS.indexOf('/') < 0;
  return `The card has only: ${names.join(', ')}${hours && ahead ? ', in the place\'s own time' : ''}.${hours ? ' A picture stands for the worst weather until the next one.' : ''}`;
}

function hour(args, name, otherwise) {
  const value = args[name];
  if (value === undefined || value === null) return otherwise;
  if (!Number.isInteger(value) || value < 0 || value > 23) throw new Error(`${name} must be a whole number from 0 to 23.`);
  return value;
}

function run(args, ctx) {
  const day = dates.parseDay(args.day);
  const last = dates.parseDay(args.last_day, 'last_day');
  const from = hour(args, 'from_hour', Number.isInteger(args.to_hour) ? 0 : null);
  const to = hour(args, 'to_hour', 23);
  const first = day || inDays(new Date(), 0);
  if (last && last < first) throw new Error('last_day must not be before day.');
  ctx.status(TEXTS[ctx.lang].looking, '', ICON_WEATHER);
  return plugins.read(SOURCE, null, undefined, ctx).then((instances) => {
    const instance = find(instances, args.place);
    const { properties } = instance;
    const name = nameOf(instance);
    const ahead = aheadMs(properties);
    const card = last > first ? daysCard(properties, name, first, last, ctx.lang)
      : (from !== null && hoursCard(properties, name, day || inDays(new Date(Date.now() + ahead), 0), from, to, ctx)) || dayCard(properties, name, day, ctx.lang);
    return {
      content: `${plugins.describe(instance)}\n${ahead ? 'These times are in the user\'s time zone, not in the place\'s own.\n' : ''}${shown(card, ahead)}`,
      card: card
    };
  });
}

module.exports = Object.assign({ source: SOURCE, run: run }, definition);
