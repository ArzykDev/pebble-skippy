const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const TOKEN = 'token-of-the-user';
const URL = 'https://mcp.example/secret-path/mcp';
const DAY = 24 * 3600 * 1000;

const tool = (name, more) => Object.assign({ name, description: `Does ${name}. And more.`, inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }, more);
const result = (request, value) => ({ body: { jsonrpc: '2.0', id: request.body.id, result: Object.assign({ resultType: 'complete' }, value) } });
const refuse = (request, status, code, message) => ({ status, body: { jsonrpc: '2.0', id: request.body.id === undefined ? null : request.body.id, error: { code, message } } });
const text = (value) => ({ content: [{ type: 'text', text: value }] });

// A server of 2026-07-28. `run` answers tools/call.
const modern = (tools, run) => (request) => (request.body.method === 'tools/list'
  ? result(request, { tools }) : run ? run(request) : result(request, text('Hotovo')));

// A server that wants a handshake and answers with events.
function handshake(tools, run) {
  const server = (request) => {
    const events = (value) => ({ headers: { 'content-type': 'text/event-stream' }, body: [
      'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{"data":"beru"}}\r\n\r\n',
      `: ping\r\n\r\nid: 7\r\nevent: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: request.body.id, result: value })}\r\n\r\n`
    ].join('') });
    if (request.body.method === 'initialize') {
      server.session += 1;
      const reply = events({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      reply.headers['mcp-session-id'] = `s${server.session}`;
      return reply;
    }
    const session = request.headers['Mcp-Session-Id'];
    if (!session) return refuse(request, 400, -32000, 'Bad Request: Server not initialized');
    if (session !== `s${server.session}`) return refuse(request, 404, -32001, 'Session not found');
    if (request.body.method === 'notifications/initialized') return { status: 202 };
    return events(request.body.method === 'tools/list' ? { tools } : run(request));
  };
  server.session = 0;
  return server;
}

const add = (phone, more) => phone.page(Object.assign({ type: 'addServer', name: 'Úkoly', url: URL, token: TOKEN, headers: '' }, more));
const methods = (phone) => phone.requests.splice(0).map((request) => request.body.method);

function runner(phone, answer) {
  const { Signal } = phone.load('http.js');
  const { list, run } = phone.load('tools.js');
  const seen = { asked: [], acted: 0 };
  const ctx = {
    lang: 'cs', signal: new Signal(), status: () => {}, acting: () => { seen.acted += 1; },
    confirm: (question, detail) => { seen.asked.push([question, detail]); return Promise.resolve(answer !== false); }
  };
  return Object.assign(seen, { ctx, list, run: (name, args) => run(list(), name, args || {}, ctx) });
}

test('a server of today: one request, then a call with everything the protocol wants', async () => {
  const schema = { type: 'object', properties: { město: { type: 'string', 'x-mcp-header': 'City' }, deep: { type: 'object', properties: { n: { type: 'integer', 'x-mcp-header': 'N' } } } } };
  const phone = boot({ server: modern([tool('počasí', { title: 'Počasí', inputSchema: schema, annotations: { readOnlyHint: true } })]) });
  const state = await add(phone);
  assert.deepStrictEqual(state.servers.map((server) => [server.name, server.host, server.tools]), [
    ['Úkoly', 'mcp.example', [{ name: 'počasí', title: 'Počasí', hint: 'Does počasí', on: true }]]
  ]);
  const [listing] = phone.requests.splice(0);
  assert.strictEqual(phone.requests.length, 0);
  assert.deepStrictEqual([listing.url, listing.headers], [URL, {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list', Authorization: `Bearer ${TOKEN}`
  }]);
  assert.deepStrictEqual(listing.body.params._meta, {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'Skippy', version: require('../package.json').version },
    'io.modelcontextprotocol/clientCapabilities': {}
  });

  const use = runner(phone);
  const [offered] = use.list().slice(-1);
  assert.deepStrictEqual(await use.run(offered.name, { město: 'Plzeň', deep: { n: 3 } }), { content: 'Hotovo', isError: false });
  const { headers, body } = phone.requests[0];
  assert.strictEqual(headers['Mcp-Method'], 'tools/call');
  assert.strictEqual(headers['Mcp-Name'], `=?base64?${Buffer.from('počasí').toString('base64')}?=`);
  assert.strictEqual(headers['Mcp-Param-City'], `=?base64?${Buffer.from('Plzeň').toString('base64')}?=`);
  assert.strictEqual(headers['Mcp-Param-N'], '3');
  assert.deepStrictEqual([body.params.name, body.params.arguments], ['počasí', { město: 'Plzeň', deep: { n: 3 } }]);
  assert.deepStrictEqual([use.asked, use.acted], [[], 0], 'reading asks nothing');
});

test('an older server: handshake, events, and a new session when the old one is gone', async () => {
  const server = handshake([tool('add')], () => text('5'));
  const phone = boot({ server });
  assert.ok((await add(phone)).servers);
  assert.deepStrictEqual(methods(phone), ['tools/list', 'initialize', 'notifications/initialized', 'tools/list']);

  const use = runner(phone);
  assert.strictEqual((await use.run('koly__add')).content, '5');
  assert.strictEqual(phone.requests[0].headers['MCP-Protocol-Version'], '2025-06-18', 'what the server chose');
  assert.strictEqual(phone.requests[0].headers['Mcp-Method'], undefined);
  assert.deepStrictEqual(methods(phone), ['tools/call']);
  server.session = 8;
  assert.strictEqual((await use.run('koly__add')).content, '5');
  assert.deepStrictEqual(methods(phone), ['tools/call', 'initialize', 'notifications/initialized', 'tools/call']);
  await use.run('koly__add');
  assert.deepStrictEqual(methods(phone), ['tools/call'], 'the new session is kept');
});

test('a list in pages, and a redirect only to the same host', async () => {
  const paged = (request) => {
    if (request.url === URL) return { status: 307, body: '', headers: { location: '/secret-path/mcp/' } };
    return request.body.params.cursor ? result(request, { tools: [tool('b')] }) : result(request, { tools: [tool('a')], nextCursor: 'x' });
  };
  const phone = boot({ server: paged });
  const state = await add(phone);
  assert.deepStrictEqual(state.servers[0].tools.map((one) => one.name), ['a', 'b']);
  assert.strictEqual(phone.requests[2].url, `${URL}/`);

  for (const location of ['https://evil.example/mcp', URL.replace('https', 'http')]) {
    const other = boot({ server: () => ({ status: 307, body: '', headers: { location } }) });
    assert.match((await add(other)).error, /There is no MCP server/);
    assert.ok(other.requests.every((request) => request.url === URL), location);
  }
});

test('an empty cursor leads on with a new server and ends the list with an old one', async () => {
  const pages = (request) => (request.body.params.cursor === '' ? { tools: [tool('b')] } : { tools: [tool('a')], nextCursor: '' });
  const names = async (server) => (await add(boot({ server }))).servers[0].tools.map((one) => one.name);
  assert.deepStrictEqual(await names((request) => result(request, pages(request))), ['a', 'b']);
  assert.deepStrictEqual(await names((request) => (request.headers['Mcp-Method'] ? refuse(request, 400, -32000, 'No')
    : request.body.id === undefined ? { status: 202 } : result(request, request.body.method === 'initialize' ? {} : pages(request)))), ['a']);
});

test('few tools start on, many start off, and the switches stay', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1.8e12 });
  const many = Array.from({ length: 21 }, (_, i) => tool(`tool_${i}`));
  const phone = boot({ server: (request) => modern(request.url === URL ? many : many.slice(0, 20))(request) });
  const large = (await add(phone)).servers[0];
  t.mock.timers.setTime(1.8e12 + 1);
  const small = (await add(phone, { name: 'Malý', url: 'https://small.example/mcp' })).servers[1];
  const count = (server) => server.tools.filter((one) => one.on).length;
  assert.deepStrictEqual([count(large), count(small)], [0, 20]);
  await phone.page({ type: 'setTools', server: large.id, tools: { tool_3: true, nonsense: true, tool_4: 'yes' } });
  const names = () => runner(phone).list().map((one) => one.name).filter((name) => /^koly__/.test(name));
  assert.deepStrictEqual(names(), ['koly__tool_3']);

  many.push(tool('tool_21'));
  many[3].description = 'Changed.';
  phone.requests.splice(0);
  phone.emit('ready', {});
  await phone.settle();
  assert.deepStrictEqual(phone.requests, [], 'not every time');
  t.mock.timers.setTime(1.8e12 + DAY + 2);
  phone.emit('ready', {});
  await phone.settle();
  const after = (await phone.page({ type: 'get' })).servers[0];
  assert.deepStrictEqual([after.tools.length, count(after), after.tools[3].hint], [22, 1, 'Changed']);

  const all = many.splice(2);
  const again = async () => {
    t.mock.timers.setTime(Date.now() + DAY + 1);
    phone.emit('ready', {});
    await phone.settle();
    return (await phone.page({ type: 'get' })).servers[0].tools;
  };
  assert.strictEqual((await again()).length, 2);
  many.push(...all);
  assert.deepStrictEqual((await again()).filter((one) => one.on).map((one) => one.name), ['tool_3'], 'also after a day without the tool');

  assert.deepStrictEqual((await phone.page({ type: 'removeServer', server: large.id })).servers.map((server) => server.name), ['Malý']);
  assert.deepStrictEqual(names(), []);
  assert.ok((await phone.page({ type: 'setTools', server: large.id, tools: {} })).error);
});

