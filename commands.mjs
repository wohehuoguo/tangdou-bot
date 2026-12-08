import { appearance, auction, auctionDetail, auctionPageSize, auctionStones, queryErrorReply, roleOnline, serverStatus } from "./game.mjs";
import { addAppearanceOptions, addAppearancePriceDetails, appearanceFeatures, canonicalServer, channelSettings, effectiveName, rememberTrade, roleBindings, tradeRank } from "./features.mjs";
import { marketCommand, subscriptions } from "./activities.mjs";
import { teamCommands, teams } from "./teams.mjs";
import { adventureGuide, daily, goldPrice, protectedGameQuery, resolveServer, trialDamage } from "./upstream.mjs";
import { aliasKey, chatState } from "./state.mjs";
import { credential, pushBindingHelp } from "./config.mjs";
import { equipmentPanel, equipmentType, gameRecruitment, roleCard } from "./roles.mjs";
import { horseQuery, horseTopic } from "./horses.mjs";
import { functionMenu } from "./menu.mjs";
import { announcementDetail, latestAnnouncement } from "./announcements.mjs";
import { minefieldActions, minefieldShortcut, playMinefield } from "./minefield.mjs";
import { editDistance } from "./appearance-search.mjs";
import { consumables, craftCommand, craftCommands } from "./craft.mjs";

