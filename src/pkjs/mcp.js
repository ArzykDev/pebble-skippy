// The user's own MCP servers as tools.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
const gates = require('./gates');
const http = require('./http');
const oauth = require('./oauth');
const plugins = require('./plugins');
const storage = require('./storage');

const VERSION = '2026-07-28';
// Servers up to this version want a handshake first, and most still do.
const OLD_VERSION = '2025-11-25';
const CLIENT = { name: 'Skippy', version: '1.0.0' };
const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': CLIENT,
  'io.modelcontextprotocol/clientCapabilities': {}
};

const OPEN_MS = 25 * 1000;  // the settings page gives up after 30 s
const RUN_MS = 30 * 1000;
const FRESH_MS = 24 * 3600 * 1000;
// Every tool that is on makes every question longer, so those of a larger server wait to be picked.
const FEW_TOOLS = 20;

// ---- servers: {id, name, url, headers, version, session, at, tools}, and after a sign-in through the browser
// auth and signedOut

const load = () => storage.read('servers') || [];

// Changes the stored server. Read again each time, because the settings page may have been faster.
function update(id, change) {
  const servers = load();
  const server = servers.find((one) => one.id === id);
  if (server) change(server);
  return !!server && storage.write('servers', servers);
}

function hostOf(url) {
  const match = /^https?:\/\/(?:[^/?#]*@)?([^/?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : '';
}

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return text;
  }
}

