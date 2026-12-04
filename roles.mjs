import { credential, roleProviderHint } from "./config.mjs";
import { fetchJson } from "./game.mjs";

const api = "https://www.jx3api.com";
const numbers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });
const gearTypes = new Map([
  ["pve", "秘境挑战"], ["pvp", "竞技对抗"], ["秘境挑战", "秘境挑战"],
  ["竞技对抗", "竞技对抗"], ["通用", "通用"], ["休闲", "休闲"],
]);
export const equipmentType = (input) => gearTypes.get(input?.toLowerCase());
const entries = (value) => Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];
const stamp = (value) => Number(value) > 1e9 ? Number(value) * (Number(value) < 1e12 ? 1_000 : 1) : 0;
const textValue = (value) => typeof value === "string" ? value.trim() : "";
const isNumber = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));

async function requestRole(path, params, token, command, level = 2) {
  const url = new URL(path, api);
  url.search = new URLSearchParams(params);
  const response = await fetchJson(url, { headers: { token } });
  const code = Number(response.status ?? response.code ?? 200);
  if (code === 401 || code === 403) return { message: roleProviderHint(command, "令牌无效或权限不足", { level }) };
  if (code === 404) return {};
  if (code === 429) return { message: "JX3API 当前查询次数受限，请稍后再试。" };
  if (code !== 200 && code !== 0) return { message: `${command}查询失败（${code}），请核对区服和角色。` };
  const data = response.data ?? response.detail;
  return { data: data && typeof data === "object" ? data : undefined };
}

async function lookUpRoleName(server, name, token, command) {
  if (!/^\d{5,24}$/.test(name)) return { name };
  const role = await requestRole("/role/detail", { server, name }, token, command);
  const roleName = textValue(role.data?.roleName);
  return roleName ? { name: roleName } : { message: role.message ?? `未在 ${server} 找到角色 ID ${name}，也可以直接用游戏内角色名查询。` };
}

function formatEquipment(data, server, name, command) {
  const items = entries(data?.equipList).filter((row) => textValue(row.itemName)).slice(0, 24);
  const attributes = entries(data?.panelList).flatMap(({ name, percent, value }) => {
    if (!textValue(name) || (!isNumber(value) && !isNumber(percent))) return [];
    return [{ label: name, value: isNumber(percent) ? `${numbers.format(percent)}%` : numbers.format(value) }];
  }).slice(0, 24);
  if (!items.length && !attributes.length) return `暂无「${name}」的${command}快照，可以核对区服与角色名，或稍后再查。`;
  const title = textValue(data.roleName) || name;
  const subtitle = [data.serverName || server, data.kungfuName, data.equipType].filter(Boolean).join(" · ");
  const hero = Number(data.equipScore) > 0 ? { label: "装备总分", value: numbers.format(data.equipScore) } : undefined;
  const updated = stamp(data.cacheTime ?? data.updateTime ?? data.equipTime);
  const source = `JX3API · 已收录装备快照${updated ? ` · ${dates.format(updated)}` : ""}`;
  const rows = items.map((item) => ({
    label: item.itemName,
    icon: item.iconId,
    value: Number(item.itemLevel) > 0 ? `${numbers.format(item.itemLevel)} 品` : "",
    detail: [
      item.maxStrengthLevel > 0 && `精炼 ${item.strengthLevel ?? 0}/${item.maxStrengthLevel}`,
      item.mountDiamond?.length && `镶嵌 ${item.mountDiamond.length}`,
      textValue(item.minEnchant?.itemName),
      textValue(item.maxEnchant?.itemName),
      textValue(item.colorDiamond?.itemName),
      textValue(item.magicType)?.replaceAll(",", " · "),
    ].filter(Boolean).join(" · "),
  }));
  return {
    text: [
      `【${command}】${title}`, subtitle,
      hero && `${hero.label} ${hero.value}`,
      ...attributes.map(({ label, value }) => `${label} ${value}`),
      ...rows.map(({ label, value, detail }) => [label, value, detail].filter(Boolean).join(" · ")),
      source,
    ].filter(Boolean).join("\n"),
    card: { type: command, title, subtitle, hero, columns: ["装备", "品级"], rows, attributes, source },
  };
}

