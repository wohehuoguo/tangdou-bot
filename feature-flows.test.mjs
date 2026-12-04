import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkSubscriptions } from "./activities.mjs";
import { parseCommand, parseMessageCommand, replyFor, resolveSelection } from "./commands.mjs";
import { checkPriceSubscriptions } from "./price-alerts.mjs";
import { aliasKey, calendarDay, changeChat, chatKey, chatState, openState } from "./state.mjs";
import { checkTeamReminders } from "./teams.mjs";
import { renderCard } from "./cards.mjs";

function marketGatewaysResponse() {
  return Response.json({
    code: 1,
    data: { list: [{ zone_id: "z05", servers: [
      { server_name: "梦江南", server_id: "gate0502" },
      { server_name: "幽月轮", server_id: "gate0503" },
      { server_name: "九天", server_id: "gate0504" },
      { server_name: "飞龙在天", server_id: "gate0505" },
      { server_name: "长安城", server_id: "gate0101" },
    ] }] },
  });
}

const boxStatus = (server_name, connect_state, fields = {}) => ({
  server_name, connect_state, channel: "zhcn_hd", zone_name: "电信区", ...fields,
});

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "tangdou-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, "store.json");
  const store = openState(path);
  const group = { store, scope: "group", targetId: "group-1", userId: "member-1", memberRole: "owner" };
  const privateChat = { store, scope: "c2c", targetId: "user-1", userId: "user-1" };
  const command = (text, context = group) => replyFor(parseCommand(text, chatState(context)), context);
  return { group, privateChat, path, command };
}

test("server settings are per chat and persist; a group member cannot change them", async (t) => {
  const { command, group, privateChat, path } = await setup(t);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    assert.equal(url.pathname, "/server/search");
    const input = url.searchParams.get("server");
    return Response.json(input === "双梦" ? { detail: { server: "梦江南" } } : { detail: null });
  });
  assert.match((await command("设置默认服务器 双梦", { ...group, memberRole: "member" })).text, /管理员/);
  assert.match((await command("服务器别名 家 梦江南")).text, /家 → 梦江南/);
  assert.match((await command("设置默认区服 家")).text, /默认区服已设为 梦江南/);
  assert.match((await command("设置默认区服 长安城", privateChat)).text, /长安城/);
  const settings = chatState({ ...group, store: openState(path) });
  assert.deepEqual(parseCommand("交易行 五行石 第2页", settings), { command: "交易行", name: "五行石", server: "梦江南", page: 2 });
  assert.deepEqual(parseCommand("交易行 家 五行石 2", settings), { command: "交易行", name: "五行石", server: "梦江南", page: 2 });
  assert.equal(parseCommand("开服", settings).server, "梦江南");
  assert.equal(parseCommand("全区开服", settings).server, undefined);
  assert.equal(chatState(privateChat).server, "长安城");
  assert.deepEqual(parseMessageCommand({
    kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content: "交易行 五行石", author: { id: "m" },
  }, "app", settings), { command: "交易行", name: "五行石", server: "梦江南" });
  assert.equal(parseMessageCommand({
    kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content: "今天先看看交易行", author: { id: "m" },
  }, "app", settings), null);
});

