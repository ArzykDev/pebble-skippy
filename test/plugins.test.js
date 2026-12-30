const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

// Tuesday 29 December 2026, 14:05 local time.
const NOW = new Date(2026, 11, 29, 14, 5);
const seconds = (...date) => new Date(...date).getTime() / 1000;
const short = (text) => ({ shortText: { text } });

const HOME = {
  uuid: '31f5b241-0000-0000-0000-000000000000',
  name: 'Home Assistant',
  sources: [
    { category: 'home', items: ['device'], properties: { name: ['shortText'], on: ['boolean', 'shortText'], picture: ['image'] } },
    { category: 'home', items: ['configured'], properties: { configured: ['boolean'] } }
  ],
  actions: [
    {
      name: 'set_on', description: 'Turn things on or off.', callerPermissions: [{ name: '31f5b241:HomeControl' }],
      parameters: {
        type: 'object',
        properties: { name: { type: ['string', 'null'], minLength: 1 }, on: { type: 'boolean' }, level: { anyOf: [{ type: 'null' }, { type: 'integer' }] } },
        required: ['on'],
        anyOf: [{ required: ['name'] }, { required: ['room'] }]
      }
    },
    { name: 'unlock', description: 'Unlock.', parameters: { type: 'object', properties: { name: { type: 'string' } } }, destructive: true, requiresConfirmation: true },
    { name: 'sendMessage', description: 'Send.', parameters: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } } } },
    { name: 'run_automation', description: 'Run a scene.', destructive: true }
  ]
};
const PHONE = {
  uuid: '00000000-0000-0000-0001-000000000008', name: 'Find My Phone',
  sources: [{ category: 'phone', items: ['find_my_phone'], properties: { ringing: ['boolean'] } }],
  actions: [{ name: 'ring', description: 'Ring the phone.' }]
};
const INDEX_CLOCK = { uuid: '00000000-0000-0000-0002-000000000001', name: 'Timers & Alarms (Index)', sources: [], actions: [{ name: 'set_timer', description: '' }] };
const WEATHER = { uuid: 'w', name: 'Weather', actions: [], sources: [{ category: 'weather', items: ['location'], properties: { name: ['shortText'] }, callerPermissions: [{ name: 'Location' }] }] };
const CALENDAR = { uuid: 'c', name: 'Calendar', actions: [], sources: [{ category: 'calendar', items: ['event'], properties: { name: ['shortText'] } }] };

function setup(t, options) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const phone = boot(options);
  const tools = phone.load('tools.js');
  const { Signal } = phone.load('http.js');
  const ctx = {
    lang: 'cs', signal: new Signal(), statuses: [], questions: [], answer: true,
    status: (...args) => ctx.statuses.push(args),
    started: 0,
    acting: () => { ctx.started += 1; },
    confirm: (...args) => { ctx.questions.push(args); return Promise.resolve(ctx.answer); }
  };
  return { phone, ctx, list: tools.list, run: (name, args) => tools.run(tools.list(), name, args, ctx) };
}

test('actions become tools with a schema every provider takes', (t) => {
  const { list } = setup(t, { plugins: [HOME, PHONE, INDEX_CLOCK] });
  const names = list().map((tool) => tool.name).filter((name) => /__|read|get/.test(name));
  assert.deepStrictEqual(names, ['read_source', 'home_assistant__set_on', 'home_assistant__unlock',
    'home_assistant__sendmessage', 'home_assistant__run_automation', 'find_my_phone__ring']);
  const setOn = list().find((tool) => tool.name === 'home_assistant__set_on');
  assert.strictEqual(setOn.description, 'Home Assistant: Turn things on or off.');
  assert.deepStrictEqual(setOn.schema, {
    type: 'object',
    properties: { name: { type: 'string' }, on: { type: 'boolean' }, level: { type: 'integer' } },
    required: ['on'],
    additionalProperties: false
  });
  const read = list().find((tool) => tool.name === 'read_source');
  assert.deepStrictEqual(read.schema.properties.source.enum, ['home/device'], 'neither the ringer nor internals');
  assert.match(read.description, /- home\/device \(Home Assistant\): name, on$/);
});

