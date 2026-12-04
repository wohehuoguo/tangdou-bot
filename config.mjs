import { readFileSync } from "node:fs";

export const pushBindingHelp = [
  "【推栏绑定与在线查询】",
  "1. 打开官方「推栏」App，登录西山居通行证，在「我的」里绑定剑网3账号并确认角色。",
  "2. 在糖豆包发「绑定角色 梦江南 角色名」，就能保存常查的角色。",
  "3. 真实在线查询需要维护者配置 JX3API LV.1 Token 和已授权的推栏 Ticket。糖豆包目前还没有推栏扫码授权入口。",
  "4. 已持有凭据的维护者，可在开发机运行 bash ~/.local/share/tangdou-jx3/configure.sh --jx3，按提示填入。请把凭据留在终端。",
].join("\n");

export function roleProviderHint(command, problem, { level = 2, ticket = false } = {}) {
  const headline = problem ? `${command}暂不可用，${problem}。`
    : `${command}暂未开通，维护者需配置 JX3API LV.${level} Token。`;
  return [headline,
    ticket ? "发「绑定推栏」查看账号绑定和凭据配置步骤。"
      : `维护者请在 JX3API 官网核对 LV.${level} 及以上的令牌，并在开发机配置。`,
    command === "团队招募" ? "可发「团列表」查看糖豆包在本群创建的团。" : "",
  ].filter(Boolean).join("\n");
}

export function credential(name) {
  const fromEnvironment = process.env[name]?.trim();
  if (fromEnvironment) return fromEnvironment;

  try {
    return readFileSync(new URL(`./.runtime/${name}`, import.meta.url), "utf8").trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "";
  }
}