test("mainland server scope also applies to saved aliases, status and public market listings", async (t) => {
  const { command, group } = await setup(t);
  let statusRequests = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/server/search") {
      assert.equal(searchParams.get("server"), "傲血戰意");
      return Response.json({ detail: { server: "傲血戰意" } });
    }
    if (pathname === "/api/spider/server/server_state") {
      assert.equal(url.hostname, "spider2.jx3box.com");
      assert.equal(searchParams.size, 0);
      statusRequests++;
      return Response.json([
        boxStatus("飞龙在天", false, { zone_name: "双线区", maintain_time: 1796005329 }),
        boxStatus("梦江南", true),
        boxStatus("青梅煮酒", true),
        boxStatus("傲血戰意", true, { channel: "zhtw_hd" }),
        boxStatus("梦江南", false, { channel: "zhtw_hd" }),
      ]);
    }
    assert.equal(pathname, "/api/roles/search");
    return Response.json({
      items: ["傲血戰意", "梦江南", "青梅煮酒"].map((server_name, index) => ({
        server_name, consignment_id: String(100000000000 + index), sect: "纯阳", state: 5, price: 90000,
      })),
    });
  });
  changeChat(group, (chat) => {
    chat.server = "青梅煮酒";
    chat.aliases = { [aliasKey("我的服")]: "青梅煮酒", [aliasKey("海外")]: "傲血戰意" };
  });
  assert.match((await command("默认区服")).text, /飞龙在天/);
  const oldDefault = await command("开服");
  assert.match(oldDefault.text, /飞龙在天 · 暂不可连接/);
  assert.match(oldDefault.text, /最近维护 .*10:22/);
  assert.match(oldDefault.text, /剑网3魔盒/);
  assert.match((await command("开服 我的服")).text, /飞龙在天/);
  assert.match((await command("开服 双梦")).text, /梦江南 · 已开服/);
  assert.match((await command("开服 无此区服")).text, /未找到国服区服/);
  assert.match((await command("交易行 海外 五行石")).text, /未找到国服区服/);
  assert.match((await command("设置默认区服 傲血戰意")).text, /未找到国服区服/);
  assert.deepEqual((await command("全区开服")).card.rows.map(({ label }) => label), ["飞龙在天", "梦江南"]);
  assert.equal(statusRequests, 4);
  assert.deepEqual((await command("万宝楼 纯阳 1000")).card.rows.map(({ label }) => label), ["纯阳 · 梦江南"]);
});

test("appearance comparisons include public aliases and keep an observed date", async (t) => {
  const { command } = await setup(t);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.pathname === "/all-appearances/") return new Response('<a href="/appearance/%E7%8B%90%E9%87%91/">狐金</a>');
    if (url.pathname === "/api/appearances/period-changes") return Response.json({}, { status: 403 });
    assert.equal(url.pathname, "/api/appearances/grouped");
    const name = url.searchParams.get("keyword");
    const row = name === "六红" ? { name: "六红", min_price: 345678 } : name === "金发·璨月蝶心"
      ? { name, display_name: "狐金", min_price: 1998900, total_count: 25 } : null;
    return Response.json({ groups: row ? [row] : [] });
  });
  assert.match((await command("提交外观别名 我的狐 金发·璨月蝶心")).text, /我的狐 → 金发·璨月蝶心/);
  const comparison = await command("外观比价 我的狐、六红");
  assert.equal(comparison.card.rows.length, 2);
  assert.equal(comparison.card.rows[0].value, "¥19,989");
  const history = await command("外观走势 我的狐");
  assert.equal(history.card.chart.length, 0);
  assert.equal(history.card.rows.length, 1);
  assert.equal(history.card.chartUnit, "人民币元");
  assert.match(history.text, /满两天有效报价/);
});

test("team registration uses the sender and chat, and closing needs permission", async (t) => {
  const { group, command } = await setup(t);
  const id = (await command("开团 2 开荒")).text.match(/团号 ([a-f0-9]{8})/)[1];
  const member = { ...group, userId: "member-2", memberRole: "member" };
  assert.match((await command(`报名 ${id} 小白`, member)).text, /1\/2 人/);
  assert.match((await command(`报名 ${id} 新名字`, member)).text, /1\/2 人/);
  assert.match((await command(`看团 ${id}`, { ...group, targetId: "other-chat" })).text, /找不到/);
  assert.match((await command(`关团 ${id}`, member)).text, /团长/);
  assert.match((await command(`取消报名 ${id}`, member)).text, /已取消/);
  assert.match((await command(`关团 ${id}`)).text, /已关闭/);
});