// Some servers repeat what they were sent, and with some the address itself is the secret.
function hide(server, text) {
  const values = Object.keys(server.headers).map((name) => server.headers[name].replace(/^(Bearer|Basic) /i, ''));
  const path = server.url.replace(/^https?:\/\/[^/?#]*/i, '');
  // Also only a part of it: the key in the address, one of the cookies.
  const parts = values.concat(path, decoded(path)).join(' ').split(/[\s;=&?#/]+/).filter((part) => part.length > 7);
  // The longest first, because one can be the start of another.
  return values.filter((value) => value.length > 3).concat(parts).sort((one, other) => other.length - one.length)
    .reduce((left, secret) => left.split(secret).join('***'), String(text).split(server.url).join(hostOf(server.url)));
}

// ---- messages

// Header values are plain ASCII, the rest goes as Base64.
function headerValue(value) {
  const text = String(value);
  if (/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(text) && !/^=\?base64\?.*\?=$/.test(text)) return text;
  return `=?base64?${btoa(unescape(encodeURIComponent(text)))}?=`;
}

// The arguments that `tool` wants repeated in headers.
function argumentHeaders(tool, args) {
  const headers = {};
  tool.repeated.forEach((one) => {
    const value = one.path.reduce((at, name) => (at === undefined || at === null ? undefined : at[name]), args);
    if (value !== undefined && value !== null) headers[`Mcp-Param-${one.header}`] = headerValue(value);
  });
  return headers;
}

// The reply is JSON, or a stream of events with the reply among them.
function replyIn(response, id) {
  return (response.json ? [response.json] : http.events(response.text)).find((message) => message && message.jsonrpc && (message.id === id
    ? message.result || message.error : message.error && !message.method));
}

// Why the server did not do it. `kind` picks the text for the settings page.
function refusal(server, response, reply) {
  const body = response.json || {};
  const moved = response.status >= 300 && response.status < 400 && response.header('Location');
  const said = reply ? reply.error.message : body.error_description || body.message;
  const text = hide(server, said || `HTTP ${response.status}${moved ? ` → ${moved}` : ''}`);
  const error = new Error(plugins.cut(text.replace(/\s+/g, ' '), 200));
  if (response.status === 401 || response.status === 403) error.kind = 'signIn';
  else error.kind = reply || response.status >= 500 || response.status === 429 ? 'server' : 'notMcp';
  error.status = response.status;
  error.moved = moved;
  error.challenge = response.header('WWW-Authenticate') || '';
  // The server may have done it, and something on the way lost the reply.
  error.lost = !reply && (response.status < 300 || response.status >= 500);
  return error;
}

const renewing = {};

// Gives `server` a token in place of the one that was refused. What a token is renewed with may work only
// once, so there is one renewal at a time, it is stored before anyone uses it, and Back does not stop it.
function renew(server) {
  const stored = load().find((one) => one.id === server.id) || server;
  const take = (granted) => { Object.assign(server, { headers: granted.headers, auth: granted.auth }); };
  // Another question was faster.
  if (stored.headers.Authorization !== server.headers.Authorization) return Promise.resolve(take(stored));
  if (!renewing[server.id]) {
    const forget = () => { delete renewing[server.id]; };
    renewing[server.id] = oauth.renew(stored.auth).then((granted) => {
      update(server.id, (one) => Object.assign(one, granted, { signedOut: false }));
      // A sign-in whose last step failed has a copy.
      const pending = storage.read('signIn');
      if (pending && pending.granted && pending.server.id === server.id) storage.write('signIn', Object.assign(pending, { granted: granted }));
      return granted;
    });
    renewing[server.id].then(forget, forget);
  }
  return renewing[server.id].then(take);
}

function post(server, message, headers, limits) {
  const send = () => http.request({
    method: 'POST',
    url: server.url,
    headers: Object.assign({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    }, server.session ? { 'Mcp-Session-Id': server.session } : {}, headers, server.headers),
    body: JSON.stringify(message),
    timeout: limits.timeout,
    signal: limits.signal
  });
  return send().then((response) => (response.status === 401 && server.auth ? renew(server).then(send) : response));
}

let lastId = 0;

// Resolves with {result, response}.
function call(server, method, params, limits, headers) {
  // Not used twice in a session, and that can outlive this run of the app. Seconds, because some
  // servers cut an id to 32 bits.
  lastId = Math.max(lastId + 1, Math.floor(Date.now() / 1000));
  const id = lastId;
  const isNew = server.version === VERSION;
  const all = Object.assign({}, headers);
  if (method !== 'initialize') all['MCP-Protocol-Version'] = server.version;
  if (isNew) all['Mcp-Method'] = method;
  if (isNew && params.name) all['Mcp-Name'] = headerValue(params.name);
  const message = { jsonrpc: '2.0', id: id, method: method, params: isNew ? Object.assign({ _meta: META }, params) : params };
  return post(server, message, all, limits).then((response) => {
    const reply = replyIn(response, id);
    if (!reply || !reply.result) throw refusal(server, response, reply);
    return { result: reply.result, response: response };
  });
}

// ---- connecting

function greet(server, limits) {
  Object.assign(server, { version: OLD_VERSION, session: '' });
  return call(server, 'initialize', { protocolVersion: OLD_VERSION, capabilities: {}, clientInfo: CLIENT }, limits).then((reply) => {
    server.version = String(reply.result.protocolVersion || OLD_VERSION);
    server.session = reply.response.header('Mcp-Session-Id') || '';
    return post(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'MCP-Protocol-Version': server.version }, limits);
  });
}

function listTools(server, limits, cursor) {
  return call(server, 'tools/list', cursor === undefined ? {} : { cursor: cursor }, limits).then((reply) => {
    const tools = reply.result.tools || [];
    const next = reply.result.nextCursor;
    // Since 2026-07-28 even an empty cursor leads to another page.
    const isLast = next === undefined || next === null || next === cursor || (next === '' && server.version !== VERSION);
    return isLast ? tools : listTools(server, limits, next).then((more) => tools.concat(more));
  });
}

// Where a redirect leads, when that is the same host and no less safe. The phone does not follow these itself.
function newAddress(server, location) {
  const url = location.charAt(0) === '/' ? server.url.replace(/^(https?:\/\/[^/?#]+).*$/i, `$1${location}`) : location;
  const isSafe = hostOf(url) === hostOf(server.url) && (/^https:/i.test(url) || /^http:/i.test(server.url));
  return isSafe && url !== server.url ? url : '';
}

// Resolves with the tools the server lists, once `server` has its version and session.
function connect(server) {
  const signal = new http.Signal();
  const timer = setTimeout(() => signal.cancel(http.failure(6)), OPEN_MS);
  const limits = { signal: signal, timeout: OPEN_MS };
  const stop = () => clearTimeout(timer);
  Object.assign(server, { version: VERSION, session: '' });
  const done = listTools(server, limits).catch((error) => {
    const url = error.moved && newAddress(server, error.moved);
    if (!url) throw error;
    server.url = url;
    return listTools(server, limits);
  }).catch((error) => {
    // An old server refuses this in ways of its own. Only a missing sign-in means the same to all.
    if (error.kind !== 'server' && error.kind !== 'notMcp') throw error;
    return greet(server, limits).then(() => listTools(server, limits)).catch((later) => {
      // A new server that is only busy now does not understand the greeting either.
      const isBusy = error.status === 429 || error.status >= 500;
      throw isBusy && (later.kind === 'server' || later.kind === 'notMcp') ? error : later;
    });
  });
  done.then(stop, stop);
  return done;
}

// The parameters marked with x-mcp-header, or null when they are not marked as they should be.
function repeatedIn(schema) {
  const found = [];
  const look = (part, path) => Object.keys((part && part.properties) || {}).forEach((name) => {
    const property = part.properties[name] || {};
    const at = path.concat(name);
    if (property['x-mcp-header'] !== undefined) found.push({ header: property['x-mcp-header'], path: at, type: property.type });
    look(property, at);
  });
  look(schema, []);
  const names = found.map((one) => String(one.header).toLowerCase());
  const right = found.length === (JSON.stringify(schema || {}).match(/"x-mcp-header":/g) || []).length &&
    found.every((one, i) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(one.header) && /^(string|integer|boolean)$/.test(one.type) && names.indexOf(names[i]) === i);
  return right ? found.map((one) => ({ header: one.header, path: one.path })) : null;
}

// Takes over the tools the server lists now. The switches stay as they are, also those of a tool
// that is missing for a while.
function adopt(server, listed) {
  const switches = server.switches || (server.switches = {});
  server.tools.forEach((tool) => { switches[tool.name] = tool.on; });
  server.at = Date.now();
  server.signedOut = false;
  server.tools = listed.map((tool) => {
    const hints = tool.annotations || {};
    return {
      name: String(tool.name),
      title: String(tool.title || hints.title || plugins.wordsOf(String(tool.name))),
      description: plugins.cut(String(tool.description || ''), plugins.MAX_DESCRIPTION),
      schema: plugins.parameters(tool.inputSchema || {}),
      repeated: repeatedIn(tool.inputSchema),
      readOnly: hints.readOnlyHint === true,
      on: typeof switches[tool.name] === 'boolean' ? switches[tool.name] : listed.length <= FEW_TOOLS
    };
  }).filter((tool) => {
    if (!tool.repeated) console.log(`Tool ${tool.name} left out: its x-mcp-header is not valid`);
    return tool.repeated;
  });
}

// Stores what `connect` found out about a server that is already there.
const keep = (server, listed) => update(server.id, (stored) => {
  Object.assign(stored, { url: server.url, version: server.version, session: server.session });
  adopt(stored, listed);
});

// Whether only a new sign-in through the browser helps. The settings page offers one from then on.
function isSignedOut(server, error) {
  const isOut = !!server.auth && error.kind === 'signIn' && error.status !== 403;
  if (isOut) update(server.id, (stored) => { stored.signedOut = true; });
  return isOut;
}

// Servers change their tools now and then. This runs beside the first question of the day.
function refresh() {
  load().filter((server) => Date.now() - server.at > FRESH_MS).forEach((server) => {
    connect(server).then((listed) => keep(server, listed)).catch((error) => {
      console.log(`${server.name} is ${isSignedOut(server, error) ? 'signed out' : 'not available'}`);
    });
  });
}

// ---- running

// What the ids in replies stand for: {server's id: {id: name}}. A question about an id alone could
// not be answered.
// shortcut: forgotten when Skippy closes and the question shows the id, store it if that is common
const names = {};

function learn(server, result) {
  const known = names[server.id] || (names[server.id] = Object.create(null));
  const look = (value) => {
    if (!value || typeof value !== 'object') return;
    const name = value.name || value.title || value.content;
    if (value.id && typeof name === 'string') known[value.id] = name.replace(/\s+/g, ' ');
    Object.keys(value).forEach((key) => look(value[key]));
  };
  look(result.structuredContent);
  (result.content || []).forEach((item) => {
    try {
      look(JSON.parse(item.text));
    } catch (error) {
      // Plain text.
    }
  });
}

// The arguments with names for the ids in them. Only for ids, because an amount can look like one. And
// not for short ones, because an order and a product can share it.
function withNames(server, args) {
  const known = names[server.id] || {};
  const nameOf = (id) => (String(id).length > 4 && known[id]) || id;
  return JSON.parse(JSON.stringify(args, (key, value) => {
    if (!/(^|[^a-z])ids?$|I[dD]s?$/.test(key)) return value;
    return Array.isArray(value) ? value.map(nameOf) : nameOf(value);
  }));
}

function contentOf(result) {
  if (result.resultType && result.resultType !== 'complete') {
    return { content: 'Not done: the server asks for more, and Skippy cannot give it that.', isError: true };
  }
  const parts = (result.content || []).map((item) => {
    if (item.type === 'text') return item.text;
    if (item.type === 'resource_link') return `${item.name}: ${item.uri}`;
    return (item.resource && item.resource.text) || `[${item.type} that cannot be shown]`;
  });
  // The same thing as the text, when there is any.
  if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
  const text = parts.filter(Boolean).join('\n') || 'Done.';
  const isCut = text.length > plugins.MAX_TEXT;
  return { content: isCut ? `${plugins.cut(text, plugins.MAX_TEXT)}\nThis is not all of it.` : text, isError: result.isError === true };
}

function run(server, tool, args, ctx) {
  const limits = { signal: ctx.signal, timeout: RUN_MS };
  const attempt = () => call(server, 'tools/call', { name: tool.name, arguments: args }, limits, argumentHeaders(tool, args));
  ctx.status(server.name, plugins.textsIn(withNames(server, args)), 0);
  if (!tool.readOnly) ctx.acting();
  return attempt().catch((error) => {
    // How a server says that it has forgotten the session, so nothing was done.
    if (!server.session || [400, 401, 404].indexOf(error.status) < 0) throw error;
    return greet(server, limits).then(() => {
      update(server.id, (stored) => Object.assign(stored, { version: server.version, session: server.session }));
      return attempt();
    });
  }).then((reply) => {
    learn(server, reply.result);
    const done = contentOf(reply.result);
    return done.isError ? Object.assign(done, { content: hide(server, done.content) }) : done;
  }, (error) => {
    if (ctx.signal.reason) throw error;
    // It may have moved or changed, so look again at the next start.
    if (error.status >= 300 && error.status < 500) update(server.id, (stored) => { stored.at = 0; });
    if (error.kind === 8) throw new Error(`The user has not allowed this. Tell them to allow ${error.message} for Skippy in the Pebble app.`);
    const isOut = isSignedOut(server, error);
    if (isOut || (error.kind === 'signIn' && !server.auth)) {
      throw new Error(`${server.name} refused the sign-in (${error.message}). Tell the user to ${isOut ? 'sign in to it' : 'add it'} again in Skippy's settings.`);
    }
    if (!error.lost && error.kind !== 2 && error.kind !== 6) throw new Error(`${server.name}: ${error.message}`);
    throw new Error(`${server.name} did not answer.${tool.readOnly ? '' : ' It may have happened all the same: do not try again, tell the user to check.'}`);
  });
}

// Some tools do many things, and an argument says which: manage_backup with the action "delete".
function actionsIn(args) {
  return [].concat(...Object.keys(args || {}).map((name) => {
    const value = args[name];
    if (typeof value === 'object') return actionsIn(value);
    return typeof value === 'string' && plugins.wordsOf(value) && /(action|method|operation|service|command|tool(_?(name|slug))?|\baction_?name)$/i.test(name) ? value : [];
  }));
}

function act(server, tool, args, ctx) {
  const words = plugins.wordsOf(tool.name);
  let question = '';
  if (!tool.readOnly) {
    // Some tools take the name and the arguments of another one.
    const isInner = args.arguments !== undefined || /^[\w-]*[-_][\w-]*$/.test(args.name) || /\b(call|run|execute|invoke)\b/.test(words);
    const said = [tool.name].concat(args.name && isInner ? String(args.name) : [], actionsIn(args));
    // The watch has room for only one of them in the question, so for the one that decides.
    question = said.map((name) => plugins.riskOf({ name: name }, ctx.lang)).find(Boolean) ||
      plugins.riskOf({ name: said[said.length - 1], requiresConfirmation: gates.guarded(plugins.wordsOf(said.join(' ')), args) }, ctx.lang);
  }
  // Said twice, a long name would push what it is about off the screen.
  const doing = question.toLowerCase() === `${words}?` ? '' : words;
  return plugins.onceSure(question, [server.name, doing, plugins.showArgs(withNames(server, args))], ctx, () => run(server, tool, args, ctx));
}

// The tools that are on, as in tools.js, with names that none in `taken` has.
function tools(taken) {
  const list = [];
  load().forEach((server) => server.tools.filter((tool) => tool.on).forEach((tool) => list.push({
    name: plugins.toolName(server.name, tool.name, taken.concat(list)),
    // Without it turning a lamp off cannot be told from unlocking, see gates.js.
    description: plugins.cut(`${server.name}: ${tool.description || tool.title}${/hassturnoff/i.test(tool.name) ? ' Always give the domain.' : ''}`, plugins.MAX_DESCRIPTION),
    schema: tool.schema,
    run: (args, ctx) => act(server, tool, args, ctx)
  })));
  return list;
}

// ---- the settings page

// The first sentence.
function hintOf(description) {
  const sentence = /^.*?(?=[.!?](\s|$)|$)/.exec(description.replace(/\s+/g, ' '))[0];
  return sentence.length > 120 ? `${sentence.slice(0, 119)}…` : sentence;
}

// Without the address and the headers, because there can be a password in either.
const state = () => load().map((server) => ({
  id: server.id,
  name: server.name,
  host: hostOf(server.url),
  signedOut: !!server.signedOut,
  tools: server.tools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    hint: hintOf(tool.description),
    on: tool.on
  }))
}));

// One "Name: value" to a line, and the token.
function headersFrom(token, text) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token.replace(/^Bearer\s+/i, '')}`;
  text.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const parts = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*:\s*([\x21-\x7e][\x20-\x7e]*)$/.exec(line);
    if (!parts) throw http.failure('headers');
    headers[parts[1]] = parts[2];
  });
  return headers;
}

// Without an answer from this host the phone may be online all the same.
const notReached = (error) => { throw error.kind === 2 ? http.failure('away') : error; };

// Saves a server only once it has answered, or prepares the sign-in it asks for.
function open(server, random) {
  return connect(server).then((listed) => {
    // Cancelled or removed while its tools were on the way.
    if (server.auth && (signingIn() || {}).id !== server.id) throw http.failure('wrongAddress');
    const isKnown = load().some((one) => one.id === server.id);
    if (!isKnown) adopt(server, listed);
    if (!isKnown && !server.tools.length) throw http.failure('noTools');
    if (!(isKnown ? keep(server, listed) : storage.write('servers', load().concat(server)))) throw new Error('Storage is full');
  }, (error) => {
    if (error.status !== 401 || Object.keys(server.headers).length) throw error;
    return oauth.start({ id: server.id, name: server.name, url: server.url }, error.challenge, random);
  }).catch(notReached);
}

function add(values) {
  const text = (name) => (typeof values[name] === 'string' ? values[name].trim() : '');
  const server = { id: String(Date.now()), name: text('name'), url: text('url'), tools: [] };
  if (!server.name || server.name.length > 30) throw http.failure('name');
  if (!/^https?:\/\/[^\s/]\S*$/i.test(server.url) || server.url.length > 1000) throw http.failure('url');
  if (!/^(Bearer\s+)?[\x21-\x7e]*$/i.test(text('token'))) throw http.failure('token');
  server.headers = headersFrom(text('token'), text('headers'));
  return open(server, values.random);
}

// ---- signing in through the browser

// For the settings page, while one waits to be finished.
function signingIn() {
  const pending = storage.read('signIn');
  return pending && { id: pending.server.id, name: pending.server.name, host: hostOf(pending.server.url), url: pending.url };
}

function signInAgain(id, random) {
  const server = load().find((one) => one.id === id);
  if (!server) throw http.failure('away');
  return open({ id: id, name: server.name, url: server.url, headers: {}, tools: [] }, random);
}

const cancelSignIn = () => storage.write('signIn', null);

function finishSignIn(address) {
  return oauth.finish(address).catch(notReached).then((pending) => {
    update(pending.server.id, (stored) => Object.assign(stored, pending.granted));
    return open(Object.assign({ tools: [] }, pending.server, pending.granted));
  }).then(cancelSignIn);
}

// `tools` maps names to true or false.
function choose(id, switches) {
  return update(id, (server) => server.tools.forEach((tool) => {
    if (typeof switches[tool.name] === 'boolean') tool.on = switches[tool.name];
  }));
}

function remove(id) {
  if ((signingIn() || {}).id === id) cancelSignIn();
  return storage.write('servers', load().filter((server) => server.id !== id));
}

module.exports = { tools, refresh, state, add, choose, remove, signingIn, signInAgain, finishSignIn, cancelSignIn };
