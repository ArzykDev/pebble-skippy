// Which garage doors and gates an action would open. Home Assistant opens them like blinds and says
// only "cover", so the name has to tell, and "open all blinds" reaches them too. Where the plugin
// could understand the arguments in more than one way, this asks: a needless question costs little.

// shortcut: only Czech and English names, use the kind of cover once the plugin tells it.
const GATE = /\b(garaz|garage|vrat(?!uv)|bran[aeiouyk]|gates?\b|zavor|vjezd|driveway)/;
// What else is switched on in a garage or by a gate.
const APPLIANCE = /svet|svit|lamp|light|zariv|zarov|bodov|zasuv|nabij|charg|wallbox|topen|heat|ventil|kompres|notif|upozorn/;
// An automation says only in its name that it unlocks or switches an alarm off.
const UNLOCKS = /\b(odem[ky]|unlock|disarm|(vypn|deaktiv)\w* alarm)/;
const KINDS = [
  ['cover', /^(cover|blind|shade|curtain|shutter)s?$/],
  ['switch', /^(switch(es)?|toggle|input boolean|(outlet|plug|socket)s?)$/],
  ['automation', /^(scene|script|automation)s?$/],
  ['other', /^(light|lamp|bulb|fan|speaker|media player|player|tv|television|thermostat|climate|heating|ac|lock|humidifier)s?$/]
];

// What opens things, with the question for the watch.
const OPENS = {
  'set on': { item: 'device', en: 'Open?', cs: 'Otevřít?' },
  'turn on': { item: 'device', en: 'Open?', cs: 'Otevřít?' },
  toggle: { item: 'device', en: 'Toggle?', cs: 'Přepnout?' },
  'run automation': { item: 'automation', en: 'Run?', cs: 'Spustit?' },
  'activate scene': { item: 'device', en: 'Run?', cs: 'Spustit?' }
};

const ascii = (text) => String(text === undefined || text === null ? '' : text).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const plain = (text) => ascii(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const lower = (text) => String(text || '').trim().toLowerCase();
// "Gate1" and "HlavníBrána" are two words each.
const isNamedGate = (text) => GATE.test(plain(ascii(text).replace(/([a-z])([A-Z0-9])/g, '$1 $2')));

const textOf = (instance, name) => (((instance.properties || {})[name] || {}).shortText || {}).text || '';
const idOf = (args) => String(args.instanceId || args.id || '').trim();
// '' for one that is not known, which may be anything.
const kindOf = (type) => (KINDS.find((kind) => kind[1].test(plain(type).replace(/^action devices types /, ''))) || [''])[0];
const differ = (one, other) => !!one && !!other && one !== other;

// The entry of OPENS when the action could open a gate, going by its arguments alone.
function opening(words, args) {
  if (!Object.prototype.hasOwnProperty.call(OPENS, words) || (words === 'set on' && args.on === false)) return undefined;
  const id = idOf(args);
  // These reach lights and the like at most.
  const isOther = /light/.test(args.item) || /^(home$|(light|fan|media_player|climate|humidifier)\.)/.test(id) || (!id && kindOf(args.type) === 'other');
  return isOther ? undefined : OPENS[words];
}

function isGate(instance) {
  const kind = kindOf(textOf(instance, 'type'));
  const name = `${textOf(instance, 'name')} ${instance.instanceId}`;
  if (kind !== 'other' && UNLOCKS.test(plain(name))) return true;
  if (kind === 'cover') return isNamedGate(`${name} ${textOf(instance, 'room')}`);
  return kind !== 'other' && isNamedGate(name) && !(kind === 'switch' && APPLIANCE.test(plain(name)));
}

function reaches(gate, args, rooms) {
  const id = idOf(args);
  const kind = kindOf(textOf(gate, 'type'));
  if (differ(kind, kindOf(args.type))) return false;
  // The id of a room means only its lights, unless there is a type.
  if (id && !args.type) return false;
  // Rooms go by name or by id, and an id need not be like the name.
  const room = plain(id || args.room);
  if (room && room !== plain(textOf(gate, 'room')) && rooms.indexOf(room) >= 0) return false;
  const name = plain(textOf(gate, 'name'));
  const wanted = id ? '' : plain(args.name);
  if (name.indexOf(wanted) >= 0 || wanted === plain(gate.instanceId)) return true;
  // "The gate switch" is any switch with gate in its name, and "all blinds" any cover.
  const words = wanted.replace(/^((the|all|my|every) )+/, '');
  const last = /(input boolean|\S+)$/.exec(words)[1];
  if (!kindOf(last)) return name.indexOf(words) >= 0;
  return !differ(kind, kindOf(last)) && name.indexOf(words.slice(0, -last.length).trim()) >= 0;
}

// The names of the gates. `isAll` says whether `instances` are all there are.
function reached(instances, isAll, args) {
  const id = idOf(args);
  const nameOf = (instance) => textOf(instance, 'name') || instance.instanceId;
  const gatesOf = (found) => found.filter(isGate).map(nameOf);
  // The plugins take an id first, and an exact name before one that only contains it.
  const known = instances.filter((instance) => (id ? instance.instanceId === id
    : !args.room && !args.type && lower(args.name) && lower(nameOf(instance)) === lower(args.name)));
  if (known.length) return gatesOf(known);
  const isDevice = /^[a-z_]+\.[a-z0-9_]+$/.test(id);
  const rooms = instances.map((instance) => plain(textOf(instance, 'room')));
  const names = isDevice ? [] : gatesOf(instances.filter((instance) => reaches(instance, args, rooms)));
  if (names.length || isAll) return names;
  const said = [args.name, id, args.room, args.type].filter(Boolean).join(', ');
  return isDevice && !/^cover\./.test(id) && !isNamedGate(id) ? [] : [said];
}

// For tools of MCP servers, which say nothing about what they reach: whether one that controls
// things is given a lock, a door, a gate or a cover, for more than closing it.
function guarded(words, args) {
  // That is how Home Assistant unlocks as well, and a lock can have any name.
  const domains = [].concat((args.data || args.arguments || args).domain || []);
  if (/\bhass turn off\b/.test(words) && (!domains.length || domains.indexOf('lock') >= 0)) return true;
  // A script of Home Assistant is a tool of its own, and only its name says what it does.
  if (UNLOCKS.test(words)) return true;
  if (!/\b(turn|toggle|open|otevr\w*|cover|position|activate|press|service|control|switch|run|trigger|scene|script|automation|assist)\b/.test(words)) return false;
  if (/\bclose\b/.test(words) && !/\bopen\b/.test(words)) return false;
  const given = JSON.stringify(args);
  const text = plain(given);
  // Each device on its own, so that a lamp in the same call does not speak for the gate.
  const isWayIn = (part) => (/\b(door|dver)/.test(plain(part)) || isNamedGate(part)) &&
    !APPLIANCE.test(/^[a-z_]+\.\w+$/.test(part) ? plain(part) : text);
  return UNLOCKS.test(text) || /\b(lock|zam[ek]|covers?\b)/.test(text) || given.split(/[",\s]+/).concat(`tool.${words.replace(/ /g, '_')}`).some(isWayIn);
}

module.exports = { opening, reached, guarded };
