const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const KEY = 'sk-fake-0123456789';

// Answers the requests in order; the last reply repeats.
const script = (...replies) => (request, number) => replies[Math.min(number, replies.length) - 1];

const claude = (stop, content, extra) => ({ body: Object.assign({ stop_reason: stop, content }, extra) });
const text = (value) => ({ type: 'text', text: value });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const thinking = { type: 'thinking', thinking: '', signature: 'c2ln' };

const bootClaude = (server, settings) => boot({
  server, store: { keys: { anthropic: KEY }, settings: Object.assign({ search: false }, settings) }
});
const bootOpenRouter = (server) => boot({
  server, store: { keys: { openrouter: KEY }, settings: { provider: 'openrouter' } }
});
const chat = (message, finish) => ({ body: { choices: [{ finish_reason: finish || 'stop', message: Object.assign({ role: 'assistant' }, message) }] } });
const ops = (messages) => messages.map((message) => message.OP);
const last = (messages) => messages[messages.length - 1];

test('Claude: a question that runs a tool', async () => {
  const phone = bootClaude(script(
    claude('tool_use', [thinking, use('t1', 'set_timer', { seconds: 600, label: 'čaj' })]),
    claude('end_turn', [thinking, text('**Hotovo**, '), text('zazvoním.')])
  ));
  const sent = await phone.ask('nastav časovač na čaj', '3\t2\t1798700400\tvstávat\n4\t1\t17987');
  assert.deepStrictEqual(ops(sent), [11, 14, 12, 12]);
  assert.strictEqual(sent[2].MORE, 1);
  assert.strictEqual(sent[2].CARD, 2);
  assert.deepStrictEqual([sent[3].MORE, sent[3].TEXT, sent[3].CARD, sent[3].WHEN], [0, 'Hotovo, zazvoním.', 2, sent[1].WHEN]);

  const [first, second] = phone.requests;
  assert.strictEqual(first.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(first.headers['x-api-key'], KEY);
  assert.strictEqual(first.headers['anthropic-version'], '2026-10-21');
  assert.strictEqual(first.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.strictEqual(first.body.fallbacks, 'default');
  assert.deepStrictEqual(first.body.output_config, { effort: 'low' });
  ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice'].forEach((name) => assert.ok(!(name in first.body), name));
  assert.ok(!first.body.tools.some((tool) => tool.name === 'web_search'));
  assert.match(first.body.messages[0].content, /id 3: alarm at 2026-12-31T.*"vstávat"/);
  assert.ok(!first.body.messages[0].content.includes('id 4'), 'a line the watch cut off is left out');
  assert.ok(!/20\d\d-/.test(first.body.system), 'no dates in the system prompt');

  assert.deepStrictEqual(second.body.messages[0], first.body.messages[0]);
  assert.deepStrictEqual(second.body.messages[1], { role: 'assistant', content: [thinking, use('t1', 'set_timer', { seconds: 600, label: 'čaj' })] });
  assert.strictEqual(second.body.messages[2].content[0].tool_use_id, 't1');
});

test('Claude: Haiku gets no fallbacks, search only when it is on', async () => {
  const phone = bootClaude(script(claude('end_turn', [text('Ano.')])), { search: true, models: { anthropic: 'claude-haiku-5-5' }, about: 'Bydlím v Brně.' });
  await phone.ask('test');
  const { body, headers } = phone.requests[0];
  assert.ok(!('fallbacks' in body) && !('anthropic-beta' in headers));
  assert.deepStrictEqual(last(body.tools), { type: 'web_search_20260318', name: 'web_search', max_uses: 3 });
  assert.match(body.system, /Information from the user about themselves:\nBydlím v Brně\.$/);
  assert.doesNotMatch(body.system, /no web search/);
  const offline = bootClaude(script(claude('end_turn', [text('Nevím.')])));
  await offline.ask('kdo včera vyhrál');
  assert.match(offline.requests[0].body.system, /You have no web search/);
});

test('the clock of the watch decides how a card writes the time', async () => {
  const at = `${new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10)}T19:30`;
  const reply = script(claude('tool_use', [use('t', 'set_alarm', { at, reminder: false })]), claude('end_turn', [text('Dobře.')]));
  assert.strictEqual(last(await bootClaude(reply).ask('budík', '', false)).VALUE, '19:30');
  const card = last(await bootClaude(reply).ask('budík', '', true));
  assert.strictEqual(card.VALUE, '7:30');
  assert.match(card.UNIT, /^PM/);
});

test('what tools return for one question has a limit', async () => {
  const long = { uuid: 'l', name: 'Knihy', sources: [], actions: [{ name: 'page', parameters: { type: 'object', properties: { number: { type: 'integer' } } } }] };
  const phone = boot({
    plugins: [long], invoke: () => ({ ok: true, text: 'a'.repeat(40000) }), store: { keys: { anthropic: KEY } },
    server: script(...[1, 2, 3, 4, 5].map((number) => claude('tool_use', [use(`p${number}`, 'knihy__page', { number })])), claude('end_turn', [text('Dost.')]))
  });
  await phone.ask('čti');
  const results = phone.requests[5].body.messages.filter((message) => Array.isArray(message.content) && message.content[0].type === 'tool_result');
  assert.deepStrictEqual(results.map((message) => Math.round(message.content[0].content.length / 1000)), [30, 30, 30, 30, 1]);
  assert.match(results[4].content[0].content, /^a{1000}\nThe rest is left out/);
});

test('Claude: parallel calls are answered in one user message, a repeated one with an error', async () => {
  const phone = bootClaude(script(
    claude('tool_use', [
      use('a', 'calculate', { expression: '1+1' }),
      use('b', 'calculate', { expression: '1/0' }),
      use('c', 'calculate', { expression: '1+1' })
    ]),
    claude('end_turn', [text('Dva.')])
  ));
  await phone.ask('kolik je 1+1');
  const { messages } = phone.requests[1].body;
  assert.strictEqual(messages.length, 3);
  assert.deepStrictEqual(messages[2].content.map((block) => [block.type, block.tool_use_id, block.is_error]), [
    ['tool_result', 'a', undefined], ['tool_result', 'b', true], ['tool_result', 'c', true]
  ]);
  assert.match(messages[2].content[2].content, /same call/);
});

test('show_card is the last word: one request, one message, and the conversation goes on', async () => {
  const args = { title: 'Světla', rows: [{ name: 'Kuchyň', value: 'svítí' }], text: '**Jedno** svítí.' };
  const phone = bootClaude(script(claude('tool_use', [thinking, use('a', 'show_card', args)]), claude('end_turn', [text('V kuchyni.')])));
  const sent = await phone.ask('která světla svítí');
  assert.deepStrictEqual(ops(sent), [11, 12]);
  assert.deepStrictEqual([sent[1].MORE, sent[1].CARD, sent[1].CAPTION, sent[1].TEXT], [0, 3, 'Světla', '\tKuchyň\tsvítí\nJedno svítí.']);
  await phone.ask('kde?');
  assert.strictEqual(phone.requests.length, 2);
  assert.deepStrictEqual(phone.requests[1].body.messages.map((message) => message.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.strictEqual(phone.requests[1].body.messages[3].content, 'Jedno svítí.');

  const call = { id: 'c1', type: 'function', function: { name: 'show_card', arguments: JSON.stringify({ title: 'Sněžka', value: '1 603', unit: 'm', text: '' }) } };
  const other = bootOpenRouter(script(chat({ content: null, tool_calls: [call] }), chat({ content: 'Tisíc šest set.' })));
  assert.deepStrictEqual(ops(await other.ask('jak vysoká je sněžka')), [11, 12]);
  await other.ask('cože?');
  assert.deepStrictEqual(other.requests[1].body.messages.slice(1).map((message) => message.role), ['user', 'assistant', 'tool', 'assistant', 'user']);
  assert.strictEqual(other.requests[1].body.messages[4].content, 'Sněžka', 'an empty message would be refused');
});

test('show_card next to a search that has not run yet does not end the answer', async () => {
  const search = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } };
  const show = use('a', 'show_card', { title: 'Sparta', value: '2:1', text: 'Vyhrála.' });
  const phone = bootClaude(script(claude('tool_use', [search, show]), claude('end_turn', [{ type: 'web_search_tool_result', tool_use_id: 's1', content: [] }, text('Vyhrála Sparta.')])));
  assert.strictEqual(last(await phone.ask('jak hrála sparta')).TEXT, 'Vyhrála Sparta.');
  assert.strictEqual(phone.requests.length, 2);
  assert.match(phone.requests[1].body.messages[2].content[0].content, /^Not shown/);
  // When it ran already, the card is the last word.
  const ran = bootClaude(script(claude('tool_use', [search, { type: 'web_search_tool_result', tool_use_id: 's1', content: [] }, show])));
  await ran.ask('jak hrála sparta');
  assert.strictEqual(ran.requests.length, 1);
});

test('show_card next to another call is not shown, it cannot know the result', async () => {
  const phone = bootClaude(script(
    claude('tool_use', [use('a', 'calculate', { expression: '1+1' }), use('b', 'show_card', { title: 'Součet', value: '2', text: 'Dva.' })]),
    claude('end_turn', [text('Hotovo.')])
  ));
  const sent = await phone.ask('kolik je 1+1');
  assert.deepStrictEqual(sent.filter((message) => message.OP === 12).map((message) => [message.MORE, message.CAPTION, message.TEXT]),
    [[1, '1+1', ''], [0, '1+1', 'Hotovo.']]);
});

test('an empty answer under a card leaves a conversation that can go on', async () => {
  const call = { id: 'c1', type: 'function', function: { name: 'calculate', arguments: '{"expression":"1+1"}' } };
  const phone = bootOpenRouter(script(chat({ content: null, tool_calls: [call] }), chat({ content: '' }), chat({ content: 'Tři.' })));
  assert.strictEqual(last(await phone.ask('kolik je 1+1')).VALUE, '2');
  await phone.ask('a plus jedna');
  assert.deepStrictEqual(phone.requests[2].body.messages.slice(1).map((message) => message.role), ['user', 'assistant', 'tool', 'assistant', 'user']);
});

test('Claude: pause_turn is sent back as it is, the container stays for the follow-up', async () => {
  const search = [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } }];
  const phone = bootClaude(script(
    claude('pause_turn', search, { container: { id: 'box1' } }),
    claude('end_turn', [text('Prší.')])
  ), { search: true });
  await phone.ask('jak je venku');
  assert.ok(!('container' in phone.requests[0].body));
  assert.strictEqual(phone.requests[1].body.container, 'box1');
  assert.deepStrictEqual(phone.requests[1].body.messages.slice(1), [{ role: 'assistant', content: search }]);
  await phone.ask('a zítra');
  assert.strictEqual(phone.requests[2].body.container, 'box1');
});

