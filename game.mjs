import { credential, roleProviderHint } from "./config.mjs";
import { calendarDay } from "./state.mjs";
import { appearanceCandidateLimit, appearanceKey, appearanceTerms, editDistance, rankAppearances } from "./appearance-search.mjs";
import { professionFor } from "./professions.mjs";
import { matchesStoneEquipment, parseStoneEquipmentQuery } from "./stone-search.mjs";

const catalogUrl = "https://cms.jx3box.com/api/cms/pvx/item/group?client=std";
const auctionUrl = "https://next2.jx3box.com/api/auction/";
const itemUrl = "https://node.jx3box.com/item_merged/";
const stoneRaid = "普通洛阳之战";
const serverStatusUrl = "https://spider2.jx3box.com/api/spider/server/server_state";
const appearanceUrl = "https://www.jx3api.com/trade/records";
const publicAppearanceSite = "https://jx3qaq.cn";
const appearanceReleaseUrl = "https://www.aijx3.cn/api2/aijx3-wj/goods/getGoodsDetail";
export const officialMarketOrigin = "https://trade-api.seasunwbl.com";
const minute = 60_000;
export const auctionPageSize = 12;
const dayMs = 24 * 60 * minute;
const numberFormat = new Intl.NumberFormat("zh-CN");
const largePriceFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const levels = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const qualityLabels = ["破败", "普通", "精巧", "卓越", "珍奇", "稀世"];
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});
const supplyTypes = new Map([
  [1, "出售"], [2, "收购"], [3, "想出"], [4, "想收"],
  [5, "成交"], [6, "正出"], [7, "公示"],
]);

let itemCatalog;
let catalogExpires = 0;
let catalogRequest;
let appearanceIndex;
let gatewayCache;
let mainlandRetryAfter = 0;
let lastMainlandServers = new Set([
  "幽月轮", "天鹅坪", "梦江南", "唯我独尊", "乾坤一掷", "蝶恋花", "龙争虎斗", "破阵子", "长安城",
  "飞龙在天", "斗转星移", "山海相逢", "绝代天骄", "九天", "剑胆琴心", "眉间雪",
]);
const quotes = new Map();
const itemMetadata = new Map();
const historyRequests = new Map();

export class QueryError extends Error {}

const normalizedName = (name) => name.normalize("NFKC").replace(/\s+/g, "").replace(/^\[|\]$/g, "");

export function dateLabel(timestamp) {
  const date = new Date(Number(timestamp) * 1000);
  return timestamp && Number.isFinite(date.getTime()) ? dateFormat.format(date) : "未提供";
}

export function coinLabel(amount) {
  const copper = Math.floor(Number(amount));
  if (!Number.isFinite(copper) || copper <= 0) return "暂无有效价格";
  const gold = Math.floor(copper / 10_000);
  const silver = Math.floor(copper / 100) % 100;
  return [gold && `${numberFormat.format(gold)}金`, silver && `${silver}银`, (copper % 100) && `${copper % 100}铜`].filter(Boolean).join("");
}

export function compactCoin(amount) {
  return Number(amount) >= 100_000_000
    ? `${largePriceFormat.format(amount / 100_000_000)} 万金` : coinLabel(amount);
}

export function priceChange(points) {
  if (points.length < 2 || points[0].value <= 0) return "";
  const change = ((points.at(-1).value - points[0].value) / points[0].value) * 100;
  const rounded = Math.abs(change).toFixed(1);
  return Number(rounded) === 0 ? "0.0%" : `${change > 0 ? "+" : "−"}${rounded}%`;
}

export function dayTimestamp(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 0;
  const time = Date.parse(`${day}T00:00:00+08:00`);
  return Number.isFinite(time) && calendarDay(time) === day ? time / 1000 : 0;
}

export function cachedHistory(key, ttl, read) {
  const previous = historyRequests.get(key);
  if (previous?.expires > Date.now()) return previous.result;
  const result = read().catch((error) => {
    if (historyRequests.get(key)?.result === result) historyRequests.delete(key);
    throw error;
  });
  historyRequests.delete(key);
  historyRequests.set(key, { expires: Date.now() + ttl, result });
  if (historyRequests.size > 384) historyRequests.delete(historyRequests.keys().next().value);
  return result;
}

async function fetchResource(url, init, { timeout = 3500, retryTimeout = 4000 }, accept, read) {
  async function request(timeout, reconnect) {
    const headers = new Headers(init.headers);
    headers.set("Accept", accept);
    if (reconnect) headers.set("Connection", "close");
    const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = new QueryError(`数据源返回 HTTP ${response.status}，请稍后重试。`);
      error.status = response.status;
      throw error;
    }
    return read(response);
  }
  if (init.method && init.method !== "GET") return request(7000, false);
  try {
    return await request(timeout, false);
  } catch (error) {
    if (!["TimeoutError", "TypeError"].includes(error.name) && ![502, 503, 504].includes(error.status)) throw error;
    return request(retryTimeout, true);
  }
}

export function fetchJson(url, init = {}, timeouts = {}) {
  return fetchResource(url, init, timeouts, "application/json", (response) => response.json());
}

export function fetchBytes(url, { accept = "application/octet-stream", ...timeouts } = {}) {
  return fetchResource(url, {}, timeouts, accept, (response) => response.arrayBuffer());
}

export function getMarketGateways() {
  if (gatewayCache?.expires > Date.now()) return gatewayCache.result;
  const result = fetchJson(new URL("/api/platform/setting/gateways", officialMarketOrigin)).then((response) => {
    if (response.code !== 1 || !Array.isArray(response?.data?.list)) throw new Error("invalid market gateways");
    const gateways = new Map(response.data.list.flatMap((zone) => (zone.servers ?? []).map((server) => [
      server.server_name,
      { zone_id: zone.zone_id, server_id: server.server_id },
    ])));
    if (!gateways.size) throw new Error("empty market gateways");
    lastMainlandServers = new Set(gateways.keys());
    return gateways;
  }).catch((error) => {
    gatewayCache = undefined;
    throw error;
  });
  gatewayCache = { expires: Date.now() + 60 * minute, result };
  return result;
}

export async function getMainlandServers() {
  if (Date.now() >= mainlandRetryAfter) {
    await getMarketGateways().catch(() => { mainlandRetryAfter = Date.now() + minute; });
  }
  return lastMainlandServers;
}

async function getCatalog() {
  if (itemCatalog && catalogExpires > Date.now()) return itemCatalog;
  catalogRequest ??= fetchJson(catalogUrl)
    .then(({ data }) => {
      if (!Array.isArray(data) || !data.length) throw new Error("invalid catalog");
      const items = data.flatMap((group) => group.items ?? [])
        .filter((item) => item.item_id && typeof item.label === "string")
        .map((item) => [String(item.item_id), { name: item.label, icon: item.icon }]);
      if (!items.length) throw new Error("empty catalog");
      itemCatalog = new Map(items);
      catalogExpires = Date.now() + 6 * 60 * minute;
      return itemCatalog;
    })
    .catch((error) => {
      if (itemCatalog) return itemCatalog;
      throw error;
    })
    .finally(() => { catalogRequest = undefined; });
  return catalogRequest;
}

