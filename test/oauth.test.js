const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { boot } = require('./fakes');

const RANDOM = 'ab'.repeat(48);
const URL_OF = 'https://mcp.shop.example/mcp';
const LOGIN = 'https://login.shop.example';
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('base64url');

// A service as Rohlík and Todoist describe theirs. Its renewal tokens work once, and one that is used twice
// ends the sign-in, as with Todoist. `change` edits what it says about itself.
function service(change) {
  const one = {
    tools: ['find', 'buy'], granted: [], over: false, code: 'a b+c', valid: '', refresh: '',
    documents: {
      'https://mcp.shop.example/.well-known/oauth-protected-resource/mcp': { resource: URL_OF, authorization_servers: [LOGIN], scopes_supported: ['openid', 'roles'] },
      [`${LOGIN}/.well-known/oauth-authorization-server`]: {
        issuer: LOGIN, authorization_endpoint: `${LOGIN}/authorize`, token_endpoint: `${LOGIN}/token`, registration_endpoint: `${LOGIN}/register`, code_challenge_methods_supported: ['S256']
      }
    },
    challenge: 'Bearer error="invalid_token", resource_metadata="https://mcp.shop.example/.well-known/oauth-protected-resource/mcp"'
  };
  const grant = () => {
    const n = one.granted.push(1);
    Object.assign(one, { valid: `access-${n}`, refresh: `refresh-${n}` });
    return { body: { access_token: one.valid, refresh_token: one.refresh, token_type: 'Bearer', expires_in: 3600 } };
  };
  one.answer = (request) => {
    const { url, body } = request;
    if (one.documents[url]) return { body: one.documents[url] };
    if (url === `${LOGIN}/register`) { one.registered = body; return { status: 201, body: { client_id: 'c1' } }; }
    if (url === `${LOGIN}/token`) {
      const refused = { status: 400, body: { error: 'invalid_grant' } };
      if (one.over || body.client_id !== 'c1' || body.resource !== URL_OF) return refused;
      if (body.grant_type === 'refresh_token') {
        one.over = body.refresh_token !== one.refresh;
        return one.over ? refused : grant();
      }
      const isRight = body.code === one.code && sha256(body.code_verifier) === one.expected && body.redirect_uri === 'http://localhost/skippy';
      return isRight ? grant() : refused;
    }
    if (url !== URL_OF) return { status: 404, body: '<html>' };
    if (request.headers.Authorization !== `Bearer ${one.valid}`) return { status: 401, body: '', headers: { 'www-authenticate': one.challenge } };
    const result = body.method === 'tools/list'
      ? { tools: one.tools.map((name) => ({ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } })) } : { content: [{ type: 'text', text: 'Mléko' }] };
    return { body: { jsonrpc: '2.0', id: body.id, result } };
  };
  if (change) change(one);
  return one;
}

const add = (phone, more) => phone.page(Object.assign({ type: 'addServer', name: 'Obchod', url: URL_OF, token: '', headers: '', random: RANDOM }, more));

// What the user does in the browser.
function visit(one, state) {
  const asked = new URL(state.signIn.url);
  one.expected = asked.searchParams.get('code_challenge');
  return `localhost/skippy?code=${encodeURIComponent(one.code)}&state=${asked.searchParams.get('state')}`;
}

async function signedIn(change) {
  const one = service(change);
  const phone = boot({ server: one.answer });
  const address = visit(one, await add(phone));
  const state = await phone.page({ type: 'finishSignIn', address });
  assert.ok(state.servers, state.error);
  phone.requests.splice(0);
  return { one, phone, state };
}

function ask(phone, name) {
  const { Signal } = phone.load('http.js');
  const { list, run } = phone.load('tools.js');
  return run(list(), name || 'obchod__find', {}, { lang: 'cs', signal: new Signal(), status: () => {}, acting: () => {}, confirm: () => Promise.resolve(true) });
}

const urls = (phone) => phone.requests.splice(0).map((request) => request.url);

