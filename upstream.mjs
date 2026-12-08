import { credential, roleProviderHint } from "./config.mjs";
import { fetchJson, getMainlandServers, getMarketGateways, officialMarketOrigin, suggestAppearanceNames } from "./game.mjs";
import { appearanceKey, appearanceTerms } from "./appearance-search.mjs";

const marketOrigin = "https://jx3qaq.cn";
const gameOrigin = "https://www.jx3api.com";
const boxOrigin = "https://node.jx3box.com";
const dateTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

export const money = (cents) => `¥${number.format(Number(cents) / 100)}`;
const dateLabel = (timestamp) => dateTime.format(new Date(Number(timestamp) * 1000));

function endpoint(origin, path, params = {}) {
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  return url;
}

let goldPromise;
let goldExpires = 0;
const serverCache = new Map();
const serverAliases = new Map([
  ["双梦", "梦江南"],
  ["双梦镇", "梦江南"],
  ["念破", "破阵子"],
  ["唯满侠", "唯我独尊"],
  ["华乾", "乾坤一掷"],
  ["姨妈", "斗转星移"],
  ["纵月", "天鹅坪"],
  ["煎蛋", "剑胆琴心"],
  ["七合一", "幽月轮"],
  ["绝代", "绝代天骄"],
  ["龙虎", "龙争虎斗"],
  ["青梅煮酒", "飞龙在天"],
  ["有人赴约", "眉间雪"],
  ["万象长安", "山海相逢"],
]);

export async function resolveServer(name, { allowJx3Api = true } = {}) {
  const input = name?.normalize("NFKC").trim();
  if (!input || input.length > 20) return null;
  const mainland = await getMainlandServers();
  const direct = mainland.has(input) ? input : serverAliases.get(input);
  if (mainland.has(direct)) return direct;
  const remembered = serverCache.get(input);
  if (remembered?.expires > Date.now()) return mainland.has(remembered.value) ? remembered.value : null;
  if (!allowJx3Api) return null;
  const response = await fetchJson(endpoint(gameOrigin, "/server/search", { server: input }));
  const found = (response.data ?? response.detail)?.server;
  const resolved = mainland.has(found) ? found : serverAliases.get(found);
  const value = mainland.has(resolved) ? resolved : null;
  serverCache.set(input, { value, expires: Date.now() + (value ? 6 * 60 : 3) * 60_000 });
  if (serverCache.size > 256) serverCache.delete(serverCache.keys().next().value);
  return value;
}

function rowsReply(type, title, columns, rows, source, options = {}) {
  return {
    text: [`【${type}】${title}`, ...rows.map((row) => [row.label, row.value, row.detail].filter(Boolean).join(" · ")), source].join("\n"),
    card: { type, title, columns, rows, source, ...options },
  };
}

async function officialGoldPrice(server) {
  const gateway = (await getMarketGateways()).get(server);
  if (!gateway) return null;
  const response = await fetchJson(endpoint(officialMarketOrigin, "/api/buyer/goods/list", {
    ...gateway, goods_type: 1, page: 1, size: 5, "sort[single_count_price]": 0,
  }));
  const data = response.data;
  if (response.code !== 1 || !Array.isArray(data?.list)) return null;
  const rows = data.list.filter((item) => Number(item.state) === 5
    && item.server_name === server && Number(item.single_count_price) > 0 && Number(item.remain_unit_count) > 0)
    .map((item, index) => ({
      label: `第 ${index + 1} 档 · 每份 ${number.format(item.single_unit_size)} 金`,
      value: `${number.format(item.single_count_price)} 金/元`,
      detail: `${money(item.single_unit_price)} / 份 · 剩余 ${number.format(item.remain_unit_count)} 份`,
    }));
  const source = `万宝楼官方在售 · ${dateTime.format(new Date())} 查询`;
  if (!rows.length) return data.total_record === 0 || data.total_record === "0" ? `万宝楼官方目前暂无 ${server} 的金币寄售。` : null;
  return rowsReply("万宝楼金价", server, ["官方在售 · 按金/元排序", "兑换比例"], rows, source);
}

