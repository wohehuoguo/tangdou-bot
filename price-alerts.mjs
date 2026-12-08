import { appearance, appearanceAskingPrice, auctionHourlyQuotes, auctionSubscriptionItems, coinLabel, dateLabel, listingSnapshot, yuan } from "./game.mjs";
import { canonicalServer, effectiveName } from "./features.mjs";
import { chatKey, chatState } from "./state.mjs";

export const priceCheckInterval = 15 * 60_000;
const maxTradeSampleAge = 2 * 60 * 60_000;
const tradeUsage = "用法 订阅交易行 双梦 五行石（六级） 600金。设置默认区服后可省略区服。也可发 id_物品ID 代替物品名。";
const appearanceUsage = "用法 订阅外观 狐金 20000元，按万宝楼全服最低在售价提醒。";

export const isPriceSubscription = (sub) => sub.kind === "appearance-price" || sub.kind === "auction-price";
const formatPrice = (sub, value) => sub.kind === "appearance-price" ? yuan(value) : coinLabel(value);
const freshSample = (time, maxAge) => time && time * 1000 <= Date.now() + 60_000 && time * 1000 >= Date.now() - maxAge;

async function runQuoteJobs(jobs) {
  for (let i = 0; i < jobs.length; i += 4) {
    await Promise.allSettled(jobs.slice(i, i + 4).map((run) => run()));
  }
}

export function describePriceSubscription(sub) {
  const target = sub.kind === "appearance-price" ? `外观 ${sub.name}`
    : `交易行 ${sub.server} ${sub.name}${sub.variant ? `（${sub.variant}）` : ""} #${sub.itemId}`;
  return `${target} ≤ ${formatPrice(sub, sub.threshold)}`;
}

