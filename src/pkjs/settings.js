const http = require('./http');
const link = require('./link');
const mcp = require('./mcp');
const plugins = require('./plugins');
const providers = require('./providers');
const { read, write } = require('./storage');
const adapters = { anthropic: require('./anthropic'), gemini: require('./gemini'), openai: require('./openai') };

const ORBS = ['stone', 'bars', 'sphere'];
const THEMES = ['pebble', 'light', 'dark'];
const LANGS = ['auto', 'cs', 'en'];

// How long a refused search is not tried again. Google allows it only with billing, but a paid key can
// also just have run into a limit.
const REFUSED_MS = 60 * 60 * 1000;

// Display names of the accents the watch offers (libpebble3, TimelineColor).
const BLUE = '#00AAFF';
const ACCENTS = {
  'Sunset Orange': '#FF5555',
  'Chrome Yellow': '#FFAA00',
  'Yellow': '#FFFF00',
  'Green': '#00FF00',
  'Cyan': '#00FFFF',
  'Vivid Cerulean': BLUE,
  'Baby Blue Eyes': '#AAAAFF',
  'Lavender Indigo': '#AA55FF',
  'Shocking Pink (Crayola)': '#FF55FF',
  'Shocking Pink': '#FF55FF',
  'Brilliant Rose': '#FF55AA'
};

const ERRORS = {
  en: {
    url: 'The address must start with http:// or https://',
    key: 'That does not look like a key',
    noKey: 'Add your key first',
    noUrl: 'Fill in the server address first',
    noModel: 'Fill in the model first',
    2: 'No internet',
    3: 'The provider refused the key',
    4: 'Out of credit or too many requests',
    5: 'The provider reported an error',
    6: 'It took too long',
    7: 'The model refused to answer',
    8: 'Skippy is not allowed to connect yet. Tap the shield at the top right, allow it and try again',
    name: 'Fill in a name of up to 30 characters',
    token: 'That does not look like a token',
    headers: 'Each header goes on its own line as Name: value, without accents',
    signIn: 'The server refused the sign-in',
    noSignIn: 'The server wants a token, or a sign-in that Skippy cannot do',
    wrongAddress: 'That is not the address from this sign-in. Copy all of it, from localhost to the end',
    server: 'The server reported an error',
    notMcp: 'There is no MCP server that Skippy can use at this address',
    noTools: 'The server has no tools that Skippy can use',
    away: 'The server cannot be reached'
  },
  cs: {
    url: 'Adresa musí začínat http:// nebo https://',
    key: 'Tohle nevypadá jako klíč',
    noKey: 'Nejdřív vlož klíč',
    noUrl: 'Nejdřív vyplň adresu serveru',
    noModel: 'Nejdřív vyplň model',
    2: 'Bez internetu',
    3: 'Poskytovatel klíč odmítl',
    4: 'Došel kredit, nebo je moc požadavků',
    5: 'Poskytovatel ohlásil chybu',
    6: 'Trvalo to moc dlouho',
    7: 'Model odmítl odpovědět',
    8: 'Skippy se zatím nesmí připojit. Klepni na štít vpravo nahoře, povol to a zkus to znovu',
    name: 'Vyplň název, nejvýš 30 znaků',
    token: 'Tohle nevypadá jako token',
    headers: 'Každá hlavička patří na svůj řádek jako Název: hodnota, bez diakritiky',
    signIn: 'Server přihlášení odmítl',
    noSignIn: 'Server chce token, nebo přihlášení, které Skippy neumí',
    wrongAddress: 'Tohle není adresa z tohohle přihlášení. Zkopíruj ji celou, od localhost až do konce',
    server: 'Server ohlásil chybu',
    notMcp: 'Na téhle adrese není MCP server, se kterým by si Skippy rozuměl',
    noTools: 'Server nemá žádné nástroje, které by Skippy uměl použít',
    away: 'Server není dostupný'
  }
};

function load() {
  const defaults = {
    provider: 'anthropic', models: {}, baseUrls: {},
    orb: 'stone', accent: 'pebble', theme: 'pebble', lang: 'auto', about: '', search: true
  };
  return Object.assign(defaults, read('settings'));
}

// ---- what "follow Pebble" means right now

