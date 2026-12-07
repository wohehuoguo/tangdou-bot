import { dateLabel, fetchJson } from "./game.mjs";

const origin = "https://jx3.xoyo.com";
const listModes = new Map([["更新公告", "版本与维护"], ["维护公告", "维护"], ["版本公告", "版本"]]);
const recent = new Map();

function officialApi(action, params) {
  const url = new URL("/api.php", origin);
  url.search = new URLSearchParams({ op: "search_api", action, game: "jx3", ...params });
  return fetchJson(url);
}

function cachedRequest(key, load) {
  const before = recent.get(key);
  if (before?.until > Date.now()) return before.promise;
  const promise = load().catch((error) => {
    if (recent.get(key)?.promise === promise) recent.delete(key);
    throw error;
  });
  recent.delete(key);
  recent.set(key, { promise, until: Date.now() + 2 * 60_000 });
  if (recent.size > 32) recent.delete(recent.keys().next().value);
  return promise;
}

function readText(html) {
  return String(html ?? "").replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u202a-\u202e]/g, "").trim();
}

function identify(title) {
  if (/测试服|体验服|怀旧服|剑网3缘起|国际服|国际版/u.test(title)) return "";
  if (/例行维护|停机维护|维护公告/u.test(title)) return "维护";
  return /版本更新|更新公告|更新说明|武学调整/u.test(title) ? "版本" : "";
}

function officialList() {
  return cachedRequest("list", () => officialApi("get_customer_article_list", { order: "auto", num: "30", page: "1" })
    .then(({ code, data }) => {
      if (Number(code) !== 1 || !Array.isArray(data?.list)) throw new Error("invalid official notice list");
      const entries = new Map();
      for (const row of data.list) {
        const id = String(row?.id ?? "");
        const title = readText(row?.title).replace(/\s+/g, " ");
        const time = Number(row?.inputtime);
        const kind = identify(title);
        if (!kind || !/^\d{6,10}$/.test(id) || !Number.isSafeInteger(time) || time <= 0) continue;
        if (!entries.has(id)) entries.set(id, { id, title, time, kind });
      }
      return [...entries.values()].sort((a, b) => b.time - a.time);
    }));
}

export async function latestAnnouncement(command, args) {
  if (args.length) return "发「更新公告」查看最新一条，或发「维护公告」「版本公告」按类型查。";
  const mode = listModes.get(command);
  const notices = await officialList().catch(() => null);
  if (!notices) return "剑网3官网公告暂时取不到，请稍后再查。";
  const latest = notices.find(({ kind }) => command === "更新公告" || kind === mode);
  if (!latest) return `剑网3官网近期暂无「${mode}」公告。`;
  const detail = await readAnnouncement(latest.id).catch(() => null);
  if (detail?.kind === latest.kind) return formatAnnouncement({ ...detail, time: detail.time || latest.time }, command);
  return formatAnnouncement(latest, command, "官网正文暂时取不到。");
}

function maintenanceFacts(title, content) {
  const start = content.match(/(\d{1,2}月\d{1,2}日\s*\d{1,2}[:：]\d{2})[^。；\n]{0,22}(?:例行维护|停机维护|进行维护)/u)?.[1];
  const end = content.match(/维护(?:结束|完成)(?:时间)?\s*(?:为|至|到|[:：])?\s*((?:\d{1,2}月\d{1,2}日\s*)?\d{1,2}[:：]\d{2})/u)?.[1];
  const completed = title.includes("已完成");
  return [completed && { label: "官网标记", value: "已完成" }, start && { label: "维护开始", value: start },
    end && { label: completed ? "原预计结束" : "预计结束", value: end }].filter(Boolean);
}

function updateSections(content) {
  const sections = new Map();
  let topics;
  for (const line of content.split("\n")) {
    const heading = line.match(/^\s*◎\s*(\S.{0,47}?)\s*$/u)?.[1];
    if (heading) {
      topics = sections.get(heading) ?? new Set();
      sections.set(heading, topics);
      continue;
    }
    const topic = line.match(/^\s*\d{1,2}[、.．]\s*(\S.{0,33}?)\s*$/u)?.[1];
    if (topic && topics && topics.size < 3) topics.add(topic);
  }
  return [...sections].slice(0, 10).map(([label, topics], index) => ({
    number: index + 1, label, detail: [...topics].join(" · "), value: "",
  }));
}

function readAnnouncement(id) {
  return cachedRequest(id, () => officialApi("get_customer_article_detail", { kid: id }).then(({ code, data }) => {
    const title = readText(data?.title).replace(/\s+/g, " ");
    const kind = identify(title);
    if (Number(code) !== 1 || !kind) return null;
    return { id, title, kind, time: Number(data.inputtime), content: readText(data.content) };
  }));
}

function formatAnnouncement({ id, title, kind, time, content = "" }, type, note) {
  const published = dateLabel(time);
  const facts = kind === "维护" ? maintenanceFacts(title, content) : [];
  const rows = kind === "版本" ? updateSections(content) : [];
  const url = `${origin}/index/#/article-details?kid=${id}`;
  return {
    text: [`【${title}】`, `发布 ${published} · 官网公告编号 ${id}`, ...facts.map(({ label, value }) => `${label} ${value}`),
      ...rows.map(({ label, detail }) => detail ? `${label} · ${detail}` : label), note, "完整内容可在剑网3官网按公告标题查找。"].filter(Boolean).join("\n"),
    card: { type, title, subtitle: `发布 ${published}`, stats: facts, columns: ["公告章节", ""], rows, note, source: `官网原文 ${url}` },
  };
}

export async function announcementDetail(command, args) {
  const [id] = args;
  if (args.length !== 1 || !/^\d{6,10}$/.test(id)) return "要查最新一条请发「更新公告」。也可发「公告详情 公告编号」。";
  const detail = await readAnnouncement(id).catch(() => undefined);
  if (detail === undefined) return "剑网3官网公告正文暂时取不到，请稍后再查。";
  return detail ? formatAnnouncement(detail, command) : "未找到这条国服版本或维护公告。可发「更新公告」查看最新一条。";
}
