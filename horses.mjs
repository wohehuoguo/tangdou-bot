import { dateLabel, fetchJson, getMainlandServers } from "./game.mjs";
import { canonicalServer } from "./features.mjs";
import { chatKey, chatState } from "./state.mjs";

export const horseCheckInterval = 60_000;
const minute = 60_000;
const source = "剑网3魔盒 · 马场上报";
const sourceUrl = "https://next2.jx3box.com/api/game/reporter/horse";
const topicFeeds = new Map([["抓马", "horse"], ["的卢", "dilu-horse"], ["赤兔", "chitu-horse"]]);
const specialNames = new Map([["chitu-horse", "赤兔"], ["dilu-horse", "的卢"]]);
const clock = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const serverOptions = { allowJx3Api: false };
const horseSnapshots = new Map();
const queryCacheTime = 30_000;
const staleLimit = 15 * minute;
const queryTimeouts = { timeout: 6000, retryTimeout: 6000 };
const pageSize = 8;
const knownHorses = /赤兔|里飞沙|的卢|龙子|麟驹|绝尘|闪电|赤蛇|绿螭骢|紫燕骝|浮云|赤电绝群|逸骥/;
const queryHelp = "用法 抓马 [是/否] [区服] [马名]，例如「抓马 是 双梦 的卢」。查多个区服可发「全服抓马 的卢 1」。";
const ranchSites = [
  { id: 216, name: "阴山大草原", coordinates: [87078, 40830, 1089088] },
  { id: 217, name: "黑戈壁", coordinates: [91514, 61046, 1077056] },
  { id: 411, name: "鲲鹏岛", coordinates: [82174, 102429, 1092224] },
];
const horseIcons = new Map([
  ["赤兔", 5991], ["的卢", 21034], ["龙子", 1897], ["麟驹", 1897], ["绝尘", 1894], ["赤蛇", 1895], ["闪电", 1897],
]);

export const horseTopic = (name) => name === "马场" || name === "刷马" ? "抓马" : (topicFeeds.has(name) ? name : "");
export const isHorseSubscription = (sub) => sub.kind === "horse-event";
export const describeHorseSubscription = ({ topic, server }) => topic + " " + server;

function readReport(row, mainland, server) {
  if (!row || !mainland.has(row.server) || (server && row.server !== server)) return null;
  // 魔盒的马场 NPC 快照会留空 edition，使用国服区服和马场地图校验。
  const mainlandNpc = row.edition === "" && row.type === "horse" && row.subtype === "npc_chat"
    && ranchSites.some(({ id, name }) => Number(row.map_id) === id && row.map_name === name);
  if (row.edition !== "zhcn_hd" && !mainlandNpc) return null;
  const time = Number(row.time);
  if (!Number.isSafeInteger(time) || time <= 0 || time * 1000 > Date.now() + minute || typeof row.content !== "string") return null;
  const content = row.content.replace(/<@!?[^>]+>/g, "").trim();
  if (!content) return null;
  const place = row.map_name || content.match(/在([^，。！\n]{1,16}?)(?:出没|出现|中[，。])/u)?.[1] || "";
  const horse = specialNames.get(row.type) ?? content.match(knownHorses)?.[0] ?? "马驹";
  return { id: String(row.id ?? ""), server: row.server, type: row.type, subtype: row.subtype, time, content, place, horse };
}

async function fetchReports(type, mainland, server, subtype, timeouts) {
  const url = new URL(sourceUrl);
  url.search = new URLSearchParams({ type, pageIndex: "1", pageSize: "50" });
  if (server) url.searchParams.set("server", server);
  if (subtype) url.searchParams.set("subtype", subtype);
  const { code, data } = await fetchJson(url, {}, timeouts);
  if (Number(code) !== 0) throw new Error("horse reporter unavailable");
  const rows = Array.isArray(data?.list) ? data.list : Number(data?.page?.total) === 0 ? [] : null;
  if (!rows) throw new Error("invalid horse reporter data");
  return rows.map((row) => readReport(row, mainland, server)).filter(Boolean).sort((a, b) => b.time - a.time);
}