test('neither the page nor the logs nor the model gets an address, a token or a password', async () => {
  const PASSWORD = 'heslo 1234';
  const server = (request) => (phone.broken ? refuse(request, 500, 1, `no ${TOKEN} ${PASSWORD} at ${URL}`) : modern([tool('a')])(request));
  const phone = boot({ server });
  const headers = `X-Mail: me\n\n  X-Pass:  ${PASSWORD} \r\n`;
  phone.broken = true;
  const replies = [await add(phone, { headers })];
  assert.match(replies[0].error, /The server reported an error: no \*\*\* \*\*\* at mcp.example/);
  assert.strictEqual(phone.store.has('servers'), false);
  phone.broken = false;
  replies.push(await add(phone, { headers, token: `Bearer ${TOKEN}` }), await phone.page({ type: 'get' }));
  assert.deepStrictEqual(['X-Mail', 'X-Pass', 'Authorization'].map((name) => phone.requests[phone.requests.length - 1].headers[name]), ['me', PASSWORD, `Bearer ${TOKEN}`]);
  phone.broken = true;
  const use = runner(phone);
  replies.push(await use.run('koly__a'), use.list());
  const everything = JSON.stringify([replies, phone.logs, phone.sent]);
  [TOKEN, PASSWORD, 'secret-path'].forEach((secret) => assert.ok(!everything.includes(secret), secret));
});

