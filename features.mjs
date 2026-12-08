import { appearance, appearancePeriod, appearanceReleasePrice, dayTimestamp, getMainlandServers, loginStatus, onlineRecords, priceChange, publicAppearance, yuan } from "./game.mjs";
import { aliasKey, calendarDay, changeChat, chatState, mayManage, memberKey } from "./state.mjs";
import { resolveServer } from "./upstream.mjs";
import { appearanceChoicePageSize } from "./appearance-search.mjs";

const maxName = 60;

export function effectiveName(context, name) {
  return chatState(context).looks?.[aliasKey(name)] ?? name;
}

export async function canonicalServer(context, name, options) {
  return resolveServer(chatState(context).aliases?.[aliasKey(name)] ?? name, options);
}

export async function channelSettings(command, args, context) {
  if (!context) return "请在 QQ 群聊或私聊中使用。";
  const current = chatState(context);
  if (command === "默认区服" && !args.length) {
    if (!current.server) return "尚未设置。发 设置默认区服 双梦。";
    const server = await resolveServer(current.server);
    return server ? `当前默认区服是 ${server}。` : "当前保存的区服不在国服服表。发 设置默认区服 双梦 重新设置。";
  }
  if (command === "服务器别名" && !args.length) {
    const aliases = await Promise.all(Object.entries(current.aliases ?? {}).map(async ([alias, name]) => {
      const server = await resolveServer(name).catch(() => null);
      return server ? `${alias.slice(6)} → ${server}` : "";
    }));
    const saved = aliases.filter(Boolean);
    return ["支持常用区服别名，例如 双梦 → 梦江南、念破 → 破阵子。", ...saved, "添加方式 服务器别名 我的简称 区服"].join("\n");
  }
  if (!mayManage(context)) return "请群主或管理员修改本群的区服设置。";
  if (command === "默认区服" && args.length === 1 && ["清除", "取消"].includes(args[0])) {
    changeChat(context, (chat) => delete chat.server);
    return "已清除当前会话的默认区服。";
  }
  if (command === "默认区服" && args.length === 1) {
    const server = await canonicalServer(context, args[0]);
    if (!server) return `未找到国服区服「${args[0]}」。`;
    changeChat(context, (chat) => { chat.server = server; });
    return `默认区服已设为 ${server}。现在可以发 交易行 五行石 或 开服。`;
  }
  if (command === "服务器别名" && args.length === 2 && args[0].length <= 20) {
    const [alias, target] = args;
    if (alias === "删除") {
      const key = aliasKey(target);
      if (!current.aliases?.[key]) return "没有这个自定义区服别名。";
      changeChat(context, (chat) => delete chat.aliases[key]);
      return `已删除区服别名「${target}」。`;
    }
    const [server, builtIn] = await Promise.all([canonicalServer(context, target), resolveServer(alias)]);
    if (!server) return `未找到国服区服「${target}」。`;
    if (builtIn && builtIn !== server) return `「${alias}」已指向 ${builtIn}。`;
    changeChat(context, (chat) => { (chat.aliases ??= {})[aliasKey(alias)] = server; });
    return `已保存本会话区服别名 ${alias} → ${server}。`;
  }
  return "可发 设置默认区服 双梦 或 服务器别名 我的简称 双梦。";
}

function rememberAppearance(context, snapshot, track = false) {
  if (!context || !snapshot) return;
  const { name, date, price } = snapshot;
  context.store.update((state) => {
    const key = aliasKey(name);
    const item = state.history[key] ??= { name, days: {} };
    if (date && Number(price) > 0) item.days[date] = price;
    const oldest = calendarDay(Date.now() - 90 * 86_400_000);
    for (const day of Object.keys(item.days)) if (day < oldest) delete item.days[day];
    if (track) item.trackUntil = Date.now() + 90 * 86_400_000;
  });
}

export function observeAppearance(context, result) {
  rememberAppearance(context, result?.appearanceSnapshot);
}

export async function refreshAppearances(store) {
  const now = Date.now();
  const pending = Object.values(store.read().history).filter((item) =>
    item.trackUntil > now && !item.days[calendarDay(now)] && !(item.retryAfter > now)).slice(0, 4);
  await Promise.allSettled(pending.map(async (item) => {
    try {
      const result = await publicAppearance(item.name);
      rememberAppearance({ store }, result.appearanceSnapshot);
    } finally {
      store.update((state) => { state.history[aliasKey(item.name)].retryAfter = now + 60 * 60_000; });
    }
  }));
}