function queryReports(type, mainland, server) {
  const key = type + "\n" + server;
  const entry = horseSnapshots.get(key) ?? {};
  if (entry.pending) return entry.pending;
  if (entry.snapshot && Date.now() - entry.snapshot.at < queryCacheTime) return entry.snapshot;
  entry.pending = fetchReports(type, mainland, server, undefined, queryTimeouts).then((rows) => {
    entry.snapshot = { rows, at: Date.now() };
    return entry.snapshot;
  }).catch((error) => {
    if (entry.snapshot && Date.now() - entry.snapshot.at <= staleLimit) return { ...entry.snapshot, stale: true };
    throw error;
  }).finally(() => { entry.pending = undefined; });
  horseSnapshots.set(key, entry);
  return entry.pending;
}

function isFresh(report, now, age) {
  return report.time * 1000 <= now && now - report.time * 1000 <= age;
}

function npcSignals(report) {
  const signals = [];
  for (const block of report.content.split(/\n\s*\n/)) {
    const present = block.match(/当前正有一匹([^，。！\n]{1,24}?)的马驹/u)?.[1];
    const next = block.match(/距离下一匹([^，。！\n]{1,24}?)出世还有(\d{1,4})分钟/u);
    const soon = block.match(/下一匹([^，。！\n]{1,24}?)即将出世/u)?.[1];
    if (present) signals.push({ horse: present, kind: "present" });
    if (next) signals.push({ horse: next[1], kind: "estimate", due: report.time * 1000 + Number(next[2]) * minute });
    else if (soon) signals.push({ horse: soon, kind: "soon" });
  }
  return signals;
}

const warningWindow = (report) => /(?:五|5)\s*(?:到|至|-)\s*(?:十|10)\s*分钟/u.test(report.content);
const reportIcons = (horse) => [...new Set(horse.split(/[、/]/).map((word) => horseIcons.get(word.split("·")[0])))].filter(Boolean).slice(0, 4);

function briefTimeline(report, now) {
  const { type, subtype, time, place, horse } = report;
  const special = specialNames.has(type);
  if (special ? subtype !== "share_msg" : subtype !== "foreshow" && subtype !== "npc_chat") return null;
  const signals = subtype === "npc_chat" ? npcSignals(report) : [];
  if (subtype === "npc_chat" && !signals.length) return null;
  const names = signals.length ? [...new Set(signals.map((signal) => signal.horse))].join("、") : horse;
  const label = special ? "刷新" : subtype === "npc_chat" ? "马场上报"
    : isFresh(report, now, 10 * minute) ? "预告" : "过往预告";
  const peek = label === "预告" && warningWindow(report);
  return { time, label, title: [place || "地图未提供", names].join(" · "),
    detail: peek ? "预计 " + clock.format(time * 1000 + 5 * minute) + "–" + clock.format(time * 1000 + 10 * minute) : "",
    tone: special ? "gold" : subtype === "npc_chat" ? "jade" : "blue" };
}

