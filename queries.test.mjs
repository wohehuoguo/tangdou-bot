import { strict as assert } from "node:assert";
import { test } from "node:test";
import { QQBot } from "@tencent-connect/qqbot-nodejs";
import { dispatchEvent } from "@tencent-connect/qqbot-nodejs/protocol";
import { parseCommand, parseMessageCommand, replyFor } from "./commands.mjs";
import { fetchJson, formatAppearance, formatPublicAppearance } from "./game.mjs";
import { renderCard } from "./cards.mjs";

test("recognizes only queries it can handle", async () => {
  assert.deepEqual(parseCommand(" ／交易行　梦江南　五行石（一级） "), {
    command: "交易行", server: "梦江南", name: "五行石（一级）",
  });
  assert.equal(parseCommand("听说这个外观不错"), null);
  assert.match((await replyFor(parseCommand("外观"))).text, /外观 狐金/);
  assert.deepEqual(parseCommand("物价 狐金"), { command: "物价", server: "", name: "狐金" });
  assert.deepEqual(parseCommand("交易行详细 梦江南 id_5_24428"), {
    command: "交易行详细", server: "梦江南", name: "id_5_24428",
  });
  assert.deepEqual(parseCommand("6"), { selection: 6 });
  assert.deepEqual(parseCommand("12"), { selection: 12 });
  assert.equal(parseCommand("13"), null);
});

test("preserves the difference between listing, preview and offer records", () => {
  const reply = formatAppearance({
    name: "金发·璨月蝶心",
    alias: "狐金",
    retail: 200,
    list: [
      { name: "在售期", list: [{ value: 650 }] },
      { name: "公示期", list: [{ value: 580 }] },
      { name: "梦江南", list: [{ value: 500, sale: 2, date: "12-01" }] },
    ],
  }, "狐金");
  assert.match(reply.text, /万宝楼在售  ¥650/);
  assert.match(reply.text, /万宝楼公示  ¥580/);
  assert.match(reply.text, /梦江南 · 收购  ¥500/);
  assert.equal(reply.card.rows[2].label, "梦江南 · 收购");
});

test("typos across all command families get suggestions while ordinary chat stays quiet", async () => {
  const ask = (content) => parseMessageCommand({ kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content }, "app", {});
  for (const content of ["瑰石交易行 莫问琴", "瑰石 交易行 莫问琴", "交易行贵石 莫问琴"]) {
    const reply = await replyFor(ask(content));
    assert.match(reply.text, /请发「交易行瑰石 莫问琴」/);
    assert.match(reply.text, /交易行瑰石 双梦 莫问琴/);
  }
  const cases = [
    ["万宝喽 成男 五红", "万宝楼 成男 五红"], ["万 宝楼 纯阳", "万宝楼 纯阳"],
    ["绑订角色 双梦 喵喵", "绑定角色 双梦 喵喵"], ["订阅 交易杭 双梦 无观冠 80000", "订阅交易行 双梦 无观冠 80000"],
    ["订阅取消 abcd1234", "取消订阅 abcd1234"], ["确认开图 abcd1234", "确认开团 abcd1234"],
    ["开团确认 abcd1234", "确认开团 abcd1234"], ["团队 公告 晚八点", "团队公告 晚八点"],
    ["抱名 奶花 角色名", "报名 奶花 角色名"], ["外观必价 狐金 五红", "外观比价 狐金 五红"],
    ["功能列标", "功能列表"], ["维互公告", "维护公告"], ["扫擂 困难", "扫雷 困难"], ["下壹页", "下一页"],
    ["试炼秒殇 20", "试炼秒伤 20"],
  ];
  for (const [input, expected] of cases) {
    const message = input.startsWith("抱名") ? `<@app> ${input}` : input;
    assert.ok((await replyFor(ask(message))).text.includes(`「${expected}」`), input);
    assert.ok(ask(message).usage, input);
  }
  assert.equal(ask("交易行 双梦 瑰石").command, "交易行");
  assert.deepEqual(ask("订阅 外观名 20000"), { command: "订阅外观", args: ["外观名", "20000"] });
  assert.equal(ask("订阅 交易行 双梦 无观冠 80000").command, "订阅交易行");
  assert.equal(ask("团队 公告 晚八点").command, "团队公告");
  assert.equal(ask("今天先看看交易行"), null);
  assert.equal(ask("楼下等你"), null);
  assert.match((await replyFor(ask("/无此指令"))).text, /功能列表/);
});