function matchItems(catalog, keyword) {
  const query = normalizedName(keyword);
  if (!query) return [];
  const ranked = [];
  for (const [id, item] of catalog) {
    const { name } = item;
    const label = normalizedName(name);
    if (!label.includes(query)) continue;
    const rank = label === query ? 0 : label.startsWith(query) ? 1 : 2;
    ranked.push({ ...item, id, rank });
  }
  ranked.sort((a, b) => {
    const priority = a.rank - b.rank || a.name.length - b.name.length;
    if (priority) return priority;
    const aLevel = a.name.match(/^(.*)[（(]([一二三四五六七八九十])级[）)]$/);
    const bLevel = b.name.match(/^(.*)[（(]([一二三四五六七八九十])级[）)]$/);
    if (aLevel && bLevel && aLevel[1] === bLevel[1]) return levels.indexOf(aLevel[2]) - levels.indexOf(bLevel[2]);
    return a.name.localeCompare(b.name, "zh-CN");
  });
  const exact = ranked.filter((candidate) => candidate.rank === 0);
  return (exact.length ? exact : ranked).slice(0, 50);
}

async function findItems(keyword, { searchAll = false } = {}) {
  const catalog = new Map(await getCatalog().catch(() => []));
  const ranked = matchItems(catalog, keyword);
  if (!searchAll && ranked[0]?.rank === 0) return ranked;
  try {
    const response = await fetchJson(`${itemUrl}name/${encodeURIComponent(keyword)}?client=std&per=50`);
    const items = Array.isArray(response?.list) ? response.list : response?.data?.list;
    if (searchAll && !Array.isArray(items)) throw new Error("invalid item search results");
    for (const item of items ?? []) {
      if (item.id && typeof item.Name === "string") {
        catalog.set(String(item.id), { name: item.Name, icon: item.IconID, quality: item.Quality });
      }
    }
    return matchItems(catalog, keyword);
  } catch (error) {
    if (!searchAll && ranked.length) return ranked;
    throw error;
  }
}

function tooltipText(value) {
  if (typeof value !== "string") return "";
  const segments = Array.from(value.matchAll(/text="([^"]+)"/g), (part) => part[1]);
  return (segments.length ? segments.join("\n") : value).replace(/\\+n/g, "\n").trim();
}

function itemLinks(description) {
  if (typeof description !== "string") return [];
  return [...description.matchAll(/<Text\b[^<]*<\/Text\s*>/gi)].flatMap(([tag]) => {
    if (!/\bname="iteminfolink"/.test(tag)) return [];
    const name = tag.match(/\btext="\[([^"\]]+)\]"/)?.[1];
    const table = tag.match(/\bdwTabType\s*=\s*(\d+)\b/)?.[1];
    const index = tag.match(/\bdwIndex\s*=\s*(\d+)\b/)?.[1];
    return name && table && index ? [{ name, id: `${table}_${index}` }] : [];
  });
}

function equipmentInfo(item) {
  if (!item.IsEquip) return undefined;
  const level = Number(item.Level);
  const stats = [];
  const effects = [];
  for (const attribute of Array.isArray(item.attributes) ? item.attributes : []) {
    if (!attribute || attribute.is_mobile) continue;
    const label = tooltipText(attribute.label);
    if (!label) continue;
    if (/^at(?:Set)?Skill(?:EventHandler|Recipe)/i.test(attribute.type)) {
      effects.push(label);
      continue;
    }
    const numeric = label.match(/^(.+?)(?:等级)?(?:提高|增加)\s*([+-]?[\d,.]+%?)\s*点?[。]?$/);
    stats.push(numeric ? { label: numeric[1], value: numeric[2] } : { label, value: "" });
  }
  const significant = stats.filter(({ label, value }) => value && label !== "体质");
  const summary = (significant.length ? significant : stats)
    .slice(0, 4).map(({ label, value }) => [
      label.replace(/^(内|外)功攻击$/, "$1攻").replace(/^(内功|外功|全)(?=会心|破防)/, ""),
      value,
    ].filter(Boolean).join(" ")).join("  ·  ");
  return { level: level > 0 ? level : undefined, stats, effects, summary };
}

function itemInfo(item) {
  return {
    id: String(item.id),
    name: item.Name,
    icon: item.IconID,
    quality: item.Quality,
    category: item.TypeLabel,
    school: item.BelongSchool,
    recommendation: item.Recommend,
    recommendedKungfu: Array.isArray(item.RecommendXfs) ? item.RecommendXfs.map(Number) : [],
    durability: Number(item.MaxDurability) > 0 ? Number(item.MaxDurability) : undefined,
    description: tooltipText(item.Desc),
    links: itemLinks(item.Desc),
    exchange: !item.IsEquip && /换取如下装备/.test(item.Desc || ""),
    equipment: equipmentInfo(item),
  };
}

export async function getItems(ids) {
  const missing = ids.filter((id) => !(itemMetadata.get(id)?.expires > Date.now()));
  if (missing.length) {
    const batches = [];
    for (let offset = 0; offset < missing.length; offset += 20) batches.push(missing.slice(offset, offset + 20));
    const items = (await Promise.all(batches.map(async (batch) => {
      const response = await fetchJson(`${itemUrl}id/${batch.map(encodeURIComponent).join(",")}?client=std&per=20`);
      return response?.list ?? response?.data?.list ?? [];
    }))).flat();
    for (const item of items) {
      const detail = itemInfo(item);
      itemMetadata.set(detail.id, { ...detail, expires: Date.now() + 6 * 60 * minute });
    }
    while (itemMetadata.size > 512) itemMetadata.delete(itemMetadata.keys().next().value);
  }
  return new Map(ids.flatMap((id) => itemMetadata.has(id) ? [[id, itemMetadata.get(id)]] : []));
}

function stoneCatalog() {
  return cachedHistory("auction-stones", 30 * minute, async () => {
    const getPage = async (page) => {
      const response = await fetchJson(`${itemUrl}name/${encodeURIComponent(stoneRaid)}?client=std&per=50&page=${page}`);
      if (!Array.isArray(response.list)) throw new Error("invalid stone catalog");
      return response;
    };
    const first = await getPage(1);
    const otherPages = Array.from({ length: Math.max(0, Math.min(Number(first.pages) || 1, 20) - 1) }, (_, i) => i + 2);
    const rows = [first, ...await Promise.all(otherPages.map(getPage))].flatMap(({ list }) => list);
    const stones = rows.filter((item) => /^\d+_\d+$/.test(item.id) && item.TypeLabel === "瑰石" && item.Name?.startsWith(`${stoneRaid}·`))
      .map((item) => [item.id, itemInfo(item)]);
    return [...new Map(stones).values()];
  });
}

