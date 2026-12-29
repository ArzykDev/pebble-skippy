// The Pebble app's plugins as tools: every action becomes one, and read_source reads the rest.
const http = require('./http');
const dates = require('./dates');
const gates = require('./gates');

const READ_MS = 25 * 1000;
const RUN_MS = 20 * 1000;  // the Pebble app allows no more
const ALLOW_MS = 30 * 1000;
const MAX_INSTANCES = 200;  // here as well
const MAX_TEXT = 30000;  // 200 sensors of a home with long names
const MAX_DESCRIPTION = 1000;  // OpenAI refuses a question with a longer one than 1024
// shortcut: plugins past this number of tools are left out; load tools by group if that ever shows.
const MAX_TOOLS = 100;
const DAY_S = 24 * 3600;

// The timers and alarms of Index. Skippy has its own, on the watch.
const LEFT_OUT = '00000000-0000-0000-0002-000000000001';
// Reading find_my_phone makes the phone ring. The first two have tools of their own, and the rest
// says nothing a person would ask for.
const NOT_READ = /^(weather\/location|calendar\/event|phone\/find_my_phone|preferences\/complications|.*\/configured)$/;

// Asked about on the watch even when the plugin does not call for it.
const RISKY = {
  unlock: 'Odemknout', disarm: 'Vypnout alarm', delete: 'Smazat', remove: 'Smazat', send: 'Odeslat',
  reply: 'Odpovědět', call: 'Zavolat', pay: 'Zaplatit', buy: 'Koupit', order: 'Objednat'
};

const ICONS = { reminders: 3, calendar: 5, weather: 6, home: 7 };

const TEXTS = {
  en: { allow: 'Allow it on your phone' },
  cs: { allow: 'Povol to v telefonu' }
};

function installed() {
  return typeof Pebble.enumeratePlugins === 'function' ? Pebble.enumeratePlugins() : [];
}

// ---- permissions

const permissionNames = (declaration) => (declaration.callerPermissions || [])
  .map((permission) => (permission.plugin ? `${permission.plugin}:${permission.name}` : permission.name));

// 'granted', 'denied', or 'prompt' while the user still has to answer.
function permissionState(names) {
  if (!Pebble.permissions || !Pebble.permissions.query) return Promise.resolve('granted');
  return Promise.all(names.map((name) => Pebble.permissions.query(name)))
    .then((states) => ['denied', 'prompt'].find((state) => states.indexOf(state) >= 0) || 'granted', () => 'granted');
}

const notAllowed = (plugin) =>
  new Error(`The user has not allowed this. Tell them to allow ${plugin.name} for Skippy in the Pebble app.`);

// ---- reading

// One reading as text. All shapes of a property say the same thing.
function reading(shapes) {
  if (shapes.timestamp) return dates.localTime(new Date(shapes.timestamp.value * 1000));
  const text = shapes.longText || shapes.shortText;
  if (text) return text.text;
  if (shapes.numericValue) return [shapes.numericValue.value, shapes.numericValue.unit].filter((part) => part !== undefined).join(' ');
  if (shapes.boolean) return shapes.boolean.value ? 'yes' : 'no';
  return '';
}

function pointName(series, index) {
  if (!series.start || !series.stepSec) return String(index + 1);
  const at = series.start + index * series.stepSec;
  // A day starts at midnight of the place it is about. This much later it has the same date in UTC,
  // from Hawaii to New Zealand.
  if (series.stepSec === DAY_S) return new Date((at + 13 * 3600) * 1000).toISOString().slice(0, 10);
  return dates.localTime(new Date(at * 1000));
}

