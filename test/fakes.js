// A phone without a network: loads src/pkjs fresh, answers its requests with `server` and plays
// the watch.
const path = require('node:path');

const SOURCE = path.join(__dirname, '..', 'src', 'pkjs');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function boot(options) {
  const setup = options || {};
  Object.keys(require.cache).filter((file) => file.startsWith(SOURCE)).forEach((file) => delete require.cache[file]);

  const phone = {
    store: new Map(Object.entries(setup.store || {}).map(([name, value]) => [name, JSON.stringify(value)])),
    requests: [],
    sent: [],
    logs: [],
    pins: new Map(),
    // What the user said about the Timeline permission. Without it a pin is lost without an error.
    timeline: 'granted',
    subscription: null,
    // Returns {status, body, headers, after}, 'error', 'blocked' or 'hang'. `after` is a promise to wait for.
    server: setup.server || (() => 'error'),
    // Returns the KIND of the CLOCK_RESULT for a clock message, or null to stay silent.
    clock: () => 0,
    // Returns the KIND of the CONFIRM_RESULT, or null to stay silent.
    confirm: () => 1,
    acknowledge: () => true
  };
  const listeners = {};

  global.console = Object.assign(Object.create(console), { log: (line) => phone.logs.push(String(line)) });
  Object.defineProperty(global, 'navigator', { value: { language: setup.language || 'en-US' }, configurable: true });
  global.localStorage = {
    getItem: (name) => (phone.store.has(name) ? phone.store.get(name) : null),
    setItem: (name, value) => {
      if (phone.storageFull) throw new Error('full');
      phone.store.set(name, String(value));
    }
  };

  global.XMLHttpRequest = class {
    constructor() {
      this.record = { headers: {}, aborted: false };
    }
    open(method, url) {
      Object.assign(this.record, { method, url });
    }
    setRequestHeader(name, value) {
      this.record.headers[name] = value;
    }
    send(body) {
      this.record.body = body && (/^[[{]/.test(body) ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body)));
      phone.requests.push(this.record);
      const reply = phone.server(this.record, phone.requests.length);
      Promise.resolve(reply.after).then(() => {
        if (this.record.aborted || reply === 'hang') return;
        if (reply === 'error' || reply === 'blocked') {
          this._notAllowed = reply === 'blocked';
          this.onerror();
          return;
        }
        this.status = reply.status || 200;
        this.responseText = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body) || '';
        this.headers = reply.headers || {};
        this.onload();
      });
    }
    getResponseHeader(name) {
      return this.headers[name.toLowerCase()] || null;
    }
    abort() {
      this.record.aborted = true;
      // Real ones report an error-like event here; it must not settle anything twice.
      if (this.onerror) this.onerror();
    }
  };

  global.Pebble = {
    addEventListener: (name, listener) => { listeners[name] = listener; },
    insertTimelinePin: (pin) => { if (phone.timeline === 'granted') phone.pins.set(pin.id, pin); },
    deleteTimelinePin: (id) => phone.pins.delete(id),
    sendAppMessage: (message, ok, fail) => {
      phone.sent.push(message);
      Promise.resolve().then(() => {
        if (!phone.acknowledge(message)) return fail({});
        ok({});
        if (message.OP === 16) {
          const answer = phone.confirm(message);
          if (answer !== null) phone.emit('appmessage', { payload: { OP: 5, SEQ: message.SEQ, ID: message.ID, KIND: answer } });
          return undefined;
        }
        if (message.OP !== 14 && message.OP !== 15) return undefined;
        const result = phone.clock(message);
        if (result !== null) phone.emit('appmessage', { payload: { OP: 3, SEQ: message.SEQ, KIND: result } });
        return undefined;
      });
    }
  };
  if (setup.follow) {
    global.Pebble.subscribeToSource = (subscription) => { phone.subscription = subscription; };
  }
  if (setup.plugins) {
    Object.assign(phone, { subscribed: [], open: 0, invoked: [] });
    global.Pebble.enumeratePlugins = () => setup.plugins;
    // setup.sources maps "category/item" to its instances, or to a function that gets the
    // subscription and answers it itself.
    global.Pebble.subscribeToSource = (subscription) => {
      const name = `${subscription.category}/${subscription.item}`;
      if (name === 'watch/text_setting') return { unsubscribe: () => {} };
      phone.subscribed.push(subscription);
      phone.open += 1;
      const source = (setup.sources || {})[name];
      if (typeof source === 'function') source(subscription);
      else Promise.resolve().then(() => subscription.onData({ instances: source }));
      return { unsubscribe: () => { phone.open -= 1; } };
    };
    global.Pebble.invokeAction = (request) => {
      phone.invoked.push(request);
      return Promise.resolve(setup.invoke ? setup.invoke(request, phone.invoked.length) : { ok: true });
    };
  }
  if (setup.permission) global.Pebble.permissions = { query: (name) => setup.permission(name) };

  phone.emit = (name, event) => listeners[name](event);
  phone.load = (name) => require(path.join(SOURCE, name));
  phone.settle = async () => { for (let i = 0; i < 50; i += 1) await tick(); };
  let seq = 100;
  // Asks through the watch's own message and resolves with everything sent back for it.
  phone.ask = async (text, clocks, hours12) => {
    seq += 1;
    const from = phone.sent.length;
    phone.emit('appmessage', { payload: { OP: 1, SEQ: seq, TEXT: text, CLOCKS: clocks || '', HOURS12: hours12 ? 1 : 0 } });
    await phone.settle();
    return phone.sent.slice(from);
  };
  phone.cancel = () => phone.emit('appmessage', { payload: { OP: 2, SEQ: seq } });
  phone.page = (data) => new Promise((respond) => phone.emit('configmessage', { data, respond }));
  phone.load('index.js');
  phone.emit('ready', {});
  return phone;
}

module.exports = { boot };
