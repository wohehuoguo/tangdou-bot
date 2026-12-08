import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalServer } from "./features.mjs";
import { QueryError, auctionHourlyQuotes, auctionPageSize, cachedHistory, compactCoin, dateLabel, fetchBytes, fetchJson, getItems } from "./game.mjs";
import { chatState } from "./state.mjs";

const box = "https://node.jx3box.com";
const recipeRepo = "HornCopper/Inkar-Suki";
const recipeDir = "src/assets/source/jx3/tabs/recipe/";
const recipeRefs = `https://github.com/${recipeRepo}.git/info/refs?service=git-upload-pack`;
const craftTypes = new Map([
  ["cooking", "烹饪"], ["medicine", "制药"], ["founding", "铸造"], ["tailoring", "缝纫"], ["furniture", "梓匠"],
]);
const craftAliases = new Map([...Array.from(craftTypes, ([type, name]) => [name, type]), ["医术", "medicine"], ["锻造", "founding"]]);
const consumableTypes = new Map([["cooking", "小吃"], ["medicine", "小药"]]);
const effectGroups = ["基础属性", "会心", "破防", "加速", "攻击", "治疗", "仇恨", "其他增益"];
const minute = 60_000;
const day = 24 * 60 * minute;
const catalogRefreshAge = 6 * 60 * minute;
const catalogMaxAge = day;
const defaultCatalogFile = fileURLToPath(new URL("./.runtime/craft-catalog.json", import.meta.url));
const maxQuoteAge = 2 * day;
const probabilityScale = 1_048_576;
const sources = {
  cost: "魔盒 · 正式服配方、商店金币价及交易行小时采样",
  rank: "魔盒 · 当季配方 · 近 48 小时行情 · 税前估算",
  enchant: "魔盒 · 正式服技艺配方、附魔词条及交易行小时采样",
};
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const itemsKey = (type, id) => Number(type) > 0 && Number(id) > 0 ? `${type}_${id}` : "";
const normalName = (s) => s.normalize("NFKC").replace(/\s+/gu, "");
export const craftCommands = ["成本", "成本排行", "交易行附魔"];

let catalogFile;
let catalogLoaded;
let savedCatalog;
let catalogRefresh;
let catalogRetryAt = 0;

function endpoint(path, params = {}) {
  const url = new URL(path, box);
  url.search = new URLSearchParams({ client: "std", ...params });
  return url;
}

async function inBatches(values, size, run) {
  const results = [];
  for (let index = 0; index < values.length; index += 4 * size) {
    const group = Array.from({ length: Math.min(4, Math.ceil((values.length - index) / size)) }, (_, i) =>
      run(values.slice(index + i * size, index + (i + 1) * size)));
    results.push(...await Promise.all(group));
  }
  return results;
}

function recipeIndex(type) {
  return cachedHistory("craft-index:" + type, 6 * 60 * minute, async () => {
    const rows = await fetchJson(endpoint("/manufactures", { type, mode: "simple" }));
    if (!Array.isArray(rows)) throw new Error("invalid craft index");
    return rows.flatMap((row) => {
      const product = itemsKey(row.CreateItemType1, row.CreateItemIndex1);
      return product && Number(row.ID) > 0 && typeof row.Name === "string"
        ? [{ type, id: Number(row.ID), name: row.Name, product, icon: row.IconID, quality: row.Quality, level: row.nLevel }] : [];
    });
  });
}

function recipeRevision() {
  return cachedHistory("craft-recipe-revision", 5 * minute, async () => {
    const bytes = await fetchBytes(recipeRefs, { accept: "application/x-git-upload-pack-advertisement" });
    const revision = new TextDecoder().decode(bytes).match(/([0-9a-f]{40}) refs\/heads\/main(?:\n|\0)/u)?.[1];
    if (!revision) throw new Error("recipe mirror revision unavailable");
    return revision;
  });
}

async function readRecipeTable(name, revision) {
  const file = name + ".tab";
  const data = await fetchBytes(`https://raw.githubusercontent.com/${recipeRepo}/${revision}/${recipeDir}${file}`,
    { timeout: 3500, retryTimeout: 4500 })
    .catch(async (error) => {
      if (error.status && ![502, 503, 504].includes(error.status)) throw error;
      return fetchBytes(`https://cdn.jsdelivr.net/gh/${recipeRepo}@${revision}/${recipeDir}${file}`);
    });
  const [header, ...lines] = new TextDecoder("gb18030").decode(data).split(/\r?\n/u);
  const columns = header.replace(/^\uFEFF/u, "").split("\t");
  if (columns[0] !== "ID" || !columns.includes("Name")) throw new Error("invalid recipe table");
  const rows = new Map();
  for (const line of lines) {
    if (!/^\d+\t/u.test(line)) continue;
    const fields = line.split("\t");
    const row = Object.fromEntries(columns.map((column, index) => [column, fields[index]]));
    rows.set(Number(row.ID), row);
  }
  if (!rows.size) throw new Error("empty recipe table");
  return rows;
}

