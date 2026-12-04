import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseCommand, replyFor } from "./commands.mjs";
import { renderCard } from "./cards.mjs";

function token(t) {
  const previous = process.env.JX3API_TOKEN;
  process.env.JX3API_TOKEN = "fake-test-token";
  t.after(() => {
    if (previous === undefined) delete process.env.JX3API_TOKEN;
    else process.env.JX3API_TOKEN = previous;
  });
}

test("the binding command explains account linking and secure server configuration", async () => {
  const reply = await replyFor(parseCommand("推栏绑定"));
  assert.match(reply.text, /官方「推栏」App/);
  assert.match(reply.text, /绑定角色 梦江南 角色名/);
  assert.match(reply.text, /维护者在运行环境配置凭据/);
  assert.match(reply.text, /请勿在 QQ 对话中发送凭据/);
  assert.match(reply.text, /没有推栏扫码授权入口/);
});

test("equipment resolves a numeric role ID and uses the selected PVE equipment snapshot", async (t) => {
  token(t);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.get("token"), "fake-test-token");
    assert.equal(url.searchParams.get("server"), "梦江南");
    calls.push(url.pathname);
    if (url.pathname === "/role/detail") {
      assert.equal(url.searchParams.get("name"), "123456789");
      return Response.json({ status: 200, detail: { roleName: "测试角色" } });
    }
    assert.equal(url.searchParams.get("name"), "测试角色");
    if (url.pathname === "/calcd/records") {
      return Response.json({ status: 200, detail: { equipList: [{ kungfuName: "太虚剑意", equipType: "秘境挑战" }] } });
    }
    assert.equal(url.pathname, "/calcd/detail");
    assert.equal(url.searchParams.get("type"), "秘境挑战");
    assert.equal(url.searchParams.get("kungfu"), "太虚剑意");
    assert.equal(url.searchParams.get("format"), "calcd");
    return Response.json({ status: 200, detail: {
      roleName: "测试角色", serverName: "梦江南", equipScore: 320000, kungfuName: "太虚剑意", equipType: "秘境挑战",
      panelList: [{ name: "会心", percent: 25.15 }],
      equipList: [{ itemName: "全新长剑", itemLevel: 31000, strengthLevel: 5, maxStrengthLevel: 6 }],
    } });
  });
  const command = parseCommand("属性v3 123456789 PVE", { server: "梦江南" });
  const reply = await replyFor(command);
  assert.deepEqual(calls, ["/role/detail", "/calcd/records", "/calcd/detail"]);
  assert.match(reply.text, /会心 25\.15%/);
  assert.match(reply.text, /全新长剑.*精炼 5\/6/);
  assert.equal((await renderCard(reply.card)).readUInt32BE(0), 0x89504e47);
});

test("a name card uses the documented record API and returns a picture with its caption", async (t) => {
  token(t);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.pathname, "/card/record");
    assert.equal(url.searchParams.get("name"), "测试角色");
    assert.equal(init.headers.get("token"), "fake-test-token");
    return Response.json({ status: 200, detail: {
      roleName: "测试角色", serverName: "梦江南", showAvatar: "https://img.pvp.xoyo.com/role.png", showLike: 0,
    } });
  });
  const reply = await replyFor(parseCommand("名片 梦江南 测试角色"));
  assert.equal(reply.imageUrl, "https://img.pvp.xoyo.com/role.png");
  assert.match(reply.text, /点赞 0/);
});

test("game recruitment sends a scoped keyword query and formats recent results", async (t) => {
  token(t);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.pathname, "/recruit/search");
    assert.equal(init.headers.get("token"), "fake-test-token");
    assert.equal(url.searchParams.get("server"), "梦江南");
    assert.equal(url.searchParams.get("label"), "2");
    assert.equal(url.searchParams.get("limit"), "20");
    assert.equal(url.searchParams.get("keyword"), "洛阳之战");
    return Response.json({ status: 200, detail: [{
      activityName: "洛阳之战", roleName: "测试团长", createTime: 1796184000,
      currentMemberCount: 12, maxMemberCount: 25, commentText: "欢迎开荒",
    }] });
  });
  const reply = await replyFor(parseCommand("团队招募 梦江南 洛阳之战 跨服"));
  assert.match(reply.text, /跨服/);
  assert.match(reply.text, /洛阳之战.*测试团长.*12\/25 人/);
});