test("status subscription stores the initial value and proactively sends one state change", async (t) => {
  const { group, command } = await setup(t);
  const member = { ...group, userId: "member-2", memberRole: "member" };
  let connected = false;
  let statusRequests = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    assert.equal(url.pathname, "/api/spider/server/server_state");
    statusRequests++;
    return Response.json([boxStatus("梦江南", connected), boxStatus("九天", true)]);
  });
  const messages = [];
  const notify = async (target, content) => messages.push([target.scope, target.targetId, content]);
  const subscribed = await command("订阅开服 双梦", member);
  assert.match(subscribed.text, /已订阅 开服状态 梦江南/);
  const id = subscribed.text.match(/· ([a-f0-9]{8})/)[1];
  assert.match((await command("订阅开服 九天")).text, /已订阅/);
  await checkSubscriptions(group.store, notify);
  assert.equal(statusRequests, 3);
  assert.equal(messages.length, 0);
  connected = null;
  await checkSubscriptions(group.store, notify);
  assert.equal(messages.length, 0);
  connected = true;
  await checkSubscriptions(group.store, notify);
  await checkSubscriptions(group.store, notify);
  assert.deepEqual(messages[0].slice(0, 2), ["group", "group-1"]);
  assert.match(messages[0][2], /梦江南 · 已开服/);
  assert.match(messages[0][2], /剑网3魔盒/);
  assert.equal(messages.length, 1);
  assert.match((await command(`取消订阅 ${id}`)).text, /已取消/);
});

test("gold uses the official in-sale listings with the selected server and units", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.hostname, "trade-api.seasunwbl.com");
    if (url.pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    assert.equal(url.searchParams.get("server_id"), "gate0502");
    assert.equal(url.searchParams.get("goods_type"), "1");
    return Response.json({
      code: 1, data: { list: [
        { server_name: "梦江南", state: 5, single_unit_size: 9001, single_count_price: 900, single_unit_price: 1000, remain_unit_count: 15 },
        { server_name: "长安城", state: 5, single_unit_size: 9999, single_count_price: 999, single_unit_price: 1000, remain_unit_count: 15 },
      ] },
    });
  });
  const reply = await replyFor(parseCommand("金价 梦江南"));
  assert.equal(reply.card.rows.length, 1);
  assert.match(reply.text, /900 金\/元/);
  assert.match(reply.text, /¥10 \/ 份/);
  assert.match(reply.text, /万宝楼官方在售/);
});

test("team plate honors a focused team, booking, role quotas, and slot moves", async (t) => {
  const { group, command } = await setup(t);
  const healer = { ...group, userId: "healer", memberRole: "member" };
  const tank = { ...group, userId: "tank", memberRole: "member" };
  assert.match((await command("开团 10 周六大战")).text, /0\/10 人/);
  await command("开团 小号团");
  assert.match((await command("团队聚焦 周六大战")).text, /默认团队/);
  assert.match((await command("限坑 奶 1")).text, /最多 1 位/);
  assert.match((await command("留坑 奶 云岚", healer)).text, /已预留 云岚/);
  assert.match((await command("报名 奶 飞星", tank)).text, /治疗名额已满/);
  assert.match((await command("报名 奶 云岚", healer)).text, /已报名 云岚/);
  assert.match((await command("团队附言 晚到十分钟", healer)).text, /附言/);
  assert.match((await command("报名 坦克 飞星", tank)).text, /已报名 飞星/);
  assert.match((await command("团队移动 12 21", tank)).text, /团长/);
  const moved = await command("团队移动 12 21");
  assert.equal(moved.card.roster[5].name, "飞星");
  assert.equal(moved.card.roster[0].note, "晚到十分钟");
  assert.equal(moved.card.stats[0].value, "2 人");
  assert.equal((await renderCard(moved.card)).readUInt32BE(0), 0x89504e47);
  assert.match((await command("我的团队", healer)).text, /周六大战/);
  assert.match((await command("团队统计")).text, /治疗 1 人/);
  assert.match((await command("关闭报名")).text, /已关闭报名/);
  assert.match((await command("报名 飞星", tank)).text, /暂停报名/);
  assert.match((await command("开启报名")).text, /已开启报名/);
  assert.match((await command("团队转让 21")).text, /转让给 飞星/);
  assert.match((await command("团队公告 明天记得上线", tank)).text, /明天记得上线/);
  assert.match((await command("团队公告 周六大战", tank)).text, /明天记得上线/);
});