export async function equipmentPanel(command, server, requestedName, type) {
  const token = credential("JX3API_TOKEN");
  if (!token) return roleProviderHint(command);
  const role = await lookUpRoleName(server, requestedName, token, command);
  if (!role.name) return role.message;
  const params = { server, name: role.name };
  let path = "/calcd/attribute";
  if (type) {
    const records = await requestRole("/calcd/records", params, token, command);
    if (records.message) return records.message;
    const latest = entries(records.data?.equipList).filter((row) => row.equipType === type && textValue(row.kungfuName))
      .sort((a, b) => stamp(b.cacheTime ?? b.updateTime) - stamp(a.cacheTime ?? a.updateTime))[0];
    if (!latest) return `暂无「${role.name}」的${type}配装记录。`;
    params.kungfu = latest.kungfuName;
    params.type = type;
    path = "/calcd/detail";
  }
  const result = await requestRole(path, { ...params, format: "calcd" }, token, command);
  return result.message ?? formatEquipment(result.data, server, role.name, command);
}

function publicImageUrl(input) {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !/[a-z][.][a-z]/i.test(url.hostname)) return "";
    return url.href;
  } catch {
    return "";
  }
}

export async function roleCard(server, requestedName) {
  const command = "角色名片";
  const token = credential("JX3API_TOKEN");
  if (!token) return roleProviderHint(command);
  const role = await lookUpRoleName(server, requestedName, token, command);
  if (!role.name) return role.message;
  const result = await requestRole("/card/record", { server, name: role.name }, token, command);
  if (result.message) return result.message;
  const data = result.data;
  const imageUrl = publicImageUrl(data?.showAvatar);
  if (!imageUrl) return `JX3API 暂无「${role.name}」的角色名片图片。`;
  const title = `【角色名片】${data.roleName || role.name} · ${data.serverName || server}`;
  const text = [title, isNumber(data.showLike) ? `点赞 ${numbers.format(data.showLike)}` : "", "JX3API · 名片记录"].filter(Boolean).join("\n");
  return { text, imageUrl };
}

export async function roleCardImage(url) {
  const host = new URL(url).hostname;
  const trusted = ["xoyo.com", "xoyocdn.com", "seasungames.cn", "jx3api.com"]
    .some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (!trusted) return { url };
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    const limit = 8 * 1024 * 1024;
    if (!response.ok || !response.body || !/^image\/(png|jpe?g|webp)(?:;|$)/i.test(response.headers.get("content-type") ?? "")
      || Number(response.headers.get("content-length")) > limit) return { url };
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > limit) return { url };
      chunks.push(chunk);
    }
    return length ? { buffer: Buffer.concat(chunks, length) } : { url };
  } catch {
    return { url };
  }
}

export async function gameRecruitment(server, keyword, label) {
  const command = "团队招募";
  const token = credential("JX3API_TOKEN");
  if (!token) return roleProviderHint(command, undefined, { level: 1 });
  const params = { server, label: String(label), limit: "20" };
  if (keyword) params.keyword = keyword;
  const result = await requestRole("/recruit/search", params, token, command, 1);
  if (result.message) return result.message;
  const recruits = entries(result.data).filter((item) => textValue(item.activityName) || textValue(item.commentText))
    .sort((a, b) => stamp(b.createTime) - stamp(a.createTime));
  const scope = { 1: "本服", 2: "跨服", 3: "本服与跨服" }[label];
  const title = [server, scope, keyword].filter(Boolean).join(" · ");
  const rows = recruits.slice(0, 8).map((item) => {
    const when = stamp(item.createTime);
    return {
      label: [textValue(item.activityName), textValue(item.roleName)].filter(Boolean).join(" · ") || "招募队伍",
      value: isNumber(item.currentMemberCount) && Number(item.maxMemberCount) > 0
        ? `${item.currentMemberCount}/${item.maxMemberCount} 人` : "",
      detail: [when && dates.format(when), textValue(item.commentText).replace(/\s+/g, " ").slice(0, 120)].filter(Boolean).join(" · "),
    };
  });
  if (!rows.length) return `${title} 暂无匹配的游戏内团队招募，可试试其他关键词或稍后再查。`;
  const source = "JX3API · 游戏内团牌采样 · 最多展示最近 8 条";
  return {
    text: [`【团队招募】${title}`, ...rows.map((row) => [row.label, row.value, row.detail].filter(Boolean).join(" · ")), source].join("\n"),
    card: { type: command, title, columns: ["活动 / 团长", "人数"], rows, source },
  };
}
