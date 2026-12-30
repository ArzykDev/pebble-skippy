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

// What the system's text fonts lack, taken from the GOTHIC files of PebbleOS. Emoji and other scripts have
// fonts of their own, so what is not known here is left to the system.
const LACKING = /[^\n\t\x20-\x7e\xa0-\xac\xae-\xd6\xd8-\u017f\u0192\u01fc-\u01ff\u0218-\u021b\u02c6\u02c7\u02d8-\u02dd\u03c0\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u2044\u20ac\u2122\u2126\u2202\u2206\u220f\u2211\u2212\u221a\u221e\u222b\u2248\u2260\u2264\u2265\u25ca\ufb01\ufb02]/gu;
const LIKE = {};
[
  ['×✕✖✗✘', 'x'], ['‐‑‒⁃', '-'], ['―', '—'], ['′ʹ', '\''], ['″', '"'], ['←⇐', '<-'], ['↔⇔', '<->'],
  ['\u2007\u202f', '\xa0'], ['∙⋅', '·'], ['●■▪◦‣', '•'], ['∕', '/'], ['∶', ':'], ['∼', '~'], ['≃≅', '≈'],
  // These are among the emoji.
  ['⟶➔➜➝⇒', '→'], ['↑▲', '⬆'], ['↓▼', '⬇'], ['✓', '✔'],
  // The font has the signs, not the Greek letters.
  ['Δ', '∆'], ['Ω', '\u2126'], ['μ', 'µ'], ['Σ', '∑'], ['Π', '∏'],
  // Invisible ones that older watches draw as a box.
  ['\xad\u200b\u200e\u200f\u2060\u2066\u2067\u2068\u2069\ufeff', '']
].forEach((row) => row[0].split('').forEach((sign) => { LIKE[sign] = row[1]; }));

// `text` in characters the watch can show, as far as there are any that say the same.
const showable = (text) => text.normalize('NFC')
  // 10⁻⁶ must not turn into 10-6, nor 1⅓ into 11/3.
  .replace(/[¹²³\u2070-\u207f]*[\u2070-\u207f][¹²³\u2070-\u207f]*/g, (power) => `^${power.normalize('NFKC')}`)
  .replace(/(\d)(?=[\u2150-\u215e])/g, '$1 ')
  .replace(LACKING, (sign) => (LIKE[sign] === undefined ? sign.normalize('NFKC') : LIKE[sign]));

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
    if (typeof value === 'string') out[key] = limits[key] ? truncate(showable(value), limits[key]) : value;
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