const usage = [
  "【糖豆包 · 剑网3查询】",
  "交易行 双梦 五行石 · 交易行走势 双梦 五行石（六级） · 发序号看详情",
  "交易行瑰石 双梦 · 交易行瑰石 双梦 长歌牌子 · 交易行瑰石 双梦 莫问会无琴",
  "交易行附魔 双梦 帽子 · 成本 双梦 馅料 · 成本排行 双梦 烹饪",
  "小药 · 小药 小吃 · 小药 制药",
  "外观 狐金 · 外观比价 狐金 六红 · 外观走势 狐金",
  "外观识别（同条消息附带可读名称的截图）· 提交外观别名 简称 全名",
  "开服 双梦 · 全区开服 · 设置默认区服 双梦 · 服务器别名",
  "在线 双梦 角色名或ID · 绑定推栏 · 绑定角色 双梦 角色名 · 批量在线",
  "属性 双梦 角色名或ID · 装备 双梦 角色名或ID PVE · 名片 双梦 角色名或ID",
  "金价 双梦 · 奇遇 白日梦 · 日常 · PVP · PVE",
  "更新 · 公告 · 更新公告 · 维护公告 · 版本公告",
  "万宝楼 纯阳 成男 五红 80000 · 万宝楼 寄售编号 · 蹲号 纯阳 1000 · 订阅开服 双梦 · 订阅列表",
  "订阅外观 狐金 20000元 · 订阅交易行 双梦 五行石（六级） 600金",
  "抓马 双梦 · 全服抓马 的卢 1 · 订阅 抓马 · 订阅 的卢 · 退订 抓马",
  "招募 双梦 洛阳之战 · 开团 周六大战 · 报名 奶秀 角色名 · 团队助手",
  "扫雷 · 扫雷 普通 · 开局后发 翻开 B3 或 标记 B3",
].join("\n");
const onlineUsage = "请发「在线 梦江南 角色名」，角色名也可换成游戏角色 ID。设置默认区服后，可只发「在线 角色名」。";
const stoneUsage = "请发「交易行瑰石 双梦」，可加首领、掉落名或组合条件，例如 根骨会无戒指、莫问会无琴。设置默认区服后可以省略区服。";
const roleQueries = new Map([
  ["属性", (server, name, mode) => equipmentPanel("属性", server, name, mode)],
  ["装备", (server, name, mode) => equipmentPanel("装备", server, name, mode)],
  ["名片", roleCard],
]);
const recruitLabels = new Map([["本服", 1], ["跨服", 2], ["全部", 3]]);
const recruitUsage = "请发「招募 梦江南 洛阳之战」，可省略关键词。设置默认区服后可发「招募 洛阳之战」。也可以加「本服」或「跨服」。";
const queries = new Map([
  ["交易行", auction], ["交易行价格", auction], ["交易行详细", auctionDetail],
  ["交易行走势", auctionDetail],
  ["交易行瑰石", auctionStones],
  ["外观", appearance], ["外观价格", appearance], ["物价", appearance], ["物价v2", appearance],
  ["角色在线", roleOnline], ["在线", roleOnline], ["在线状态", roleOnline],
  ["开服", serverStatus], ["全区开服", serverStatus],
]);
const shorthand = new Map([
  ["功能", "功能列表"], ["菜单", "功能列表"], ["功能菜单", "功能列表"],
  ["设置默认区服", "默认区服"], ["设置默认服务器", "默认区服"], ["默认服务器", "默认区服"],
  ["区服别名", "服务器别名"], ["设置区服别名", "服务器别名"], ["设置服务器别名", "服务器别名"],
  ["外观别名", "提交外观别名"], ["外观对比", "外观比价"], ["万宝楼蹲号", "蹲号"],
  ["订阅", "订阅外观"], ["订阅物价", "订阅外观"],
  ["刷马", "抓马"], ["马场", "抓马"], ["全服马场", "全服抓马"], ["订阅过滤", "设置订阅过滤"],
  ["开团列表", "团列表"], ["团队列表", "团列表"], ["奇遇百科", "奇遇"],
  ["团队创建", "开团"], ["团队报名", "报名"], ["团队退出", "取消报名"],
  ["团队预留", "留坑"], ["移动", "团队移动"], ["团队明细", "我的团队"],
  ["团队", "看团"], ["团队详细", "看团"], ["团队详情", "看团"], ["查看团队", "看团"],
  ["心法统计", "团队统计"], ["团队心法统计", "团队统计"],
  ["开启记住配置", "记住配置"], ["取消记住配置", "关闭记住配置"],
  ["属性v3", "属性"], ["属性V3", "属性"], ["装备属性", "属性"], ["角色名片", "名片"], ["推栏绑定", "绑定推栏"],
  ["团队招募", "招募"], ["团牌", "招募"],
  ["pvp", "PVP"], ["pve", "PVE"],
]);
const extras = new Map([
  ["功能列表", functionMenu],
  ["扫雷", playMinefield],
  ...["更新公告", "维护公告", "版本公告"].map((name) => [name, latestAnnouncement]),
  ["公告详情", announcementDetail],
  ...["默认区服", "服务器别名"].map((name) => [name, channelSettings]),
  ...["外观比价", "外观走势", "提交外观别名"].map((name) => [name, appearanceFeatures]),
  ["外观识别", async (...args) => (await import("./recognition.mjs")).recognizeAppearance(...args)],
  ...["绑定角色", "解绑角色", "我的角色", "批量在线"].map((name) => [name, roleBindings]),
  ["绑定推栏", () => pushBindingHelp],
  ["招募", (_command, args, context, settings) => recruitQuery(args, context, settings)],
  ...["订阅开服", "蹲号", "订阅外观", "订阅交易行", "取消订阅", "订阅列表",
    "订阅马场", "退订马场", "设置订阅过滤", "查看订阅过滤", "取消订阅过滤"].map((name) => [name, subscriptions]),
  ["抓马", horseQuery],
  ["全服抓马", horseQuery],
  ...teamCommands.map((name) => [name, teams]),
  ["万宝楼", (_command, args, context) => marketCommand(args, context)],
  ...craftCommands.map((name) => [name, craftCommand]),
  ["小药", (_command, args) => consumables(args)],
  ["奇遇", (_command, args) => args.length ? adventureGuide(args.join(" ")) : "用法 奇遇 白日梦"],
  ["试炼秒伤", (_command, args) => trialDamage(args)],
  ...["日常", "PVP", "PVE"].map((name) => [name, (command) => daily(command)]),
  ...["名剑排行", "百战"].map((name) => [name, (command) => protectedGameQuery(command)]),
]);
const withServer = new Map([
  ["交易行热门", { handler: (server, context) => tradeRank(server, context), optional: true }],
  ["金价", { handler: goldPrice }],
  ["近期奇遇", { handler: (server) => protectedGameQuery("近期奇遇", server) }],
]);
for (const name of ["角色奇遇", "名剑战绩"]) {
  queries.set(name, (server, role) => protectedGameQuery(name, server, role));
}

