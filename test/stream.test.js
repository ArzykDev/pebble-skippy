const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const script = (...replies) => (request, number) => replies[Math.min(number, replies.length) - 1];
const bootWith = (provider, server) => boot({
  server, store: { keys: { [provider]: 'k' }, settings: { provider, search: provider !== 'gemini' } }
});
const last = (messages) => messages[messages.length - 1];

// ---- Claude: https://platform.claude.com/docs/en/build-with-claude/streaming

const claude = (blocks, stop, extra) => ({
  body: [{ type: 'message_start', message: { role: 'assistant', content: [], stop_reason: null, container: null } }, { type: 'ping' }].concat(
    ...blocks.map(([start, ...deltas], index) => [
      { type: 'content_block_start', index, content_block: start },
      ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
      { type: 'content_block_stop', index }
    ]),
    stop ? { type: 'message_delta', delta: Object.assign({ stop_reason: stop }, extra), usage: { output_tokens: 15 } } : [],
    { type: 'message_stop' }
  ).map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
});
const text = (...parts) => [{ type: 'text', text: '' }].concat(parts.map((part) => ({ type: 'text_delta', text: part })));
const thinking = [{ type: 'thinking', thinking: '', signature: '' }, { type: 'signature_delta', signature: 'c2ln' }];
const input = (...parts) => parts.map((part) => ({ type: 'input_json_delta', partial_json: part }));

test('Claude: blocks from a stream go back as if they had come whole', async () => {
  const found = { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://a.example' }] };
  const phone = bootWith('anthropic', script(
    claude([
      thinking,
      text('Hledám'),
      [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }, ...input('', '{"query"', ': "čaj"}')],
      [found],
      text(),
      [{ type: 'tool_use', id: 't1', name: 'set_timer', input: {} }, ...input('{"seconds": 6', '00, "label": "čaj"}')]
    ], 'tool_use', { container: { id: 'c1' } }),
    claude([text('Zazvoním', ' za 10 minut.').concat({ type: 'citations_delta', citation: { url: 'https://a.example' } })], 'end_turn')
  ));
  const sent = await phone.ask('jak dlouho čaj');
  assert.deepStrictEqual([last(sent).OP, last(sent).TEXT, last(sent).CARD], [12, 'Zazvoním za 10 minut.', 2]);
  const [first, second] = phone.requests;
  assert.strictEqual(first.body.stream, true);
  assert.strictEqual(second.body.container, 'c1');
  assert.deepStrictEqual(second.body.messages[1].content, [
    { type: 'thinking', thinking: '', signature: 'c2ln' },
    { type: 'text', text: 'Hledám' },
    { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'čaj' } },
    found,
    { type: 'tool_use', id: 't1', name: 'set_timer', input: { seconds: 600, label: 'čaj' } }
  ]);
  await phone.ask('díky');
  assert.deepStrictEqual(phone.requests[2].body.messages[3].content,
    [{ type: 'text', text: 'Zazvoním za 10 minut.', citations: [{ url: 'https://a.example' }] }]);
});

test('Claude: another model takes over in the middle of a stream', async () => {
  const handover = { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } };
  const phone = bootWith('anthropic', script(claude([
    thinking,
    text('Je to'),
    [{ type: 'tool_use', id: 't1', name: 'set_timer', input: {} }, ...input('{"seconds": 5}')],
    [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }],
    [handover],
    thinking,
    text(' osm.')
  ], 'end_turn')));
  const sent = await phone.ask('kolik');
  assert.deepStrictEqual(sent.map((message) => message.OP), [11, 12], 'the call of the first model does not run');
  assert.strictEqual(last(sent).TEXT, 'Je to osm.');
  await phone.ask('a teď?');
  assert.deepStrictEqual(phone.requests[1].body.messages[1].content.map((block) => block.type), ['text', 'fallback', 'thinking', 'text']);
});