const stoneKey = (name) => normalizedName(name).replace(/[·•・]/g, "");

function stoneEquipmentCatalog(stones) {
  return cachedHistory("auction-stone-equipment", 30 * minute, async () => {
    const links = [...new Map(stones.flatMap((stone) => stone.links.map((link) => [link.id, link]))).values()];
    const drops = await stoneDrops(links, { strict: true });
    const byId = new Map(drops.map((drop) => [drop.id, drop]));
    return new Map(stones.map((stone) => [stone.id, stone.links.map(({ id }) => byId.get(id))]));
  });
}

async function findStones(query) {
  const stones = await stoneCatalog();
  const key = stoneKey(query).replace(/^25人(?=普通洛阳之战)/, "").replace(/瑰石$/, "");
  const exact = stones.filter(({ name, links }) => stoneKey(name) === key || links.some((link) => stoneKey(link.name) === key));
  if (exact.length) return exact;
  const school = professionFor(key.match(/^(.+?)(?:兑换牌|牌子)$/)?.[1])?.school;
  if (school) {
    return stones.filter(({ links }) => links.some(({ id, name }) => id.startsWith("5_")
      && professionFor(name.split("·").at(-1))?.school === school));
  }
  const terms = parseStoneEquipmentQuery(key);
  if (!terms) return stones.filter(({ name, links }) => stoneKey(name).includes(key)
    || links.some((link) => stoneKey(link.name).includes(key)));
  const equipment = await stoneEquipmentCatalog(stones);
  return stones.flatMap((stone) => {
    const drops = equipment.get(stone.id) ?? [];
    const matched = drops.flatMap((drop) => [drop, ...drop.options])
      .filter((drop) => matchesStoneEquipment(drop, terms)).map(({ id }) => id);
    return matched.length ? [{ ...stone, drops: markStoneDrops(drops, matched) }] : [];
  });
}

async function stoneDrops(links, { strict = false } = {}) {
  function getDetails(entries) {
    const result = getItems([...new Set(entries.map(({ id }) => id))]);
    return strict ? result : result.catch(() => new Map());
  }
  const details = await getDetails(links);
  const exchanges = await getDetails(links.flatMap(({ id }) => details.get(id)?.exchange ? details.get(id).links : []));
  return links.map((link) => {
    const item = details.get(link.id);
    const options = item?.exchange ? item.links.map((entry) => ({ ...entry, ...exchanges.get(entry.id) })) : [];
    return { ...link, ...item, options };
  });
}

function markStoneDrops(drops, matches) {
  if (!matches?.length) return drops;
  return drops.map((drop) => ({
    ...drop,
    matched: matches.includes(drop.id),
    options: drop.options?.map((entry) => ({ ...entry, matched: matches.includes(entry.id) })),
  }));
}

function getAuctionPrices(query) {
  return fetchJson(auctionUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(query),
  });
}

function latestAuctionQuotes(rows, key, servers) {
  const latest = new Map();
  for (const row of rows) {
    if (!row || !servers.has(row.server)) continue;
    const name = String(row[key] ?? "");
    const price = Number(row.price);
    const timestamp = Number(row.timestamp);
    if (!name || !Number.isFinite(price) || price <= 0 || !(timestamp > 0 && timestamp < 1e11)) continue;
    const previous = latest.get(name);
    if (!previous || timestamp > previous.timestamp || (timestamp === previous.timestamp && price < previous.price)) {
      latest.set(name, { ...row, price, timestamp });
    }
  }
  return latest;
}

export async function auctionHourlyQuotes(server, ids) {
  const prices = await getAuctionPrices({ item_ids: ids, server, aggregate_type: "hourly" });
  if (!Array.isArray(prices)) throw new Error("invalid auction data");
  return latestAuctionQuotes(prices, "item_id", new Set([server]));
}

export async function auctionSubscriptionItems(query) {
  const id = query.match(/^(?:id_)?(\d+_\d+)$/)?.[1];
  const matches = id ? [{ id }] : (await findItems(query, { searchAll: true })).slice(0, auctionPageSize);
  const metadata = await getItems(matches.map((item) => item.id));
  return matches.map((item) => {
    const detail = metadata.get(item.id);
    return { id: item.id, name: detail?.name || item.name, equipment: detail?.equipment };
  }).filter((item) => item.name);
}

function auctionDaily(server, id) {
  return cachedHistory(`auction\n${server}\n${id}`, 10 * minute, async () => {
    const data = await getAuctionPrices({ item_id: id, server, aggregate_type: "daily" });
    const days = new Map();
    for (const row of Array.isArray(data) ? data : []) {
      const price = Number(row.price);
      const timestamp = Number(row.timestamp);
      if (row.server !== server || !(price > 0) || !Number.isFinite(price) || !(timestamp > 0 && timestamp < 1e11)) continue;
      const day = calendarDay(timestamp * 1000);
      if (timestamp >= (days.get(day)?.timestamp ?? 0)) days.set(day, { day, timestamp, price, sample: Number(row.sample) });
    }
    return [...days.values()].sort((a, b) => a.timestamp - b.timestamp);
  });
}

function recentAuctionPoints(daily, days) {
  const date = calendarDay(Date.now() - (days - 1) * dayMs);
  const today = calendarDay();
  return daily.filter((row) => row.day >= date && row.day <= today);
}

const tradeChartPoints = (daily) => daily.map((row) => ({ time: dayTimestamp(row.day), value: row.price / 10_000 }));

export async function listingSnapshot(server, id) {
  const url = new URL(`https://next2.jx3box.com/api/item-price/${encodeURIComponent(id)}/detail`);
  url.search = new URLSearchParams({ server, limit: "15" });
  const result = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(2500) })
    .then((response) => response.ok ? response.json() : null)
    .catch(() => null);
  const available = (Array.isArray(result?.data?.prices) ? result.data.prices : [])
    .filter((quote) => quote.server === server && Number.isFinite(Number(quote.unit_price)) && Number(quote.unit_price) > 0
      && Number(quote.created) > 0 && Number(quote.created) < 1e11);
  if (!available.length) return null;
  const time = Math.max(...available.map((quote) => Number(quote.created)));
  const rows = available.filter((quote) => Number(quote.created) === time);
  return { time, price: Math.min(...rows.map((row) => Number(row.unit_price))), count: rows.length };
}

const newerListing = (snapshot, timestamp) => snapshot && snapshot.time >= (Number(timestamp) || 0);

function dropSummary({ name, equipment, options = [] }) {
  const label = [name, equipment?.level && `${equipment.level}品`, equipment?.summary].filter(Boolean).join(" ");
  return [label, ...options.map(dropSummary)].join(" / ");
}

