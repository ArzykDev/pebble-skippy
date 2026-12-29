const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const bytes = (text) => Buffer.byteLength(text, 'utf8');

test('truncate counts UTF-8 bytes and never splits a character', () => {
  const { truncate } = boot().load('link.js');
  assert.strictEqual(truncate('žluťoučký', 5), 'žlu');
  assert.strictEqual(truncate('žlu', 4), 'žlu');
  assert.strictEqual(truncate('a€b', 3), 'a');
  assert.strictEqual(truncate('ab😀c', 5), 'ab');
  assert.strictEqual(truncate('ab😀c', 6), 'ab😀');
});

test('shorten ends after a whole word', () => {
  const { shorten } = boot().load('link.js');
  assert.strictEqual(shorten('krátká věta', 100), 'krátká věta');
  assert.strictEqual(shorten('one two three', 11), 'one two…');
  assert.strictEqual(shorten('one, two', 7), 'one…');
  assert.ok(bytes(shorten('příliš žluťoučký kůň '.repeat(100), 1000)) <= 1000);
  assert.strictEqual(shorten('x'.repeat(50), 10), 'xxxxxxx…');
  assert.strictEqual(shorten(`ids ["${'x'.repeat(50)}`, 45).length, 43, 'a long list without spaces is not dropped as a whole');
});

test('messages go one at a time, with limits and integers', async () => {
  const phone = boot();
  await phone.settle();
  const { send, OP } = phone.load('link.js');
  phone.sent.length = 0;
  send({ OP: OP.STATUS, KIND: 2, TEXT: 'ř'.repeat(30), MORE: true, WHEN: 12.6 });
  send({ OP: OP.ERROR, TEXT: '' });
  assert.strictEqual(phone.sent.length, 1);
  await phone.settle();
  assert.deepStrictEqual(phone.sent, [
    { OP: 11, KIND: 2, TEXT: 'ř'.repeat(20), MORE: 1, WHEN: 13 },
    { OP: 13, TEXT: '' }
  ]);
});

test('a message that fails twice is dropped and the next one goes', async () => {
  const phone = boot();
  await phone.settle();
  const { send } = phone.load('link.js');
  phone.sent.length = 0;
  phone.acknowledge = (message) => message.OP !== 13;
  send({ OP: 13, TEXT: 'a' });
  send({ OP: 11, TEXT: 'b' });
  await phone.settle();
  assert.deepStrictEqual(phone.sent.map((message) => message.OP), [13, 13, 11]);
  assert.strictEqual(phone.logs.length, 1);
});