function horseBrief(reports, now, server, unavailable) {
  const ranches = ranchSites.map(({ name, coordinates }) => {
    const latest = reports.find((report) => report.place === name && report.subtype === "npc_chat");
    const forecast = reports.find((report) => report.place === name && report.subtype === "foreshow" && isFresh(report, now, 120 * minute));
    const signals = latest && isFresh(latest, now, 120 * minute) ? npcSignals(latest) : [];
    const lines = signals.slice(0, 2).map(({ horse, kind, due }) => {
      const past = kind === "estimate" && due <= now;
      return {
        title: horse.replaceAll("/", " · "),
        when: kind === "estimate" ? (past ? "原预计 " : "预计 ") + clock.format(due) : "上报 " + clock.format(latest.time * 1000),
        state: kind === "estimate" ? (past ? "过往预告" : "倒计时") : kind === "present" ? "当时在场" : "当时将刷",
        tone: past ? "blue" : kind === "estimate" ? "gold" : "jade",
        icons: reportIcons(horse),
      };
    });
    if (forecast && lines.length < 2) lines.push({
      title: forecast.horse === "马驹" ? "宝马良驹" : forecast.horse,
      when: "公告 " + clock.format(forecast.time * 1000),
      state: isFresh(forecast, now, 10 * minute) ? "刷马预告" : "过往预告",
      tone: "blue", icons: reportIcons(forecast.horse),
    });
    return { name, coordinates: coordinates.join(" / "), lines, reported: latest ? dateLabel(latest.time) : "" };
  });
  const special = [...specialNames].map(([type, title]) => {
    const latest = reports.find((report) => report.type === type && report.subtype === "share_msg");
    const missing = unavailable.has(type) ? "魔盒此项暂未返回" : "";
    if (type === "chitu-horse") {
      const estimates = ranchSites.flatMap(({ name }) => {
        const snapshot = reports.find((report) => report.place === name && report.subtype === "npc_chat");
        if (!snapshot) return [];
        return npcSignals(snapshot).filter((row) => row.horse.includes("赤兔") && row.kind === "estimate" && row.due > now)
          .map(({ due }) => ({ due, name, reported: snapshot.time }));
      }).sort((a, b) => a.due - b.due);
      if (estimates.length) {
        const forecast = estimates[0];
        return { title: "赤兔预告", value: dateLabel(forecast.due / 1000),
          detail: forecast.name + " · NPC " + clock.format(forecast.reported * 1000), icon: horseIcons.get(title) };
      }
      return { title: "本周赤兔", value: "预测时间待上报",
        detail: latest ? "最近刷新 " + dateLabel(latest.time) : missing || "魔盒暂无赤兔刷新记录", icon: horseIcons.get(title) };
    }
    return { title: "的卢 · 最近刷新", value: latest ? dateLabel(latest.time) : missing ? "数据暂未取到" : "暂无刷新记录",
      detail: latest?.place || missing || "等待马场公告", icon: horseIcons.get(title) };
  });
  const timeline = reports.map((row) => briefTimeline(row, now)).filter(Boolean);
  const recent = timeline.filter((row) => isFresh(row, now, 120 * minute)).slice(0, 6);
  const history = timeline.filter((row) => row.time * 1000 < now - 120 * minute).slice(0, 8);
  return { server, special, ranches, recent, history, updated: dateLabel(Math.floor(now / 1000)) };
}

function horseRows(reports, keyword, now, national) {
  const rows = [];
  const pastPreviews = [];
  const seenMaps = new Set();
  const seenSpecial = new Set();
  for (const report of reports) {
    const { place, server, type, subtype, content, horse } = report;
    if (subtype === "npc_chat" && place) {
      const key = server + "\n" + place;
      if (seenMaps.has(key)) continue;
      seenMaps.add(key);
      for (const signal of npcSignals(report)) {
        if (keyword && !signal.horse.includes(keyword)) continue;
        let value;
        if (signal.kind === "present" && isFresh(report, now, 15 * minute)) value = "上报时在场";
        if (signal.kind === "estimate" && signal.due > now) value = "预计 " + clock.format(signal.due);
        if (signal.kind === "soon" && isFresh(report, now, 10 * minute)) value = "即将出世";
        if (value) rows.push({ ...report, horse: signal.horse, value });
      }
      continue;
    }
    if (keyword && !horse.includes(keyword) && !content.includes(keyword)) continue;
    if (subtype === "foreshow" && type === "horse") {
      const preview = { ...report, value: isFresh(report, now, 10 * minute) ? "刷马预告" : "过往预告" };
      (preview.value === "刷马预告" ? rows : pastPreviews).push(preview);
    } else if (specialNames.has(type) && subtype === "share_msg") {
      const key = server + "\n" + type;
      if (seenSpecial.has(key)) continue;
      seenSpecial.add(key);
      rows.push({ ...report, value: "刷新记录" });
    }
  }
  const past = rows.length && national ? [] : pastPreviews.slice(0, 2);
  return [...rows, ...past].sort((a, b) => b.time - a.time);
}

