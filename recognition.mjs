import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { imageSize } from "image-size";
import { createWorker, OEM, PSM } from "tesseract.js";
import { matchAppearanceText, publicAppearance } from "./game.mjs";
import { addAppearanceTrend } from "./features.mjs";

const require = createRequire(import.meta.url);
const langPath = join(dirname(require.resolve("@tesseract.js-data/chi_sim/package.json")), "4.0.0_best_int");
const formats = new Set(["image/jpeg", "image/png", "image/webp"]);
const cdn = new Set(["multimedia.nt.qq.com.cn", "guild-1251316161.cos.ap-guangzhou.myqcloud.com", "gchat.qpic.cn", "c2cpicdw.qpic.cn"]);
const byteLimit = 5 * 1024 * 1024;
let busy = false;

async function readScreenshot(attachment) {
  const url = new URL(attachment.url.startsWith("//") ? `https:${attachment.url}` : attachment.url);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !cdn.has(url.hostname)) {
    throw new Error("unexpected attachment host");
  }
  if (Number(attachment.size) > byteLimit) throw new Error("attachment too large");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > byteLimit) {
    throw new Error("attachment download failed");
  }
  const reader = response.body.getReader();
  const blocks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > byteLimit) throw new Error("attachment too large");
      blocks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(blocks, size);
}

export async function readScreenshotText(buffer) {
  const { width, height, type } = imageSize(buffer);
  if (!["jpg", "png", "webp"].includes(type) || width * height > 8_000_000 || width > 4096 || height > 4096) {
    throw new Error("invalid screenshot dimensions");
  }
  const worker = await createWorker("chi_sim", OEM.LSTM_ONLY, { langPath, cacheMethod: "none", errorHandler: () => {} });
  let timer;
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "144" });
    const read = worker.recognize(buffer);
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("OCR timed out")), 8_000);
    });
    const result = await Promise.race([read, timeout]);
    return result.data.text;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export async function recognizeAppearance(_command, _args, context) {
  const image = context?.attachments?.find(({ content_type: type, url }) => typeof url === "string" && formats.has(type?.split(";")[0]));
  if (!image) return "请在同一条消息里发「外观识别」和截图。截图要能看清外观名字。";
  if (busy) return "有一张截图正在识别，请稍后再试。";
  busy = true;
  try {
    const text = await readScreenshotText(await readScreenshot(image));
    const { names, approximate } = await matchAppearanceText(text);
    if (!names.length) return "截图里没识别出已收录的外观名。可裁到名称位置，再发清晰截图。";
    if (names.length > 1) return ["识别到多个候选，可发「外观 全名」查询。", ...names].join("\n");
    const result = await addAppearanceTrend(context, await publicAppearance(names[0]));
    if (!approximate || typeof result === "string") return result;
    const note = "截图文字近似匹配，请核对外观名称。";
    return { ...result, text: `${result.text}\n${note}`, card: { ...result.card, note } };
  } catch {
    return "截图暂无法读取。请发送带有外观名称、5 MB 以内的 JPG、PNG 或 WebP 图片。";
  } finally {
    busy = false;
  }
}