const commandExamples = new Map([
  ["交易行", "双梦 五行石"], ["交易行瑰石", "莫问琴"], ["交易行详细", "双梦 地脉玄元"],
  ["交易行走势", "双梦 地脉玄元"], ["交易行热门", "双梦"],
  ["外观价格", "狐金"], ["外观比价", "狐金 五红"], ["外观走势", "狐金"],
  ["万宝楼", "纯阳 成男 五红 80000"], ["开服", "双梦"], ["抓马", "双梦"], ["扫雷", "简单"],
  ["在线", "双梦 角色名"], ["装备", "双梦 角色名"], ["名片", "双梦 角色名"], ["属性", "双梦 角色名"],
  ["开团", "周六大战"], ["报名", "奶花 角色名"], ["绑定角色", "双梦 角色名"],
  ["订阅开服", "双梦"], ["订阅交易行", "双梦 五行石（六级） 600金"], ["取消订阅", "订阅编号"],
  ["成本", "双梦 馅料"], ["成本排行", "双梦 烹饪"], ["小药", "制药"], ["交易行附魔", "双梦 帽子"],
  ["试炼秒伤", "20"],
]);
const knownTypos = new Map([
  ["瑰石交易行", "交易行瑰石"], ["交易瑰石", "交易行瑰石"],
  ["瑰石查询", "交易行瑰石"], ["万宝喽", "万宝楼"], ["外关", "外观"],
  ["报明", "报名"], ["扫擂", "扫雷"], ["招木", "招募"], ["开浮", "开服"], ["退订", "取消订阅"],
]);

const commandKey = (text) => text.normalize("NFKC").toLowerCase();
const registered = new Map([
  ...[queries, extras, withServer, roleQueries].flatMap((entries) => [...entries.keys()].map((name) => [commandKey(name), name])),
  ...["剑三帮助", "上一页", "下一页"].map((name) => [name, name]),
  ["更新", "更新公告"], ["公告", "更新公告"],
  ...[...shorthand].map(([name, target]) => [commandKey(name), target]),
]);
const subscriptionNames = [...registered].filter(([name]) => /^(?:订阅|退订)./.test(name));
const commandWord = /^[\p{L}\p{N}]{2,12}$/u;

function commandDistance(word, name, directed) {
  if (word === name) return 0;
  if (word.length === name.length && (name + name).includes(word)) return 1;
  const anchored = word[0] === name[0] || word.at(-1) === name.at(-1);
  const size = Math.max(word.length, name.length);
  const maxEdits = directed && size >= 6 && (word.slice(0, 2) === name.slice(0, 2) || word.slice(-2) === name.slice(-2)) ? 2 : 1;
  if ((!directed && (Math.min(word.length, name.length) < 3 || !anchored)) || Math.abs(word.length - name.length) > maxEdits) return Infinity;
  const edits = editDistance(word, name);
  if (edits > maxEdits) return Infinity;
  return 2 * edits + (word.length === name.length ? 0 : 0.5) + (anchored ? 0 : 0.25);
}

function closestCommands(word, alternatives, directed) {
  if (!commandWord.test(word)) return [];
  const targets = new Map();
  for (const [name, target] of alternatives) {
    const distance = commandDistance(word, name, directed);
    if (distance < (targets.get(target) ?? Infinity)) targets.set(target, distance);
  }
  const ranked = [...targets].sort((a, b) => a[1] - b[1]);
  return ranked.filter(([, distance]) => distance === ranked[0][1]).slice(0, 3).map(([name]) => name);
}

