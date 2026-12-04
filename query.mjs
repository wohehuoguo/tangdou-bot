import { parseCommand, replyFor } from "./commands.mjs";

const query = parseCommand(process.argv.slice(2).join(" "));
if (!query) {
  console.error("示例：npm run query -- 交易行 梦江南 五行石");
  process.exitCode = 2;
} else {
  console.log((await replyFor(query)).text);
}