function normalizeRecipe(index, row, season = row.nDlc) {
  const materials = new Map();
  const outputs = new Map();
  for (let slot = 1; slot <= 8; slot++) {
    const material = itemsKey(row["RequireItemType" + slot], row["RequireItemIndex" + slot]);
    const count = Number(row["RequireItemCount" + slot]);
    if (material && count > 0) materials.set(material, (materials.get(material) ?? 0) + count);
    const output = itemsKey(row["CreateItemType" + slot], row["CreateItemIndex" + slot]);
    const min = Number(row["CreateItemMin" + slot]);
    const max = Number(row["CreateItemMax" + slot]) || min;
    const probability = Number(row["CreateItemProbability" + slot] ?? probabilityScale) / probabilityScale;
    if (!output || !(min > 0) || !(probability > 0 && probability <= 1)) continue;
    const previous = outputs.get(output);
    outputs.set(output, { min: previous ? Math.min(previous.min, min) : min, max: previous ? Math.max(previous.max, max) : max,
      expected: ((min + max) / 2) * probability + (previous?.expected ?? 0) });
  }
  return { ...index, energy: Number(row.CostVigor) || 0, stamina: Number(row.CostStamina) || 0,
    experience: Number(row.Exp) || 0, season: Number(season) || 0, category: Number(row.Belong),
    bindsWithMaterial: Number(row.BindResultWithMaterial) === 1, materials, outputs };
}

async function completeCatalog(type, revision) {
  const table = type[0].toUpperCase() + type.slice(1);
  const [index, recipes, displayed] = await Promise.all([
    recipeIndex(type), readRecipeTable(table, revision), readRecipeTable(table + "Display", revision),
  ]);
  const entries = index.flatMap((item) => {
    const row = recipes.get(item.id);
    const display = displayed.get(item.id);
    if (!row || !display || display.bHide === "1" || itemsKey(row.CreateItemType1, row.CreateItemIndex1) !== item.product) return [];
    return [normalizeRecipe(item, row, display.nDlc)];
  });
  if (!entries.length && index.length) throw new Error("recipe catalog out of sync");
  return { type, entries, missing: index.length - entries.length };
}

function buildCatalog(catalogs, revision, syncedAt, verifiedAt = syncedAt) {
  const season = Math.max(0, ...catalogs.flatMap(({ entries }) => entries.map((recipe) => recipe.season)));
  if (!season) throw new Error("craft season not available");
  return { revision, syncedAt, verifiedAt, season, catalogs };
}

function usableCatalog(catalog) {
  return catalog && Date.now() - catalog.verifiedAt < catalogMaxAge;
}

export function enableCraftCatalogCache(path = defaultCatalogFile) {
  catalogFile = path;
  catalogLoaded = readFile(path, "utf8").then((text) => {
    const { schema, revision, syncedAt, verifiedAt = syncedAt, catalogs } = JSON.parse(text);
    if (schema !== 1 || !/^[0-9a-f]{40}$/u.test(revision) || !Number.isSafeInteger(syncedAt)
      || !Number.isSafeInteger(verifiedAt) || syncedAt <= 0 || verifiedAt < syncedAt || verifiedAt > Date.now()
      || catalogs.length !== craftTypes.size || catalogs.some(({ type }, index) => type !== [...craftTypes.keys()][index])) {
      throw new Error("invalid recipe snapshot");
    }
    for (const { entries } of catalogs) {
      for (const recipe of entries) {
        recipe.materials = new Map(recipe.materials);
        recipe.outputs = new Map(recipe.outputs);
      }
    }
    savedCatalog = buildCatalog(catalogs, revision, syncedAt, verifiedAt);
  }).catch((error) => {
    if (error.code !== "ENOENT") console.warn("配方缓存读取失败", error.code ?? error.name);
  });
}

