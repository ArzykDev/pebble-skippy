// `kind` is the KIND of an ERROR message, see docs/design.md.
function failure(kind, message) {
  const error = new Error(message || '');
  error.kind = kind;
  return error;
}

// Stops whatever a question is waiting for. It waits for one thing at a time, so one slot is enough.
class Signal {
  constructor() {
    this.reason = null;
    this.stop = null;
  }

  cancel(reason) {
    if (this.reason) return;
    this.reason = reason;
    if (this.stop) this.stop(reason);
  }
}

// A promise that settles exactly once: when `start` resolves or rejects it, after `ms`, or when
// `signal` is cancelled. In the last two cases the function `start` returned is called to clean up.
function bounded(signal, ms, start) {
  return new Promise((resolve, reject) => {
    if (signal && signal.reason) {
      reject(signal.reason);
      return;
    }
    let open = true;
    let abort = null;
    const finish = (settle, value) => {
      if (!open) return false;
      open = false;
      clearTimeout(timer);
      if (signal) signal.stop = null;
      settle(value);
      return true;
    };
    const stop = (reason) => {
      if (finish(reject, reason) && abort) abort();
    };
    const timer = setTimeout(() => stop(failure(6)), ms);
    if (signal) signal.stop = stop;
    try {
      abort = start((value) => finish(resolve, value), (error) => finish(reject, error));
    } catch (error) {
      finish(reject, error);
    }
  });
}

const LOCAL_HOST = /^(localhost|\[.*\]|.*\.(localhost|local|home\.arpa|internal)|(0|10|127)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)$/i;

function networkFailure(xhr, url, startedAt) {
  const match = /^https?:\/\/(?:[^/?#]*@)?(\[[^\]]*\]|[^/:?#]*)/i.exec(url);
  const host = match ? match[1].toLowerCase() : '';
  if (xhr._notAllowed) return Promise.resolve(failure(8, host));
  // The phone's own HTTP client gives up after 10 s (Android) or 60 s (iPhone) of silence and
  // reports that as a plain network error.
  if (Date.now() - startedAt > 9000) return Promise.resolve(failure(6));
  if (!Pebble.permissions || !Pebble.permissions.query) return Promise.resolve(failure(2));
  return Pebble.permissions.query(LOCAL_HOST.test(host) ? 'LocalNetwork' : `Internet/${host}`).then(
    (state) => (state === 'prompt' || state === 'denied' ? failure(8, host) : failure(2)),
    () => failure(2)
  );
}

// options: {method, url, headers, body, timeout, signal}
// -> {status, json (null if it is not JSON), text, header(name)}
function request(options) {
  return bounded(options.signal, options.timeout, (resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const startedAt = Date.now();
    const headers = options.headers || {};
    xhr.open(options.method, options.url);
    Object.keys(headers).forEach((name) => xhr.setRequestHeader(name, headers[name]));
    xhr.onload = () => {
      const text = xhr.responseText || '';
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (error) {
        // Left as null; every caller checks for the shape it needs.
      }
      resolve({ status: xhr.status, json: json, text: text, header: (name) => xhr.getResponseHeader(name) });
    };
    xhr.onerror = () => {
      networkFailure(xhr, options.url, startedAt).then(reject);
    };
    xhr.ontimeout = () => reject(failure(6));
    xhr.send(options.body || null);
    return () => xhr.abort();
  });
}

// What a stream of events (text/event-stream) says, without the parts that are not JSON.
const events = (text) => text.split(/\r\n\r\n|\n\n|\r\r/).map((event) => {
  const data = event.split(/\r\n|\n|\r/).filter((line) => /^data:/.test(line)).map((line) => line.slice(5));
  try {
    return JSON.parse(data.join('\n'));
  } catch (error) {
    return null;
  }
}).filter(Boolean);

// Turns a model provider's error reply into a failure. The key is removed in case it is echoed.
function refusedBy(response, key) {
  // Gemini wraps its errors in an array.
  const body = Array.isArray(response.json) ? response.json[0] : response.json;
  const detail = (body && body.error) || {};
  // OpenRouter can report an error inside a 200.
  const status = response.status === 200 ? Number(detail.code) || 500 : response.status;
  const fallback = response.status === 200 ? 'Unexpected reply' : `HTTP ${status}`;
  let message = String(detail.message || (typeof detail === 'string' ? detail : fallback));
  if (key) message = message.split(key).join('***');
  let kind = 5;
  // Gemini answers 400 to a wrong key.
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) kind = 3;
  if (status === 429 || status === 402 || (status === 400 && /credit balance/i.test(message))) kind = 4;
  return failure(kind, message.slice(0, 200));
}

module.exports = { failure, Signal, bounded, request, events, refusedBy };