export async function horseQuery(command, args, context) {
  const national = command === "全服抓马";
  const first = args[0];
  const textOnly = first === "是";
  const parts = ["是", "否"].includes(first) ? args.slice(1) : [...args];
  let page = 1;
  if (national && /^\d{1,3}$/.test(parts.at(-1))) page = Number(parts.pop());
  const candidate = national || !parts.length ? null : await canonicalServer(context, parts[0], serverOptions);
  const defaultServer = chatState(context).server;
  const server = national ? "" : candidate ?? (defaultServer ? await canonicalServer(context, defaultServer, serverOptions) : null);
  if (!national && !server) return "请发「抓马 双梦」，或先设置默认区服。查多个区服可发「全服抓马」。";
  const words = parts.slice(candidate ? 1 : 0);
  const keyword = words[0] ?? "";
  if (words.length > 1 || keyword.length > 20 || page < 1) return queryHelp;

  const types = keyword.includes("的卢") ? ["dilu-horse"] : keyword.includes("赤兔") ? ["chitu-horse"]
    : keyword ? ["horse"] : [...topicFeeds.values()];
  const mainland = await getMainlandServers();
  const results = await Promise.allSettled(types.map((type) => queryReports(type, mainland, server)));
  const snapshots = results.flatMap(({ value }) => value ? [value] : []);
  const unavailable = new Set(types.filter((_, index) => results[index].status === "rejected"));
  if (!snapshots.length) {
    const timeout = results.some(({ reason }) => reason?.name === "TimeoutError");
    return timeout ? "魔盒马场请求超时，目前没有可用的近期记录。请稍后再查。"
      : "魔盒马场接口未返回可用数据，目前没有可用的近期记录。请稍后再查。";
  }
  const staleTimes = snapshots.filter(({ stale }) => stale).map(({ at }) => at);
  const note = [
    staleTimes.length && "魔盒更新失败，部分记录来自 " + clock.format(Math.min(...staleTimes)) + " 的缓存。",
    unavailable.size && "部分马场数据暂未取到。",
  ].filter(Boolean).join(" ");
  const reports = snapshots.flatMap(({ rows }) => rows).sort((a, b) => b.time - a.time);
  const now = Date.now();
  const available = horseRows(reports, keyword, now, national);
  const heading = [server || "国服正式服", keyword].filter(Boolean).join(" · ");
  if (!available.length && (national || keyword || textOnly)) return "「" + heading + "」暂无可展示的马场上报。" + (note ? "\n" + note : "");
  const pages = Math.max(1, Math.ceil(available.length / pageSize));
  if (page > pages) return "「" + heading + "」共有 " + pages + " 页，可发「全服抓马 " + (keyword ? keyword + " " : "") + pages + "」。";
  const rows = available.slice((page - 1) * pageSize, page * pageSize).map((row) => ({
    label: [national && row.server, row.place, row.horse].filter(Boolean).join(" · "),
    value: row.value,
    detail: "上报 " + dateLabel(row.time),
  }));
  const pageHint = national && pages > 1 ? "发「全服抓马 " + (keyword ? keyword + " " : "") + "页码」翻页。" : "";
  const subtitle = heading + (national ? " · 第 " + page + "/" + pages + " 页" : "");
  const text = ["【抓马】" + subtitle, ...rows.map((row) => [row.label, row.value, row.detail].join(" · ")), !rows.length && "暂无近况。",
    note, pageHint, source].filter(Boolean).join("\n");
  if (textOnly) return { text };
  return { text, card: { type: "抓马", title: "马场情报", subtitle, columns: ["区服 / 地图 / 马名", "上报状态"], rows,
    note: [pageHint, note].filter(Boolean).join(" "), source, brief: !national && !keyword ? horseBrief(reports, now, server, unavailable) : undefined } };
}