async function appearanceTrend(quote, context) {
  const name = quote?.appearanceName ?? quote?.appearanceSnapshot?.name ?? quote?.card?.title;
  if (!name) return null;
  const track = context && !quote.appearanceMatch?.weaker;
  if (track) rememberAppearance(context, quote.appearanceSnapshot ?? { name }, true);
  const published = await appearancePeriod(name).catch(() => []);
  const chartUnit = "人民币元";
  const today = calendarDay();
  const earliest = calendarDay(Date.now() - 29 * 86_400_000);
  const observed = new Map(Object.entries(context?.store.read().history[aliasKey(name)]?.days ?? {}));
  if (quote.appearanceSnapshot) observed.set(quote.appearanceSnapshot.date, quote.appearanceSnapshot.price);
  const samples = [...observed].sort().flatMap(([day, cents]) => {
    const time = dayTimestamp(day);
    const value = Number(cents) / 100;
    return time && day >= earliest && day <= today && Number.isFinite(value) && value > 0 ? [{ time, value }] : [];
  });
  if (published.length >= 2) return {
    name, chart: published, chartUnit, chartTitle: "成交均价 · 近 30 天快照", chartSummary: priceChange(published),
    chartCaption: "JX3QAQ · 各点为当日的近 30 天成交均价 · 虚线表示缺少日数据",
    rowsTitle: "30 天成交均价",
    latestAverage: published.at(-1).value,
  };
  return {
    name, chart: samples, chartUnit, chartTitle: "近 30 天 · 最低在售价日采样", chartSummary: priceChange(samples),
    chartCaption: "糖豆包 · 万宝楼全服最低在售价 · 虚线表示缺少日数据",
    rowsTitle: "最低在售价",
    missing: samples.length < 2 ? (track ? "走势数据不足，已开启日采样，满两天有效报价后出图。" : "外观走势暂缺足够的历史点。") : "",
  };
}

function describeAppearanceTrend(trend) {
  if (trend.missing) return trend.missing;
  const chart = trend.chart;
  return `${trend.chartTitle} · ${calendarDay(chart[0].time * 1000)} 至 ${calendarDay(chart.at(-1).time * 1000)} · ${trend.chartSummary}`;
}

export async function addAppearancePriceDetails(context, reply) {
  if (!reply?.card) return reply;
  const [trend, releasePrice] = await Promise.all([
    appearanceTrend(reply, context),
    appearanceReleasePrice(reply.card.title).catch(() => undefined),
  ]);
  const { chart, chartUnit, chartTitle, chartCaption, chartSummary, latestAverage, missing } = trend;
  const original = releasePrice ? yuan(releasePrice) : releasePrice === null ? "暂无记录" : "暂不可查";
  const stats = [{ label: "发行原价", value: original }, ...(reply.card.stats ?? [])];
  if (latestAverage && !stats.some(({ label }) => label.includes("均价"))) {
    stats.push({ label: "30 日成交均价", value: yuan(Math.round(latestAverage * 100)) });
  }
  return {
    ...reply,
    text: [reply.text, "发行原价 " + original + (releasePrice ? "（爱剑三）" : ""), describeAppearanceTrend(trend)].join("\n"),
    card: {
      ...reply.card, stats, chart, chartUnit, chartTitle, chartCaption, chartSummary,
      source: [reply.card.source, releasePrice && "原价 爱剑三"].filter(Boolean).join(" · "),
      note: [reply.card.note, missing].filter(Boolean).join(" · "),
    },
  };
}

