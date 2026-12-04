import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const statePath = fileURLToPath(new URL("./.runtime/state.json", import.meta.url));
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" });
export const calendarDay = (time = Date.now()) => date.format(time);

export function openState(path = statePath) {
  let data = { chats: {}, history: {}, tradeQueries: {} };
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return {
    read: () => data,
    update(change) {
      const next = structuredClone(data);
      change(next);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const pending = `${path}.tmp`;
      writeFileSync(pending, JSON.stringify(next), { mode: 0o600 });
      renameSync(pending, path);
      data = next;
    },
  };
}

export const chatKey = ({ scope, targetId }) => `${scope}:${targetId}`;
export const memberKey = (context) => `member:${context.userId}`;
export const aliasKey = (input) => `alias:${input.normalize("NFKC").toLowerCase()}`;
export const mayManage = (context) => context.scope === "c2c" || ["owner", "admin"].includes(context.memberRole);

export function chatState(context) {
  return context?.store.read().chats[chatKey(context)] ?? {};
}

export function changeChat(context, update) {
  context.store.update((state) => update(state.chats[chatKey(context)] ??= {}));
}