test('Claude: a stream that ends badly is an error', async () => {
  const busy = { body: 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n' };
  const half = claude([text('Je to')]);
  const both = { body: half.body + busy.body };
  for (const [reply, message] of [[busy, 'Overloaded'], [both, 'Overloaded'], [half, 'Unexpected reply'], [{ body: '' }, 'Unexpected reply']]) {
    const answer = last(await bootWith('anthropic', script(reply)).ask('kolik'));
    assert.deepStrictEqual([answer.OP, answer.KIND, answer.TEXT], [13, 5, message]);
  }
  const cut = last(await bootWith('anthropic', script(claude([
    text('Dlouhé'), [{ type: 'tool_use', id: 't1', name: 'set_timer', input: {} }, ...input('{"sec')]
  ], 'max_tokens'))).ask('kolik'));
  assert.deepStrictEqual([cut.OP, cut.TEXT], [12, 'Dlouhé']);
  const phone = bootWith('anthropic', script(
    claude([[{ type: 'tool_use', id: 't1', name: 'calculate', input: { expression: '1+1' } }]], 'tool_use'),
    claude([[{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }]], 'max_tokens'),
    claude([text('Ano.')], 'end_turn')
  ));
  await phone.ask('kolik je 1+1');
  assert.strictEqual(last(await phone.ask('určitě?')).TEXT, 'Ano.');
  assert.strictEqual(phone.requests[2].body.messages.length, 1, 'a search without its result is not sent back');
});

// ---- OpenAI's format

const chunks = (...list) => ({
  body: `: OPENROUTER PROCESSING\n\n${list.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`
});
const piece = (delta, finish) => ({ choices: [{ index: 0, delta, finish_reason: finish || null }] });
const call = (index, id, name, args, extra) => piece({ tool_calls: [Object.assign({ index, id, type: 'function', function: { name, arguments: args } }, extra)] });

test('OpenRouter: text, reasoning and calls from a stream', async () => {
  const phone = bootWith('openrouter', script(
    chunks(
      piece({ role: 'assistant', content: '', reasoning_content: '' }),
      piece({ reasoning: 'Pře', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Pře', signature: null }] }),
      piece({ reasoning: 'vod', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'vod', signature: null }] }),
      piece({ reasoning_details: [{ type: 'reasoning.text', index: 0, signature: 'c2ln' }] }),
      piece({ reasoning_details: [{ type: 'reasoning.encrypted', index: 1, data: 'eA' }] }),
      call(0, 'a', 'calculate', ''), call(0, undefined, undefined, '{"expression"'), call(0, '', '', ':"1+1"}'),
      call(1, 'b', 'calculate', '{"expression":"2+2'), call(1, '', '', '"}'),
      piece({ content: '' }, 'tool_calls'),
      Object.assign(piece({ role: 'assistant', content: '' }, 'tool_calls'), { usage: { total_tokens: 9 } })
    ),
    chunks(piece({ role: 'assistant', content: 'Dva' }), piece({ content: ' a čtyři.' }), piece({}, 'stop'), { choices: [], usage: {} })
  ));
  assert.strictEqual(last(await phone.ask('kolik')).TEXT, 'Dva a čtyři.');
  assert.strictEqual(phone.requests[0].body.stream, true);
  const { messages } = phone.requests[1].body;
  const made = (id, expression) => ({ type: 'function', id, function: { arguments: JSON.stringify({ expression }), name: 'calculate' } });
  assert.deepStrictEqual(messages[2], {
    role: 'assistant',
    content: null,
    reasoning_content: '',
    reasoning: 'Převod',
    tool_calls: [made('a', '1+1'), made('b', '2+2')],
    reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Převod', signature: 'c2ln' }, { type: 'reasoning.encrypted', index: 1, data: 'eA' }]
  });
  assert.deepStrictEqual(messages.slice(3).map((message) => message.tool_call_id), ['a', 'b']);
});

// https://developers.openai.com/api/docs/guides/citation-formatting; GLM wrote them on 2026-12-30.
test('OpenRouter: citation marks stay out of the answer, the tools and the conversation', async () => {
  const phone = bootWith('openrouter', script(
    chunks(call(0, 'a', 'set_timer', JSON.stringify({ seconds: 240, label: 'Čaj \ue200cite\ue202turn1view0\ue201' })), piece({}, 'tool_calls')),
    chunks(piece({ content: 'Vyšel 11. prosince 2026. \ue200ci' }), piece({ content: 'te\ue202turn672168search7\ue202turn672168search13\ue201\n\n\ue200cite\ue202Česká televize, 2\ue201Stojí' }),
      piece({ content: ' 5 $\ue200cite\ue202turn0file1\ue202L8-L13\ue201, citelně víc \ue200cite\ue202turn0sea' }), piece({}, 'stop')),
    chunks(piece({ content: 'Ano.' }, 'stop'))
  ));
  const sent = await phone.ask('kdy vyšel');
  const answer = 'Vyšel 11. prosince 2026.\n\nStojí 5 $, citelně víc';
  assert.strictEqual(last(sent).TEXT, answer);
  assert.strictEqual(sent.find((message) => message.OP === 14).TEXT, 'Čaj');
  await phone.ask('určitě?');
  assert.strictEqual(phone.requests[2].body.messages[4].content, answer);
});

test('Gemini: every call has the number 0, and its signature goes back', async () => {
  const signature = { extra_content: { google: { thought_signature: 'c2ln' } } };
  const phone = bootWith('gemini', script(
    chunks(call(0, 'a', 'calculate', '{"expression":"1+1"}', signature), call(0, 'b', 'calculate', '{"expression":"2+2"}'), piece({ role: 'assistant' }, 'stop')),
    chunks(piece({ role: 'assistant', content: 'Hotovo.' }, 'stop'))
  ));
  assert.strictEqual(last(await phone.ask('kolik')).TEXT, 'Hotovo.');
  const calls = phone.requests[1].body.messages[2].tool_calls;
  assert.deepStrictEqual(calls.map((one) => [one.id, JSON.parse(one.function.arguments).expression, one.extra_content]),
    [['a', '1+1', signature.extra_content], ['b', '2+2', undefined]]);
  assert.ok(calls.every((one) => !('index' in one)));
});

test('a stream with an error in it, or without an end', async () => {
  const failed = Object.assign(piece({ content: '' }, 'error'), { error: { code: 429, message: 'Slow down' } });
  const first = last(await bootWith('openrouter', script(chunks(piece({ content: 'Je' }), failed))).ask('kolik'));
  assert.deepStrictEqual([first.OP, first.KIND, first.TEXT], [13, 4, 'Slow down']);
  const second = last(await bootWith('openrouter', script(chunks(piece({ content: 'Je' })))).ask('kolik'));
  assert.deepStrictEqual([second.OP, second.KIND, second.TEXT], [13, 5, 'Unexpected reply']);
});

test('a provider that does not stream is asked once more, for the whole conversation', async () => {
  const phone = bootWith('openrouter', (request) => (request.body.stream
    ? { status: 400, body: { error: { message: 'Your organization must be verified to stream this model.', param: 'stream' } } }
    : { body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Ano.' } }] } }));
  assert.strictEqual(last(await phone.ask('jde to')).TEXT, 'Ano.');
  await phone.ask('určitě?');
  assert.deepStrictEqual(phone.requests.map((request) => !!request.body.stream), [true, false, false]);
  assert.ok(phone.requests[1].body.tools.some((tool) => tool.type === 'openrouter:web_search'), 'the search stays on');
});
