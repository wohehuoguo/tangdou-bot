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
import { createMinefield, minefieldRules, revealMinefield } from "./minefield-board.mjs";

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

test("minefield opens a playable board, shares it in groups, and handles difficulty and game over", async (t) => {
  const { group, privateChat, path, command } = await setup(t);
  const player = { ...group, memberRole: "member" };
  const otherPlayer = { ...player, userId: "member-2" };
  const ownBoard = (context) => chatState(context).minefield?.[context.scope === "group" ? "shared" : `member:${context.userId}`];
  const coordinate = (rules, index) => rules.columns[index % rules.size] + (Math.floor(index / rules.size) + 1);
  assert.deepEqual(parseMessageCommand({
    kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content: "<@app> 扫雷 普通",
  }, "app", {}), { command: "扫雷", args: ["普通"] });

  for (const [difficulty, rules] of minefieldRules) {
    const { card } = await command(`扫雷 重开 ${difficulty}`, player);
    const game = ownBoard(player);
    const cells = card.grid.flat();
    assert.equal(card.columns.length, rules.size);
    assert.equal(new Set(game.mines).size, rules.mines);
    assert.ok([rules.start, ...rules.neighbors[rules.start]].every((cell) => cells[cell].kind === "open"));
    const candidates = cells.flatMap(({ kind, count }, index) => {
      if (kind !== "open") return [];
      const covered = rules.neighbors[index].filter((cell) => cells[cell].kind === "covered");
      return covered.length === count ? covered : [];
    });
    assert.ok(candidates.length > 0 && candidates.every((cell) => game.mines.includes(cell)));
    assert.ok(cells.every(({ kind }) => !["mine", "hit"].includes(kind)));
    const png = await renderCard(card);
    assert.equal(png.readUInt32BE(0), 0x89504e47);
  }

  const hard = minefieldRules.get("困难");
  const mine = ownBoard(player).mines[0];
  const spot = coordinate(hard, mine);
  const flag = await command(`扫雷 标记 ${spot}`, player);
  assert.equal(flag.card.grid.flat()[mine].kind, "flag");
  const stillCovered = await command(`扫雷 ${spot}`, player);
  assert.match(stillCovered.card.caption, /先发/);
  const resumed = { ...player, store: openState(path) };
  assert.deepEqual(ownBoard(resumed), ownBoard(player));
  assert.equal((await command("扫雷", otherPlayer)).card.difficulty, "困难");
  const locked = await command("扫雷 普通", otherPlayer);
  assert.equal(locked.card.difficulty, "困难");
  assert.match(locked.card.caption, /重开 普通/);
  assert.equal((await command("扫雷", privateChat)).card.difficulty, "简单");
  assert.deepEqual(ownBoard(player).flags, [mine]);
  await command(`扫雷 标记 ${spot}`, player);
  const loss = await command(`扫雷 ${spot}`, player);
  assert.ok(loss.card.lost);
  assert.equal(loss.card.grid.flat()[mine].kind, "hit");
  assert.equal(loss.card.grid.flat().filter(({ kind }) => kind === "hit" || kind === "mine").length, hard.mines);
  assert.ok((await command("扫雷 重开", player)).card.grid.flat().every(({ kind }) => kind !== "hit"));
  assert.equal(ownBoard(player).difficulty, "困难");

  assert.match((await command("扫雷 L12", privateChat)).text, /A1–H8/);
  const easy = minefieldRules.get("简单");
  const game = ownBoard(privateChat);
  for (const index of easy.neighbors.keys()) {
    if (!game.mines.includes(index) && !ownBoard(privateChat).opened.includes(index)) {
      await command(`扫雷 ${coordinate(easy, index)}`, privateChat);
    }
  }
  assert.ok((await command("扫雷", privateChat)).card.victory);
});