test('a follow-up repeats the history byte for byte, also after a restart', async () => {
  const server = script(
    claude('tool_use', [thinking, use('t1', 'calculate', { expression: '2*3' })]),
    claude('end_turn', [thinking, text('Šest.')])
  );
  const phone = bootClaude(server);
  await phone.ask('kolik je 2*3');
  await phone.ask('a krát dvě');
  const [, second, third] = phone.requests.map((request) => request.body);
  assert.strictEqual(third.messages.length, 5);
  assert.strictEqual(JSON.stringify(third.messages.slice(0, 3)), JSON.stringify(second.messages));
  assert.deepStrictEqual(third.messages[3], { role: 'assistant', content: [thinking, text('Šest.')] });
  assert.strictEqual(third.system, second.system);
  assert.deepStrictEqual(third.tools, second.tools);

  const stored = Object.fromEntries([...phone.store].map(([name, value]) => [name, JSON.parse(value)]));
  const restarted = boot({ server: () => claude('end_turn', [text('Ano.')]), store: stored });
  await restarted.ask('ještě');
  assert.strictEqual(JSON.stringify(restarted.requests[0].body.messages.slice(0, 5)), JSON.stringify(third.messages));
});

test('a conversation ends after 5 minutes, 20 questions or a change of model', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1.8e12 });
  const phone = bootClaude(script(claude('end_turn', [text('Ano.')])));
  const lengthAfterAsking = async () => {
    await phone.ask('co');
    return last(phone.requests).body.messages.length;
  };
  assert.strictEqual(await lengthAfterAsking(), 1);
  t.mock.timers.tick(299 * 1000);
  assert.strictEqual(await lengthAfterAsking(), 3);
  t.mock.timers.tick(300 * 1000);
  assert.strictEqual(await lengthAfterAsking(), 1);
  for (let question = 2; question <= 20; question += 1) assert.strictEqual(await lengthAfterAsking(), question * 2 - 1);
  assert.strictEqual(await lengthAfterAsking(), 1);
  await phone.page({ type: 'set', values: { model: 'claude-sonnet-5-6' } });
  assert.strictEqual(await lengthAfterAsking(), 1);
});