// Series that run together as one table, from now on.
function tables(properties) {
  const groups = {};
  Object.keys(properties).forEach((name) => {
    const series = properties[name].series;
    // The codes are for picking pictures, the same property without _code has the words.
    if (!series || /_code$/.test(name)) return;
    const group = `${series.start} ${series.stepSec}`;
    const text = series.shortText || series.longText || series.numericValue || series.timestamp;
    if (!text) return;
    const values = text === series.timestamp ? text.values.map((value) => value && dates.clockTime(new Date(value * 1000))) : text.values;
    groups[group] = groups[group] || { series: series, columns: {} };
    const { unit } = text;
    groups[group].columns[unit ? `${name} (${unit})` : name] = values;
  });
  return Object.keys(groups).map((key) => {
    const { series, columns } = groups[key];
    const names = Object.keys(columns);
    const rows = [`${names.join(', ')}:`];
    for (let i = 0; i < columns[names[0]].length; i += 1) {
      const over = series.start && (series.start + (i + 1) * series.stepSec) * 1000 <= Date.now();
      if (!over) rows.push(`${pointName(series, i)}: ${names.map((name) => (columns[name][i] === null || columns[name][i] === undefined ? '?' : columns[name][i])).join(', ')}`);
    }
    return rows.join('\n');
  });
}

function describe(instance) {
  const properties = instance.properties || {};
  const single = Object.keys(properties).filter((name) => !/_code$/.test(name))
    .map((name) => [name, reading(properties[name] || {})]).filter((pair) => pair[1] !== '')
    .map((pair) => pair.join(': '));
  return [`[${instance.instanceId}] ${single.join('; ')}`].concat(tables(properties)).join('\n');
}

function describeAll(instances) {
  if (!instances.length) return 'There is nothing in it now. Another source may have it.';
  const lines = [];
  let length = 0;
  instances.map(describe).every((line) => {
    length += line.length;
    if (length <= MAX_TEXT || !lines.length) lines.push(line.slice(0, MAX_TEXT));
    return length <= MAX_TEXT;
  });
  if (lines.length < instances.length || instances.length === MAX_INSTANCES) {
    lines.push(`This is not all of it, only the first ${lines.length}.`);
  }
  return lines.join('\n');
}

const serves = (plugin, category, item) => (plugin.sources || [])
  .find((source) => source.category === category && source.items.indexOf(item) >= 0);

// The plugin that has `source`, a "category/item"; undefined when there is none.
function provider(source) {
  const [category, item] = source.split('/');
  return installed().find((plugin) => serves(plugin, category, item));
}

// Resolves with the instances of `source` as they are now. Without `plugin` the one the user
// prefers answers. There is no single read, so this subscribes until the first data.
function read(source, plugin, properties, ctx) {
  const [category, item] = source.split('/');
  const answering = plugin || provider(source);
  if (!answering) return Promise.reject(new Error('The plugin is no longer installed.'));
  let subscription = null;
  let refused = false;
  const stop = () => { if (subscription) subscription.unsubscribe(); };
  const needed = permissionNames(serves(answering, category, item));
  return permissionState(needed).then((state) => {
    if (state === 'denied') throw notAllowed(answering);
    const asking = state === 'prompt';
    if (asking) ctx.status(TEXTS[ctx.lang].allow, answering.name, 0);
    return http.bounded(ctx.signal, asking ? ALLOW_MS : READ_MS, (resolve, reject) => {
      subscription = Pebble.subscribeToSource({
        category: category,
        item: item,
        plugin: plugin ? plugin.uuid : undefined,
        properties: properties,
        limit: MAX_INSTANCES,
        onData: resolve,
        onError: (error) => {
          refused = error.code === 'PERMISSION_DENIED';
          if (!refused) reject(new Error(`${error.code}: ${error.message || ''}`));
          // While the user still has to answer, it goes on by itself once they allow it.
          else permissionState(needed).then((now) => { if (!asking || now === 'denied') reject(notAllowed(answering)); });
        }
      });
    });
  }).then((envelope) => {
    stop();
    return envelope.instances || [];
  }, (error) => {
    stop();
    if (error.kind === 6) throw refused ? notAllowed(answering) : new Error(`${answering.name} did not answer in time.`);
    throw error;
  });
}