test("existing rosters, including string-only signups, retain their members after a restart", async (t) => {
  const { group, path, command } = await setup(t);
  group.store.update((state) => {
    state.chats[chatKey(group)] = { teams: { abcdef12: {
      id: "abcdef12", title: "旧团", capacity: 10, created: Date.now(), owner: group.userId,
      players: { "member:old-player": "旧成员" },
    } } };
  });
  assert.equal((await command("看团 旧团")).card.roster[0].name, "旧成员");
  await command("报名 输出 新成员", { ...group, userId: "new-player", memberRole: "member" });
  const reopened = { ...group, store: openState(path) };
  const updated = await command("看团 abcdef12", reopened);
  assert.deepEqual(updated.card.roster.slice(0, 2).map(({ name }) => name), ["旧成员", "新成员"]);
});

test("group templates copy quotas and capacity without copying the roster", async (t) => {
  const { command } = await setup(t);
  await command("开团 10 模版团");
  await command("限坑 老板 0 模版团");
  await command("开启自动排序 模版团");
  await command("报名 治疗 样本 模版团");
  assert.match((await command("记住配置 模版团")).text, /默认设置/);
  assert.match((await command("开团 新团")).text, /0\/10 人/);
  assert.match((await command("老板报名 尝试 新团")).text, /老板名额已满/);
});

test("team scheduling persists one group reminder and respects retry and cancellation", async (t) => {
  const { group, path, command } = await setup(t);
  const created = await command("开团 定时团");
  const id = created.text.match(/团号 ([a-f0-9]{8})/)[1];
  const scheduled = Math.floor((Date.now() + 20 * 60_000) / 1_000) * 1_000;
  const date = new Date(scheduled + 8 * 60 * 60_000).toISOString().slice(0, 19);
  assert.match((await command(`团队定时 ${date} 定时团`)).text, /定于/);
  const store = openState(path);
  let attempts = 0;
  const notify = async (target, content) => {
    assert.deepEqual(target, { scope: "group", targetId: "group-1" });
    assert.match(content, /开团提醒.*定时团/);
    if (++attempts === 1) throw new Error("test transport unavailable");
  };
  await checkTeamReminders(store, notify, scheduled - 1);
  await checkTeamReminders(store, notify, scheduled);
  await checkTeamReminders(store, notify, scheduled + 60_000);
  assert.equal(attempts, 1);
  await checkTeamReminders(store, notify, scheduled + 120_000);
  await checkTeamReminders(store, notify, scheduled + 180_000);
  assert.equal(attempts, 2);
  assert.ok(chatState({ ...group, store }).teams[id].reminder.sentAt);
  assert.match((await command("团队定时 取消 定时团", { ...group, store })).text, /已取消定时/);
  assert.equal(chatState({ ...group, store }).teams[id].reminder, undefined);
});

test("raid signup shows the concrete job and icon, and asks for ambiguous specializations", async (t) => {
  const { group, command } = await setup(t);
  const member = (userId) => ({ ...group, userId, memberRole: "member" });
  await command("开团 10 职业验收");
  assert.match((await command("报名 策t 阿策", member("tank"))).text, /策T · 坦克/);
  assert.match((await command("报名 万花 奶 阿花", member("healer"))).text, /奶花 · 治疗/);
  assert.match((await command("报名 纯阳 阿纯", member("sword"))).text, /待填职业/);
  const waiting = await command("看团 职业验收");
  assert.equal(waiting.card.roster[2].job, undefined);
  assert.equal(waiting.card.roster[2].school, "纯阳");
  assert.match((await command("报名 剑纯", member("sword"))).text, /阿纯 · 剑纯 · 外功/);
  const { card, text } = await command("看团 职业验收");
  assert.deepEqual(card.roster.slice(0, 3).map(({ job, kungfu, role }) => [job, kungfu, role]), [
    ["策T", "铁牢律", "坦克"], ["奶花", "离经易道", "治疗"], ["剑纯", "太虚剑意", "外功"],
  ]);
  assert.match(card.roster[0].icon, /\/xf\/10062\.png$/);
  assert.match(text, /阿花 · 奶花/);
  assert.match((await command("团队统计")).text, /策T 1 · 奶花 1 · 剑纯 1/);
});