async function writeCraftCache(path, data) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    const text = JSON.stringify({ schema: 1, ...data }, (_key, value) => value instanceof Map ? [...value] : value);
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

function cachedCraftAttributes(kind, revision, read) {
  const path = catalogFile && `${catalogFile}.${kind}.json`;
  return cachedHistory(`craft-attributes:${kind}:${revision}`, Infinity, async () => {
    if (path) {
      const stored = await readFile(path, "utf8").then(JSON.parse).catch(() => null);
      if (stored?.schema === 1 && stored.revision === revision && Array.isArray(stored.rows) && stored.rows.length) {
        return stored.rows;
      }
    }
    const rows = await read();
    if (path && rows.length) await writeCraftCache(path, { revision, rows }).catch((error) =>
      console.warn("技艺属性缓存保存失败", error.code ?? error.name));
    return rows;
  });
}

export async function refreshCraftCatalog() {
  await catalogLoaded;
  if (savedCatalog && Date.now() - savedCatalog.verifiedAt < catalogRefreshAge) return savedCatalog;
  if (catalogRefresh) return catalogRefresh;
  if (Date.now() < catalogRetryAt) {
    if (usableCatalog(savedCatalog)) return savedCatalog;
    throw new QueryError("配方表同步失败，暂无可用的近期缓存，请稍后重试。");
  }
  catalogRefresh = (async () => {
    try {
      const revision = await recipeRevision();
      if (savedCatalog?.revision === revision) {
        savedCatalog = { ...savedCatalog, verifiedAt: Date.now() };
      } else {
        const catalogs = await Promise.all([...craftTypes.keys()].map((type) => completeCatalog(type, revision)));
        savedCatalog = buildCatalog(catalogs, revision, Date.now());
      }
      if (catalogFile) await writeCraftCache(catalogFile, savedCatalog).catch((error) =>
        console.warn("配方缓存保存失败", error.code ?? error.name));
      return savedCatalog;
    } catch (error) {
      if (catalogFile) {
        catalogRetryAt = Date.now() + 5 * minute;
        console.warn("配方表同步失败", error.status ?? error.cause?.code ?? error.name);
      }
      if (usableCatalog(savedCatalog)) return savedCatalog;
      throw new QueryError("配方表同步失败，暂无可用的近期缓存，请稍后重试。", { cause: error });
    } finally {
      catalogRefresh = undefined;
    }
  })();
  return catalogRefresh;
}

async function currentCraftRecipes(types) {
  await catalogLoaded;
  const current = usableCatalog(savedCatalog) ? savedCatalog : await refreshCraftCatalog();
  if (Date.now() - current.verifiedAt >= catalogRefreshAge) void refreshCraftCatalog().catch(() => {});
  const { season, revision, verifiedAt, catalogs } = current;
  const selected = catalogs.filter(({ type }) => types.includes(type));
  const entries = selected.flatMap(({ entries }) => entries.filter((recipe) => recipe.season === season));
  return { season, revision, verifiedAt, entries, missing: selected.reduce((sum, item) => sum + item.missing, 0) };
}

function catalogSource(source, verifiedAt) {
  return Date.now() - verifiedAt >= catalogRefreshAge ? `${source} · 配方版本核对于 ${dateLabel(verifiedAt / 1000)}` : source;
}

function describeConsumable(use, buffs) {
  const effect = use.replace(/<BUFF\s+(\d+)\s+(\d+)\s+desc>/giu, (_match, id, level) => {
    const buff = buffs.get(`${id}:${level}`);
    if (!buff?.Desc) return "";
    return buff.Desc.replace(/<BUFF\s+(at\w+)>/gu, (_tag, key) => {
      const field = Object.keys(buff).find((name) => /^BeginAttrib\d+$/u.test(name) && buff[name] === key);
      const value = field && buff[field.replace("Attrib", "Value") + "A"];
      return value == null || value === "" ? "?" : value;
    });
  }).replace(/，?持续\s*<BUFF\s+\d+\s+\d+\s+time>[。.]?$/iu, "")
    .replace(/^服用后根据当前心法自动获得对应辅助效果。/u, "")
    .replace(/^服用后根据当前心法自动获得对应最优属性提高(\d+)点/u, "当前心法对应的最优属性提高$1点")
    .replace(/^体质提高(\d+)点，身法、元气、力道、根骨提高\1点/u, "体质、身法、元气、力道、根骨各 +$1")
    .replace(/[，。\s]+$/gu, "").trim();
  return !effect || effect.includes("?") ? "属性数值暂未收录" : effect;
}