test('sha256 is the one everybody else has', () => {
  const oauth = boot().load('oauth.js');
  for (let n = 0; n < 200; n++) assert.strictEqual(oauth.sha256('x7-~'.repeat(50).slice(0, n)), sha256('x7-~'.repeat(50).slice(0, n)));
});

test('a server that wants a sign-in: browser, address, tools', async () => {
  const one = service();
  const phone = boot({ server: one.answer });
  const waiting = await add(phone);
  assert.deepStrictEqual([waiting.servers, waiting.signIn.name], [[], 'Obchod']);
  const asked = new URL(waiting.signIn.url);
  assert.strictEqual(asked.origin + asked.pathname, `${LOGIN}/authorize`);
  const { code_challenge: challenge, state, ...others } = Object.fromEntries(asked.searchParams);
  assert.deepStrictEqual(others, {
    response_type: 'code', client_id: 'c1', redirect_uri: 'http://localhost/skippy', scope: 'openid roles', code_challenge_method: 'S256', resource: URL_OF
  });
  assert.deepStrictEqual([challenge, state], [sha256(RANDOM.slice(0, 64)), RANDOM.slice(64)]);
  assert.deepStrictEqual([one.registered.redirect_uris, one.registered.token_endpoint_auth_method], [['http://localhost/skippy'], 'none']);

  // The settings page may have closed meanwhile.
  assert.strictEqual((await phone.page({ type: 'get' })).signIn.url, waiting.signIn.url);
  const address = visit(one, waiting);
  for (const wrong of ['', undefined, 'http://localhost/skippy', waiting.signIn.url, address.replace(/state=../, 'state='), `${address}&iss=https://evil.example`, 'x?a=%']) {
    assert.match((await phone.page({ type: 'finishSignIn', address: wrong })).error, /^That is not the address/, wrong);
  }
  assert.match((await phone.page({ type: 'finishSignIn', address: `localhost/skippy?error=access_denied&state=${state}` })).error, /refused the sign-in: access_denied$/);
  const done = await phone.page({ type: 'finishSignIn', address: ` http://${address}&iss=${encodeURIComponent(LOGIN)}\n` });
  assert.deepStrictEqual([done.signIn, done.servers.map((server) => [server.name, server.signedOut, server.tools.length])], [null, [['Obchod', false, 2]]]);
  assert.strictEqual((await ask(phone)).content, 'Mléko');
});

test('cancelling forgets the sign-in, a token goes without one', async () => {
  const one = service();
  const phone = boot({ server: one.answer });
  const address = visit(one, await add(phone));
  assert.strictEqual((await phone.page({ type: 'cancelSignIn' })).signIn, null);
  assert.match((await phone.page({ type: 'finishSignIn', address })).error, /^That is not the address/);
  assert.match((await add(phone, { token: 'wrong' })).error, /^The server refused the sign-in/);
  one.valid = 'right';
  const state = await add(phone, { token: 'right' });
  assert.deepStrictEqual([state.signIn, state.servers.length], [null, 1]);
});

test('the server is asked again when it did not answer after the sign-in, the code is not', async () => {
  const one = service();
  let isDown = false;
  const phone = boot({ server: (request) => (isDown && request.url === URL_OF ? 'error' : one.answer(request)) });
  const address = visit(one, await add(phone));
  isDown = true;
  assert.match((await phone.page({ type: 'finishSignIn', address })).error, /cannot be reached/);
  isDown = false;
  assert.strictEqual((await phone.page({ type: 'finishSignIn', address })).servers.length, 1);
  assert.strictEqual(one.granted.length, 1);
});