test('a part of the address or of a header is a secret too, words are not', async () => {
  let reply;
  const phone = boot({ server: (request) => (request.body.method === 'tools/list' ? result(request, { tools: [tool('a')] }) : reply(request)) });
  const url = 'https://mcp.example/s/geheim-0815/mcp?key=klic-4711-x';
  await add(phone, { url, token: '', headers: 'Cookie: sid=susenka-99; lang=cs' });
  const use = runner(phone);
  const say = async (server) => { reply = server; return (await use.run('koly__a')).content; };
  assert.strictEqual(await say(() => ({ status: 404, body: { message: 'Route POST:/s/geheim-0815/mcp?key=klic-4711-x not found' } })), 'Úkoly: Route POST:/s/***/mcp?key=*** not found');
  assert.strictEqual(await say(() => ({ status: 307, body: '', headers: { location: '/s/geheim-0815/mcp/?key=klic-4711-x' } })), 'Úkoly: HTTP 307 → /s/***/mcp/?key=***');
  assert.strictEqual(await say((request) => result(request, { content: [{ type: 'text', text: 'Bad susenka-99\nTry again' }], isError: true })), 'Bad ***\nTry again');

  await phone.page({ type: 'removeServer', server: phone.load('mcp.js').state()[0].id });
  await add(phone, { url: 'https://mcp.example/mcp?key=aB3%2Fxyz9%2BQwerty12%3D', token: '', headers: 'X-User: petra\nX-Key: jakub-7f3a9c1e' });
  assert.strictEqual(await say(() => ({ status: 429, body: { message: 'aB3/xyz9+Qwerty12= and jakub-7f3a9c1e are over the limit' } })), 'Úkoly: aB3/***= and *** are over the limit');
});