async function consumableCatalog() {
  const { season, verifiedAt, revision, entries } = await currentCraftRecipes([...consumableTypes.keys()]);
  const rows = await cachedCraftAttributes("consumables", revision, async () => {
    const products = new Map();
    // 20、30 对应辅助、增强消耗品，制造暴击的精制品也来自同一配方。
    for (const recipe of entries.filter(({ category }) => category === 20 || category === 30)) {
      for (const id of recipe.outputs.keys()) products.set(id, recipe);
    }
    const items = await getItems([...products.keys()]);
    if (items.size < products.size) throw new QueryError("小吃小药物品资料暂未完整同步，请稍后再试。");
    const effects = [...products].flatMap(([id, recipe]) => {
      const item = items.get(id);
      if (!item || item.category !== (recipe.type === "cooking" ? "食物" : "药品")) return [];
      const use = item.description.match(/(?:^|\n)使用[：:]\s*([^\n]+)/u)?.[1] ?? "";
      return [{ label: item.name, icon: item.icon, quality: item.quality, use, type: recipe.type, category: recipe.category }];
    });
    const ids = [...new Set(effects.flatMap(({ use }) =>
      [...use.matchAll(/<BUFF\s+(\d+)\s+\d+\s+desc>/giu)].map((match) => match[1])))];
    const buffs = new Map();
    if (ids.length) {
      const data = await fetchJson(endpoint("/resource/std/buff." + ids.join(",")));
      if (!Array.isArray(data)) throw new QueryError("小吃小药属性暂时无法读取，请稍后再试。");
      for (const buff of data) buffs.set(`${buff.BuffID}:${buff.Level}`, buff);
    }
    const rows = effects.map(({ use, category, ...item }) => {
      const effect = describeConsumable(use, buffs);
      const group = category === 20 ? "基础属性" : effect.match(/会心|破防|加速|攻击|治疗|仇恨|威胁/u)?.[0];
      return { ...item, effect, group: group === "威胁" ? "仇恨" : (group ?? "其他增益") };
    });
    rows.sort((a, b) => (Number(b.effect.match(/\d+/u)?.[0]) || 0) - (Number(a.effect.match(/\d+/u)?.[0]) || 0));
    if (rows.some(({ effect }) => effect === "属性数值暂未收录")) {
      throw new QueryError("小吃小药属性暂未完整同步，请稍后再试。");
    }
    return rows;
  });
  return { season, verifiedAt, rows };
}

export async function consumables(args) {
  const filters = new Map([["小吃", "cooking"], ["烹饪", "cooking"], ["小药", "medicine"], ["制药", "medicine"]]);
  const selected = filters.get(args[0]);
  if (args.length && (args.length > 1 || !selected)) return "发「小药」看当季小吃和小药，或发「小药 小吃」「小药 制药」分别查看。";
  const { season, verifiedAt, rows } = await consumableCatalog();
  const filtered = rows.filter(({ type }) => !selected || type === selected);
  if (!filtered.length) return "当季小吃小药属性暂未收录，请稍后再查。";
  const columns = [...consumableTypes].filter(([type]) => !selected || type === selected);
  const groups = effectGroups.map((title) => ({
    title, columns: columns.map(([type]) => filtered.filter((row) => row.group === title && row.type === type)),
  })).filter((group) => group.columns.some((items) => items.length));
  const type = "小药";
  const title = selected ? `当季${consumableTypes.get(selected)}` : "当季小吃与小药";
  const tags = [`当季配方版本 ${season}`, `共 ${filtered.length} 种`];
  const source = catalogSource("剑网3魔盒 · 国服物品与增益数据", verifiedAt);
  const text = [`【${title}】${tags.join(" · ")}`, ...groups.flatMap((group) => [
    group.title, ...group.columns.flat().map((row) => `${row.label} · ${row.effect}`),
  ]), source].join("\n");
  return { text, card: { type, title, tags, columns: columns.map(([, label]) => label), groups, source } };
}

