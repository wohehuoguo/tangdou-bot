import { randomBytes, randomInt } from "node:crypto";
import { calendarDay, changeChat, chatState, mayManage, memberKey } from "./state.mjs";
import { professionFor } from "./professions.mjs";

const minute = 60_000;
const day = 24 * 60 * minute;
const teamId = () => randomBytes(4).toString("hex");
const displayDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });
const roles = new Map([
  ["t", "坦克"], ["坦克", "坦克"], ["奶", "治疗"], ["hps", "治疗"], ["治疗", "治疗"],
  ["dps", "输出"], ["输出", "输出"], ["内功", "内功"], ["外功", "外功"], ["老板", "老板"],
]);
const rolesInOrder = ["坦克", "治疗", "外功", "内功", "输出", "老板"];
const normalize = (name) => name.normalize("NFKC").toLowerCase();
const currentRole = (value) => roles.get(normalize(value ?? ""));
const positionLabel = (slot) => `${Math.floor((slot - 1) / 5) + 1}${(slot - 1) % 5 + 1}`;

export const teamCommands = [
  "开团", "确认开团", "取消开团", "团列表", "团队助手", "看团", "我的团队", "报名", "老板报名", "取消报名",
  "留坑", "取消预留", "团队附言", "团队移动", "团队排序", "团队开关", "开启自动排序", "关闭自动排序",
  "记住配置", "关闭记住配置",
  "限坑", "取消限坑", "团队统计", "团队聚焦", "团队顺序", "团队转让", "团队黑本",
  "团队人数", "团队公告", "团队改名", "团队定时", "开启报名", "关闭报名", "关团", "关全团",
];
const guide = [
  "【糖豆包 · 团队助手】",
  "开团 周六大战 · 开团 10 开荒 · 看团",
  "每群只有一个当前团。已有团时，按提示确认覆盖，原团和名单可通过团号查看。",
  "报名 策T 角色名 · 报名 奶花 角色名 · 报名 剑纯 角色名 · 老板报名 角色名",
  "留坑 苍T · 取消预留 · 取消报名 · 我的团队 · 团队统计",
  "团长可发 团队公告 开团前上线 · 团队定时 明天 20:00 · 关闭报名",
  "可发 团队移动 11 21 换位置，11 代表一队一号。管理指令末尾可加团名或团号。",
].join("\n");

function isRecent(team, now) {
  return (team.expires ?? team.created + 7 * day) > now;
}

function openTeams(chat, now) {
  const teams = Object.values(chat.teams ?? {}).filter((team) => !team.closed && isRecent(team, now));
  return teams.sort((a, b) => Number(b.id === chat.focusedTeam) - Number(a.id === chat.focusedTeam)
    || b.created - a.created || a.id.localeCompare(b.id));
}

function positionNumber(input, capacity) {
  if (!/^\d{1,2}$/.test(input ?? "")) return 0;
  const legacySlot = Number(input);
  const groupSlot = /^[1-5][1-5]$/.test(input) ? (Number(input[0]) - 1) * 5 + Number(input[1]) : legacySlot;
  return groupSlot >= 1 && groupSlot <= capacity ? groupSlot : 0;
}

function roster(team) {
  const slots = new Map();
  const pending = [];
  for (const [key, value] of Object.entries(team.players ?? {})) {
    const entry = typeof value === "string" ? { key, name: value } : { ...value, key };
    if (entry.slot > 0 && entry.slot <= team.capacity && !slots.has(entry.slot)) slots.set(entry.slot, entry);
    else pending.push(entry);
  }
  for (let slot = 1; slot <= team.capacity && pending.length; slot++) {
    if (!slots.has(slot)) slots.set(slot, { ...pending.shift(), slot });
  }
  return Array.from({ length: team.capacity }, (_, index) => slots.get(index + 1) ?? { slot: index + 1 });
}

function saveRoster(team, entries) {
  team.players = Object.fromEntries(entries.filter((entry) => entry.key).map(({ key, ...entry }) => [key, entry]));
}