export async function goldPrice(server) {
  const official = await officialGoldPrice(server).catch(() => null);
  if (official) return official;

  const token = credential("JX3API_TOKEN");
  if (token) {
    const result = await fetchJson(endpoint(gameOrigin, "/trade/demon", { server, limit: 1, token })).catch(() => null);
    const record = dataRows(result?.data ?? result?.detail)[0];
    if (record?.date) {
      const labels = { tieba: "贴吧", wanbaolou: "万宝楼", dd373: "DD373", uu898: "UU898", "5173": "5173", "7881": "7881" };
      const current = Object.entries(labels).flatMap(([key, label]) => {
        const value = record[key];
        return value != null && value !== "" && value !== 0 ? [{ label, value: String(value), detail: record.date }] : [];
      });
      if (current.length) return rowsReply("金价行情", server, ["渠道 / 日期", "来源报价"], current, "JX3API · 最近一条各平台报价");
    }
  }
  if (!goldPromise || goldExpires < Date.now()) {
    goldExpires = Date.now() + 10 * 60_000;
    goldPromise = fetchJson("https://spider2.jx3box.com/api/spider/gold/trend").catch((error) => {
      goldPromise = undefined;
      throw error;
    });
  }
  const data = await goldPromise;
  const rows = Object.entries(data?.[server] ?? {}).flatMap(([key, series]) => {
    const last = Array.isArray(series) ? series.at(-1) : null;
    if (!last?.date || !Number.isFinite(Number(last.average))) return [];
    return [{ label: key === "WBL" ? "万宝楼" : key, value: number.format(last.average), detail: last.date }];
  });
  return rows.length
    ? rowsReply("金价历史", server, ["渠道 / 日期", "均值 金/元"], rows, "剑网3魔盒 · 官方当前报价暂不可用，展示各渠道最后一日")
    : `暂无「${server}」的金价数据。`;
}

export async function daily(mode = "日常") {
  const result = await fetchJson(endpoint(gameOrigin, "/active/calendar", { num: 0 }));
  const data = result.data ?? result.detail;
  if (!data?.date) return "今日日历暂不可用。";
  const pvp = [["战场", data.battle], ["矿车", data.orecar]];
  const pve = [["大战", data.war], ["茶馆声望", data.school], ["秘境卡片", data.card],
    ["本周团队秘境", data.weekly?.raid], ["本周协作", data.weekly?.conn]];
  const values = mode === "PVP" ? pvp : mode === "PVE" ? pve : [...pve, ...pvp];
  const rows = values.filter(([, value]) => value?.length).map(([label, value]) => ({
    label, value: "", detail: Array.isArray(value) ? value.join("、") : String(value),
  }));
  return rowsReply(mode === "日常" ? "剑网3活动日历" : `${mode} 日历`, data.date, ["活动", ""], rows, "JX3API · 活动日历");
}

export async function adventureGuide(name) {
  const data = await fetchJson(endpoint(boxOrigin, "/serendipities", { name, client: "std", per: 5 }));
  const entries = Array.isArray(data?.list) ? data.list : [];
  if (!entries.length) return `魔盒暂无「${name}」的奇遇条目。`;
  const found = entries.find((row) => row.szName === name) ?? entries[0];
  const prerequisite = String(found.szFront || "").replace(/\\+n/g, "\n").split("\n").map((text) => text.trim()).filter(Boolean);
  return [
    `【奇遇百科】${found.szName}`,
    ...(prerequisite.length ? prerequisite : ["资料源暂未列出触发前置。"]),
    `来源 剑网3魔盒 · 物品档案 ${found.dwID}`,
  ].join("\n");
}

