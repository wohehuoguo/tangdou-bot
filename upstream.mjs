import { credential } from "./config.mjs";
import { fetchJson, getMainlandServers, getMarketGateways, officialMarketOrigin } from "./game.mjs";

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

export async function searchListings(sect, budget, shape, limit = 5) {
  const url = endpoint(marketOrigin, "/api/roles/search", {
    sect, shape, max_price: Math.round(budget * 100), status: "on_sale", sort: "deadline", page: 1, page_size: limit,
  });
  const [response, mainland] = await Promise.all([fetchJson(url), getMainlandServers()]);
  if (!Array.isArray(response?.items)) throw new Error("invalid market results");
  return response.items.filter((item) => /^[\d]{12,22}$/.test(String(item.consignment_id))
    && mainland.has(item.server_name) && item.sect === sect && (!shape || item.shape === shape)
    && Number(item.price) > 0 && Number(item.price) <= budget * 100
    && Number(item.state) === 5);
}

export function describeListing(item) {
  const title = [item.sect, item.shape, item.server_name].filter(Boolean).join(" · ");
  return { label: title, value: money(item.price), detail: `商品 ${item.consignment_id}` };
}

export async function marketSearch(sect, budget, shape) {
  const items = await searchListings(sect, budget, shape);
  return items.length
    ? rowsReply("万宝楼在售", `${[sect, shape].filter(Boolean).join(" · ")} · ¥${number.format(budget)}以内`,
      ["角色 / 商品编号", "在售价"], items.map(describeListing), "JX3QAQ · 公开在售采样，以万宝楼实际状态为准")
    : "这个门派和预算下暂时没有匹配的在售样本。";
}