test("minefield shortcuts work after opening a board and apply mixed moves in order", async (t) => {
  const { group, privateChat, command } = await setup(t);
  const other = { ...group, userId: "other-member" };
  const parsed = (text, context = group) => parseMessageCommand({
    kind: context.scope, rawEventType: "GROUP_MESSAGE_CREATE", content: text, author: { id: context.userId },
  }, "app", chatState(context));
  const send = (text, context = group) => replyFor(parsed(text, context), context);
  const own = () => chatState(group).minefield.shared;
  assert.equal(parsed("标记 B3"), null);
  await command("扫雷 困难");
  assert.equal(parsed("翻开 A1", other).command, "扫雷");
  assert.equal(parsed("A1 翻格", other).command, "扫雷");
  assert.equal(parsed("翻开 A1", { ...other, targetId: "another-group" }), null);
  assert.equal(parsed("翻开 A1", privateChat), null);
  assert.equal(parsed("翻开书的第一章"), null);
  assert.match((await send("翻凯 A1", other)).text, /请发「翻开 A1」/);
  assert.equal(parsed("翻凯 A1", { ...other, targetId: "another-group" }), null);
  assert.equal(parsed("翻开 A1 看攻略"), null);
  assert.equal(parsed("B3"), null);
  assert.equal(parsed("标记 A1, 翻开"), null);

  const rules = minefieldRules.get("困难");
  const seeded = { difficulty: "困难", mines: [...rules.fallback], opened: [], flags: [], hit: null };
  revealMinefield(seeded, rules, rules.start);
  changeChat(group, (chat) => { chat.minefield.shared = seeded; });
  const coordinate = (index) => rules.columns[index % rules.size] + (Math.floor(index / rules.size) + 1);
  const [mine, otherMine, lastMine] = own().mines;
  const [safe, otherSafe] = rules.neighbors.map((_, index) => index)
    .filter((index) => !own().opened.includes(index) && !own().mines.includes(index));
  const batch = await send(`标记 ${coordinate(mine)}、${coordinate(otherMine)}\n翻开 ${coordinate(safe)} ${coordinate(otherSafe)}`, other);
  assert.deepEqual(own().flags, [mine, otherMine]);
  assert.equal(batch.card.grid.flat()[safe].kind, "open");
  assert.equal(batch.card.grid.flat()[otherSafe].kind, "open");
  assert.match(batch.card.caption, /已执行/);
  assert.match((await send(`标记 ${coordinate(lastMine)} Z99`)).text, /A1–L12/);
  assert.deepEqual(own().flags, [mine, otherMine]);

  const ended = await send(`标记 ${coordinate(mine)}；翻开 ${coordinate(mine)}；标记 ${coordinate(lastMine)}`);
  assert.ok(ended.card.lost);
  assert.match(ended.card.caption, /余 1 步未执行/);
  assert.deepEqual(own().flags, [otherMine]);

  await command("扫雷", privateChat);
  assert.equal(parsed("翻开 B3", privateChat).command, "扫雷");
  const restart = await send("扫雷 重开");
  assert.equal(restart.card.difficulty, "困难");
  const [first, second] = own().mines.map(coordinate);
  const prefixed = await send(`扫雷 标记 ${first}，${second}`);
  assert.equal(prefixed.card.flagged, "旗帜 2/28");
});

test("a legacy group resumes the board that members played and a new member can flip a named square", async (t) => {
  const { group } = await setup(t);
  const rules = minefieldRules.get("简单");
  const played = createMinefield(rules);
  const untouched = createMinefield(rules);
  played.flags.push(played.mines[0]);
  changeChat(group, (chat) => { chat.minefield = { "member:one": untouched, "member:two": played }; });
  const context = { ...group, userId: "new-member" };
  const index = rules.neighbors.findIndex((_, cell) => !played.mines.includes(cell) && !played.opened.includes(cell));
  const coordinate = rules.columns[index % rules.size] + (Math.floor(index / rules.size) + 1);
  const action = parseMessageCommand({
    kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content: `<@app> ${coordinate} 翻格`, author: { id: context.userId },
  }, "app", chatState(context));
  const reply = await replyFor(action, context);
  const { minefield } = chatState(context);
  assert.deepEqual(minefield.shared.mines, played.mines);
  assert.deepEqual(minefield.shared.flags, played.flags);
  assert.equal(reply.card.grid.flat()[index].kind, "open");
  assert.match(reply.card.caption, new RegExp(`已翻开 ${coordinate}`));
  assert.equal(minefield["member:two"].opened.includes(index), false);
});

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
    if (url.pathname === "/all-appearances/") return new Response([
      '<a href="/appearance/%E7%8B%90%E9%87%91/">狐金</a>',
      '<a href="/appearance/%E7%BA%A2%E5%8F%91%C2%B7%E8%B5%A4%E5%BD%B1/">五红</a>',
    ].join("\n"));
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