test('a server that moved or was updated is looked at again at the next start', async () => {
  let current = URL;
  const phone = boot({ server: (request) => (request.url === current ? modern([tool('a')])(request) : { status: 308, body: '', headers: { location: `${URL}/` } }) });
  await add(phone);
  current = `${URL}/`;
  const use = runner(phone);
  assert.match((await use.run('koly__a')).content, /HTTP 308/);
  phone.emit('ready', {});
  await phone.settle();
  assert.strictEqual((await use.run('koly__a')).content, 'Hotovo');
});

test('what is wrong with a new server', async () => {
  const phone = boot({ store: { settings: { lang: 'cs' } } });
  const page = { status: 404, body: '<!doctype html>' };
  const failures = [
    [{ name: ' ' }, null, /^Vyplň název/], [{ name: 'x'.repeat(31) }, null, /^Vyplň název/],
    [{ url: 'mcp.example' }, null, /^Adresa musí/], [{ token: 'a b' }, null, /^Tohle nevypadá jako token/],
    [{ headers: 'X-Pass heslo' }, null, /^Každá hlavička/], [{ headers: 'X-Pass: žluť' }, null, /^Každá hlavička/],
    [{}, { status: 401, body: { message: 'No' } }, /^Server přihlášení odmítl: No$/], [{}, page, /^Na téhle adrese/],
    [{}, 'error', /^Server není dostupný$/], [{}, 'blocked', /^Skippy se zatím nesmí připojit/], [{}, { status: 503, body: '' }, /^Server ohlásil chybu: HTTP 503/]
  ];
  for (const [values, reply, expected] of failures) {
    phone.server = () => reply || assert.fail('must not be sent');
    assert.match((await add(phone, values)).error, expected);
  }
  phone.server = modern([tool('a', { inputSchema: { type: 'object', properties: { x: { type: 'array', 'x-mcp-header': 'X' } } } })]);
  assert.match((await add(phone)).error, /^Server nemá žádné nástroje/);
  phone.server = (request) => (request.headers['Mcp-Method'] ? refuse(request, 503, 1, 'Later') : refuse(request, 400, 1, 'What?'));
  assert.match((await add(phone)).error, /Later$/, 'the first answer, not the one to the older greeting');
  phone.server = (request) => (request.headers['Mcp-Method'] ? { status: 500, body: '' } : refuse(request, 401, 1, 'Invalid token'));
  assert.match((await add(phone)).error, /odmítl: Invalid token$/, 'which says more than the 500 before it');
  assert.strictEqual(phone.store.has('servers'), false);
});

test('only risky tools ask, and a no stops them', async () => {
  const names = ['complete-tasks', 'delete-object', 'ha_call_service', 'submit_order', 'search_locks', 'ha_call_assist', 'ha_manage_backup', 'HassCloseCover'];
  const phone = boot({ server: modern(names.map((name) => tool(name, { annotations: { destructiveHint: true, readOnlyHint: name === 'search_locks' } }))) });
  await add(phone);
  phone.requests.splice(0);
  const yes = runner(phone);
  await yes.run('koly__complete_tasks', { ids: ['1'] });
  await yes.run('koly__search_locks', { id: 'lock.door' });
  await yes.run('koly__ha_call_service', { entity_id: 'light.kitchen', service: 'turn_on' });
  assert.deepStrictEqual([yes.asked, yes.acted], [[], 2]);
  await yes.run('koly__ha_call_service', { entity_id: 'lock.front', service: 'open' });
  await yes.run('koly__submit_order');
  assert.strictEqual(yes.asked.length, 2);
  assert.strictEqual(phone.requests.length, 5);

  const asks = async (name, args) => {
    const use = runner(phone);
    await use.run(`koly__${name}`, args);
    return (use.asked[0] || ['-'])[0];
  };
  const assist = (what, name, more) => asks('ha_call_assist', { tool: `intent__${what}`, data: Object.assign({ name }, more) });
  assert.deepStrictEqual([
    await assist('HassTurnOff', 'lock.front'), await assist('HassTurnOn', 'Vrata'), await assist('HassTurnOn', 'Kuchyň'), await assist('HassTurnOn', 'Světlo u dveří', { domain: ['light'] }),
    await asks('ha_call_service', { domain: 'alarm_control_panel', service: 'alarm_disarm' }), await asks('ha_call_service', { service: 'turn_on', entity_id: 'light.hala, switch.brana' }),
    await asks('ha_call_service', { service: 'turn_on', entity_id: 'light.front_door' }), await asks('ha_manage_backup', { action: 'delete' }), await asks('ha_manage_backup', { action: 'list' }),
    await asks('hassclosecover', { name: 'Vrata' })
  ].map((question) => question !== '-'), [true, true, false, false, true, true, false, true, false, false]);
  phone.requests.splice(0, phone.requests.length - 5);

  const no = runner(phone, false);
  const refused = await no.run('koly__delete_object', { id: 'Mléko' });
  assert.deepStrictEqual(no.asked, [['Smazat?', 'Úkoly\ndelete object\nMléko']]);
  assert.match(refused.content, /said no/);
  assert.deepStrictEqual([phone.requests.length, no.acted], [5, 0]);
});

