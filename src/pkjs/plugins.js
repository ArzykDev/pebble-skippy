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
const MAX_DEPTH = 6;  // of a schema, because a definition can contain itself
const MAX_POINTERS = 4;  // from one definition to the next
// shortcut: plugins past this number of tools are left out; load tools by group if that ever shows.
const MAX_TOOLS = 100;
const DAY_S = 24 * 3600;

// The timers and alarms of Index. Skippy has its own, on the watch.
const LEFT_OUT = '00000000-0000-0000-0002-000000000001';
// Reading find_my_phone makes the phone ring. The first two have tools of their own, and the rest
// says nothing a person would ask for, only where they live.
const NOT_READ = /^(weather\/location|calendar\/event|phone\/find_my_phone|preferences\/(complications|weather_location)|.*\/configured)$/;

// Asked about on the watch even when the plugin does not call for it.
const RISKY = {
  unlock: 'Odemknout', disarm: 'Vypnout alarm', delete: 'Smazat', remove: 'Smazat', send: 'Odeslat',
  reply: 'Odpovědět', call: 'Zavolat', pay: 'Zaplatit', buy: 'Koupit', order: 'Objednat',
  cancel: 'Zrušit', clear: 'Smazat', submit: 'Odeslat', post: 'Odeslat', forward: 'Přeposlat',
  erase: 'Smazat', uninstall: 'Odinstalovat', restore: 'Obnovit',
  purchase: 'Koupit', payment: 'Zaplatit', checkout: 'Zaplatit', transfer: 'Převést', transfers: 'Převést', refund: 'Vrátit peníze',
  trash: 'Smazat', drop: 'Smazat', destroy: 'Smazat', wipe: 'Smazat', reset: 'Resetovat', share: 'Sdílet', publish: 'Zveřejnit',
  invite: 'Pozvat', sell: 'Prodat', withdraw: 'Vybrat peníze', swap: 'Vyměnit'
};

const ICONS = { reminders: 3, calendar: 5, weather: 6, home: 7 };

const TEXTS = {
  en: { allow: 'Allow it on your phone' },
  cs: { allow: 'Povol to v telefonu' }
};

// Leaves no half of an emoji at the end, because Anthropic refuses the whole question over one.
const cut = (text, length) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');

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
    if (length <= MAX_TEXT || !lines.length) lines.push(cut(line, MAX_TEXT));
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
    if (asking) ctx.status(TEXTS[ctx.lang].allow, answering.name, 0, true);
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
    description: cut(`Look at what the apps on the phone know right now. The sources and what each tells:\n${
      names.map((name) => `- ${name} (${sources[name].plugin.name}): ${sources[name].properties.join(', ')}`).join('\n')}`, MAX_DESCRIPTION),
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

// Gemini refuses the whole question over an object that does not say what is in it, so such an object
// goes as text, and `unpack` turns it back.
const AS_TEXT = 'A JSON object, as text.';
const isAsText = (schema) => (schema.description || '').slice(-AS_TEXT.length) === AS_TEXT;
const addText = (out, text) => { out.description = [out.description, text].filter(Boolean).join(' '); };