function readTool(plugins) {
  const found = [];
  plugins.forEach((plugin) => (plugin.sources || []).forEach((source) => {
    const names = Object.keys(source.properties || {})
      .filter((name) => source.properties[name].some((shape) => !/(^|\.)(icon|image)$/.test(shape)));
    source.items.map((item) => `${source.category}/${item}`).filter((name) => names.length && !NOT_READ.test(name))
      .forEach((name) => found.push({ name: name, plugin: plugin, properties: names }));
  }));
  if (!found.length) return [];
  const sources = {};
  found.forEach((entry) => {
    const shared = found.filter((other) => other.name === entry.name).length > 1;
    sources[shared ? `${entry.name} of ${entry.plugin.name}` : entry.name] = entry;
  });
  const names = Object.keys(sources);
  return [{
    name: 'read_source',
    description: `Look at what the apps on the phone know right now. The sources and what each tells:\n${
      names.map((name) => `- ${name} (${sources[name].plugin.name}): ${sources[name].properties.join(', ')}`).join('\n')}`.slice(0, MAX_DESCRIPTION),
    schema: {
      type: 'object',
      properties: { source: { type: 'string', enum: names } },
      required: ['source'],
      additionalProperties: false
    },
    run: (args, ctx) => {
      const source = Object.prototype.hasOwnProperty.call(sources, args.source) && sources[args.source];
      if (!source) throw new Error('source must be one of the listed ones.');
      const [category, item] = source.name.split('/');
      ctx.status(source.plugin.name, item.replace(/_/g, ' '), ICONS[category] || 0);
      return read(source.name, source.plugin, undefined, ctx).then((instances) => ({ content: describeAll(instances) }));
    }
  }];
}

// ---- acting

// What every provider takes. Anthropic refuses the whole question over an anyOf, oneOf or allOf at
// the top of one tool's schema; the plugin checks its arguments itself anyway.
function simplify(schema) {
  const variants = (schema.anyOf || schema.oneOf || []).filter((variant) => variant.type && variant.type !== 'null');
  const from = Object.assign({}, variants[0], schema);
  const out = {};
  ['type', 'description', 'enum', 'minimum', 'maximum'].forEach((name) => {
    if (from[name] !== undefined) out[name] = from[name];
  });
  if (Array.isArray(out.type)) out.type = out.type.find((type) => type !== 'null');
  if (!out.type && out.enum) out.type = typeof out.enum[0];
  if (from.items) out.items = simplify(from.items);
  if (from.properties) {
    out.properties = {};
    Object.keys(from.properties).forEach((name) => { out.properties[name] = simplify(from.properties[name]); });
    out.required = (from.required || []).filter((name) => out.properties[name]);
  }
  return out;
}

const wordsOf = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').trim().toLowerCase();

// The question for the watch, or '' when the action may just run.
function riskOf(action, lang) {
  const words = wordsOf(action.name);
  const verb = words.split(' ').find((word) => Object.prototype.hasOwnProperty.call(RISKY, word));
  if (!verb && !action.requiresConfirmation) return '';
  return `${verb && lang === 'cs' ? RISKY[verb] : words.charAt(0).toUpperCase() + words.slice(1)}?`;
}

const showValue = (value) => (typeof value === 'object' ? JSON.stringify(value) : String(value));

function announce(plugin, args, ctx) {
  ctx.status(plugin.name, Object.keys(args).map((name) => args[name]).filter((value) => typeof value === 'string').join(', '), ICONS[((plugin.sources || [])[0] || {}).category] || 0);
}