test("account search accepts optional unordered filters and shows official experience and owned looks", async (t) => {
  const { command, privateChat } = await setup(t);
  const id = "2026120700123456";
  const lookNames = ["夜斩白·黯然", "红发·赤影", "定风波·黑枭散羽"];
  const options = new Map([
    ["夜斩白", [{ name: lookNames[0], abbr: "黑夜斩白" }, { name: "夜斩白·苍穹", abbr: "蓝夜斩白" }]],
    ["五红", [{ name: lookNames[1], abbr: "五红" }, { name: "红发·鲛人歌", abbr: "十五红" }]],
    ["一代黑", [{ name: lookNames[2], abbr: "一代黑" }, { name: "特·舟雨眠礼盒", abbr: "一代黑花朝盒" }]],
  ]);
  const filterRequests = [];
  const listing = { consignment_id: id, server_name: "梦江南", sect: "纯阳", shape: "成男", camp: "浩气盟",
    state: 5, price: 7_650_000, equipment_point: 25_000, details_count: 63, crawled_ts: 1796645048 };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/roles/appearance-options") return Response.json({ items: options.get(searchParams.get("keyword")) ?? [] });
    if (pathname === "/all-appearances/") return new Response(`<a href="/appearance/${encodeURIComponent(lookNames[1])}/">五红</a>`);
    if (pathname === "/api/roles/search") {
      filterRequests.push(Object.fromEntries(searchParams));
      if (searchParams.get("apps")?.includes("苍穹")) return Response.json({ items: [] });
      return Response.json({ items: [listing, { ...listing, consignment_id: "2026120700123458", price: 8_000_001 },
        { ...listing, consignment_id: "2026120700123459", state: 1 }] });
    }
    if (pathname === "/api/roles/appearance-summaries") {
      assert.ok(JSON.parse(init.body).ids.includes(id));
      return Response.json({ [id]: { appearances: [{ name: lookNames[1], display_name: "五红" }, { name: "金陵凤", display_name: "一代金" }] } });
    }
    assert.equal(pathname, "/api/buyer/goods/list");
    assert.equal(searchParams.get("goods_type"), "2");
    return Response.json({ code: 1, data: { list: [{ consignment_id: id, attrs: { role_experience_point: 180_012, role_level: 130 } }] } });
  });
  const commandText = "万宝楼 一代黑 80000 成南 夜斩白 五红 纯阳";
  const parsed = parseMessageCommand({ kind: "c2c", content: commandText, author: { id: "player" } }, "app");
  const result = await replyFor(parsed, privateChat);
  assert.equal(result.card.rows.length, 1);
  assert.deepEqual(result.card.filters.slice(0, 2), ["纯阳", "成男"]);
  assert.match(result.text, /资历 180,012 · 装分 25,000 · 等级 130/);
  assert.match(result.text, /五红（红发·赤影）/);
  assert.match(result.text, /外观 一代金/);
  assert.match(result.text, /¥76,500/);
  assert.equal(filterRequests.length, 2);
  assert.ok(filterRequests.every(({ sect, shape, max_price, app_mode }) => sect === "纯阳" && shape === "成男" && max_price === "8000000" && app_mode === "all"));
  assert.deepEqual(filterRequests[0].apps.split(",").sort(), [...lookNames].sort());
  assert.equal((await renderCard(result.card)).readUInt32BE(0), 0x89504e47);
  await command("万宝楼 纯阳", privateChat);
  assert.equal(filterRequests.at(-1).max_price, undefined);
  assert.equal(filterRequests.at(-1).shape, undefined);
  assert.match((await command("万宝楼 五虹", privateChat)).text, /你可能想查 五红/);
});

