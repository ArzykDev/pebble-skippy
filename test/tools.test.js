const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

// Tuesday 29 December 2026, 14:05 local time.
const NOW = new Date(2026, 11, 29, 14, 5);

function context(phone, lang) {
  const { Signal } = phone.load('http.js');
  const ctx = {
    lang: lang || 'cs',
    signal: new Signal(),
    statuses: [],
    messages: [],
    result: 0,
    status: (...args) => ctx.statuses.push(args),
    clock: (message) => {
      ctx.messages.push(message);
      return ctx.result === null ? Promise.reject(new Error('')) : Promise.resolve(ctx.result);
    }
  };
  return ctx;
}

function setup(t, options) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const phone = boot(options);
  const tools = phone.load('tools.js');
  const run = (name, args, ctx) => tools.run(tools.list(), name, args, ctx);
  return { phone, run };
}

const RATE = { body: { date: '2026-12-29', base: 'EUR', quote: 'CZK', rate: 24.514 } };
const EUR_CZK = { amount: 50, from: 'eur', to: 'CZK' };

test('currency gives a card and the rate with its date, and is cached for an hour', async (t) => {
  const { phone, run } = setup(t, { server: () => RATE });
  const ctx = context(phone);
  const result = await run('convert_currency', EUR_CZK, ctx);
  assert.deepStrictEqual(result.card, { CARD: 1, CAPTION: '50 EUR', VALUE: '1 226', UNIT: 'Kč' });
  assert.match(result.content, /1225\.7 CZK.*24\.514.*2026-12-29/);
  assert.strictEqual(phone.requests[0].url, 'https://api.frankfurter.dev/v2/rate/EUR/CZK');
  assert.strictEqual(ctx.statuses.length, 1);

  const english = await run('convert_currency', { amount: 1.5, from: 'EUR', to: 'CZK' }, context(phone, 'en'));
  assert.deepStrictEqual(english.card, { CARD: 1, CAPTION: '1.5 EUR', VALUE: '36.77', UNIT: 'CZK' });
  assert.strictEqual(phone.requests.length, 1, 'from the cache');
});

test('an old rate is used, and said to be old, only when the service fails', async (t) => {
  const { phone, run } = setup(t, { server: () => RATE });
  await run('convert_currency', EUR_CZK, context(phone));
  t.mock.timers.setTime(NOW.getTime() + 2 * 3600 * 1000);
  phone.server = () => ({ body: { date: '2026-12-30', rate: 25 } });
  assert.match((await run('convert_currency', EUR_CZK, context(phone))).content, /rate 25 of 2026-12-30\.$/);

  t.mock.timers.setTime(NOW.getTime() + 9 * 3600 * 1000);
  for (const failure of ['error', { status: 503, body: 'down' }, { body: '<html>' }]) {
    phone.server = () => failure;
    const stale = await run('convert_currency', EUR_CZK, context(phone));
    assert.strictEqual(stale.card.VALUE, '1 250');
    assert.match(stale.content, /2026-12-30.*older rate/);
  }

  const nothing = await run('convert_currency', { amount: 1, from: 'USD', to: 'CZK' }, context(phone));
  assert.strictEqual(nothing.isError, true);
  assert.strictEqual(nothing.card, undefined);
});

test('currency refuses unknown codes and bad arguments', async (t) => {
  const { phone, run } = setup(t, { server: () => ({ status: 422, body: { status: 422, message: 'invalid currency: XXX' } }) });
  const unknown = await run('convert_currency', { amount: 1, from: 'XXX', to: 'CZK' }, context(phone));
  assert.strictEqual(unknown.isError, true);
  assert.match(unknown.content, /invalid currency: XXX/);
  phone.requests.length = 0;
  for (const change of [{ from: 'koruna' }, { to: '../x' }, { amount: '50' }, { amount: -1 }, { amount: NaN }, { from: 'CZK' }, { to: undefined }]) {
    const result = await run('convert_currency', Object.assign({}, EUR_CZK, change), context(phone));
    assert.strictEqual(result.isError, true, JSON.stringify(change));
  }
  assert.strictEqual(phone.requests.length, 0);
});

