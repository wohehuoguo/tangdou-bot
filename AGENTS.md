# 糖豆包项目说明

糖豆包是用 Node.js 和 QQ 官方机器人 SDK 开发的《剑网3》国服机器人。QQ 开放平台配置、启动和收发消息排错见 [QQ 机器人接入指南](docs/qq-bot-integration.md)。

## 从哪里改

| 任务 | 文件 |
| --- | --- |
| 接收 QQ 消息、发送图文、启动订阅轮询 | `index.mjs` |
| 注册指令、处理别名和回复序号、分发查询 | `commands.mjs` |
| 图片版功能列表、图片渲染 | `menu.mjs`、`cards.mjs` |
| 交易行与外观行情、区服状态和公开数据源 | `game.mjs`、`upstream.mjs` |
| 外观搜索与识别、会话区服和角色设置 | `appearance-search.mjs`、`recognition.mjs`、`features.mjs` |
| 开服与蹲号订阅、价格提醒、马场查询和订阅 | `activities.mjs`、`price-alerts.mjs`、`horses.mjs` |
| 群内开团、职业归类、角色查询 | `teams.mjs`、`professions.mjs`、`roles.mjs` |
| 会话状态与凭据读取 | `state.mjs`、`config.mjs` |

## 改动和验证

- 先用 `npm ci` 安装依赖，再用 `npm test` 跑 Node.js 测试。无需 QQ 凭据的菜单测试可执行 `npm run query -- 功能列表`。
- 新指令从 `commands.mjs` 的解析和分发入口接入。图片回复保留文字内容，供 QQ 图片发送失败时使用。更新 `menu.mjs` 时只列玩家当前可直接使用的功能。
- 查询和订阅沿用国服正式服筛选。卡片标明行情采样时间，缓存或历史结果保留自己的数据时间。交易行同名装备按物品 ID 区分。
- 群内交易行与外观价格订阅共用 5 条额度，其他订阅单独计数。读写会话数据用 `chatState`、`changeChat` 等现有入口。订阅通知要考虑重复轮询和重启后的去重。
- 测试外部接口用模拟响应，测试写入用临时状态文件。指令改动至少核对 QQ 群聊或私聊的解析、回复内容和对应的图文渲染。
- AppSecret、访问令牌和运行数据保存在运行环境中。报告里只写配置是否存在、错误码或验收结果。真实 QQ 消息使用用户授权的测试会话。

已有开发机用用户级 `tangdou-jx3.service` 运行服务。部署后的验证包含服务状态、QQ 网关重连和相关指令出图或出文字。群里是否实际收到消息单独记录。