export async function auction(server, item, page = 1, includeTrend = true) {
  if (!(await getMainlandServers()).has(server)) return `未找到国服区服「${server}」。`;
  const candidates = await findItems(item);
  if (candidates.length) return auctionResults(server, item, page, includeTrend, candidates);
  const query = normalizedName(item);
  const suggestions = new Set();
  if (query.length >= 3 && query.length <= 30) {
    for (const { name } of itemCatalog?.values() ?? []) {
      const possible = normalizedName(name);
      if (possible.startsWith(query.slice(0, 2)) && Math.abs(possible.length - query.length) <= 1
        && editDistance(possible, query) === 1) suggestions.add(name);
      if (suggestions.size === 3) break;
    }
  }
  const [first] = suggestions;
  return first ? `没找到「${item}」。近似物品 ${[...suggestions].join("、")}。\n可发「交易行 ${server} ${first}」。`
    : `没找到「${item}」，可以试试游戏里的完整道具名。`;
}

export async function auctionStones(server, query = "瑰石", page = 1) {
  if (!(await getMainlandServers()).has(server)) return `未找到国服区服「${server}」。`;
  const candidates = await findStones(query);
  if (!candidates.length) return `${stoneRaid}未找到符合「${query}」的瑰石。可查首领、掉落名，或组合心法、属性和部位，例如 莫问会无琴。`;
  return auctionResults(server, query, page, true, candidates, true);
}

async function auctionResults(server, item, page, includeTrend, candidates, stones = false) {
  if (!candidates.length) return `没找到「${item}」，可以试试游戏里的完整道具名。`;
  const ids = candidates.map(({ id }) => id);
  const byItem = stones
    ? await cachedHistory(`auction-stones\n${server}\n${ids.join(",")}`, minute, () => auctionHourlyQuotes(server, ids)).catch(() => new Map())
    : await auctionHourlyQuotes(server, ids);
  const rows = candidates.flatMap(({ id, name, icon, quality }) => {
    const price = byItem.get(id);
    if (!price && !stones) return [];
    return [{
      id,
      label: name,
      value: price ? compactCoin(price.price) : "暂无报价样本",
      timestamp: price?.timestamp ?? 0,
      sample: price?.sample,
      icon,
      quality,
    }];
  });
  if (stones) rows.sort((a, b) => b.timestamp - a.timestamp);
  const match = rows.length === 1 && rows[0].timestamp ? rows[0] : undefined;
  const singleId = match?.id ?? (!rows.length && candidates.length === 1 ? candidates[0].id : undefined);
  const detailId = stones && rows.length === 1 ? rows[0].id : singleId;
  const pageContext = stones ? { command: "交易行瑰石", server, name: item, page } : { server, name: item, page };
  const catalogById = stones ? new Map(candidates.map((candidate) => [candidate.id, candidate])) : null;
  const selectionFor = (id) => stones ? { server, name: id, stone: catalogById.get(id) } : { server, name: id };
  if (includeTrend && page === 1 && detailId) {
    const detail = await auctionDetail(server, detailId, match, catalogById?.get(detailId));
    if (typeof detail === "string") return detail;
    return { ...detail, selections: [selectionFor(detailId)], pageContext: { ...pageContext, pages: 1 } };
  }
  if (!rows.length) return `${server} 暂无「${item}」的交易行行情。请核对区服全名或稍后再查。`;

  const pages = Math.ceil(rows.length / auctionPageSize);
  if (page < 1 || page > pages) return `「${item}」共有 ${pages} 页，请使用 1–${pages} 页。`;
  const slice = rows.slice((page - 1) * auctionPageSize, page * auctionPageSize);
  const pageStones = slice.map(({ id }) => catalogById?.get(id));
  const pageLinks = pageStones.map((stone) => stone && !stone.drops ? stone.links : []);
  const uniqueLinks = [...new Map(pageLinks.flat().map((link) => [link.id, link])).values()];
  const [items, histories, snapshots, listedDrops] = await Promise.all([
    stones ? new Map() : getItems(slice.map((row) => row.id)).catch(() => new Map()),
    includeTrend ? Promise.all(slice.map((row) => auctionDaily(server, row.id).catch(() => []))) : [],
    includeTrend ? Promise.all(slice.map((row) => listingSnapshot(server, row.id))) : [],
    uniqueLinks.length ? stoneDrops(uniqueLinks) : [],
  ]);
  const dropsById = new Map(listedDrops.map((drop) => [drop.id, drop]));
  const names = new Map();
  for (const row of rows) names.set(row.label, (names.get(row.label) ?? 0) + 1);
  const visible = slice.map((row, index) => {
    const trend = tradeChartPoints(recentAuctionPoints(histories[index] ?? [], 7));
    const metadata = items.get(row.id);
    const snapshot = snapshots[index];
    const useListing = newerListing(snapshot, row.timestamp);
    const time = useListing ? snapshot.time : row.timestamp;
    const sampleLabel = useListing ? "挂单样本最低" : row.timestamp ? "小时采样" : "";
    const quoteTime = time ? dateLabel(time) : "";
    const drops = pageStones[index]?.drops ?? pageLinks[index].map((link) => dropsById.get(link.id) ?? link);
    const tokens = drops.filter((drop) => drop.options?.length).map(({ name }) => name);
    const variant = stones ? (tokens.length ? `兑换牌 · ${tokens.join("、")}` : "")
      : metadata?.equipment?.summary || (names.get(row.label) > 1 ? `#${row.id}` : "");
    return {
      ...row, icon: metadata?.icon ?? row.icon, quality: metadata?.quality ?? row.quality,
      value: useListing ? compactCoin(snapshot.price) : row.value,
      detail: [sampleLabel, quoteTime].filter(Boolean).join(" · "),
      equipment: metadata?.equipment, variant, sampleLabel, quoteTime, trend, trendSummary: priceChange(trend),
      ...(stones ? { timestamp: time, drops } : {}),
    };
  });
  if (stones) visible.sort((a, b) => b.timestamp - a.timestamp);
  const numbered = visible.map((row, index) => ({ ...row, number: index + 1 }));
  const source = `剑网3魔盒 · 走势为日采样 · 共 ${rows.length} 条`;
  const heading = `${server} · 第 ${page}/${pages} 页`;
  const feature = stones ? "交易行瑰石" : "交易行";
  const note = pages > 1 ? "发序号看详情和 30 日走势，发 上一页 / 下一页 翻页。" : "发序号看详情和 30 日走势。";
  return {
    text: [`【${feature} · ${heading}】`, ...numbered.map((row) => {
      const equipment = stones ? row.drops.map(dropSummary).join("；")
        : [row.equipment?.level && `${row.equipment.level}品`, row.equipment?.effects.length && "特效", row.variant].filter(Boolean).join(" · ");
      return `${row.number}. ${row.label}${equipment ? `（${equipment}）` : ""} ${row.value}${row.detail ? `，${row.detail}` : ""}${row.trendSummary ? ` · 近7日 ${row.trendSummary}` : ""}`;
    }),
      note, `来源 ${source}`].join("\n"),
    card: { type: "交易行", heading: feature, title: item, subtitle: heading, columns: [stones ? "瑰石与掉落" : "物品与属性", "报价 / 采样时间"], rows: numbered, note, source },
    selections: numbered.map(({ id }) => selectionFor(id)),
    pageContext: { ...pageContext, pages },
  };
}