test("looks up the exact public consignment ID without rounding or using account search filters", async (t) => {
  const { command } = await setup(t);
  const id = "2026120700123456789";
  const nearbyId = "2026120700123456788";
  const listing = { consignment_id: id, state: 5, single_unit_price: 123400, server_name: "梦江南",
    attrs: { role_sect: "五毒", role_shape: "成男", role_camp: "浩气盟", role_experience_point: 27350, role_equipment_point: 16757,
      role_level: 50, role_hair_count: 20 } };
  let upstreamFailure = false;
  let state = 5;
  let hasLooks = true;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/roles/appearance-summaries") {
      assert.deepEqual(JSON.parse(init.body).ids, [id]);
      return Response.json(hasLooks ? { [id]: { appearances: [{ name: "测试外观" }] } } : {});
    }
    assert.equal(pathname, "/api/buyer/goods/list");
    assert.equal(searchParams.get("goods_type"), "2");
    const requested = searchParams.get("consignment_id");
    assert.ok([id, nearbyId, "2026120700123456777"].includes(requested));
    if (upstreamFailure) return Response.json({ code: 0 });
    const rows = requested === id ? [{ ...listing, consignment_id: nearbyId }, { ...listing, state }] : [];
    return Response.json({ code: 1, data: { list: rows } });
  });
  const reply = await command(`万宝楼 ${id}`);
  assert.equal(reply.card.type, "万宝楼寄售详情");
  assert.equal(reply.card.rows[0].label, "五毒 · 成男 · 梦江南");
  assert.equal(reply.card.rows[0].value, "¥1,234");
  assert.equal(reply.card.rows[0].detail, `商品 ${id}`);
  assert.match(reply.text, /资历 27,350 · 装分 16,757 · 等级 50/);
  assert.match(reply.text, /外观 测试外观/);
  assert.equal((await renderCard(reply.card)).readUInt32BE(0), 0x89504e47);
  assert.match((await command("万宝楼 2026120700123456777")).text, /未找到寄售编号/);
  assert.match((await command(`万宝楼 ${id} 五毒`)).text, /只填写该商品的完整数字编号/);
  state = 3;
  hasLooks = false;
  const preview = await command(`万宝楼 ${id}`);
  assert.equal(preview.card.title, "公示中");
  assert.match(preview.text, /外观收集 发型 20/);
  upstreamFailure = true;
  assert.match((await command(`万宝楼 ${id}`)).text, /万宝楼官方查询暂不可用/);
});

test("one roster serves the whole group and replacing it needs confirmation", async (t) => {
  const { group, command } = await setup(t);
  const id = (await command("开团 2 开荒")).text.match(/团号 ([a-f0-9]{8})/)[1];
  const member = { ...group, userId: "member-2", memberRole: "member" };
  assert.match((await command(`报名 ${id} 小白`, member)).text, /1\/2 人/);
  assert.match((await command(`报名 ${id} 新名字`, member)).text, /1\/2 人/);
  assert.match((await command(`看团 ${id}`, { ...group, targetId: "other-chat" })).text, /找不到/);
  assert.match((await command(`关团 ${id}`, member)).text, /团长/);
  assert.match((await command(`取消报名 ${id}`, member)).text, /已取消/);
  assert.match((await command("报名 策T 阿策", member)).text, /开荒.*1\/2 人/);
  const ask = await command("开团 新团", member);
  assert.match(ask.text, /覆盖当前团「开荒」/);
  const code = ask.text.match(/确认开团 ([a-f0-9]{8})/)[1];
  assert.match((await command(`确认开图 ${code}`)).text, new RegExp(`请发「确认开团 ${code}」`));
  assert.equal((await command("看团")).card.title, "开荒");
  assert.match((await command(`确认开团 ${code}`, member)).text, /团长或群管理员/);
  assert.match((await command("报名 奶秀 阿秀", { ...member, userId: "member-3" })).text, /开荒.*2\/2 人/);
  assert.match((await command(`取消开团 ${code}`, member)).text, /已撤销/);
  assert.match((await command(`确认开团 ${code}`)).text, /已失效/);
  const next = (await command("开团 新团", member)).text.match(/确认开团 ([a-f0-9]{8})/)[1];
  assert.equal((await command(`确认开团 ${next}`)).card.title, "新团");
  assert.match((await command(`报名 ${id} 阿策`, member)).text, /已经关闭.*当前团「新团」/);
  assert.match((await command("报名 策T 阿策", member)).text, /新团.*1\/25 人/);
  assert.match((await command("报名 奶秀 阿秀", { ...member, userId: "member-3" })).text, /新团.*2\/25 人/);
  assert.equal((await command(`看团 ${id}`)).card.roster[0].name, "阿策");
  assert.match((await command("关团", member)).text, /已关闭「新团」/);
  assert.match((await command("团列表")).text, /暂无开团/);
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

test("team plate honors booking, role quotas, and slot moves", async (t) => {
  const { group, command } = await setup(t);
  const healer = { ...group, userId: "healer", memberRole: "member" };
  const tank = { ...group, userId: "tank", memberRole: "member" };
  assert.match((await command("开团 10 周六大战")).text, /0\/10 人/);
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
    state.chats[chatKey(group)] = { focusedTeam: "abcdef12", lastTeam: { "member:new-player": "abcdef13" }, teams: {
      abcdef12: { id: "abcdef12", title: "旧团", capacity: 10, created: Date.now() - 100, owner: group.userId,
        players: { "member:old-player": "旧成员" } },
      abcdef13: { id: "abcdef13", title: "另一个旧团", capacity: 10, created: Date.now(), owner: group.userId,
        players: { "member:other-player": "历史成员" } },
    } };
  });
  assert.equal((await command("看团 旧团")).card.roster[0].name, "旧成员");
  await command("报名 输出 新成员", { ...group, userId: "new-player", memberRole: "member" });
  const reopened = { ...group, store: openState(path) };
  const updated = await command("看团 abcdef12", reopened);
  assert.deepEqual(updated.card.roster.slice(0, 2).map(({ name }) => name), ["旧成员", "新成员"]);
  const archived = await command("看团 abcdef13", reopened);
  assert.match(archived.text, /已关闭/);
  assert.equal(archived.card.roster[0].name, "历史成员");
});