export async function trialDamage(args) {
  const floor = Number(args.join("").normalize("NFKC").match(/^(?:第)?([0-9]{1,3})(?:层)?$/)?.[1]);
  if (!Number.isInteger(floor) || floor < 1 || floor > 120) {
    return "请发「试炼秒伤 20」查询指定层的通关和完美秒伤。";
  }

  const type = "试炼秒伤";
  const token = credential("JX3API_TOKEN");
  const accessHint = (problem) => roleProviderHint(type, problem, { level: 1 });
  if (!token) return accessHint();

  let response;
  try {
    response = await fetchJson(endpoint(gameOrigin, "/trial/bosses", { floor }), { headers: { token }, redirect: "error" });
  } catch (error) {
    if ([401, 403].includes(error.status)) return accessHint("令牌无效或权限不足");
    return "试炼秒伤数据源暂不可用，请稍后再查。";
  }
  const status = Number(response?.status);
  if ([401, 403].includes(status)) return accessHint("令牌无效或权限不足");
  const noData = `当前赛季暂无第 ${floor} 层的秒伤数据。`;
  if ([400, 404, 422].includes(status)) return noData;
  if (status !== 200) return "试炼秒伤数据源暂不可用，请稍后再查。";
  const data = response.detail;
  if (data?.floor != null && Number(data.floor) !== floor) return noData;
  const metric = (value) => (typeof value === "number" || typeof value === "string")
    && Number.isFinite(Number(value)) && Number(value) > 0 ? number.format(value) : "—";
  const bosses = (Array.isArray(data?.bosses) ? data.bosses : []).flatMap((entry) => {
    if (typeof entry?.boss !== "string" || !entry.boss.trim()) return [];
    return [{
      label: entry.boss.trim(), hp: metric(entry.hp), clear: metric(entry.clearDps), perfect: metric(entry.perfectDps),
    }];
  });
  if (!bosses.some(({ clear, perfect }) => clear !== "—" || perfect !== "—")) return noData;
  const season = (typeof data.season === "string" && data.season.trim()) || "当前赛季";
  const rows = bosses.map(({ label, hp, clear, perfect }) => ({
    label, detail: `气血 ${hp} · 通关 ${clear}`, value: perfect,
  }));
  const title = `第 ${floor} 层 · ${season}`;
  const source = "JX3API · 理论秒伤，实战受首领机制影响";
  const note = bosses.some(({ hp, clear, perfect }) => [hp, clear, perfect].includes("—")) ? "— 表示上游未提供数值" : "";
  return {
    text: [`【${type}】${title}`, ...rows.map(({ label, detail, value }) => `${label} · ${detail} · 完美 ${value}`), note, source]
      .filter(Boolean).join("\n"),
    card: { type, title, columns: ["首领 / 气血 / 通关秒伤", "完美秒伤"], rows, note, source },
  };
}

const protectedFeatures = {
  角色奇遇: { path: "/event/records", params: { full: 0 } },
  近期奇遇: { path: "/event/recent", params: { limit: 8 } },
  名剑战绩: { path: "/arena/recent", ticket: true, params: { mode: 33 } },
  名剑排行: { path: "/arena/awesome", ticket: true, params: { mode: 33, limit: 8 } },
  百战: { path: "/monster/forward", level: 2 },
};

function dataRows(data) {
  if (Array.isArray(data)) return data;
  for (const key of ["rows", "list", "history", "records", "data", "items"]) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return [];
}

export async function protectedGameQuery(command, server, name) {
  const feature = protectedFeatures[command];
  const token = credential("JX3API_TOKEN");
  const ticket = feature.ticket ? credential("JX3API_TICKET") : "";
  if (!token || (feature.ticket && !ticket)) return `${command}需要 JX3API LV.${feature.level ?? 1} Token${feature.ticket ? " 和推栏 Ticket" : ""}，当前尚未配齐。`;
  const result = await fetchJson(endpoint(gameOrigin, feature.path, { server, name, token, ticket, ...feature.params }));
  const code = Number(result.code ?? result.status ?? 200);
  if (code !== 200 && code !== 0) return `${command}查询失败（${code}），请核对凭据、区服及角色名。`;
  const data = result.data ?? result.detail;
  const rows = dataRows(data).slice(0, 8).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const label = entry.event ?? entry.luck ?? entry.name ?? entry.roleName ?? entry.kungfu ?? entry.bossName ?? entry.boss ?? entry.mapName;
    const timestamp = entry.time ?? entry.timestamp ?? entry.startTime;
    const fields = [
      entry.rankNum ? `第 ${entry.rankNum} 名` : "",
      entry.index ? `第 ${entry.index} 层` : "",
      entry.event ? entry.name ?? entry.role : entry.forceName ?? entry.server,
      entry.won == null ? "" : entry.won ? "胜" : "负",
      entry.matchScore ?? entry.totalMmr ?? entry.score ?? entry.grade ?? entry.level,
      Number(timestamp) > 1e9 ? dateLabel(timestamp) : "",
    ].filter((value) => typeof value === "number" || typeof value === "string" && value.length > 0);
    return label || fields.length ? [[label, ...fields].filter(Boolean).join(" · ")] : [];
  });
  return rows.length
    ? [`【${command}】${[server, name].filter(Boolean).join(" ")}`, ...rows, "来源 JX3API"].join("\n")
    : `${command}暂无可展示的记录。`;
}