function dropText({ name, equipment, recommendation, options = [], matched }) {
  const stats = equipment?.stats.map(({ label, value }) => [label, value].filter(Boolean).join(" ")).join(" · ");
  return [
    [name, equipment?.level && `${equipment.level} 品`, options.length && "兑换牌", recommendation, matched && "符合筛选"].filter(Boolean).join(" · "),
    stats, ...(equipment?.effects ?? []).map((effect) => `特效 · ${effect}`),
    ...options.flatMap((entry) => dropText(entry).map((line) => `  ${line}`)),
  ].filter(Boolean);
}

export async function auctionDetail(server, query, match, stone) {
  const mainland = await getMainlandServers();
  if (!mainland.has(server)) return `未找到国服区服「${server}」。`;
  const idMatch = query.match(/^(?:id_)?(\d+_\d+)$/);
  const summary = idMatch ? null : await auction(server, query, 1, false);
  const first = match ?? summary?.card?.rows?.[0];
  const id = idMatch?.[1] ?? first?.id;
  if (!id) return summary;

  const [itemResult, dailyResult, hourlyResult, snapshotResult] = await Promise.allSettled([
    stone ?? getItems([id]).then((items) => items.get(id)),
    auctionDaily(server, id),
    getAuctionPrices({ item_id: id, aggregate_type: "hourly" }),
    listingSnapshot(server, id),
  ]);
  const item = itemResult.value;
  const isStone = item?.category === "瑰石";
  const drops = item?.drops ?? (isStone && item.links.length ? await stoneDrops(item.links) : []);
  const daily = recentAuctionPoints(dailyResult.value ?? [], 30);
  const snapshot = snapshotResult.value;
  const hourly = Array.isArray(hourlyResult.value) ? hourlyResult.value : [];
  const latest = latestAuctionQuotes(hourly, "server", mainland);
  let current = latest.get(server);
  if (!current && !first) {
    const result = await getAuctionPrices({ item_ids: [id], server, aggregate_type: "hourly" }).catch(() => []);
    if (Array.isArray(result)) current = latestAuctionQuotes(result, "server", new Set([server])).get(server);
  }
  if (!current && !first && !snapshot && !daily.length && !isStone) return `${server} 暂无「${item?.name ?? query}」的交易行行情。`;

  const title = item?.name ?? first?.label ?? id;
  const equipment = item?.equipment ?? first?.equipment;
  const subtitle = [server, qualityLabels[item?.quality ?? first?.quality], `#${id}`].filter(Boolean).join(" · ");
  const hourlyTime = Math.max(Number(current?.timestamp) || 0, Number(first?.timestamp) || 0);
  const useFirst = first && (!current || first.timestamp > Number(current.timestamp));
  const useListing = newerListing(snapshot, hourlyTime);
  const lastDay = daily.at(-1);
  let hero;
  if (useListing) {
    hero = { label: "本服最新挂单样本最低价", value: compactCoin(snapshot.price), detail: `采样时间 ${dateLabel(snapshot.time)}` };
  } else if (current || first) {
    hero = { label: "本服最近小时采样价", value: useFirst ? first.value : compactCoin(current.price), detail: `采样时间 ${dateLabel(hourlyTime)}` };
  } else if (lastDay) {
    hero = { label: "本服最近日采样价", value: compactCoin(lastDay.price), detail: `采样日期 ${lastDay.day}` };
  } else if (isStone) {
    hero = { label: "本服采样", value: "暂无报价样本" };
  }
  const stats = [];
  const sample = useFirst ? first.sample : current?.sample;
  if (useListing) {
    stats.push({ label: "挂单样本数", value: `${snapshot.count} 条` });
  } else if (sample != null && Number.isFinite(Number(sample))) {
    stats.push({ label: "本服小时样本数", value: numberFormat.format(sample) });
  }
  const comparison = [...latest.values()]
    .filter((row) => row.server !== server || (!useListing && !useFirst))
    .sort((a, b) => a.price - b.price);
  if (comparison.length > 1) {
    stats.push({ label: "跨服小时采样最低", value: compactCoin(comparison[0].price), detail: comparison[0].server });
    stats.push({ label: "跨服小时采样最高", value: compactCoin(comparison.at(-1).price), detail: comparison.at(-1).server });
  }
  const rows = comparison.map((row) => ({
    label: row.server,
    value: compactCoin(row.price),
    detail: `采样 ${dateLabel(row.timestamp)}`,
    highlighted: row.server === server,
  }));
  const useTenThousands = daily.some((row) => row.price >= 100_000_000);
  const chart = tradeChartPoints(daily).map((point) => ({ ...point, value: point.value / (useTenThousands ? 10_000 : 1) }));
  const source = "剑网3魔盒 · 跨服仅含国服，采样时间可能不同";
  const listingNote = useListing ? "挂单最多返回 15 条样本" : "";
  return {
    text: [
      `【交易行详情】${title}`, subtitle,
      hero && `${hero.label} ${hero.value} · ${hero.detail}`,
      ...stats.map(({ label, value }) => `${label} ${value}`),
      listingNote,
      equipment?.level && `装备品级 ${equipment.level}品`,
      ...(equipment?.stats ?? []).map(({ label, value }) => [label, value].filter(Boolean).join(" ")),
      ...(equipment?.effects ?? []).map((effect) => `特效 · ${effect}`),
      ...(drops.length ? ["额外掉落", ...drops.flatMap(dropText)] : []),
      ...rows.map(({ label, value, detail }) => `${label} ${value} · ${detail}（小时采样）`),
      chart.length > 1
        ? `近30天本服日采样 · ${compactCoin(daily[0].price)} → ${compactCoin(daily.at(-1).price)} · ${priceChange(chart)}`
        : "本服近30天日采样不足，暂未绘图。",
      source,
    ].filter(Boolean).join("\n"),
    card: {
      type: "交易行详情", title, subtitle, hero, stats, chart,
      chartTitle: "近 30 天 · 本服日采样价", chartSummary: priceChange(chart), chartUnit: useTenThousands ? "万金" : "金",
      icon: item?.icon ?? first?.icon, quality: item?.quality ?? first?.quality,
      description: drops.length ? item.description.split("\n").find(Boolean) : item?.description, comparison: rows, source, equipment, drops,
      tags: [server, item?.category, equipment?.level && `${equipment.level}品`, qualityLabels[item?.quality ?? first?.quality], `#${id}`].filter(Boolean),
      attributes: item?.durability ? [{ label: "最大耐久", value: String(item.durability) }] : [],
      note: [
        chart.length < 2 && "本服近 30 天日采样不足",
        listingNote,
      ].filter(Boolean).join(" · "),
    },
  };
}

