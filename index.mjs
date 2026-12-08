import { setTimeout } from "node:timers/promises";
import { QQBot, messageFilter } from "@tencent-connect/qqbot-nodejs";
import { parseMessageCommand, replyFor, resolveSelection } from "./commands.mjs";
import { credential } from "./config.mjs";
import { checkSubscriptions } from "./activities.mjs";
import { checkPriceSubscriptions, priceCheckInterval } from "./price-alerts.mjs";
import { checkTeamReminders } from "./teams.mjs";
import { refreshAppearances } from "./features.mjs";
import { chatKey, chatState, openState } from "./state.mjs";
import { checkHorseSubscriptions, horseCheckInterval } from "./horses.mjs";
import { enableCraftCatalogCache, refreshCraftCatalog } from "./craft.mjs";

const abort = new AbortController();
process.once("SIGINT", () => abort.abort());
process.once("SIGTERM", () => abort.abort());

async function run() {
  const appId = credential("QQBOT_APP_ID");
  if (!appId) {
    console.error("请通过 QQBOT_APP_ID 或 .runtime/QQBOT_APP_ID 配置机器人 AppID。");
    process.exitCode = 1;
    return;
  }
  let appSecret = credential("QQBOT_APP_SECRET");
  if (!appSecret) console.log("等待配置糖豆包的 AppSecret。");
  while (!appSecret && !abort.signal.aborted) {
    await setTimeout(3000, undefined, { signal: abort.signal });
    appSecret = credential("QQBOT_APP_SECRET");
  }
  if (!appSecret || abort.signal.aborted) return;

  const bot = new QQBot({
    appId,
    appSecret,
    baseUrl: "https://api.bot.qq.com",
    tokenBaseUrl: "https://api.bot.qq.com",
    intents: 1 << 25,
  });
  const selections = new Map();
  const minefieldReplies = new Map();
  const store = openState();
  enableCraftCatalogCache();
  let timer;
  let checking = false;
  let reminding = false;
  let checkingPrices = false;
  let checkingHorses = false;
  const notify = async ({ scope, targetId }, content) => { await bot.sendText({ scope, targetId }, content); };
  function startPoller() {
    if (timer) return;
    void refreshCraftCatalog().catch(() => {});
    timer = setInterval(async () => {
      if (checking || abort.signal.aborted) return;
      checking = true;
      try {
        await Promise.allSettled([
          checkSubscriptions(store, notify),
          refreshAppearances(store),
          refreshCraftCatalog(),
        ]);
      } finally {
        checking = false;
      }
    }, 5 * 60_000);
    timer.unref();
    setInterval(async () => {
      if (checkingPrices || abort.signal.aborted) return;
      checkingPrices = true;
      try {
        await checkPriceSubscriptions(store, notify);
      } catch (error) {
        console.warn("价格订阅检查失败", error?.code ?? error?.name ?? "未知");
      } finally {
        checkingPrices = false;
      }
    }, priceCheckInterval).unref();
    setInterval(async () => {
      if (checkingHorses || abort.signal.aborted) return;
      checkingHorses = true;
      try {
        await checkHorseSubscriptions(store, notify);
      } catch (error) {
        console.warn("马场订阅检查失败", error?.code ?? error?.name ?? "未知");
      } finally {
        checkingHorses = false;
      }
    }, horseCheckInterval).unref();
    setInterval(async () => {
      if (reminding || abort.signal.aborted) return;
      reminding = true;
      try {
        await checkTeamReminders(store, notify);
      } catch (error) {
        console.warn("团队提醒检查失败", error?.code ?? error?.name ?? "未知");
      } finally {
        reminding = false;
      }
    }, 30_000).unref();
  }

  bot.use(messageFilter({ dedup: { windowMs: 60_000, maxSize: 2_000 } }));
  bot.on("ready", () => {
    console.log("糖豆包已连接 QQ WebSocket 网关。");
    startPoller();
  });
  bot.on("resumed", () => console.log("糖豆包已恢复 QQ WebSocket 会话。"));
  bot.on("disconnected", ({ code, willReconnect }) => {
    console.warn(`QQ 网关已断开（${code}），自动重连：${willReconnect}。`);
  });
  bot.on("error", (error) => {
    console.warn("QQ 网关连接出现错误", error?.closeCode ?? error?.httpStatus ?? error?.name ?? "未知");
  });
  bot.on("message", async (_ctx, message) => {
    const { scope, targetId } = message.replyTarget;
    const context = {
      store, scope, targetId, userId: message.author.id, displayName: message.author.name,
      memberRole: message.raw?.author?.member_role, attachments: message.attachments,
    };
    const choiceKey = JSON.stringify([scope, targetId, context.userId]);
    const command = resolveSelection(parseMessageCommand(message, appId, chatState(context)), selections.get(choiceKey));
    if (!command) return;
    const chat = message.kind === "c2c" ? "私聊" : "群聊";
    const reply = replyFor(command, context);
    const ordered = command.command === "扫雷";
    const minefieldKey = chatKey(context);
    const previous = ordered ? minefieldReplies.get(minefieldKey) : undefined;
    let release;
    const sent = ordered ? new Promise((resolve) => { release = resolve; }) : undefined;
    if (sent) minefieldReplies.set(minefieldKey, sent);

    try {
      if (previous) await previous;
      const { text, card, imageUrl, selections: choices, pageContext } = await reply;
      function saveSelections() {
        if (!choices?.length) return;
        selections.delete(choiceKey);
        selections.set(choiceKey, { items: choices, pageContext, expires: Date.now() + 3 * 60_000 });
        if (selections.size > 512) selections.delete(selections.keys().next().value);
      }
      if (card || imageUrl) {
        try {
          if (card) {
            const { renderCard } = await import("./cards.mjs");
            await bot.sendImage(message.replyTarget, { buffer: await renderCard(card) });
          } else {
            const { roleCardImage } = await import("./roles.mjs");
            await bot.sendImage(message.replyTarget, await roleCardImage(imageUrl), { content: text });
          }
          saveSelections();
          console.log(`QQ ${chat}图片回复成功 · ${command.command}`);
          return;
        } catch (error) {
          console.warn(`QQ ${chat}图片回复失败，改发文字 · ${command.command}`, error?.bizCode ?? error?.httpStatus ?? error?.name ?? "未知");
        }
      }
      await bot.sendText(message.replyTarget, imageUrl ? `${text}\n名片图片暂时发不出来，请稍后再试。` : text);
      saveSelections();
      console.log(`QQ ${chat}文字回复成功 · ${command.command}`);
    } catch (error) {
      console.warn(`QQ ${chat}回复失败 · ${command.command}`, error?.bizCode ?? error?.httpStatus ?? error?.name ?? "未知");
    } finally {
      if (release) {
        release();
        if (minefieldReplies.get(minefieldKey) === sent) minefieldReplies.delete(minefieldKey);
      }
    }
  });
  await bot.start(abort.signal);
}

try {
  await run();
} catch (error) {
  if (!abort.signal.aborted) {
    console.error("糖豆包接入失败", error?.closeCode ?? error?.bizCode ?? error?.httpStatus ?? error?.name ?? "未知");
    process.exitCode = 1;
  }
}