function commandHint(targets, args, settings) {
  if (!targets.length) return null;
  const usage = targets.map((name) => [name, args.join(" ") || commandExamples.get(name)].filter(Boolean).join(" "));
  const serverHint = targets.includes("交易行瑰石") && !settings.server ? "未设置默认区服时，可在指令后加区服，例如「交易行瑰石 双梦 莫问琴」。" : "";
  return { command: targets[0], usage: (targets.length === 1 ? `请发「${usage[0]}」。` : `你可能想用 ${usage.map((value) => `「${value}」`).join(" 或 ")}。`) + serverHint };
}

function suggestCommand(text, settings, directed, context) {
  const separated = text.replace(/^([\p{L}\p{N}]+)[：:]\s*/u, "$1 ");
  const [input, ...args] = separated.split(/\s+/);
  const word = commandKey(input);
  for (let length = Math.min(args.length, 2); length >= 0; length--) {
    const candidate = commandKey([input, ...args.slice(0, length)].join(""));
    const target = knownTypos.get(candidate) ?? registered.get(candidate);
    if (target && (length > 0 || word !== input || separated !== text || knownTypos.has(word))) {
      return commandHint([target], args.slice(length), settings);
    }
    if (length > 0 && commandWord.test(candidate)) {
      const reordered = [...registered].filter(([name]) => commandDistance(candidate, name, false) === 1).map(([, name]) => name);
      if (new Set(reordered).size === 1) return commandHint([reordered[0]], args.slice(length), settings);
    }
  }
  if (registered.has(word)) return null;
  if (context.userId && args.length) {
    const actions = [...minefieldActions].filter(([action]) => minefieldShortcut([action, ...args].join(" "), settings, context.scope, context.userId));
    const targets = closestCommands(word, actions, true);
    if (targets.length) return commandHint(targets, args, settings);
  }
  return commandHint(closestCommands(word, registered, directed), args, settings);
}

function suggestSplitCommand(text, settings, directed) {
  const [prefix, topic, ...args] = text.split(/\s+/);
  if (!topic) return null;
  if (prefix === "团队" && registered.has(prefix + topic)) return commandHint([registered.get(prefix + topic)], args, settings);
  if (!["订阅", "退订"].includes(prefix) || horseTopic(topic.split("-")[0]) || (prefix === "订阅" && topic === "交易行")) return null;
  const word = commandKey(prefix + topic);
  const routes = subscriptionNames.filter(([name]) => name.startsWith(prefix) && name.length >= word.length);
  const candidates = closestCommands(word, routes, directed);
  return commandHint(candidates, candidates.length === 1 && candidates[0].endsWith("马场") ? ["马场", ...args] : args, settings);
}

function parseRoleCommand(command, args, settings) {
  const mode = command === "名片" ? undefined : equipmentType(args.at(-1));
  const parts = mode ? args.slice(0, -1) : args;
  const explicit = parts.length > 1;
  const server = explicit ? parts[0] : settings.server;
  const name = explicit ? parts.slice(1).join(" ") : parts[0];
  if (!server || !name || server.length > 20 || name.length > 60) {
    return { command, usage: `请发「${command} 梦江南 角色名」，也可用游戏角色 ID。设置默认区服后，可省略区服。` };
  }
  return { command, server: settings.aliases?.[aliasKey(server)] ?? server, name, mode };
}

async function recruitQuery(args, context, settings) {
  const first = args[0];
  const last = args.at(-1);
  const label = recruitLabels.get(last) ?? 3;
  const query = recruitLabels.has(last) ? args.slice(0, -1) : args;
  let server = settings.server;
  let keyword = query.join(" ");
  if (!credential("JX3API_TOKEN")) return gameRecruitment(server, keyword, label);
  if (query.length && first.length <= 20) {
    const direct = context ? await canonicalServer(context, first) : await resolveServer(first);
    if (direct) {
      server = direct;
      keyword = query.slice(1).join(" ");
    }
  }
  server = server ? (context ? await canonicalServer(context, server) : await resolveServer(server)) : null;
  if (!server || keyword.length > 60) return recruitUsage;
  return gameRecruitment(server, keyword, label);
}

