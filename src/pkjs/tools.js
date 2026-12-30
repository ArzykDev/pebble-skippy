const http = require('./http');
const link = require('./link');
const calc = require('./calc');
const calendar = require('./calendar');
const card = require('./card');
const dates = require('./dates');
const mcp = require('./mcp');
const plugins = require('./plugins');
const storage = require('./storage');
const weather = require('./weather');

const HOUR_MS = 3600 * 1000;
const MAX_TIMER_S = 24 * 3600;
const MAX_ALARM_DAYS = 366;
const MAX_TOOLS = 120;  // OpenAI takes 128

const TIMER = 1;
const KINDS = { all: 0, timer: TIMER, alarm: 2, reminder: 3 };
const CARD = { VALUE: 1, COUNTDOWN: 2 };
const ICON_MONEY = 1;

const TEXTS = {
  en: {
    timer: 'Timer',
    alarm: 'Alarm',
    reminder: 'Reminder',
    rate: 'Getting the rate'
  },
  cs: {
    timer: 'Časovač',
    alarm: 'Budík',
    reminder: 'Připomínka',
    rate: 'Zjišťuju kurz'
  }
};

const definitions = [
  {
    name: 'set_timer',
    description: 'Start a countdown timer on the watch.',
    schema: {
      type: 'object',
      properties: {
        seconds: { type: 'integer', description: `Length in seconds, 1 to ${MAX_TIMER_S}.` },
        label: { type: 'string', description: 'What it is for, a word or two in the user\'s language. Leave out if not said.' }
      },
      required: ['seconds'],
      additionalProperties: false
    }
  },
  {
    name: 'set_alarm',
    description: 'Set an alarm or a reminder on the watch for a point in time. For "in 20 minutes" without anything to remember use set_timer.',
    schema: {
      type: 'object',
      properties: {
        at: { type: 'string', description: 'Local time as YYYY-MM-DDTHH:MM, in the future.' },
        label: { type: 'string', description: 'What to remember, a few words in the user\'s language. Leave out if not said.' },
        reminder: { type: 'boolean', description: 'true to remind the user of something, false for an alarm clock.' }
      },
      required: ['at', 'reminder'],
      additionalProperties: false
    }
  },
  {
    name: 'cancel_clock',
    description: 'Cancel something set on the watch: one item by its id from the context, or everything of a kind. Give one of the two.',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'Id of the item.' },
        kind: { type: 'string', enum: ['timer', 'alarm', 'reminder', 'all'], description: 'Cancel every item of this kind.' }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: 'convert_currency',
    description: 'Convert money at the current daily rate.',
    schema: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'Amount to convert, above 0.' },
        from: { type: 'string', description: 'ISO 4217 code, for example EUR.' },
        to: { type: 'string', description: 'ISO 4217 code, for example CZK.' }
      },
      required: ['amount', 'from', 'to'],
      additionalProperties: false
    }
  },
  {
    name: 'calculate',
    description: 'Do arithmetic, also for unit conversions, tips and percentages.',
    schema: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'Numbers with a decimal point, + - * / ^, parentheses, sqrt abs round floor ceil min max sin cos tan (radians) ln log pi e. 15% means 0.15; a % b is the remainder. Example: 26.2 * 1.609344'
        },
        label: { type: 'string', description: 'What was asked, short, in the user\'s language, for example "26.2 mi".' },
        unit: { type: 'string', description: 'Unit of the result, for example km.' }
      },
      required: ['expression'],
      additionalProperties: false
    }
  }
];

function optionalText(args, name) {
  const value = args[name];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`${name} must be a string`);
  // Tabs and line breaks separate the fields of the watch's CLOCKS list.
  return value.replace(/\s+/g, ' ').trim();
}

// Sends a clock message and waits for what the watch says about it.
function onWatch(ctx, message) {
  return ctx.clock(message).then((result) => {
    if (result === 1) throw new Error('Not set: that time has already passed.');
    if (result === 2) throw new Error('Not set: the watch is full. The user has to cancel something first.');
    if (result === 3) throw new Error('Nothing like that is set on the watch.');
  }, (error) => {
    if (ctx.signal.reason) throw error;
    throw new Error('The watch did not confirm it, so it may not have happened. Tell the user to check.');
  });
}

