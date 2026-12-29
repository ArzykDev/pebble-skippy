const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

test('a late reply does not disturb the request that follows a time-out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bounded, Signal } = boot().load('http.js');
  const signal = new Signal();
  let late;
  const first = bounded(signal, 1000, (resolve) => { late = resolve; });
  t.mock.timers.tick(1000);
  await assert.rejects(first, { kind: 6 });

  let aborted = 0;
  const second = bounded(signal, 1000, () => () => { aborted += 1; });
  late('too late');
  const reason = new Error('cancelled');
  signal.cancel(reason);
  signal.cancel(new Error('again'));
  await assert.rejects(second, reason);
  assert.strictEqual(aborted, 1);
  await assert.rejects(bounded(signal, 1000, () => assert.fail('must not start')), reason);
});

test('an error after a long silence means it took too long', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1.8e12 });
  const phone = boot();
  const { request } = phone.load('http.js');
  const options = { method: 'GET', url: 'https://example.com/', timeout: 60000 };
  await assert.rejects(request(options), { kind: 2 });
  phone.server = () => {
    t.mock.timers.setTime(1.8e12 + 10000);
    return 'error';
  };
  await assert.rejects(request(options), { kind: 6 });
});