test("group templates copy quotas and capacity without copying the roster", async (t) => {
  const { command } = await setup(t);
  await command("开团 10 模版团");
  await command("限坑 老板 0 模版团");
  await command("开启自动排序 模版团");
  await command("报名 治疗 样本 模版团");
  assert.match((await command("记住配置 模版团")).text, /默认设置/);
  const pending = (await command("开团 新团")).text.match(/确认开团 ([a-f0-9]{8})/)[1];
  assert.match((await command(`确认开团 ${pending}`)).text, /0\/10 人/);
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

test("the separate stone search finds drops and school loot across pages and renders their attributes", async (t) => {
  const { command } = await setup(t);
  const link = ({ id, Name }) => {
    const [table, index] = id.split("_");
    return `<Text>text="[${Name}]" name="iteminfolink" script="this.dwTabType=${table} this.dwIndex=${index}" </text>`;
  };
  const equipment = (id, Name, TypeLabel, labels, RecommendXfs = []) => ({
    id, Name, TypeLabel, IsEquip: true, Level: 1110, RecommendXfs,
    attributes: labels.map((label) => ({ label })),
  });
  const belt = equipment("7_930001", "答踪带", "腰带", ["加速等级提高374"]);
  const shirt = equipment("7_930002", "苍黎·濯音衣", "上衣", ["加速等级提高374"], [10448]);
  const weapon = equipment("6_930001", "延词琴", "琴", ["加速等级提高374", "阴性内功会心等级提高570", "无双等级提高624"], [10447]);
  const healingWeapon = equipment("6_930003", "尺动琴", "琴", ["内功会心等级提高570", "无双等级提高624"], [10448]);
  const otherWeapon = equipment("6_930002", "花彻笔", "笔类", ["无双等级提高624"], [10021]);
  const ring = equipment("8_930001", "合烁戒", "戒指", ["根骨提高136", "内功会心等级提高187", "无双等级提高273"], [10447]);
  const otherRing = equipment("8_930002", "另一枚戒", "戒指", ["根骨提高136", "内功会心等级提高187", "内功会心效果提高155"], [10448]);
  const token = { id: "5_930099", Name: "苍黎衣·长歌", Desc: `使用：打开随身商店换取如下装备。${link(shirt)}` };
  const stone = (id, suffix, ...drops) => ({
    id, Name: `普通洛阳之战·史朝义·${suffix}`, TypeLabel: "瑰石", Desc: `使用说明${drops.map(link).join("")}`,
  });
  const beltStone = stone("5_930001", "甲子", belt, ring);
  const tokenStone = stone("5_930002", "甲丑", token);
  const weaponStone = stone("5_930003", "甲寅", weapon, healingWeapon);
  const otherStone = stone("5_930004", "甲卯", otherWeapon, otherRing);
  const fill = Array.from({ length: 10 }, (_, i) => stone(`5_${931000 + i}`, `测试${i}`, otherWeapon));
  const namedItem = { id: "5_930098", Name: "长歌牌子" };
  const items = [belt, shirt, weapon, healingWeapon, otherWeapon, ring, otherRing,
    token, beltStone, tokenStone, weaponStone, otherStone, namedItem, ...fill];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/api/platform/setting/gateways") return marketGatewaysResponse();
    if (pathname === "/api/item-price/5_930003/detail") return Response.json({ data: { prices: [
      { server: "梦江南", unit_price: 30000000, created: 1796623000 },
    ] } });
    if (pathname.startsWith("/api/item-price/")) return Response.json({ data: { prices: [] } });
    if (pathname === "/api/cms/pvx/item/group") {
      return Response.json({ data: [{ items: [{ item_id: namedItem.id, label: namedItem.Name }] }] });
    }
    if (pathname.startsWith("/item_merged/name/")) {
      const keyword = decodeURIComponent(pathname.split("/").at(-1));
      if (keyword !== "普通洛阳之战") return Response.json({ list: items.filter(({ Name }) => Name === keyword) });
      return Response.json({
        pages: 2,
        list: searchParams.get("page") === "2" ? [weaponStone, otherStone] : [beltStone, tokenStone, ...fill],
      });
    }
    if (pathname.startsWith("/item_merged/id/")) {
      const ids = decodeURIComponent(pathname.split("/").at(-1)).split(",");
      if (ids.length === 1 && ids[0] === weaponStone.id) return Response.json({ list: [] });
      return Response.json({ list: items.filter(({ id }) => ids.includes(id)) });
    }
    assert.equal(pathname, "/api/auction/");
    const params = JSON.parse(init.body);
    if (params.aggregate_type === "daily") return Response.json([]);
    return Response.json((params.item_ids ?? [params.item_id]).filter((id) => id !== beltStone.id && id !== weaponStone.id)
      .map((id) => ({ item_id: id, server: "梦江南", timestamp: 1796622000, price: 15000000 })));
  });

  const first = await command("交易行瑰石 双梦");
  assert.equal(first.card.heading, "交易行瑰石");
  assert.equal(first.card.rows.length, 12);
  const listedToken = first.card.rows.find(({ id }) => id === tokenStone.id).drops[0];
  assert.equal(listedToken.name, token.Name);
  assert.equal(listedToken.options[0].equipment.level, 1110);
  const pagination = resolveSelection({ pageDelta: 1 }, { items: first.selections, pageContext: first.pageContext, expires: Date.now() + 10000 });
  assert.equal(pagination.command, "交易行瑰石");
  const second = await replyFor(pagination);
  assert.equal(second.pageContext.page, 2);
  assert.match(second.text, /延词琴.*3,000金.*挂单样本最低/);
  assert.deepEqual(second.card.rows.find(({ id }) => id === weaponStone.id).drops[0].equipment.stats[0],
    { label: "加速", value: "374" });
  assert.match(second.text, /延词琴 1110品 加速 374/);
  const listImage = await renderCard(second.card);
  assert.equal(listImage.readUInt32BE(0), 0x89504e47);
  assert.ok(listImage.readUInt32BE(20) > 400, "drop attributes should have their own space on the list image");
  const weaponNumber = second.card.rows.find(({ id }) => id === weaponStone.id).number;
  const selected = resolveSelection({ selection: weaponNumber }, { items: second.selections, expires: Date.now() + 10000 });
  assert.match((await replyFor(selected)).text, /额外掉落\n延词琴.*\n.*阴性内功会心 570/);

  const reverse = await command("交易行瑰石 双梦 答踪带");
  assert.equal(reverse.card.title, beltStone.Name);
  assert.equal(reverse.card.hero.value, "暂无报价样本");
  assert.deepEqual(reverse.card.drops[0].equipment.stats, [{ label: "加速", value: "374" }]);
  assert.match(reverse.text, /答踪带 · 1110 品\n加速 374/);
  assert.equal((await renderCard(reverse.card)).readUInt32BE(0), 0x89504e47);

  const tokenReply = await command("交易行瑰石 双梦 长歌牌子");
  assert.equal(tokenReply.card.title, tokenStone.Name);
  assert.equal(tokenReply.card.drops[0].options[0].name, shirt.Name);
  assert.equal(tokenReply.card.drops[0].options[0].equipment.level, 1110);

  const weaponReply = await command("交易行瑰石 双梦 长歌武器");
  assert.equal(weaponReply.card.title, weaponStone.Name);
  assert.equal(weaponReply.card.drops[0].name, weapon.Name);
  const ringReply = await command("交易行瑰石 双梦 根骨会无戒指");
  assert.equal(ringReply.card.title, beltStone.Name);
  assert.deepEqual(ringReply.card.drops.filter(({ matched }) => matched).map(({ name }) => name), [ring.Name]);
  const combined = await command("交易行瑰石 双梦 莫问会无琴");
  assert.equal(combined.card.title, weaponStone.Name);
  assert.deepEqual(combined.card.drops.filter(({ matched }) => matched).map(({ name }) => name), [weapon.Name]);
  assert.match(combined.text, /延词琴.*符合筛选/);
  assert.match(combined.text, /阴性内功会心 570 · 无双 624/);
  assert.ok((await renderCard(combined.card)).readUInt32BE(20) > 400);
  assert.equal((await command("交易行瑰石 双梦 戒指 + 会心 + 无双 + 根骨")).card.title, beltStone.Name);
  const exchangeMatch = await command("交易行瑰石 双梦 相知加速上衣");
  assert.equal(exchangeMatch.card.title, tokenStone.Name);
  assert.ok(exchangeMatch.card.drops[0].options[0].matched);
  assert.match((await command("交易行瑰石 双梦 莫问会效琴")).text, /未找到符合/);
  assert.equal((await command("交易行 双梦 长歌牌子")).card.title, namedItem.Name);
  assert.equal((await command(`交易行 双梦 ${beltStone.Name}`)).card.drops[0].name, belt.Name);
  await command("设置默认区服 双梦");
  assert.equal((await command("交易行瑰石 答踪带")).card.title, beltStone.Name);
});