test('timer', async (t) => {
  const { phone, run } = setup(t);
  const ctx = context(phone);
  const when = NOW.getTime() / 1000 + 600;
  const result = await run('set_timer', { seconds: 600, label: ' čaj\t\nzelený ' }, ctx);
  assert.deepStrictEqual(ctx.messages, [{ OP: 14, KIND: 1, WHEN: when, DURATION: 600, TEXT: 'čaj zelený' }]);
  assert.deepStrictEqual(result.card, { CARD: 2, CAPTION: 'čaj zelený', WHEN: when });
  assert.strictEqual((await run('set_timer', { seconds: 5 }, ctx)).card.CAPTION, 'Časovač');

  ctx.messages.length = 0;
  for (const args of [{}, { seconds: '60' }, { seconds: 0 }, { seconds: 1.5 }, { seconds: 86401 }, { seconds: 60, label: 5 }, null]) {
    assert.strictEqual((await run('set_timer', args, ctx)).isError, true, JSON.stringify(args));
  }
  assert.strictEqual(ctx.messages.length, 0);
});

test('alarm and reminder', async (t) => {
  const { phone, run } = setup(t);
  const ctx = context(phone);
  const set = async (at, reminder, lang) => {
    ctx.lang = lang || 'cs';
    return (await run('set_alarm', { at, reminder }, ctx)).card;
  };
  assert.deepStrictEqual(await set('2026-12-30T07:05', false), { CARD: 1, CAPTION: 'Budík', VALUE: '7:05', UNIT: 'zítra' });
  assert.deepStrictEqual(ctx.messages[0], { OP: 14, KIND: 2, WHEN: new Date(2026, 11, 30, 7, 5).getTime() / 1000, TEXT: '' });
  assert.deepStrictEqual(await set('2026-12-29T18:00:00', true, 'en'), { CARD: 1, CAPTION: 'Reminder', VALUE: '18:00', UNIT: '' });
  assert.strictEqual(ctx.messages[1].KIND, 3);
  assert.strictEqual((await set('2027-01-01T18:00', true)).UNIT, 'pátek');
  assert.strictEqual((await set('2027-01-05T18:00', true)).UNIT, '5. 1.');
  ctx.hours12 = true;
  const cards = [await set('2026-12-29T19:30', false), await set('2026-12-30T00:05', false), await set('2027-06-30T12:00', false, 'en')];
  assert.deepStrictEqual(cards.map((card) => [card.VALUE, card.UNIT]), [['7:30', 'PM'], ['12:05', 'AM, zítra'], ['12:00', 'PM, 2027-06-30']]);

  ctx.messages.length = 0;
  for (const at of ['2026-12-29T14:05', '2026-12-28T20:00', '2027-02-30T10:00', '2028-06-01T10:00', '2026-12-30T07:00Z', 'tomorrow', 7, undefined]) {
    assert.strictEqual((await run('set_alarm', { at, reminder: false }, ctx)).isError, true, String(at));
  }
  assert.match((await run('set_alarm', { at: '2026-12-29T10:00', reminder: false }, ctx)).content, /it is 2026-12-29T14:05 now/);
  assert.strictEqual((await run('set_alarm', { at: '2026-12-30T10:00' }, ctx)).isError, true);
  assert.strictEqual(ctx.messages.length, 0);
});

test('what the watch answers decides whether it happened', async (t) => {
  const { phone, run } = setup(t);
  const ctx = context(phone);
  const answers = { 1: /passed/, 2: /full/, 3: /Nothing/, null: /did not confirm/ };
  for (const result of [1, 2, 3, null]) {
    ctx.result = result;
    const reply = await run('set_timer', { seconds: 60 }, ctx);
    assert.strictEqual(reply.isError, true);
    assert.strictEqual(reply.card, undefined);
    assert.match(reply.content, answers[result]);
  }
});

