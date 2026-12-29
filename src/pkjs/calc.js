const MAX_LENGTH = 200;
const MAX_DEPTH = 30;

const CONSTANTS = { pi: Math.PI, e: Math.E };

const FUNCTIONS = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  ln: Math.log,
  log: Math.log10,
  min: Math.min,
  max: Math.max
};

const has = (object, name) => Object.prototype.hasOwnProperty.call(object, name);

// "a % b" is the remainder when an operand follows directly, otherwise "a%" is a hundredth of a:
// 200 * 15% is 30 and 17 % 5 is 2. A sign does not count as an operand, so 50% - 1 is -0.5.
function calculate(expression) {
  if (typeof expression !== 'string' || !expression.trim()) throw new Error('empty expression');
  if (expression.length > MAX_LENGTH) throw new Error('expression too long');
  const text = expression.toLowerCase()
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\*\*/g, '^');
  let at = 0;
  let depth = 0;

  function peek() {
    while (/\s/.test(text.charAt(at))) at += 1;
    return text.charAt(at);
  }

  function take(character) {
    if (peek() !== character) return false;
    at += 1;
    return true;
  }

  function expect(character) {
    if (!take(character)) throw new Error(peek() ? `unexpected "${peek()}"` : `missing "${character}"`);
  }

  function sum() {
    depth += 1;
    if (depth > MAX_DEPTH) throw new Error('nested too deeply');
    let value = product();
    for (;;) {
      if (take('+')) value += product();
      else if (take('-')) value -= product();
      else break;
    }
    depth -= 1;
    return value;
  }

  function product() {
    let value = signed();
    for (;;) {
      if (take('*')) value *= signed();
      else if (take('/')) value = divide(value, signed(), (a, b) => a / b);
      else if (take('%')) value = /[\d.(a-z]/.test(peek()) ? divide(value, signed(), (a, b) => a % b) : value / 100;
      else return value;
    }
  }

  function divide(a, b, operation) {
    if (b === 0) throw new Error('division by zero');
    return operation(a, b);
  }

  function signed() {
    if (take('-')) return -signed();
    if (take('+')) return signed();
    return power();
  }

  function power() {
    const base = atom();
    return take('^') ? Math.pow(base, signed()) : base;
  }

  function atom() {
    if (take('(')) {
      const value = sum();
      expect(')');
      return value;
    }
    peek();
    const number = /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?/.exec(text.slice(at));
    if (number) {
      at += number[0].length;
      return Number(number[0]);
    }
    const name = /^[a-z]+/.exec(text.slice(at));
    if (!name) throw new Error(peek() ? `unexpected "${peek()}"` : 'unexpected end');
    at += name[0].length;
    if (has(CONSTANTS, name[0])) return CONSTANTS[name[0]];
    if (!has(FUNCTIONS, name[0])) throw new Error(`unknown name "${name[0]}"`);
    expect('(');
    const args = [sum()];
    while (take(',')) args.push(sum());
    expect(')');
    if (args.length > 1 && name[0] !== 'min' && name[0] !== 'max') throw new Error(`${name[0]} takes one number`);
    return FUNCTIONS[name[0]](...args);
  }

  const value = sum();
  if (peek()) throw new Error(`unexpected "${peek()}"`);
  if (!isFinite(value)) throw new Error('the result is not a finite number');
  return value;
}

// ASCII only: the watch's number font has just digits and "-.,:/ ".
// From 1e15 up numbers come back as JavaScript prints them, in the end with an exponent.
function formatNumber(value, lang) {
  const size = Math.abs(value);
  if (size >= 1e15) return String(value);
  // Two decimals, or four significant digits below 1.
  const decimals = size > 0 && size < 1 ? Math.min(3 - Math.floor(Math.log10(size)), 20) : 2;
  const scale = Math.pow(10, decimals);
  // toPrecision hides binary noise, so that 1.005 rounds to 1.01.
  const rounded = Math.round(Number((size * scale).toPrecision(15))) / scale;
  const parts = rounded.toFixed(decimals).replace(/\.?0+$/, '').split('.');
  const grouped = parts[0].replace(/\B(?=(\d{3})+$)/g, lang === 'cs' ? ' ' : ',');
  const sign = value < 0 && rounded > 0 ? '-' : '';
  return sign + grouped + (parts[1] ? (lang === 'cs' ? ',' : '.') + parts[1] : '');
}

module.exports = { calculate, formatNumber };
