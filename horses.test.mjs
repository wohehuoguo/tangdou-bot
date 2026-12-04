import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderCard } from "./cards.mjs";
import { parseCommand, parseMessageCommand, replyFor } from "./commands.mjs";
import { checkHorseSubscriptions } from "./horses.mjs";
import { changeChat, chatState, openState } from "./state.mjs";

test("horse commands query live-style records and deliver each eligible group alert once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tangdou-horse-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = openState(join(dir, "state.json"));
  const group = { store, scope: "group", targetId: "group", userId: "member" };
  const other = { ...group, targetId: "other" };
  const stranger = { ...group, userId: "stranger" };
  const initialTime = Date.now();
  const now = Math.floor(initialTime / 1000);
  let elapsed = 0;
  let reporterAvailable = true;
  t.mock.method(Date, "now", () => initialTime + elapsed);
  const sample = (id, overrides = {}) => ({
    id, edition: "zhcn_hd", server: "梦江南", type: "horse", subtype: "foreshow", time: now - 50,
    content: "约五到十分钟后，将有宝马良驹在阴山大草原出没！", ...overrides,
  });
  const box = [
    sample(1),
    sample(2, { edition: "classic_yq", content: "约五到十分钟后，将有宝马良驹在缘起地图出没！" }),
    sample(3, { server: "飞龙在天", content: "宝马良驹在金水镇出没！" }),
    sample(4, { edition: "", subtype: "npc_chat", time: now - 70, map_id: 217, map_name: "黑戈壁",
      content: "距离下一匹绝尘/闪电/赤蛇出世还有45分钟\n\n当前正有一匹龙子/麟驹的马驹在马场内游荡。" }),
    sample(5, { server: "傲血戰意", content: "宝马良驹在不该出现的地图出没！" }),
    sample(6, { time: now - 600, content: "约五到十分钟后，将有宝马良驹在老地图出没！" }),
    sample(9, { time: now - 8000, content: "约五到十分钟后，将有宝马良驹在鲲鹏岛出没！" }),
    sample(11, { edition: "classic_yq", subtype: "npc_chat", map_id: 217, map_name: "黑戈壁", content: "距离下一匹赤兔出世还有5分钟" }),
    sample(12, { edition: "", subtype: "npc_chat", map_id: 216, map_name: "黑戈壁", content: "距离下一匹赤兔出世还有5分钟" }),
  ];
  const dilu = [sample(7, { type: "dilu-horse", subtype: "share_msg", content: "的卢已经出现在龙泉府中。" })];
  const fetches = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const { hostname, pathname, searchParams } = new URL(input);
    if (hostname === "icon.jx3box.com") return new Response(null, { status: 404 });
    if (pathname === "/api/platform/setting/gateways") {
      return Response.json({ code: 1, data: { list: [{ zone_id: "z01", servers: [
        { server_id: "gate01", server_name: "梦江南" }, { server_id: "gate02", server_name: "飞龙在天" },
      ] }] } });
    }
    assert.equal(pathname, "/api/game/reporter/horse");
    const type = searchParams.get("type");
    const server = searchParams.get("server");
    const subtype = searchParams.get("subtype");
    fetches.push([type, server, subtype]);
    if (!reporterAvailable) throw new DOMException("timeout", "TimeoutError");
    const rows = (type === "horse" ? box : type === "dilu-horse" ? dilu : []).filter((row) =>
      (!server || row.server === server) && (!subtype || row.subtype === subtype));
    return Response.json({ code: 0, data: { list: rows.length ? rows : null, page: { total: rows.length } } });
  });
  changeChat(group, (chat) => { chat.server = "梦江南"; });
  changeChat(other, (chat) => { chat.server = "梦江南"; });
  const ask = (text, context = group) => {
    const message = { kind: "group", rawEventType: "GROUP_AT_MESSAGE_CREATE", content: "<@app> " + text, author: { id: context.userId } };
    return replyFor(parseMessageCommand(message, "app", chatState(context)), context);
  };

  const card = await ask("刷马 双梦");
  assert.match(card.text, /阴山大草原.*刷马预告.*上报/);
  assert.match(card.text, /黑戈壁.*龙子\/麟驹.*上报时在场/);
  assert.match(card.text, /绝尘\/闪电\/赤蛇.*预计/);
  assert.doesNotMatch(card.text, /缘起地图|不该出现/);
  const { brief } = card.card;
  assert.equal(brief.server, "梦江南");
  assert.equal(brief.special[0].value, "预测时间待上报");
  assert.equal(brief.special[1].detail, "龙泉府");
  assert.equal(brief.ranches[1].coordinates, "91514 / 61046 / 1077056");
  assert.deepEqual(brief.ranches[1].lines.map((row) => row.state), ["倒计时", "当时在场"]);
  assert.deepEqual(brief.history.map((row) => row.title), ["鲲鹏岛 · 马驹"]);
  assert.ok(brief.recent.some((row) => row.label === "预告" && row.detail.startsWith("预计 ")));
  assert.ok(!JSON.stringify(brief).includes("不该出现"));
  const png = await renderCard(card.card);
  assert.equal(png.readUInt32BE(0), 0x89504e47);
  assert.equal(png.readUInt32BE(16), 860);
  const afterFirstQuery = fetches.length;
  await ask("马场 双梦");
  assert.equal(fetches.length, afterFirstQuery);
  box.push(sample(10, { edition: "", subtype: "npc_chat", map_id: 411, map_name: "鲲鹏岛", content: "距离下一匹赤兔出世还有45分钟" }));
  elapsed = 30_001;
  const predicted = (await ask("马场")).card.brief.special[0];
  assert.equal(predicted.title, "赤兔预告");
  assert.match(predicted.detail, /^鲲鹏岛 · NPC /);
  const textOnly = await ask("抓马 是 双梦 的卢");
  assert.match(textOnly.text, /龙泉府.*的卢.*刷新记录/);
  assert.equal(textOnly.card, undefined);
  const all = await ask("全服抓马 的卢 1");
  assert.match(all.text, /国服正式服.*第 1\/1 页/);
  assert.equal(all.card.brief, undefined);
  assert.match((await ask("全服马场 的卢 2")).text, /共有 1 页/);
  assert.match((await ask("抓马 是 双梦 赤兔")).text, /暂无可展示/);
  assert.equal(parseCommand("订阅 狐金 20000元").command, "订阅外观");

  assert.match((await ask("订阅 抓马")).text, /已订阅 抓马 梦江南.*每 1 分钟/);
  assert.match((await ask("订阅 抓马 双梦", other)).text, /已订阅 抓马 梦江南/);
  assert.match((await ask("订阅 的卢")).text, /已订阅 的卢 梦江南/);
  assert.match((await ask("订阅 抓马")).text, /已订阅，编号/);
  assert.match((await ask("设置订阅过滤 抓马 阴山大草原")).text, /已设置过滤/);
  assert.match((await ask("查看订阅过滤 抓马")).text, /阴山大草原/);
  assert.match((await ask("退订 抓马", stranger)).text, /自己创建/);

  const delivered = [];
  const notify = async (sub, text) => delivered.push({ sub, text });
  fetches.length = 0;
  await checkHorseSubscriptions(store, notify);
  assert.equal(delivered.length, 0);
  assert.deepEqual(fetches.sort(), [["dilu-horse", null, "share_msg"], ["horse", null, "foreshow"]]);

  for (const context of [group, other]) {
    changeChat(context, (chat) => {
      for (const sub of Object.values(chat.subscriptions)) sub.startedAt = (now - 100) * 1000;
    });
  }
  box.unshift(sample(8, { time: now - 40, content: "约五到十分钟后，将有宝马良驹在金水镇出没！" }));
  fetches.length = 0;
  await checkHorseSubscriptions(store, notify);
  assert.equal(fetches.length, 2);
  assert.equal(delivered.length, 3);
  assert.match(delivered.find(({ sub }) => sub.topic === "抓马" && sub.targetId === "group").text, /阴山大草原.*公告/);
  assert.doesNotMatch(delivered.find(({ sub }) => sub.topic === "抓马" && sub.targetId === "group").text, /金水镇/);
  assert.match(delivered.find(({ sub }) => sub.targetId === "other").text, /金水镇/);
  assert.ok(delivered.every(({ text }) => !/缘起地图|老地图|不该出现/.test(text)));
  await checkHorseSubscriptions(store, notify);
  assert.equal(delivered.length, 3);

  for (let i = 0; i < 5; i++) {
    changeChat(group, (chat) => {
      const id = "existing" + i;
      chat.subscriptions[id] = { id, kind: "appearance-price", name: "外观" + i, threshold: 1000 };
    });
  }
  assert.match((await ask("订阅 赤兔")).text, /已订阅 赤兔/);
  assert.match((await ask("订阅外观 狐金 20000元")).text, /价格订阅最多 5 条/);
  assert.match((await ask("订阅列表")).text, /价格 5\/5 条 · 其他 3\/8 条/);
  assert.match((await ask("退订 抓马")).text, /已退订 抓马/);
  assert.match((await ask("订阅列表")).text, /价格 5\/5 条 · 其他 2\/8 条/);

  reporterAvailable = false;
  elapsed = 60_002;
  const cached = await ask("马场 双梦");
  assert.equal(cached.card.brief.special[1].detail, "龙泉府");
  assert.match(cached.card.note, /更新失败.*\d{2}:\d{2} 的缓存/);
  elapsed += 15 * 60_000;
  const missing = await ask("马场 双梦");
  assert.equal(missing.card, undefined);
  assert.match(missing.text, /魔盒马场请求超时.*没有可用的近期记录/);
});