// What every provider takes. Anthropic refuses the whole question over an anyOf, oneOf or allOf at
// the top of one tool's schema, or over a property with an unusual name, and Gemini over an enum that
// is not of words or an array without items; the plugin or the server checks its arguments itself
// anyway. `root` has what a $ref points to, and `above` the ones this is in.
function simplify(schema, root, level, above) {
  const depth = level || 0;
  if (!schema || typeof schema !== 'object' || depth > MAX_DEPTH) return {};
  const whole = root || schema;
  // Together with what it points to and the parts of its allOf, which can go on in the same way.
  const resolved = (part, left) => {
    const ref = String((part && part.$ref) || '');
    const target = ref.charAt(0) === '#' && ref.split('/').slice(1).reduce((at, key) => at && at[key], whole);
    const more = left ? [target].concat((part && part.allOf) || []).filter(Boolean) : [];
    const parts = more.map((one) => resolved(one, left - 1)).concat(part);
    const joined = Object.assign({}, ...parts);
    if (more.length && joined.properties) {
      joined.properties = Object.assign({}, ...parts.map((one) => one.properties));
      joined.required = [].concat(...parts.map((one) => one.required || []));
    }
    return joined;
  };
  const base = resolved(schema, MAX_POINTERS);
  // The alternatives, also those of an alternative. One can contain itself.
  const flat = (part, left) => {
    const one = resolved(part, MAX_POINTERS);
    const own = left && (one.anyOf || one.oneOf);
    return own ? [].concat(...own.map((other) => flat(other, left - 1))) : [one];
  };
  const variants = [].concat(...(base.anyOf || base.oneOf || []).map((part) => flat(part, 3)))
    .filter((variant) => (variant.type && variant.type !== 'null') || variant.enum || variant.const !== undefined);
  const from = depth && variants.length > 1 ? base : Object.assign({}, variants[0], base);
  // One that contains itself is shown in itself once, because each level can be many times larger.
  const outer = above || [];
  if (from.$ref && outer.indexOf(from.$ref) !== outer.lastIndexOf(from.$ref)) return {};
  const inner = (part) => simplify(part, whole, depth + 1, outer.concat(from.$ref || []));
  const out = {};
  ['type', 'description', 'minimum', 'maximum'].forEach((name) => {
    if (from[name] !== undefined) out[name] = from[name];
  });
  if (Array.isArray(out.type)) out.type = out.type.find((type) => type !== 'null');
  const values = (from.const === undefined ? [].concat(from.enum || []) : [from.const]).filter((value) => value !== null && value !== '');
  if (values.length) {
    if (!out.type) out.type = typeof values[0];
    if (values.every((value) => typeof value === 'string')) out.enum = values;
    else addText(out, `One of: ${values.join(', ')}.`);
  }
  if (from === base && variants.length) out.anyOf = variants.map(inner);
  if (from.items || out.type === 'array') out.items = inner(from.items);
  if (from.properties) {
    out.type = 'object';
    out.properties = {};
    Object.keys(from.properties).filter((name) => /^[\w.-]{1,64}$/.test(name))
      .forEach((name) => { out.properties[name] = inner(from.properties[name]); });
    const required = [].concat(from.required || []).filter((name, i, all) => from.properties[name] && all.indexOf(name) === i);
    out.required = required.filter((name) => out.properties[name]);
    // The model may send one that is not listed, and the server then takes it.
    if (out.required.length < required.length) addText(out, `Also required: ${required.filter((name) => !out.properties[name]).join(', ')}.`);
  }
  if (depth && out.type === 'object' && !Object.keys(out.properties || {}).length) {
    if (out.anyOf) {
      delete out.type;
      return out;
    }
    const text = { type: 'string', description: out.description };
    addText(text, AS_TEXT);
    return text;
  }
  return out;
}

const withAlternatives = (schema) => (schema ? [schema].concat(...(schema.anyOf || []).map(withAlternatives)) : []);

// The arguments as the plugin or the server wants them. `schemas` is one, or all that `value` may follow.
function unpack(schemas, value) {
  if (!value) return value;
  const all = [].concat(...[].concat(schemas).map(withAlternatives));
  if (Array.isArray(value)) return value.map((one) => unpack(all.map((schema) => schema.items), one));
  if (typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((name) => { out[name] = unpack(all.map((schema) => (schema.properties || {})[name]), value[name]); });
    return out;
  }
  if (typeof value !== 'string' || !all.some(isAsText)) return value;
  try {
    const parsed = JSON.parse(value);
    // "2026" and "true" were meant as the text they are.
    return parsed && typeof parsed === 'object' ? parsed : value;
  } catch (error) {
    return value;
  }
}

// The parameters of a tool, from the schema of an action or of a server's tool.
const parameters = (schema) => Object.assign({ properties: {}, required: [] }, simplify(schema), { type: 'object', additionalProperties: false });

const wordsOf = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').trim().toLowerCase();

// "Order" and the like can also be only what an action is about: update_order_note, call_service.
const isVerb = (word, index, words) => !/^(order|call|post|forward|purchase|payment|checkout|transfers?|refund|trash|drop|share|invite|sell|swap)$/.test(word) ||
  (!words.slice(0, index).some((one) => /^(get|list|find|fetch|search|show|read|view|track|check|sort|update|change|select|set|toggle)$/.test(one)) &&
    !/^(call (service|event|tool|api|assist|read|write|delete)|(order|purchase|payment|checkout|transfer|refund) (note|history|status|detail)|share price)s?$/.test(`${word} ${words[index + 1]}`));

// The question for the watch, or '' when the action may just run.
function riskOf(action, lang) {
  const words = wordsOf(action.name);
  const verb = words.split(' ').find((word, index, all) => Object.prototype.hasOwnProperty.call(RISKY, word) && isVerb(word, index, all));
  if (!verb && !action.requiresConfirmation) return '';
  return `${verb && lang === 'cs' ? RISKY[verb] : words.charAt(0).toUpperCase() + words.slice(1)}?`;
}