function filterTarget(chat, visible, input, now) {
  if (!input) return undefined;
  const normalized = normalize(input).replace(/^#/, "");
  if (/^[a-f0-9]{8}$/.test(normalized)) {
    const exact = chat.teams?.[normalized];
    return exact && isRecent(exact, now) ? exact : undefined;
  }
  if (/^[1-9]\d?$/.test(normalized)) return visible[Number(normalized) - 1];
  return visible.find((team) => normalize(team.title) === normalized)
    ?? Object.values(chat.teams ?? {}).find((team) => isRecent(team, now) && normalize(team.title) === normalized);
}

function teamSelection(chat, visible, args, now, wholeTarget, joining) {
  const find = (value) => filterTarget(chat, visible, value, now);
  if (wholeTarget && args.length) return { team: find(args.join(" ")), detail: [] };
  const first = args[0];
  const isSignupLabel = joining && (currentRole(first) || professionFor(first));
  const head = /^#?[\da-f]{8}$/i.test(first ?? "") || (!isSignupLabel && (joining || args.length > 1)
    && find(first) && (joining || !/^\d{1,2}$/.test(first ?? ""))) ? first : undefined;
  if (head) return { team: find(head), detail: args.slice(1) };
  if (args.length > 1) {
    for (let cut = 1; cut < args.length; cut++) {
      const tail = args.slice(cut).join(" ");
      if (/^#?[a-f0-9]{8}$/i.test(tail) || (find(tail) && !/^\d{1,2}$/.test(tail))) {
        return { team: find(tail), detail: args.slice(0, cut) };
      }
    }
  }
  return { team: visible[0], detail: args };
}

function formatTeam(team) {
  const entries = roster(team).map((entry) => ({
    ...entry, profession: professionFor(entry.kungfu ?? entry.school, entry.role),
  }));
  const occupied = entries.filter((entry) => entry.key);
  const reserved = occupied.filter((entry) => entry.reserved).length;
  const status = team.closed ? "已关闭" : team.registrationClosed ? "暂停报名" : "报名中";
  const title = `【${team.title}】团号 ${team.id} · ${occupied.length}/${team.capacity} 人 · ${status}`;
  const time = team.scheduledAt ? `开团 ${displayDate.format(team.scheduledAt)}` : "";
  const note = team.closed || team.registrationClosed ? "" : "报名 职业 角色名 · 取消报名";
  const lines = occupied.map((entry) => [
    `${positionLabel(entry.slot)} ${entry.name}`, entry.profession?.label ?? "待填职业",
    entry.role, entry.reserved && "预留", entry.note,
  ].filter(Boolean).join(" · "));
  return {
    text: [title, time, team.announcement, ...lines, note].filter(Boolean).join("\n"),
    card: {
      type: "团队名单", title: team.title, subtitle: [`团号 ${team.id}`, status, time].filter(Boolean).join(" · "),
      stats: [
        { label: "已报名", value: `${occupied.length - reserved} 人` },
        { label: "预留", value: `${reserved} 位` },
        { label: "已占 / 总人数", value: `${occupied.length} / ${team.capacity}` },
      ],
      roster: entries.map(({ slot, name, role, reserved, note, profession }) => ({
        position: positionLabel(slot), name, role, reserved, note,
        job: profession?.label, kungfu: profession?.kungfu, school: profession?.school, icon: profession?.icon,
      })),
      description: team.announcement,
      note,
      source: "糖豆包 · 本群团队",
    },
  };
}

function mayEditTeam(context, team) {
  return team.owner === context.userId || mayManage(context);
}

function requestTeam(context, args, now, chat, current) {
  const explicitSize = /^\d{1,2}$/.test(args[0] ?? "");
  const template = chat.teamTemplate ?? {};
  const capacity = explicitSize ? Number(args[0]) : template.capacity ?? 25;
  const title = args.slice(explicitSize ? 1 : 0).join(" ");
  if (capacity < 2 || capacity > 25 || !title || title.length > 50) return "发「开团 周六大战」或「开团 10 开荒」，人数可设为 2–25。";
  if (!current) return createTeam(context, now, chat, { title, capacity, owner: context.userId });
  const request = { id: teamId(), previousId: current.id, title, capacity, owner: context.userId, expires: now + 3 * minute };
  changeChat(context, (draft) => { draft.teamReplacement = request; });
  const count = Object.keys(current.players ?? {}).length;
  return `开「${title}」将覆盖当前团「${current.title}」（已占 ${count}/${current.capacity} 位）。旧名单会保留在团号 ${current.id}，新团需要重新报名。\n团长或群管理员可在 3 分钟内发「确认开团 ${request.id}」。发「取消开团 ${request.id}」可撤销。`;
}

