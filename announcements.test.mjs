import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseCommand, parseMessageCommand, replyFor, resolveSelection } from "./commands.mjs";
import { renderCard } from "./cards.mjs";

test("lists official national update notices and opens the selected announcement", async (t) => {
  const patch = { id: 1100001, title: "12月7日1.6.0.12345版本更新公告", inputtime: 1796605200 };
  const maintenance = { id: 1100002, title: "12月7日例行维护公告（已完成）", inputtime: 1796561431 };
  let listCalls = 0;
  const detailCalls = [];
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
        patch, patch] } });
    }
    assert.equal(url.searchParams.get("action"), "get_customer_article_detail");
    const id = url.searchParams.get("kid");
    detailCalls.push(id);
    const row = id === String(patch.id) ? { ...patch, content: "<p>◎ 阵营</p><p>1、战阶追赶机制</p><script>忽略</script>" }
      : { ...maintenance, content: "<p>12月7日6:30全区全服将进行例行维护。预计维护结束时间为12:00。</p>" };
    return Response.json({ code: 1, data: row });
  });

  const message = { kind: "group", rawEventType: "GROUP_AT_MESSAGE_CREATE", content: "<@test-app> 更新公告" };
  const list = await replyFor(parseMessageCommand(message, "test-app"));
  assert.deepEqual(list.card.rows.map(({ label }) => label), [patch.title, maintenance.title]);
  assert.equal((await renderCard(list.card)).readUInt32BE(0), 0x89504e47);
  assert.match((await replyFor(parseCommand("维护公告"))).text, /例行维护/);
  assert.doesNotMatch((await replyFor(parseCommand("版本公告"))).text, /例行维护/);
  assert.equal(listCalls, 1);

  const detail = (number) => replyFor(resolveSelection(parseCommand(number), { items: list.selections, expires: Date.now() + 1000 }));
  const version = await detail("1");
  assert.match(version.text, /阵营 · 战阶追赶机制/);
  assert.match(version.card.source, /jx3\.xoyo\.com.*kid=1100001/);
  assert.doesNotMatch(version.text, /忽略/);
  const completed = await detail("2");
  assert.match(completed.text, /官网标记 已完成/);
  assert.match(completed.text, /维护开始 12月7日6:30/);
  assert.match(completed.text, /原预计结束 12:00/);
  assert.deepEqual(detailCalls, ["1100001", "1100002"]);
});
