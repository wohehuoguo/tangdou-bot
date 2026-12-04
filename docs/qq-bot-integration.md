# QQ 机器人接入指南

适用于把糖豆包接到一个 QQ 官方机器人。先确认开放平台允许使用目标群或私聊，再启动本项目，最后用 QQ 发指令确认收到回复。下面以「糖豆包」为机器人名称，测试时请 @ 实际接入的机器人。

## 1. 在开放平台准备机器人

1. 登录 QQ 开放平台，创建或打开要接入的机器人，在开发设置里找到 `AppID` 和 `AppSecret`。已有机器人还在运行时，重置 AppSecret 前先安排切换，新密钥会影响使用旧凭据的实例。[QQ 启动接入文档](https://bot.q.qq.com/wiki/develop/api-v2/)
2. 在控制台查看该机器人可用的群聊和消息列表单聊能力。测试时用已授权的测试群或测试账号，并从机器人资料卡或群机器人列表添加。某个群无法添加时，核对机器人的使用范围、目标群的权限以及测试群配置。[QQ 平台接入说明](https://github.com/tencent-connect/bot-docs/blob/main/docs/README.md#7-开发场景选择)
3. 本项目使用 WebSocket 接收事件，进程需要能访问 QQ 平台 HTTPS API 和网关。运行这套代码无需搭建公网 HTTP 回调。若平台对该机器人启用了 IP 白名单，按控制台要求登记部署机器的实际出口 IP。[SDK 连接方式](https://github.com/tencent-connect/qqbot-nodejs/blob/main/README.zh-CN.md) · [QQ 平台 IP 白名单](https://github.com/tencent-connect/bot-docs/blob/main/docs/README.md#85-ip白名单配置)

## 2. 安装并启动

在仓库根目录用 Bash 或 Zsh 执行。使用 Node.js 20 或以上版本，替换示例 AppID，AppSecret 在终端提示出现后输入。

```bash
npm ci
npm test
npm run query -- 功能列表

export QQBOT_APP_ID=你的AppID
printf 'AppSecret: '
read -rs QQBOT_APP_SECRET
printf '\n'
export QQBOT_APP_SECRET
npm start
unset QQBOT_APP_SECRET
```

`QQBOT_APP_ID` 和 `QQBOT_APP_SECRET` 优先从环境变量读取，也可以分别放到运行机的 `.runtime/QQBOT_APP_ID` 和 `.runtime/QQBOT_APP_SECRET`，文件只允许服务账号读取。SDK 负责请求和刷新 QQ 的 `access_token`，进程继续使用配置好的 AppSecret。`JX3API_TOKEN` 和 `JX3API_TICKET` 用于部分游戏查询，接通 QQ 和测试 `功能列表` 不需要它们。[QQ 访问凭证](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html) · [SDK 使用指南](https://github.com/tencent-connect/qqbot-nodejs/blob/main/USAGE.md)

也可以在运行机的项目目录执行 `bash configure.sh`，按提示保存凭据。只更新游戏接口凭据时加 `--jx3`。如果部署需要在修改 QQ 配置后自动重启，可在本机配置一个仅服务账号可写的可执行文件 `.runtime/restart-service`。维护者可以用同样的方式设置 `.runtime/configure-local`，由 `zsh configure.zsh` 优先调用，以适配自己的部署流程。

使用现有生产账号联调时，复用已经运行的服务或换测试机器人。每个实例都可能接收消息并运行订阅轮询，同时启动两个实例容易产生重复回复或提醒。

## 3. 确认收发消息

1. 启动后，查日志是否出现「糖豆包已连接 QQ WebSocket 网关。」
2. 在已授权群里发 `@糖豆包 功能列表`，私聊直接发 `功能列表`。两边都应收到图片。可以再发 `剑三帮助` 验证纯文字回复。
3. 用 `@糖豆包 马场 双梦` 或 `@糖豆包 开服 双梦` 验证外部数据查询。菜单正常出图说明 QQ 收发和图片发送已接通，这两条指令还依赖游戏数据源。

只验证代码时可运行 `node --test queries.test.mjs`。这组测试覆盖 QQ 事件转指令、菜单渲染和模拟图片上传。测试通过后仍需以实际 QQ 收图作为端到端验收。

## AI 接手时看哪里

| 阶段 | 代码与检查项 |
| --- | --- |
| 鉴权与网关 | [index.mjs](../index.mjs) 创建 `QQBot`。当前 API 和取凭证地址均使用 `api.bot.qq.com`，`intents: 1 << 25` 面向群聊和单聊。先核对仓库锁定的 SDK 版本。 |
| 收到 QQ 事件 | [commands.mjs](../commands.mjs) 的 `parseMessageCommand` 识别群聊和单聊。群内优先用 `GROUP_AT_MESSAGE_CREATE` 验证。裸关键词只有在平台实际下发 `GROUP_MESSAGE_CREATE` 时才可能触发，代码里的解析支持无法开启平台权限。 |
| 生成回复 | `replyFor` 返回 `{ text }` 或 `{ text, card }`。[cards.mjs](../cards.mjs) 将卡片渲染为 PNG。[menu.mjs](../menu.mjs) 的 `功能列表` 可以用于独立验证，生成时无需查询外部游戏数据。 |
| 回发和订阅 | 指令回复沿用 SDK 的 `message.replyTarget`，让消息绑定原始 QQ 会话。订阅轮询发的是主动提醒，按平台允许的场景和额度验收。`group_openid`、`user_openid` 来自事件并按机器人隔离。[API 身份说明](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html#唯一身份机制) · [消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html) |

## 常见故障

| 现象 | 先检查 |
| --- | --- |
| 一直等 AppSecret，或凭据校验失败 | 检查运行进程能否读到 AppSecret，以及 AppID 与 AppSecret 是否来自同一个机器人。鉴权失败按业务错误码判断。[QQ 访问凭证错误码](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html#业务错误码) |
| 网关连接失败 | 查启动日志、机器人状态、运行机到 QQ 平台的出站访问和控制台 IP 白名单。 |
| 网关已连上，群里无回复 | 先发带 `@机器人` 的指令。确认机器人进了正确的群，该群在机器人使用范围内，并检查平台有没有将事件下发给当前实例。 |
| `功能列表` 只收到文字 | 查「图片回复失败，改发文字」及当前错误码。检查 PNG 渲染、中文字体和 QQ 富媒体上传，先用 `node --test queries.test.mjs` 验证本地路径。 |
| 菜单正常，马场或行情报超时 | 按具体业务查询处理上游超时。保留日志里的数据源和时间，使用 `功能列表` 继续核对 QQ 链路。 |
| 查询有回复，订阅没有通知 | 确认 `订阅列表` 有该条目、提醒条件已满足，并核对 QQ 对主动消息的限制和最近一轮轮询日志。 |

使用部署环境的进程管理器查看状态和最近的日志。向用户同步时说明查到了哪一步，凭据值与群成员标识留在运行机。