async function marketPage({ sect, budget, shape, apps, sort = "deadline" }, limit) {
  const maxPrice = budget === undefined ? undefined : Math.round(budget * 100);
  const url = endpoint(marketOrigin, "/api/roles/search", {
    sect, shape, max_price: maxPrice, apps: apps?.join(","), app_mode: apps?.length ? "all" : undefined,
    status: "on_sale", sort, page: 1, page_size: limit,
  });
  const [response, mainland] = await Promise.all([fetchJson(url), getMainlandServers()]);
  if (!Array.isArray(response?.items)) throw new Error("invalid market results");
  return response.items.filter((item) => /^[\d]{12,22}$/.test(String(item.consignment_id))
    && mainland.has(item.server_name) && (!sect || item.sect === sect) && (!shape || item.shape === shape)
    && Number(item.price) > 0 && (maxPrice === undefined || Number(item.price) <= maxPrice)
    && Number(item.state) === 5);
}

export function searchListings(sect, budget, shape, limit = 5) {
  return marketPage({ sect, budget, shape }, limit);
}

export function describeListing(item) {
  const title = [item.sect, item.shape, item.server_name].filter(Boolean).join(" · ");
  return { label: title, value: money(item.price), detail: `商品 ${item.consignment_id}` };
}

async function marketLookOptions(word) {
  const key = appearanceKey(word);
  if (!key) return [];
  const response = await fetchJson(endpoint(marketOrigin, "/api/roles/appearance-options", { keyword: word, limit: 25 }));
  if (!Array.isArray(response?.items)) throw new Error("invalid appearance options");
  const entries = response.items.filter((entry) => typeof entry.name === "string" && entry.name && !entry.name.includes(","));
  const title = entries.find(({ name }) => appearanceKey(name) === key);
  if (title) return [title];
  const exact = entries.filter(({ name, abbr }) => appearanceTerms(name, [abbr]).includes(key));
  if (exact.length) return exact;
  return entries.filter(({ name, abbr }) => [name, abbr].some((value) => typeof value === "string" && appearanceKey(value).includes(key)));
}

async function officialListing(id) {
  const response = await fetchJson(endpoint(officialMarketOrigin, "/api/buyer/goods/list", {
    goods_type: 2, consignment_id: id, page: 1, size: 5,
  }), {}, { timeout: 1800, retryTimeout: 1700 });
  if (response.code !== 1 || !Array.isArray(response.data?.list)) throw new Error("invalid official listing response");
  return response.data.list.find(({ consignment_id: value }) =>
    value === id || Number.isSafeInteger(value) && String(value) === id);
}

function marketRoleRow({ item, matched }, official, summary, labels) {
  const { label, value, detail } = describeListing(item);
  const attrs = official?.attrs;
  const count = Number(item.details_count);
  const stat = (name, amount) => Number(amount) > 0 ? `${name} ${number.format(Number(amount))}` : "";
  const info = [stat("资历", attrs?.role_experience_point) || "资历未提供", stat("装分", attrs?.role_equipment_point ?? item.equipment_point),
    stat("等级", attrs?.role_level), item.camp, stat("收录外观", count)].filter(Boolean).join(" · ");
  const selected = new Set(matched);
  const found = matched.map((name) => {
    const short = labels.get(name);
    return short && short !== name ? `${short}（${name}）` : name;
  });
  const highlights = (Array.isArray(summary?.appearances) ? summary.appearances : [])
    .filter((look) => look?.name && !selected.has(look.name)).slice(0, 6).map((look) => look.display_name || look.name);
  const collection = [stat("发型", attrs?.role_hair_count), stat("成衣", attrs?.role_garment_count),
    stat("披风", attrs?.role_cloak_count)].filter(Boolean).join(" · ");
  const crawled = Number(item.crawled_ts);
  const sample = Number.isFinite(crawled) && crawled > 0 && crawled < 1e11 ? `采样 ${dateLabel(crawled)}` : "";
  return { label, value, detail: [detail, sample].filter(Boolean).join(" · "), info, found, highlights, collection };
}

function marketAppearanceSummaries(ids) {
  return fetchJson(endpoint(marketOrigin, "/api/roles/appearance-summaries"), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
  }).catch(() => ({}));
}