export async function onlineRecords(roles) {
  const token = credential("JX3API_TOKEN");
  const ticket = credential("JX3API_TICKET");
  const access = { level: 1, ticket: true };
  const missing = [!token && "JX3API LV.1 Token", !ticket && "推栏 Ticket"].filter(Boolean);
  if (missing.length) throw new QueryError(roleProviderHint("角色在线", `还缺 ${missing.join(" 和 ")}`, access));
  const mainland = await getMainlandServers();
  const query = roles.filter(({ server }) => mainland.has(server));
  if (!query.length) return [];
  const response = await fetchJson("https://www.jx3api.com/role/online/status", {
    method: "POST",
    headers: { "Content-Type": "application/json", token },
    body: JSON.stringify({ query, ticket }),
  });
  const code = Number(response.code ?? response.status ?? 200);
  if (code !== 0 && code !== 200) {
    const reason = code === 401 || code === 403 ? "请维护者检查 Token 权限和推栏 Ticket" : "请核对区服、角色和推栏授权";
    throw new QueryError(roleProviderHint("角色在线", reason, access));
  }
  const records = response.data ?? response.detail;
  return Array.isArray(records) ? records.filter((record) => record && (!record.serverName || mainland.has(record.serverName))) : [];
}

export function loginStatus(value) {
  if ([true, 1, "1"].includes(value)) return "在线";
  if ([false, 0, "0"].includes(value)) return "离线";
  return "未知";
}

export async function roleOnline(server, name) {
  const [record] = await onlineRecords([{ server, name }]);
  if (!record) return "暂无这个角色的在线状态，请核对角色名和区服。";
  return [
    `【角色在线】${record.roleName || name} · ${record.serverName || server}`,
    `游戏 ${loginStatus(record.gameLogin)} · 推栏 ${loginStatus(record.appLogin)}`,
    "来源 JX3API",
  ].join("\n");
}

export async function readServerStatus(server) {
  const [response, mainland] = await Promise.all([fetchJson(new URL(serverStatusUrl)), getMainlandServers()]);
  if (!Array.isArray(response)) throw new QueryError("魔盒服况暂未返回有效数据，请稍后再试。");
  const records = new Map();
  for (const entry of response) {
    if (entry?.channel !== "zhcn_hd" || !mainland.has(entry.server_name) || (server && entry.server_name !== server)) continue;
    const time = Number(entry.maintain_time);
    const status = entry.connect_state === true ? 1 : entry.connect_state === false ? 0 : null;
    const record = { server: entry.server_name, zone: entry.zone_name, status, maintenance: time > 0 && time < 1e11 ? time : 0 };
    if (!records.has(record.server) || status !== null) records.set(record.server, record);
  }
  return [...records.values()];
}

export function serverStateLabel(status) {
  return status === 1 ? "已开服" : status === 0 ? "暂不可连接" : "未知";
}

export async function serverStatus(server) {
  const data = await readServerStatus(server);
  if (!data.length) return server ? `未找到「${server}」的开服状态，请核对区服全名。` : "暂无开服数据。";
  const rows = data.map((record) => ({
    label: record.server,
    value: serverStateLabel(record.status),
    detail: [record.zone, record.maintenance && `最近维护 ${dateLabel(record.maintenance)}`].filter(Boolean).join(" · "),
  }));
  const title = server ? rows[0].label : "全区开服";
  const source = "剑网3魔盒 · 国服正式服";
  return {
    text: [`【开服状态】${title}`, ...rows.map(({ label, value, detail }) => `${label} · ${value} · ${detail}`), source].join("\n"),
    card: { type: "开服状态", title, columns: ["区服", "当前状态"], rows, source },
  };
}

function appearanceGroupLabel(group, row) {
  if (["在售期", "出售期"].includes(group.name)) return "万宝楼在售";
  if (group.name === "公示期") return "万宝楼公示";
  const type = supplyTypes.get(Number(row.sale));
  return [group.name, type].filter(Boolean).join(" · ") || "记录";
}

export function formatAppearance(data, query) {
  if (!data || typeof data !== "object" || Array.isArray(data) || !data.name) {
    return `暂无「${query}」的外观价格记录，可以换个别名或用道具全名。`;
  }
  const groups = Array.isArray(data.list) ? data.list : [];
  const rows = groups.flatMap((group) => {
    if (!Array.isArray(group?.list)) return [];
    return group.list.filter((row) => row && row.value != null && row.value !== "")
      .slice(0, 2).map((row) => ({
        label: appearanceGroupLabel(group, row),
        value: `¥${row.value}`,
        detail: [row.server, row.date].filter(Boolean).join("  ·  "),
      }));
  }).slice(0, 8);
  const subtitle = data.alias && data.alias !== data.name ? `别名 ${data.alias}` : "";
  const hero = data.retail ? { label: "参考价", value: `¥${data.retail}` } : undefined;
  const note = rows.length ? "" : "暂无在售或区服报价记录。";
  return {
    text: [
      `【外观价格】${data.name}`,
      subtitle,
      hero && `${hero.label} ${hero.value}`,
      ...rows.map((row) => [row.label, row.value, row.detail].filter(Boolean).join("  ")),
      note,
      "来源 JX3API",
    ].filter(Boolean).join("\n"),
    card: { type: "外观价格", title: data.name, subtitle, hero, columns: ["记录类型", "人民币价格"], rows, note, source: "JX3API" },
  };
}

async function requestAppearance(server, name, token) {
  const url = new URL(appearanceUrl);
  url.search = new URLSearchParams({ name, server, token });
  const response = await fetchJson(url);
  const code = Number(response.code ?? response.status ?? 200);
  if (code === 401 || code === 403) throw new QueryError("外观数据 Token 无效或权限不足，请检查 JX3API LV.1 Token。");
  if (code === 404) return formatAppearance(null, name);
  if (code === 429) throw new QueryError("外观数据源查询次数受限，请稍后再试。");
  if (code !== 200 && code !== 0) throw new QueryError(`外观接口暂未返回有效结果（${code}），请稍后再试。`);
  const quote = formatAppearance(response.data ?? response.detail, name);
  if (!quote?.card) return quote;
  const publicQuote = await publicAppearance(quote.card.title).catch(() => null);
  if (!publicQuote?.card || normalizedName(publicQuote.card.title) !== normalizedName(quote.card.title)) return quote;
  return { ...quote, card: { ...quote.card, icon: publicQuote.card.icon, artwork: publicQuote.card.artwork } };
}