test('the other places where the descriptions may be, and what they may ask for', async () => {
  const move = (one, from, to) => { one.documents[to] = one.documents[from]; delete one.documents[from]; };
  const resource = 'https://mcp.shop.example/.well-known/oauth-protected-resource';
  const scope = async (change) => new URL((await add(boot({ server: service(change).answer }))).signIn.url).searchParams.get('scope');
  assert.strictEqual(await scope((one) => { one.challenge = 'Bearer'; move(one, `${resource}/mcp`, resource); }), 'openid roles');
  assert.strictEqual(await scope((one) => { one.challenge = `Bearer resource_metadata="${LOGIN}/about", scope="cart"`; move(one, `${resource}/mcp`, `${LOGIN}/about`); }), 'cart');
  assert.strictEqual(await scope((one) => {
    const issuer = one.documents[`${LOGIN}/.well-known/oauth-authorization-server`];
    Object.assign(issuer, { issuer: `${LOGIN}/cz/`, scopes_supported: ['offline_access'] });
    one.documents[`${resource}/mcp`].authorization_servers = [`${LOGIN}/cz/`];
    move(one, `${LOGIN}/.well-known/oauth-authorization-server`, `${LOGIN}/cz/.well-known/openid-configuration`);
  }), 'openid roles offline_access');
});

test('a description that does not add up gets no sign-in', async () => {
  const about = 'https://mcp.shop.example/.well-known/oauth-protected-resource/mcp';
  const issuer = `${LOGIN}/.well-known/oauth-authorization-server`;
  const wrong = {
    'the sign-in would be for another server': (one) => { one.documents[about].resource = 'https://ai.todoist.net/mcp'; },
    'or for one that only starts the same': (one) => { one.documents[about].resource = 'https://mcp.shop.example/mc'; },
    'the issuer is another one': (one) => { one.documents[issuer].issuer = 'https://honest.example'; },
    'no PKCE': (one) => { delete one.documents[issuer].code_challenge_methods_supported; },
    'no registration': (one) => { delete one.documents[issuer].registration_endpoint; },
    'plain http': (one) => { one.documents[issuer].token_endpoint = 'http://login.shop.example/token'; },
    'no description at all': (one) => { one.documents = {}; }
  };
  for (const [name, change] of Object.entries(wrong)) {
    const phone = boot({ server: service(change).answer });
    assert.match((await add(phone)).error, /^The server wants a token/, name);
    assert.strictEqual(phone.store.has('signIn'), false, name);
  }
  const phone = boot({ server: service((one) => { one.documents[issuer].authorization_response_iss_parameter_supported = true; }).answer });
  const state = await add(phone);
  assert.match((await phone.page({ type: 'finishSignIn', address: visit({ code: 'x' }, state) })).error, /^That is not the address/, 'it says that it names itself, and does not');
});

test('an old token is renewed once for all, and stored', async () => {
  const { one, phone } = await signedIn();
  one.valid = 'none any more';
  const replies = await Promise.all([ask(phone), ask(phone), ask(phone, 'obchod__buy')]);
  assert.deepStrictEqual(replies.map((reply) => reply.content), ['Mléko', 'Mléko', 'Mléko']);
  assert.strictEqual(one.granted.length, 2);
  assert.strictEqual(urls(phone).filter((url) => url === `${LOGIN}/token`).length, 1);
  await ask(phone);
  assert.deepStrictEqual(urls(phone), [URL_OF], 'the new token is kept');

  // Someone who still holds the old one takes the stored one instead of renewing again.
  const servers = JSON.parse(phone.store.get('servers'));
  assert.deepStrictEqual([servers[0].headers.Authorization, servers[0].auth.refresh], ['Bearer access-2', 'refresh-2']);
  servers[0].at = 0;
  phone.store.set('servers', JSON.stringify(servers));
  one.valid = 'none any more';
  phone.emit('ready', {});
  assert.strictEqual((await ask(phone)).content, 'Mléko');
  await phone.settle();
  assert.deepStrictEqual([one.over, one.granted.length], [false, 3]);
  assert.strictEqual(JSON.parse(phone.store.get('servers'))[0].auth.refresh, 'refresh-3', 'the daily look does not bring the old one back');
});