test('a full storage does not stop the conversation', async () => {
  const phone = bootClaude(script(claude('end_turn', [text('Ano.')])));
  phone.storageFull = true;
  assert.strictEqual(last(await phone.ask('co')).TEXT, 'Ano.');
  await phone.ask('a dál');
  assert.strictEqual(phone.requests[1].body.messages.length, 3);
});

test('failures become an ERROR of the right kind and leave the conversation alone', async () => {
  const refused = (status, message) => ({ status, body: { error: { message } } });
  const cases = [
    [claude('refusal', []), 7],
    ['error', 2], ['blocked', 8],
    [refused(401, `no ${KEY}`), 3], [refused(403, ''), 3],
    [{ status: 400, body: [{ error: { code: 400, message: 'Please pass a valid API key' } }] }, 3],
    [refused(429, 'slow down'), 4], [refused(402, 'pay'), 4], [refused(400, 'Your credit balance is too low'), 4],
    [refused(400, 'bad request'), 5], [refused(529, 'overloaded'), 5], [{ status: 200, body: '<html>' }, 5],
    [claude('end_turn', []), 5],
    [claude('tool_use', [use('x', 'nope', {})]), 5]
  ];
  let reply = claude('end_turn', [text('Ano.')]);
  const phone = bootClaude(() => reply);
  await phone.ask('první');
  for (const [failure, kind] of cases) {
    reply = failure;
    const sent = await phone.ask('druhá');
    assert.deepStrictEqual([last(sent).OP, last(sent).KIND], [13, kind], JSON.stringify(failure));
    assert.ok(!JSON.stringify(sent).includes(KEY));
  }
  // The last case never stops calling tools.
  assert.strictEqual(phone.requests.length, 1 + cases.length - 1 + 8);
  reply = claude('end_turn', [text('Ano.')]);
  await phone.ask('třetí');
  const { messages } = last(phone.requests).body;
  assert.strictEqual(messages.length, 3);
  assert.match(messages[0].content, /první$/);
});

