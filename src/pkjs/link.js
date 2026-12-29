const OP = {
  ASK: 1, CANCEL: 2, CLOCK_RESULT: 3, CLOCKS: 4, CONFIRM_RESULT: 5,
  SETTINGS: 10, STATUS: 11, ANSWER: 12, ERROR: 13, CLOCK_ADD: 14, CLOCK_REMOVE: 15, CONFIRM: 16
};

// Bytes of UTF-8 the watch has room for.
const LIMITS = {
  [OP.STATUS]: { TEXT: 40, DETAIL: 40 },
  [OP.ANSWER]: { TEXT: 1000, CAPTION: 40, VALUE: 20, UNIT: 16 },
  [OP.ERROR]: { TEXT: 100 },
  [OP.CLOCK_ADD]: { TEXT: 45 },
  [OP.CONFIRM]: { TEXT: 40, DETAIL: 160 }
};

// The phone gives up on an acknowledgement after 10 s, so this only fires if it never answers.
const ACK_MS = 15000;

const queue = [];
let sending = false;

function truncate(text, maxBytes) {
  let bytes = 0;
  let out = '';
  for (const character of text) {
    const code = character.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > maxBytes) break;
    out += character;
  }
  return out;
}

// Like truncate, but ends after a whole word and with an ellipsis (3 bytes).
function shorten(text, maxBytes) {
  if (truncate(text, maxBytes) === text) return text;
  const start = truncate(text, maxBytes - 3);
  const wordEnd = /\s/.test(text[start.length]) ? start.length : start.search(/\s\S*$/);
  // A list of ids has no spaces, and going back to the last one would leave nothing of it.
  return start.slice(0, wordEnd > Math.max(0, start.length - 30) ? wordEnd : start.length).replace(/[\s,;:.–-]+$/, '') + '…';
}

function encode(message) {
  const limits = LIMITS[message.OP] || {};
  const out = {};
  Object.keys(message).forEach((key) => {
    const value = message[key];
    if (typeof value === 'string') out[key] = limits[key] ? truncate(value, limits[key]) : value;
    else out[key] = Math.round(Number(value));
  });
  return out;
}

function attempt(message, retries) {
  let open = true;
  const settle = (ok) => {
    if (!open) return;
    open = false;
    clearTimeout(timer);
    if (!ok && retries > 0) {
      attempt(message, retries - 1);
      return;
    }
    if (!ok) console.log(`Message ${message.OP} did not reach the watch`);
    next();
  };
  const timer = setTimeout(() => settle(false), ACK_MS);
  try {
    Pebble.sendAppMessage(message, () => settle(true), () => settle(false));
  } catch (error) {
    settle(false);
  }
}

function next() {
  sending = queue.length > 0;
  if (sending) attempt(queue.shift(), 1);
}

function send(message) {
  queue.push(encode(message));
  if (!sending) next();
}

module.exports = { OP, send, truncate, shorten };