function confirmTeam(context, command, args, now, chat, current) {
  const request = chat.teamReplacement;
  if (!request || args.length !== 1 || args[0] !== request.id || request.expires <= now || request.previousId !== current?.id) {
    return "这条开团申请已失效或确认码不对。请重新发「开团 团名」获取提示。";
  }
  if (command === "取消开团") {
    if (request.owner !== context.userId && !mayEditTeam(context, current)) return "请申请人、团长或群管理员撤销。";
    changeChat(context, (draft) => { delete draft.teamReplacement; });
    return "已撤销开团申请，原团继续报名。";
  }
  if (!mayEditTeam(context, current)) return "请当前团长或群管理员确认覆盖。";
  return createTeam(context, now, chat, request);
}

function createTeam(context, now, chat, { title, capacity, owner }) {
  const template = chat.teamTemplate ?? {};
  let id;
  do { id = teamId(); } while (chat.teams?.[id]);
  const team = {
    id, title, capacity, created: now, expires: now + 30 * day, owner, players: {},
    autoSort: template.autoSort === true, limits: { ...template.limits },
  };
  changeChat(context, (next) => {
    const teams = next.teams ??= {};
    for (const saved of Object.values(teams)) {
      if (!isRecent(saved, now)) delete teams[saved.id];
      else saved.closed = true;
    }
    teams[id] = team;
    delete next.teamReplacement;
    delete next.focusedTeam;
    delete next.lastTeam;
    delete next.teamOrder;
  });
  return formatTeam(team);
}

function arrange(entries, capacity) {
  const rank = (entry) => {
    const ordinal = rolesInOrder.indexOf(entry.role);
    return ordinal < 0 ? rolesInOrder.length : ordinal;
  };
  const sorted = entries.filter((entry) => entry.key).sort((a, b) => rank(a) - rank(b) || a.slot - b.slot);
  return Array.from({ length: capacity }, (_, index) => ({ ...sorted[index], slot: index + 1 }));
}

function quotaFull(team, entries, key, role) {
  const categories = ["输出", "内功", "外功"].includes(role) ? ["输出", role] : [role];
  return [...new Set(categories)].find((category) => {
    const limit = team.limits?.[category];
    if (!Number.isInteger(limit)) return false;
    return entries.filter((entry) => entry.key && entry.key !== key && (category === "输出"
      ? ["输出", "内功", "外功"].includes(entry.role) : entry.role === category)).length >= limit;
  });
}

function signupInput(args) {
  let role;
  let profession;
  let used = 0;
  for (const word of args.slice(0, 2)) {
    const duty = currentRole(word);
    const candidate = professionFor(word);
    if (!role && duty) role = duty;
    else if (!profession && candidate) profession = candidate;
    else break;
    used++;
  }
  return { role, profession, name: args.slice(used).join(" ") };
}