export function addAppearanceOptions(reply, server, { trend = false, page = 1 } = {}) {
  if (!reply?.appearanceMatch) return reply;
  const { query, alternatives, weaker } = reply.appearanceMatch;
  const pages = Math.ceil(alternatives.length / appearanceChoicePageSize);
  if (pages && (page < 1 || page > pages)) return { text: `外观候选共 ${pages} 页，发「上一页」或「下一页」翻页。` };
  const start = (page - 1) * appearanceChoicePageSize;
  const visible = alternatives.slice(start, start + appearanceChoicePageSize);
  const lead = weaker ? `「${query}」相似度较低，请核对下面的外观名`
    : reply.card ? `「${query}」的最接近结果` : `「${query}」的近似外观`;
  const pageHint = pages > 1 ? ` 第 ${page}/${pages} 页 · 共 ${alternatives.length} 项，可发「上一页」或「下一页」。` : "";
  const question = visible.length ? `${reply.card ? "还想查其他近似结果吗？" : ""}回复序号选择。${pageHint}`
    : "想查其他外观？发「外观 关键词」。";
  const labels = visible.map(({ name, label }, index) => `${index + 1}. ${name}${label && label !== name ? `（${label}）` : ""}`);
  const selections = visible.map(({ name }) => trend
    ? { command: "外观走势", args: [name], exactAppearance: true }
    : { command: "外观", server, name, exactAppearance: true });
  const pageContext = pages > 1 ? (trend
    ? { command: "外观走势", args: [query], page, pages }
    : { command: "外观", server, name: query, page, pages }) : undefined;
  return {
    ...reply,
    text: [lead, reply.text, question, ...labels].filter(Boolean).join("\n"),
    card: reply.card ? { ...reply.card, appearanceOptions: { lead, question, labels } } : undefined,
    selections, pageContext,
  };
}

export async function appearanceFeatures(command, args, context, _settings, exactAppearance = false, { page } = {}) {
  if (command === "提交外观别名") {
    if (!context) return "请在 QQ 会话中提交别名。";
    if (args.length < 2 || args[0].length > 24) return "用法 提交外观别名 我的简称 外观全名";
    const [alias, ...fullName] = args;
    const found = await publicAppearance(fullName.join(" "));
    const name = found.appearanceName ?? found.appearanceSnapshot?.name;
    if (!name) return typeof found === "string" ? found : "暂未找到这个外观的资料。";
    const key = aliasKey(alias);
    const official = await publicAppearance(alias);
    const officialName = official.appearanceName ?? official.appearanceSnapshot?.name;
    if (officialName && officialName !== name) return `「${alias}」已用于 ${officialName}。`;
    const existing = chatState(context).looks?.[key];
    if (existing && existing !== name) return `「${alias}」已指向 ${existing}。`;
    changeChat(context, (chat) => { (chat.looks ??= {})[key] = name; });
    return `已保存本会话的外观别名 ${alias} → ${name}。`;
  }
  if (command === "外观比价") {
    if (args.length < 2 || args.length > 5) return "用法 外观比价 狐金 六红（一次 2–5 个）";
    const results = await Promise.allSettled(args.map((name) => publicAppearance(effectiveName(context, name))));
    const rows = results.map((result, index) => {
      const reply = result.value;
      observeAppearance(context, reply);
      return {
        label: reply?.appearanceName ?? reply?.appearanceSnapshot?.name ?? args[index],
        value: reply?.card?.hero?.value ?? "暂无报价",
        detail: reply?.card?.stats?.find(({ label }) => label === "在售数量")?.value ?? "",
      };
    });
    const source = "JX3QAQ · 万宝楼公开行情";
    return {
      text: ["【外观比价】", ...rows.map(({ label, value, detail }) => [label, value, detail].filter(Boolean).join(" · ")), source].join("\n"),
      card: { type: "外观比价", title: "万宝楼全服在售", columns: ["外观", "最低在售价"], rows, source },
    };
  }
  if (!args.length) return "用法 外观走势 狐金";
  const input = args.join(" ");
  const name = exactAppearance ? input : effectiveName(context, input);
  const quote = await appearance("", name, { approximate: !exactAppearance });
  const trend = await appearanceTrend(quote, context);
  if (!trend) return addAppearanceOptions(quote, "", { trend: true, page });
  const { name: title, chart, chartUnit, chartTitle, chartCaption, chartSummary, rowsTitle, missing } = trend;
  const rows = chart.slice(-7).reverse().map(({ time, value }) => ({ label: calendarDay(time * 1000), value: yuan(Math.round(value * 100)) }));
  const source = "JX3QAQ · 万宝楼公开行情";
  return addAppearanceOptions({
    text: [`【外观走势】${title}`, describeAppearanceTrend(trend), ...rows.map(({ label, value }) => `${label} · ${value}`), source].join("\n"),
    card: {
      type: "外观走势", title, columns: ["日期", rowsTitle], rows, note: missing,
      chart: chart.length >= 2 ? chart : [], chartUnit, chartTitle, chartCaption, chartSummary, source,
    },
    appearanceMatch: quote.appearanceMatch,
  }, "", { trend: true, page });
}

