// The watch has no room for sources, and nothing to open them with.

// ChatGPT's marks: private characters around the ids of search results. Other models write them as well.
const unmarked = (text) => text.replace(/[^\S\n]*\ue200(?:file)?cite(?:[^\ue200\ue201]*\ue201|(?:\ue202[\w-]*)*)/g, '');

// A bracket with nothing but links, 【1†source】, [[1]](address), [1](address) and [1]. Other links leave their text.
const uncited = (text) => text
  .replace(/\s*\((?:\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)[\s,;]*)+\)/g, '')
  .replace(/\s*【[^】]*】/g, '')
  .replace(/\s*\[(?:\[\d+\]|\d{1,2})\]\((?:[^()]|\([^()]*\))*\)/g, '')
  .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
  .replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '');

module.exports = { unmarked, uncited };