async function readNPCPrices(ids) {
  const selected = ids.filter((id) => id.startsWith("5_"));
  const rows = (await inBatches(selected, 80, async (group) => {
    const result = await fetchJson(endpoint("/craft/price", { ids: group.map((id) => id.slice(2)).join(",") }));
    if (!Array.isArray(result)) throw new Error("invalid craft shop prices");
    return result;
  })).flat();
  const prices = new Map();
  for (const row of rows) {
    const price = Number(row.Price);
    const id = itemsKey(5, row.ItemIndex);
    const otherCurrencies = ["CoinAmount1", "ItemCount1", "Contribution", "Prestige", "AchievementPoint", "MentorValue",
      "Justice", "ExamPrint", "ArenaAward", "ActivityAward"].some((key) => Number(row[key]) > 0);
    if (!id || !(price > 0) || row.IsValid === false || otherCurrencies) continue;
    if (!prices.has(id)) prices.set(id, []);
    prices.get(id).push({ price, stock: Number(row.CountLimit) || -1 });
  }
  return prices;
}

async function auctionSamples(server, ids) {
  const now = Date.now();
  const batches = await inBatches(ids, 80, (group) => auctionHourlyQuotes(server, group));
  return new Map(batches.flatMap((batch) => [...batch].filter(([, quote]) =>
    quote.timestamp * 1000 >= now - maxQuoteAge && quote.timestamp * 1000 <= now + minute)));
}

function summarize(recipe, auction, shops) {
  const materials = [...recipe.materials].map(([id, count]) => {
    const quote = auction.get(id);
    const npc = (shops.get(id) ?? []).filter(({ stock }) => stock < 0 || stock >= count);
    const price = npc.length ? Math.min(...npc.map((row) => row.price)) : Infinity;
    const best = price < (quote?.price ?? Infinity) ? { price } : quote;
    return { id, count, quote: best, total: best ? best.price * count : undefined };
  });
  const outputs = [...recipe.outputs].map(([id, yieldInfo]) => {
    const quote = auction.get(id);
    return { id, ...yieldInfo, quote, total: quote ? quote.price * yieldInfo.expected : undefined };
  });
  const totalOf = (rows) => rows.length && rows.every(({ total }) => total !== undefined)
    ? rows.reduce((sum, { total }) => sum + total, 0) : undefined;
  const cost = totalOf(materials);
  const gross = totalOf(outputs);
  const profit = cost !== undefined && gross !== undefined ? gross - cost : undefined;
  return { recipe, materials, outputs, cost, gross, profit, perEnergy: profit !== undefined && recipe.energy > 0 ? profit / recipe.energy : undefined };
}

function profitLabel(amount) {
  if (amount === undefined) return "缺报价";
  const rounded = Math.round(amount);
  if (!rounded) return "0 金";
  return (rounded > 0 ? "+" : "−") + compactCoin(Math.abs(rounded));
}

function amountLabel(amount) {
  return amount === undefined ? "缺报价" : amount === 0 ? "0 金" : compactCoin(Math.round(amount));
}

function sampleLabel(quote) {
  if (!quote) return "近 48 小时无报价样本";
  return quote.timestamp ? `采样 ${dateLabel(quote.timestamp)}` : "NPC 金币价";
}

function craftId({ type, id }) {
  return `id_${type}_${id}`;
}

async function getRecipe(server, query) {
  const id = query.match(/^id_(cooking|medicine|founding|tailoring|furniture)_(\d+)$/u);
  const entries = id ? await recipeIndex(id[1]) : (await Promise.all([...craftTypes.keys()].map(recipeIndex))).flat();
  const key = normalName(query);
  const exact = entries.filter((recipe) => id ? recipe.id === Number(id[2]) : normalName(recipe.name) === key);
  const matches = exact.length ? exact : (id ? [] : entries.filter(({ name }) => normalName(name).includes(key)));
  if (!matches.length) return `没找到「${query}」的制作配方。可用游戏内成品全名，例如「成本 ${server} 馅料」。`;
  if (matches.length > 1) {
    const visible = matches.slice(0, auctionPageSize);
    return {
      text: [`「${query}」找到 ${matches.length} 个配方，回复序号查看成本。`,
        ...visible.map((recipe, i) => `${i + 1}. ${recipe.name} · ${craftTypes.get(recipe.type)} ${recipe.level || ""}级`)].join("\n"),
      selections: visible.map((recipe) => ({ command: "成本", args: [server, craftId(recipe)] })),
    };
  }
  const [recipe] = matches;
  const raw = await fetchJson(endpoint(`/manufacture/${recipe.type}/${recipe.id}`));
  if (!raw || Number(raw.ID) !== recipe.id || itemsKey(raw.CreateItemType1, raw.CreateItemIndex1) !== recipe.product) {
    return `「${recipe.name}」的完整配方暂未同步，请稍后重试。`;
  }
  const complete = normalizeRecipe(recipe, raw);
  return costReply(server, complete);
}