test('without a key nothing is sent out', async () => {
  const phone = boot();
  const sent = await phone.ask('co');
  assert.deepStrictEqual([ops(sent), sent[0].KIND, phone.requests.length], [[13], 1, 0]);
});

test('a refused permission is told from a missing connection', async () => {
  const asked = [];
  const phone = boot({
    store: { keys: { custom: KEY }, settings: { provider: 'custom', baseUrls: { custom: 'http://192.168.1.5:11434/v1' }, models: { custom: 'm' } } },
    server: () => 'error',
    permission: (name) => { asked.push(name); return Promise.resolve(asked.length === 1 ? 'prompt' : 'granted'); }
  });
  assert.deepStrictEqual(last(await phone.ask('co')).KIND, 8);
  assert.deepStrictEqual(last(await phone.ask('co')).KIND, 2);
  await phone.page({ type: 'set', values: { baseUrl: 'https://ai.example.com:8443/v1' } });
  await phone.ask('co');
  assert.deepStrictEqual(asked, ['LocalNetwork', 'LocalNetwork', 'Internet/ai.example.com']);
});

test('CANCEL aborts the request, says nothing more and restores the conversation', async () => {
  let reply = claude('end_turn', [text('Ano.')]);
  const phone = bootClaude(() => reply);
  await phone.ask('první');
  reply = 'hang';
  const sent = await phone.ask('druhá');
  assert.deepStrictEqual(ops(sent), [11]);
  phone.sent.length = 0;
  phone.cancel();
  await phone.settle();
  assert.strictEqual(phone.requests[1].aborted, true);
  assert.deepStrictEqual(phone.sent, []);
  reply = claude('end_turn', [text('Ne.')]);
  assert.strictEqual(last(await phone.ask('třetí')).TEXT, 'Ne.');
  assert.strictEqual(phone.requests[2].body.messages.length, 3);
});

