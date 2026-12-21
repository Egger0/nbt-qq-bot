# 蛋酥 QQ 机器人

宁波理工电竞社的独立 Cloudflare Worker。机器人处理 QQ 签名回调、菜单、群消息、语音查询和指令面板。官网 `nbt` 管理账号、签到、星尘、赛程和结算，并保存事件去重及发送记录。

## 开发与验证

使用 Node.js 24。在本仓库执行：

```sh
npm ci
npm run check
npm run build
```

`check` 校验类型并测试签名、群白名单、重复事件、菜单按钮和赛程图发送。机器人每 5 分钟比对一次 KV 里记下的指令面板版本，只有代码里的面板变了才调用 QQ 接口更新，所以改动面板的部署会在几分钟内生效，平时不请求 QQ。`build` 只打包，适合核对 Worker 体积与服务绑定。测试使用本地模拟的 QQ 和官网接口。

## 部署与切换

1. 先部署带 `QqClub` 私有入口的官网 Worker `nbt`。
2. 在同一 Cloudflare 账号部署本仓库，随后给 `nbt-qq-bot` 设置与现有机器人一致的四个值。

   ```sh
   npm run deploy
   npx wrangler secret put QQ_BOT_APP_ID
   npx wrangler secret put QQ_BOT_APP_SECRET
   npx wrangler secret put QQ_BOT_ALLOWED_GROUP_OPEN_ID
   npx wrangler secret put KOOK_BOT_TOKEN
   ```

3. 在官网 `wrangler.jsonc` 的 `services` 中加入以下对象，再部署官网。这个绑定同时切换 QQ 回调、赛后发榜和早安消息。

   ```json
   { "binding": "QQ_DELIVERY", "service": "nbt-qq-bot", "entrypoint": "QqDelivery" }
   ```

4. 原 QQ 回调地址继续有效。在官方群验证 `/帮助` 和分类按钮、`/签到`、`/今日赛事`、`/kook`，并核对下一条自然产生的赛后公告。

官网的 QQ 回调与消息发送都依赖 `QQ_DELIVERY`。机器人把解析后的业务指令传给官网的 `QqClub` 私有入口，QQ 和 KOOK 的应用凭据配置在 `nbt-qq-bot`。
