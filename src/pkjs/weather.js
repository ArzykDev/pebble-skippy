// The forecast from the Pebble app's weather plugin, with a card.
const dates = require('./dates');
const plugins = require('./plugins');

const SOURCE = 'weather/location';
const ICON_WEATHER = 6;
// The number of the picture on the watch.
const CODES = ['', 'sun', 'partly_cloudy', 'cloudy', 'light_rain', 'heavy_rain', 'light_snow', 'heavy_snow', 'rain_and_snow', 'unknown'];

const TEXTS = { en: 'Checking the weather', cs: 'Zjišťuju počasí' };

const definition = {
  name: 'get_weather',
  description: 'Weather now, by the hour for today and tomorrow, and by the day for about a week, for the places the user has set in the Pebble app. Shows a card on the watch.',
  schema: {
    type: 'object',
    properties: {
      place: { type: 'string', description: 'Name of the place in its base form. Leave out for the user\'s first place, which is usually home.' },
      day: { type: 'string', description: 'The day that was asked about, YYYY-MM-DD. Leave out for the weather now.' }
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
  if (!found) throw new Error(`There is no forecast for that place, only for: ${instances.map(nameOf).join(', ')}.`);
  return found;
}

function pointOn(property, day) {
  const series = property && property.series;
  if (!series || !series.start) return undefined;
  const values = (series.numericValue || series.longText || {}).values || [];
  return values.find((value, index) => dates.localDay(new Date((series.start + (index + 0.5) * series.stepSec) * 1000)) === dates.localDay(day));
}

function makeCard(properties, name, day, lang) {
  const now = !day || dates.localDay(day) === dates.localDay(new Date());
  const card = (code, value, unit, caption) => ({ CARD: 1, ICON: Math.max(0, CODES.indexOf(code)), CAPTION: caption, VALUE: value, UNIT: unit });
  if (now) {
    const temperature = (properties.temperature || {}).numericValue;
    if (!temperature) return undefined;
    const code = ((properties.condition_code || {}).longText || {}).text;
    return card(code, String(Math.round(temperature.value)), temperature.unit || '', name);
  }
  const high = pointOn(properties.daily_high, day);
  const low = pointOn(properties.daily_low, day);
  if (typeof high !== 'number' || typeof low !== 'number') return undefined;
  return card(pointOn(properties.daily_condition_code, day), `${Math.round(high)}/${Math.round(low)}`,
    properties.daily_high.series.numericValue.unit || '', [name, dates.dayName(day, lang)].filter(Boolean).join(', '));
}

function run(args, ctx) {
  const day = dates.parseDay(args.day);
  ctx.status(TEXTS[ctx.lang], '', ICON_WEATHER);
  return plugins.read(SOURCE, null, undefined, ctx).then((instances) => {
    const instance = find(instances, args.place);
    const card = makeCard(instance.properties, nameOf(instance), day, ctx.lang);
    return {
      content: `${plugins.describe(instance)}\nThese times are in the user's time zone, not in the place's own.${card ? '' : '\nThere is no forecast for that day.'}`,
      card: card
    };
  });
}

module.exports = Object.assign({ source: SOURCE, run: run }, definition);