function invoke(plugin, action, args, ctx) {
  const needed = permissionNames(action);
  const until = Date.now() + ALLOW_MS;
  const attempt = () => http.bounded(ctx.signal, RUN_MS + 15000, (resolve, reject) => {
    // Before the result, because the question can run out of time while the app is at it.
    ctx.acting();
    // The wait for the user's permission, up to 10 s, comes on top of this time.
    Pebble.invokeAction({ plugin: plugin.uuid, action: action.name, args: args, timeoutMs: RUN_MS }).then(resolve, reject);
  }).then((result) => {
    if (result.ok || result.code !== 'PERMISSION_DENIED') return result;
    // Refused before anything ran, so it can be tried again while the user looks for the phone.
    // The second permission is only for plugins that can send data off the phone, and the Pebble app
    // calls it denied for its own, so it counts only when the first is not what is missing.
    return permissionState(needed).then((state) => (state === 'granted' ? permissionState([`${plugin.uuid}:InvokeAction`]) : state)).then((state) => {
      if (state !== 'prompt' || Date.now() > until) throw notAllowed(plugin);
      ctx.status(TEXTS[ctx.lang].allow, plugin.name, 0);
      return http.bounded(ctx.signal, RUN_MS, (resolve) => { setTimeout(resolve, 1000); }).then(attempt);
    });
  });
  return permissionState(needed).then((state) => {
    if (state === 'denied') throw notAllowed(plugin);
    if (state === 'prompt') ctx.status(TEXTS[ctx.lang].allow, plugin.name, 0);
    else announce(plugin, args, ctx);
    return attempt();
  }).then((result) => {
    if (result.ok) return { content: String(result.text || 'Done.').slice(0, MAX_TEXT) };
    if (result.code !== 'TIMEOUT') return { content: `${result.code}: ${result.message || 'It did not work.'}`, isError: true };
    throw http.failure(6);
  }).catch((error) => {
    if (error.kind !== 6) throw error;
    throw new Error(`${plugin.name} did not answer in time. It may have happened all the same: do not try again, tell the user to check.`);
  });
}

function act(plugin, action, args, ctx) {
  const question = riskOf(action, ctx.lang);
  const opening = gates.opening(wordsOf(action.name), args);
  if (question || !opening || !serves(plugin, 'home', opening.item)) return actOnceSure(question, plugin, action, args, ctx);
  let isAll = false;
  announce(plugin, args, ctx);
  return read(`home/${opening.item}`, plugin, undefined, ctx).then((instances) => {
    isAll = instances.length > 0 && instances.length < MAX_INSTANCES;
    return instances;
  }).catch((error) => {
    if (ctx.signal.reason) throw error;
    return [];
  }).then((instances) => {
    const names = gates.reached(instances, isAll, args);
    return actOnceSure(names.length ? opening[ctx.lang] : '', plugin, action, args, ctx, names.join(', '));
  });
}

function actOnceSure(question, plugin, action, args, ctx, about) {
  if (!question) return invoke(plugin, action, args, ctx);
  // The arguments as they will be sent, not the model's word for them. The app and the short ones
  // come first, because the end of a long message may not fit on the watch.
  const what = about || Object.keys(args).map((name) => showValue(args[name]).replace(/\s+/g, ' '))
    .sort((one, other) => one.length - other.length).join(', ');
  return ctx.confirm(question, [plugin.name, what].filter(Boolean).join('\n')).then((answer) => {
    if (answer === true) return invoke(plugin, action, args, ctx);
    return {
      content: answer === false
        ? `Not done, nothing has changed: the user said no${about ? ` to ${about}` : ''} on the watch. Do not try it again.`
        : 'Not done: the watch asked the user to confirm it and got no answer.'
    };
  });
}

const slug = (text, length) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, length) || 'x';

// Tools as in tools.js for everything that is installed now.
function tools() {
  const plugins = installed().filter((plugin) => plugin.uuid !== LEFT_OUT);
  const list = readTool(plugins);
  plugins.forEach((plugin) => (plugin.actions || []).forEach((action) => {
    let name = `${slug(plugin.name, 22)}__${slug(action.name, 36)}`;
    if (list.some((tool) => tool.name === name)) name += `_${list.length}`;
    list.push({
      name: name,
      description: `${plugin.name}: ${action.description || wordsOf(action.name)}`.slice(0, MAX_DESCRIPTION),
      schema: Object.assign({ properties: {}, required: [] }, simplify(action.parameters || {}), { type: 'object', additionalProperties: false }),
      run: (args, ctx) => act(plugin, action, args, ctx)
    });
  }));
  if (list.length > MAX_TOOLS) console.log(`${list.length - MAX_TOOLS} plugin tools left out`);
  return list.slice(0, MAX_TOOLS);
}

const names = () => installed().filter((plugin) => plugin.uuid !== LEFT_OUT).map((plugin) => plugin.name);

module.exports = { installed, names, provider, read, describe, tools };
