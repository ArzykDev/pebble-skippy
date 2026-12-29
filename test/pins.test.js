const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./fakes');

const NOW = new Date(2026, 11, 29, 12, 30);
const at = (minutes) => NOW / 1000 + minutes * 60;
const DENTIST = `4\t3\t${at(60)}\tZavolat zubaři`;
const WAKE = `5\t2\t${at(600)}\t`;
const TEA = `6\t1\t${at(5)}\tčaj`;

async function clocks(phone, ...lines) {
  phone.emit('appmessage', { payload: { OP: 4, SEQ: 1, CLOCKS: lines.join('\n') } });
  await phone.settle();
  return Array.from(phone.pins.values());
}

test('alarms and reminders are in the timeline, timers are not', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const phone = boot({ language: 'cs-CZ' });
  const [reminder, alarm, ...rest] = await clocks(phone, TEA, DENTIST, WAKE);
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(reminder.time, new Date(at(60) * 1000).toISOString());
  assert.deepStrictEqual(reminder.layout, {
    type: 'genericPin', title: 'Zavolat zubaři', subtitle: 'Připomínka', tinyIcon: 'system://images/NOTIFICATION_REMINDER'
  });
  assert.deepStrictEqual(alarm.layout, { type: 'genericPin', title: 'Budík', tinyIcon: 'system://images/ALARM_CLOCK' });
  // The same sum as in main.c, which keeps the lowest 32 bits.
  assert.deepStrictEqual(reminder.actions, [
    { type: 'openWatchApp', title: 'Zrušit připomínku', launchCode: Number((BigInt(at(60)) * 256n + 4n) % 2n ** 32n) }
  ]);

  t.mock.timers.tick(1000);
  const again = await clocks(phone, TEA, DENTIST, WAKE);
  assert.deepStrictEqual(again, [reminder, alarm], 'nothing changed, nothing added');
});

test('a cancelled one leaves the timeline, one that rang stays', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const phone = boot();
  await clocks(phone, DENTIST, WAKE);
  assert.deepStrictEqual((await clocks(phone, DENTIST)).map((pin) => pin.layout.title), ['Zavolat zubaři']);
  t.mock.timers.tick(60 * 60 * 1000);
  assert.strictEqual((await clocks(phone)).length, 1);

  // The watch uses a number again once it is free, a pin's id must be new.
  const before = Array.from(phone.pins.keys());
  await clocks(phone, `4\t3\t${at(120)}\tZavolat zubaři`);
  assert.strictEqual(phone.pins.size, before.length + 1);
});

test('pins wait until the user allows the timeline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const phone = boot({ permission: () => Promise.resolve(phone.timeline) });
  phone.timeline = 'prompt';
  assert.strictEqual((await clocks(phone, DENTIST)).length, 0);
  phone.timeline = 'granted';
  t.mock.timers.tick(5000);
  await phone.settle();
  assert.strictEqual(phone.pins.size, 1);
  t.mock.timers.tick(5000);
  assert.strictEqual((await clocks(phone, DENTIST)).length, 1);

  phone.storageFull = true;
  assert.strictEqual((await clocks(phone, DENTIST, WAKE)).length, 1, 'a pin that would be forgotten is not added');
});