function marketReply(type, title, filters, rows, source) {
  const text = [`【${type}】${title}`, ...rows.map((row) => [
    `${row.label} · ${row.value}`, row.info,
    row.found.length && `筛中 ${row.found.join("、")}`,
    row.highlights.length ? `外观 ${row.highlights.join("、")}` : row.collection && `外观收集 ${row.collection}`,
    row.detail,
  ].filter(Boolean).join("\n")), source].join("\n\n");
  return { text, card: { type, title, filters, rows, source } };
}

export async function marketListing(id) {
  const official = await officialListing(id).catch(() => null);
  if (official === null) return "万宝楼官方查询暂不可用，请稍后再试。";
  if (!official || !(await getMainlandServers()).has(official.server_name)) {
    return `未找到寄售编号「${id}」的国服角色，请核对编号及商品是否仍在寄售。`;
  }
  const state = { 3: "公示中", 5: "在售" }[Number(official.state)];
  const price = Number(official.single_unit_price);
  if (!state || !(price > 0 && Number.isSafeInteger(price))) return `寄售编号「${id}」暂无公开报价，请以万宝楼显示为准。`;
  const attrs = official.attrs;
  const item = { consignment_id: id, server_name: official.server_name, price,
    sect: attrs?.role_sect, shape: attrs?.role_shape, camp: attrs?.role_camp };
  const summaries = await marketAppearanceSummaries([id]);
  const row = marketRoleRow({ item, matched: [] }, official, summaries?.[id], new Map());
  const source = row.highlights.length ? "万宝楼官方报价 · 外观摘要来自 JX3QAQ" : "万宝楼官方 · 以商品实时状态为准";
  return marketReply("万宝楼寄售详情", state, [state], [row], source);
}

export async function marketSearch({ sect, budget, shape, looks }) {
  const groups = await Promise.all(looks.map(marketLookOptions));
  const missing = groups.findIndex((entries) => !entries.length);
  if (missing >= 0) {
    const input = looks[missing];
    const hints = await suggestAppearanceNames(input);
    return `没识别到外观「${input}」。${hints.length ? `你可能想查 ${hints.join("、")}。` : "试试游戏内全名或常用简称。"}\n示例 万宝楼 纯阳 成男 五红 80000`;
  }
  if (groups.reduce((count, options) => count * options.length, 1) > 24) {
    const ambiguous = groups.reduce((largest, group) => group.length > largest.length ? group : largest, []);
    return `外观范围太宽，请指定款式，例如 ${ambiguous.slice(0, 4).map(({ name }) => name).join("、")}。`;
  }
  const combinations = groups.reduce((lists, options) => lists.flatMap((list) => options.map(({ name }) => [...list, name])), [[]]);
  const labels = new Map(groups.flat().map(({ name, abbr }) => [name, abbr]));
  const byId = new Map();
  for (let offset = 0; offset < combinations.length; offset += 4) {
    await Promise.all(combinations.slice(offset, offset + 4).map(async (apps) => {
      const rows = await marketPage({ sect, budget, shape, apps: [...new Set(apps)], sort: "price_asc" }, 10);
      for (const item of rows) {
        const id = String(item.consignment_id);
        const existing = byId.get(id);
        if (existing) existing.matched = [...new Set([...existing.matched, ...apps])];
        else byId.set(id, { item, matched: apps });
      }
    }));
  }
  const filters = [sect, shape, ...looks, budget && `≤ ¥${number.format(budget)}`].filter(Boolean);
  const title = filters.join(" · ") || "国服角色";
  const selected = [...byId.values()].sort((a, b) => a.item.price - b.item.price || String(a.item.consignment_id).localeCompare(String(b.item.consignment_id))).slice(0, 5);
  if (!selected.length) return `暂未找到符合「${title}」的在售样本。外观条件需要同时满足，可去掉一项或提高预算再查。`;
  const ids = selected.map(({ item }) => String(item.consignment_id));
  const [official, summaries] = await Promise.all([
    Promise.all(ids.map((id) => officialListing(id).catch(() => undefined))),
    marketAppearanceSummaries(ids),
  ]);
  const rows = selected.map((entry, index) => marketRoleRow(entry, official[index], summaries?.[ids[index]], labels));
  return marketReply("万宝楼在售", title, filters, rows, "JX3QAQ 在售采样 · 资历来自万宝楼 · 以商品实时状态为准");
}