async function costReply(server, recipe) {
  const materialIds = [...recipe.materials.keys()];
  const ids = [...new Set([...materialIds, ...recipe.outputs.keys()])];
  const [auction, shops, items] = await Promise.all([
    auctionSamples(server, ids), readNPCPrices(materialIds).catch(() => new Map()), getItems(ids).catch(() => new Map()),
  ]);
  const result = summarize(recipe, auction, shops);
  const tags = [server, craftTypes.get(recipe.type), recipe.level && `${recipe.level} 级`,
    recipe.energy ? `${recipe.energy} 精力` : recipe.stamina && `${recipe.stamina} 体力`, recipe.experience && `${recipe.experience} 技艺经验`].filter(Boolean);
  const rowFor = (row, output) => {
    const metadata = items.get(row.id);
    const quantity = output ? `预计 ${number.format(row.expected)} 个${row.min !== row.max ? `（${row.min}–${row.max}）` : ""}` : `${row.count} 个`;
    const label = metadata?.name ?? (row.id === recipe.product ? recipe.name : row.id);
    return { label, icon: metadata?.icon, quality: metadata?.quality, value: amountLabel(row.total),
      detail: [quantity, row.quote && `单价 ${amountLabel(row.quote.price)}`, sampleLabel(row.quote)].filter(Boolean).join(" · ") };
  };
  const rows = result.materials.map((row) => rowFor(row, false));
  const outputs = result.outputs.map((row) => rowFor(row, true));
  const stats = [{ label: "一轮材料成本", value: amountLabel(result.cost) }, { label: "一轮预计收入", value: amountLabel(result.gross) }];
  if (recipe.energy) stats.push({ label: "每点精力收益", value: result.perEnergy === undefined ? "缺报价" : `${number.format(result.perEnergy / 10_000)} 金` });
  const hero = { label: "一轮预估利润 · 税前", value: profitLabel(result.profit) };
  const source = sources.cost;
  const sections = [{ title: "原料 · 单轮用量", rows }, { title: "产出 · 按期望数量", rows: outputs }];
  const lines = sections.flatMap(({ title, rows }) => [title, ...rows.map(({ label, value, detail }) => `${label} · ${value} · ${detail}`)]);
  return {
    text: [`【成本】${recipe.name}`, tags.join(" · "), `${hero.label} ${hero.value}`,
      ...stats.map(({ label, value }) => `${label} ${value}`), ...lines, source].join("\n"),
    card: { type: "成本", title: recipe.name, tags, icon: recipe.icon, quality: recipe.quality, hero, stats, sections, source },
  };
}

function isRaidCraftedEquipment(recipe) {
  // 切糕装备跟随秘境材料绑定，产物类型为武器、防具或饰品。
  return (recipe.type === "founding" || recipe.type === "tailoring")
    && recipe.bindsWithMaterial && /^[678]_/.test(recipe.product);
}

async function rankPrices(server, types) {
  const catalog = await currentCraftRecipes(types);
  const priced = await cachedHistory(`craft-rank:${catalog.revision}:${server}:${types.join(",")}`, 5 * minute, async () => {
    const eligible = catalog.entries.filter((recipe) => !isRaidCraftedEquipment(recipe));
    const excludedEquipment = catalog.entries.length - eligible.length;
    const entries = eligible.filter((recipe) => recipe.energy && recipe.materials.size && recipe.outputs.size);
    const materials = [...new Set(entries.flatMap((recipe) => [...recipe.materials.keys()]))];
    const ids = [...new Set([...materials, ...entries.flatMap((recipe) => [...recipe.outputs.keys()])])];
    const [auction, shops] = await Promise.all([auctionSamples(server, ids), readNPCPrices(materials).catch(() => new Map())]);
    const rows = entries.map((recipe) => summarize(recipe, auction, shops))
      .filter(({ perEnergy }) => perEnergy !== undefined)
      .sort((a, b) => b.perEnergy - a.perEnergy || b.profit - a.profit || a.recipe.id - b.recipe.id);
    return { rows, season: catalog.season, excluded: entries.length - rows.length,
      matching: eligible.length, excludedEquipment, missing: catalog.missing };
  });
  return { ...priced, verifiedAt: catalog.verifiedAt };
}

function pageSlice(rows, page) {
  const pages = Math.ceil(rows.length / auctionPageSize);
  return { pages, slice: page >= 1 && page <= pages ? rows.slice((page - 1) * auctionPageSize, page * auctionPageSize) : [] };
}