function signup(command, team, args, context, canEdit) {
  const current = roster(team);
  const key = memberKey(context);
  const byMember = current.find((entry) => entry.key === key);
  const { role, profession: entered, name: provided } = signupInput(args);
  const profession = entered && professionFor(entered.kungfu ?? entered.school, role);
  if (provided.length > 36) return "角色名最多 36 个字。";
  if (team.registrationClosed && !canEdit) return "这个团已暂停报名，可以联系团长。";
  const rolesInChat = chatState(context).roles?.[key] ?? [];
  const name = provided || byMember?.name || (rolesInChat.length === 1 ? rolesInChat[0].name : "") || context.displayName || "QQ 群成员";
  const adminHold = command === "留坑" && canEdit && Boolean(provided) && provided !== byMember?.name;
  if (!adminHold && command === "留坑" && byMember && !byMember.reserved) return "你已报名这个团，可以用「报名」更新角色或职责。";
  const selected = adminHold
    ? current.find((entry) => entry.key?.startsWith("reserve:") && entry.name === name)
    : byMember;
  const school = profession?.school ?? selected?.school;
  const sameSchool = school === selected?.school;
  const kungfu = profession?.kungfu ?? (sameSchool ? selected?.kungfu : undefined);
  const inferred = profession?.role ?? (sameSchool ? selected?.role : undefined);
  const duty = role === "输出" && ["内功", "外功"].includes(profession?.role) ? profession.role : role;
  const desiredRole = command === "老板报名" ? "老板" : duty ?? inferred;
  if (!selected && current.some((entry) => entry.key?.startsWith("reserve:") && entry.name === name) && command !== "留坑") {
    return "这个角色已有团长预留的位置，请让团长确认并取消预留后再报名。";
  }
  const slot = selected?.slot ?? current.find((entry) => !entry.key)?.slot;
  if (!slot) return "这个团已满员。";
  const entryKey = selected?.key ?? (adminHold ? `reserve:${teamId()}` : key);
  const limited = quotaFull(team, current, entryKey, desiredRole);
  if (limited) return `${limited}名额已满，可以联系团长。`;
  current[slot - 1] = { ...selected, slot, key: entryKey, name, school, kungfu, role: desiredRole, reserved: command === "留坑" };
  changeChat(context, (chat) => {
    const teamNow = chat.teams[team.id];
    saveRoster(teamNow, teamNow.autoSort ? arrange(current, team.capacity) : current);
  });
  const saved = chatState(context).teams[team.id];
  const savedSlot = saved.players[entryKey].slot;
  const job = professionFor(kungfu ?? school, desiredRole);
  const labels = [job?.label ?? "待填职业", desiredRole, positionLabel(savedSlot)].filter(Boolean).join(" · ");
  return `【${team.title}】${command === "留坑" ? "已预留" : "已报名"} ${name} · ${labels} · ${Object.keys(saved.players).length}/${team.capacity} 人`;
}

function withdraw(command, team, args, context, canEdit) {
  const entries = roster(team);
  const mine = entries.find((entry) => entry.key === memberKey(context));
  const target = args.length ? locate(entries, args.join(" "), team.capacity) : mine;
  if (!target?.key) return command === "取消预留" ? "没有找到相应的预留位置。" : "你还没有给这个团报名。";
  if (target.key !== memberKey(context) && !canEdit) return "只有团长或群管理员可以调整其他人的位置。";
  if (command === "取消预留" && !target.reserved) return "这个位置已有正式报名，可以用「取消报名」退出。";
  const remaining = entries.filter((entry) => entry.key !== target.key);
  changeChat(context, (chat) => saveRoster(chat.teams[team.id], team.autoSort ? arrange(remaining, team.capacity) : remaining));
  return `已取消「${team.title}」的${target.reserved ? "预留" : "报名"} · ${target.name}。`;
}

function locate(entries, input, capacity) {
  const position = positionNumber(input, capacity);
  if (position) return entries[position - 1];
  const names = entries.filter((entry) => entry.key && normalize(entry.name) === normalize(input));
  return names.length === 1 ? names[0] : undefined;
}

function scheduledTime(args, now) {
  const sample = args.join(" ").replace("T", " ");
  const special = sample.match(/^(今天|明天|后天)\s*(\d{1,2}:\d{2})(?::(\d{2}))?$/);
  const short = sample.match(/^(\d{1,2}[-/]\d{1,2})?\s*(\d{1,2}:\d{2})$/);
  const full = sample.match(/^(\d{4}[-/]\d{1,2}[-/]\d{1,2})\s+(\d{1,2}:\d{2})(?::(\d{2}))?$/);
  if (!special && !short && !full) return 0;
  const today = calendarDay(now);
  const date = special ? calendarDay(now + ["今天", "明天", "后天"].indexOf(special[1]) * day)
    : full?.[1] ?? (short[1] ? `${today.slice(0, 4)}-${short[1]}` : today);
  const fullDate = date.split(/[-/]/).map((part) => part.padStart(2, "0")).join("-");
  const [clockHour, clockMinute] = (special?.[2] ?? full?.[2] ?? short[2]).split(":");
  if (+clockHour > 23 || +clockMinute > 59 || Number(special?.[3] ?? full?.[3] ?? 0) > 59) return 0;
  const value = Date.parse(`${fullDate}T${clockHour.padStart(2, "0")}:${clockMinute}:${special?.[3] ?? full?.[3] ?? "00"}+08:00`);
  return Number.isFinite(value) && calendarDay(value) === fullDate ? value : 0;
}