test('a new question replaces the running one', async () => {
  let reply = 'hang';
  const phone = bootClaude(() => reply);
  const first = (await phone.ask('první'))[0].SEQ;
  reply = claude('end_turn', [text('Ano.')]);
  const sent = await phone.ask('druhá');
  assert.strictEqual(phone.requests[0].aborted, true);
  assert.deepStrictEqual(ops(sent), [11, 12]);
  assert.ok(sent.every((message) => message.SEQ === first + 1));
});

test('after 75 s the request is aborted and the watch hears why', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1.8e12 });
  let reply = claude('tool_use', [use('t1', 'calculate', { expression: '1/0' })]);
  const phone = bootClaude((request, number) => (number === 1 ? reply : 'hang'));
  await phone.ask('co');
  t.mock.timers.tick(74999);
  await phone.settle();
  assert.strictEqual(phone.requests[1].aborted, false);
  t.mock.timers.tick(1);
  await phone.settle();
  assert.strictEqual(phone.requests[1].aborted, true);
  assert.deepStrictEqual([last(phone.sent).OP, last(phone.sent).KIND], [13, 6]);
  assert.strictEqual(phone.store.has('conversation'), false);
});

test('a failure after something was done keeps the card instead of an ERROR', async () => {
  const broken = { status: 529, body: { error: { message: 'Overloaded' } } };
  let phone = bootClaude(script(claude('tool_use', [use('t1', 'set_timer', { seconds: 60 })]), broken));
  let sent = await phone.ask('časovač na minutu');
  assert.deepStrictEqual(ops(sent), [11, 14, 12, 12]);
  assert.deepStrictEqual([last(sent).MORE, last(sent).CARD], [0, 2]);
  assert.match(last(sent).TEXT, /did not arrive|nedorazil/);
  await phone.ask('a zruš ho');
  assert.deepStrictEqual(last(phone.requests).body.messages.map((message) => message.role), ['user', 'assistant', 'user', 'assistant', 'user']);

  phone = bootClaude(script(claude('tool_use', [use('t1', 'cancel_clock', { kind: 'all' })]), claude('end_turn', [])));
  sent = await phone.ask('zruš všechno');
  assert.deepStrictEqual([last(sent).OP, last(sent).CARD], [12, 0]);
  assert.match(last(sent).TEXT, /did not arrive|nedorazil/);
});

test('the model hears that a second card replaced the first', async () => {
  const phone = bootClaude(script(
    claude('tool_use', [use('a', 'calculate', { expression: '1+1' }), use('b', 'calculate', { expression: '2+2' })]),
    claude('end_turn', [text('Dva a čtyři.')])
  ));
  await phone.ask('kolik je 1+1 a 2+2');
  const [first, second] = phone.requests[1].body.messages[2].content;
  assert.match(first.content, /already shows this/);
  assert.match(second.content, /instead of the earlier result/);
});

test('what is set on the watch is only mentioned when something is', async () => {
  const phone = bootClaude(script(claude('end_turn', [text('Půl jedné.')]), claude('end_turn', [text('V 9.')])));
  await phone.ask('kolik je hodin');
  await phone.ask('kdy mám budík', '7\t2\t1798000000\t');
  const [first, second] = [phone.requests[0], phone.requests[1]].map((request) => last(request.body.messages).content);
  assert.match(first, /^\[Context\]\nNow: .+\n\[Question\]\nkolik je hodin$/);
  await phone.ask('a teď?', '', true);
  assert.match(last(phone.requests[2].body.messages).content, /^\[Context\]\nNow: .+\nWrite times of day like 2:30 PM\.\n\[Question\]/);
  assert.match(second, /^\[Context\]\nNow: .+\nSet on the watch:\n- id 7: alarm at .+\n\[Question\]\nkdy mám budík$/);
});

