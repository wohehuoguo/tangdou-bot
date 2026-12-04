# 糖豆包

糖豆包是面向《剑网3》国服的 QQ 机器人。支持交易行和外观物价查询、开服状态、马场简报、万宝楼筛号、群内开团和订阅提醒。

## 在 QQ 使用

群里发 `@糖豆包 功能列表`，私聊发 `功能列表`。菜单会列出可用功能和指令示例。

## 本地运行

需要 Node.js 20 或以上版本，以及自己在 QQ 开放平台创建的机器人的 AppID 和 AppSecret。在 Bash 或 Zsh 中运行下面的命令，把 `你的AppID` 换成自己的 AppID。输入 AppSecret 时终端不会显示内容。

```bash
npm ci
export QQBOT_APP_ID=你的AppID
printf 'AppSecret: '
read -rs QQBOT_APP_SECRET
printf '\n'
export QQBOT_APP_SECRET
npm start
unset QQBOT_APP_SECRET
```

启动后看到「糖豆包已连接 QQ WebSocket 网关。」即可用 QQ 测试。Linux 如果缺少中文字体，可将 `NotoSansCJKsc-Regular.otf` 放到 `.runtime/fonts/`。

`.runtime/` 存放本机凭据和机器人运行数据，由 Git 忽略。

开放平台配置、群聊与私聊验收、故障排查见 [QQ 机器人接入指南](docs/qq-bot-integration.md)。代码入口和 AI 协作约定见 [AGENTS.md](AGENTS.md)。

## 测试

```bash
npm test
```