test("routes QQ SDK group events with or without a mention", () => {
  const qqMessage = {
    id: "message-id",
    author: { member_openid: "member-id" },
    group_openid: "group-id",
    content: "交易行 梦江南 五行石",
  };
  const appId = "test-app";
  const at = dispatchEvent("GROUP_AT_MESSAGE_CREATE", qqMessage, appId);
  const plain = dispatchEvent("GROUP_MESSAGE_CREATE", qqMessage, appId);
  const mentioned = dispatchEvent("GROUP_MESSAGE_CREATE", {
    ...qqMessage,
    content: " <@bot-openid> 外观 梦江南 狐金",
    mentions: [{ is_you: true, member_openid: "bot-openid" }],
  }, appId);
  assert.equal(parseMessageCommand(at.msg, appId)?.command, "交易行");
  assert.equal(parseMessageCommand(plain.msg, appId)?.command, "交易行");
  assert.equal(parseMessageCommand(mentioned.msg, appId)?.name, "狐金");
  assert.equal(parseMessageCommand({ ...plain.msg, kind: "dm" }, appId), null);
});

test("routes QQ private messages through the same commands", () => {
  const appId = "test-app";
  const direct = dispatchEvent("C2C_MESSAGE_CREATE", {
    id: "direct-message-id",
    author: { user_openid: "user-id" },
    content: "外观 梦江南 狐金",
  }, appId);
  assert.deepEqual(parseMessageCommand(direct.msg, appId), {
    command: "外观", server: "梦江南", name: "狐金",
  });
  assert.equal(parseMessageCommand({ ...direct.msg, content: "你好" }, appId), null);
});

test("renders the function list from QQ group and private commands", async () => {
  const appId = "test-app";
  const plain = dispatchEvent("GROUP_MESSAGE_CREATE", {
    id: "menu-message", author: { member_openid: "member-id" }, group_openid: "group-id", content: "功能列表",
  }, appId);
  const direct = dispatchEvent("C2C_MESSAGE_CREATE", {
    id: "menu-direct", author: { user_openid: "user-id" }, content: "菜单",
  }, appId);
  const command = parseMessageCommand(plain.msg, appId);
  assert.deepEqual(command, { command: "功能列表", args: [] });
  assert.deepEqual(parseMessageCommand(direct.msg, appId), command);
  assert.equal(parseCommand("功能 什么时候更新"), null);
  const { text, card } = await replyFor(command);
  assert.match(text, /回 2 或 选 2.*上一页、下一页/);
  assert.match(text, /设置默认区服 双梦.*交易行 五行石/);
  assert.match(text, /马场 双梦/);
  assert.match(text, /万宝楼 寄售编号/);
  assert.match(text, /小药 小吃.*小药 制药/);
  assert.match(text, /交易行与外观价格订阅共用 5 条额度/);
  assert.doesNotMatch(text, /待配置|角色名片|批量在线|名剑战绩|试炼秒伤/);
  assert.equal((await renderCard(card)).readUInt32BE(0), 0x89504e47);
});

test("an unmentioned online lookup gets a server hint when no default is set", async () => {
  const event = {
    id: "online-query", author: { member_openid: "member-id" }, group_openid: "group-id", content: "在线 测试角色",
  };
  const appId = "test-app";
  const { msg } = dispatchEvent("GROUP_MESSAGE_CREATE", event, appId);
  assert.match((await replyFor(parseMessageCommand(msg, appId))).text, /在线 梦江南 角色名/);
  assert.deepEqual(parseMessageCommand(msg, appId, { server: "梦江南" }), {
    command: "在线", server: "梦江南", name: "测试角色",
  });
  assert.equal(parseMessageCommand({ ...msg, content: "交易行" }, appId), null);
});

test("retries a stalled public read once on a fresh connection", async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    attempts++;
    if (attempts === 1) throw new DOMException("timed out", "TimeoutError");
    assert.equal(options.headers.get("Connection"), "close");
    return Response.json({ ok: true });
  });
  assert.deepEqual(await fetchJson("https://example.test/readonly"), { ok: true });
  assert.equal(attempts, 2);
});

test("renders public listing prices as a dated national snapshot", async () => {
  const metadata = JSON.stringify({ "@graph": [
    { "@type": "WebSite", name: "行情" },
    { "@type": "Product", name: "狐金", offers: { priceCurrency: "CNY", lowPrice: "1200", offerCount: 10 } },
  ] });
  const html = `<script type="application/ld+json">${metadata}</script>本页数据更新于 2026-11-26 07:08`;
  const { text, card } = formatPublicAppearance(html);
  assert.match(text, /万宝楼全服在售最低价 ¥1,200/);
  assert.match(card.source, /行情快照 2026-11-26 07:08/);
  const png = await renderCard(card);
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.throws(() => formatPublicAppearance(html.replace("本页数据更新于", "")), /undated/);
});