test("price subscriptions share the group quota and follow the selected equipment ID", async (t) => {
  const { command, group } = await setup(t);
  const another = { ...group, targetId: "group-2" };
  const admin = { ...group, userId: "member-2", memberRole: "admin" };
  const member = { ...group, userId: "member-3", memberRole: undefined };
  const otherMember = { ...member, userId: "member-4" };
  const name = "无观冠";
  const [first, second] = ["7_111001", "7_111002"];
  const items = [
    { id: first, Name: name, IsEquip: true, Level: 1280, attributes: [{ label: "内功会心等级提高604" },
      { type: "atSkillEventHandler", label: "增加会心的测试特效" }] },
    { id: second, Name: name, IsEquip: true, Level: 1280, attributes: [{ label: "内功破防等级提高604" }] },
  ];
  let listingPrice = 820_000_000;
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
  const input = `订阅 交易行 ${name} 80000`;
  assert.match((await command(input, member)).text, /^用法 订阅交易行/);
  assert.match((await command("设置默认区服 双梦")).text, /默认区服已设为 梦江南/);
  const parsed = parseMessageCommand({ kind: "group", rawEventType: "GROUP_AT_MESSAGE_CREATE",
    content: `<@app> ${input}`, author: { id: member.userId } }, "app", chatState(member));
  const asked = await replyFor(parsed, member);
  assert.match(asked.text, /1280品.*会心 604.*特效.*#7_111001/);
  assert.match(asked.text, /1280品.*破防 604.*#7_111002/);
  assert.equal(asked.selections.length, 2);
  assert.equal(chatState(group).subscriptions, undefined);
  const selected = resolveSelection(parseCommand("1"), { items: asked.selections, expires: Date.now() + 60_000 });
  assert.match((await replyFor(selected, member)).text, /会心 604.*#7_111001 ≤ 80,000金/);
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

  listingPrice = 800_000_000;
  await checkPriceSubscriptions(group.store, notify);
  assert.deepEqual(sent.slice(count).map(({ sub }) => sub.targetId).sort(), [group.targetId, another.targetId]);
  assert.match(sent.at(-1).text, /会心 604.*#7_111001[\s\S]*挂单样本最低价 80,000金/);
  const own = sent.find(({ sub }) => sub.itemId === first && sub.targetId === group.targetId).sub;
  assert.match((await command(`取消订阅 ${own.id}`, otherMember)).text, /自己创建/);
  assert.match((await command(`取消订阅 ${own.id}`, member)).text, /已取消/);
  assert.match((await command("订阅列表")).text, /价格 4\/5 条 · 其他 2\/8 条/);
});