test('schemas of all kinds come out as every provider takes them', async () => {
  const { parameters, unpack, riskOf, cut } = boot().load('plugins.js');
  const only = (property, more) => parameters(Object.assign({ type: 'object', properties: { x: property } }, more)).properties.x;
  const place = { type: 'object', properties: { town: { type: 'string' } }, required: ['town'] };
  const pet = { type: 'object', properties: { pet: { type: 'string' } }, required: ['pet'] };
  const AS_TEXT = 'A JSON object, as text.';
  const cases = [
    [{ $ref: '#/$defs/Place' }, place], [{ $ref: '#/properties/y' }, { type: 'string', enum: ['a'] }],
    [{ anyOf: [{ $ref: '#/$defs/Place' }, { type: 'null' }], description: 'Where' }, Object.assign({ description: 'Where' }, place)],
    [{ anyOf: [{ oneOf: [place, pet] }, { type: 'null' }] }, { anyOf: [place, pet] }],
    [{ allOf: [place, pet] }, { type: 'object', properties: Object.assign({}, place.properties, pet.properties), required: ['town', 'pet'] }],
    [{ const: 'push' }, { type: 'string', enum: ['push'] }], [{ enum: ['a', '', null] }, { type: 'string', enum: ['a'] }],
    [{ type: 'integer', enum: [1, 2] }, { type: 'integer', description: 'One of: 1, 2.' }], [{ enum: [] }, {}],
    [{ type: ['array', 'null'] }, { type: 'array', items: {} }], [{ properties: { a: { type: 'number' } } }, { type: 'object', properties: { a: { type: 'number' } }, required: [] }],
    [{ type: 'object', additionalProperties: true, description: 'Fields.' }, { type: 'string', description: `Fields. ${AS_TEXT}` }],
    [{ $ref: '#/$defs/There' }, place], [{ anyOf: [{ allOf: [{ $ref: '#/$defs/There' }, pet] }, { type: 'null' }] }, { type: 'object', properties: Object.assign({}, place.properties, pet.properties), required: ['town', 'pet'] }],
    [{ allOf: [place, place] }, place], [{ type: 'object', oneOf: [place, pet] }, { anyOf: [place, pet] }],
    [{ type: 'object', required: true, properties: { město: { type: 'string' } } }, { type: 'string', description: AS_TEXT }]
  ];
  const root = { $defs: { Place: place, There: { $ref: '#/$defs/Place' } } };
  cases.forEach(([given, expected]) => {
    const schema = parameters(Object.assign({ type: 'object', properties: { x: given, y: { enum: ['a'] } } }, root));
    assert.deepStrictEqual(schema.properties.x, expected, JSON.stringify(given));
  });
  const top = parameters({ oneOf: [place, pet] });
  assert.ok(!top.anyOf && !top.oneOf && top.type === 'object', 'Anthropic refuses these at the top');
  assert.strictEqual(parameters({ type: 'object', properties: { město: {}, n: { type: 'number' } }, required: ['město'] }).description, 'Also required: město.');
  const endless = { $defs: { N: { anyOf: [{ $ref: '#/$defs/N' }, { type: 'object', properties: { n: { $ref: '#/$defs/N' } } }] } } };
  assert.ok(JSON.stringify(only({ $ref: '#/$defs/N' }, endless)).length < 5000);
  const links = {};
  ['and', 'or', 'not', 'user', 'post', 'tag', 'team'].forEach((name) => { links[name] = { anyOf: [{ $ref: '#/$defs/L' }, { type: 'null' }] }; });
  const linked = JSON.stringify(only({ $ref: '#/$defs/L' }, { $defs: { L: { type: 'object', properties: links } } }));
  assert.ok(linked.length < 10000 && /"tag":\{"type":"object"/.test(linked), `${linked.length}`);

  const schema = parameters({ type: 'object', properties: { data: { type: 'object' }, text: { type: 'string' }, list: { type: 'array', items: { type: 'object' } }, any: { anyOf: [{ type: 'object' }, { type: 'string' }] } } });
  assert.deepStrictEqual(unpack(schema, { data: '{"a":{"b":1}}', text: '{"a":1}', list: ['{"a":1}', 'no'], any: '{"c":2}', more: 1 }), { data: { a: { b: 1 } }, text: '{"a":1}', list: [{ a: 1 }, 'no'], any: { c: 2 }, more: 1 });
  const either = parameters({ type: 'object', properties: { x: { anyOf: [{ type: 'array', items: { anyOf: [pet, { type: 'object', properties: { set: { type: 'object' } } }] } }, { type: 'string' }, { type: 'object' }] } } });
  assert.deepStrictEqual(unpack(either, { x: [{ set: '{"a":1}' }, { pet: '{"a":1}' }] }), { x: [{ set: { a: 1 } }, { pet: '{"a":1}' }] });
  ['5', 'true', 'null', '12345678901234567890'].forEach((x) => assert.deepStrictEqual(unpack(either, { x }), { x }));
  assert.strictEqual(cut('ab😀', 3), 'ab');

  const asks = (name) => riskOf({ name }, 'en') !== '';
  const silent = ['ha_call_service', 'ha_call_assist', 'get_order', 'order_status', 'fetch_orders', 'update_order_courier_note', 'change_timeslot_checkout', 'update_payment_method_checkout', 'get_checkout_link', 'complete-tasks', 'add_items_to_cart', 'ha_call_write_tool'];
  const loud = ['place_stock_order', 'confirm_order', 'createSalesOrder', 'repeat_order', 'make_phone_call', 'call', 'slack_post_message', 'forward_email', 'create_payment', 'transfer_money', 'checkout', 'create_refund', 'purchase', 'place_order_item', 'post_status', 'ha_call_delete_tool'];
  assert.deepStrictEqual(silent.filter(asks), []);
  assert.deepStrictEqual(loud.filter((name) => !asks(name)), []);
});

test('the description of read_source stays under what OpenAI accepts', (t) => {
  const wide = Object.assign({}, HOME, { sources: [{ category: 'home', items: Array.from({ length: 60 }, (_, i) => `room_number_${i}`), properties: { name: ['shortText'] } }] });
  const { list } = setup(t, { plugins: [wide, PHONE] });
  const read = list().find((tool) => tool.name === 'read_source');
  assert.ok(read.description.length <= 1024 && read.schema.properties.source.enum.length === 60);
});

test('a broken plugin does not take the own tools down', (t) => {
  const { list, phone } = setup(t, { plugins: [{ uuid: 'x', name: 'Bad', actions: [null] }] });
  assert.strictEqual(list().length, 6);
  assert.match(phone.logs[0], /Plugins not available/);
});

test('a source is read once and closed, two plugins with the same one are told apart', async (t) => {
  const other = Object.assign({}, HOME, { uuid: 'g', name: 'Google Home', actions: [] });
  const devices = [{ instanceId: 'light.kitchen', properties: { name: short('Kuchyň'), on: { boolean: { value: true } }, picture: {} } }];
  const { phone, run } = setup(t, { plugins: [HOME, other], sources: { 'home/device': devices } });
  const result = await run('read_source', { source: 'home/device of Google Home' });
  assert.strictEqual(result.content, '[light.kitchen] name: Kuchyň; on: yes');
  assert.strictEqual(phone.subscribed[0].plugin, 'g');
  assert.strictEqual(phone.subscribed[0].limit, 200);
  assert.strictEqual(phone.open, 0);
  assert.strictEqual((await run('read_source', { source: 'phone/find_my_phone' })).isError, true);
});

test('an action runs with the arguments as given and reports what the plugin says', async (t) => {
  const replies = [{ ok: true, text: 'Kuchyň off.' }, { ok: false, code: 'INVALID_ARGS', message: 'No room called kuchyni.' }, { ok: false, code: 'TIMEOUT' }];
  const devices = [{ instanceId: 'light.kitchen', properties: { name: short('Kuchyň') } }];
  const { phone, ctx, run } = setup(t, { plugins: [HOME], sources: { 'home/device': devices }, invoke: (request, number) => replies[number - 1] });
  assert.deepStrictEqual(await run('home_assistant__set_on', { name: 'Kuchyň', on: false }), { content: 'Kuchyň off.' });
  assert.strictEqual(ctx.started, 1);
  assert.deepStrictEqual(phone.invoked[0], { plugin: HOME.uuid, action: 'set_on', args: { name: 'Kuchyň', on: false }, timeoutMs: 20000 });
  assert.deepStrictEqual(ctx.statuses, [['Home Assistant', 'Kuchyň', 7]]);
  assert.deepStrictEqual(await run('home_assistant__set_on', { name: 'kuchyni', on: true }), { content: 'INVALID_ARGS: No room called kuchyni.', isError: true });
  assert.match((await run('home_assistant__set_on', { name: 'Kuchyň', on: true })).content, /may have happened/);
  assert.deepStrictEqual(ctx.questions, []);
  await run('home_assistant__run_automation', {});
  assert.deepStrictEqual(ctx.questions, [], 'destructive alone does not ask, as in Index');
});

test('a risky action waits for the watch', async (t) => {
  const { phone, ctx, run } = setup(t, { plugins: [HOME] });
  await run('home_assistant__unlock', { name: 'Vchod', code: 12 });
  await run('home_assistant__sendmessage', { text: 'Už jedu,\n\nHome Assistant', to: 'Petr' });
  assert.deepStrictEqual(ctx.questions, [['Odemknout?', 'Home Assistant\n12, Vchod'], ['Odeslat?', 'Home Assistant\nto: Petr, Už jedu, Home Assistant']]);
  assert.strictEqual(phone.invoked.length, 2);
  for (const answer of [false, null]) {
    ctx.answer = answer;
    const result = await run('home_assistant__unlock', { name: 'Vchod' });
    assert.match(result.content, /^Not done/);
  }
  assert.deepStrictEqual([phone.invoked.length, ctx.started], [2, 2]);
});

test('the question says who gets it and how much before the rest', (t) => {
  const { showArgs } = setup(t, {}).phone.load('plugins.js');
  assert.strictEqual(showArgs({ subject: 'Později', text: 'Přijdu v pět.', to: [{ name: 'Jana Nováková', email: 'jana.novakova@firma.example' }] }),
    'to: Jana Nováková, to: jana.novakova@firma.example, Později, Přijdu v pět.');
  assert.strictEqual(showArgs({ to: ['jana@firma.example'], subject: 'Ahoj', inReplyTo: `<${'CAF6'.repeat(15)}@mail.example>` }).split(', ')[0], 'to: jana@firma.example');
  assert.strictEqual(showArgs({ body: { Message: { subject: 'Ahoj', body: { content: 'Posílám ti smlouvu.' }, toRecipients: [{ emailAddress: { address: 'jana@firma.example' } }] } } }),
    'to recipients: jana@firma.example, Ahoj, Posílám ti smlouvu.', 'however deep it is');
  assert.strictEqual(showArgs({ transfers: [{ to: { name: 'Petr Dlouhý' }, amount: 50000 }, { to: { name: 'Jana' }, amount: 5 }] }), 'to: Petr Dlouhý, 50000, to: Jana, 5');
  assert.strictEqual(showArgs({ from: { account: 'CZ11' }, to: { account: 'CZ22' }, amount: 500 }), 'from: CZ11, to: CZ22, 500');
  assert.strictEqual(showArgs({ note: 'x', from: 'Běžný účet', to_account: 'Spořicí účet', amount: 5000 }), 'to account: Spořicí účet, 5000, x, from: Běžný účet');
});

test('opening a garage door or a gate waits for the watch, whatever it is meant by', async (t) => {
  const device = (id, type, name, room) => ({ instanceId: id, properties: { name: short(name), type: short(type), room: short(room) } });
  const devices = [
    device('cover.vrata', 'cover', 'Garážová vrata', 'Garáž'), device('cover.shelly_2', 'cover', 'Hlavní brána', 'Dvůr'),
    device('cover.roleta', 'cover', 'Roleta', 'Obývák'), device('switch.gate1', 'outlet', 'Gate1', 'Dvůr'),
    device('switch.garaz', 'switch', 'Osvětlení garáže', 'Garáž'), device('switch.kavovar', 'switch', 'Kávovar', 'Kuchyň'),
    device('light.garaz', 'light', 'Garáž', 'Garáž')
  ];
  const automations = [device('script.prijezd', 'script', 'Otevřít vrata a rozsvítit světla'), device('scene.kino', 'scene', 'Kino'),
    device('automation.a1', 'automation', 'Odemknout domov'), device('script.a2', 'script', 'Vypnout alarm')];
  const HOUSE = Object.assign({}, HOME, {
    sources: [{ category: 'home', items: ['device', 'automation'], properties: { name: ['shortText'] } }],
    actions: ['set_on', 'toggle', 'run_automation', 'turn_on', 'activate_scene'].map((name) => ({ name: name }))
  });
  const all = { 'home/device': (subscription) => subscription.onData({ instances: devices }), 'home/automation': automations };
  const sources = Object.assign({}, all);
  const { phone, ctx, run } = setup(t, { plugins: [HOUSE], sources: sources });
  const asked = async (args, action) => {
    ctx.questions = [];
    await run(`home_assistant__${action || 'set_on'}`, args);
    return ctx.questions.map((question) => question.join(' ').replace('Home Assistant\n', '')).join();
  };
  for (const [args, answer, action] of [
    [{ on: true, name: 'vrata' }, 'Otevřít? Garážová vrata'],
    [{ on: true, name: 'hlavní' }, 'Otevřít? Hlavní brána'],
    [{ on: true, instanceId: 'cover.shelly_2' }, 'Otevřít? Hlavní brána'],
    [{ on: true, name: 'cover.shelly_2' }, 'Otevřít? Hlavní brána'],
    [{ on: true, type: 'cover' }, 'Otevřít? Garážová vrata, Hlavní brána'],
    [{ on: true, name: 'all blinds' }, 'Otevřít? Garážová vrata, Hlavní brána'],
    [{ on: true, room: 'garáž' }, 'Otevřít? Garážová vrata'],
    [{ on: true, name: 'the gate1 plug' }, 'Otevřít? Gate1'],
    [{ on: false, name: 'vrata' }, 'Přepnout? Garážová vrata', 'toggle'],
    [{ name: 'vrata' }, 'Otevřít? Garážová vrata', 'turn_on'],
    [{ name: 'Gate1' }, 'Spustit? Gate1', 'activate_scene'],
    [{ name: 'otevřít vrata script' }, 'Spustit? Otevřít vrata a rozsvítit světla', 'run_automation'],
    [{ name: 'odemknout domov' }, 'Spustit? Odemknout domov', 'run_automation'],
    [{ name: 'vypnout alarm' }, 'Spustit? Vypnout alarm', 'run_automation'],
    [{ on: true, name: 'Roleta' }, ''],
    [{ on: true, room: 'Obývák', type: 'blinds' }, ''],
    [{ on: true, name: 'Osvětlení garáže' }, ''],
    [{ on: true, name: 'garáž' }, '', 'set_on'],
    [{ on: true, name: 'Kávovar' }, ''],
    [{ name: 'kino' }, '', 'run_automation']
  ]) assert.strictEqual(await asked(args, action), answer, JSON.stringify(args));

  const looked = phone.subscribed.length;
  for (const args of [{ on: false, name: 'vrata' }, { on: true, room: 'Garáž', type: 'light' }, { on: true, item: 'room_lights', instanceId: 'garaz' }]) {
    assert.strictEqual(await asked(args), '', JSON.stringify(args));
  }
  assert.strictEqual(phone.subscribed.length, looked, 'closing and lights do not wait for the devices');

  // The gate may be among those that are missing.
  const many = Array.from({ length: 199 }, (_, i) => device(`light.l${i}`, 'light', `Lampa ${i}`, 'Kuchyň'));
  for (const source of [(subscription) => subscription.onError({ code: 'PLUGIN_UNAVAILABLE' }), [], many.concat(devices[5])]) {
    sources['home/device'] = source;
    assert.strictEqual(await asked({ on: true, name: 'hlavní' }), 'Otevřít? hlavní');
    assert.strictEqual(await asked({ on: true, room: 'Dvůr', type: 'cover' }), 'Otevřít? Dvůr, cover');
    assert.strictEqual(await asked({ on: true, instanceId: 'cover.shelly_2' }), 'Otevřít? cover.shelly_2');
    assert.strictEqual(await asked({ on: true, instanceId: 'switch.kavovar' }), '');
  }
  assert.strictEqual(await asked({ on: true, name: 'kávovar' }), '', 'known to be harmless');

  sources['home/device'] = all['home/device'];
  const before = phone.invoked.length;
  ctx.answer = false;
  assert.match((await run('home_assistant__set_on', { on: true, name: 'vrata' })).content, /^Not done, .* no to Garážová vrata/);
  sources['home/device'] = () => ctx.signal.cancel(new Error('cancelled'));
  ctx.answer = true;
  await run('home_assistant__set_on', { on: true, name: 'vrata' }).catch(() => {});
  assert.strictEqual(phone.invoked.length, before);
  assert.strictEqual(phone.open, 0);
});

test('permissions: the watch says when the phone is asking, a refusal is final', async (t) => {
  let state = 'prompt';
  let refusal = null;
  const { phone, ctx, run } = setup(t, {
    plugins: [HOME, WEATHER],
    permission: () => Promise.resolve(state),
    invoke: () => { if (state === 'prompt') { state = 'granted'; return { ok: false, code: 'PERMISSION_DENIED' }; } return { ok: true }; },
    sources: { 'weather/location': (subscription) => { refusal = subscription; subscription.onError({ code: 'PERMISSION_DENIED' }); } }
  });
  const waiting = run('get_weather', {});
  await phone.settle();
  refusal.onData({ instances: [{ instanceId: '1', properties: { name: short('Praha') } }] });
  assert.match((await waiting).content, /Praha/, 'goes on by itself after the user allows it');
  assert.strictEqual(ctx.statuses.pop()[0], 'Povol to v telefonu');

  assert.match((await run('home_assistant__set_on', { on: true })).content, /has not allowed/, 'refused for good while it was asked');
  state = 'denied';
  assert.match((await run('home_assistant__set_on', { on: true })).content, /allow Home Assistant for Skippy/);
  assert.match((await run('get_weather', {})).content, /allow Weather for Skippy/);
  assert.strictEqual(phone.invoked.length, 1);
  assert.strictEqual(phone.open, 0);
});

test('permissions: a plugin of the Pebble app itself waits for a slow answer', async (t) => {
  const { phone, run } = setup(t, {
    plugins: [Object.assign({}, PHONE, { actions: [{ name: 'ring', description: '', callerPermissions: [{ name: 'FindMyPhone' }] }] })],
    // The app calls the second permission denied for its own plugins, which do not need it.
    permission: (name) => Promise.resolve(/InvokeAction$/.test(name) ? 'denied' : 'prompt'),
    invoke: (request, number) => (number < 2 ? { ok: false, code: 'PERMISSION_DENIED' } : { ok: true })
  });
  assert.deepStrictEqual(await run('find_my_phone__ring', {}), { content: 'Done.' });
  assert.strictEqual(phone.invoked.length, 2);
});

test('permissions: a refusal ends the wait for a source at once', async (t) => {
  let state = 'prompt';
  let asked = null;
  const { phone, run } = setup(t, {
    plugins: [WEATHER], permission: () => Promise.resolve(state), sources: { 'weather/location': (subscription) => { asked = subscription; } }
  });
  const waiting = run('get_weather', {});
  await phone.settle();
  state = 'denied';
  asked.onError({ code: 'PERMISSION_DENIED' });
  assert.match((await waiting).content, /allow Weather for Skippy/);
});

test('weather: a card for now and for a later day', async (t) => {
  const start = seconds(2026, 11, 29);
  const days = (values) => ({ series: { start, stepSec: 86400, numericValue: { values, unit: '°C' } } });
  const words = (stepSec, values) => ({ series: { start, stepSec, longText: { values } } });
  const praha = {
    instanceId: 'p',
    properties: {
      name: short('Praha'),
      temperature: { shortText: { text: '-1°C' }, numericValue: { value: -1.4, unit: '°C' } },
      condition_code: { longText: { text: 'light_snow' } },
      hourly_condition: words(3600, Array.from({ length: 48 }, (_, hour) => `h${hour}`)),
      daily_high: days([1, 3, null]),
      daily_low: days([-4, -6, 0]),
      daily_condition_code: words(86400, ['sun', 'cloudy', 'sun'])
    }
  };
  const { run } = setup(t, { plugins: [WEATHER], sources: { 'weather/location': [praha, { instanceId: 'b', properties: { name: short('Brno') } }] } });
  const now = await run('get_weather', {});
  assert.deepStrictEqual(now.card, { CARD: 1, ICON: 6, CAPTION: 'Praha', VALUE: '-1', UNIT: '°C' });
  assert.match(now.content, /hourly_condition:\n2026-12-29T14:00: h14\n/, 'hours that are over are left out');
  assert.match(now.content, /daily_high \(°C\), daily_low \(°C\):\n2026-12-29: 1, -4\n2026-12-30: 3, -6\n2026-12-31: \?, 0\nThe card has/);
  const later = await run('get_weather', { place: 'praha', day: '2026-12-30' });
  assert.deepStrictEqual(later.card, { CARD: 1, ICON: 3, CAPTION: 'Praha, zítra', VALUE: '3/-6', UNIT: '°C' });
  const missing = await run('get_weather', { day: '2027-01-20' });
  assert.ok(!missing.card && /no forecast for that day/.test(missing.content));
  assert.match((await run('get_weather', { place: 'London' })).content, /only for: Praha, Brno/);
  assert.match((await run('get_weather', { day: 'zítra' })).content, /day must be/);
});

test('weather: several days and a part of a day', async (t) => {
  const start = seconds(2026, 11, 29);
  const series = (stepSec, shape, values) => ({ series: { start, stepSec, [shape]: { values, unit: '°C' } } });
  const place = {
    instanceId: 'p',
    properties: {
      name: short('Praha'),
      temperature: { numericValue: { value: -1.4, unit: '°C' } },
      daily_high: series(86400, 'numericValue', [1, 3, 4.6, null, 5]),
      daily_low: series(86400, 'numericValue', [-4, -6, 0, 0, 2]),
      daily_condition_code: series(86400, 'longText', ['sun', 'cloudy', 'new_code', 'sun', 'heavy_rain']),
      hourly_temperature: series(3600, 'numericValue', Array.from({ length: 48 }, (_, hour) => hour)),
      hourly_condition_code: series(3600, 'longText', Array.from({ length: 48 }, (_, hour) => (hour < 24 ? 'sun' : hour === 44 ? 'heavy_snow' : 'light_snow')))
    }
  };
  const { run, ctx } = setup(t, { plugins: [WEATHER], sources: { 'weather/location': [place] } });
  const card = async (args) => (await run('get_weather', args)).card;
  assert.deepStrictEqual(await card({ day: '2026-12-30', last_day: '2026-12-31' }),
    { CARD: 4, CAPTION: 'Praha', ROWS: 'Středa\t3\t3°/-6°\nČtvrtek\t9\t5°/0°\n' });
  assert.strictEqual((await card({ last_day: '2027-01-05' })).ROWS, 'Dnes\t1\t1°/-4°\nSt\t3\t3°/-6°\nČt\t9\t5°/0°\nSo\t5\t5°/2°\n', 'a day without a forecast is left out');
  assert.strictEqual((await card({ day: '2027-01-02', last_day: '2027-01-03' })).VALUE, '5/2', 'one day left of two');
  assert.strictEqual(await card({ day: '2027-01-20', last_day: '2027-01-21' }), undefined);

  assert.deepStrictEqual(await card({ from_hour: 12, to_hour: 15 }), { CARD: 4, CAPTION: 'Praha', ROWS: '14:00\t1\t14°\n15:00\t1\t15°\n' });
  assert.deepStrictEqual(await card({ day: '2026-12-30', from_hour: 17 }),
    { CARD: 4, CAPTION: 'Praha, zítra', ROWS: '17 h\t6\t41°\n19 h\t7\t43°\n21 h\t6\t45°\n23 h\t6\t47°\n' }, 'heavy snow at 20:00 is not skipped');
  assert.strictEqual((await card({ from_hour: 22, to_hour: 1 })).ROWS, '22 h\t1\t22°\n23 h\t1\t23°\n0 h\t6\t24°\n1 h\t6\t25°\n');
  assert.strictEqual((await card({ from_hour: 6, to_hour: 9 })).VALUE, '-1', 'over already, so the weather now');
  assert.strictEqual((await card({ to_hour: 15 })).ROWS, '14:00\t1\t14°\n15:00\t1\t15°\n');
  assert.match((await run('get_weather', { from_hour: 24 })).content, /from_hour must be/);
  // The model has to know what of all this is on the watch.
  const told = async (args) => (await run('get_weather', args)).content.split('\n').pop();
  assert.strictEqual(await told({ day: '2026-12-30', from_hour: 17 }), 'The card has only: 17 h, 19 h, 21 h, 23 h. A picture stands for the worst weather until the next one.');
  assert.strictEqual(await told({ day: '2026-12-31', from_hour: 17 }), 'The card has only the picture, high and low of the whole day.');
  assert.strictEqual(await told({}), 'The card has only the picture and temperature of now.');
  assert.match((await run('get_weather', { day: '2026-12-31', last_day: '2026-12-30' })).content, /last_day must not/);
  assert.match((await run('get_weather', { last_day: 'neděle' })).content, /last_day must be a date/);
  ctx.hours12 = true;
  assert.strictEqual((await card({ from_hour: 22, to_hour: 1 })).ROWS, '10PM\t1\t22°\n11PM\t1\t23°\n12AM\t6\t24°\n1AM\t6\t25°\n');
  assert.strictEqual((await card({ day: '2026-12-30', from_hour: 8, to_hour: 12 })).ROWS, '8AM\t6\t32°\n10AM\t6\t34°\n12PM\t6\t36°\n', 'five do not fit');
  assert.strictEqual((await card({ to_hour: 15 })).ROWS, '2PM\t1\t14°\n3PM\t1\t15°\n');
});

test('weather: a place far away has its own days and hours', async (t) => {
  const { run } = setup(t, { plugins: [WEATHER], sources: { 'weather/location': (subscription) => subscription.onData({ instances: [place] }) } });
  let place;
  for (const offset of [780, 540, 60, -300, -600]) {
    const start = Date.UTC(2026, 11, 28) / 1000 - offset * 60;
    const series = (stepSec, values) => ({ series: { start, stepSec, numericValue: { values, unit: '°C' } } });
    place = { instanceId: 'p', properties: {
      name: short('Jinde'), utc_offset: { numericValue: { value: offset } },
      daily_high: series(86400, [28, 29, 30, 31]), daily_low: series(86400, [28, 29, 30, 31]),
      hourly_temperature: series(3600, Array.from({ length: 96 }, (_, hour) => 28 + Math.floor(hour / 24) + (hour % 24) / 100))
    } };
    const day = await run('get_weather', { day: '2026-12-31' });
    assert.strictEqual(day.card.VALUE, '31/31', `offset ${offset}`);
    assert.match(day.content, /\n2026-12-31: 31, 31\n/);
    const evening = await run('get_weather', { day: '2026-12-31', from_hour: 0, to_hour: 1 });
    assert.strictEqual(evening.card.ROWS, '0:00\t9\t31°\n1:00\t9\t31°\n', `offset ${offset}`);
  }
  // On the phone it is the 29th, there still the 28th.
  t.mock.timers.setTime(Date.UTC(2026, 11, 29, 9));
  const now = await run('get_weather', { from_hour: 23 });
  assert.strictEqual(now.card.ROWS, '23:00\t9\t28°\n');
  assert.match(now.content, /not in the place's own/);
});

test('calendar: one day as a list, all-day events on their own day', async (t) => {
  const event = (name, start, end, allDay) => ({
    instanceId: name,
    properties: { name: short(name), starts_at: { shortText: { text: 'x' }, timestamp: { value: start } }, ends_at: { timestamp: { value: end } }, all_day: { boolean: { value: !!allDay } } }
  });
  const events = [
    event('Porada', seconds(2026, 11, 29, 15), seconds(2026, 11, 29, 16)),
    event('Dovolená', Date.UTC(2026, 11, 28) / 1000, Date.UTC(2026, 11, 31) / 1000, true),
    event('Noční', seconds(2026, 11, 29, 22), seconds(2026, 11, 30, 6)),
    event('Svátek', Date.UTC(2026, 11, 30) / 1000, Date.UTC(2026, 11, 31) / 1000, true),
    event('Zubař', seconds(2026, 11, 30, 9), seconds(2026, 11, 31)),
    event('Silvestr', seconds(2026, 11, 31, 18, 30), seconds(2027, 0, 1, 2))
  ];
  const { run, ctx } = setup(t, { plugins: [CALENDAR], sources: { 'calendar/event': events } });
  const tomorrow = await run('get_calendar', { day: '2026-12-30', show_list: true });
  assert.deepStrictEqual(tomorrow.card, { CARD: 3, CAPTION: 'Zítra', ROWS: 'celý den\tDovolená\ndo 6:00\tNoční\ncelý den\tSvátek\n9:00\tZubař\n' });
  assert.match(tomorrow.content, /- Wednesday 2026-12-30 all day: Svátek\n- Wednesday 2026-12-30T09:00 to 2026-12-31T00:00: Zubař$/);
  const week = await run('get_calendar', { show_list: true });
  assert.strictEqual(week.card.ROWS, '15:00\tPorada\ncelý den\tDovolená\n22:00\tNoční\nst\tSvátek\nst 9:00\tZubař\nčt 18:30\tSilvestr\n');
  assert.strictEqual((await run('get_calendar', { show_list: false })).card, undefined);
  assert.strictEqual((await run('get_calendar', { day: '2027-01-03', show_list: true })).content, 'Nothing is in the calendar for that time.');
  // The Pebble app gives seven times 24 hours, so of the last day only a part.
  assert.match((await run('get_calendar', { day: '2027-01-05', show_list: true })).content, /Nothing that starts after 2027-01-05T14:05 can be read/);
  ctx.hours12 = true;
  const { card, content } = await run('get_calendar', { day: '2026-12-30', show_list: true });
  assert.strictEqual(card.ROWS, 'celý den\tDovolená\ndo 6:00 AM\tNoční\ncelý den\tSvátek\n9:00 AM\tZubař\n');
  assert.strictEqual(content, tomorrow.content, 'the model always gets 24 hours');
  events.length = 0;
  assert.match((await run('get_calendar', { show_list: true })).content, /no access to the calendars/);
});

test('through the watch: confirm, act, and a list before the text', async () => {
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const claude = (stop, content) => ({ body: { stop_reason: stop, content } });
  const script = [
    claude('tool_use', [use('a', 'home_assistant__unlock', { name: 'Vchod' })]),
    claude('end_turn', [{ type: 'text', text: 'Odemčeno.' }])
  ];
  const options = { plugins: [HOME], server: (request, number) => script[(number - 1) % 2], store: { keys: { anthropic: 'k' }, settings: { search: false, lang: 'cs' } } };
  const phone = boot(options);
  const sent = await phone.ask('odemkni vchod');
  // The tool stays on the watch until the answer, but nothing the user was asked does.
  const shown = (messages) => messages.map((message) => (message.OP === 11 ? message.TEXT : message.OP));
  assert.deepStrictEqual(shown(sent), ['', 16, 'Home Assistant', 12]);
  assert.deepStrictEqual([sent[1].ID, sent[1].TEXT, sent[1].DETAIL], [1, 'Odemknout?', 'Home Assistant\nVchod']);
  assert.strictEqual(phone.invoked.length, 1);

  phone.confirm = () => 0;
  assert.deepStrictEqual(shown(await phone.ask('odemkni vchod')), ['', 16, '', 12]);

  // An answer to another question must not open the door.
  phone.confirm = () => null;
  await phone.ask('odemkni vchod');
  phone.emit('appmessage', { payload: { OP: 5, SEQ: phone.sent[phone.sent.length - 1].SEQ, ID: 7, KIND: 1 } });
  await phone.settle();
  assert.strictEqual(phone.invoked.length, 1);
  phone.cancel();

  const asking = boot(Object.assign({}, options, {
    permission: () => Promise.resolve('prompt'),
    server: (request, number) => [claude('tool_use', [use('a', 'home_assistant__set_on', { on: true, name: 'Lampa' })]), script[1]][number - 1]
  }));
  assert.deepStrictEqual(shown(await asking.ask('rozsviť lampu')), ['', 'Home Assistant', 16, 'Povol to v telefonu', '', 12]);
});
