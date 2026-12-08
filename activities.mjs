import { randomBytes } from "node:crypto";
import { readServerStatus, serverStateLabel } from "./game.mjs";
import { canonicalServer, effectiveName } from "./features.mjs";
import { describeHorseSubscription, horseFilter, horseTopic, isHorseSubscription, prepareHorseSubscription } from "./horses.mjs";
import { describePriceSubscription, isPriceSubscription, preparePriceSubscription } from "./price-alerts.mjs";
import { chatKey, changeChat, chatState, mayManage } from "./state.mjs";
import { describeListing, marketListing, marketSearch, resolveServer, searchListings } from "./upstream.mjs";
import { professionFor } from "./professions.mjs";

const code = () => randomBytes(4).toString("hex");
const minute = 60_000;
const day = 24 * 60 * minute;
const allowedShapes = ["成男", "成女", "萝莉", "正太"];

function marketFilter(args) {
  const [sect, amount, shape] = args;
  const budget = /^\d+(?:\.\d{1,2})?$/.test(amount) ? Number(amount) : 0;
  if (!sect || sect.length > 20 || budget <= 0 || budget > 1_000_000 || args.length > 3) return null;
  if (shape && !allowedShapes.includes(shape)) return null;
  return { sect, budget, shape };
}

const marketUsage = "发「万宝楼 纯阳 成男 夜斩白 五红 一代黑 80000」。门派、体型、外观和最高价均可省略，顺序不限，价格单位为元。也可发「万宝楼 寄售编号」直接查号。";

export function marketCommand(args, context) {
  const words = args.flatMap((arg) => arg.normalize("NFKC").split(/[,、]+/)).filter(Boolean);
  const id = words.find((word) => /^\d{10,}$/.test(word));
  if (id) {
    if (words.length !== 1 || !/^\d{12,22}$/.test(id)) return "请发「万宝楼 寄售编号」，只填写该商品的完整数字编号。";
    return marketListing(id);
  }
  const filter = { looks: [] };
  for (const word of words) {
    const shape = word === "成南" ? "成男" : word;
    const sect = word === "大侠" ? word : professionFor(word)?.school;
    const amount = word.match(/^(\d{1,9}(?:\.\d{1,2})?)(万|w)?(?:元|块)?$/i);
    if (allowedShapes.includes(shape)) {
      if (filter.shape && filter.shape !== shape) return `每次选一种体型。${marketUsage}`;
      filter.shape = shape;
    } else if (sect) {
      if (filter.sect && filter.sect !== sect) return `每次选一个门派。${marketUsage}`;
      filter.sect = sect;
    } else if (amount) {
      const budget = Number(amount[1]) * (amount[2] ? 10_000 : 1);
      if (!budget || !Number.isSafeInteger(Math.round(budget * 100)) || filter.budget) return `请填写一个大于 0 的最高价。${marketUsage}`;
      filter.budget = budget;
    } else {
      const look = word.replace(/^外观:/u, "");
      if (look.length < 2 || look.length > 45) return `请检查关键词「${word}」。${marketUsage}`;
      filter.looks.push(effectiveName(context, look));
    }
  }
  filter.looks = [...new Set(filter.looks)];
  if (filter.looks.length > 8) return `一次最多查 8 件外观。${marketUsage}`;
  return marketSearch(filter);
}

async function currentStatus(server, read = readServerStatus) {
  const canonical = await resolveServer(server, { allowJx3Api: false });
  if (!canonical) return undefined;
  const data = await read(canonical);
  const row = data.find((record) => record.server === canonical);
  if (row && row.status !== null) return { server: canonical, status: row.status };
  return undefined;
}

function describe(sub) {
  if (isPriceSubscription(sub)) return describePriceSubscription(sub);
  if (isHorseSubscription(sub)) return describeHorseSubscription(sub);
  return sub.kind === "market"
    ? `蹲号 ${[sub.sect, sub.shape, `¥${sub.budget}以内`].filter(Boolean).join(" · ")}`
    : `开服状态 ${sub.server}`;
}

const canChangeSubscription = (context, sub) => mayManage(context) || (context.userId && sub.createdBy === context.userId);
const subscriptionPermission = "群成员可管理自己创建的订阅。其他订阅请由群主或管理员管理。";