test("ordinary appearance cards show dated published averages separate from the asking price", async (t) => {
  const { group, command } = await setup(t);
  const day = (daysAgo) => calendarDay(Date.now() - daysAgo * 86_400_000);
  const title = "白玉冠·试样";
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.pathname === "/api2/aijx3-wj/goods/getGoodsDetail") {
      return Response.json({ code: "0", data: { goodsName: title, priceNum: 288.5 } });
    }
    if (url.pathname === "/api/appearances/grouped") {
      return Response.json({ groups: [{ name: title, min_price: 199900, announce_min_price: 190000, avg_price_30: 180000 }] });
    }
    assert.equal(url.pathname, "/api/appearances/period-changes");
    assert.equal(url.searchParams.get("name"), title);
    return Response.json({ name: title, metrics: { price: { as_of: day(1), now: 180000, changes: {
      d1: { base: 190000, base_date: day(2) },
      d7: { base: 200000, base_date: day(8) },
      d30: { base: 260000, base_date: day(46) },
    } } } });
  });
  const quote = await command("外观 白玉冠");
  assert.equal(quote.card.hero.value, "¥1,999");
  assert.deepEqual(quote.card.stats.map(({ value }) => value), ["¥288.5", "0 件", "¥1,900", "¥1,800"]);
  assert.deepEqual(quote.card.chart.map(({ value }) => value), [2000, 1900, 1800]);
  assert.match(quote.card.chartCaption, /成交均价/);
  assert.equal(quote.card.chartSummary, "−10.0%");
  assert.ok(group.store.read().history[`alias:${title}`].trackUntil > Date.now());
  const trend = await command("外观走势 白玉冠");
  assert.equal(trend.card.columns[1], "30 天成交均价");
  assert.equal(trend.card.rows[0].value, "¥1,800");
  assert.equal((await renderCard(quote.card)).readUInt32BE(0), 0x89504e47);
});

