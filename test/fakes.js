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
    // Returns {status, body}, 'error', 'blocked' or 'hang'.
    server: setup.server || (() => 'error'),
    // Returns the KIND of the CLOCK_RESULT for a clock message, or null to stay silent.
    clock: () => 0,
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
      this.record.body = body && JSON.parse(body);
      phone.requests.push(this.record);
      const reply = phone.server(this.record, phone.requests.length);
      Promise.resolve().then(() => {
        if (this.record.aborted || reply === 'hang') return;
        if (reply === 'error' || reply === 'blocked') {
          this._notAllowed = reply === 'blocked';
          this.onerror();
          return;
        }
        this.status = reply.status || 200;
        this.responseText = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
        this.onload();
      });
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
  if (setup.permission) global.Pebble.permissions = { query: (name) => setup.permission(name) };

  phone.emit = (name, event) => listeners[name](event);
  phone.load = (name) => require(path.join(SOURCE, name));
  phone.settle = async () => { for (let i = 0; i < 50; i += 1) await tick(); };
  let seq = 100;
  // Asks through the watch's own message and resolves with everything sent back for it.
  phone.ask = async (text, clocks) => {
    seq += 1;
    const from = phone.sent.length;
    phone.emit('appmessage', { payload: { OP: 1, SEQ: seq, TEXT: text, CLOCKS: clocks || '' } });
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
