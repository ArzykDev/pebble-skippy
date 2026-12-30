// Signs in to an MCP server through the browser, as an app without a secret.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
const http = require('./http');
const storage = require('./storage');

// Nothing listens there, so the page does not load and the user copies its address. Rohlík takes no
// other address from an app it does not know.
const REDIRECT = 'http://localhost/skippy';
const TIMEOUT = 10 * 1000;

const PRIMES = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((prime) => n % prime)) PRIMES.push(n);
const fraction = (value) => ((value % 1) * 0x100000000) | 0;
const K = PRIMES.map((prime) => fraction(Math.pow(prime, 1 / 3)));

// SHA-256 of ASCII text as base64url. Neither pkjs nor the settings page has crypto.subtle.
function sha256(text) {
  const words = [];
  const length = Math.ceil((text.length + 9) / 64) * 16;
  for (let i = 0; i < length; i++) words.push(0);
  `${text}\x80`.split('').forEach((char, i) => { words[i >> 2] |= char.charCodeAt(0) << (24 - (i % 4) * 8); });
  words[length - 1] = text.length * 8;
  const turn = (word, bits) => (word >>> bits) | (word << (32 - bits));
  const hash = PRIMES.slice(0, 8).map((prime) => fraction(Math.sqrt(prime)));
  for (let at = 0; at < length; at += 16) {
    const w = words.slice(at, at + 16);
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      if (i > 15) {
        const x = w[i - 15];
        const y = w[i - 2];
        w[i] = (w[i - 16] + w[i - 7] + (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) + (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10))) | 0;
      }
      const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [a, b, c, d, e, f, g, h] = [(one + two) | 0, a, b, c, (d + one) | 0, e, f, g];
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => { hash[i] = (hash[i] + word) | 0; });
  }
  const bytes = hash.map((word) => String.fromCharCode(word >>> 24, (word >>> 16) & 255, (word >>> 8) & 255, word & 255));
  return btoa(bytes.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

const form = (values) => Object.keys(values).filter((name) => values[name])
  .map((name) => `${name}=${encodeURIComponent(values[name])}`).join('&');

// Resolves with the JSON of the reply. An error with a status is an answer, one without is none.
function send(url, type, body) {
  return http.request({
    method: body ? 'POST' : 'GET',
    url: url,
    headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': type } : {}),
    body: body,
    timeout: TIMEOUT
  }).then((response) => {
    const json = response.json || {};
    if (response.status < 300 && response.json) return json;
    const said = String(json.error_description || json.error || `HTTP ${response.status}`);
    const isBusy = response.status >= 500 || response.status === 429;
    throw Object.assign(http.failure(isBusy ? 'server' : 'signIn', said.slice(0, 200)), { status: response.status });
  });
}

// The first document there is at one of `urls`.
function find(urls) {
  return send(urls[0]).catch((error) => {
    if (!error.status) throw error;
    if (urls.length === 1) throw error.kind === 'server' ? error : http.failure('noSignIn');
    // One that is busy now may be the right one.
    return find(urls.slice(1)).catch((later) => { throw error.kind === 'server' && later.kind === 'noSignIn' ? error : later; });
  });
}

// "https://host" and "/path" of an address, without a slash at the end.
const split = (url) => /^(https?:\/\/[^/?#]+)([^?#]*?)\/*(?:[?#]|$)/i.exec(url).slice(1);

// Whether a sign-in for `resource` may be given to the server at `url`. Any server can claim to be another one.
const isFor = (resource, url) => `${split(url).join('')}/`.toLowerCase().indexOf(`${resource.replace(/\/*$/, '')}/`.toLowerCase()) === 0;

// Prepares the sign-in to `server` and stores it for `finish`. `challenge` is what the server said when it
// refused, `random` 96 hex digits from the settings page, because pkjs has no good source of them.
function start(server, challenge, random) {
  const isHttps = (url) => /^https:/i.test(url);
  // Over http anyone on the way could name another place to sign in.
  if (!isHttps(server.url) || !/^[0-9a-f]{96}$/.test(random)) throw http.failure('noSignIn');
  const said = (name) => (new RegExp(`[\\s,]${name}="([^"]*)"`, 'i').exec(challenge) || [])[1];
  const pending = { server: server, verifier: random.slice(0, 64), state: random.slice(64) };
  const [host, path] = split(server.url);
  const root = `${host}/.well-known/oauth-protected-resource`;
  let scope;
  return find([said('resource_metadata'), root + path, root].filter(isHttps)).then((resource) => {
    pending.issuer = String((resource.authorization_servers || [])[0]);
    pending.resource = String(resource.resource);
    if (!/^https:\/\/[^/?#]/i.test(pending.issuer) || !isFor(pending.resource, server.url)) throw http.failure('noSignIn');
    scope = said('scope') || (resource.scopes_supported || []).join(' ');
    const [origin, tenant] = split(pending.issuer);
    return find([
      `${origin}/.well-known/oauth-authorization-server${tenant}`,
      `${origin}/.well-known/openid-configuration${tenant}`,
      `${origin}${tenant}/.well-known/openid-configuration`
    ]);
  }).then((issuer) => {
    const isSafe = ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'].every((name) => isHttps(issuer[name]));
    if (issuer.issuer !== pending.issuer || !isSafe || (issuer.code_challenge_methods_supported || []).indexOf('S256') < 0) throw http.failure('noSignIn');
    if (scope && (issuer.scopes_supported || []).indexOf('offline_access') >= 0) scope += ' offline_access';
    pending.token = issuer.token_endpoint;
    pending.saysWho = issuer.authorization_response_iss_parameter_supported === true;
    return send(issuer.registration_endpoint, 'application/json', JSON.stringify({
      client_name: 'Skippy',
      application_type: 'native',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: scope || undefined
    })).then((client) => {
      if (!client.client_id) throw http.failure('noSignIn');
      pending.client = client.client_id;
      // Some hand one out all the same.
      pending.secret = client.client_secret;
      pending.url = `${issuer.authorization_endpoint}${issuer.authorization_endpoint.indexOf('?') < 0 ? '?' : '&'}${form({
        response_type: 'code',
        client_id: pending.client,
        redirect_uri: REDIRECT,
        scope: scope,
        state: pending.state,
        code_challenge: sha256(pending.verifier),
        code_challenge_method: 'S256',
        resource: pending.resource
      })}`;
      if (!storage.write('signIn', pending)) throw new Error('Storage is full');
    });
  });
}

// What a server is stored with once it is signed in.
function granted(auth, reply) {
  if (!reply.access_token) throw http.failure('signIn');
  return {
    headers: { Authorization: `Bearer ${reply.access_token}` },
    // Without a new one the old one goes on.
    auth: Object.assign({}, auth, reply.refresh_token ? { refresh: reply.refresh_token } : {})
  };
}

function parametersIn(address) {
  const values = {};
  String(address).trim().replace(/^[^?#]*[?#]/, '').split(/[&#]/).forEach((part) => {
    const at = part.indexOf('=');
    values[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1).replace(/\+/g, ' '));
  });
  return values;
}

// Resolves with the stored sign-in and what it `granted`. `address` is where the browser ended. The sign-in
// stays stored, because the code in there works only once and the server still has to answer. After that the
// address may be empty, or a new one from another account.
function finish(address) {
  const pending = storage.read('signIn');
  let values = {};
  try {
    values = parametersIn(address);
  } catch (error) {
    // Not an address, so there is no state in it.
  }
  if (pending && pending.granted && (!String(address || '').trim() || values.code === pending.code)) return Promise.resolve(pending);
  const isRight = pending && (values.code || values.error) && values.state === pending.state && (values.iss || pending.saysWho ? values.iss === pending.issuer : true);
  if (!isRight) return Promise.reject(http.failure('wrongAddress'));
  if (!values.code) return Promise.reject(http.failure('signIn', String(values.error_description || values.error || '').slice(0, 200)));
  const auth = { token: pending.token, client: pending.client, secret: pending.secret, resource: pending.resource };
  return send(auth.token, 'application/x-www-form-urlencoded', form({
    grant_type: 'authorization_code',
    code: values.code,
    redirect_uri: REDIRECT,
    client_id: auth.client,
    client_secret: auth.secret,
    code_verifier: pending.verifier,
    resource: auth.resource
  })).then((reply) => {
    // Cancelled, or its server removed.
    if ((storage.read('signIn') || {}).state !== pending.state) throw http.failure('wrongAddress');
    Object.assign(pending, { code: values.code, granted: granted(auth, reply) });
    storage.write('signIn', pending);
    return pending;
  });
}

// Resolves with what replaces the refused token.
function renew(auth) {
  if (!auth.refresh) return Promise.reject(http.failure('signIn', 'expired'));
  return send(auth.token, 'application/x-www-form-urlencoded', form({
    grant_type: 'refresh_token',
    refresh_token: auth.refresh,
    client_id: auth.client,
    client_secret: auth.secret,
    resource: auth.resource
  })).then((reply) => granted(auth, reply), (error) => {
    if (error.kind === 8) throw error;
    const isOver = error.status >= 400 && error.status < 500 && error.status !== 429;
    // Some repeat the token they refuse, and this goes to the model.
    throw isOver ? http.failure('signIn', error.message.split(auth.refresh).join('***')) : new Error('The sign-in could not be renewed now');
  });
}

module.exports = { sha256, start, finish, renew };
