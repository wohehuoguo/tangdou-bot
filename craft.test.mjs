import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseCommand, parseMessageCommand, replyFor, resolveSelection } from "./commands.mjs";
import { renderCard } from "./cards.mjs";

test("craft commands price NPC materials and expected outputs, rank by energy, and filter current enchants", async (t) => {
  const sampled = Math.floor(Date.now() / 1000) - 60;
  const base = { CreateItemType1: 5, CreateItemMin1: 1, CreateItemMax1: 1, CreateItemProbability1: 1_048_576,
    RequireItemType1: 5, RequireItemIndex1: 201, RequireItemCount1: 2, CostVigor: 20, Exp: 40, nLevel: 5, nDlc: 9 };
  const cookie = { ...base, ID: 11, Name: "测试馅料", CreateItemIndex1: 101, CreateItemMin1: 2, CreateItemMax1: 3, Belong: 20 };
  const potion = { ...base, ID: 12, Name: "测试药剂", CreateItemIndex1: 102, CostVigor: 10, Belong: 30,
    CreateItemProbability1: 524_288, CreateItemType2: 5, CreateItemIndex2: 103, CreateItemMin2: 2,
    CreateItemMax2: 2, CreateItemProbability2: 524_288 };
  const incomplete = { ...base, ID: 13, Name: "缺货药剂", CreateItemIndex1: 104, RequireItemIndex1: 202 };
  const earlier = { ...base, ID: 14, Name: "风语·旧赛季头饰", CreateItemIndex1: 105, nDlc: 8 };
  const head = { ...base, ID: 15, Name: "今季头饰", CreateItemIndex1: 106, nDlc: 9, CostVigor: 80 };
  const arm = { ...base, ID: 16, Name: "今季缝纫护腕", CreateItemIndex1: 107, nDlc: 9, CostVigor: 80 };
  const common = { ...base, ID: 17, Name: "无赛季烹饪", CreateItemIndex1: 108, nDlc: undefined, Belong: 20 };
  const oldFurniture = { ...base, ID: 18, Name: "旧赛季家具", CreateItemIndex1: 109, nDlc: 8 };
  const raidHat = { ...base, ID: 19, Name: "玄元测试帽", CreateItemType1: 7, CreateItemIndex1: 110, BindResultWithMaterial: 1 };
  const raidShoes = { ...base, ID: 20, Name: "玄元测试鞋", CreateItemType1: 7, CreateItemIndex1: 111, BindResultWithMaterial: 1 };
  const plainBelt = { ...base, ID: 21, Name: "普通制造护腰", CreateItemType1: 7, CreateItemIndex1: 112 };
  const jade = { ...base, ID: 22, Name: "璧·测试", CreateItemIndex1: 113, BindResultWithMaterial: 1 };
  const catalog = {
    Cooking: [cookie, common], Medicine: [potion, incomplete],
    Founding: [earlier, head, raidHat, plainBelt], Tailoring: [arm, raidShoes, jade], Furniture: [oldFurniture],
  };
  const itemInfo = [
    ...Object.values(catalog).flat().map((recipe) => ({ id: `${recipe.CreateItemType1}_${recipe.CreateItemIndex1}`, Name: recipe.Name })),
    { id: "5_103", Name: "替代产出" }, { id: "5_201", Name: "可商店购买的原料" }, { id: "5_202", Name: "缺报价原料" },
  ];
  const consumableItems = new Map([
    ["5_101", { TypeLabel: "食物", Desc: '<Text>text="使用：体质提高63点，持续<BUFF 5000 1 time>。"</Text>' }],
    ["5_102", { TypeLabel: "药品", Desc: '<Text>text="使用：<BUFF 6000 1 desc>，持续<BUFF 6000 1 time>。"</Text>' }],
    ["5_103", { TypeLabel: "药品", Desc: '<Text>text="使用：<BUFF 6000 2 desc>，持续<BUFF 6000 2 time>。"</Text>' }],
    ["5_108", { TypeLabel: "食物", Desc: '<Text>text="使用：体质提高5点。"</Text>' }],
  ]);
  for (const item of itemInfo) {
    Object.assign(item, consumableItems.get(item.id));
    if (item.id === "5_106") Object.assign(item, { TypeLabel: "帽子", Desc: '<Text>text="使用：<ENCHANT 991>"</text>' });
    if (item.id === "5_107") Object.assign(item, { TypeLabel: "护腕", Desc: '<Text>text="使用：<ENCHANT 992>"</text>' });
    if (item.id === "5_105") Object.assign(item, { TypeLabel: "帽子", Desc: '<Text>text="使用：<ENCHANT 990>"</text>' });
  }
  const prices = { "5_101": 640_000, "5_102": 1_000_000, "5_103": 500_000, "5_104": 10_000_000,
    "5_105": 9_000_000, "5_106": 420_000, "5_107": 390_000, "5_108": 9_000_000, "5_109": 9_000_000,
    "7_110": 9_000_000, "7_111": 9_000_000, "7_112": 310_000, "5_113": 270_000,
    "5_201": 120_000, "5_202": 10_000 };
  const names = Object.keys(catalog);
  const table = (data) => {
    const rows = [{ ID: 0, Name: "未知" }, ...data];
    const fields = [...new Set(rows.flatMap(Object.keys))];
    return [fields.join("\t"), ...rows.map((row) => fields.map((field) => row[field] ?? "").join("\t"))].join("\n");
  };
  // The production mirror uses GB18030. Only IDs and numeric fields need to match the index.
  const asciiTable = (rows) => table(rows.map((row) => ({ ...row, Name: "Recipe " + row.ID }))).replaceAll("未知", "Unknown");
  let recipeReads = 0;
  let mirrorReads = 0;
  let refReads = 0;
  let priceReads = 0;
  const revision = "a".repeat(40);
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const { hostname, pathname, searchParams } = new URL(input);
    if (pathname === "/api/platform/setting/gateways") return Response.json({
      code: 1, data: { list: [{ zone_id: "one", servers: [{ server_name: "梦江南", server_id: "gate0502" }] }] },
    });
    if (pathname === "/manufactures") {
      const type = names.find((name) => name.toLowerCase() === searchParams.get("type"));
      return Response.json(catalog[type]);
    }
    if (pathname.endsWith("/info/refs")) {
      refReads++;
      assert.equal(init.headers.get("Accept"), "application/x-git-upload-pack-advertisement");
      return new Response(`003d${revision} refs/heads/main\n`);
    }
    if (pathname.endsWith(".tab")) {
      if (pathname.endsWith("/MedicineDisplay.tab")) {
        if (hostname === "raw.githubusercontent.com") {
          recipeReads++;
          assert.equal(init.headers.get("Connection"), recipeReads % 2 === 0 ? "close" : null);
          if (recipeReads % 2) throw new DOMException("download timed out", "TimeoutError");
          throw new TypeError("connection reset");
        }
        assert.equal(hostname, "cdn.jsdelivr.net");
        assert.ok(pathname.includes("@" + revision + "/"));
        mirrorReads++;
        if (mirrorReads === 1) return new Response(null, { status: 404 });
      }
      const type = pathname.match(/\/(Cooking|Medicine|Founding|Tailoring|Furniture)(?:Display)?\.tab$/u)[1];
      return new Response(asciiTable(catalog[type]));
    }
    if (pathname.startsWith("/manufacture/")) return Response.json(Object.values(catalog).flat().find((row) => row.ID === Number(pathname.split("/").at(-1))));
    if (pathname.startsWith("/item_merged/id/")) {
      const ids = decodeURIComponent(pathname.split("/").at(-1)).split(",");
      return Response.json({ list: itemInfo.filter(({ id }) => ids.includes(id)) });
    }
    if (pathname === "/craft/price") return Response.json([
      { ItemIndex: 201, Price: 1, CoinAmount1: 3, IsValid: true, CountLimit: -1 },
      { ItemIndex: 201, Price: 50_000, IsValid: true, CountLimit: -1 },
    ]);
    if (pathname === "/resource/std/buff.6000") return Response.json([
      { BuffID: 6000, Level: 1, Desc: "全会心提高<BUFF atAllTypeCriticalStrike>点",
        BeginAttrib1: "atAllTypeCriticalStrike", BeginValue1A: "162" },
      { BuffID: 6000, Level: 2, Desc: "仇恨值提高30%" },
    ]);
    if (pathname.startsWith("/resource/std/enchant.")) {
      assert.doesNotMatch(pathname, /990/);
      return Response.json([{ ID: 991, AttriName: "根骨提高72", Attribute1ID: "atSpiritBase" },
        { ID: 992, AttriName: "根骨提高36", Attribute1ID: "atSpiritBase" }]);
    }
    assert.equal(pathname, "/api/auction/");
    priceReads++;
    const { server, item_ids } = JSON.parse(init.body);
    assert.equal(server, "梦江南");
    return Response.json((item_ids ?? []).filter((id) => id in prices).map((id) => ({
      item_id: id, server, price: prices[id], timestamp: sampled - (id === "5_202" ? 3 * 86400 : 0),
    })));
  });
  const run = (command) => replyFor(parseCommand(command));
  const cost = await run("成本 双梦 测试馅料");
  assert.match(cost.text, /材料成本 10金/);
  assert.match(cost.text, /一轮预估利润 · 税前 \+150金/);
  assert.match(cost.text, /每点精力收益 7\.5 金/);
  assert.match(cost.text, /可商店购买的原料 · 10金 · 2 个 · 单价 5金 · NPC 金币价/);
  assert.match(cost.text, /预计 2\.5 个/);
  assert.match((await run("成本 双梦 缺货药剂")).text, /缺报价原料 · 缺报价.*近 48 小时无报价样本/);
  assert.match((await run("成本排行 双梦")).text, /配方表同步失败/);
  const rank = await run("成本排行 双梦");
  assert.equal(recipeReads, 4);
  assert.equal(mirrorReads, 2);
  assert.equal(refReads, 1);
  assert.match(rank.text, /当季配方版本 9/);
  assert.doesNotMatch(rank.text, /风语|无赛季烹饪|旧赛季家具|玄元测试帽|玄元测试鞋/);
  assert.match(rank.text, /已排除切糕装备/);
  assert.match(rank.text, /缺报价 1 条/);
  assert.match(rank.text, /1\. 测试药剂 · \+9 金／精力/);
  assert.match(rank.text, /最早采样/);
  const selected = resolveSelection({ selection: 1 }, { items: rank.selections, expires: Date.now() + 10_000 });
  const drill = await replyFor(selected);
  assert.match(drill.text, /替代产出 · 50金 · 预计 1 个/);
  const cooking = await run("成本排行 双梦 烹饪");
  assert.equal(cooking.card.title, "烹饪");
  assert.deepEqual(cooking.card.sections[0].rows.map(({ label }) => label), [cookie.Name]);
  assert.match((await run("成本排行 双梦 梓匠")).text, /暂未收录当季配方/);
  assert.equal((await run("成本 双梦 风语·旧赛季头饰")).card.title, earlier.Name);
  const founding = await run("成本排行 双梦 铸造");
  assert.deepEqual(founding.card.sections[0].rows.map(({ label }) => label), [plainBelt.Name, head.Name]);
  const tailoring = await run("成本排行 双梦 缝纫");
  assert.deepEqual(tailoring.card.sections[0].rows.map(({ label }) => label), [jade.Name, arm.Name]);
  assert.equal((await run("成本 双梦 玄元测试帽")).card.title, raidHat.Name);
  const enchant = await run("交易行附魔 双梦 根骨");
  assert.deepEqual(enchant.card.sections[0].rows.map((row) => row.label), [head.Name, arm.Name]);
  assert.match(enchant.text, /今季头饰.*根骨提高72.*采样/);
  assert.deepEqual((await run("交易行附魔 双梦 帽子 根骨")).card.sections[0].rows.map((row) => row.label), [head.Name]);
  const corrected = parseMessageCommand({ kind: "group", content: "交易行付魔 双梦 帽子" }, "test");
  assert.match((await replyFor(corrected)).text, /请发「交易行附魔 双梦 帽子」/);
  const beforeGuide = priceReads;
  const guide = await replyFor(parseMessageCommand({ kind: "group", content: "小药" }, "test"));
  assert.equal(guide.card.title, "当季小吃与小药");
  assert.deepEqual(guide.card.columns, ["小吃", "小药"]);
  assert.match(guide.text, /测试馅料 · 体质提高63点/);
  assert.match(guide.text, /测试药剂 · 全会心提高162点/);
  assert.match(guide.text, /替代产出 · 仇恨值提高30%/);
  assert.doesNotMatch(guide.text, /成本|报价|无赛季烹饪|<BUFF/);
  assert.deepEqual((await run("小药 制药")).card.columns, ["小药"]);
  assert.equal(priceReads, beforeGuide);
  for (const reply of [cost, rank, enchant, guide]) {
    assert.equal((await renderCard(reply.card)).readUInt32BE(0), 0x89504e47);
  }
});

