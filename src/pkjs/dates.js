// Dates as the model gets them and as the watch shows them, all in the phone's time zone.
const DAY_MS = 24 * 3600 * 1000;

const TEXTS = {
  en: { tomorrow: 'tomorrow', days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] },
  cs: { tomorrow: 'zítra', days: ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'] }
};

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const pad = (number) => (number < 10 ? `0${number}` : String(number));

const localDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const localTime = (date) => `${localDay(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

// "19:30", or "7:30 PM" for a watch with a 12-hour clock.
const clockTime = (date, hours12) => {
  const hours = date.getHours();
  return hours12 ? `${hours % 12 || 12}:${pad(date.getMinutes())} ${hours < 12 ? 'AM' : 'PM'}` : `${hours}:${pad(date.getMinutes())}`;
};

const weekday = (date, lang) => TEXTS[lang].days[date.getDay()];

// "st" or "Wed".
const shortDay = (date, lang) => weekday(date, lang).slice(0, lang === 'cs' ? 2 : 3);

// Empty for today.
function dayName(date, lang) {
  const now = new Date();
  const midnight = (day) => new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const days = Math.round((midnight(date) - midnight(now)) / DAY_MS);
  if (days === 0) return '';
  if (days === 1) return TEXTS[lang].tomorrow;
  if (days > 1 && days < 7) return weekday(date, lang);
  return lang === 'cs' ? `${date.getDate()}. ${date.getMonth() + 1}.` : localDay(date);
}

// The day in a tool's `day` argument, at noon; null when it was left out.
function parseDay(text, name) {
  if (text === undefined || text === null || text === '') return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text);
  const date = match && new Date(Number(match[1]), match[2] - 1, Number(match[3]), 12);
  if (!date || localDay(date) !== text) throw new Error(`${name || 'day'} must be a date like 2026-01-31.`);
  return date;
}

module.exports = { capital, pad, localDay, localTime, clockTime, weekday, shortDay, dayName, parseDay };