function setTimer(args, ctx) {
  const seconds = args.seconds;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMER_S) {
    throw new Error(`seconds must be a whole number from 1 to ${MAX_TIMER_S}. For longer use set_alarm.`);
  }
  const label = optionalText(args, 'label');
  const when = Math.floor(Date.now() / 1000) + seconds;
  return onWatch(ctx, { OP: link.OP.CLOCK_ADD, KIND: TIMER, WHEN: when, DURATION: seconds, TEXT: label }).then(() => ({
    content: `Timer set for ${seconds} s, it rings at ${dates.localTime(new Date(when * 1000))}.`,
    card: { CARD: CARD.COUNTDOWN, CAPTION: label || TEXTS[ctx.lang].timer, WHEN: when }
  }));
}

function parseLocal(text) {
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(:00)?$/.exec(text);
  if (!match) throw new Error('at must look like 2026-01-31T07:30, local time without an offset.');
  const date = new Date(Number(match[1]), match[2] - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  // Date rolls 31 February, or an hour skipped by summer time, over to something else.
  if (dates.localTime(date) !== text.slice(0, 16)) throw new Error('at is not a time that exists.');
  return date;
}

function setAlarm(args, ctx) {
  const date = parseLocal(args.at);
  if (typeof args.reminder !== 'boolean') throw new Error('reminder must be true or false.');
  const now = Date.now();
  if (date <= now) throw new Error(`at has already passed, it is ${dates.localTime(new Date())} now.`);
  if (date - now > MAX_ALARM_DAYS * 24 * HOUR_MS) throw new Error('at must be within a year.');
  const label = optionalText(args, 'label');
  const kind = args.reminder ? 'reminder' : 'alarm';
  // The large digits have no letters.
  const [time, half] = dates.clockTime(date, ctx.hours12).split(' ');
  return onWatch(ctx, { OP: link.OP.CLOCK_ADD, KIND: KINDS[kind], WHEN: date / 1000, TEXT: label }).then(() => ({
    content: `${kind} set for ${dates.weekday(date, 'en')} ${dates.localTime(date)}.`,
    card: {
      CARD: CARD.VALUE,
      CAPTION: label || TEXTS[ctx.lang][kind],
      VALUE: time,
      UNIT: [half, dates.dayName(date, ctx.lang)].filter(Boolean).join(', ')
    }
  }));
}

function cancelClock(args, ctx) {
  const id = args.id === undefined || args.id === null ? 0 : args.id;
  if (!Number.isInteger(id) || id < 0) throw new Error('id must be a whole number from the list in the context.');
  if (!id && !Object.prototype.hasOwnProperty.call(KINDS, args.kind)) {
    throw new Error('Give the id of one item, or kind: timer, alarm, reminder or all.');
  }
  const message = { OP: link.OP.CLOCK_REMOVE, ID: id, KIND: id ? 0 : KINDS[args.kind] };
  return onWatch(ctx, message).then(() => ({ content: 'Cancelled.' }));
}

function currency(value, name) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(code)) throw new Error(`${name} must be a three-letter ISO 4217 code like EUR.`);
  return code;
}

// Resolves with {rate, date, at, stale}. Rates change once a day, so an hour old one is as good as new.
function getRate(from, to, ctx) {
  const name = `rate:${from}/${to}`;
  const cached = storage.read(name);
  if (cached && Date.now() - cached.at < HOUR_MS) return Promise.resolve(cached);
  ctx.status(TEXTS[ctx.lang].rate, 'frankfurter.dev', ICON_MONEY);
  return http.request({
    method: 'GET',
    url: `https://api.frankfurter.dev/v2/rate/${from}/${to}`,
    timeout: 10000,
    signal: ctx.signal
  }).then((response) => {
    const reply = response.json || {};
    if (response.status === 422 || response.status === 404) {
      const unknown = new Error(`No rate for ${from}/${to}: ${String(reply.message || 'unknown currency').slice(0, 100)}`);
      unknown.final = true;
      throw unknown;
    }
    if (response.status !== 200 || !(reply.rate > 0)) throw new Error('the rate service is not working');
    const fresh = { rate: reply.rate, date: String(reply.date), at: Date.now() };
    storage.write(name, fresh);
    return fresh;
  }).catch((error) => {
    if (error.final || ctx.signal.reason) throw error;
    if (cached) return Object.assign(cached, { stale: true });
    if (error.kind === 8) throw new Error('The phone has to allow api.frankfurter.dev first. The Pebble app is asking the user.');
    throw new Error('No exchange rate: the rate service could not be reached.');
  });
}