async function manageHorseSubscriptions(command, args, context) {
  const topic = horseTopic(args[0]);
  if (!topic) return "请指定马场主题，例如「退订 抓马」或「查看订阅过滤 抓马」。";
  const isRemove = command === "退订马场";
  const isFilter = command === "设置订阅过滤";
  const rule = isFilter ? args.slice(1).join(" ") : "";
  if (isFilter && !horseFilter(rule)) return "用法「设置订阅过滤 抓马 阴山大草原」或「设置订阅过滤 抓马 !(龙子|麟驹)」。";
  const server = isRemove && args[1] ? await canonicalServer(context, args[1], { allowJx3Api: false }) : "";
  if (isRemove && args[1] && (!server || args.length > 2)) return "用法「退订 " + topic + " [区服]」。";
  const saved = Object.values(chatState(context).subscriptions ?? {});
  const matches = saved.filter((sub) => isHorseSubscription(sub) && sub.topic === topic && (!server || sub.server === server));
  if (!matches.length) return "本会话暂无该马场订阅。可发「订阅 " + topic + " 双梦」。";
  if (command === "查看订阅过滤") {
    return matches.map((sub) => describe(sub) + " · " + (sub.filter || "未设置过滤")).join("\n");
  }
  const editable = matches.filter((sub) => canChangeSubscription(context, sub));
  if (!editable.length) return subscriptionPermission;
  changeChat(context, (chat) => {
    for (const sub of editable) {
      if (isRemove) delete chat.subscriptions[sub.id];
      else chat.subscriptions[sub.id].filter = rule;
    }
  });
  if (isRemove) return "已退订 " + topic + " · " + editable.length + " 条。";
  return topic + (rule ? " 已设置过滤「" + rule + "」。" : " 已取消过滤。");
}

export async function subscriptions(command, args, context, _settings, exactAppearance) {
  if (!context) return "请在 QQ 群聊或私聊中使用订阅。";
  if (["退订马场", "设置订阅过滤", "查看订阅过滤", "取消订阅过滤"].includes(command)) {
    return manageHorseSubscriptions(command, args, context);
  }
  const saved = Object.values(chatState(context).subscriptions ?? {});
  const group = context.scope === "group";
  const price = command === "订阅外观" || command === "订阅交易行";
  const limit = group && price ? 5 : 8;
  const countForLimit = (entries) => group ? entries.filter((sub) => isPriceSubscription(sub) === price).length : entries.length;
  if (command === "订阅列表") {
    const prices = saved.filter(isPriceSubscription).length;
    const counts = group ? `价格 ${prices}/5 条 · 其他 ${saved.length - prices}/8 条` : `${saved.length}/8 条`;
    return saved.length
      ? ["【本会话订阅】" + counts, ...saved.map((sub) => `${sub.id} · ${describe(sub)}`), "发 取消订阅 编号 可取消。"].join("\n")
      : "本会话暂无订阅。可发「订阅 抓马 双梦」或「订阅外观 狐金 20000元」。";
  }
  if (command === "取消订阅") {
    const id = args[0]?.toLowerCase();
    const sub = saved.find((entry) => entry.id === id);
    if (!sub) return "发 订阅列表 查看可取消的编号。";
    if (!canChangeSubscription(context, sub)) return subscriptionPermission;
    changeChat(context, (chat) => delete chat.subscriptions[id]);
    return "已取消订阅。";
  }
  const quota = group ? (price ? "每个群的外观与交易行价格订阅" : "每个群的其他订阅") : "每个私聊";
  const fullMessage = quota + "最多 " + limit + " 条。发「订阅列表」查看，取消一条同类订阅后可新增。";
  if (countForLimit(saved) >= limit) return fullMessage;
  let sub;
  if (command === "订阅马场") {
    sub = await prepareHorseSubscription(args, context);
    if (!sub?.kind) return sub;
  } else if (price) {
    sub = await preparePriceSubscription(command, args, context, exactAppearance);
    if (!sub?.kind) return sub;
  } else if (command === "蹲号") {
    const filter = marketFilter(args);
    if (!filter) return "用法 蹲号 纯阳 1000 [成男]。只提醒新采集到的匹配商品。";
    const values = await searchListings(filter.sect, filter.budget, filter.shape, 25);
    sub = { kind: "market", ...filter, seen: Object.fromEntries(values.map((item) => [item.consignment_id, Date.now()])) };
  } else {
    const input = args[0] ?? chatState(context).server;
    if (!input || args.length > 1) return "用法 订阅开服 双梦，或先设置默认区服。";
    const server = await canonicalServer(context, input, { allowJx3Api: false });
    if (!server) return `未找到国服区服「${input}」。`;
    const record = await currentStatus(server);
    if (!record) return "暂时查不到该区服的当前状态，请稍后再订阅。";
    sub = { kind: "server", ...record };
  }
  const id = code();
  let existing;
  let full = false;
  changeChat(context, (chat) => {
    const current = chat.subscriptions ??= {};
    const entries = Object.values(current);
    existing = entries.find((row) => {
      if (row.kind !== sub.kind) return false;
      if (sub.kind === "auction-price") return row.server === sub.server && row.itemId === sub.itemId && row.threshold === sub.threshold;
      return describe(row) === describe(sub);
    });
    full = countForLimit(entries) >= limit;
    if (!existing && !full) {
      current[id] = { ...sub, id, scope: context.scope, targetId: context.targetId, createdBy: context.userId };
    }
  });
  if (existing) return `这个条件已订阅，编号 ${existing.id}。`;
  if (full) return fullMessage;
  const interval = isHorseSubscription(sub) ? 1 : isPriceSubscription(sub) ? 15 : 5;
  return `已订阅 ${describe(sub)} · ${id}。每 ${interval} 分钟检查，提醒需开启 QQ 的主动消息权限。`;
}