const WHO_AND_HOW_MUCH = /\b(to|cc|bcc|recipients?|chat|contact|email|phone|address|account|iban|amount|price)\b/;

// The arguments as they will be sent, not the model's word for them. Who gets it and how much come
// first, however deep they are, then the short ones, because the end of a long message may not fit on
// the watch. A long text is none of the first, whatever its name.
function showArgs(args) {
  const isSide = (words) => /^(from|to)\b/.test(words);
  const partsOf = (value, name, rank) => {
    if (!value || typeof value !== 'object') {
      const text = (isSide(name) ? `${name}: ` : '') + String(value).replace(/\s+/g, ' ');
      return [{ rank: rank || (text.length > 50 ? 1 : 0), text: text }];
    }
    return [].concat(...Object.keys(value).map((key) => {
      const words = wordsOf(key);
      return partsOf(value[key], (rank < 2 || isSide(name)) && !isSide(words) ? name : words,
        WHO_AND_HOW_MUCH.test(words) ? 0 : Array.isArray(value) || isSide(name) ? rank : Math.max(rank, 1));
    }));
  };
  // Only whole arguments change places, so that of two payments each amount stays with its account.
  return [].concat(...Object.keys(args).map((key) => {
    const parts = partsOf({ [key]: args[key] }, '', 2);
    const size = parts.reduce((sum, one) => sum + one.text.length, 0);
    return parts.map((one) => Object.assign(one, { size: size }));
  })).sort((one, other) => one.rank - other.rank || (one.rank && one.size - other.size)).map((one) => one.text).join(', ');
}

// Runs `go` when the user agrees to it on the watch, or right away without a question. `lines` say
// what it is about, and `what` names it for the model when the user says no.
function onceSure(question, lines, ctx, go, what) {
  if (!question) return go();
  return ctx.confirm(question, lines.filter(Boolean).join('\n')).then((answer) => {
    if (answer === true) return go();
    return {
      content: answer === false
        ? `Not done, nothing has changed: the user said no${what ? ` to ${what}` : ''} on the watch. Do not try it again.`
        : 'Not done: the watch asked the user to confirm it and got no answer.'
    };
  });
}

const textsIn = (args) => Object.keys(args).map((name) => args[name]).filter((value) => typeof value === 'string').join(', ');

function announce(plugin, args, ctx) {
  ctx.status(plugin.name, textsIn(args), ICONS[((plugin.sources || [])[0] || {}).category] || 0);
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
      ctx.status(TEXTS[ctx.lang].allow, plugin.name, 0, true);
      return http.bounded(ctx.signal, RUN_MS, (resolve) => { setTimeout(resolve, 1000); }).then(attempt);
    });
  });
  return permissionState(needed).then((state) => {
    if (state === 'denied') throw notAllowed(plugin);
    if (state === 'prompt') ctx.status(TEXTS[ctx.lang].allow, plugin.name, 0, true);
    else announce(plugin, args, ctx);
    return attempt();
  }).then((result) => {
    if (result.ok) return { content: cut(String(result.text || 'Done.'), MAX_TEXT) };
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
  return onceSure(question, [plugin.name, about || showArgs(args)], ctx, () => invoke(plugin, action, args, ctx), about);
}

const slug = (text, length) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, length) || 'x';

// A name no tool in `taken` has.
function toolName(app, action, taken) {
  const name = `${slug(app, 22)}__${slug(action, 36)}`;
  return taken.some((tool) => tool.name === name) ? `${name}_${taken.length}` : name;
}

// Tools as in tools.js for everything that is installed now.
function tools() {
  const plugins = installed().filter((plugin) => plugin.uuid !== LEFT_OUT);
  const list = readTool(plugins);
  plugins.forEach((plugin) => (plugin.actions || []).forEach((action) => {
    list.push({
      name: toolName(plugin.name, action.name, list),
      description: cut(`${plugin.name}: ${action.description || wordsOf(action.name)}`, MAX_DESCRIPTION),
      schema: parameters(action.parameters || {}),
      run: (args, ctx) => act(plugin, action, args, ctx)
    });
  }));
  if (list.length > MAX_TOOLS) console.log(`${list.length - MAX_TOOLS} plugin tools left out`);
  return list.slice(0, MAX_TOOLS);
}

const names = () => installed().filter((plugin) => plugin.uuid !== LEFT_OUT).map((plugin) => plugin.name);

module.exports = {
  installed, names, provider, read, describe, tools,
  MAX_TEXT, MAX_DESCRIPTION, cut, wordsOf, parameters, unpack, riskOf, showArgs, onceSure, textsIn, toolName
};