const rankDay = () => calendarDay(Date.now() - 6 * 86_400_000);

export function rememberTrade(context, server, name) {
  if (!context) return;
  context.store.update((state) => {
    const today = calendarDay();
    for (const day of Object.keys(state.tradeQueries)) if (day < rankDay()) delete state.tradeQueries[day];
    const day = state.tradeQueries[today] ??= {};
    const key = JSON.stringify([server, name.normalize("NFKC")]);
    day[key] = (day[key] ?? 0) + 1;
  });
}

export async function tradeRank(server, context) {
  const mainland = await getMainlandServers();
  const counts = new Map();
  for (const [day, entries] of Object.entries(context?.store.read().tradeQueries ?? {})) {
    if (day < rankDay()) continue;
    for (const [key, count] of Object.entries(entries)) {
      const [savedServer] = JSON.parse(key);
      if (!mainland.has(savedServer) || (server && savedServer !== server)) continue;
      counts.set(key, (counts.get(key) ?? 0) + count);
    }
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([key, count], index) => {
    const [detail, label] = JSON.parse(key);
    return { number: index + 1, label, value: `${count} 次`, detail };
  });
  if (!rows.length) return "近 7 天暂无交易行查询记录。";
  return {
    text: ["【糖豆包交易行热门】", ...rows.map(({ number, label, value, detail }) => `${number}. ${label} · ${detail} · ${value}`)].join("\n"),
    card: { type: "交易行热门", title: server || "全部区服", columns: ["搜索词 / 区服", "查询次数"], rows, source: "糖豆包 · 近 7 天成功查询" },
  };
}

export async function roleBindings(command, args, context) {
  if (!context) return "请在 QQ 会话中管理角色绑定。";
  const key = memberKey(context);
  const roles = chatState(context).roles?.[key] ?? [];
  const list = () => roles.map(({ server, name }, index) => `${index + 1}. ${server} · ${name}`);
  if (command === "我的角色") {
    return roles.length ? ["【当前会话绑定的角色】", ...list()].join("\n") : "还未绑定角色。发 绑定角色 梦江南 角色名。";
  }
  if (command === "解绑角色") {
    const index = Number(args[0]) - 1;
    if (args.length !== 1 || !Number.isInteger(index) || !roles[index]) return "发 我的角色 查看序号，再发 解绑角色 序号。";
    changeChat(context, (chat) => { chat.roles[key].splice(index, 1); });
    return `已解绑 ${roles[index].name}。`;
  }
  if (command === "批量在线") {
    if (!roles.length) return "还未绑定角色。发 绑定角色 梦江南 角色名。";
    const resolved = await Promise.all(roles.map(async (role) => ({ ...role, server: await resolveServer(role.server) })));
    const data = await onlineRecords(resolved);
    if (!data.length) return "数据源暂无这些角色的在线记录。";
    return [
      "【已绑定角色在线状态】",
      ...data.map((record) => `${record.serverName ?? ""} ${record.roleName ?? ""} · 游戏${loginStatus(record.gameLogin)} · 推栏${loginStatus(record.appLogin)}`),
      "来源 JX3API",
    ].join("\n");
  }
  const input = args.length === 1 ? chatState(context).server : args[0];
  const name = (args.length === 1 ? args[0] : args.slice(1).join(" ")) || "";
  if (!input || !name || name.length > maxName) return "用法 绑定角色 梦江南 角色名。设置默认区服后可省略区服。";
  const server = await canonicalServer(context, input);
  if (!server) return `未找到国服区服「${input}」。`;
  let result;
  changeChat(context, (chat) => {
    const bindings = ((chat.roles ??= {})[key] ??= []);
    if (bindings.some((role) => role.server === server && role.name === name)) result = "该角色已绑定。";
    else if (bindings.length >= 10) result = "每个会话最多绑定 10 个角色，可通过 我的角色 和 解绑角色 管理。";
    else {
      bindings.push({ server, name });
      result = `已记录 ${server} · ${name}。发 在线 批量查询已绑定角色。`;
    }
  });
  return result;
}