async function rankReply(server, words, page) {
  const requested = words.map((word) => craftAliases.get(word));
  if (requested.includes(undefined)) return "可筛选烹饪、制药、铸造、缝纫或梓匠。例如「成本排行 双梦 制药」。";
  const types = [...craftTypes.keys()].filter((type) => !requested.length || requested.includes(type));
  const title = requested.length ? types.map((type) => craftTypes.get(type)).join("、") : "全部制造技艺";
  const { rows, season, verifiedAt, excluded, matching, excludedEquipment, missing } = await rankPrices(server, types);
  if (!matching && excludedEquipment) return `「${title}」已排除切糕装备，暂无其他当季配方可上榜。`;
  if (!matching) return `「${title}」暂未收录当季配方（配方版本 ${season}）。`;
  const { pages, slice } = pageSlice(rows, page);
  if (!rows.length) return `${server} 近 48 小时没有可计算收益的当季${title}配方。缺报价 ${excluded} 条，目录未同步 ${missing} 条。`;
  if (!slice.length) return `成本排行共 ${pages} 页，发「上一页」或「下一页」翻页。`;
  const tags = [server, `当季配方版本 ${season}`, `第 ${page}/${pages} 页`, `可算 ${rows.length} 条`, excluded && `缺报价 ${excluded} 条`, missing && `目录未同步 ${missing} 条`].filter(Boolean);
  const listing = slice.map(({ recipe, cost, profit, perEnergy, materials, outputs }, i) => {
    const times = [...materials, ...outputs].map(({ quote }) => quote?.timestamp).filter(Boolean);
    const sampled = times.length ? `最早采样 ${dateLabel(Math.min(...times))}` : "";
    return {
      label: recipe.name, icon: recipe.icon, quality: recipe.quality, number: i + 1,
      value: `${perEnergy > 0 ? "+" : ""}${number.format(perEnergy / 10_000)} 金／精力`,
      detail: [`${craftTypes.get(recipe.type)} · ${recipe.energy} 精力 · 材料 ${amountLabel(cost)} · 每轮利润 ${profitLabel(profit)}`, sampled].filter(Boolean).join(" · "),
    };
  });
  const note = (excludedEquipment ? "已排除切糕装备。 " : "") + "回复序号看成本，发 上一页 / 下一页 翻页。";
  const source = catalogSource(sources.rank, verifiedAt);
  return {
    text: [`【成本排行】${title} · ${tags.join(" · ")}`, ...listing.map(({ number, label, value, detail }) =>
      `${number}. ${label} · ${value} · ${detail}`), note, source].join("\n"),
    card: { type: "成本排行", title, tags, sections: [{ title: "每点精力预估利润", rows: listing }], note, source },
    selections: slice.map(({ recipe }) => ({ command: "成本", args: [server, craftId(recipe)] })),
    pageContext: { command: "成本排行", server, name: words.join(" "), page, pages },
  };
}

const slotAliases = new Map([
  ["头", "帽子"], ["头部", "帽子"], ["帽", "帽子"], ["胸", "上衣"], ["衣服", "上衣"], ["腕", "护腕"], ["护臂", "护腕"],
  ["裤", "下装"], ["裤子", "下装"], ["腿", "下装"], ["鞋", "鞋子"], ["兵", "武器"],
]);

async function enchantCatalog() {
  const { season, verifiedAt, revision, entries: recipes } = await currentCraftRecipes(["founding", "tailoring"]);
  const entries = await cachedCraftAttributes("enchants", revision, async () => {
    const products = [...new Map(recipes.filter(({ product }) => product.startsWith("5_"))
      .map((recipe) => [recipe.product, recipe])).values()];
    const items = new Map((await inBatches(products.map((recipe) => recipe.product), 20, getItems)).flatMap((map) => [...map]));
    if (items.size < products.length) throw new QueryError("附魔物品资料暂未完整同步，请稍后再试。");
    const enchants = products.flatMap((recipe) => {
      const item = items.get(recipe.product);
      const enchantId = item?.description?.match(/<ENCHANT\s+(\d+)>/iu)?.[1];
      return enchantId ? [{ recipe, item, enchantId }] : [];
    });
    if (!enchants.length) throw new Error("craft season enchant collection empty");
    const fields = ["ID", "Name", "AttriName", "Score", ...Array.from({ length: 8 }, (_, i) => "Attribute" + (i + 1) + "ID")];
    const ids = [...new Set(enchants.map(({ enchantId }) => enchantId))];
    const details = (await inBatches(ids, 20, async (group) => {
      const result = await fetchJson(endpoint(`/resource/std/enchant.${group.join(",")}.${fields.join(",")}`));
      return Array.isArray(result) ? result : [result];
    })).flat();
    const byId = new Map(details.map((entry) => [String(entry?.ID), entry]));
    if (ids.some((id) => !byId.has(id))) throw new QueryError("附魔词条暂未完整同步，请稍后再试。");
    return enchants.map(({ recipe, item, enchantId }) => ({
      recipe: { name: recipe.name, type: recipe.type, icon: recipe.icon, quality: recipe.quality },
      item, effect: byId.get(enchantId),
    }));
  });
  return { entries, season, verifiedAt };
}