test('a running timer is described with the seconds it has left', async () => {
  const phone = bootClaude(script(claude('end_turn', [text('Ano.')])));
  await phone.ask('kolik zbývá', `7\t1\t${Math.round(Date.now() / 1000) + 22}\tčaj\n`);
  assert.match(phone.requests[0].body.messages[0].content, /id 7: timer at \S+, 2[123] s left "čaj"/);
});

test('Claude: an older model gets the older search, text before a search is left out', async () => {
  const phone = bootClaude(script(claude('end_turn', [
    text('Podívám se.'), { type: 'server_tool_use', id: 's', name: 'web_search', input: {} },
    { type: 'web_search_tool_result', tool_use_id: 's', content: [] }, text('Zítra '), text('bude 5 °C.')
  ])), { search: true, models: { anthropic: 'claude-haiku-4-5' } });
  assert.strictEqual(last(await phone.ask('počasí')).TEXT, 'Zítra bude 5 °C.');
  assert.strictEqual(last(phone.requests[0].body.tools).type, 'web_search_20250305');
});

test('a watch that does not confirm a timer makes the tool fail after 5 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = bootClaude(script(
    claude('tool_use', [use('t1', 'set_timer', { seconds: 60 })]),
    claude('end_turn', [text('Nevím.')])
  ));
  phone.clock = () => null;
  await phone.ask('časovač');
  assert.strictEqual(phone.requests.length, 1);
  t.mock.timers.tick(5000);
  await phone.settle();
  const [result] = phone.requests[1].body.messages[2].content;
  assert.strictEqual(result.is_error, true);
  assert.match(result.content, /did not confirm/);
  assert.strictEqual(last(phone.sent).CARD, 0);
});

test('OpenRouter: search is dropped after a 400, unknown fields in tool calls survive', async () => {
  const call = {
    id: 'c1', type: 'function', index: 0,
    function: { name: 'convert_currency', arguments: '{"amount":50,"from":"EUR","to":"CZK"}' },
    extra_content: { google: { thought_signature: 'abc' } }
  };
  const replies = [
    { status: 400, body: { error: { message: 'unknown tool type' } } },
    chat({ content: null, tool_calls: [call, { id: 'c2', type: 'function', function: { name: 'calculate', arguments: '{"expr' } }], reasoning_details: [{ data: 'x' }] }, 'tool_calls'),
    chat({ content: 'Něco přes tisíc [1].' }),
    chat({ content: 'Jo.' })
  ];
  const phone = bootOpenRouter((request) => (/frankfurter/.test(request.url)
    ? { body: { date: '2026-12-29', rate: 24.514 } }
    : replies.shift()));
  const sent = await phone.ask('kolik je 50 eur');
  assert.deepStrictEqual(ops(sent), [11, 11, 12, 12]);
  assert.deepStrictEqual([sent[1].KIND, sent[1].ICON, sent[1].DETAIL], [2, 1, 'frankfurter.dev']);
  assert.deepStrictEqual([sent[3].TEXT, sent[3].VALUE, sent[3].UNIT], ['Něco přes tisíc.', '1,226', 'CZK']);

  const models = phone.requests.filter((request) => /openrouter/.test(request.url));
  assert.strictEqual(models[0].headers.Authorization, `Bearer ${KEY}`);
  assert.deepStrictEqual(last(models[0].body.tools), { type: 'openrouter:web_search', parameters: { max_results: 3 } });
  assert.deepStrictEqual(models[0].body.messages, models[1].body.messages);
  assert.strictEqual(models[1].body.tools.length, models[0].body.tools.length - 1);
  const { messages } = models[2].body;
  assert.deepStrictEqual(messages[2].tool_calls[0], call);
  assert.deepStrictEqual(messages[2].reasoning_details, [{ data: 'x' }]);
  assert.deepStrictEqual(messages.slice(3).map((message) => [message.role, message.tool_call_id]), [['tool', 'c1'], ['tool', 'c2']]);
  assert.match(messages[4].content, /^Error: .*valid JSON/);

  await phone.ask('fakt?');
  assert.strictEqual(last(phone.requests).body.tools.length, models[1].body.tools.length, 'search stays off');
  assert.deepStrictEqual(last(phone.requests).body.messages.slice(0, 5), messages);
});