test('cancelling clock items', async (t) => {
  const { phone, run } = setup(t);
  const ctx = context(phone);
  await run('cancel_clock', { id: 4 }, ctx);
  await run('cancel_clock', { kind: 'alarm' }, ctx);
  await run('cancel_clock', { kind: 'all' }, ctx);
  assert.deepStrictEqual(ctx.messages, [
    { OP: 15, ID: 4, KIND: 0 }, { OP: 15, ID: 0, KIND: 2 }, { OP: 15, ID: 0, KIND: 0 }
  ]);
  for (const args of [{}, { id: 0 }, { id: '4' }, { id: -1 }, { kind: 'everything' }, { kind: 'toString' }]) {
    assert.strictEqual((await run('cancel_clock', args, ctx)).isError, true, JSON.stringify(args));
  }
  assert.strictEqual(ctx.messages.length, 3, 'a mistake must not cancel everything');
});

test('calculation', async (t) => {
  const { phone, run } = setup(t);
  const result = await run('calculate', { expression: '26.2 * 1.609344', label: '26,2 mil', unit: 'km' }, context(phone));
  assert.deepStrictEqual(result.card, { CARD: 1, CAPTION: '26,2 mil', VALUE: '42,16', UNIT: 'km' });
  for (const expression of ['10 ^ 20', '10 ^ 30']) {
    const huge = await run('calculate', { expression }, context(phone));
    assert.strictEqual(huge.card, undefined, 'a number that does not fit is not cut short');
    assert.match(huge.content, /= 1(0{20}|e\+30)\./);
  }
  assert.strictEqual((await run('calculate', { expression: '1 / 0' }, context(phone))).isError, true);
  assert.strictEqual((await run('constructor', {}, context(phone))).isError, true);
});

test('show_card: a list or a value of the model', async (t) => {
  const { phone, run } = setup(t);
  const ctx = context(phone);
  const show = (args) => run('show_card', args, ctx);
  assert.deepStrictEqual(await show({ title: 'Světla doma', rows: [{ name: 'Kuchyň\t', value: ' svítí\n' }, { name: 'Obývák', value: 40 }, { name: 'Chodba' }, null, {}], text: 'Dvě.' }), {
    content: 'Shown.', final: 'Dvě.', card: { CARD: 3, CAPTION: 'Světla doma', ROWS: '\tKuchyň\tsvítí\n\tObývák\t40\n\tChodba\n' }
  });
  assert.deepStrictEqual(await show({ title: 'Sněžka', rows: [], value: '1 603', unit: 'm' }), {
    content: 'Shown.', final: '', card: { CARD: 1, CAPTION: 'Sněžka', VALUE: '1 603', UNIT: 'm' }
  });
  assert.deepStrictEqual((await show({ title: 'Zámek', value: ' 44%', unit: '%', text: ' ' })), {
    content: 'Shown.', final: '', card: { CARD: 1, CAPTION: 'Zámek', VALUE: '44', UNIT: '%' }
  });
  const step = 'Vejce rozšlehej s mlékem a solí, postupně přidej mouku a vymíchej dohladka';
  assert.strictEqual((await show({ title: 'Recept', rows: [{ name: `**${step}** [1] ([ct24.cz](https://ct24.cz/a_(b)))` }], text: '' })).card.ROWS, `\t${step}\n`);
  const row = async (value, unit) => (await show({ title: 'x', value: value, unit: unit, text: '' })).card.ROWS;
  assert.strictEqual(await row('Praha, Brno a Ostrava'), '\tPraha, Brno a Ostrava\n', 'too long for large type');
  assert.strictEqual(await row('1,4', 'milionů obyvatel'), '\t1,4 milionů obyvatel\n');
  assert.strictEqual(await row('Mocnina 2**10 je 1024'), '\tMocnina 2**10 je 1024\n');
  const many = (await show({ title: 'Zařízení', rows: Array.from({ length: 30 }, () => ({ name: 'ž'.repeat(50), value: 'zapnuto' })), text: '' })).card.ROWS;
  assert.ok(Buffer.byteLength(many) <= 1000);
  assert.strictEqual(many.split('\n').length - 2 + Number(/a další \((\d+)\)\n$/.exec(many)[1]), 30);
  for (const args of [{ title: 'x', text: 'y' }, { title: 'x', rows: 'a, b', text: '' }]) {
    assert.ok((await show(args)).isError, JSON.stringify(args));
  }
});
