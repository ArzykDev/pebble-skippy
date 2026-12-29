const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const KEY = 'sk-fake-0123456789';

const instance = (id, text) => ({ instanceId: id, properties: { value: { shortText: { text } } } });

test('a dark mode schedule may cross midnight', () => {
  const { inSchedule } = boot().load('settings.js');
  const at = (hour, minute) => new Date(2026, 5, 10, hour, minute);
  assert.strictEqual(inSchedule('19:00-07:00', at(23, 30)), true);
  assert.strictEqual(inSchedule('19:00-07:00', at(6, 59)), true);
  assert.strictEqual(inSchedule('19:00-07:00', at(7, 0)), false);
  assert.strictEqual(inSchedule('19:00-07:00', at(18, 59)), false);
  assert.strictEqual(inSchedule('09:30-17:00', at(9, 30)), true);
  assert.strictEqual(inSchedule('09:30-17:00', at(17, 0)), false);
  assert.strictEqual(inSchedule('nonsense', at(12, 0)), false);
});

test('SETTINGS follows the watch and remembers its values', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 22, 0) });
  const phone = boot({ follow: true, language: 'cs-CZ' });
  await phone.settle();
  assert.deepStrictEqual(phone.sent.pop(), { OP: 10, ORB: 0, ACCENT: 0x00AAFF, DARK: 0, LANG: 1, READY: 0 });

  const envelope = { instances: [
    instance('themeHighlightColor', 'Shocking Pink (Crayola)'),
    instance('darkMode', 'Schedule'),
    instance('darkModeSchedule', '21:00-06:00')
  ] };
  phone.subscription.onData(envelope);
  await phone.settle();
  assert.strictEqual(phone.sent.length, 1);
  assert.strictEqual(phone.sent[0].ACCENT, 0xFF55FF);
  assert.strictEqual(phone.sent[0].DARK, 1);
  phone.subscription.onData(envelope);
  await phone.settle();
  assert.strictEqual(phone.sent.length, 1, 'nothing changed, nothing sent');

  const stored = Object.fromEntries([...phone.store].map(([name, value]) => [name, JSON.parse(value)]));
  t.mock.timers.setTime(new Date(2026, 5, 11, 12, 0).getTime());
  const later = boot({ store: stored });
  assert.strictEqual(later.sent[0].ACCENT, 0xFF55FF);
  assert.strictEqual(later.sent[0].DARK, 0, 'the schedule is evaluated again');
});

test('the language of the phone, as Android and the iPhone write it', async () => {
  for (const [language, expected] of [['cs-CZ', 1], ['sk', 1], ['cs_CZ', 1], ['en_CZ', 1], ['en-CZ', 0], ['en_US', 0], ['csb-PL', 0]]) {
    const phone = boot({ language });
    await phone.settle();
    assert.strictEqual(phone.sent.pop().LANG, expected, language);
  }
});

test('the page never gets a key back, not even in an error', async () => {
  const phone = boot({ server: () => ({ status: 401, body: { error: { message: `bad key ${KEY}` } } }) });
  const replies = [
    await phone.page({ type: 'setKey', provider: 'anthropic', key: ` ${KEY} ` }),
    await phone.page({ type: 'get' }),
    await phone.page({ type: 'set', values: { orb: 'bars' } }),
    await phone.page({ type: 'test' }),
    await phone.page({ type: 'models' }),
    await phone.page({ type: 'nonsense' })
  ];
  await phone.settle();
  assert.strictEqual(phone.requests[0].headers['x-api-key'], KEY, 'the provider does get it');
  assert.strictEqual(replies[1].providers[0].hasKey, true);
  assert.match(replies[3].error, /bad key \*\*\*/);
  const everything = JSON.stringify([replies, phone.logs, phone.sent]);
  assert.ok(!everything.includes(KEY));
  assert.strictEqual(phone.sent[phone.sent.length - 1].READY, 1);
  assert.strictEqual(phone.sent[phone.sent.length - 1].ORB, 1);

  const removed = await phone.page({ type: 'setKey', provider: 'anthropic', key: '' });
  assert.strictEqual(removed.providers[0].hasKey, false);
});

test('every value is checked and nothing is stored when one is wrong', async () => {
  const phone = boot();
  const wrong = [
    { provider: 'nobody' }, { orb: 'cube' }, { accent: 'red' }, { theme: 1 }, { lang: 'de' }, { search: 'yes' },
    { about: 'x'.repeat(501) }, { model: 'two words' }, { baseUrl: 'ftp://host' }, { constructor: 1 }, { keys: {} }
  ];
  for (const values of wrong) {
    const reply = await phone.page({ type: 'set', values: Object.assign({ orb: 'bars' }, values) });
    assert.ok(reply.error, JSON.stringify(values));
  }
  assert.ok((await phone.page({ type: 'setKey', provider: 'openai', key: 'a\nb: c' })).error);
  assert.ok((await phone.page({ type: 'setKey', provider: 'nobody', key: 'a' })).error);
  assert.strictEqual(phone.store.size, 0);
});

test('model and address are kept per provider', async () => {
  const phone = boot();
  await phone.page({ type: 'set', values: { model: 'claude-haiku-5-5' } });
  const custom = await phone.page({ type: 'set', values: { model: 'llama', provider: 'custom', baseUrl: ' http://10.0.0.2:11434/v1// ' } });
  assert.strictEqual(custom.model, 'llama');
  assert.strictEqual(custom.baseUrl, 'http://10.0.0.2:11434/v1');
  await phone.settle();
  assert.strictEqual(phone.sent[phone.sent.length - 1].READY, 1, 'a custom server needs no key');
  await phone.page({ type: 'setKey', provider: 'anthropic', key: KEY });
  const back = await phone.page({ type: 'set', values: { provider: 'anthropic', baseUrl: 'https://evil.example' } });
  assert.strictEqual(back.model, 'claude-haiku-5-5');
  await phone.page({ type: 'test' });
  assert.strictEqual((await phone.page({ type: 'set', values: { model: '' } })).model, '');
  await phone.page({ type: 'test' });
  assert.deepStrictEqual(phone.requests.map((request) => [request.url, request.body.model]), [
    ['https://api.anthropic.com/v1/messages', 'claude-haiku-5-5'], ['https://api.anthropic.com/v1/messages', 'claude-opus-5-6']
  ], 'a key only goes to its provider');
});

test('test and models use the chosen provider', async () => {
  const phone = boot({
    store: { settings: { provider: 'openrouter' }, keys: { openrouter: KEY } },
    server: (request) => ({ body: request.method === 'GET'
      ? { data: [
        { id: 'a/tools', name: 'A', supported_parameters: ['tools'] },
        { id: 'a/none', name: 'B', supported_parameters: [] },
        { id: 'a/tools:batch', name: 'C', supported_parameters: ['tools'] }
      ] }
      : { choices: [{ message: { role: 'assistant', content: 'OK' } }] } })
  });
  assert.deepStrictEqual(await phone.page({ type: 'models' }), { models: [{ id: 'a/tools', name: 'A' }] });
  assert.deepStrictEqual(await phone.page({ type: 'test' }), { ok: true, text: 'OK' });
  assert.strictEqual(phone.requests[1].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.strictEqual(phone.requests[1].body.tools, undefined);
});