test("auction prices show fresh samples and only compare servers in the official list", async (t) => {
  const { command } = await setup(t);
  const id = "1_95558";
  const otherId = "1_95559";
  const name = "测试石（甲）";
  const otherName = "测试石（乙）";
  const items = [{ id, Name: name, Quality: 4 }, { id: otherId, Name: otherName, Quality: 3 }];
  const stamp = (daysAgo) => Date.parse(`${calendarDay(Date.now() - daysAgo * 86_400_000)}T00:00:00+08:00`) / 1000;
  const quote = (item, daysAgo, price) => ({ item_id: item, server: "梦江南", timestamp: stamp(daysAgo), price, sample: 20 });
  const dailyRequests = new Map();
  let includeSnapshots = false;
  let includeHourly = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/cms/pvx/item/group") return Response.json({ data: [{ items: items.map((item) => ({ item_id: item.id, label: item.Name })) }] });
    if (pathname.startsWith("/item_merged/id")) return Response.json({ list: items });
    if (pathname.startsWith("/item_merged/name")) return Response.json({ list: [] });
    if (pathname.startsWith("/api/item-price/")) {
      const latest = stamp(0) + 60;
      const previous = { server: "梦江南", created: stamp(1), unit_price: 2 };
      const moreRecent = [
        { server: "梦江南", created: latest, unit_price: 740000000 },
        { server: "梦江南", created: latest, unit_price: 750000000 },
        { server: "幽月轮", created: latest + 60, unit_price: 1 },
      ];
      const prices = includeSnapshots && pathname.includes(id) ? [previous, ...moreRecent] : [previous];
      return Response.json({ data: { prices } });
    }
    assert.equal(pathname, "/api/auction/");
    const params = JSON.parse(init.body);
    if (params.aggregate_type === "daily") {
      const { item_id: itemId } = params;
      assert.equal(params.server, "梦江南");
      dailyRequests.set(itemId, (dailyRequests.get(itemId) ?? 0) + 1);
      return Response.json([quote(itemId, 18, 8000), quote(itemId, 6, 10000), quote(itemId, 1, 11000)]);
    }
    const hourly = (params.item_ids ?? [params.item_id]).map((itemId) => quote(itemId, 0, itemId === id ? 763980000 : 99990000));
    hourly.push(quote(id, 1, 2), { ...quote(id, 0, 2500000000), server: "傲血戰意" });
    if (!params.server) {
      hourly.push(
        { ...quote(id, 0, 745000000), server: "幽月轮" },
        { ...quote(id, 0, 1000000000), server: "九天" },
        { ...quote(id, 0, 2600000000), server: "青梅煮酒" },
        { ...quote(id, 0, 1), server: "其他未收录区服" },
      );
    }
    return Response.json(includeHourly ? hourly : []);
  });
  assert.match((await command("设置默认区服 梦江南")).text, /梦江南/);
  const list = await command("交易行 梦江南 测试石");
  assert.equal(list.card.type, "交易行");
  assert.match(list.card.columns[1], /采样时间/);
  assert.equal(list.card.rows.length, 2);
  const row = list.card.rows.find((item) => item.id === id);
  assert.deepEqual(row.trend.map(({ value }) => value), [1, 1.1]);
  assert.equal(row.trendSummary, "+10.0%");
  assert.equal(row.value, "7.64 万金");
  assert.equal(list.card.rows.find((item) => item.id === otherId).value, "9,999金");
  const single = await command(`交易行 ${name}`);
  assert.equal(single.card.type, "交易行详情");
  assert.equal(single.card.title, name);
  assert.equal(single.card.hero.value, row.value);
  assert.match(single.card.hero.label, /小时采样/);
  assert.doesNotMatch(single.text, /挂单样本/);
  assert.deepEqual(single.selections, [{ server: "梦江南", name: id }]);
  assert.deepEqual(single.pageContext, { server: "梦江南", name, page: 1, pages: 1 });
  const detail = await command(`交易行走势 梦江南 ${id}`);
  assert.deepEqual(detail.card.chart.map(({ value }) => value), [0.8, 1, 1.1]);
  assert.match(detail.card.chartTitle, /本服日采样价/);
  assert.deepEqual(single.card.chart, detail.card.chart);
  assert.equal(dailyRequests.get(id), 1);
  assert.equal((await renderCard(list.card)).readUInt32BE(0), 0x89504e47);
  includeSnapshots = true;
  const freshList = await command("交易行 测试石");
  const freshRow = freshList.card.rows.find((item) => item.id === id);
  assert.equal(freshRow.value, "7.4 万金");
  assert.match(freshRow.detail, /挂单样本最低/);
  assert.match(freshList.card.rows.find((item) => item.id === otherId).detail, /小时采样/);
  assert.doesNotMatch(freshList.text, /7\.64 万金/);
  const freshDetail = await command(`交易行 ${name}`);
  assert.equal(freshDetail.card.hero.value, "7.4 万金");
  assert.match(freshDetail.card.hero.label, /挂单样本/);
  assert.match(freshDetail.card.hero.detail, /^采样时间 /);
  assert.deepEqual(freshDetail.card.comparison.map(({ label }) => label), ["幽月轮", "九天"]);
  assert.deepEqual(freshDetail.card.stats, [
    { label: "挂单样本数", value: "2 条" },
    { label: "跨服小时采样最低", value: "7.45 万金", detail: "幽月轮" },
    { label: "跨服小时采样最高", value: "10 万金", detail: "九天" },
  ]);
  assert.doesNotMatch(freshDetail.text, /傲血戰意|其他未收录区服/);
  assert.doesNotMatch(freshDetail.text, /7\.64 万金/);
  assert.equal((await renderCard(freshDetail.card)).readUInt32BE(0), 0x89504e47);
  includeHourly = false;
  const listingOnly = await command(`交易行 ${name}`);
  assert.equal(listingOnly.card.hero.value, "7.4 万金");
  assert.deepEqual(listingOnly.selections, [{ server: "梦江南", name: id }]);
});