export async function checkSubscriptions(store, notify) {
  const snapshot = Object.values(store.read().chats).flatMap((chat) => Object.values(chat.subscriptions ?? {}));
  const lookups = new Map();
  let statusSnapshot;
  const sharedStatus = () => (statusSnapshot ??= readServerStatus());
  for (const sub of snapshot) {
    if (isPriceSubscription(sub) || isHorseSubscription(sub)) continue;
    const key = chatKey(sub);
    const current = () => store.read().chats[key]?.subscriptions?.[sub.id];
    if (!current() || sub.retryAfter > Date.now()) continue;
    const write = (patch) => {
      if (current()) store.update((state) => Object.assign(state.chats[key].subscriptions[sub.id], patch));
    };
    try {
      const filterKey = describe(sub);
      if (!lookups.has(filterKey)) {
        lookups.set(filterKey, sub.kind === "server" ? currentStatus(sub.server, sharedStatus) : searchListings(sub.sect, sub.budget, sub.shape, 25));
      }
      const result = await lookups.get(filterKey);
      if (!current()) continue;
      if (sub.kind === "server") {
        if (!result) continue;
        if (result.status !== sub.status) {
          await notify(sub, `【开服订阅】${result.server} · ${serverStateLabel(result.status)}\n剑网3魔盒 · 取消订阅 ${sub.id}`);
        }
        if (result.status !== sub.status || result.server !== sub.server) write({ ...result, retryAfter: 0 });
        continue;
      }
      const now = Date.now();
      const fresh = result.filter((item) => !sub.seen[item.consignment_id] && Number(item.crawled_ts) * 1000 >= now - day);
      if (fresh.length) {
        const lines = fresh.slice(0, 5).map(describeListing).map((item) => [item.label, item.value, item.detail].join(" · "));
        await notify(sub, [`【万宝楼蹲号】新采集 ${fresh.length} 条（最多展示 5 条）`,
          ...lines, `JX3QAQ · 取消订阅 ${sub.id}`].join("\n"));
      }
      const seen = Object.fromEntries(Object.entries(sub.seen).filter(([, time]) => time >= now - 7 * day));
      for (const item of result) seen[item.consignment_id] = now;
      if (JSON.stringify(seen) !== JSON.stringify(sub.seen)) write({ seen, retryAfter: 0 });
    } catch {
      write({ retryAfter: Date.now() + 15 * minute });
    }
  }
}