function parseThreshold(input, appearance) {
  const text = input?.normalize("NFKC");
  const match = text?.match(appearance ? /^(\d{1,10}(?:\.\d{1,2})?)(?:元)?$/ : /^(\d{1,10}(?:\.\d{1,4})?)(万金|金|砖)?$/);
  if (!match) return null;
  const factor = appearance ? 100 : ["万金", "砖"].includes(match[2]) ? 100_000_000 : 10_000;
  const amount = Math.round(Number(match[1]) * factor);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function equipmentVariant(equipment) {
  if (!equipment) return "";
  const { level, summary, effects } = equipment;
  return [level && `${level}品`, summary, effects[0] && `特效 ${effects[0].replace(/\s+/g, " ").slice(0, 40)}`].filter(Boolean).join(" · ");
}

async function prepareAppearanceSubscription(args, context, exactAppearance) {
  const input = args.at(-1);
  const threshold = args.length > 1 ? parseThreshold(input, true) : null;
  const query = (threshold ? args.slice(0, -1) : args).join(" ");
  if (!query || query.length > 90) return appearanceUsage;
  const name = exactAppearance ? query : effectiveName(context, query);
  const quote = await appearance("", name, { approximate: !exactAppearance });
  if (!quote?.card) return `暂未找到「${name}」的外观，请换个别名或输入游戏内全名。`;
  const { title, hero } = quote.card;
  const price = hero ? `${hero.label} ${hero.value}` : "暂无在售报价";
  if (quote.appearanceMatch) {
    const { alternatives, weaker } = quote.appearanceMatch;
    const candidates = [{ name: title }, ...alternatives.slice(0, 9)];
    const rows = candidates.map((candidate, index) => {
      const label = candidate.label && candidate.label !== candidate.name ? `（${candidate.label}）` : "";
      return `${index + 1}. ${candidate.name}${label}${index === 0 ? " · " + price : ""}`;
    });
    return {
      text: [
        `「${query}」${weaker ? "只找到较低相似度的候选" : "可能是以下外观"}，请核对全名。`,
        ...rows,
        threshold ? `回复序号确认订阅，提醒价 ${yuan(threshold)}。` : "回复序号确认外观，再设置提醒价。",
      ].join("\n"),
      selections: candidates.map((candidate) => ({
        command: "订阅外观",
        args: threshold ? [candidate.name, input] : [candidate.name],
        exactAppearance: true,
      })),
    };
  }
  if (!threshold) {
    return `找到「${title}」 · ${price}\n请加上提醒价，例如「订阅外观 ${query} 1500元」。`;
  }
  return { kind: "appearance-price", name: title, threshold };
}

export async function preparePriceSubscription(command, args, context, exactAppearance) {
  if (command === "订阅外观") return prepareAppearanceSubscription(args, context, exactAppearance);
  const threshold = parseThreshold(args.at(-1), false);
  const words = args.slice(0, -1);
  if (!threshold || !words.length || words.join(" ").length > 90) return tradeUsage;
  const options = { allowJx3Api: false };
  const explicit = words.length > 1 ? await canonicalServer(context, words[0], options) : null;
  const server = explicit ?? await canonicalServer(context, chatState(context).server, options);
  if (!server) return tradeUsage;
  const query = words.slice(explicit ? 1 : 0).join(" ");
  const items = await auctionSubscriptionItems(query);
  if (!items.length) return `没找到「${query}」。请用游戏内物品全名或 id_物品ID。`;
  if (items.length > 1) {
    const rows = items.map(({ name, id, equipment }, i) =>
      `${i + 1}. ${[name, equipmentVariant(equipment), `#${id}`].filter(Boolean).join(" · ")}`);
    return {
      text: [`「${query}」匹配到多个物品，请在 3 分钟内回复序号选择。`,
        ...rows, "也可在交易行详情里查物品 ID，再用 id_物品ID 订阅。"].join("\n"),
      selections: items.map(({ id }) => ({ command, args: [server, `id_${id}`, args.at(-1)] })),
    };
  }
  const [{ id, name, equipment }] = items;
  return { kind: "auction-price", server, itemId: id, name, variant: equipmentVariant(equipment), threshold };
}

export async function checkPriceSubscriptions(store, notify) {
  const byAppearance = new Map();
  const byServer = new Map();
  for (const chat of Object.values(store.read().chats)) {
    for (const sub of Object.values(chat.subscriptions ?? {})) {
      if (!isPriceSubscription(sub) || sub.retryAfter > Date.now()) continue;
      const index = sub.kind === "appearance-price" ? byAppearance : byServer;
      const key = sub.kind === "appearance-price" ? sub.name : sub.server;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(sub);
    }
  }

  async function applyQuote(sub, amount, label, time) {
    if (!(amount > 0)) return;
    const key = chatKey(sub);
    const lookup = () => store.read().chats[key]?.subscriptions?.[sub.id];
    const current = lookup();
    if (!current || (time && time < (current.lastPriceSample ?? 0))) return;
    const priceReached = amount <= sub.threshold;
    if (priceReached === (current.priceReached === true)) return;
    const write = (patch) => {
      if (lookup()) store.update((state) => Object.assign(state.chats[key].subscriptions[sub.id], patch));
    };
    if (priceReached) {
      const sample = time ? ` · 采样时间 ${dateLabel(time)}` : "";
      const text = [`【价格到价提醒】${describePriceSubscription(sub)}`,
        `${label} ${formatPrice(sub, amount)}${sample}`, `发 取消订阅 ${sub.id} 可取消。`].join("\n");
      try {
        await notify(sub, text);
      } catch {
        write({ retryAfter: Date.now() + priceCheckInterval });
        return;
      }
    }
    write({ priceReached, lastPriceSample: time, retryAfter: 0 });
  }

  const jobs = [];
  for (const [name, subs] of byAppearance) {
    jobs.push(async () => {
      const amount = await appearanceAskingPrice(name);
      for (const sub of subs) await applyQuote(sub, amount, "全服最低在售价");
    });
  }
  const pendingByServer = new Map();
  for (const [server, subs] of byServer) {
    const byItem = new Map();
    for (const sub of subs) {
      if (!byItem.has(sub.itemId)) byItem.set(sub.itemId, []);
      byItem.get(sub.itemId).push(sub);
    }
    const pending = [];
    pendingByServer.set(server, pending);
    for (const [id, targets] of byItem) {
      jobs.push(async () => {
        const listing = await listingSnapshot(server, id);
        if (!freshSample(listing?.time, priceCheckInterval)) {
          pending.push({ id, targets, listing });
          return;
        }
        for (const sub of targets) await applyQuote(sub, listing.price, "本服挂单样本最低价", listing.time);
      });
    }
  }
  await runQuoteJobs(jobs);

  const hourlyJobs = [];
  for (const [server, pending] of pendingByServer) {
    for (let i = 0; i < pending.length; i += 20) {
      const batch = pending.slice(i, i + 20);
      hourlyJobs.push(async () => {
        const prices = await auctionHourlyQuotes(server, batch.map(({ id }) => id)).catch(() => new Map());
        for (const { id, targets, listing } of batch) {
          const hourly = prices.get(id);
          const preferListing = freshSample(listing?.time, maxTradeSampleAge)
            && (!freshSample(hourly?.timestamp, maxTradeSampleAge) || listing.time >= hourly.timestamp);
          const { time, price } = preferListing ? listing : { time: hourly?.timestamp, price: hourly?.price };
          if (!freshSample(time, maxTradeSampleAge)) continue;
          const label = preferListing ? "本服挂单样本最低价" : "本服小时采样价";
          for (const sub of targets) await applyQuote(sub, price, label, time);
        }
      });
    }
  }
  await runQuoteJobs(hourlyJobs);
}
