// The model's last word together with a card of its own choice: a list or one large value.
const { uncited } = require('./citations');
const link = require('./link');

const VALUE = 1;
const LIST = 3;
const MAX_ROWS = 20;
const MAX_BYTES = 980;  // the watch has 1000 for the rows, the line about left out ones and the text

const TEXTS = {
  en: { more: (count) => `${count} more` },
  cs: { more: (count) => `a další (${count})` }
};

const definition = {
  name: 'show_card',
  description: 'Give the final answer as a card on the watch. Use it when the answer is a list (devices and their states, tasks, places, steps, a comparison) or mainly one value (a height, a price, a score, a year). It ends your turn, so call it once, alone and last, when everything is looked up. Not for what another tool has already shown on the watch, unless it brings several results together. All texts in the user\'s language, plain and short.',
  schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'What it is about, one to four words, for example "Světla doma".' },
      rows: {
        type: 'array',
        description: 'The list, most important first, steps in order. To compare two things: title "iPhone / Pixel", name "Baterka", value "30 / 24 h".',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'The item, or one short step.' },
            value: { type: 'string', description: 'Its state, number or time, up to 12 characters. Leave out if it has none.' }
          },
          required: ['name'],
          additionalProperties: false
        }
      },
      value: { type: 'string', description: 'Instead of rows: the one value, up to 15 characters, without its unit.' },
      unit: { type: 'string', description: 'Unit of the value, abbreviated, up to 8 characters, for example m or km/h.' },
      text: { type: 'string', description: 'One short sentence to go under the card. It must not repeat the card; empty if there is nothing to add.' }
    },
    required: ['title', 'text'],
    additionalProperties: false
  }
};

const clean = (value) => (typeof value === 'string' || typeof value === 'number'
  ? uncited(String(value)).replace(/(\*\*|__)(\S(?:.*?\S)?)\1/g, '$2').replace(/\s+/g, ' ').trim() : '');
const fits = (text, bytes) => link.truncate(text, bytes) === text;

function makeRows(rows, text, ctx) {
  const lines = rows.map((row) => [clean(row && row.name), clean(row && row.value)]).filter((row) => row[0] || row[1])
    .map((row) => `\t${link.shorten(row[0], row[1] ? 60 : 120)}${row[1] && `\t${link.shorten(row[1], 30)}`}\n`);
  let count = Math.min(lines.length, MAX_ROWS);
  // A long text gives way to the rows.
  while (!fits(lines.slice(0, count).join('') + text.slice(0, 150), MAX_BYTES - (ctx.taken || 0))) count -= 1;
  const left = lines.length - count;
  return lines.slice(0, count).join('') + (left ? `\t${TEXTS[ctx.lang].more(left)}\n` : '');
}

// `final` is the text of the answer: with it the question is done.
function run(args, ctx) {
  if (args.rows !== undefined && args.rows !== null && !Array.isArray(args.rows)) throw new Error('rows must be an array of objects with name and value.');
  const title = link.shorten(clean(args.title), 40);
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  const unit = clean(args.unit);
  let value = clean(args.value);
  // "44%" with the unit "%".
  if (unit && value.endsWith(unit) && /\d\s*$/.test(value.slice(0, -unit.length))) value = value.slice(0, -unit.length).trim();
  let rows = makeRows(args.rows || [], text, ctx);
  if (!rows && !value) throw new Error('Give rows or a value, or just answer in words.');
  // What the watch has no room for in large type.
  if (!rows && !(fits(value, 20) && fits(unit, 16))) rows = makeRows([{ name: `${value} ${unit}` }], text, ctx);
  return {
    content: 'Shown.',
    card: rows ? { CARD: LIST, CAPTION: title, ROWS: rows } : { CARD: VALUE, CAPTION: title, VALUE: value, UNIT: unit },
    final: text
  };
}

module.exports = Object.assign({ run: run }, definition);