test("trade lists distinguish equipment variants by item level, stats and special effects", async (t) => {
  const { command } = await setup(t);
  const name = "测试冠·内·荒";
  const critical = { type: "atAllTypeCriticalStrike", label: "全会心等级提高604" };
  const strain = { type: "atStrainBase", label: "无双等级提高676" };
  const effect = { type: "atSkillEventHandler", label: '<Text>text="进入战斗后使会心等级提高563点。" font=101 </text>' };
  const innerAttack = { type: "atMagicAttackPowerBase", label: "内功攻击提高262" };
  const items = [
    { id: "7_900001", Name: name, IsEquip: true, Level: 1280, attributes: [innerAttack, critical, strain, effect] },
    { id: "7_900002", Name: name, IsEquip: true, Level: 1280, attributes: [innerAttack, { label: "内功破防等级提高604" }, strain] },
  ];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/cms/pvx/item/group") return Response.json({ data: [{ items: items.map((item) => ({ item_id: item.id, label: item.Name })) }] });
    if (pathname.startsWith("/item_merged/")) return Response.json({ list: items });
    if (pathname.startsWith("/api/item-price/")) return Response.json({ data: { prices: [] } });
    assert.equal(pathname, "/api/auction/");
    const params = JSON.parse(init.body);
    if (params.aggregate_type === "daily") return Response.json([]);
    return Response.json((params.item_ids ?? [params.item_id]).map((id) => ({
      item_id: id, server: "梦江南", timestamp: Math.floor(Date.now() / 1000), price: 450000000,
    })));
  });
  const list = await command("交易行 梦江南 测试冠");
  assert.equal(list.card.type, "交易行");
  const [first, second] = items.map(({ id }) => list.card.rows.find((row) => row.id === id));
  assert.equal(first.label, second.label);
  assert.equal(first.equipment.level, 1280);
  assert.equal(first.equipment.effects.length, 1);
  assert.equal(second.equipment.effects.length, 0);
  assert.match(first.variant, /内攻 262.*会心 604.*无双 676/);
  assert.match(second.variant, /破防 604/);
  assert.match(list.text, /1280品 · 特效/);
  const detail = await replyFor({ command: "交易行详细", ...list.selections.find(({ name: id }) => id === first.id) });
  assert.deepEqual(detail.card.equipment.stats[1], { label: "全会心", value: "604" });
  assert.match(detail.text, /特效 · 进入战斗后使会心等级提高563点/);
  assert.equal((await renderCard(list.card)).readUInt32BE(0), 0x89504e47);
  assert.equal((await renderCard(detail.card)).readUInt32BE(0), 0x89504e47);
});