function convertCurrency(args, ctx) {
  const amount = args.amount;
  if (typeof amount !== 'number' || !(amount > 0 && amount <= 1e12)) throw new Error('amount must be a number above 0.');
  const from = currency(args.from, 'from');
  const to = currency(args.to, 'to');
  if (from === to) throw new Error('from and to are the same currency.');
  return getRate(from, to, ctx).then((rate) => {
    const result = amount * rate.rate;
    // Cents of a four-digit sum only make the large number smaller.
    const shown = calc.formatNumber(result >= 1000 ? Math.round(result) : result, ctx.lang);
    const note = rate.stale ? ' This is an older rate because the service could not be reached: tell the user its date.' : '';
    return {
      content: `${amount} ${from} = ${Number(result.toPrecision(8))} ${to}, rate ${rate.rate} of ${rate.date}.${note}`,
      card: valueCard(`${calc.formatNumber(amount, ctx.lang)} ${from}`, shown, to === 'CZK' && ctx.lang === 'cs' ? 'Kč' : to)
    };
  });
}

// No card when the number does not fit: cutting it short would show a wrong one.
function valueCard(caption, value, unit) {
  if (value.length > 20 || /[^-0-9., ]/.test(value)) return undefined;
  return { CARD: CARD.VALUE, CAPTION: caption, VALUE: value, UNIT: unit };
}

function calculate(args, ctx) {
  const label = optionalText(args, 'label');
  const unit = optionalText(args, 'unit');
  const result = calc.calculate(args.expression);
  return {
    content: `${args.expression} = ${Number(result.toPrecision(12))}${unit && ` ${unit}`}.`,
    card: valueCard(label || args.expression, calc.formatNumber(result, ctx.lang), unit)
  };
}

const HANDLERS = {
  set_timer: setTimer,
  set_alarm: setAlarm,
  cancel_clock: cancelClock,
  convert_currency: convertCurrency,
  calculate: calculate
};

// Somebody else's manifest or server must not take the timers down with it.
function unlessBroken(what, get) {
  try {
    return get();
  } catch (error) {
    console.log(`${what} not available: ${error.message}`);
    return [];
  }
}

// What the model can use right now: {name, description, schema, run(args, ctx)}.
function list() {
  const own = [card].concat(definitions.map((definition) => Object.assign({ run: HANDLERS[definition.name] }, definition)));
  const onPhone = own.concat(unlessBroken('Plugins', () =>
    [weather, calendar].filter((tool) => plugins.provider(tool.source)).concat(plugins.tools())));
  const all = onPhone.concat(unlessBroken('MCP servers', () => mcp.tools(onPhone)));
  if (all.length > MAX_TOOLS) console.log(`${all.length - MAX_TOOLS} tools left out`);
  return all.slice(0, MAX_TOOLS);
}

// ctx: {lang, signal, status(text, detail, icon, isRequest), clock(message) -> Promise of a CLOCK_RESULT kind,
// confirm(question, detail) -> Promise of true, false or null without an answer, acting() before
// something is done that must not be done twice}.
// Resolves with {content, isError, card, final}; card holds fields of an ANSWER message, and final
// is the text of the answer when the tool ends it.
// Only rejects when the question was cancelled.
function run(offered, name, args, ctx) {
  return new Promise((resolve) => {
    const tool = offered.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`There is no tool ${name}.`);
    if (!args || typeof args !== 'object') throw new Error('The arguments must be an object.');
    resolve(tool.run(plugins.unpack(tool.schema, args), ctx));
  }).catch((error) => {
    if (ctx.signal.reason) throw ctx.signal.reason;
    return { content: error.message, isError: true };
  });
}

module.exports = { list, run };