function typeStats(team) {
  const entries = roster(team).filter((entry) => entry.key);
  const counts = new Map();
  const jobs = new Map();
  for (const entry of entries) {
    const role = entry.role ?? "未填职责";
    counts.set(role, (counts.get(role) ?? 0) + 1);
    const job = professionFor(entry.kungfu ?? entry.school, entry.role)?.label ?? "待填职业";
    jobs.set(job, (jobs.get(job) ?? 0) + 1);
  }
  return [`【${team.title} · 职责统计】`,
    ...[...counts].map(([role, count]) => `${role} ${count} 人${team.limits?.[role] !== undefined ? ` / 上限 ${team.limits[role]}` : ""}`),
    ...(jobs.size ? ["【职业分布】", [...jobs].map(([job, count]) => `${job} ${count}`).join(" · ")] : []),
    `预留 ${entries.filter((entry) => entry.reserved).length} 位 · 空位 ${team.capacity - entries.length}`,
  ].join("\n");
}

const targetOnly = new Set([
  "看团", "团队统计", "团队聚焦", "团队黑本", "团队排序", "团队开关", "开启自动排序", "关闭自动排序",
  "开启报名", "关闭报名", "关团", "记住配置",
]);

const managersOnly = new Set([
  "团队人数", "团队改名", "团队定时", "团队聚焦", "团队顺序", "团队转让",
  "团队移动", "团队排序", "开启自动排序", "关闭自动排序", "限坑", "取消限坑", "开启报名", "关闭报名", "关团",
]);
const signupCommands = new Set(["报名", "老板报名", "留坑"]);
const optionalTarget = new Set(["取消报名", "取消预留", "团队公告", "团队附言"]);

