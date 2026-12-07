import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseCommand, parseMessageCommand, replyFor } from "./commands.mjs";
import { renderCard } from "./cards.mjs";

test("returns one latest national announcement for the shortcut and filtered commands", async (t) => {
  const patch = { id: 1100001, title: "12月7日1.6.0.12345版本更新公告", inputtime: 1796605200 };
  const maintenance = { id: 1100002, title: "12月7日例行维护公告（已完成）", inputtime: 1796561431 };
  const changes = Array.from({ length: 42 }, (_, i) => `<p>·变更条目${i + 1}，区域积分上限增加到三千点。</p>`).join("");
  let listCalls = 0;
  const detailCalls = [];
  let unavailable = false;
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => now + elapsed);
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://jx3.xoyo.com");
    assert.equal(url.pathname, "/api.php");
    assert.equal(url.searchParams.get("game"), "jx3");
    if (url.searchParams.get("action") === "get_customer_article_list") {
      listCalls++;
      return Response.json({ code: 1, data: { list: [maintenance,
        { id: 1100003, title: "测试服版本更新公告", inputtime: patch.inputtime + 1 },
        { id: 1100004, title: "违规处理公告", inputtime: patch.inputtime + 2 },
        { id: 1100005, title: "旧版本更新公告", inputtime: patch.inputtime - 1 }, patch, patch] } });
    }
    assert.equal(url.searchParams.get("action"), "get_customer_article_detail");
    const id = url.searchParams.get("kid");
    detailCalls.push(id);
    if (unavailable) return Response.json({ code: 0 });
    const row = id === String(patch.id) ? { ...patch, content: `<p>◎ 阵营</p><p>1、战阶追赶机制</p>${changes}<p>输入 A&amp;B 获得&#49;份奖励。</p><script>忽略</script>` }
      : { ...maintenance, content: "<p>12月7日6:30全区全服将进行例行维护。预计维护结束时间为12:00。</p>" };
    return Response.json({ code: 1, data: row });
  });

  const message = { kind: "group", rawEventType: "GROUP_AT_MESSAGE_CREATE", content: "<@test-app> 更新　公告" };
  const version = await replyFor(parseMessageCommand(message, "test-app"));
  assert.equal(version.card.title, patch.title);
  assert.equal(version.selections, undefined);
  assert.doesNotMatch(version.text, /例行维护|旧版本更新/);
  const image = await renderCard(version.card);
  assert.equal(image.readUInt32BE(0), 0x89504e47);
  assert.ok(image.readUInt32BE(20) > 1500);
  for (const alias of ["更新", "公告", "更新公告", "更新 公告", "版本公告"]) {
    assert.equal((await replyFor(parseCommand(alias))).card.title, patch.title);
  }
  assert.equal(parseCommand("更新 价格讨论"), null);
  assert.match(version.text, /战阶追赶机制/);
  assert.match(version.text, /区域积分上限增加到三千点/);
  const textOfImage = version.card.announcementBody.join("\n");
  assert.match(textOfImage, /变更条目1，/);
  assert.match(textOfImage, /变更条目42，/);
  assert.match(textOfImage, /A&B 获得1份奖励/);
  assert.doesNotMatch(textOfImage, /忽略/);
  assert.equal(version.pageContext, undefined);
  assert.match(version.card.source, /jx3\.xoyo\.com.*kid=1100001/);
  assert.doesNotMatch(version.text, /忽略/);
  const completed = await replyFor(parseCommand("维护公告"));
  assert.equal(completed.card.title, maintenance.title);
  assert.match(completed.text, /官网标记 已完成/);
  assert.match(completed.text, /维护开始 12月7日6:30/);
  assert.match(completed.text, /原预计结束 12:00/);
  assert.match(completed.text, /全区全服将进行例行维护/);
  assert.equal((await replyFor(parseCommand("公告详情 1100001"))).card.title, patch.title);
  assert.equal(listCalls, 1);
  assert.deepEqual(detailCalls, ["1100001", "1100002"]);

  elapsed = 120_001;
  unavailable = true;
  const fallback = await replyFor(parseCommand("更新"));
  assert.equal(fallback.card.title, patch.title);
  assert.match(fallback.text, /官网正文暂时取不到/);
});
