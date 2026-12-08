import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { imageSize } from "image-size";

const fontFiles = [
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  fileURLToPath(new URL("./.runtime/fonts/NotoSansCJKsc-Regular.otf", import.meta.url)),
];
const fontPath = fontFiles.find(existsSync);
if (fontPath) GlobalFonts.registerFromPath(fontPath);
const font = process.platform === "darwin" ? '"Hiragino Sans GB", sans-serif' : '"Noto Sans CJK SC", sans-serif';

const width = 860;
const margin = 22;
const panelWidth = width - margin * 2;
const inset = margin + 25;
const right = width - inset;
const theme = {
  background: "#eae5da",
  paper: "#fdfaf3",
  alternate: "#f6f0e4",
  ink: "#222938",
  muted: "#655d57",
  gold: "#855413",
  rule: "#e2d6c0",
  header: "#212c40",
  rim: "#a67f45",
};
const marketTheme = {
  background: "#edf1f6",
  paper: "#ffffff",
  quiet: "#f3f6fa",
  rule: "#e4eaf2",
  ink: "#182b45",
  muted: "#59677a",
  blue: "#245bab",
  accent: "#16756e",
  warm: "#f7f0df",
  gold: "#815016",
};
const qualityColors = ["#656870", "#3e4b60", "#24724f", "#185f9c", "#87339c", "#975707"];
const rarityRims = ["#89929d", "#c6bd9f", "#60aa86", "#72abe7", "#b778d7", "#e1ac51"];
const icons = new Map();
const artworkCache = new Map();
const shortDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric" });
const beijingClock = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const chartNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function box(ctx, x, y, w, h, radius, color) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = color;
  ctx.fill();
}

function line(ctx, x, y, end, color = theme.rule) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, end - x, 1);
}

function text(ctx, value, x, y, { size, width: space, color = theme.ink, weight = 400, align = "left" }) {
  let label = String(value);
  for (let scale = size; ; scale -= 2) {
    ctx.font = `${weight} ${scale}px ${font}`;
    if (ctx.measureText(label).width <= space || scale <= 19) break;
  }
  if (ctx.measureText(label).width > space) {
    const chars = Array.from(label);
    while (chars.length && ctx.measureText(`${chars.join("")}…`).width > space) chars.pop();
    label = `${chars.join("")}…`;
  }
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(label, x, y);
  return ctx.measureText(label).width;
}

async function itemImage(icon) {
  const key = String(icon);
  const officialAsset = /^https:\/\/dl\.pvp\.xoyo\.com\/prod\/icons\/[\w/.-]+\.png(?:\?v=\d+)?$/i.test(key);
  const professionAsset = /^https:\/\/img\.jx3box\.com\/image\/(?:school\/(?:%[0-9a-f]{2})+|xf\/\d{5})\.png$/i.test(key);
  const url = /^\d{1,8}$/.test(key) ? `https://icon.jx3box.com/icon/${key}.png` : (officialAsset || professionAsset ? key : null);
  if (!url) return null;
  if (!icons.has(key)) {
    const pending = fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(3200),
    }).then(async (response) => {
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) throw new Error("icon unavailable");
      return loadImage(Buffer.from(await response.arrayBuffer()));
    }).catch(() => {
      icons.delete(key);
      return null;
    });
    icons.set(key, pending);
    if (icons.size > 256) icons.delete(icons.keys().next().value);
  }
  return icons.get(key);
}

function appearanceArtwork(url) {
  if (typeof url !== "string"
    || !/^https:\/\/dl\.pvp\.xoyo\.com\/prod\/icons\/handbook\/image\/(?:[\w.-]|%[a-f0-9]{2})+\.(?:png|jpe?g|webp)(?:\?v=\d+)?$/i.test(url)) return null;
  if (artworkCache.has(url)) return artworkCache.get(url);
  const pending = (async () => {
    const limit = 4 * 1024 * 1024;
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3500) });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit
      || !/^image\/(?:png|jpeg|webp)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > limit) return null;
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    const { width, height } = imageSize(bytes);
    if (!(width > 0 && height > 0) || width * height > 6_000_000) return null;
    return loadImage(bytes);
  })().catch(() => null);
  artworkCache.set(url, pending);
  if (artworkCache.size > 32) artworkCache.delete(artworkCache.keys().next().value);
  return pending.then((asset) => {
    if (!asset && artworkCache.get(url) === pending) artworkCache.delete(url);
    return asset;
  });
}

function itemFrame(ctx, icon, x, y, size, quality) {
  box(ctx, x, y, size, size, 8, rarityRims[quality] ?? "#af9160");
  box(ctx, x + 2, y + 2, size - 4, size - 4, 6, "#171b24");
  if (icon) ctx.drawImage(icon, x + 4, y + 4, size - 8, size - 8);
}