function parseRegisteredCommand(normalized, settings) {
  if (/^(?:更新(?:\s*公告)?|公告)$/u.test(normalized)) return { command: "更新公告", args: [] };
  const number = normalized.normalize("NFKC").match(/^(?:选(?:择)?\s*([1-9]\d?)|第\s*([1-9]\d?)\s*[个项]|([1-9]\d?))$/u);
  if (number) {
    const selection = Number(number[1] ?? number[2] ?? number[3]);
    if (selection <= auctionPageSize) return { selection };
  }
  if (normalized === "上一页" || normalized === "下一页") return { pageDelta: normalized === "上一页" ? -1 : 1 };
  const [keyword, ...args] = normalized.split(/\s+/);
  if (keyword === "订阅" && args[0] === "交易行") {
    return { command: "订阅交易行", args: args.slice(1) };
  }
  if (["订阅", "退订"].includes(keyword) && horseTopic(args[0]?.split("-")[0])) {
    return { command: keyword + "马场", args };
  }
  let command = shorthand.get(keyword) ?? keyword;
  if (command === "剑三帮助") return { command, usage };
  if (command === "功能列表" && args.length) return null;
  if (command === "物价v2" && args.length > 1 && /[,，、]/.test(args.join(" "))) command = "外观比价";
  if (roleQueries.has(command)) return parseRoleCommand(command, args, settings);
  const handler = queries.get(command);
  if (!handler) {
    if (extras.has(command)) return { command, args: command === "外观比价" ? args.join(" ").split(/[\s,，、]+/).filter(Boolean) : args };
    if (withServer.has(command)) {
      return args.length <= 1 ? { command, server: args[0] ?? settings.server } : { command, usage };
    }
    return null;
  }
  let [server, ...parts] = args;
  if (handler === auctionStones) {
    const match = args.at(-1)?.match(/^(?:第(\d{1,3})页|(\d{1,3}))$/);
    const [first, ...keywords] = match ? args.slice(0, -1) : args;
    const page = match ? Number(match[1] ?? match[2]) : undefined;
    const name = keywords.join(" ");
    if ((first?.length ?? 0) > 60 || name.length > 60) return { command, usage: stoneUsage };
    if (name) return { command, server: first, name, page };
    return { command, server: settings.server, name: first, page, mode: "optional-server" };
  }
  if (handler === serverStatus) {
    if (command === "全区开服" && !args.length) return { command, server: undefined };
    if (command === "开服" && args.length <= 1 && (!server || server.length <= 20)) return { command, server: server ?? settings.server };
    return { command, usage };
  }
  let page;
  if (handler === auction && args.length > (settings.server ? 1 : 2)) {
    const match = args.at(-1).match(/^(?:第(\d{1,3})页|(\d{1,3}))$/);
    if (match) {
      page = Number(match[1] ?? match[2]);
      [server, ...parts] = args.slice(0, -1);
    }
  }
  const pageArg = page === undefined ? {} : { page };
  if (handler === appearance && server && !parts.length && server.length <= 60) return { command, server: settings.server ?? "", name: server };
  if (handler === roleOnline && !server) return { command: "批量在线", args: [] };
  if (!parts.length && server && settings.server && server.length <= 60) return { command, server: settings.server, name: server, ...pageArg };
  const name = parts.join(" ");
  if (!server || !name || server.length > 20 || name.length > 60) {
    return { command, usage: handler === roleOnline ? onlineUsage : usage };
  }
  return { command, server: settings.aliases?.[aliasKey(server)] ?? server, name, ...pageArg };
}

function recognizeCommand(text, settings, context = {}) {
  const trimmed = text.trim();
  const slash = /^[\/／]/u.test(trimmed);
  const normalized = trimmed.replace(/^[\/／]\s*/, "");
  if (!normalized || normalized.length > 300) return null;
  const directed = slash || context.directed === true;
  return suggestSplitCommand(normalized, settings, directed)
    ?? parseRegisteredCommand(normalized, settings)
    ?? minefieldShortcut(normalized, settings, context.scope, context.userId)
    ?? suggestCommand(normalized, settings, directed, context)
    ?? (slash ? { command: "剑三帮助", usage: "没认出这个指令。发「功能列表」查看用法。" } : null);
}