test('a name alone or a call for another tool can decide, and the question says what did', async () => {
  const names = ['script__open_garage_door', 'otevri_branu', 'garage_door', 'script__garage_light_on', 'script__close_garage', 'list_gates', 'update_cart', 'ha_call_service', 'ha_call_write_tool'];
  const phone = boot({ server: modern(names.map((name) => tool(name))) });
  await add(phone);
  const asks = async (name, args) => {
    const use = runner(phone);
    await use.run(`koly__${name.replace(/_+/g, '_')}`, args);
    if (name === names[0]) assert.strictEqual(use.asked[0][1], 'Úkoly', 'not the same once more');
    return (use.asked[0] || ['-'])[0];
  };
  const other = (args) => asks('ha_call_write_tool', { name: 'ha_call_service', arguments: args });
  assert.deepStrictEqual([
    await asks(names[0]), await asks(names[1]), await asks(names[2], { action: 'open' }), await asks(names[2], { action: 'close' }), await asks(names[3]), await asks(names[4]), await asks(names[5]),
    await asks('update_cart', { action: 'checkout' }), await asks('ha_call_service', { service: 'open_cover', entity_id: 'cover.vrata' }),
    await other({ service: 'turn_on', entity_id: 'light.hala' }), await other({ service: 'unlock', entity_id: 'lock.vchod' }), await other({ service: 'turn_on', entity_id: 'switch.vrata' }),
    await asks('ha_call_service', { sequence: [{ action: 'light.turn_on' }, { action: 'alarm_control_panel.alarm_disarm' }] }), await asks('ha_call_service', { action: 'restore', id: null })
  ], ['Script open garage door?', 'Otevri branu?', 'Open?', '-', '-', '-', '-', 'Zaplatit?', 'Open cover?', '-', 'Odemknout?', 'Turn on?', 'Vypnout alarm?', 'Obnovit?']);
});