test("uploads PNG cards and replies to the source message in both QQ chat types", async (t) => {
  const buffer = await renderCard({
    type: "外观价格",
    title: "狐金",
    hero: { label: "全服在售最低价", value: "¥1,200" },
    source: "行情快照",
  });
  const replies = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(options.body);
    if (path === "/app/getAppAccessToken") {
      return Response.json({ access_token: "test-access-token", expires_in: 3600 });
    }
    if (path.endsWith("/files")) {
      assert.equal(body.file_type, 1);
      assert.equal(body.srv_send_msg, false);
      assert.deepEqual(Buffer.from(body.file_data, "base64"), buffer);
      return Response.json({ file_info: "test-image-info", ttl: 60 });
    }
    replies.push([path, body.msg_id, body.msg_type, body.media.file_info]);
    return Response.json({ id: "test-reply" });
  });
  const bot = new QQBot({
    appId: "test-app",
    appSecret: "test-credential",
    baseUrl: "https://qq.example",
    tokenBaseUrl: "https://qq.example",
  });
  await bot.sendImage({ scope: "group", targetId: "group-1", msgId: "group-query" }, { buffer });
  await bot.sendImage({ scope: "c2c", targetId: "user-1", msgId: "private-query" }, { buffer });
  assert.deepEqual(replies, [
    ["/v2/groups/group-1/messages", "group-query", 7, "test-image-info"],
    ["/v2/users/user-1/messages", "private-query", 7, "test-image-info"],
  ]);
});

test("passes the requested item and server to JX3API and handles a body-level authentication error", async (t) => {
  const previousToken = process.env.JX3API_TOKEN;
  process.env.JX3API_TOKEN = "test-credential";
  t.after(() => {
    if (previousToken === undefined) delete process.env.JX3API_TOKEN;
    else process.env.JX3API_TOKEN = previousToken;
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.pathname, "/trade/records");
    assert.equal(url.searchParams.get("name"), "狐金");
    assert.equal(url.searchParams.get("server"), "梦江南");
    assert.equal(url.searchParams.get("token"), "test-credential");
    return Response.json({ status: 401, detail: "禁止访问，请提供 token" });
  });
  assert.match((await replyFor(parseCommand("外观 梦江南 狐金"))).text, /Token 无效或权限不足/);
});

test("queries trial DPS by floor and renders clear and perfect targets from the authenticated response", async (t) => {
  const previousToken = process.env.JX3API_TOKEN;
  process.env.JX3API_TOKEN = "test-credential";
  t.after(() => {
    if (previousToken === undefined) delete process.env.JX3API_TOKEN;
    else process.env.JX3API_TOKEN = previousToken;
  });
  const group = { kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content: "试炼秒伤 第２０层" };
  assert.deepEqual(parseMessageCommand(group, "test-app"), { command: "试炼秒伤", args: ["第２０层"] });
  const ask = (content) => replyFor(parseMessageCommand({ ...group, content }, "test-app"));
  let payload;
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.origin, "https://www.jx3api.com");
    assert.equal(url.pathname, "/trial/bosses");
    assert.equal(url.search, "?floor=20");
    assert.equal(options.headers.get("token"), "test-credential");
    return Response.json(payload);
  });
  assert.match((await ask("试炼秒伤")).text, /试炼秒伤 20/);
  assert.match((await ask("试炼秒伤 0")).text, /试炼秒伤 20/);
  assert.equal(fetch.mock.callCount(), 0);

  payload = { status: 200, detail: { season: "测试赛季", floor: 20, bosses: [
    { boss: "首领甲", hp: 900000, clearDps: 5000, perfectDps: 9000 },
    { boss: "首领乙", hp: "1200000", clearDps: 10000, perfectDps: null },
  ] } };
  const { card, text } = await ask(group.content);
  assert.equal(card.title, "第 20 层 · 测试赛季");
  assert.deepEqual(card.columns, ["首领 / 气血 / 通关秒伤", "完美秒伤"]);
  assert.deepEqual(card.rows, [
    { label: "首领甲", detail: "气血 900,000 · 通关 5,000", value: "9,000" },
    { label: "首领乙", detail: "气血 1,200,000 · 通关 10,000", value: "—" },
  ]);
  assert.match(text, /通关 5,000 · 完美 9,000/);
  assert.match(text, /理论秒伤/);
  assert.equal((await renderCard(card)).readUInt32BE(0), 0x89504e47);

  payload.detail.floor = 19;
  assert.match((await ask("试炼秒伤 20")).text, /暂无第 20 层/);
  payload = { status: 401, detail: "禁止访问，请提供 token" };
  assert.match((await ask("试炼秒伤 20")).text, /LV\.1/);
});