export function parseCommand(text, settings = {}) {
  return recognizeCommand(text, settings, { directed: true });
}

export function parseMessageCommand(message, appId, settings = {}) {
  if (message.author?.isBot || message.senderIsBot) return null;
  const context = { scope: message.kind, userId: message.author?.id };
  if (message.kind === "c2c") return recognizeCommand(message.content || "", settings, { ...context, directed: true });
  if (message.kind !== "group") return null;
  const selfMention = message.mentions?.find((entry) => entry.is_you);
  const prefixes = [`<@${appId}>`, `<@!${appId}>`];
  if (selfMention?.member_openid) prefixes.push(`<@${selfMention.member_openid}>`, `<@!${selfMention.member_openid}>`);
  const text = (message.content || "").trimStart();
  const prefix = prefixes.find((candidate) => text.startsWith(candidate));
  const result = recognizeCommand(prefix ? text.slice(prefix.length) : text, settings, {
    ...context, directed: !!prefix || message.rawEventType === "GROUP_AT_MESSAGE_CREATE",
  });
  return !prefix && message.rawEventType === "GROUP_MESSAGE_CREATE" && result?.usage === usage && result.command !== "剑三帮助"
    ? null : result;
}

export function resolveSelection(command, recent) {
  if (!command?.selection && !command?.pageDelta) return command;
  if (!(recent?.expires > Date.now())) return null;
  if (command.selection) {
    const choice = recent.items[command.selection - 1];
    return choice ? { command: "交易行详细", ...choice } : null;
  }
  if (!recent.pageContext) return null;
  const page = recent.pageContext.page + command.pageDelta;
  return { command: recent.pageContext.command ?? "交易行", ...recent.pageContext, page, paginate: true };
}

export async function replyFor({ command, usage: example, server, name, page, paginate, mode, stone, args = [], exactAppearance = false }, context) {
  if (example || !command) return { text: example ?? "请先查询交易行，再发送结果中的序号。" };
  try {
    let reply;
    const extra = extras.get(command);
    const scoped = withServer.get(command);
    const role = roleQueries.get(command);
    if (extra) {
      reply = await extra(command, args, context, chatState(context), exactAppearance, { server, name, page });
    } else {
      const handler = queries.get(command);
      const options = handler === serverStatus ? { allowJx3Api: false } : undefined;
      const canonical = server ? (context ? await canonicalServer(context, server, options) : await resolveServer(server, options)) : server;
      if (server && !canonical) return { text: `未找到国服区服「${server}」。发 服务器别名 查看用法，或使用国服区服全名。` };
      if (role) {
        reply = await role(canonical, name, mode);
      } else if (scoped) {
        if (!canonical && !scoped.optional) return { text: `发 ${command} 双梦，或先设置默认区服。` };
        reply = await scoped.handler(canonical, context);
      } else if (handler === appearance) {
        const resolved = exactAppearance ? name : effectiveName(context, name);
        const quote = await appearance(canonical, resolved, { approximate: !exactAppearance });
        reply = addAppearanceOptions(await addAppearancePriceDetails(context, quote), canonical, { page });
      } else if (handler === auctionStones) {
        const explicit = mode === "optional-server" && name
          ? await canonicalServer(context, name, { allowJx3Api: false }) : null;
        if (!explicit && !canonical) return { text: stoneUsage };
        reply = await handler(explicit ?? canonical, explicit ? undefined : name, page);
      } else if (handler === auctionDetail) {
        reply = await handler(canonical, name, undefined, stone);
      } else {
        reply = await handler(canonical, name, page);
        if (handler === auction && reply?.pageContext && !paginate) rememberTrade(context, canonical, name);
      }
    }
    return typeof reply === "string" ? { text: reply } : reply;
  } catch (error) {
    return { text: queryErrorReply(error) };
  }
}
