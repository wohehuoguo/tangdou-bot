import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseCommand, parseMessageCommand, replyFor, resolveSelection } from "./commands.mjs";
import { publicAppearance } from "./game.mjs";
import { renderCard } from "./cards.mjs";
import { chatState, openState } from "./state.mjs";

test("appearance lookup handles aliases, corrected spelling and numbered alternatives", async (t) => {
  const catalog = [
    { name: "金发·璨月蝶心", display_name: "狐金", min_price: 1999900 },
    { name: "金发·虎啸江山", display_name: "虎金", min_price: 200000 },
    { name: "千秋岁·皎灵素媚", display_name: "狐狸毛", min_price: 450000 },
    { name: "红发·火卷珠帘", display_name: "六红", min_price: 4100000 },
    { name: "云旌望捷礼盒", display_name: "策二盒", min_price: 142000 },
    { name: "匣中鸣玉礼盒", display_name: "叽二盒", min_price: 220000 },
  ];
  const variants = ["夕霞", "暮云", "苍烟", "霜天"].flatMap((color) =>
    ["衣", "豪华", "黑发", "标准", "白发"].map((version, index) => ({
      name: `绒雪狸梦·${color}·${version}`, display_name: `${color}拼好盒${version}`, min_price: 8000 + index * 100,
    })));
  catalog.push(...variants);
  const releaseRequests = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.pathname === "/api2/aijx3-wj/goods/getGoodsDetail") {
      assert.equal(options.method, "POST");
      const { goodsName } = JSON.parse(options.body);
      releaseRequests.push(goodsName);
      if (goodsName === catalog[0].name) {
        return Response.json({ code: "0", data: { goodsName, priceNum: "280.00" } });
      }
      if (goodsName === catalog[2].name) {
        return Response.json({ code: "0", data: { goodsName: catalog[0].name, priceNum: 280 } });
      }
      if (goodsName === catalog[3].name) return Response.json({}, { status: 503 });
      return Response.json({ code: "ERROR21001" });
    }
    if (url.pathname === "/all-appearances/") {
      return new Response(catalog.map(({ name, display_name }) =>
        `<a href="/appearance/${encodeURIComponent(name)}/">${display_name}</a>`).join(""));
    }
    if (url.pathname === "/api/appearances/period-changes") return Response.json({}, { status: 404 });
    assert.equal(url.pathname, "/api/appearances/grouped");
    const keyword = url.searchParams.get("keyword");
    return Response.json({ groups: catalog.filter(({ name, display_name }) => [name, display_name].includes(keyword)
      || (keyword === "绒雪狸梦" && name.startsWith("绒雪狸梦·"))) });
  });
  const ask = (text) => replyFor(parseCommand(text));
  for (const [input, name, original] of [
    ["狐狸金", catalog[0].name, "¥280"], ["狐狸披风", catalog[2].name, "暂无记录"], ["６代红", catalog[3].name, "暂不可查"],
  ]) {
    const reply = await ask(`物价 ${input}`);
    assert.equal(reply.card?.title, name);
    assert.deepEqual(reply.card.stats[0], { label: "发行原价", value: original });
    assert.ok(reply.text.includes("发行原价 " + original));
    assert.equal(reply.appearanceMatch, undefined);
  }
  for (const input of ["璨月蝶芯", "璨月心蝶", "璨月蝶"]) {
    const reply = await ask(`外观 ${input}`);
    assert.equal(reply.card?.title, catalog[0].name);
    assert.deepEqual(reply.card.stats[0], { label: "发行原价", value: "¥280" });
    assert.equal(reply.card.hero.value, "¥19,999");
    assert.match(reply.card.source, /原价 爱剑三/);
    assert.ok(reply.selections.length);
    assert.match(reply.text, /最接近结果/);
    assert.match(reply.text, /还想查其他近似结果吗/);
    const recent = { items: reply.selections, expires: Date.now() + 60_000 };
    const selection = resolveSelection(parseCommand("1"), recent);
    assert.equal(selection.command, "外观");
    assert.equal(selection.exactAppearance, true);
    const selected = await replyFor(selection);
    assert.equal(selected.card.title, selection.name);
    assert.equal(selected.selections, undefined);
    assert.equal(resolveSelection(parseCommand("下一页"), recent), null);
    assert.equal((await renderCard(reply.card)).readUInt32BE(0), 0x89504e47);
  }
  assert.equal(releaseRequests.filter((name) => name === catalog[0].name).length, 1);
  const trend = await ask("外观走势 璨月蝶芯");
  const choice = resolveSelection(parseCommand("1"), { items: trend.selections, expires: Date.now() + 60_000 });
  assert.equal(choice.command, "外观走势");
  assert.equal((await replyFor(choice)).card.type, "外观走势");
  assert.equal((await publicAppearance("璨月蝶芯")).card, undefined);
  assert.equal((await ask("外观比价 璨月蝶芯 六红")).card.rows[0].value, "暂无报价");
  const weak = await ask("外观 完全不存在的测试外观");
  assert.ok(weak.card?.title);
  assert.match(weak.text, /相似度较低/);
  assert.ok(weak.selections.length);

  const groupMessage = (content) => parseMessageCommand({ kind: "group", rawEventType: "GROUP_MESSAGE_CREATE", content }, "app");
  const recentResults = (reply) => ({ items: reply.selections, pageContext: reply.pageContext, expires: Date.now() + 60_000 });
  for (const query of ["绒雪狸梦", "绒雪狸蒙"]) {
    const firstPage = await replyFor(groupMessage(`物价 ${query}`));
    assert.equal(firstPage.card.title, "绒雪狸梦·苍烟·标准");
    assert.equal(firstPage.selections.length, 10);
    assert.match(firstPage.text, /第 1\/2 页 · 共 19 项/);
    assert.match(firstPage.text, /苍烟拼好盒豪华/);
    const recent = recentResults(firstPage);
    for (const message of ["2", "选 2", "第２个"]) {
      const selected = resolveSelection(groupMessage(message), recent);
      assert.equal(selected?.name, firstPage.selections[1].name);
      assert.equal((await replyFor(selected)).card.title, selected.name);
    }
    assert.equal(resolveSelection(groupMessage("选 2"), { ...recent, expires: 0 }), null);
    const secondPage = await replyFor(resolveSelection(groupMessage("下一页"), recent));
    assert.match(secondPage.text, /第 2\/2 页/);
    assert.equal(secondPage.selections.length, 9);
    assert.deepEqual(new Set([firstPage.card.title, ...firstPage.selections.map(({ name }) => name),
      ...secondPage.selections.map(({ name }) => name)]), new Set(variants.map(({ name }) => name)));
    const last = resolveSelection(groupMessage("选9"), recentResults(secondPage));
    assert.equal((await replyFor(last)).card.title, secondPage.selections[8].name);
    assert.match((await replyFor(resolveSelection(groupMessage("下一页"), recentResults(secondPage)))).text, /共 2 页/);
  }
  const exactVariant = await ask("物价 绒雪狸梦·霜天·豪华");
  assert.equal(exactVariant.card.title, "绒雪狸梦·霜天·豪华");
  assert.equal(exactVariant.selections, undefined);
  const firstTrend = await ask("外观走势 绒雪狸梦");
  const secondTrend = await replyFor(resolveSelection(groupMessage("下一页"), recentResults(firstTrend)));
  assert.equal(secondTrend.card.type, "外观走势");
  assert.equal(secondTrend.selections.length, 9);

  const folder = await mkdtemp(join(tmpdir(), "tangdou-look-sub-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const context = { store: openState(join(folder, "state.json")), scope: "group", targetId: "test", userId: "member" };
  const subscribe = (text) => replyFor(parseCommand(text), context);
  const saved = () => Object.values(chatState(context).subscriptions ?? {});
  const sample = await subscribe("订阅外观 策2盒子");
  assert.match(sample.text, /云旌望捷礼盒.*¥1,420/);
  assert.match(sample.text, /请加上提醒价/);
  assert.equal(saved().length, 0);
  assert.match((await subscribe("订阅 天策二代盒子 1500元")).text, /^已订阅 外观 云旌望捷礼盒/);
  assert.match((await subscribe("订阅物价 藏剑2盒子 2200")).text, /^已订阅 外观 匣中鸣玉礼盒/);

  const fuzzy = await subscribe("订阅外观 策2合子 1600元");
  assert.match(fuzzy.text, /1\. 云旌望捷礼盒.*¥1,420/);
  assert.match(fuzzy.text, /回复序号确认订阅，提醒价 ¥1,600/);
  assert.equal(saved().length, 2);
  const recent = { items: fuzzy.selections, expires: Date.now() + 60_000 };
  assert.match((await replyFor(resolveSelection(parseCommand("1"), recent), context)).text, /^已订阅 外观 云旌望捷礼盒/);
  assert.deepEqual(saved().at(-1).threshold, 160000);

  const fuzzyWithoutPrice = await subscribe("订阅外观 策2合子");
  const select = resolveSelection(parseCommand("1"), { items: fuzzyWithoutPrice.selections, expires: Date.now() + 60_000 });
  assert.match((await replyFor(select, context)).text, /订阅外观 云旌望捷礼盒 1500元/);
  assert.equal(saved().length, 3);
});