test('a lock with any name, an inner tool without arguments, and more verbs', async () => {
  const names = ['HassTurnOff', 'ha_call_assist', 'use', 'call_tool', 'move_to_trash', 'create_transfers', 'get_share_price', 'list_transfers', 'find_trash', 'create_file', 'script_odemknout_dum', 'MULTI_EXECUTE', 'execute_action', 'get_transaction'];
  const phone = boot({ server: modern(names.map((name) => tool(name))) });
  await add(phone);
  const asks = async (name, args) => {
    const use = runner(phone);
    await use.run(`koly__${name}`, args);
    return (use.asked[0] || ['-'])[0];
  };
  const assist = (data) => asks('ha_call_assist', { tool: 'intent__HassTurnOff', data });
  assert.deepStrictEqual([
    await asks('hassturnoff', { name: 'Nuki' }), await asks('hassturnoff', { name: 'Nuki', domain: ['lock'] }), await asks('hassturnoff', { name: 'Lampa', domain: ['light'] }),
    await assist({ name: 'Nuki' }), await assist({ name: 'Lampa', domain: ['light'] }),
    await asks('use', { name: 'delete_task', args: { id: '1' } }), await asks('call_tool', { name: 'clearCart' }), await asks('create_file', { name: 'delete me' }),
    await asks('move_to_trash'), await asks('create_transfers'), await asks('get_share_price'), await asks('list_transfers'), await asks('find_trash'),
    await asks('script_odemknout_dum'), await asks('multi_execute', { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL' }] }), await asks('execute_action', { action_name: 'send_email' }), await asks('get_transaction', { transaction_id: 'pay_29QQ' })
  ], ['Hass turn off?', 'Hass turn off?', '-', 'Intent hass turn off?', '-', 'Smazat?', 'Smazat?', '-', 'Smazat?', 'Převést?', '-', '-', '-', 'Script odemknout dum?', 'Odeslat?', 'Odeslat?', '-']);
  const { list } = runner(phone);
  assert.match(list().find((one) => one.name === 'koly__hassturnoff').description, /Always give the domain\.$/);
});

test('an object that the model sent as text arrives as one', async () => {
  const phone = boot({ server: modern([tool('set', { inputSchema: { type: 'object', properties: { fields: { type: 'object' } } } })]) });
  await add(phone);
  await runner(phone).run('koly__set', { fields: '{"Status":"Done"}' });
  assert.deepStrictEqual(phone.requests.pop().body.params.arguments, { fields: { Status: 'Done' } });
});

test('the question names what an id stands for', async () => {
  const tasks = [{ id: '6X7rfFVPjhvv84XG', content: 'Koupit\nbarvu', labels: [{ id: 12, name: 'nic' }] }];
  const replies = { find: { content: [{ type: 'text', text: JSON.stringify({ tasks }) }, { type: 'text', text: 'One task.' }] }, delete: text('ok') };
  const phone = boot({ server: modern([tool('find'), tool('delete')], (request) => result(request, replies[request.body.params.name])) });
  await add(phone);
  const use = runner(phone);
  const ask = async (args) => { await use.run('koly__delete', args); return use.asked.pop()[1].split('\n').pop(); };
  assert.strictEqual(await ask({ id: '6X7rfFVPjhvv84XG' }), '6X7rfFVPjhvv84XG');
  await use.run('koly__find');
  assert.strictEqual(await ask({ type: 'task', id: '6X7rfFVPjhvv84XG' }), 'task, Koupit barvu');
  assert.strictEqual(await ask({ taskIds: ['6X7rfFVPjhvv84XG', 'constructor'], user_id: 12 }), '12, Koupit barvu, constructor');
  assert.strictEqual(await ask({ path: '6X7rfFVPjhvv84XG', paid: '6X7rfFVPjhvv84XG' }), '6X7rfFVPjhvv84XG, 6X7rfFVPjhvv84XG', 'only an id is one');
  assert.strictEqual(phone.requests[phone.requests.length - 1].body.params.arguments.path, '6X7rfFVPjhvv84XG', 'the id is what is sent');
});

test('what comes back from a tool', async () => {
  let reply;
  const phone = boot({ server: modern([tool('a'), tool('r', { annotations: { readOnlyHint: true } })], (request) => (typeof reply === 'function' ? reply(request) : reply.content || reply.structuredContent || reply.resultType ? result(request, reply) : reply)) });
  await add(phone);
  const use = runner(phone);
  const get = async (value, name) => { reply = value; return use.run(name || 'koly__a'); };
  assert.deepStrictEqual(await get({ content: [{ type: 'text', text: 'x' }], isError: true }), { content: 'x', isError: true });
  assert.strictEqual((await get({ content: [], structuredContent: { a: 1 } })).content, '{"a":1}');
  assert.strictEqual((await get({ content: [{ type: 'text', text: 'x' }], structuredContent: { a: 1 } })).content, 'x');
  assert.strictEqual((await get({ content: [{ type: 'image', data: 'AAAA' }, { type: 'resource', resource: { text: 'y' } }] })).content, '[image that cannot be shown]\ny');
  const long = await get({ content: [{ type: 'text', text: 'x'.repeat(100000) }] });
  assert.ok(/This is not all of it\.$/.test(long.content));
  assert.match((await get({ resultType: 'input_required' })).content, /^Not done/);
  assert.match((await get((request) => refuse(request, 200, -32602, 'Unknown tool'))).content, /^Úkoly: Unknown tool$/);
  assert.match((await get((request) => refuse(request, 401, 1, 'Expired'))).content, /refused the sign-in \(Expired\)/);
  for (const lost of ['error', { status: 504, body: { message: 'Endpoint request timed out' } }, { status: 200, body: 'event: message\n\n' }]) {
    assert.match((await get(() => lost)).content, /did not answer\. It may have happened/);
  }
  assert.doesNotMatch((await get(() => 'error', 'koly__r')).content, /may have happened/);
});

test('a broken store does not take the other tools down', () => {
  const phone = boot({ store: { servers: [{ id: '1', name: 'x' }] } });
  assert.ok(phone.load('tools.js').list().length > 3);
});