function inSchedule(schedule, date) {
  const match = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(schedule || '');
  if (!match) return false;
  const from = match[1] * 60 + Number(match[2]);
  const to = match[3] * 60 + Number(match[4]);
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

function following() {
  const pebble = read('pebble') || {};
  const language = typeof navigator === 'undefined' ? '' : String(navigator.language);
  return {
    accent: pebble.accent || BLUE,
    dark: pebble.dark === 'On' || (pebble.dark === 'Schedule' && inSchedule(pebble.schedule, new Date())),
    // The iPhone gives the app's language, which is never Czech, with the phone's region: en_CZ.
    lang: /^(cs|sk)(?![a-z])|_(CZ|SK)(?![a-z])/i.test(language) ? 'cs' : 'en'
  };
}

function onWatchSettings(envelope, changed) {
  const text = {};
  ((envelope && envelope.instances) || []).forEach((instance) => {
    const value = instance.properties && instance.properties.value;
    if (value && value.shortText) text[instance.instanceId] = value.shortText.text;
  });
  const before = read('pebble') || {};
  const after = {
    accent: text.themeHighlightColor ? ACCENTS[text.themeHighlightColor] || BLUE : before.accent,
    dark: text.darkMode || before.dark,
    schedule: text.darkModeSchedule || before.schedule
  };
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  write('pebble', after);
  changed();
}

// Calls `changed` whenever the watch's own accent or dark mode changes. Without the API, or when
// the user refuses it, the last known values stay.
function follow(changed) {
  if (typeof Pebble.subscribeToSource !== 'function') return;
  try {
    Pebble.subscribeToSource({
      category: 'watch',
      item: 'text_setting',
      onData: (envelope) => onWatchSettings(envelope, changed),
      onError: (error) => console.log(`Watch settings not available: ${error && error.code}`)
    });
  } catch (error) {
    console.log(`Watch settings not available: ${error.message}`);
  }
}

// ---- for the rest of the app

function currentLang(stored) {
  return stored.lang === 'auto' ? following().lang : stored.lang;
}

function searchRefused(model) {
  const refused = read('searchRefused');
  return refused && refused.model === model ? refused : null;
}

// The key is in here: pass this to agent.js and the adapters only.
function config() {
  const stored = load();
  const provider = providers.get(stored.provider);
  const key = (read('keys') || {})[provider.id] || '';
  const model = stored.models[provider.id] || provider.defaultModel;
  const baseUrl = stored.baseUrls[provider.id] || provider.baseUrl;
  const refused = searchRefused(model);
  const wantsSearch = stored.search && provider.canSearch;
  // A model on the user's own network may need no key.
  const reachable = provider.needsUrl ? !!baseUrl : !!key;
  return {
    provider: provider,
    adapter: adapters[provider.kind],
    baseUrl: baseUrl,
    model: model,
    key: key,
    reachable: reachable,
    ready: reachable && !!model,
    wantsSearch: wantsSearch,
    search: wantsSearch && !(refused && Date.now() - refused.at < REFUSED_MS),
    // For gemini.js, which finds out only from the reply. By then there may be another key.
    searchRefused: (yes) => {
      if ((read('keys') || {})[provider.id] !== key) return;
      if (yes || read('searchRefused')) write('searchRefused', yes ? { model: model, at: Date.now() } : null);
    },
    about: stored.about,
    lang: currentLang(stored),
    timeout: 75000
  };
}

// The SETTINGS message.
function message() {
  const stored = load();
  const pebble = following();
  return {
    OP: link.OP.SETTINGS,
    ORB: ORBS.indexOf(stored.orb),
    ACCENT: parseInt((stored.accent === 'pebble' ? pebble.accent : stored.accent).slice(1), 16),
    DARK: stored.theme === 'pebble' ? pebble.dark : stored.theme === 'dark',
    LANG: currentLang(stored) === 'cs' ? 1 : 0,
    READY: config().ready
  };
}

// ---- the settings page

function state() {
  const stored = load();
  const keys = read('keys') || {};
  return {
    provider: stored.provider,
    providers: providers.list.map((provider) => ({
      id: provider.id,
      name: provider.name,
      defaultModel: provider.defaultModel,
      suggestions: provider.suggestions,
      hasKey: !!keys[provider.id],
      needsUrl: provider.needsUrl,
      keyUrl: provider.keyUrl,
      canSearch: provider.canSearch
    })),
    // Empty means the provider's default.
    model: stored.models[stored.provider] || '',
    baseUrl: stored.baseUrls[stored.provider] || '',
    orb: stored.orb,
    accent: stored.accent,
    theme: stored.theme,
    lang: stored.lang,
    about: stored.about,
    search: stored.search,
    searchRefused: !!searchRefused(config().model),
    following: following(),
    plugins: plugins.names(),
    servers: mcp.state(),
    signIn: mcp.signingIn()
  };
}

const oneOf = (allowed) => (value) => (allowed.indexOf(value) >= 0 ? value : undefined);

// Each returns the value to store, or undefined when it is not valid.
const CLEAN = {
  provider: (value) => (providers.get(value) ? value : undefined),
  model: (value) => (typeof value === 'string' && /^\S{0,200}$/.test(value.trim()) ? value.trim() : undefined),
  baseUrl: (value) => {
    if (typeof value !== 'string') return undefined;
    const url = value.trim().replace(/\/+$/, '');
    return !url || (url.length <= 300 && /^https?:\/\/[^\s/]\S*$/i.test(url)) ? url : undefined;
  },
  orb: oneOf(ORBS),
  accent: (value) => {
    if (value === 'pebble') return value;
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : undefined;
  },
  theme: oneOf(THEMES),
  lang: oneOf(LANGS),
  about: (value) => (typeof value === 'string' && value.length <= 500 ? value.trim() : undefined),
  search: (value) => (typeof value === 'boolean' ? value : undefined)
};

function save(values) {
  if (!values || typeof values !== 'object') throw new Error('Nothing to set');
  const stored = load();
  const clean = {};
  Object.keys(values).forEach((name) => {
    clean[name] = Object.prototype.hasOwnProperty.call(CLEAN, name) ? CLEAN[name](values[name]) : undefined;
    if (clean[name] === undefined) {
      throw new Error(name === 'baseUrl' ? ERRORS[currentLang(stored)].url : `Not a valid value: ${name}`);
    }
  });
  const provider = clean.provider || stored.provider;
  if (clean.model !== undefined) stored.models[provider] = clean.model;
  // A fixed address stays fixed, so that a key never goes anywhere but to its provider.
  if (clean.baseUrl !== undefined && providers.get(provider).needsUrl) stored.baseUrls[provider] = clean.baseUrl;
  delete clean.model;
  delete clean.baseUrl;
  if (!write('settings', Object.assign(stored, clean))) throw new Error('Storage is full');
}

function saveKey(provider, value) {
  // Printable ASCII only: it becomes an HTTP header.
  const key = typeof value === 'string' ? value.trim() : null;
  if (!providers.get(provider)) throw new Error('Unknown provider');
  if (key === null || !/^[\x21-\x7e]{0,500}$/.test(key)) throw new Error(ERRORS[currentLang(load())].key);
  const keys = read('keys') || {};
  if (key) keys[provider] = key;
  else delete keys[provider];
  if (!write('keys', keys)) throw new Error('Storage is full');
  write('searchRefused', null);
}

function testModel(current) {
  if (!current.ready) throw http.failure(1);
  const conversation = { messages: [{ role: 'user', content: 'Reply with just the word OK.' }] };
  // With Gemini this also finds out whether the key may search, which some models can do only without other tools.
  const search = current.provider.kind === 'gemini' && current.wantsSearch;
  const tools = search ? [{ name: 'nothing', description: 'Does nothing. Never call it.', schema: { properties: {} } }] : [];
  return current.adapter.turn(Object.assign(current, { search: search }), conversation, tools)
    .then((reply) => Object.assign({ ok: true, text: String(reply.text || '').slice(0, 200) }, search && !current.search && { noSearch: true }));
}

function answer(request, changed) {
  // The Pebble app gives up on a reply after 30 s.
  const current = Object.assign(config(), { timeout: 25000 });
  switch (request && request.type) {
    case 'get':
      return state();
    case 'set':
      save(request.values);
      changed();
      return state();
    case 'setKey':
      saveKey(request.provider, request.key);
      changed();
      return state();
    case 'models':
      if (!current.reachable) throw http.failure(1);
      return current.adapter.listModels(current).then((models) => ({ models: models }));
    case 'test':
      return testModel(current);
    case 'addServer':
      return mcp.add(request).then(state);
    case 'signIn':
      return mcp.signInAgain(request.server, request.random).then(state);
    case 'finishSignIn':
      return mcp.finishSignIn(request.address).then(state);
    case 'cancelSignIn':
      if (!mcp.cancelSignIn()) throw new Error('Not saved');
      return state();
    case 'setTools':
      if (!mcp.choose(request.server, request.tools || {})) throw new Error('Not saved');
      return state();
    case 'removeServer':
      if (!mcp.remove(request.server)) throw new Error('Not saved');
      return state();
    default:
      throw new Error('Unknown message');
  }
}

// Answers a message from the settings page. Always resolves; `changed` is called after a change.
function handle(request, changed) {
  return new Promise((resolve) => resolve(answer(request, changed))).catch((error) => {
    let name = error.kind;
    if (name === 1) {
      const current = config();
      name = current.reachable ? 'noModel' : current.provider.needsUrl ? 'noUrl' : 'noKey';
    }
    const summary = ERRORS[currentLang(load())][name];
    return { error: [summary, error.message].filter(Boolean).join(': ') };
  });
}

module.exports = { config, message, follow, handle, inSchedule };