test('renewing that fails for now is not the end, and nothing was done', async () => {
  const { one, phone } = await signedIn();
  one.valid = 'none any more';
  const answer = phone.server;
  for (const failure of ['error', { status: 503, body: '' }]) {
    phone.server = (request) => (request.url === URL_OF ? answer(request) : failure);
    assert.match((await ask(phone, 'obchod__buy')).content, /^Obchod: The sign-in could not be renewed now$/);
    assert.strictEqual((await phone.page({ type: 'get' })).servers[0].signedOut, false);
  }
  phone.server = answer;
  assert.strictEqual((await ask(phone)).content, 'Mléko');
});

test('signed out: the model says so, and signing in again keeps the switches', async () => {
  const { one, phone, state } = await signedIn();
  const { id } = state.servers[0];
  await phone.page({ type: 'setTools', server: id, tools: { buy: false } });
  Object.assign(one, { valid: 'none any more', over: true });
  assert.match((await ask(phone)).content, /refused the sign-in \(invalid_grant\)\. Tell the user to sign in to it again/);
  assert.strictEqual((await phone.page({ type: 'get' })).servers[0].signedOut, true);

  one.over = false;
  const waiting = await phone.page({ type: 'signIn', server: id, random: RANDOM });
  const done = await phone.page({ type: 'finishSignIn', address: visit(one, waiting) });
  assert.deepStrictEqual(done.servers.map((server) => [server.id, server.signedOut, server.tools.map((tool) => tool.on)]), [[id, false, [true, false]]]);
  assert.strictEqual((await ask(phone)).content, 'Mléko');
});

test('a sign-in whose last step failed does not bring used tokens back', async () => {
  const { one, phone, state } = await signedIn();
  const { id } = state.servers[0];
  Object.assign(one, { valid: 'none any more', over: true });
  await ask(phone);
  one.over = false;
  const address = visit(one, await phone.page({ type: 'signIn', server: id, random: RANDOM }));
  const { answer } = one;
  phone.server = (request) => (request.url === URL_OF ? 'error' : answer(request));
  assert.match((await phone.page({ type: 'finishSignIn', address })).error, /cannot be reached/);

  phone.server = answer;
  one.valid = 'none any more';
  assert.strictEqual((await ask(phone)).content, 'Mléko');
  assert.strictEqual((await phone.page({ type: 'get' })).servers[0].signedOut, false);
  one.valid = 'none any more';
  const done = await phone.page({ type: 'finishSignIn', address: '' });
  assert.deepStrictEqual([done.signIn, done.servers.length, one.over], [null, 1, false]);
  assert.strictEqual((await ask(phone)).content, 'Mléko');
});

test('a new address after the wrong account', async () => {
  const one = service();
  const phone = boot({ server: (request) => (request.headers.Authorization === 'Bearer access-1' ? { status: 403, body: { message: 'No access' } } : one.answer(request)) });
  const waiting = await add(phone);
  const address = visit(one, waiting);
  for (const again of [address, '', address]) assert.match((await phone.page({ type: 'finishSignIn', address: again })).error, /No access$/);
  assert.match((await phone.page({ type: 'finishSignIn', address: waiting.signIn.url })).error, /^That is not the address/);
  assert.strictEqual(one.granted.length, 1);
  one.code = 'another';
  assert.strictEqual((await phone.page({ type: 'finishSignIn', address: visit(one, waiting) })).servers.length, 1);
});