test('OpenAI and Gemini get the fields their models need', async () => {
  const bodyFor = async (provider, model) => {
    const phone = boot({
      plugins: [{ uuid: 'p', name: 'Phone', sources: [], actions: [{ name: 'ring', description: 'Ring.' }] }],
      server: () => (provider === 'gemini' ? { body: { status: 'completed', steps: [] } } : chat({ content: 'OK' })),
      store: { keys: { [provider]: KEY }, settings: { provider, models: { [provider]: model } } }
    });
    await phone.ask('co');
    return phone.requests[0].body;
  };
  const luna = await bodyFor('openai');
  assert.deepStrictEqual([luna.model, luna.reasoning_effort, 'max_tokens' in luna, luna.max_completion_tokens > 0], ['gpt-6-luna', 'none', false, true]);
  assert.ok(!('reasoning_effort' in await bodyFor('openai', 'gpt-6.2-sol')));
  const gemini = await bodyFor('gemini');
  assert.deepStrictEqual([gemini.model, gemini.generation_config], ['gemini-3.5-flash-lite', { max_output_tokens: 8000 }]);
  assert.strictEqual((await bodyFor('gemini', 'gemini-3.8-flash')).generation_config.thinking_level, 'low');
  const ring = (body) => body.tools.map((tool) => tool.function || tool).find((tool) => tool.name === 'phone__ring');
  assert.ok(!('parameters' in ring(gemini)), 'Gemini refuses an object without properties');
  assert.deepStrictEqual(ring(luna).parameters.properties, {});
});

test('a call that is made again after it was refused is run', async () => {
  const again = (id) => claude('tool_use', [use(id, 'calculate', { expression: '1+1' })]);
  const phone = bootClaude(script(again('a'), again('b'), again('c'), claude('end_turn', [text('Dva.')])));
  await phone.ask('kolik je 1+1');
  assert.deepStrictEqual(
    phone.requests[3].body.messages.filter((message) => Array.isArray(message.content) && message.content[0].type === 'tool_result').map((message) => message.content[0].is_error),
    [undefined, true, undefined]
  );
});

test('Markdown and citations are taken out of the answer', () => {
  const { plain } = boot().load('agent.js');
  const cases = {
    '## Nadpis\n\n\n\n**Tučně** a *kurzíva* a `kód`': 'Nadpis\n\nTučně a kurzíva a kód',
    '* jedna\n  - dva\n1. tři': '- jedna\n- dva\n1. tři',
    '2*3*4 = 24 a snake_case_name': '2*3*4 = 24 a snake_case_name',
    'Viz [Wikipedie](https://cs.wikipedia.org/wiki/A_(b)).': 'Viz Wikipedie.',
    'Prší ([chmi.cz](https://chmi.cz/a), [b](http://b)).': 'Prší.',
    'Prší [1][2], víc na https://chmi.cz/a?b=c.': 'Prší, víc na.',
    'Prší【1†zdroj】.': 'Prší.',
    'Prší.[[1]](https://x.ai/a)[[2]](https://x.ai/b) Kniha [1984](https://a.cz) [2](https://b.cz)': 'Prší. Kniha 1984',
    '-5 °C\n---\nkonec': '-5 °C\n\nkonec'
  };
  Object.keys(cases).forEach((source) => assert.strictEqual(plain(source), cases[source]));
});

test('a long answer is cut at a word', async () => {
  const phone = bootClaude(script(claude('max_tokens', [text('příliš žluťoučký kůň '.repeat(100))])));
  const answer = last(await phone.ask('povídej')).TEXT;
  assert.ok(Buffer.byteLength(answer) <= 1000 && Buffer.byteLength(answer) > 950);
  assert.match(answer, /(příliš|žluťoučký|kůň)…$/);
});

test('an answer cut off inside a tool call is shown but not continued', async () => {
  const phone = bootClaude(script(claude('max_tokens', [text('Takže'), use('t1', 'calculate', {})]), claude('end_turn', [text('Ano.')])));
  assert.strictEqual(last(await phone.ask('co')).TEXT, 'Takže');
  await phone.ask('a dál');
  assert.strictEqual(phone.requests[1].body.messages.length, 1);
});