export function teams(command, args, context) {
  if (command === "团队助手") return guide;
  if (context?.scope !== "group") return "开团和报名请在 QQ 群内使用。";
  const now = Date.now();
  let chat = chatState(context);
  const [current, ...older] = openTeams(chat, now);
  if (older.length) {
    changeChat(context, (draft) => {
      for (const team of older) draft.teams[team.id].closed = true;
      delete draft.lastTeam;
      delete draft.teamOrder;
    });
    chat = chatState(context);
  }
  const visible = current ? [current] : [];
  const key = memberKey(context);
  if (command === "团列表") return current ? formatTeam(current) : "本群暂无开团。发「开团 周六大战」创建。";
  if (command === "我的团队") return current?.players?.[key] ? formatTeam(current) : "你还没有报名或预留本群的当前团。";
  if (command === "开团") return requestTeam(context, args, now, chat, current);
  if (command === "确认开团" || command === "取消开团") return confirmTeam(context, command, args, now, chat, current);
  if (command === "关全团") {
    if (!mayManage(context)) return "请群主或管理员关闭本群的全部团队。";
    if (args[0] !== "确认") return "发「关全团 确认」关闭本群所有团队。";
    if (current) changeChat(context, (draft) => {
      draft.teams[current.id].closed = true;
      delete draft.teamReplacement;
    });
    return `已关闭本群 ${visible.length} 个团队。`;
  }
  if (command === "团队聚焦" && args.join(" ") === "清除") {
    if (!mayManage(context)) return "请群主或管理员清除本群的默认团队。";
    return current ? `本群当前团是「${current.title}」，报名会进入这个团。` : "本群暂无开团。";
  }
  if (command === "关闭记住配置") {
    if (!mayManage(context)) return "请群主或管理员清除本群的默认开团配置。";
    changeChat(context, (draft) => delete draft.teamTemplate);
    return "已清除本群默认开团配置。";
  }
  const selectOnly = targetOnly.has(command) || (optionalTarget.has(command) && args.length > 0
    && !/^\d{1,2}$/.test(args.join(" ")) && Boolean(filterTarget(chat, visible, args.join(" "), now)));
  const joining = signupCommands.has(command);
  const { team, detail } = teamSelection(chat, visible, args, now, selectOnly, joining);
  if (!team) return "找不到这个团。可以发「团列表」查看，或发「开团 周六大战」创建。";
  if (command === "看团") return formatTeam(team);
  if (command === "团队统计") return typeStats(team);
  if (team.closed) return current && joining ? `这个团已经关闭。发「报名 职业 角色名」可报名当前团「${current.title}」。` : "这个团已经关闭。";
  const canEdit = mayEditTeam(context, team);
  if (managersOnly.has(command) && !canEdit) return command === "关团" ? "团长或群管理员可以关团。" : "这项设置由团长或群管理员修改。";
  if (joining) return signup(command, team, detail, context, canEdit);
  if (["取消报名", "取消预留"].includes(command)) return withdraw(command, team, detail, context, canEdit);
  const edit = (change) => changeChat(context, (draft) => change(draft.teams[team.id], draft));

  if (command === "关团") {
    edit((draft, all) => {
      draft.closed = true;
      if (all.focusedTeam === draft.id) delete all.focusedTeam;
      delete all.teamReplacement;
    });
    return `已关闭「${team.title}」。`;
  }
  if (command === "团队开关") {
    return `【${team.title}】报名${team.registrationClosed ? "已关闭" : "已开启"} · 自动排序${team.autoSort ? "已开启" : "已关闭"}。\n发「开启报名」「关闭报名」或「开启自动排序」「关闭自动排序」修改。`;
  }
  if (command === "记住配置") {
    if (!mayManage(context)) return "请群主或管理员保存本群的默认开团配置。";
    edit((draft, all) => {
      all.teamTemplate = { capacity: draft.capacity, autoSort: draft.autoSort, limits: { ...draft.limits } };
    });
    return `已将「${team.title}」的人数、自动排序和名额上限保存为本群开团默认设置。`;
  }
  if (command === "开启报名" || command === "关闭报名") {
    edit((draft) => { draft.registrationClosed = command === "关闭报名"; });
    return `「${team.title}」已${command}，原有名单保留。`;
  }
  if (command === "团队聚焦" || command === "团队顺序") return `本群当前团是「${team.title}」，报名会进入这个团。`;
  if (command === "团队人数") {
    const capacity = Number(detail[0]);
    const entries = roster(team).filter((entry) => entry.key);
    if (detail.length !== 1 || !Number.isInteger(capacity) || capacity < 2 || capacity > 25) return "发「团队人数 10 [团名]」，可设为 2–25 人。";
    if (entries.length > capacity) return "新人数小于当前占位数，请先调整报名或预留。";
    edit((draft) => {
      draft.capacity = capacity;
      if (entries.some(({ slot }) => slot > capacity)) {
        saveRoster(draft, entries.map((entry, index) => ({ ...entry, slot: index + 1 })));
      }
    });
    return formatTeam(chatState(context).teams[team.id]);
  }
  if (command === "团队改名") {
    const newName = detail.join(" ");
    if (!newName || newName.length > 50) return "发「团队改名 团号 新名称」。";
    edit((draft) => { draft.title = newName; });
    return `团号 ${team.id} 已改名为「${newName}」。`;
  }
  if (command === "团队公告") {
    const content = detail.join(" ");
    if (!content) return team.announcement ? `【${team.title} · 公告】\n${team.announcement}` : `「${team.title}」暂无公告。`;
    if (!canEdit) return "请团长或群管理员修改团队公告。";
    if (content.length > 130) return "公告最多 130 个字。发「团队公告 清除」可清空。";
    edit((draft) => { draft.announcement = content === "清除" ? "" : content; });
    return content === "清除" ? "团队公告已清空。" : `【${team.title} · 公告】\n${content}`;
  }
  if (command === "团队定时") {
    const input = detail.join(" ");
    if (input === "取消") {
      edit((draft) => { delete draft.scheduledAt; delete draft.reminder; });
      return `「${team.title}」已取消定时和提醒。`;
    }
    const scheduledAt = scheduledTime(detail, now);
    if (scheduledAt <= now || scheduledAt > now + 30 * day) return "发「团队定时 明天 20:00 [团名]」，可安排未来 30 天内的时间。";
    edit((draft) => {
      draft.scheduledAt = scheduledAt;
      draft.expires = Math.max(draft.expires ?? draft.created + 7 * day, scheduledAt + day);
      draft.reminder = { id: teamId(), at: scheduledAt };
    });
    return `「${team.title}」定于 ${displayDate.format(scheduledAt)} 开团。到点提醒需要本群允许糖豆包主动发言。`;
  }
  const entries = roster(team);
  if (command === "团队转让") {
    const recipient = locate(entries, detail.join(" "), team.capacity);
    if (!recipient?.key?.startsWith("member:") || recipient.reserved) return "发「团队转让 位置 [团名]」，例如 11。接任人需要已正式报名。";
    edit((draft) => { draft.owner = recipient.key.slice("member:".length); });
    return `「${team.title}」已转让给 ${recipient.name}。`;
  }
  if (command === "团队黑本") {
    const available = entries.filter((entry) => entry.key && !entry.reserved);
    return available.length ? `「${team.title}」随机抽中 ${available[randomInt(available.length)].name}。` : "这个团还没有正式报名的成员。";
  }
  if (command === "团队附言") {
    const position = positionNumber(detail[0], team.capacity);
    const target = position ? entries[position - 1] : entries.find((entry) => entry.key === key);
    const note = detail.slice(position ? 1 : 0).join(" ");
    if (!target?.key) return "先报名或预留再写附言。团长也可指定位置，例如「团队附言 11 晚到十分钟」。";
    if (target.key !== key && !canEdit) return "你可以修改自己的附言。";
    if (!note) return target.note ? `${target.name} · ${target.note}` : `${target.name} 暂无附言。`;
    if (note.length > 45) return "附言最多 45 个字。发「团队附言 清除」可删除。";
    target.note = note === "清除" ? "" : note;
    edit((draft) => saveRoster(draft, entries));
    return note === "清除" ? "附言已清除。" : `已保存 ${target.name} 的附言。`;
  }
  if (command === "团队移动") {
    const [from, to] = detail.map((value) => positionNumber(value, team.capacity));
    if (detail.length !== 2 || !from || !to || !entries[from - 1].key) return "发「团队移动 11 21 [团名]」，11 代表一队一号。";
    const first = entries[from - 1];
    const second = entries[to - 1];
    entries[from - 1] = { ...second, slot: from };
    entries[to - 1] = { ...first, slot: to };
    edit((draft) => saveRoster(draft, entries));
    return formatTeam(chatState(context).teams[team.id]);
  }
  if (command === "团队排序" || command.endsWith("自动排序")) {
    edit((draft) => {
      if (command !== "团队排序") draft.autoSort = command === "开启自动排序";
      if (command !== "关闭自动排序") saveRoster(draft, arrange(entries, team.capacity));
    });
    if (command === "关闭自动排序") return "已关闭自动排序，当前名单顺序保留。";
    return formatTeam(chatState(context).teams[team.id]);
  }
  if (command === "限坑" || command === "取消限坑") {
    const role = currentRole(detail[0]);
    const amount = Number(detail[1]);
    if (!role || (command === "限坑" && (detail.length !== 2 || !Number.isInteger(amount) || amount < 0 || amount > team.capacity))) {
      return "发「限坑 治疗 3」或「取消限坑 治疗」。可用职责为坦克、治疗、输出、内功、外功、老板。";
    }
    edit((draft) => {
      draft.limits ??= {};
      if (command === "取消限坑") delete draft.limits[role];
      else draft.limits[role] = amount;
    });
    return command === "取消限坑" ? `已取消 ${role} 的名额限制。` : `${role} 最多 ${amount} 位，现有报名保留。`;
  }
  return guide;
}

export async function checkTeamReminders(store, notify, now = Date.now()) {
  for (const key of Object.keys(store.read().chats)) {
    if (!key.startsWith("group:")) continue;
    const current = () => openTeams(store.read().chats[key] ?? {}, now)[0];
    const team = current();
    const reminder = team?.reminder;
    if (!reminder || reminder.at > now || now - reminder.at > 15 * minute
      || reminder.sentAt || reminder.retryAfter > now) continue;
    let outcome;
    try {
      const counts = Object.keys(team.players ?? {}).length;
      await notify({ scope: "group", targetId: key.slice(6) }, [
        `【开团提醒】${team.title} · ${displayDate.format(reminder.at)}`,
        `已占 ${counts}/${team.capacity} 个位置 · 看团 ${team.id}`,
        team.announcement,
      ].filter(Boolean).join("\n"));
      outcome = { sentAt: now };
    } catch {
      outcome = { retryAfter: now + 2 * minute };
    }
    const latest = current();
    if (latest?.id === team.id && latest.reminder?.id === reminder.id) {
      store.update((state) => Object.assign(state.chats[key].teams[team.id].reminder, outcome));
    }
  }
}
