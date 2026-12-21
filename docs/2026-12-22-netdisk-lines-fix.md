# 网盘线路缺失排查与修复（2026-12-22）

## 问题根因（四层叠加）

1. **数据库层**：历史全量审计（`2026-12-07`）将 500+ 网盘站点批量置为 `enabled=0`；当前仅剩「老刘备」仓库下的 16 个网盘 JAR 站点保持启用，但实测在 AndroidBridge 下全部 `fetch failed`，且 `probe_json` 为失败态，直接被过滤。而 `🏷️KK网盘搜`、`🏷️谷哥搜(网盘)`、`🏷️追剧吧(网盘)` 等实测可用站仍处于禁用状态。
2. **搜索队列挤出（无网盘保底配额）**：
   - `web/src/app/api/search/ws/route.ts` 仅取 `sortedTvbox.filter(s => s.type === 'spider_jar').slice(0, 60)`，且 `engine/src/routes/tv.js` 的 `searchAll` 仅取前 `24` 个 JAR；无网盘配额保护时，健康网盘 JAR 站会被普通 JAR 站全部挤出（模拟排查确认修复前进入 SSE 搜索队列的真实网盘站数量为 **0**）。
3. **巡检误杀风险**：
   - `engine/src/lib/patrol.js` 使用 `probeHome`（首页列表）连续失败 `autoDisableAfter=6` 次后自动 `enabled=0`，会误杀首页常为空或依赖网络/Cookie 的网盘搜索站。
4. **ReDroid AndroidBridge 掉线回落桌面 JVM**：
   - 排查期间 `com.quortv.bridge/.BridgeService`（`:9966`）断开连接，引擎自动回落本机 `spider-host.jar`（`dex2jar`），导致 `玩偶哥哥` 等 JAR 报 `VerifyError`。通过 `adb` 重新拉起桥接服务后恢复正常。

## 账号凭据复核

| 网盘 | 状态 | 备注 |
|---|---|---|
| 夸克网盘 (`quark`) | 有效 (`200 0`) | `member_type: EXP_SVIP` |
| UC 网盘 (`uc`) | 有效 (`200 0`) | `member_type: NORMAL` |
| 百度网盘 (`baidu`) | 有效 (`200 0`) | 登录态有效 |
| 阿里云盘 (`aliyun`) | 可自动续期 | 原 `access_token` 已过期，`refresh_token` 实测 `200 OK`，`aliyun.js` 会自动换取新 token |

## 修复内容

1. **代码修复**：
   - `engine/src/lib/patrol.js`：巡检 `probeHome` 连续失败仅记入 `lineStats` 冷却，不再对网盘搜索站执行自动 `enabled=0`。
   - `web/src/app/api/search/ws/route.ts`：在 JAR 搜索上限 `60` 中为健康网盘 JAR 预留保底配额（最多 `16` 个）。
   - `engine/src/routes/tv.js`：在 `searchAll` 的 JAR 搜索上限 `24` 中为健康网盘 JAR 预留保底配额（最多 `8` 个）。
2. **数据库修复**（备份位于 `data/backups/2026-12-22-pan-fix/`）：
   - 串行低并发实测（非 JAR 60 个 + AndroidBridge JAR 50 个）后，恢复启用 **13 个**实测可用网盘站点（去重后 9 个进入 SSE 搜索队列）：
     - JS 网盘搜：`🏷️KK网盘搜`、`🏷️追剧吧(网盘)`、`🏷️谷哥搜(网盘)`
     - JAR 4K 网盘：`💂┃玩偶┃哥哥`（多多/网盘）、`玩偶哥哥|网盘`（PG）、`👲┃多多┃影音`（多多/网盘）、`多多影音|网盘`（PG）、`🧸┃木偶┃哥哥`（多多/网盘）、`📀┃夸克┃盘社`（多多/网盘）
   - 禁用「老刘备」3 个实测 `fetch failed` 的失效网盘 JAR 站（`👽玩偶哥哥┃4K弹幕`、`🦋┃米盘┃搜搜`、`🌟┃Lib┃秒播`）。
3. **桥接服务恢复**：
   - 重新拉起 ReDroid `com.quortv.bridge/.BridgeService`（`:9966`），确认引擎 `/health` 中 `android_bridge.available = true`。
   - 完成 `pnpm --dir web build` 并重启 `lunatv-engine.service` 与 `lunatv-web.service`。

## 端到端验证

- **服务状态**：`lunatv-engine.service`（3002）与 `lunatv-web.service`（3001）均为 `active`；`sites_enabled=654`；`android_bridge.available=true`。
- **实时搜索（`庆余年`）**：
  - 5 个主力网盘源返回 **28 条**结果，0 报错：
    - `🏷️追剧吧(网盘)`: 10
    - `💂┃玩偶┃哥哥`: 6
    - `🏷️KK网盘搜`: 5
    - `🧸┃木偶┃哥哥`: 4
    - `👲┃多多┃影音`: 3
- **详情展开（`💂┃玩偶┃哥哥` - `庆余年 第一季`）**：
  - 成功展开 4 条夸克线路：`['夸克原画#0101', '夸克普画#0101', '夸克原画#0102', '夸克普画#0102']`，共 **46 集**。

## 回滚方式

如需回滚数据库，停止 `lunatv-engine.service` 后将 `data/backups/2026-12-22-pan-fix/tvbox.db*` 覆盖回 `data/` 并重启服务。