test("craft metadata survives process startup and an upstream outage, with an age limit", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "tangdou-craft-cache-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "craft-catalog.json");
  const hour = 60 * 60_000;
  const now = Date.now() + hour;
  t.mock.method(Date, "now", () => now);
  const types = ["cooking", "medicine", "founding", "tailoring", "furniture"];
  const recipe = { type: "cooking", season: 9, name: "缓存食谱", id: 1, product: "5_2",
    materials: [["5_3", 2]], outputs: [["5_2", { expected: 1 }]] };
  const catalogs = types.map((type) => ({ type, entries: type === "cooking" ? [recipe] : [], missing: 0 }));
  const store = (ageHours) => writeFile(path, JSON.stringify({
    schema: 1, revision: "a".repeat(40), syncedAt: now - ageHours * hour, catalogs,
  }));
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("offline");
  });
  t.mock.method(console, "warn", () => {});

  await store(1);
  const fresh = await import("./craft.mjs?fresh-snapshot");
  fresh.enableCraftCatalogCache(path);
  assert.equal((await fresh.refreshCraftCatalog()).season, 9);
  assert.equal(fetch.mock.callCount(), 0);

  await store(7);
  const stale = await import("./craft.mjs?stale-snapshot");
  stale.enableCraftCatalogCache(path);
  const cached = await stale.refreshCraftCatalog();
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(cached.syncedAt, now - 7 * hour);
  assert.equal(cached.catalogs[0].entries[0].materials.get("5_3"), 2);
  assert.equal((await stale.refreshCraftCatalog()).syncedAt, cached.syncedAt);
  assert.equal(fetch.mock.callCount(), 2);

  await store(25);
  const expired = await import("./craft.mjs?expired-snapshot");
  expired.enableCraftCatalogCache(path);
  await assert.rejects(expired.refreshCraftCatalog(), /暂无可用的近期缓存/);

  await store(47);
  const previousCalls = fetch.mock.callCount();
  fetch.mock.mockImplementation(async (input) => {
    assert.ok(new URL(input).pathname.endsWith("/info/refs"));
    return new Response(`003d${"a".repeat(40)} refs/heads/main\n`);
  });
  const unchanged = await import("./craft.mjs?unchanged-snapshot");
  unchanged.enableCraftCatalogCache(path);
  const reverified = await unchanged.refreshCraftCatalog();
  assert.equal(fetch.mock.callCount(), previousCalls + 1);
  assert.equal(reverified.syncedAt, now - 47 * hour);
  assert.equal(reverified.verifiedAt, now);
  assert.equal(JSON.parse(await readFile(path, "utf8")).verifiedAt, now);
});