test('removing a server or cancelling leaves no sign-in behind', async () => {
  const { one, phone, state } = await signedIn();
  const { id } = state.servers[0];
  const { answer } = one;
  Object.assign(one, { valid: 'none any more', over: true });
  await ask(phone);
  one.over = false;
  const address = visit(one, await phone.page({ type: 'signIn', server: id, random: RANDOM }));
  const before = new Map(phone.store);
  for (const slow of [`${LOGIN}/token`, URL_OF]) {
    phone.store.clear();
    before.forEach((value, name) => phone.store.set(name, value));
    let arrive;
    const after = new Promise((resolve) => { arrive = resolve; });
    phone.server = (request) => Object.assign(answer(request), request.url === slow ? { after } : {});
    const finishing = phone.page({ type: 'finishSignIn', address });
    await phone.settle();
    assert.deepStrictEqual((({ servers, signIn }) => [servers, signIn])(await phone.page({ type: 'removeServer', server: id })), [[], null]);
    arrive();
    assert.match((await finishing).error, /^That is not the address/, slow);
    assert.ok(![...phone.store.values()].join().includes('refresh-'), slow);
  }
});

test('a refusal that arrives late does not use the renewal token twice', async () => {
  const { one, phone } = await signedIn();
  const { answer } = one;
  one.valid = 'none any more';
  let arrive;
  const after = new Promise((resolve) => { arrive = resolve; });
  let isFirst = true;
  phone.server = (request) => {
    const reply = answer(request);
    if (isFirst) reply.after = after;
    isFirst = false;
    return reply;
  };
  const late = ask(phone);
  assert.strictEqual((await ask(phone)).content, 'Mléko');
  arrive();
  assert.strictEqual((await late).content, 'Mléko');
  assert.deepStrictEqual([one.over, one.granted.length], [false, 2]);
});

test('a renewal token that stays the same, as at Rohlík', async () => {
  const { one, phone } = await signedIn();
  const { answer } = one;
  phone.server = (request) => {
    const reply = answer(request);
    if (reply.body && reply.body.refresh_token) { delete reply.body.refresh_token; one.refresh = 'refresh-1'; }
    return reply;
  };
  for (let i = 0; i < 2; i++) {
    one.valid = 'none any more';
    assert.strictEqual((await ask(phone)).content, 'Mléko');
  }
});

test('nothing goes over http, and a service that is busy is called that', async () => {
  const one = service((it) => { it.challenge = it.challenge.replace('https:', 'http:'); });
  const phone = boot({ server: one.answer });
  assert.ok((await add(phone)).signIn);
  assert.ok(urls(phone).every((url) => /^https:/.test(url)));
  phone.server = (request) => one.answer(Object.assign({}, request, { url: request.url.replace('http:', 'https:') }));
  assert.match((await add(phone, { url: URL_OF.replace('https:', 'http:') })).error, /^The server wants a token/);
  assert.deepStrictEqual(urls(phone).filter((url) => !/^http:.*mcp$/.test(url)), []);
  phone.server = (request) => (/oauth-authorization-server$/.test(request.url) ? { status: 503, body: '' } : one.answer(request));
  assert.match((await add(phone)).error, /^The server reported an error/);
});

test('a tool that is forbidden does not sign anyone out', async () => {
  const { phone } = await signedIn();
  phone.server = () => ({ status: 403, body: { message: 'Not for you' } });
  assert.strictEqual((await ask(phone)).content, 'Obchod: Not for you');
  assert.strictEqual((await phone.page({ type: 'get' })).servers[0].signedOut, false);
});

test('no token reaches the page, the logs or the model', async () => {
  const { one, phone, state } = await signedIn();
  const { answer } = one;
  phone.server = (request) => (request.url === URL_OF ? { status: 400, body: { message: `no ${request.headers.Authorization}` } } : answer(request));
  const refused = await ask(phone);
  phone.server = (request) => (request.url === URL_OF ? answer(request) : { status: 400, body: { error_description: `Not valid: ${request.body.refresh_token}` } });
  one.valid = 'none any more';
  const everything = JSON.stringify([state, refused, await ask(phone), await phone.page({ type: 'get' }), phone.logs, phone.sent]);
  assert.match(everything, /Not valid: \*\*\*/);
  assert.match(everything, /no Bearer \*\*\*/);
  ['access-1', 'refresh-1', RANDOM.slice(0, 64)].forEach((secret) => assert.ok(!everything.includes(secret), secret));
});
