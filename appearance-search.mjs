export const appearanceKey = (name) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const commonAliases = new Map([
  ["金发·璨月蝶心", ["狐狸金", "金狐", "狐金发"]],
  ["千秋岁·皎灵素媚", ["狐狸披风", "狐狸毛披风"]],
  ["金风玉露·晴云紫氛", ["小蝴蝶披风"]],
  ["万态皆寐·栩栩蝶翼", ["大蝴蝶披风"]],
  ["万态皆寐·鎏金火凰", ["红凤凰披风"]],
  ["大千高华·云汉月痕", ["蓝月亮披风"]],
  ["云旌望捷礼盒", ["策二盒", "策二", "策2", "云旌盒"]],
]);
const numerals = "零一二三四五六七八九";
const schoolNames = new Map([
  ["策", "天策"], ["叽", "藏剑"], ["苍", "苍云"], ["唐", "唐门"], ["毒", "五毒"], ["咩", "纯阳"],
  ["喵", "明教"], ["秃", "少林"], ["花", "万花"], ["丐", "丐帮"],
]);

function generationNumber(numeral) {
  const [ten, single] = numeral.split("十");
  return /^\d+$/.test(numeral) ? Number(numeral)
    : single === undefined ? numerals.indexOf(ten) : (ten ? numerals.indexOf(ten) : 1) * 10 + (single ? numerals.indexOf(single) : 0);
}

function generationAliases(alias) {
  const match = alias.match(/^(?:第)?([一二三四五六七八九十\d]+)代?([红金白黑紫粉银])(?:发)?$/);
  if (!match) return [];
  const [, numeral, color] = match;
  const number = generationNumber(numeral);
  if (number < 1 || number > 99) return [];
  return [`${number}${color}`, `${number}代${color}`, `${number}代${color}发`, `${numeral}代${color}`, `第${numeral}代${color}发`];
}

function boxAliases(alias) {
  if (!alias.endsWith("盒")) return [];
  const short = alias.replace(/礼盒$/, "盒");
  const names = [short, short + "子"];
  const schoolBox = short.match(/^(?:([一二三四五六七八九1-9])代)?(\p{Script=Han})(?:([一二三四五六七八九1-9])代?)?盒$/u);
  if (!schoolBox) return names;
  const [, prefix, nickname, suffix] = schoolBox;
  const school = schoolNames.get(nickname);
  if (!school || (prefix && suffix)) return names;
  const generation = prefix ?? suffix;
  if (!generation) return [...names, school + "盒", school + "盒子"];
  const number = generationNumber(generation);
  for (const sect of [nickname, school]) {
    for (const digit of [String(number), numerals[number]]) {
      for (const base of [sect + digit, sect + digit + "代", digit + "代" + sect]) {
        names.push(base + "盒", base + "盒子");
      }
    }
  }
  return names;
}

export function appearanceTerms(name, aliases = []) {
  const nickname = commonAliases.get(name) ?? [];
  const full = [name, ...aliases.filter((alias) => typeof alias === "string"), ...nickname].map(appearanceKey);
  const short = name.match(/^(?:[金红白黑紫粉银蓝青灰棕]发|发型|披风|礼盒)[·・\s]+(.+)$/)?.[1];
  const derived = [...full.flatMap((term) => [...generationAliases(term), ...boxAliases(term)]), short && appearanceKey(short)].filter(Boolean);
  return Array.from(new Set([...full, ...derived].filter(Boolean)));
}

export function editDistance(a, b) {
  let older;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], older[j - 2] + 1);
      }
    }
    older = previous;
    previous = current;
  }
  return previous[b.length];
}

function scoreTerm(query, term, characters) {
  if (term === query) return 0;
  const longer = Math.max(query.length, term.length);
  const shorter = Math.min(query.length, term.length);
  const gap = longer - shorter;
  if (term.includes(query) || (shorter > 1 && query.includes(term))) {
    return 10 + gap / longer * 10 + (term.startsWith(query) ? 0 : 1);
  }
  if (shorter < 2 || !Array.from(term).some((letter) => characters.has(letter))) return Infinity;
  const limit = longer <= 3 ? 1 : longer <= 7 ? 2 : 3;
  if (gap > limit + 2) return Infinity;
  const distance = editDistance(query, term);
  const relative = distance / longer;
  if (distance <= limit && relative <= 0.5) return 23 + relative * 18 + gap;
  return relative <= 0.7 ? 60 + relative * 25 + gap : Infinity;
}

function fallbackScore(query, term, characters) {
  const overlap = Array.from(new Set(term)).filter((letter) => characters.has(letter)).length;
  const longer = Math.max(query.length, term.length);
  const distance = overlap ? editDistance(query, term) : longer;
  return 110 + distance / longer * 24 + Math.abs(query.length - term.length) * 0.6 - Math.min(overlap, 8);
}

export const appearanceCandidateLimit = 48;
export const appearanceChoicePageSize = 10;

function familyScore(query, name) {
  const [head, ...rest] = name.split(/[·・]/u);
  const family = appearanceKey(head);
  if (!rest.length || family.length < 3 || query.length < 3) return Infinity;
  if (query === family) return 8;
  if (Math.abs(family.length - query.length) <= 1 && editDistance(query, family) === 1) return 24;
  return Infinity;
}

function variantOrder(name) {
  const variant = name.split(/[·・]/u).at(-1)?.trim();
  const index = ["标准", "豪华", "衣", "白发", "黑发"].indexOf(variant);
  return index < 0 ? 5 : index;
}

export function rankAppearances(query, entries, upstream = []) {
  const key = appearanceKey(query);
  if (!key) return [];
  const characters = new Set(key);
  const ranked = new Map();
  for (const entry of [...entries, ...upstream]) {
    const terms = entry.terms ?? appearanceTerms(entry.name, [entry.label]);
    let score = Math.min(familyScore(key, entry.name), ...terms.map((term) => scoreTerm(key, term, characters)));
    if (!Number.isFinite(score) && entry.suggested) score = 95;
    if (!Number.isFinite(score)) continue;
    const previous = ranked.get(entry.name);
    if (!previous || score < previous.score || score === previous.score && previous.label === previous.name
      && entry.label && entry.label !== entry.name) {
      ranked.set(entry.name, { name: entry.name, label: entry.label, score });
    }
  }
  if (!ranked.size) {
    for (const entry of entries) {
      const terms = entry.terms ?? appearanceTerms(entry.name, [entry.label]);
      if (!terms.length) continue;
      const score = Math.min(...terms.map((term) => fallbackScore(key, term, characters)));
      const previous = ranked.get(entry.name);
      if (!previous || score < previous.score) ranked.set(entry.name, { name: entry.name, label: entry.label, score });
    }
  }
  return [...ranked.values()].sort((a, b) => a.score - b.score || variantOrder(a.name) - variantOrder(b.name)
    || a.name.localeCompare(b.name, "zh-CN")).slice(0, appearanceCandidateLimit);
}