export async function prepareHorseSubscription(args, context) {
  const topic = horseTopic(args[0]);
  if (!topic || args.length > 2) return "用法「订阅 抓马 [区服]」或「订阅 的卢 [区服]」。支持发「订阅 赤兔」接收魔盒上报。";
  const input = args[1] ?? chatState(context).server;
  if (!input) return "请先设置默认区服，或发「订阅 " + topic + " 双梦」。";
  const server = await canonicalServer(context, input, serverOptions);
  if (!server) return "未找到国服区服「" + input + "」。";
  return { kind: "horse-event", topic, server, startedAt: Date.now() };
}

export function horseFilter(value) {
  if (typeof value !== "string" || !value || value.length > 60) return null;
  const match = value.match(/^(!)?(?:\(([^()!]+)\)|([^()!]+))$/u);
  const words = (match?.[2] ?? match?.[3] ?? "").split("|").map((word) => word.trim());
  if (words.some((word) => !word) || words.length > 8) return null;
  return (text) => words.some((word) => text.includes(word)) !== Boolean(match[1]);
}

function describeHorseEvent(report) {
  if (report.type === "horse" && report.subtype === "foreshow") {
    return [report.place || "地图未提供", report.horse, warningWindow(report) ? "预计公告后 5–10 分钟刷新" : "刷新预告"].join(" · ");
  }
  const place = report.place || (report.type === "dilu-horse" && report.content.includes("龙泉府") ? "龙泉府" : "");
  return [place, report.horse, "刷新公告"].filter(Boolean).join(" · ");
}

export async function checkHorseSubscriptions(store, notify) {
  const now = Date.now();
  const subs = Object.values(store.read().chats).flatMap((chat) => Object.values(chat.subscriptions ?? {}))
    .filter((sub) => isHorseSubscription(sub) && !(sub.retryAfter > now));
  if (!subs.length) return;
  const planned = new Map(subs.map(({ topic }) => [topic, topicFeeds.get(topic)]));
  const mainland = await getMainlandServers();
  await Promise.allSettled([...planned].map(async ([topic, type]) => {
    const regular = type === "horse";
    const subtype = regular ? "foreshow" : "share_msg";
    const age = (regular ? 5 : 10) * minute;
    const reports = (await fetchReports(type, mainland, "", subtype))
      .filter((report) => report.type === type && report.subtype === subtype && isFresh(report, now, age));
    for (const sub of subs.filter((entry) => entry.topic === topic)) {
      const key = chatKey(sub);
      const current = () => store.read().chats[key]?.subscriptions?.[sub.id];
      const latest = current();
      if (!latest) continue;
      const match = horseFilter(latest.filter);
      const alerts = new Map();
      for (const report of reports) {
        if (report.server !== latest.server || report.time * 1000 < latest.startedAt || (match && !match(report.content))) continue;
        const ref = report.id || String(report.time) + ":" + report.content;
        if (!latest.sentHorseReports?.[ref]) alerts.set(ref, report);
      }
      const batch = [...alerts].slice(0, 4);
      if (!batch.length) continue;
      const save = (patch) => {
        if (current()) store.update((state) => Object.assign(state.chats[key].subscriptions[sub.id], patch));
      };
      try {
        await notify(latest, ["【" + topic + "播报】" + latest.server,
          ...batch.map(([, report]) => describeHorseEvent(report) + " · 公告 " + dateLabel(report.time)),
          source + " · 退订 " + topic].join("\n"));
        const sent = Object.fromEntries(Object.entries(latest.sentHorseReports ?? {}).filter(([, time]) => now - time < 24 * 60 * minute));
        for (const [ref] of batch) sent[ref] = now;
        save({ sentHorseReports: sent, retryAfter: 0 });
      } catch {
        save({ retryAfter: Date.now() + horseCheckInterval });
      }
    }
  }));
}