async function enchantReply(server, words, page) {
  const search = words.map((word) => slotAliases.get(word) ?? word);
  const { entries, season, verifiedAt } = await enchantCatalog();
  const matched = entries.filter(({ recipe, item, effect }) => search.every((word) =>
    [recipe.name, item.category, craftTypes.get(recipe.type), effect?.AttriName, ...Object.values(effect ?? {})].some((value) =>
      typeof value === "string" && normalName(value).includes(normalName(word)))));
  if (!matched.length) return `当季没有符合「${words.join(" ")}」的制作用附魔。可查部位或属性，例如「交易行附魔 ${server} 帽子」或「交易行附魔 ${server} 根骨」。`;
  const { pages, slice } = pageSlice(matched, page);
  if (!slice.length) return `附魔共 ${pages} 页，发「上一页」或「下一页」翻页。`;
  const quotes = await auctionSamples(server, slice.map(({ item }) => item.id)).catch(() => new Map());
  const rows = slice.map(({ recipe, item, effect }, i) => {
    const quote = quotes.get(item.id);
    return { number: i + 1, label: item.name ?? recipe.name, value: quote ? amountLabel(quote.price) : "暂无报价",
      icon: item.icon ?? recipe.icon, quality: item.quality ?? recipe.quality,
      detail: [item.category, craftTypes.get(recipe.type), effect?.AttriName ?? "属性未提供", sampleLabel(quote)].filter(Boolean).join(" · ") };
  });
  const title = words.join(" ") || "当季制作用附魔";
  const tags = [server, `当季配方版本 ${season}`, `第 ${page}/${pages} 页`, `共 ${matched.length} 项`];
  const note = "回复序号看交易行详情，发 上一页 / 下一页 翻页。";
  const source = catalogSource(sources.enchant, verifiedAt);
  return {
    text: [`【交易行附魔】${title} · ${tags.join(" · ")}`, ...rows.map(({ label, value, detail, number }) =>
      `${number}. ${label} · ${value} · ${detail}`), note, source].join("\n"),
    card: { type: "交易行附魔", title, tags, sections: [{ title: "当季附魔 · 价格 / 属性", rows }], note, source },
    selections: slice.map(({ item }) => ({ server, name: item.id })),
    pageContext: { command: "交易行附魔", server, name: words.join(" "), page, pages },
  };
}

const usage = new Map([
  ["成本", "成本 双梦 馅料"], ["成本排行", "成本排行 双梦 烹饪"], ["交易行附魔", "交易行附魔 双梦 帽子"],
]);

export async function craftCommand(command, args, context, settings, _exact, continuation = {}) {
  let { server, name, page } = continuation;
  let words = name === undefined || name === "" ? [] : name.split(/\s+/u);
  if (!server) {
    words = [...args];
    const pageToken = command !== "成本" && words.at(-1)?.match(/^第?(\d{1,3})页?$/u);
    if (pageToken) {
      page = Number(pageToken[1]);
      words.pop();
    }
    const picked = words.length ? await canonicalServer(context, words[0], { allowJx3Api: false }) : null;
    if (picked) words.shift();
    server = picked ?? await canonicalServer(context, settings?.server ?? chatState(context).server, { allowJx3Api: false });
  }
  if (!server) return `请带上区服，或先设置默认区服。例如「${usage.get(command)}」。`;
  if (command === "成本") return words.length ? getRecipe(server, words.join(" ")) : `请填写成品名，例如「成本 ${server} 馅料」。`;
  return command === "成本排行" ? rankReply(server, words, page ?? 1) : enchantReply(server, words, page ?? 1);
}