function coin(ctx, x, y, value, scale = 1) {
  const shades = value.includes("金") ? ["#9f6019", "#e8ae51", "#f7d482"]
    : value.includes("银") ? ["#777d90", "#acb7c8", "#dce1ec"]
      : ["#994824", "#d48354", "#efa779"];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = shades[0];
  ctx.beginPath();
  ctx.ellipse(0, 3, 11, 9, -0.35, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = shades[1];
  ctx.beginPath();
  ctx.ellipse(0, 0, 11, 8, -0.35, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = shades[2];
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, 0, 7, 4, -0.35, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.restore();
}

function header(ctx, card, icon, height) {
  box(ctx, margin, 18, panelWidth, height - 30, 13, theme.header);
  line(ctx, inset, 27, right, "#a78759");
  line(ctx, inset, height - 22, right, "#735d45");
  const x = icon ? inset + 100 : inset;
  if (icon) itemFrame(ctx, icon, inset, 43, 78, card.quality);
  text(ctx, card.type, x, 41, { size: 20, width: right - x, color: "#e9c788", weight: 600 });
  text(ctx, card.title, x, 67, { size: 39, width: right - x, color: "#fdf6df", weight: 700 });
  if (card.subtitle) text(ctx, card.subtitle, x, 116, { size: 21, width: right - x, color: "#dadce5" });
}

function marketPrice(ctx, value, x, y, size, space, useCoin, color = theme.gold) {
  if (useCoin) coin(ctx, x - 11, y + size * 0.54, value, size > 40 ? 1.45 : 1);
  text(ctx, value, x - (useCoin ? 29 : 0), y, { size, width: space, color, weight: 700, align: "right" });
}

function goldBrick(ctx, x, y, scale) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.rotate(-0.48);
  const facet = (color, points) => {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  facet("#87551d", [[-8, -5], [5, -5], [10, 0], [8, 6], [-8, 6], [-11, 1]]);
  facet("#dca646", [[-8, -4], [5, -4], [8, 0], [6, 2], [-7, 2], [-9, 0]]);
  facet("#f7d888", [[-6, -3], [4, -3], [6, -1], [-7, 0]]);
  facet("#b97526", [[-7, 3], [6, 3], [8, 1], [7, 5], [-7, 5]]);
  ctx.restore();
}

function tradePrice(ctx, value, x, y, { size, width: space, color, align = "left" }) {
  const usesBrick = value.endsWith(" 万金");
  const style = { size, width: space, color, align, weight: 700 };
  if (!usesBrick) {
    text(ctx, value, x, y, style);
    return;
  }
  const scale = Math.max(0.75, size / 25);
  const iconSpace = 26 * scale;
  const rightAligned = align === "right";
  const number = value.slice(0, -" 万金".length);
  const numberWidth = text(ctx, number, x - (rightAligned ? iconSpace : 0), y, { ...style, width: space - iconSpace });
  goldBrick(ctx, rightAligned ? x - iconSpace / 2 : x + numberWidth + iconSpace / 2, y + size * 0.56, scale);
}

const trendColor = (change) => change?.startsWith("+") ? "#9e482d"
  : change?.startsWith("−") ? "#27705f" : "#526984";
const dateGap = (from, to) => to.time - from.time > 86_400;

function connectPrices(ctx, points, xAt, yAt) {
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];
    ctx.setLineDash(dateGap(previous, current) ? [4, 4] : []);
    ctx.beginPath();
    ctx.moveTo(xAt(previous), yAt(previous.value));
    ctx.lineTo(xAt(current), yAt(current.value));
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

function sparkline(ctx, points, change, x, y) {
  if (!points || points.length < 2) {
    text(ctx, "样本不足", x + 69, y + 2, { size: 17, width: 132, color: theme.muted, align: "center" });
    return;
  }
  const values = points.map(({ value }) => value);
  const minimum = Math.min(...values);
  const span = Math.max(...values) - minimum;
  const xAt = (point) => x + 76 * (point.time - points[0].time) / (points.at(-1).time - points[0].time);
  const yAt = (value) => y + (span ? 23 - (value - minimum) / span * 22 : 11);
  ctx.strokeStyle = trendColor(change);
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  connectPrices(ctx, points, xAt, yAt);
  const last = points.at(-1);
  ctx.fillStyle = trendColor(change);
  ctx.beginPath();
  ctx.arc(xAt(last), yAt(last.value), 2.5, 0, 2 * Math.PI);
  ctx.fill();
  text(ctx, change, x + 157, y + 3, { size: 17, width: 74, weight: 700, color: trendColor(change), align: "right" });
}

function listing(ctx, card, y, rowIcons) {
  const { columns, rows } = card;
  const hasIcons = rows.some((row) => row.icon);
  const height = 46 + rows.length * 70;
  box(ctx, margin, y, panelWidth, height, 12, theme.paper);
  box(ctx, margin, y, panelWidth, 46, [12, 12, 0, 0], "#ded3bb");
  text(ctx, columns[0], inset, y + 11, { size: 21, width: 350, weight: 600 });
  text(ctx, columns[1], right, y + 11, { size: 21, width: 220, weight: 600, align: "right" });
  rows.forEach((row, index) => {
    const top = y + 46 + index * 70;
    if (index % 2) box(ctx, margin + 1, top, panelWidth - 2, 69, 0, theme.alternate);
    if (row.number) {
      text(ctx, row.number, inset, top + 24, { size: 20, width: 32, color: theme.muted });
    }
    const iconX = inset + (row.number ? 36 : 0);
    if (hasIcons) {
      itemFrame(ctx, rowIcons[index], iconX, top + 11, 48, row.quality);
    }
    const x = iconX + (hasIcons ? 63 : 0);
    const labelWidth = right - 212 - x;
    text(ctx, row.label, x, top + (row.detail ? 8 : 22), { size: 25, width: labelWidth, color: qualityColors[row.quality] ?? theme.ink, weight: 700 });
    if (row.detail) text(ctx, row.detail, x, top + 37, { size: 18, width: labelWidth + 28, color: theme.muted });
    marketPrice(ctx, row.value, right, top + 19, 28, 190, false);
  });
}

const gridHeight = (rows) => rows.length ? 48 + Math.ceil(rows.length / 2) * 55 : 0;

function grid(ctx, rows, y, heading, useCoin = false) {
  const gap = 10;
  const columnWidth = (panelWidth - gap) / 2;
  text(ctx, heading, inset, y + 3, { size: 23, width: panelWidth - 50, weight: 700 });
  rows.forEach((row, index) => {
    const x = margin + (index % 2) * (columnWidth + gap);
    const top = y + 41 + Math.floor(index / 2) * 55;
    box(ctx, x, top, columnWidth, 51, 8, row.highlighted ? "#f1e0b9" : theme.paper);
    text(ctx, row.label, x + 13, top + (row.detail ? 6 : 15), { size: 20, width: 175, weight: 600 });
    if (row.detail) text(ctx, row.detail, x + 13, top + 29, { size: 14, width: 175, color: theme.muted });
    marketPrice(ctx, row.value, x + columnWidth - 12, top + 12, 22, 153, useCoin);
  });
}

const rosterRow = 124;
const rosterHeight = (roster) => roster.length ? Math.ceil(roster.length / 5) * rosterRow + 50 : 0;
const dutyColors = {
  坦克: ["#dfe9fa", "#294984"],
  治疗: ["#dbeee2", "#245e47"],
  内功: ["#eadff5", "#674490"],
  外功: ["#f4e1d5", "#8c4529"],
  输出: ["#f4e1d5", "#8c4529"],
  老板: ["#f3e6bf", "#735112"],
};

function teamRoster(ctx, roster, y, images) {
  const gap = 8;
  const tileWidth = (panelWidth - gap * 4) / 5;
  text(ctx, "队伍名单", inset, y + 5, { size: 24, width: 250, weight: 700 });
  const known = roster.filter((slot) => slot.job);
  if (known.length) {
    const jobCount = new Set(known.map((slot) => slot.job)).size;
    text(ctx, `${jobCount} 种职业 · ${known.length} 人已填写`, right, y + 10, { size: 18, width: 295, color: theme.muted, align: "right" });
  }
  roster.forEach((slot, index) => {
    const x = margin + (index % 5) * (tileWidth + gap);
    const top = y + 41 + Math.floor(index / 5) * rosterRow;
    box(ctx, x, top, tileWidth, rosterRow - gap, 9, slot.reserved ? "#f8edd7" : slot.name ? theme.paper : theme.alternate);
    const slotLabel = slot.reserved ? `${slot.position} · 预留` : slot.position;
    text(ctx, slotLabel, x + 11, top + 10, { size: 16, width: 78, weight: 600, color: slot.reserved ? theme.gold : theme.muted });
    if (!slot.name) {
      text(ctx, "空位", x + tileWidth / 2, top + 52, { size: 20, width: tileWidth - 22, color: theme.muted, align: "center" });
      return;
    }
    const colors = dutyColors[slot.role];
    if (colors) {
      const [background, foreground] = colors;
      box(ctx, x + tileWidth - 56, top + 7, 46, 24, 6, background);
      text(ctx, slot.role, x + tileWidth - 33, top + 10, { size: 15, width: 42, weight: 700, color: foreground, align: "center" });
    }
    box(ctx, x + 10, top + 34, 38, 38, 8, colors?.[0] ?? "#ede5d7");
    if (images[index]) ctx.drawImage(images[index], x + 11, top + 35, 36, 36);
    else text(ctx, slot.school?.[0] ?? "·", x + 29, top + 41, { size: 22, width: 32, align: "center", color: colors?.[1] ?? theme.muted });
    const subtitle = slot.job ? (slot.job !== slot.kungfu ? slot.kungfu : "") : slot.school;
    text(ctx, slot.job ?? "待填职业", x + 54, top + (subtitle ? 33 : 44), {
      size: 21, width: tileWidth - 64, weight: slot.job ? 700 : 400, color: slot.job ? theme.ink : theme.muted,
    });
    if (subtitle) text(ctx, subtitle, x + 54, top + 57, { size: 15, width: tileWidth - 63, color: theme.muted });
    text(ctx, slot.name, x + 11, top + 78, { size: 19, width: tileWidth - 22, weight: 700 });
    if (slot.note) text(ctx, slot.note, x + 11, top + 100, { size: 13, width: tileWidth - 22, color: theme.muted });
  });
}

const historyHeight = 294;

function history(ctx, card, y, market = false) {
  const { chart: points, chartTitle, chartUnit = "金", chartCaption, chartSummary } = card;
  const hasGaps = points.some((point, index) => index > 0 && dateGap(points[index - 1], point));
  const colors = market ? marketTheme : theme;
  box(ctx, margin, y, panelWidth, historyHeight - 12, 12, colors.paper);
  text(ctx, chartTitle ?? "价格走势", inset, y + 16, { size: 23, width: 500, weight: 700 });
  const summary = [`${points.length} 个点`, chartSummary].filter(Boolean).join(" · ");
  text(ctx, summary, right, y + 19, { size: 19, width: 252, color: chartSummary ? trendColor(chartSummary) : theme.muted, align: "right" });
  text(ctx, chartUnit, inset, y + 47, { size: 15, width: 100, color: theme.muted });
  const chartRight = right - 12;
  const chartTop = y + 71;
  const chartBottom = y + 214;
  const values = points.map(({ value }) => value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = (max - min) * 0.07 || Math.max(Math.abs(max) * 0.025, 0.0001);
  const lower = Math.max(0, min - padding);
  const range = max + padding - lower;
  const ticksY = Array.from({ length: 4 }, (_, index) => chartNumber.format(max + padding - range * index / 3));
  ctx.font = `400 16px ${font}`;
  const labelWidth = Math.min(138, Math.max(76, ...ticksY.map((tick) => ctx.measureText(tick).width + 2)));
  const chartLeft = inset + labelWidth + 10;
  const span = points.at(-1).time - points[0].time;
  const xAt = (point) => chartLeft + (point.time - points[0].time) / span * (chartRight - chartLeft);
  const yAt = (price) => chartBottom - (price - lower) / range * (chartBottom - chartTop);
  for (let grid = 0; grid <= 3; grid++) {
    const pos = chartTop + (chartBottom - chartTop) * (grid / 3);
    line(ctx, chartLeft, pos, chartRight, colors.rule);
    text(ctx, ticksY[grid], chartLeft - 10, pos - 10, { size: 16, width: labelWidth, color: theme.muted, align: "right" });
  }
  if (!hasGaps) {
    ctx.beginPath();
    points.forEach((point, index) => ctx[index ? "lineTo" : "moveTo"](xAt(point), yAt(point.value)));
    ctx.lineTo(chartRight, chartBottom);
    ctx.lineTo(chartLeft, chartBottom);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, chartTop, 0, chartBottom);
    fill.addColorStop(0, market ? "#68a1d76b" : "#6b92cc68");
    fill.addColorStop(1, "#6b92cc0a");
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.strokeStyle = "#325ea5";
  ctx.lineWidth = 3;
  connectPrices(ctx, points, xAt, yAt);
  if (hasGaps || points.length <= 7) {
    ctx.fillStyle = "#325ea5";
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(xAt(point), yAt(point.value), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  const ticks = [points[0]];
  for (const point of points.slice(1, -1)) {
    const x = xAt(point);
    if (x - xAt(ticks.at(-1)) >= 100 && chartRight - x >= 100) ticks.push(point);
    if (ticks.length >= 5) break;
  }
  ticks.push(points.at(-1));
  ticks.forEach((point, index) => text(ctx, shortDate.format(point.time * 1000), xAt(point), chartBottom + 10,
    { size: 17, width: 104, color: theme.muted, align: index === 0 ? "left" : index === ticks.length - 1 ? "right" : "center" }));
  const caption = chartCaption ?? (hasGaps ? "虚线表示缺少日数据" : "按日记录上游采样价");
  text(ctx, caption, inset, y + 252, { size: 16, width: panelWidth - 50, color: theme.muted });
}

const marketHeaderHeight = 128;
const marketGap = 12;

function marketHeader(ctx, card, icon) {
  const colors = marketTheme;
  box(ctx, margin, 14, panelWidth, 100, 14, colors.paper);
  box(ctx, margin + 3, 35, 5, 58, 3, colors.accent);
  const x = icon ? inset + 73 : inset;
  if (icon) itemFrame(ctx, icon, inset, 34, 57, card.quality);
  text(ctx, card.type, x, 24, { size: 15, width: right - x, weight: 600, color: colors.accent });
  text(ctx, card.title, x, 43, { size: 33, width: right - x, weight: 700, color: qualityColors[card.quality] ?? colors.ink });
  let tagX = x;
  for (const tag of (card.tags ?? (card.subtitle ?? "").split(" · ")).filter(Boolean).slice(0, 6)) {
    ctx.font = `600 14px ${font}`;
    const size = Math.min(190, ctx.measureText(tag).width + 18);
    if (tagX + size > right) break;
    box(ctx, tagX, 82, size, 22, 6, colors.quiet);
    text(ctx, tag, tagX + 9, 83, { size: 14, width: size - 18, weight: 600, color: colors.muted });
    tagX += size + 6;
  }
}

function auctionHeader(ctx, card) {
  const colors = marketTheme;
  const [server, page] = card.subtitle.split(" · ");
  box(ctx, margin, 14, panelWidth, 100, 14, colors.paper);
  text(ctx, card.heading ?? "交易行", inset, 28, { size: 16, width: 120, weight: 700, color: colors.accent });
  text(ctx, card.title, inset, 52, { size: 35, width: 552, weight: 700, color: colors.ink });
  ctx.fillStyle = colors.rule;
  ctx.fillRect(right - 171, 36, 1, 57);
  text(ctx, server, right, 34, { size: 25, width: 155, weight: 700, color: colors.ink, align: "right" });
  text(ctx, page, right, 70, { size: 16, width: 144, color: colors.muted, align: "right" });
}

function wrapLines(ctx, value, available, limit = Infinity, size = 17, weight = 400) {
  ctx.font = `${weight} ${size}px ${font}`;
  const rows = [];
  for (const paragraph of value.split("\n")) {
    let previous = "";
    for (const character of paragraph) {
      if (previous && ctx.measureText(previous + character).width > available) {
        if (/[，。！？；：、）】》」』]/.test(character) && previous.length > 1) {
          rows.push(previous.slice(0, -1));
          previous = previous.slice(-1);
        } else {
          rows.push(previous);
          previous = "";
        }
      }
      previous += character;
    }
    if (previous) rows.push(previous);
  }
  return rows.length > limit ? [...rows.slice(0, limit - 1), `${rows[limit - 1].slice(0, -1)}…`] : rows;
}

function sectionTitle(ctx, title, x, y, available, meta) {
  const colors = marketTheme;
  box(ctx, x, y + 5, 4, 20, 2, colors.accent);
  text(ctx, title, x + 13, y, { size: 21, width: available - (meta ? 132 : 13), weight: 700, color: colors.ink });
  if (meta) text(ctx, meta, x + available, y + 3, { size: 15, width: 124, align: "right", color: colors.muted });
}

function quoteOverview(ctx, card, y, height, artwork, isTrade) {
  const colors = marketTheme;
  const stats = card.stats ?? [];
  const { hero } = card;
  if (artwork) {
    const artWidth = 475;
    const panelX = margin + artWidth + marketGap;
    const panelSize = panelWidth - artWidth - marketGap;
    box(ctx, margin, y, artWidth, height, 14, colors.paper);
    sectionTitle(ctx, "外观效果图", margin + 18, y + 11, artWidth - 36);
    const ratio = Math.min((artWidth - 28) / artwork.width, (height - 50) / artwork.height);
    const w = artwork.width * ratio;
    const h = artwork.height * ratio;
    ctx.drawImage(artwork, margin + (artWidth - w) / 2, y + 41 + (height - 48 - h) / 2, w, h);
    box(ctx, panelX, y, panelSize, height, 14, colors.paper);
    const x = panelX + 19;
    text(ctx, hero?.label ?? "全服在售", x, y + 18, { size: 19, width: panelSize - 38, weight: 700, color: colors.accent });
    text(ctx, hero?.value ?? "暂无报价", x, y + 43, { size: 41, width: panelSize - 38, weight: 700, color: colors.ink });
    line(ctx, x, y + 104, panelX + panelSize - 19, colors.rule);
    stats.forEach(({ label, value }, i) => {
      const top = y + 118 + i * 45;
      box(ctx, x, top, panelSize - 38, 38, 8, colors.quiet);
      text(ctx, label, x + 9, top + 8, { size: 16, width: 146, color: colors.muted });
      text(ctx, value, panelX + panelSize - 29, top + 6, { size: 19, width: 119, weight: 700, color: colors.blue, align: "right" });
    });
    return;
  }
  box(ctx, margin, y, panelWidth, height, 14, colors.paper);
  let top = y + 14;
  if (hero) {
    box(ctx, margin + 12, top, panelWidth - 24, 87, 10, colors.warm);
    text(ctx, hero.label, inset, top + 9, { size: 18, width: 270, weight: 700, color: colors.gold });
    const style = { size: 39, width: 490, color: colors.ink };
    if (isTrade) tradePrice(ctx, hero.value, inset, top + 30, style);
    else text(ctx, hero.value, inset, top + 30, { ...style, weight: 700 });
    if (hero.detail) text(ctx, hero.detail, right, top + 36, { size: 18, width: 241, color: colors.muted, align: "right" });
    top += 99;
  }
  if (stats.length) {
    const tileWidth = (panelWidth - 24 - (stats.length - 1) * 8) / stats.length;
    stats.forEach(({ label, value, detail }, i) => {
      const x = margin + 12 + i * (tileWidth + 8);
      box(ctx, x, top, tileWidth, 67, 8, colors.quiet);
      text(ctx, label, x + 10, top + 7, { size: 16, width: tileWidth - 20, color: colors.muted });
      const style = { size: 21, width: tileWidth - 20, color: colors.blue };
      if (isTrade) tradePrice(ctx, value, x + 10, top + 27, style);
      else text(ctx, value, x + 10, top + 27, { ...style, weight: 700 });
      if (detail) text(ctx, detail, x + tileWidth - 8, top + 48, { size: 13, width: tileWidth - 20, color: colors.muted, align: "right" });
    });
  }
}

function tradeAtlas(ctx, card, profile, y, height) {
  const colors = marketTheme;
  box(ctx, margin, y, panelWidth, height, 14, colors.paper);
  const left = margin + 17;
  const profileWidth = card.comparison?.length ? 281 : panelWidth - 34;
  if (profile.length || card.attributes?.length) {
    sectionTitle(ctx, "物品档案", left, y + 16, profileWidth);
    let top = y + 51;
    for (const { label, value } of card.attributes ?? []) {
      box(ctx, left, top, profileWidth, 33, 7, colors.quiet);
      text(ctx, label, left + 9, top + 7, { size: 16, width: profileWidth - 70, color: colors.muted });
      text(ctx, value, left + profileWidth - 9, top + 6, { size: 17, width: 55, weight: 700, color: colors.ink, align: "right" });
      top += 42;
    }
    for (const row of profile) {
      text(ctx, row, left + 3, top + 2, { size: 17, width: profileWidth - 6, color: colors.ink });
      top += 23;
    }
  }
  const servers = card.comparison ?? [];
  if (!servers.length) return;
  const hasProfile = profile.length || card.attributes?.length;
  const x = hasProfile ? left + profileWidth + 21 : left;
  const area = width - margin - 17 - x;
  sectionTitle(ctx, "跨服比价 · 小时采样", x, y + 16, area, `${servers.length} 个区服`);
  const tile = (area - 8) / 2;
  servers.forEach(({ label, value, detail, highlighted }, i) => {
    const xx = x + (i % 2) * (tile + 8);
    const top = y + 50 + Math.floor(i / 2) * 45;
    const fill = highlighted ? "#e7effd" : i === 0 ? colors.warm : colors.quiet;
    box(ctx, xx, top, tile, 40, 7, fill);
    text(ctx, i + 1, xx + 6, top + 3, { size: 13, width: 20, color: colors.muted });
    text(ctx, label, xx + 27, top + 2, { size: 15, width: tile - 119, weight: 700, color: colors.ink });
    tradePrice(ctx, value, xx + tile - 7, top + 3, { size: 16, width: 95, color: colors.blue, align: "right" });
    if (detail) text(ctx, detail, xx + 27, top + 20, { size: 12, width: tile - 37, color: colors.muted });
  });
}

function tradeEquipment(ctx, equipment, effects, y, height) {
  const colors = marketTheme;
  box(ctx, margin, y, panelWidth, height, 14, colors.paper);
  sectionTitle(ctx, "装备属性", inset, y + 12, right - inset, equipment.level ? `${equipment.level} 品` : undefined);
  tradeEquipmentRows(ctx, equipment, effects, y + 47);
}

function tradeEquipmentRows(ctx, equipment, effects, top) {
  const colors = marketTheme;
  const cellWidth = (right - inset - 20) / 3;
  equipment.stats.forEach(({ label, value }, index) => {
    const x = inset + (index % 3) * (cellWidth + 10);
    const rowY = top + Math.floor(index / 3) * 40;
    box(ctx, x, rowY, cellWidth, 34, 6, colors.quiet);
    text(ctx, label, x + 10, rowY + 6, { size: 17, width: cellWidth - (value ? 83 : 20), color: colors.muted });
    if (value) text(ctx, value, x + cellWidth - 11, rowY + 5, { size: 19, width: 64, weight: 700, color: colors.ink, align: "right" });
  });
  top += Math.ceil(equipment.stats.length / 3) * 40;
  if (effects.length) {
    box(ctx, inset, top + 2, right - inset, 35 + effects.length * 23, 8, colors.warm);
    text(ctx, "特效", inset + 12, top + 6, { size: 17, width: 75, weight: 700, color: colors.gold });
    effects.forEach((description, index) =>
      text(ctx, description, inset + 12, top + 29 + index * 23, { size: 17, width: right - inset - 24, color: colors.gold }));
  }
}

function tradeDropPanel(ctx, drops, icons, y, height) {
  const colors = marketTheme;
  box(ctx, margin, y, panelWidth, height, 14, colors.paper);
  sectionTitle(ctx, "额外掉落", inset, y + 12, right - inset);
  let top = y + 44;
  drops.forEach(({ entry, source, effects, summary, rowHeight }, index) => {
    if (index) line(ctx, inset, top, right, colors.rule);
    const x = icons[index] ? inset + 49 : inset;
    if (icons[index]) itemFrame(ctx, icons[index], inset, top + 9, 38, entry.quality);
    const meta = [entry.equipment?.level && `${entry.equipment.level} 品`, entry.category, entry.options?.length && "兑换牌"]
      .filter(Boolean).join(" · ");
    text(ctx, entry.name, x, top + 8, { size: 21, width: right - x - 186, weight: 700, color: qualityColors[entry.quality] ?? colors.ink });
    if (meta) text(ctx, meta, right, top + 10, { size: 16, width: 178, align: "right", color: colors.accent, weight: 600 });
    const context = [entry.matched && "符合筛选", source, entry.recommendation].filter(Boolean).join(" · ");
    if (context) text(ctx, context, x, top + 32, { size: 15, width: right - x, color: colors.muted });
    if (entry.equipment) tradeEquipmentRows(ctx, entry.equipment, effects, top + 55);
    summary.forEach((row, i) => text(ctx, row, inset, top + 53 + i * 22,
      { size: 16, width: right - inset, color: colors.muted }));
    top += rowHeight;
  });
}

function marketRows(ctx, title, rows, y) {
  const colors = marketTheme;
  box(ctx, margin, y, panelWidth, 50 + Math.ceil(rows.length / 4) * 57, 14, colors.paper);
  sectionTitle(ctx, title, inset, y + 11, right - inset);
  const tile = (right - inset - 18) / 4;
  rows.forEach((row, i) => {
    const x = inset + (i % 4) * (tile + 6);
    const top = y + 43 + Math.floor(i / 4) * 57;
    box(ctx, x, top, tile, 49, 7, colors.quiet);
    const details = [row.label, row.detail].filter(Boolean).join(" · ");
    text(ctx, row.value, x + 8, top + 4, { size: 18, width: tile - 16, weight: 700, color: colors.blue });
    if (details) text(ctx, details, x + 8, top + 27, { size: 13, width: tile - 16, color: colors.muted });
  });
}

const auctionRowHeight = 70;
const listDropGap = 8;
const listDropX = inset + 30;
const listDropWidth = (right - listDropX - listDropGap) / 2;

function listStatLines(ctx, stats, available) {
  ctx.font = `400 15px ${font}`;
  const lines = [];
  let current = "";
  for (const stat of stats) {
    const next = current ? `${current} · ${stat}` : stat;
    if (current && ctx.measureText(next).width > available) {
      lines.push(current);
      current = stat;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function listDropRows(ctx, drops = []) {
  const rows = [];
  const entries = drops.flatMap((entry) => entry.options?.length ? entry.options : [entry]);
  entries.forEach((entry, index) => {
    const stats = (entry.equipment?.stats ?? []).map(({ label, value }) => [label, value].filter(Boolean).join(" "));
    const effects = (entry.equipment?.effects ?? []).map((effect) => `特效 · ${effect}`);
    const lines = [
      { value: [entry.matched && "符合筛选", entry.recommendation].filter(Boolean).join(" · "), color: marketTheme.accent },
      ...listStatLines(ctx, stats, listDropWidth - 24).map((value) => ({ value, color: marketTheme.ink })),
      ...effects.map((value) => ({ value, color: marketTheme.gold })),
    ].flatMap(({ value, color }) => typeof value === "string" && value
      ? wrapLines(ctx, value, listDropWidth - 24, Infinity, 15).map((text) => ({ text, color })) : []);
    const row = Math.floor(index / 2);
    (rows[row] ??= []).push({ entry, lines, height: 46 + lines.length * 21 });
  });
  return rows;
}

function listDropHeight(row) {
  return Math.max(...row.map(({ height }) => height));
}

function drawListDrops(ctx, rows, icons, y) {
  const colors = marketTheme;
  for (const row of rows) {
    const height = listDropHeight(row);
    row.forEach(({ entry, lines }, index) => {
      const x = listDropX + index * (listDropWidth + listDropGap);
      box(ctx, x, y, listDropWidth, height, 8, entry.matched ? "#e6f3ee" : "#edf2f8");
      const icon = icons.get(entry.id);
      const nameX = icon ? x + 47 : x + 12;
      if (icon) itemFrame(ctx, icon, x + 10, y + 8, 29, entry.quality);
      const subtitle = [entry.equipment?.level && `${entry.equipment.level} 品`, entry.category].filter(Boolean).join(" · ");
      const metaWidth = subtitle ? 126 : 0;
      text(ctx, entry.name, nameX, y + 9, {
        size: 19, width: x + listDropWidth - nameX - metaWidth - 12, weight: 700, color: qualityColors[entry.quality] ?? colors.ink,
      });
      if (subtitle) text(ctx, subtitle, x + listDropWidth - 12, y + 11, {
        size: 14, width: metaWidth, weight: 600, color: colors.accent, align: "right",
      });
      lines.forEach((line, i) => text(ctx, line.text, x + 12, y + 40 + i * 21,
        { size: 15, width: listDropWidth - 24, color: line.color }));
    });
    y += height + listDropGap;
  }
}

function auctionList(ctx, card, y, rowIcons, equipmentRows, equipmentIcons, height) {
  const colors = marketTheme;
  const itemX = inset + 79;
  const trendX = 494;
  box(ctx, margin, y, panelWidth, height, 14, colors.paper);
  box(ctx, margin + 1, y + 1, panelWidth - 2, 42, [13, 13, 0, 0], colors.quiet);
  text(ctx, "序号", inset, y + 11, { size: 16, width: 42, color: colors.muted });
  text(ctx, card.columns[0], itemX, y + 10, { size: 19, width: 345, weight: 700, color: colors.ink });
  text(ctx, "近 7 天走势", trendX, y + 10, { size: 19, width: 156, weight: 700, color: colors.ink });
  text(ctx, card.columns[1], right, y + 10, { size: 19, width: 161, weight: 700, color: colors.ink, align: "right" });

  let top = y + 43;
  card.rows.forEach((row, index) => {
    const drops = equipmentRows[index];
    const rowHeight = auctionRowHeight + drops.reduce((sum, pair) => sum + listDropHeight(pair) + listDropGap, 0);
    if (index % 2) box(ctx, margin + 1, top, panelWidth - 2, rowHeight, 0, "#f8fafd");
    if (index) line(ctx, inset, top, right, colors.rule);
    text(ctx, row.number, inset + 6, top + 24, { size: 17, width: 24, color: colors.muted });
    itemFrame(ctx, rowIcons[index], inset + 30, top + 15, 40, row.quality);
    const badges = [
      row.equipment?.level && { label: `${row.equipment.level}品`, fill: "#e9eff9", color: colors.blue },
      row.equipment?.effects.length && { label: "特效", fill: "#f5e6c8", color: colors.gold },
    ].filter(Boolean);
    ctx.font = `600 13px ${font}`;
    for (const badge of badges) badge.width = ctx.measureText(badge.label).width + 14;
    const badgeSpace = badges.reduce((sum, badge) => sum + badge.width + 5, 0);
    const itemSpace = trendX - itemX - 16;
    const headingY = top + (row.variant ? 11 : 21);
    const nameWidth = text(ctx, row.label, itemX, headingY, {
      size: 22, width: itemSpace - badgeSpace - 7, color: qualityColors[row.quality] ?? colors.ink, weight: 700,
    });
    let badgeX = itemX + nameWidth + 7;
    for (const badge of badges) {
      box(ctx, badgeX, headingY + 2, badge.width, 21, 5, badge.fill);
      text(ctx, badge.label, badgeX + badge.width / 2, headingY + 4,
        { size: 13, width: badge.width - 6, weight: 600, color: badge.color, align: "center" });
      badgeX += badge.width + 5;
    }
    if (row.variant) text(ctx, row.variant, itemX, top + 38, { size: 15, width: itemSpace, color: colors.muted });
    sparkline(ctx, row.trend, row.trendSummary, trendX, top + 25);
    tradePrice(ctx, row.value, right, top + 5, { size: 23, width: 147, color: colors.blue, align: "right" });
    text(ctx, row.sampleLabel, right, top + 31, { size: 13, width: 145, color: colors.muted, align: "right" });
    text(ctx, row.quoteTime, right, top + 48, { size: 13, width: 145, color: colors.muted, align: "right" });
    drawListDrops(ctx, drops, equipmentIcons, top + auctionRowHeight);
    top += rowHeight;
  });
}

function appearanceOptions(ctx, options, y, height) {
  const colors = marketTheme;
  box(ctx, margin, y, panelWidth, height, 14, colors.warm);
  text(ctx, options.lead, inset, y + 12, { size: 18, width: right - inset, color: colors.gold, weight: 700 });
  text(ctx, options.question, inset, y + 42, { size: 16, width: right - inset, color: colors.muted });
  options.labels.forEach((label, index) =>
    text(ctx, label, inset + 5, y + 66 + index * 25, { size: 17, width: right - inset - 10, color: colors.ink }));
}

async function renderMarketCard(card) {
  const colors = marketTheme;
  const { chart = [], hero, stats = [], comparison = [], attributes = [], listings = [], rows = [], equipment, drops = [] } = card;
  const isAuctionList = card.type === "交易行";
  const isTrade = isAuctionList || card.type === "交易行详情";
  const dropEntries = drops.flatMap((entry) => [
    { entry },
    ...(entry.options ?? []).map((option) => ({ entry: option, source: `可用 ${entry.name} 兑换` })),
  ]);
  const measure = createCanvas(1, 1).getContext("2d");
  const equipmentRows = isAuctionList ? rows.map((row) => listDropRows(measure, row.drops)) : [];
  const listEntries = new Map(equipmentRows.flat(2).map(({ entry }) => [entry.id, entry.icon]));
  const [icon, artwork, rowIcons, dropIcons, equipmentIcons] = await Promise.all([
    itemImage(card.icon),
    appearanceArtwork(card.artwork),
    isAuctionList ? Promise.all(rows.map((row) => itemImage(row.icon))) : [],
    Promise.all(dropEntries.map(({ entry }) => itemImage(entry.icon))),
    Promise.all([...listEntries].map(async ([id, icon]) => [id, await itemImage(icon)])).then((entries) => new Map(entries)),
  ]);
  const profile = wrapLines(measure, card.description ?? "", comparison.length ? 270 : 745, 7);
  const effects = (equipment?.effects ?? []).flatMap((effect) => wrapLines(measure, effect, right - inset - 24, 5));
  const gear = equipment?.stats.length || effects.length
    ? 52 + Math.ceil(equipment.stats.length / 3) * 40 + (effects.length ? 39 + effects.length * 23 : 0) : 0;
  const dropRows = dropEntries.map(({ entry, source }) => {
    const effects = (entry.equipment?.effects ?? []).flatMap((effect) => wrapLines(measure, effect, right - inset - 24, 5));
    const summary = !entry.equipment && !entry.options?.length && entry.description
      ? wrapLines(measure, entry.description.split("\n").find(Boolean) ?? "", right - inset, 2, 16) : [];
    const rowHeight = 61 + Math.ceil((entry.equipment?.stats.length ?? 0) / 3) * 40
      + (effects.length ? 39 + effects.length * 23 : 0) + summary.length * 22;
    return { entry, source, effects, summary, rowHeight };
  });
  const dropPanel = dropRows.length ? 48 + dropRows.reduce((sum, row) => sum + row.rowHeight, 0) : 0;
  const marketEntries = listings.length ? listings : rows;
  const overview = artwork ? Math.max(278, 123 + stats.length * 45) : (hero || stats.length
    ? 18 + (hero ? 99 : 0) + (stats.length ? 77 : 0) + 10 : 0);
  const atlas = comparison.length || profile.length || attributes.length
    ? 60 + Math.max(Math.ceil(comparison.length / 2) * 45, attributes.length * 42 + profile.length * 23) : 0;
  const quotes = isAuctionList
    ? 50 + rows.length * auctionRowHeight + equipmentRows.flat().reduce((sum, row) => sum + listDropHeight(row) + listDropGap, 0)
    : marketEntries.length ? 50 + Math.ceil(marketEntries.length / 4) * 57 : 0;
  const plot = chart.length > 1 ? historyHeight : 0;
  const suggestions = card.appearanceOptions ? 74 + card.appearanceOptions.labels.length * 25 : 0;
  const footer = card.note ? 61 : 39;
  const blocks = [suggestions, overview, gear, dropPanel, atlas, quotes, plot].filter(Boolean);
  const canvas = createCanvas(width, marketHeaderHeight + blocks.reduce((sum, n) => sum + n + marketGap, 0) + footer);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (isAuctionList) auctionHeader(ctx, card);
  else marketHeader(ctx, card, icon);
  let y = marketHeaderHeight;
  if (suggestions) {
    appearanceOptions(ctx, card.appearanceOptions, y, suggestions);
    y += suggestions + marketGap;
  }
  if (overview) {
    quoteOverview(ctx, card, y, overview, artwork, isTrade);
    y += overview + marketGap;
  }
  if (gear) {
    tradeEquipment(ctx, equipment, effects, y, gear);
    y += gear + marketGap;
  }
  if (dropPanel) {
    tradeDropPanel(ctx, dropRows, dropIcons, y, dropPanel);
    y += dropPanel + marketGap;
  }
  if (atlas) {
    tradeAtlas(ctx, card, profile, y, atlas);
    y += atlas + marketGap;
  }
  if (quotes) {
    if (isAuctionList) auctionList(ctx, card, y, rowIcons, equipmentRows, equipmentIcons, quotes);
    else marketRows(ctx, listings.length ? "万宝楼在售样本" : (card.columns?.join(" / ") ?? "价格记录"), marketEntries, y);
    y += quotes + marketGap;
  }
  if (plot) {
    history(ctx, card, y, true);
    y += plot + marketGap;
  }
  if (card.note) {
    text(ctx, card.note, inset, y + 1, { size: 15, width: right - inset, color: colors.muted });
    y += 22;
  }
  line(ctx, inset, y + 2, right, colors.rule);
  text(ctx, card.source, inset, y + 12, { size: 15, width: right - inset - (isTrade ? 208 : 100), color: colors.muted });
  if (isTrade) {
    goldBrick(ctx, right - 174, y + 20, 0.72);
    text(ctx, "= 1 万金", right - 159, y + 12, { size: 15, width: 86, color: colors.muted });
  }
  text(ctx, "糖豆包", right, y + 12, { size: 15, width: 89, color: colors.accent, weight: 600, align: "right" });
  return canvas.encode("png");
}

async function renderHorseBrief(card) {
  const { server, special, ranches, recent, history, updated } = card.brief;
  const wanted = new Set([...special.map((entry) => entry.icon), ...ranches.flatMap((ranch) => ranch.lines.flatMap((entry) => entry.icons))]);
  const images = new Map(await Promise.all([...wanted].map(async (id) => [id, await itemImage(id)])));
  const colors = {
    background: "#edf2ee", header: "#183831", paper: "#ffffff", ink: "#1c332d", muted: "#526961", rule: "#dde7e0",
    jade: ["#226553", "#e7f2eb"], gold: ["#88501f", "#f9eee3"], blue: ["#345f88", "#edf3fa"],
  };
  const gap = 12;
  const half = (panelWidth - gap) / 2;
  const third = (panelWidth - 2 * gap) / 3;
  const ranchHeight = ranches.some((entry) => entry.lines.length === 2) ? 211 : 159;
  const recentHeight = 20 + Math.max(1, recent.length) * 43;
  const historyHeight = 16 + Math.max(1, Math.ceil(history.length / 2)) * 49;
  const firstSection = 235;
  const sectionHeading = 31;
  const sectionGap = 17;
  const footerHeight = 44 + (card.note ? 28 : 0);
  const height = firstSection + 3 * sectionHeading + 2 * sectionGap + ranchHeight + recentHeight + historyHeight + footerHeight;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);

  box(ctx, margin, 16, panelWidth, 80, 16, colors.header);
  text(ctx, "马场简报", margin + 22, 29, { size: 32, width: 210, color: "#f7f7e9", weight: 700 });
  text(ctx, "剑网3 · 国服正式服", margin + 23, 65, { size: 15, width: 280, color: "#bed5c6" });
  box(ctx, width - margin - 164, 36, 142, 39, 10, "#2b5548");
  text(ctx, server, width - margin - 93, 44, { size: 22, width: 120, color: "#f7f7e9", weight: 600, align: "center" });

  special.forEach(({ title, value, detail, icon }, index) => {
    const x = margin + index * (half + gap);
    const [ink, tint] = index === 0 ? colors.gold : colors.jade;
    box(ctx, x, 108, half, 110, 13, tint);
    const image = images.get(icon);
    if (image) {
      box(ctx, x + half - 81, 131, 60, 60, 13, colors.paper);
      ctx.drawImage(image, x + half - 74, 138, 46, 46);
    }
    const available = half - (image ? 111 : 36);
    text(ctx, title, x + 18, 122, { size: 16, width: available, color: ink, weight: 600 });
    text(ctx, value, x + 18, 146, { size: 28, width: available, color: colors.ink, weight: 700 });
    text(ctx, detail, x + 18, 183, { size: 16, width: available, color: colors.muted });
  });

  let y = firstSection;
  const section = (title, detail) => {
    box(ctx, margin, y + 4, 4, 17, 2, colors.jade[0]);
    text(ctx, title, margin + 12, y, { size: 23, width: 300, color: colors.ink, weight: 700 });
    text(ctx, detail, width - margin, y + 5, { size: 15, width: 360, color: colors.muted, align: "right" });
    y += sectionHeading;
  };
  section("三大马场", "近 2 小时上报与之后的预告");
  ranches.forEach(({ name, coordinates, lines, reported }, index) => {
    const x = margin + index * (third + gap);
    box(ctx, x, y, third, ranchHeight, 12, colors.paper);
    box(ctx, x, y, third, 59, [12, 12, 0, 0], colors.jade[1]);
    text(ctx, name, x + 13, y + 8, { size: 22, width: third - 26, color: colors.ink, weight: 700 });
    text(ctx, coordinates, x + 13, y + 35, { size: 15, width: third - 26, color: colors.muted });
    if (!lines.length) {
      text(ctx, "暂无可展示场次", x + 13, y + 77, { size: 17, width: third - 26, color: colors.muted });
      if (reported) text(ctx, "上次上报 " + reported, x + 13, y + 106, { size: 14, width: third - 26, color: colors.muted });
    }
    lines.forEach(({ title, when, state, tone, icons: entryIcons }, row) => {
      const top = y + 68 + row * 67;
      const [ink, tint] = colors[tone];
      box(ctx, x + 7, top, third - 14, 62, 8, tint);
      const pictures = entryIcons.map((id) => images.get(id)).filter(Boolean).slice(0, 3);
      pictures.forEach((image, i) => ctx.drawImage(image, x + 14 + i * 21, top + 8, 19, 19));
      const iconWidth = pictures.length ? pictures.length * 21 + 4 : 0;
      text(ctx, title, x + 14 + iconWidth, top + 7, { size: 18, width: third - 28 - iconWidth, color: colors.ink, weight: 600 });
      text(ctx, when, x + 14, top + 35, { size: 15, width: third - 114, color: colors.muted });
      text(ctx, state, x + third - 14, top + 35, { size: 15, width: 76, color: ink, weight: 600, align: "right" });
    });
  });

  y += ranchHeight + sectionGap;
  section("实时播报", "最近 2 小时 · 最多 6 条");
  box(ctx, margin, y, panelWidth, recentHeight, 12, colors.paper);
  if (!recent.length) text(ctx, "近 2 小时暂无播报", margin + 16, y + 20, { size: 17, width: 300, color: colors.muted });
  recent.forEach(({ time, label, title, tone, detail }, index) => {
    const top = y + 10 + index * 43;
    const [ink, tint] = colors[tone];
    if (index) line(ctx, margin + 17, top, width - margin - 17, colors.rule);
    text(ctx, beijingClock.format(time * 1000), margin + 17, top + 11, { size: 18, width: 58, color: ink, weight: 600 });
    text(ctx, title, margin + 89, top + 10, { size: 19, width: detail ? 435 : 590, color: colors.ink, weight: 600 });
    if (detail) text(ctx, detail, width - margin - 111, top + 12, { size: 15, width: 162, color: colors.muted, align: "right" });
    box(ctx, width - margin - 98, top + 7, 82, 28, 8, tint);
    text(ctx, label, width - margin - 57, top + 10, { size: 15, width: 76, color: ink, weight: 600, align: "center" });
  });

  y += recentHeight + sectionGap;
  section("更早记录", "2 小时前 · 最多 8 条");
  box(ctx, margin, y, panelWidth, historyHeight, 12, colors.paper);
  if (!history.length) text(ctx, "暂无更早记录", margin + 16, y + 19, { size: 17, width: 300, color: colors.muted });
  history.forEach(({ time, label, title, tone }, index) => {
    const x = margin + 11 + (index % 2) * (half + gap);
    const top = y + 8 + Math.floor(index / 2) * 49;
    const stamp = shortDate.format(time * 1000) + " " + beijingClock.format(time * 1000);
    if (index >= 2) line(ctx, x, top, x + half - 22, colors.rule);
    text(ctx, stamp, x, top + 6, { size: 14, width: 180, color: colors.muted });
    text(ctx, label, x + half - 22, top + 6, { size: 14, width: 100, color: colors[tone][0], align: "right" });
    text(ctx, title, x, top + 23, { size: 16, width: half - 24, color: colors.ink });
  });

  y += historyHeight + 13;
  if (card.note) {
    text(ctx, card.note, margin, y, { size: 15, width: panelWidth, color: colors.muted });
    y += 28;
  }
  text(ctx, "剑网3魔盒 · 简报生成 " + updated + "（北京时间）", margin, y, { size: 14, width: panelWidth - 100, color: colors.muted });
  text(ctx, "糖豆包", width - margin, y, { size: 16, width: 90, color: colors.jade[0], weight: 700, align: "right" });
  return canvas.encode("png");
}

function renderFunctionMenu({ guide, groups }) {
  const colors = marketTheme;
  const measure = createCanvas(1, 1).getContext("2d");
  const gap = 12;
  const commandX = inset + 197;
  const commandWidth = right - commandX;
  const commandSize = 18;
  const chipPadding = 10;
  const tipX = inset + 104;
  const tips = guide.map(([label, detail]) => {
    const lines = wrapLines(measure, detail, right - tipX, Infinity, 18);
    return { label, lines, height: 13 + lines.length * 23 };
  });
  const tipHeight = 20 + tips.reduce((sum, tip) => sum + tip.height, 0);
  const sectionHeader = 46;
  const panels = groups.map(({ title, items }) => {
    const rows = items.map(([label, examples, hint]) => {
      const tags = [];
      let x = 0;
      let y = 0;
      let rowHeight = 0;
      for (const example of examples) {
        const lines = wrapLines(measure, example, commandWidth - 2 * chipPadding, Infinity, commandSize, 600);
        const w = Math.ceil(Math.max(...lines.map((line) => measure.measureText(line).width))) + 2 * chipPadding;
        if (x && x + w > commandWidth) {
          x = 0;
          y += rowHeight + 6;
          rowHeight = 0;
        }
        const h = 10 + lines.length * 22;
        tags.push({ x, y, w, h, lines });
        x += w + 8;
        rowHeight = Math.max(rowHeight, h);
      }
      const tagHeight = y + rowHeight;
      const notes = hint ? wrapLines(measure, hint, commandWidth, Infinity, 16) : [];
      const labelLines = wrapLines(measure, label, commandX - inset - 16, Infinity, 19, 600);
      const height = 20 + Math.max(labelLines.length * 24, tagHeight + (notes.length ? 5 + notes.length * 21 : 0));
      return { labelLines, tags, notes, tagHeight, height };
    });
    return { title, rows, height: sectionHeader + rows.reduce((sum, row) => sum + row.height, 0) + 4 };
  });
  const tipsTop = 93;
  const height = tipsTop + tipHeight + gap + panels.reduce((total, panel) => total + panel.height + gap, 0) + 6;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);

  box(ctx, margin, 16, panelWidth, 65, 15, "#193a40");
  text(ctx, "糖豆包 · 功能列表", inset, 27, { size: 32, width: 475, color: "#f5fbfa", weight: 700 });
  text(ctx, "剑网3 · 国服", right, 37,
    { size: 18, width: 192, color: "#cee7e4", align: "right" });

  box(ctx, margin, tipsTop, panelWidth, tipHeight, 12, colors.paper);
  let top = tipsTop + 13;
  for (const { label, lines, height } of tips) {
    text(ctx, label, inset, top, { size: 19, width: tipX - inset - 12, color: colors.accent, weight: 700 });
    lines.forEach((value, index) => text(ctx, value, tipX, top + index * 23,
      { size: 18, width: right - tipX, color: colors.ink }));
    top += height;
  }

  let y = tipsTop + tipHeight + gap;
  for (const { title, rows, height: panelHeight } of panels) {
    box(ctx, margin, y, panelWidth, panelHeight, 12, colors.paper);
    box(ctx, inset, y + 12, 4, 22, 2, colors.accent);
    text(ctx, title, inset + 14, y + 8, { size: 24, width: right - inset - 14, color: colors.ink, weight: 700 });
    top = y + sectionHeader;
    for (const { labelLines, tags, notes, tagHeight, height } of rows) {
      line(ctx, inset, top, right, colors.rule);
      labelLines.forEach((value, index) => text(ctx, value, inset, top + 12 + index * 24,
        { size: 19, width: commandX - inset - 16, color: colors.ink, weight: 600 }));
      for (const tag of tags) {
        box(ctx, commandX + tag.x, top + 9 + tag.y, tag.w, tag.h, 7, "#eaf2fb");
        tag.lines.forEach((value, index) => text(ctx, value, commandX + tag.x + chipPadding, top + 13 + tag.y + index * 22,
          { size: commandSize, width: tag.w - 2 * chipPadding, color: colors.blue, weight: 600 }));
      }
      notes.forEach((value, index) => text(ctx, value, commandX, top + 14 + tagHeight + index * 21,
        { size: 16, width: commandWidth, color: colors.muted }));
      top += height;
    }
    y += panelHeight + gap;
  }

  return canvas.encode("png");
}

function renderAnnouncement({ title, subtitle, stats, announcementBody: body, note, source }) {
  const colors = marketTheme;
  const measure = createCanvas(1, 1).getContext("2d");
  const textWidth = right - inset;
  const titleLines = wrapLines(measure, title, textWidth, Infinity, 31, 700);
  const headerHeight = 64 + titleLines.length * 36;
  const lineHeight = 32;
  const paragraphs = body.map((value, index) => {
    const heading = /^(?:◎|[【〖].{1,20}[】〗]$)/u.test(value);
    const subheading = !heading && /^\d{1,2}[.．、].{1,34}$/u.test(value);
    const size = heading ? 23 : 22;
    const weight = heading || subheading ? 700 : 400;
    const color = heading ? colors.accent : colors.ink;
    const lines = wrapLines(measure, value, textWidth, Infinity, size, weight);
    return { lines, size, weight, color, gap: index ? (heading ? 13 : 6) : 0 };
  });
  const summaryTop = 24 + headerHeight;
  const paperTop = summaryTop + (stats.length ? 71 : 0);
  const paperHeight = paragraphs.length ? 32 + paragraphs.reduce((height, { lines, gap }) => height + gap + lines.length * lineHeight, 0) : 0;
  const foot = paperTop + paperHeight + 13;
  const canvas = createCanvas(width, foot + (note ? 62 : 38));
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  box(ctx, margin, 14, panelWidth, headerHeight, 13, "#193a40");
  text(ctx, "剑网3 · 国服公告", inset, 25, { size: 16, width: textWidth, color: "#cde8e4", weight: 600 });
  titleLines.forEach((value, index) => text(ctx, value, inset, 44 + index * 36,
    { size: 31, width: textWidth, color: "#f5fbfa", weight: 700 }));
  text(ctx, subtitle, inset, 47 + titleLines.length * 36, { size: 16, width: textWidth, color: "#cde8e4" });

  const gap = 8;
  const tileWidth = (panelWidth + gap) / Math.max(1, stats.length) - gap;
  stats.forEach(({ label, value }, index) => {
    const x = margin + index * (tileWidth + gap);
    box(ctx, x, summaryTop, tileWidth, 61, 10, colors.paper);
    text(ctx, label, x + 14, summaryTop + 8, { size: 15, width: tileWidth - 28, color: colors.muted });
    text(ctx, value, x + 14, summaryTop + 28, { size: 21, width: tileWidth - 28, color: colors.ink, weight: 700 });
  });

  if (paperHeight) {
    box(ctx, margin, paperTop, panelWidth, paperHeight, 12, colors.paper);
    let top = paperTop + 16;
    for (const { lines, size, weight, color, gap } of paragraphs) {
      top += gap;
      for (const value of lines) {
        text(ctx, value, inset, top, { size, width: textWidth, color, weight });
        top += lineHeight;
      }
    }
  }
  if (note) text(ctx, note, inset, foot, { size: 16, width: panelWidth - 50, color: colors.muted });
  text(ctx, source, inset, foot + (note ? 25 : 0), { size: 16, width: panelWidth - 50, color: colors.muted });
  return canvas.encode("png");
}

function minefieldGlyph(ctx, kind, x, y) {
  if (kind === "flag") {
    ctx.fillStyle = "#7f4c23";
    ctx.fillRect(x - 9, y - 13, 3, 27);
    box(ctx, x - 13, y + 12, 19, 3, 1, "#7f4c23");
    ctx.beginPath();
    ctx.moveTo(x - 6, y - 13);
    ctx.lineTo(x + 13, y - 7);
    ctx.lineTo(x - 6, y + 1);
    ctx.closePath();
    ctx.fillStyle = "#b46828";
    ctx.fill();
  } else if (kind === "wrong") {
    text(ctx, "×", x, y - 16, { size: 28, width: 46, align: "center", color: "#9d403c", weight: 700 });
  } else {
    const color = kind === "hit" ? "#ffffff" : "#56362f";
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let direction = 0; direction < 8; direction++) {
      const angle = direction * Math.PI / 4;
      ctx.moveTo(x + 8 * Math.cos(angle), y + 8 * Math.sin(angle));
      ctx.lineTo(x + 13 * Math.cos(angle), y + 13 * Math.sin(angle));
    }
    ctx.stroke();
  }
}

function renderMinefield({ difficulty, columns, grid, result, progress, flagged, caption, instructions, lost, victory }) {
  const imageWidth = 650;
  const gap = columns.length > 10 ? 5 : 6;
  const cellSize = Math.floor((478 - (columns.length - 1) * gap) / columns.length);
  const fieldWidth = columns.length * (cellSize + gap) - gap;
  const fieldLeft = Math.round((imageWidth - fieldWidth) / 2) + 10;
  const fieldTop = 186;
  const actionsTop = fieldTop + fieldWidth + 35;
  const canvas = createCanvas(imageWidth, actionsTop + 99);
  const ctx = canvas.getContext("2d");
  const ink = "#153a31";
  const muted = "#526d62";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#e8f0ea";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  box(ctx, 18, 16, imageWidth - 36, 110, 17, "#17453a");
  text(ctx, "扫雷", 40, 30, { size: 37, width: 250, color: "#f4fcf7", weight: 700 });
  box(ctx, 133, 42, 65, 26, 7, "#326454");
  text(ctx, difficulty, 165, 45, { size: 16, width: 58, color: "#ecf8f0", weight: 600, align: "center" });
  text(ctx, caption, 42, 87, { size: 19, width: imageWidth - 84, color: "#d4eee1" });
  const statusFill = lost ? "#f9e2df" : victory ? "#f8edca" : "#d3ece1";
  const statusColor = lost ? "#8e3e39" : victory ? "#744a18" : "#195544";
  box(ctx, imageWidth - 176, 34, 134, 38, 12, statusFill);
  text(ctx, result, imageWidth - 109, 42, { size: 21, width: 124, align: "center", color: statusColor, weight: 700 });
  text(ctx, progress, imageWidth - 190, 35, { size: 18, width: 238, align: "right", color: "#e5f6ed", weight: 600 });
  text(ctx, flagged, imageWidth - 190, 60, { size: 16, width: 238, align: "right", color: "#d4eee1" });

  box(ctx, 18, 138, imageWidth - 36, actionsTop - 149, 17, "#fbfdf9");
  [...columns].forEach((label, col) => {
    const x = fieldLeft + col * (cellSize + gap) + cellSize / 2;
    text(ctx, label, x, fieldTop - 31, { size: 19, width: cellSize, align: "center", color: muted, weight: 700 });
  });
  const numberColors = ["", "#235e9e", "#216e57", "#a05428", "#75519d", "#a53d52", "#087784", "#6e471c", "#394955"];
  const fills = { open: "#f0f3ee", flag: "#f5e7ca", wrong: "#f9e2df", mine: "#e9d9d4", hit: "#ad4842" };
  const numberSize = Math.round(cellSize * 0.48);
  grid.forEach((row, r) => {
    const y = fieldTop + r * (cellSize + gap);
    text(ctx, r + 1, fieldLeft - 23, y + (cellSize - 19) / 2, { size: 19, width: 33, align: "center", color: muted, weight: 700 });
    row.forEach(({ kind, count }, c) => {
      const x = fieldLeft + c * (cellSize + gap);
      const centerX = x + cellSize / 2;
      const covered = kind === "covered";
      const fill = covered ? ((r + c) % 2 ? "#3b8470" : "#327762") : fills[kind];
      box(ctx, x, y, cellSize, cellSize, 9, fill);
      if (covered) line(ctx, x + 10, y + cellSize - 10, x + cellSize - 10, "#79ad97");
      else if (kind !== "open") minefieldGlyph(ctx, kind, centerX, y + cellSize / 2);
      else if (count) text(ctx, count, centerX, y + (cellSize - numberSize) / 2,
        { size: numberSize, width: cellSize - 8, align: "center", color: numberColors[count], weight: 700 });
    });
  });

  box(ctx, 18, actionsTop, imageWidth - 36, 80, 14, "#fbfdf9");
  text(ctx, instructions[0], 40, actionsTop + 13, { size: 18, width: 210, color: ink, weight: 600 });
  text(ctx, instructions[1], 231, actionsTop + 13, { size: 18, width: 365, color: ink, weight: 600 });
  text(ctx, instructions[2], 40, actionsTop + 45, { size: 17, width: 385, color: muted });
  text(ctx, instructions[3], 411, actionsTop + 45, { size: 17, width: 207, color: muted });
  return canvas.encode("png");
}

function renderAccountMarket(card) {
  const colors = marketTheme;
  const measure = createCanvas(1, 1).getContext("2d");
  const widthInside = right - inset;
  const filterLines = wrapLines(measure, card.filters.join(" · ") || "国服角色", widthInside, 3, 18);
  const headerHeight = 83 + filterLines.length * 24;
  const sections = card.rows.map((row) => {
    const info = wrapLines(measure, row.info, widthInside, 2, 18);
    const lookLines = [
      row.found.length && { label: "符合筛选", names: row.found },
      row.highlights.length && { label: row.found.length ? "其他外观" : "收录外观", names: row.highlights },
      !row.highlights.length && row.collection && { label: "外观收集", names: [row.collection] },
    ].filter(Boolean).flatMap(({ label, names }) => wrapLines(measure, `${label}  ${names.join("、")}`, widthInside, 3, 17)
      .map((text) => ({ text, matched: label === "符合筛选" })));
    return { row, info, lookLines, height: 84 + (info.length + lookLines.length) * 25 };
  });
  const height = headerHeight + sections.reduce((sum, section) => sum + section.height + marketGap, 0) + 40;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  box(ctx, margin, 14, panelWidth, headerHeight - 26, 14, colors.paper);
  box(ctx, margin + 3, 33, 5, 38, 3, colors.accent);
  text(ctx, card.type, inset, 25, { size: 31, width: widthInside, color: colors.ink, weight: 700 });
  filterLines.forEach((value, index) => text(ctx, value, inset, 62 + index * 24, { size: 18, width: widthInside, color: colors.muted }));
  let y = headerHeight;
  for (const { row, info, lookLines, height } of sections) {
    box(ctx, margin, y, panelWidth, height, 14, colors.paper);
    text(ctx, row.label, inset, y + 14, { size: 25, width: widthInside - 190, color: colors.ink, weight: 700 });
    marketPrice(ctx, row.value, right, y + 11, 28, 190, false, colors.gold);
    let top = y + 52;
    for (const value of info) {
      text(ctx, value, inset, top, { size: 18, width: widthInside, color: colors.ink });
      top += 25;
    }
    for (const { text: value, matched } of lookLines) {
      text(ctx, value, inset, top, { size: 17, width: widthInside, color: matched ? colors.accent : colors.muted });
      top += 25;
    }
    line(ctx, inset, top, right, colors.rule);
    text(ctx, row.detail, inset, top + 6, { size: 15, width: widthInside, color: colors.muted });
    y += height + marketGap;
  }
  text(ctx, card.source, inset, y + 4, { size: 15, width: widthInside, color: colors.muted });
  return canvas.encode("png");
}

async function renderConsumables(card) {
  const colors = marketTheme;
  const allRows = card.groups.flatMap(({ columns }) => columns.flat());
  const icons = new Map(await Promise.all([...new Set(allRows.map(({ icon }) => icon).filter(Boolean))]
    .map(async (icon) => [icon, await itemImage(icon)])));
  const measure = createCanvas(1, 1).getContext("2d");
  const columnGap = 24;
  const columnWidth = (right - inset - (card.columns.length - 1) * columnGap) / card.columns.length;
  const layouts = card.groups.map(({ title, columns }) => {
    const entries = columns.map((rows) => rows.map((row) => {
      const lines = wrapLines(measure, row.effect, columnWidth - 40, 2, 16);
      return { row, lines, height: 31 + 19 * lines.length };
    }));
    const height = 42 + Math.max(...entries.map((rows) => rows.reduce((sum, row) => sum + row.height, 0))) + 4;
    return { title, entries, height };
  });
  const height = marketHeaderHeight + 45 + layouts.reduce((sum, group) => sum + group.height + marketGap, 0) + 37;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  marketHeader(ctx, card);
  card.columns.forEach((label, index) => text(ctx, label, inset + index * (columnWidth + columnGap),
    marketHeaderHeight + 9, { size: 21, width: columnWidth, weight: 700, color: colors.accent }));
  let y = marketHeaderHeight + 45;
  for (const { title, entries, height } of layouts) {
    box(ctx, margin, y, panelWidth, height, 12, colors.paper);
    sectionTitle(ctx, title, inset, y + 10, right - inset);
    entries.forEach((rows, index) => {
      const x = inset + index * (columnWidth + columnGap);
      let top = y + 39;
      for (const { row, lines, height } of rows) {
        line(ctx, x, top, x + columnWidth, colors.rule);
        itemFrame(ctx, icons.get(row.icon), x, top + 9, 28, row.quality);
        text(ctx, row.label, x + 38, top + 6, { size: 18, width: columnWidth - 38,
          color: qualityColors[row.quality] ?? colors.ink, weight: 600 });
        lines.forEach((lineText, rowIndex) => text(ctx, lineText, x + 38, top + 27 + rowIndex * 19,
          { size: 16, width: columnWidth - 38, color: colors.blue }));
        top += height;
      }
    });
    y += height + marketGap;
  }
  text(ctx, card.source, inset, y + 6, { size: 15, width: right - inset - 100, color: colors.muted });
  text(ctx, "糖豆包", right, y + 6, { size: 15, width: 90, color: colors.accent, align: "right" });
  return canvas.encode("png");
}

async function renderCraftMarket(card) {
  const colors = marketTheme;
  const { sections, hero, stats = [], note, source } = card;
  const rows = sections.flatMap((section) => section.rows);
  const icons = new Map(await Promise.all([...new Set([card.icon, ...rows.map((row) => row.icon)])]
    .filter(Boolean).map(async (icon) => [icon, await itemImage(icon)])));
  const measure = createCanvas(1, 1).getContext("2d");
  const priceWidth = 202;
  const rowTextWidth = right - inset - 66;
  const layout = sections.map(({ title, rows }) => {
    const display = rows.map((row) => ({ row, details: wrapLines(measure, row.detail, rowTextWidth, 2, 16) }));
    return { title, display, height: 49 + display.reduce((sum, { details }) => sum + 53 + details.length * 19, 0) };
  });
  const overview = hero || stats.length ? 28 + (hero ? 99 : 0) + (stats.length ? 77 : 0) : 0;
  const height = marketHeaderHeight + (overview ? overview + marketGap : 0)
    + layout.reduce((sum, section) => sum + section.height + marketGap, 0) + (note ? 24 : 0) + 39;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  marketHeader(ctx, card, icons.get(card.icon));
  let y = marketHeaderHeight;
  if (overview) {
    quoteOverview(ctx, card, y, overview, undefined, true);
    y += overview + marketGap;
  }
  for (const { title, display, height } of layout) {
    box(ctx, margin, y, panelWidth, height, 14, colors.paper);
    sectionTitle(ctx, title, inset, y + 12, right - inset);
    let top = y + 43;
    for (const { row, details } of display) {
      line(ctx, inset, top, right, colors.rule);
      if (row.number) text(ctx, row.number, inset, top + 24, { size: 16, width: 20, color: colors.muted });
      const iconX = inset + (row.number ? 28 : 0);
      const icon = icons.get(row.icon);
      if (icon) itemFrame(ctx, icon, iconX, top + 12, 34, row.quality);
      const x = iconX + (icon ? 45 : 0);
      text(ctx, row.label, x, top + 9, { size: 21, width: right - priceWidth - x - 8, color: qualityColors[row.quality] ?? colors.ink, weight: 700 });
      tradePrice(ctx, row.value, right, top + 9, { size: 21, width: priceWidth, color: colors.blue, align: "right" });
      details.forEach((value, i) => text(ctx, value, x, top + 37 + i * 19, { size: 16, width: right - x, color: colors.muted }));
      top += 53 + details.length * 19;
    }
    y += height + marketGap;
  }
  if (note) {
    text(ctx, note, inset, y, { size: 16, width: right - inset, color: colors.muted });
    y += 24;
  }
  line(ctx, inset, y, right, colors.rule);
  text(ctx, source, inset, y + 9, { size: 15, width: right - inset - 100, color: colors.muted });
  text(ctx, "糖豆包", right, y + 9, { size: 15, width: 90, color: colors.accent, weight: 600, align: "right" });
  return canvas.encode("png");
}

export async function renderCard(card) {
  if (card.announcementBody) return renderAnnouncement(card);
  if (card.type === "功能列表") return renderFunctionMenu(card);
  if (card.type === "扫雷") return renderMinefield(card);
  if (["万宝楼在售", "万宝楼寄售详情"].includes(card.type)) return renderAccountMarket(card);
  if (card.type === "小药") return renderConsumables(card);
  if (card.sections && ["成本", "成本排行", "交易行附魔"].includes(card.type)) return renderCraftMarket(card);
  if (card.type === "抓马" && card.brief) return renderHorseBrief(card);
  if (["交易行", "交易行详情", "外观价格", "外观走势"].includes(card.type)) return renderMarketCard(card);
  const { hero, stats = [], rows = [], note, source, description, comparison: servers = [], chart = [], attributes = [], roster = [] } = card;
  const [icon, rowIcons, rosterIcons] = await Promise.all([
    itemImage(card.icon),
    Promise.all(rows.map((row) => itemImage(row.icon))),
    Promise.all(roster.map((slot) => itemImage(slot.icon))),
  ]);
  const headerHeight = card.subtitle ? 167 : 135;
  const height = headerHeight + (hero ? 113 : 0) + (stats.length ? 87 : 0)
    + (description ? 65 : 0) + (rows.length ? 58 + rows.length * 70 : 0)
    + gridHeight(servers) + gridHeight(attributes) + rosterHeight(roster)
    + (chart.length > 1 ? historyHeight : 0) + (note ? 37 : 0) + 57;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);
  header(ctx, card, icon, headerHeight);

  let y = headerHeight;
  if (hero) {
    box(ctx, margin, y, panelWidth, 100, 10, "#f8ecd1");
    box(ctx, margin, y, 5, 100, [3, 0, 0, 3], theme.rim);
    text(ctx, hero.label, inset, y + 17, { size: 22, width: 300, color: theme.gold, weight: 600 });
    if (hero.detail) text(ctx, hero.detail, inset, y + 52, { size: 19, width: 350, color: theme.muted });
    marketPrice(ctx, hero.value, right, y + 18, 47, 400, hero.currency === "gold");
    y += 113;
  }
  if (stats.length) {
    const tileWidth = (panelWidth - (stats.length - 1) * 10) / stats.length;
    stats.forEach(({ label, value }, index) => {
      const x = margin + index * (tileWidth + 10);
      box(ctx, x, y, tileWidth, 75, 8, theme.paper);
      text(ctx, label, x + 18, y + 10, { size: 19, width: tileWidth - 36, color: theme.muted });
      text(ctx, value, x + 18, y + 33, { size: 26, width: tileWidth - 36, weight: 700 });
    });
    y += 87;
  }
  if (description) {
    box(ctx, margin, y, panelWidth, 53, 8, theme.alternate);
    text(ctx, description, inset, y + 14, { size: 20, width: panelWidth - 50, color: theme.muted });
    y += 65;
  }
  if (roster.length) {
    teamRoster(ctx, roster, y, rosterIcons);
    y += rosterHeight(roster);
  }
  if (attributes.length) {
    grid(ctx, attributes, y, "角色面板");
    y += gridHeight(attributes);
  }
  if (rows.length) {
    listing(ctx, card, y, rowIcons);
    y += 58 + rows.length * 70;
  }
  if (chart.length > 1) {
    history(ctx, card, y);
    y += historyHeight;
  }
  if (servers.length) {
    grid(ctx, servers, y, `跨服比价 · ${servers.length} 服`, true);
    y += gridHeight(servers);
  }
  if (note) {
    text(ctx, note, inset, y + 6, { size: 18, width: panelWidth - 50, color: theme.muted });
    y += 37;
  }
  line(ctx, inset, y, right, "#b7a98f");
  text(ctx, source, inset, y + 14, { size: 18, width: panelWidth - 50, color: theme.muted });
  return canvas.encode("png");
}