async function fetchPublicPage(path) {
  const response = await fetch(new URL(path, publicAppearanceSite), {
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error("public appearance page unavailable");
  return response.text();
}

function decodeAppearanceLabel(label) {
  return label.replace(/&(?:amp|quot|apos|lt|gt);/g, (character) => ({
    "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">",
  })[character]);
}

async function getAppearanceIndex() {
  if (appearanceIndex?.expires > Date.now()) return appearanceIndex.entries;
  const previous = appearanceIndex?.entries;
  const promise = fetchPublicPage("/all-appearances/").then((html) => {
    const links = /<a\s+href="(\/appearance\/[^/"?#]+\/)">([^<>]+)<\/a>/g;
    const entries = Array.from(html.matchAll(links), ([, path, text]) => {
      const name = decodeURIComponent(path.split("/")[2]);
      const label = decodeAppearanceLabel(text);
      return { path, name, label, terms: appearanceTerms(name, [label]) };
    });
    if (!entries.length) throw new Error("empty public appearance index");
    return entries;
  }).catch((error) => {
    if (previous) return previous;
    appearanceIndex = undefined;
    throw error;
  });
  appearanceIndex = { entries: promise, expires: Date.now() + 30 * minute };
  return promise;
}

export async function suggestAppearanceNames(query) {
  const entries = await getAppearanceIndex().catch(() => []);
  return rankAppearances(query, entries).filter(({ score }) => score < 60).slice(0, 3).map(({ label, name }) => label || name);
}

export async function matchAppearanceText(text) {
  const letters = (value) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const lines = text.split("\n").map(letters).filter(Boolean);
  const entries = await getAppearanceIndex();
  const found = new Map();
  const approximate = new Set();
  for (const { label, name } of entries) {
    for (const term of [name, label].map(letters)) {
      if (term.length >= 2 && lines.some((line) => line === term || (term.length >= 4 && line.includes(term)))) {
        found.set(name, Math.max(term.length, found.get(name) ?? 0));
      } else if (term.length >= 6 && lines.some((line) => line.length === term.length
        && term.split("").filter((character, index) => character !== line[index]).length === 1)) {
        approximate.add(name);
      }
    }
  }
  const exact = [...found.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
  return exact.length ? { names: exact, approximate: false } : { names: [...approximate].slice(0, 3), approximate: true };
}

export function formatPublicAppearance(html) {
  const dataBlocks = /<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  for (const [, block] of html.matchAll(dataBlocks)) {
    const data = JSON.parse(block);
    const product = (data["@graph"] ?? [data]).find((entry) => entry["@type"] === "Product");
    const offers = product?.offers;
    if (!product?.name || offers?.priceCurrency !== "CNY" || !Number.isFinite(Number(offers.lowPrice)) || Number(offers.lowPrice) <= 0) continue;

    const snapshot = html.match(/本页数据更新于\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)/)?.[1];
    if (!snapshot) throw new Error("public appearance snapshot is undated");
    const average = html.match(/30日均价\s*¥([\d,.]+)/)?.[1];
    const price = Number(offers.lowPrice).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
    const inStock = Number(offers.offerCount);
    const hero = { label: "全服在售最低价", value: `¥${price}` };
    const stats = [];
    if (Number.isInteger(inStock) && inStock > 0) stats.push({ label: "在售数量", value: `${inStock} 件` });
    if (average) stats.push({ label: "该站 30 日均价", value: `¥${numberFormat.format(Number(average.replace(/,/g, "")))}` });
    const source = `行情快照 ${snapshot} · JX3QAQ 数据站`;
    return {
      text: [
        `【外观价格】${product.name}`,
        `万宝楼${hero.label} ${hero.value}`,
        ...stats.map(({ label, value }) => `${label} ${value}`),
        source,
      ].join("\n"),
      card: {
        type: "外观价格", title: product.name, subtitle: "万宝楼行情快照", hero, stats, source,
        artwork: Array.isArray(product.image) ? product.image[0] : product.image,
      },
      appearanceSnapshot: { name: product.name, date: snapshot.slice(0, 10), price: Math.round(Number(offers.lowPrice) * 100) },
    };
  }
  throw new Error("public appearance has no valid offer");
}

export const yuan = (cents) => `¥${numberFormat.format(Number(cents) / 100)}`;

export function appearanceReleasePrice(name) {
  return cachedHistory("appearance-release\n" + name, dayMs, async () => {
    const result = await fetchJson(new URL(appearanceReleaseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goodsName: name }),
    });
    if (result?.code === "ERROR21001") return null;
    if (String(result?.code) !== "0") throw new Error("appearance release data unavailable");
    const { goodsName, priceNum } = result.data ?? {};
    if (typeof goodsName !== "string" || appearanceKey(goodsName) !== appearanceKey(name)) return null;
    if (typeof priceNum !== "number" && typeof priceNum !== "string") return null;
    const price = Number(priceNum);
    return Number.isFinite(price) && price > 0 ? Math.round(price * 100) : null;
  });
}

export function appearancePeriod(name) {
  return cachedHistory(`appearance\n${normalizedName(name)}`, 30 * minute, async () => {
    const url = new URL("/api/appearances/period-changes", publicAppearanceSite);
    url.searchParams.set("name", name);
    const result = await fetchJson(url).catch((error) => {
      if ([403, 404].includes(error.status)) return null;
      throw error;
    });
    if (!result?.name || normalizedName(result.name) !== normalizedName(name)) return [];
    const metric = result.metrics?.price;
    const end = dayTimestamp(metric?.as_of ?? result.as_of);
    const today = dayTimestamp(calendarDay());
    if (!end || end > today || end < today - 30 * dayMs / 1000 || !(Number(metric?.now) > 0)
      || !Number.isFinite(Number(metric.now))) return [];
    const points = new Map([[end, Number(metric.now) / 100]]);
    for (const key of ["d1", "d7", "d30"]) {
      const entry = metric.changes?.[key];
      const time = dayTimestamp(entry?.base_date);
      const value = Number(entry?.base) / 100;
      if (time >= end - 30 * dayMs / 1000 && time < end && Number.isFinite(value) && value > 0) points.set(time, value);
    }
    return [...points].sort(([a], [b]) => a - b).map(([time, value]) => ({ time, value }));
  });
}

async function getAppearanceGroups(name, limit = 6) {
  const url = new URL("/api/appearances/grouped", publicAppearanceSite);
  url.search = new URLSearchParams({ keyword: name, page: "1", page_size: String(limit), lowest_n: "4" });
  const response = await fetchJson(url).catch(() => null);
  return Array.isArray(response?.groups) ? response.groups.filter((row) => typeof row?.name === "string") : [];
}

