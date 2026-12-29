const test = require('node:test');
const assert = require('node:assert');
const { calculate, formatNumber } = require('../src/pkjs/calc');

test('arithmetic', () => {
  const cases = {
    '1 + 2 * 3': 7,
    '(1 + 2) * 3': 9,
    '-2 ^ 2': -4,
    '2 ^ -1': 0.5,
    '2 ^ 3 ^ 2': 512,
    '2 ** 3': 8,
    '6 × 7 ÷ 2 − 1': 20,
    '.5 + 1e3': 1000.5,
    'sqrt(16) + max(1, 5, 3) - min(2, 1)': 8,
    'round(2.5) + floor(-1.5) + ceil(1.2) + abs(-3)': 6,
    'sin(pi / 2) + cos(0) + ln(e) + log(1000)': 6
  };
  Object.keys(cases).forEach((expression) => {
    assert.ok(Math.abs(calculate(expression) - cases[expression]) < 1e-12, `${expression} = ${calculate(expression)}`);
  });
});

test('percent is a hundredth unless an operand follows', () => {
  assert.strictEqual(calculate('200 * 15%'), 30);
  assert.strictEqual(calculate('50% - 1'), -0.5);
  assert.strictEqual(calculate('17 % 5'), 2);
  assert.strictEqual(calculate('17 % (2 + 3)'), 2);
});

test('refuses what it cannot compute', () => {
  const cases = {
    '': /empty/, '1 / 0': /division by zero/, '5 % 0': /division by zero/, '(1 + 2': /missing "\)"/,
    '1 + ': /unexpected end/, '2 3': /unexpected "3"/, 'sqrt(-1)': /finite/, 'round(1, 2)': /one number/,
    'constructor(1)': /unknown name/, 'process.exit()': /unknown name/, '1,000 + 1': /unexpected ","/
  };
  Object.keys(cases).forEach((expression) => assert.throws(() => calculate(expression), cases[expression], expression));
  assert.throws(() => calculate('1+'.repeat(150) + '1'), /too long/);
  assert.throws(() => calculate('('.repeat(60) + '1' + ')'.repeat(60)), /nested/);
  assert.throws(() => calculate(5), /empty/);
});

test('numbers are written the way the language does', () => {
  assert.strictEqual(formatNumber(1234567.891, 'cs'), '1 234 567,89');
  assert.strictEqual(formatNumber(1234567.891, 'en'), '1,234,567.89');
  assert.strictEqual(formatNumber(1000, 'cs'), '1 000');
  assert.strictEqual(formatNumber(1.005, 'en'), '1.01');
  assert.strictEqual(formatNumber(0.0000123456, 'en'), '0.00001235');
  assert.strictEqual(formatNumber(0.1 + 0.2, 'cs'), '0,3');
  assert.strictEqual(formatNumber(-0.5, 'cs'), '-0,5');
  assert.strictEqual(formatNumber(-0, 'en'), '0');
  assert.strictEqual(formatNumber(0.99999, 'en'), '1');
});
