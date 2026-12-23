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

## 补充修复：PG 玩偶哥哥播放死链与无效 `url: "null"`（2026-12-22 晚）

### 排查发现
全链路实测《金字塔游戏》（搜索 → 详情 → `/play` → 代理拉流校验 `ftyp` 文件头）发现：
1. **`玩偶哥哥|网盘 (PG)`（`lsub_8eea4a9091__Wogg`）**：能列出 10 集，但返回 `http://127.0.0.1:10079/p/.../<base64(http://127.0.0.1:9978/proxy?do=quark&...)>`，ReDroid 未监听 `10079`，导致 `/api/tvbox/proxy` 返回 `502 Connection refused`。
   - 根因：`engine/src/engines/quark.js` 的 `extractQuarkFilePayload` 未识别 PG 载荷格式 `<pwd_id>++<fid>_<share_fid_token>+<ext>+<size>`、繁体线路名（`原畫` / `預覽`）以及 `127.0.0.1:10079` base64 代理链，导致未交由内置夸克引擎直连解析。
2. **`💂┃玩偶┃哥哥 (多多)` 的 `百度原画#0103`**：返回字面量 `url: "null"` 且误标 `ok: true`。

### 修复
- `engine/src/engines/quark.js`：在 `extractQuarkFilePayload` 中新增 PG `<pwd_id>++<fid>_<share_fid_token>+<ext>+<size>` 解析、繁体线路名正则（`原畫`/`預覽`）以及 `127.0.0.1:10079/p/.../<base64>` 夸克代理链解码，统一交由内置 `quark` 引擎带用户 Cookie 转存解析。
- `engine/src/routes/tv.js`：清洗字面量 `null` / `undefined` 播放地址；当 `url` 与 `proxy_url` 均为空且非 `need_login` 时返回 `PLAY_RESOLVE_FAILED`，触发客户端自动切换可用线路。

### 真播放验收（《金字塔游戏》，校验 HTTP 206 + `video/mp4` + `ftyp` 文件头）
| 站点 | 线路 | 结果 |
|---|---|---|
| `💂┃玩偶┃哥哥` (多多) | `夸克原画#0101` | `PLAY_OK`（`engine=quark`, `http=206`, `video/mp4`, `ftyp=true`, 1.23GB） |
| `💂┃玩偶┃哥哥` (多多) | `夸克普画#0101` | `PLAY_OK`（`engine=quark`, `http=206`, `video/mp4`, `ftyp=true`, 312MB） |
| `💂┃玩偶┃哥哥` (多多) | `百度原画#0103` | `REJECTED`（`PLAY_RESOLVE_FAILED: 未获取到有效播放地址`） |
| `玩偶哥哥\|网盘` (PG) | `夸克原畫1` | `PLAY_OK`（`engine=quark`, `http=206`, `video/mp4`, `ftyp=true`, 312MB） |
| `玩偶哥哥\|网盘` (PG) | `夸克預覽畫質1` | `PLAY_OK`（`engine=quark`, `http=206`, `video/mp4`, `ftyp=true`, 312MB） |
| `💂┃玩偶┃哥哥` (网盘) | `夸克原画#0101` | `PLAY_OK`（`engine=quark`, `http=206`, `video/mp4`, `ftyp=true`, 1.23GB） |

## 补充修复：Flutter 客户端将 `/api/tvbox/proxy` 夸克 MP4 误判为 HLS 全量下载（v1.2.19）

- **根因**：`clients/selene/lib/services/video_cache_manager.dart` 两处（边看边缓存 `1666` 行、离线下载 `2779` 行）用 `url.contains('/api/tvbox/proxy')` 直接将代理流判定为 `looksHls = true`，随后调用 `_dio.get<String>(responseType: ResponseType.plain)` 试图把 1.23GB 的夸克 MP4 全量下载为文本解析 `#EXTM3U`，导致手机 App 永远无法播放。
- **修复**：
  - `_resolveRemotePlayUrl` 透传服务端返回的 `resolved.type`（`playType`）。
  - 新增 `_shouldProbeAsHls`：优先依据 `playType` 与文件扩展名排除 `mp4`/`mkv`/`flv`/`mov`/`webm`；未知类型的 `/api/tvbox/proxy` 仅使用 `HEAD`（不支持时退回 `Range: bytes=0-63`）探测 `content-type` 与 `#EXTM3U` 文件头，杜绝盲目全量文本 GET。
  - 全仓版本号同步升至 `1.2.19`（`versionCode=23` / `1.2.19+23`），打 tag `v1.2.19` 触发 GitHub Actions 全平台 CI 编译发版。
- **影响范围**：所有基于 Flutter `clients/selene` 的客户端（Android 手机、iOS、macOS、Linux、Windows）均需升级到 `v1.2.19`；TV 端（`clients/selene-tv`）与 Web 端无此误判逻辑。

## 补充修复：TV 端 ExoPlayer / MPV 播放 `/api/tvbox/proxy` 缺少 Cookie 鉴权（v1.2.20）

- **根因**：TV 端（`clients/selene-tv`）的 `/api/tvbox/detail` 接口带登录 Cookie 所以能正常显示《金字塔游戏》集数名，但播放阶段请求 `/api/tvbox/proxy`（网盘 MP4 代理流）时，两个播放器均未携带同 host 登录 Cookie，直接收到 Web 端 `401 Unauthorized` 导致永远无法播放：
  - `clients/selene-tv/app/src/main/java/com/quortv/tv/service/MediaHttp.kt`（ExoPlayer + 测速共用 `OkHttpClient`）未配置 Cookie 拦截器。
  - `clients/selene-tv/app/src/main/java/com/quortv/tv/screen/player/MpvPlayerController.kt`（MPV `doLoad`）未设置 `http-header-fields`。
- **修复**：
  - `MediaHttp.kt` 新增 `SelfHostCookieInterceptor`，仅当请求 `host == serverHost` 时附加登录 Cookie（不向第三方直链泄露）。
  - `MpvPlayerController.kt` 在 `doLoad` 中按目标 URL `host == serverHost` 动态设置或清空 `http-header-fields: Cookie: ...`。
  - 全仓版本升至 `1.2.20`（`versionCode=24` / `1.2.20+24`），打 tag `v1.2.20` 触发全平台 CI 编译。