test("price subscriptions share the group quota and follow the selected equipment ID", async (t) => {
  const { command, group } = await setup(t);
  const another = { ...group, targetId: "group-2" };
  const admin = { ...group, userId: "member-2", memberRole: "admin" };
  const member = { ...group, userId: "member-3", memberRole: undefined };
  const otherMember = { ...member, userId: "member-4" };
  const name = "订阅测试冠";
  const [first, second] = ["7_111001", "7_111002"];
  const items = [
    { id: first, Name: name, IsEquip: true, Level: 1280, attributes: [{ label: "内功会心等级提高604" },
      { type: "atSkillEventHandler", label: "增加会心的测试特效" }] },
    { id: second, Name: name, IsEquip: true, Level: 1280, attributes: [{ label: "内功破防等级提高604" }] },
  ];
  let listingPrice = 120_000_000;
  const queriedListings = [];
  const batches = [];
  let appearanceReads = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/cms/pvx/item/group") {
      return Response.json({ data: [{ items: [{ item_id: first, label: name }] }] });
    }
    if (pathname.startsWith("/item_merged/name/")) return Response.json({ list: items });
    if (pathname.startsWith("/item_merged/id/")) {
      const ids = decodeURIComponent(pathname.split("/").at(-1)).split(",");
      return Response.json({ list: items.filter(({ id }) => ids.includes(id)) });
    }
    if (pathname === "/api/appearances/grouped") {
      appearanceReads++;
      assert.ok(["狐金", "金发·璨月蝶心"].includes(searchParams.get("keyword")));
      return Response.json({ groups: [{ name: "金发·璨月蝶心", display_name: "狐金", min_price: 1_990_000 }] });
    }
    if (pathname === "/api/spider/server/server_state") return Response.json([boxStatus("梦江南", true)]);
    if (pathname === "/api/roles/search") return Response.json({ items: [] });
    const now = Math.floor(Date.now() / 1000);
    if (pathname.startsWith("/api/item-price/")) {
      const id = pathname.split("/")[3];
      queriedListings.push(id);
      return Response.json({ data: { prices: id === first ? [
        { server: "梦江南", created: now - 60, unit_price: listingPrice },
      ] : [] } });
    }
    assert.equal(pathname, "/api/auction/");
    const { server, item_ids } = JSON.parse(init.body);
    assert.equal(server, "梦江南");
    batches.push(item_ids);
    return Response.json([{ item_id: second, server, timestamp: now - 1000, price: 90_000_000 },
      { item_id: first, server, timestamp: now, price: 1 }]);
  });
  const asked = await command(`订阅交易行 双梦 ${name} 1万金`, member);
  assert.match(asked.text, /1280品.*会心 604.*特效.*#7_111001/);
  assert.match(asked.text, /1280品.*破防 604.*#7_111002/);
  assert.equal(asked.selections.length, 2);
  assert.equal(chatState(group).subscriptions, undefined);
  const selected = resolveSelection(parseCommand("1"), { items: asked.selections, expires: Date.now() + 60_000 });
  assert.match((await replyFor(selected, member)).text, /会心 604.*#7_111001/);
  assert.match((await command(`订阅交易行 双梦 id_${second} 10000金`, admin)).text, /破防 604.*#7_111002/);
  assert.match((await replyFor(selected, another)).text, /已订阅/);
  assert.match((await command("订阅外观 狐金 20000元", member)).text, /已订阅/);
  assert.match((await command("订阅外观 狐金 19000元", another)).text, /已订阅/);
  assert.match((await command("订阅开服 双梦")).text, /已订阅/);
  assert.match((await command("订阅外观 狐金 21000元")).text, /已订阅/);
  const added = await Promise.all([command("订阅外观 狐金 22000元"), command("订阅外观 狐金 23000元")]);
  assert.equal(added.filter((reply) => reply.text.startsWith("已订阅")).length, 1);
  assert.equal(added.filter((reply) => reply.text.includes("最多 5 条")).length, 1);
  assert.match((await command("蹲号 纯阳 1000")).text, /已订阅/);
  assert.match((await command("订阅列表")).text, /价格 5\/5 条 · 其他 2\/8 条/);
  assert.match((await command("订阅外观 狐金 25000元")).text, /最多 5 条/);

  appearanceReads = 0;
  const sent = [];
  const notify = async (sub, text) => { sent.push({ sub, text }); };
  await checkPriceSubscriptions(group.store, notify);
  assert.deepEqual(queriedListings.sort(), [first, second]);
  assert.deepEqual(batches, [[second]]);
  assert.equal(appearanceReads, 1);
  assert.equal(sent.some(({ sub }) => sub.itemId === first), false);
  assert.match(sent.find(({ sub }) => sub.itemId === second).text, /破防 604.*#7_111002[\s\S]*小时采样价 9,000金.*采样时间/);
  assert.equal(sent.some(({ sub }) => sub.kind === "appearance-price" && sub.targetId === group.targetId), true);
  const count = sent.length;
  await checkPriceSubscriptions(group.store, notify);
  assert.equal(sent.length, count);

  listingPrice = 100_000_000;
  await checkPriceSubscriptions(group.store, notify);
  assert.deepEqual(sent.slice(count).map(({ sub }) => sub.targetId).sort(), [group.targetId, another.targetId]);
  assert.match(sent.at(-1).text, /会心 604.*#7_111001[\s\S]*挂单样本最低价 10,000金/);
  const own = sent.find(({ sub }) => sub.itemId === first && sub.targetId === group.targetId).sub;
  assert.match((await command(`取消订阅 ${own.id}`, otherMember)).text, /自己创建/);
  assert.match((await command(`取消订阅 ${own.id}`, member)).text, /已取消/);
  assert.match((await command("订阅列表")).text, /价格 4\/5 条 · 其他 2\/8 条/);
});