function formatAppearanceGroup(found) {
  const { min_price: price, total_count: count, announce_min_price: announce, avg_price_30: average } = found;
  const hero = Number(price) > 0 ? { label: "全服在售最低价", value: yuan(price) } : undefined;
  const stats = [{ label: "在售数量", value: `${Number(count) || 0} 件` }];
  if (Number(announce) > 0) stats.push({ label: "公示最低价", value: yuan(announce) });
  if (Number(average) > 0) stats.push({ label: "30 日成交均价", value: yuan(average) });
  const source = `JX3QAQ · 万宝楼公开行情 · 查询于 ${calendarDay()}`;
  const subtitle = [found.category, found.display_name !== found.name && found.display_name].filter(Boolean).join(" · ");
  const listings = (Array.isArray(found.lowest_items) ? found.lowest_items : [])
    .filter((row) => Number(row.state) === 5 && Number(row.price) > 0).slice(0, 4)
    .map((row) => ({ value: yuan(row.price), detail: Number(row.deadline) > 0 ? `截止 ${dateLabel(row.deadline)}` : "" }));
  return {
    text: [`【外观价格】${found.name}`, subtitle, hero ? `${hero.label} ${hero.value}` : "暂无在售报价",
      ...stats.map(({ label, value }) => `${label} ${value}`), source].filter(Boolean).join("\n"),
    card: {
      type: "外观价格", title: found.name, subtitle, hero, stats, source, icon: found.thumb,
      artwork: Array.isArray(found.images) ? found.images[0] : undefined, listings,
    },
    appearanceName: found.name,
    appearanceSnapshot: hero ? { name: found.name, date: calendarDay(), price: Number(price) } : undefined,
  };
}

async function requestPublicAppearance(name) {
  const key = appearanceKey(name);
  const groups = await getAppearanceGroups(name, appearanceCandidateLimit);
  const matches = groups.filter((row) => [row.name, row.display_name].some((value) => typeof value === "string" && appearanceKey(value) === key));
  const direct = matches.find((row) => appearanceKey(row.name) === key) ?? (matches.length === 1 ? matches[0] : null);
  if (direct) return formatAppearanceGroup(direct);

  const candidates = groups.map((row) => ({ name: row.name, label: row.display_name, suggested: true }));
  const index = await getAppearanceIndex().catch(() => []);
  const exact = index.filter((entry) => entry.terms.includes(key));
  const entry = exact.find((entry) => appearanceKey(entry.name) === key) ?? (exact.length === 1 ? exact[0] : null);
  if (entry) {
    const group = groups.find((row) => row.name === entry.name)
      ?? (entry.name !== name ? (await getAppearanceGroups(entry.name)).find((row) => row.name === entry.name) : undefined);
    if (group) return formatAppearanceGroup(group);
    const archive = await fetchPublicPage(entry.path).then(formatPublicAppearance).catch(() => null);
    if (archive?.card) return archive;
  }
  return { text: `暂未找到「${name}」的可用外观报价。`, appearanceCandidates: candidates };
}

export const publicAppearance = (name) => cachedAppearance("", name, "");

export async function appearanceAskingPrice(name) {
  const groups = await getAppearanceGroups(name);
  const row = groups.find((group) => appearanceKey(group.name) === appearanceKey(name));
  const price = Number(row?.min_price);
  return Number.isSafeInteger(price) && price > 0 ? price : null;
}

export async function appearance(server, name, { approximate = true } = {}) {
  if (!appearanceKey(name)) return { text: "请发「外观 外观名或别名」。" };
  const token = server ? credential("JX3API_TOKEN") : "";
  const first = await cachedAppearance(server, name, token);
  if (!approximate) {
    if (!first?.card || appearanceKey(first.card.title) === appearanceKey(name)) return first;
    const exact = await publicAppearance(name);
    return exact?.card && appearanceKey(exact.card.title) === appearanceKey(name)
      ? exact : { text: `暂未找到「${name}」的可用外观报价。` };
  }
  if (first?.card && (!token || appearanceKey(first.card.title) === appearanceKey(name))) return first;
  const index = await getAppearanceIndex().catch(() => []);
  const fallback = token ? await publicAppearance(name).catch(() => null) : null;
  if (fallback?.card && !first?.card) return fallback;
  if (fallback?.card && appearanceKey(fallback.card.title) === appearanceKey(first.card.title)) return first;
  const ranked = rankAppearances(name, index, first?.appearanceCandidates ?? fallback?.appearanceCandidates);
  const best = ranked[0]?.score ?? Infinity;
  const relevant = ranked.filter(({ score }) => score < 60 && score <= best + 10);
  const candidates = relevant.length > 1 ? relevant : ranked.slice(0, 4);
  const suggested = first?.card ? { name: first.card.title, score: ranked.find((entry) => entry.name === first.card.title)?.score ?? best } : null;
  const choices = suggested ? [suggested] : candidates.slice(0, 4);
  for (const candidate of choices) {
    const reply = suggested ? first : await cachedAppearance(server, candidate.name, token).catch(() => null);
    if (!reply?.card || appearanceKey(reply.card.title) !== appearanceKey(candidate.name)) continue;
    const others = candidates.filter(({ name }) => appearanceKey(name) !== appearanceKey(candidate.name));
    if (others.length < 3 && candidate.score < 60) {
      const related = rankAppearances(candidate.label || candidate.name, index);
      const seen = new Set([candidate.name, ...others.map(({ name }) => name)]);
      others.push(...related.filter(({ name, score }) => !seen.has(name) && score < 60));
    }
    return { ...reply, appearanceMatch: { query: name, alternatives: others.slice(0, appearanceCandidateLimit),
      weaker: candidate.score >= 60 } };
  }
  return relevant.length ? { ...first, appearanceMatch: { query: name, alternatives: relevant, weaker: false } } : first;
}

function cachedAppearance(server, name, token) {
  const key = `${server}\n${appearanceKey(name)}`;
  const cached = quotes.get(key);
  if (cached?.expires > Date.now() && cached.token === token) return cached.result;
  const result = token ? requestAppearance(server, name, token) : requestPublicAppearance(name).then((reply) => (
    server && reply?.card
      ? { ...reply, text: `${reply.text}\n${server}区服报价需配置 JX3API Token。`,
        card: { ...reply.card, note: `${server}区服报价需配置 JX3API Token。` } }
      : reply
  ));
  const entry = {
    token,
    expires: Date.now() + 5 * minute,
    result: result.catch((error) => {
      if (quotes.get(key) === entry) quotes.delete(key);
      throw error;
    }),
  };
  quotes.delete(key);
  quotes.set(key, entry);
  if (quotes.size > 128) quotes.delete(quotes.keys().next().value);
  return entry.result;
}

export function queryErrorReply(error) {
  return error instanceof QueryError ? error.message : "剑网3数据源暂时无法访问，请稍后再试。";
}
