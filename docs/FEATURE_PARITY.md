# QuorTV v1.2.2 全平台客户端功能对齐说明

> 本文档记录 `QuorTV` 在 `1.2.2` 版本对 **Web 端（`web/`）**、**Flutter 手机/桌面端（`clients/selene/`）** 与 **Android TV 端（`clients/selene-tv/`）** 完成的跨端功能对齐、后端支撑改造、平台专属差异边界及实测验收证据。

---

## 1. 对齐决策与设计边界（A1–A5）

| 编号 | 主题 | 对齐结论 |
|---|---|---|
| **A1** | **6 平台弹幕聚合** | `engine/` 统一聚合 Bilibili、腾讯视频、爱奇艺、优酷、芒果 TV、乐视 6 大弹幕源（`/danmaku/sources`、`/search`、`/episodes`、`/list`、`/match`）；三端均接入服务端接口、完整视觉参数调节与手动搜片/切候选集；TV 端额外保留直连 Kotlin 6 源作为离线/本地模式或服务端异常回退。 |
| **A2** | **片头片尾跳过** | 优先级统一为：人工 `/api/skipconfigs` 配置 → 服务端 `/api/tvbox/intro/segments`（支持 `doubanId` 转 IMDb `tt\d+` 与标题季数提取）→ TV 端 TMDB 回退；三端均支持 `auto`（自动跳过，默认）与 `manual`（浮动跳过按钮）模式切换。 |
| **A3** | **详情页与 TMDB（刻意保留差异）** | Web 端与 Flutter 手机/桌面端保留点击卡片直达播放器（减少弹窗/层级跳转）；Android TV 端保留独立 `DetailScreen`（含 TMDB 背景图与 Logo 呈现）以匹配遥控器焦点的信息预览习惯。 |
| **A4** | **单端特有功能全端补齐（7 项）** | 1. Web 为登录用户开放用户菜单入口「客户端下载」与 `/downloads` 页面；2. Flutter 增补硬解/软解开关；3. Flutter 与 TV 增补修改密码（`POST /api/change-password`，`owner`/本地模式自动隐藏）；4. TV 增补搜索建议与 Flutter/TV 补齐动态自定义分类（`CustomCategories`）；5. Web 与 Flutter 补齐同名跨源播放进度迁移；6. TV 增补多账号/多服务器切换；7. TV 离线下载页增补按剧集聚合的海报墙视图及列表切换。此外 Flutter 与 TV 均保留并可直达播放 `origin == "live"` 直播收藏。 |
| **A5** | **产物分发策略** | 本机统一产出 Web、Engine、Android 手机 APK（`key.jks` 重签）、Android TV 双 ABI APK 与 Linux x64 压缩包并归档至 `/root/LunaTV-Box/dist/`；macOS / iOS / Windows 产物通过推送 tag `v1.2.2` 由 GitHub Actions 自动编译同步。 |

---

## 2. 全平台功能对齐矩阵

| 功能模块 | Web (`web/`) | Flutter (`clients/selene/`) | Android TV (`clients/selene-tv/`) | 备注 / 关键接口 |
|---|---|---|---|---|
| **6 平台弹幕（B/腾/爱/优/芒/乐）** | ✅ 服务端 API + 设置弹窗选源/搜番 | ✅ 服务端 API + 设置/搜源面板 | ✅ 服务端优先 + Kotlin 6 源本地兜底 | `/api/danmaku/{sources,search,episodes,list,match}` |
| **片头片尾跳过（手动+IntroDB）** | ✅ 手动配置 + 自动/按钮模式 | ✅ `/api/skipconfigs` + IntroDB + 模式 | ✅ 手动设片头片尾 + IntroDB + TMDB 回退 | `/api/skipconfigs` + `/api/tvbox/intro/segments` |
| **硬解 / 软解开关** | N/A（浏览器解码） | ✅ 设置页「视频解码方式」 | ✅ 设置页 ExoPlayer 硬解/软解 | TV 另含 4K 硬解能力探测避让 |
| **卡顿自动换源超时** | ✅ 播放器自动换源策略 | ✅ 设置页「自动换源等待时间」 | ✅ 设置页 `8/10/12/15/20` 秒可选（默认 12s） | `AppDataService.getAutoSwitchTimeoutSecSync` |
| **修改密码** | ✅ 设置弹窗 | ✅ 非 `owner` 显示修改密码 | ✅ 非 `owner` / 非本地模式显示修改密码 | `POST /api/change-password` |
| **搜索建议 & 历史管理** | ✅ 实时建议 + 清空/单条删除 | ✅ 实时建议 + 清空/单条删除 | ✅ 350ms 防抖建议 + 清空历史 + 长按确认/菜单键单条删除 | `/api/search/suggestions` |
| **动态自定义分类（CustomCategories）** | ✅ 首页/导航动态分类 | ✅ 动态分类标签 + `CustomCategoryScreen` | ✅ `CustomTab` 动态分类标签 | `GET /api/server-config` 暴露 `CustomCategories` |
| **同名跨源播放进度迁移** | ✅ `/play` 跨源匹配迁移进度 | ✅ `player_screen` `_normTitle` 自动迁移进度 | ✅ 原生支持跨源迁移 | `/api/playrecords` |
| **直播收藏直达与 EPG** | ✅ 直播收藏 + EPG + 失败重连 | ✅ 保留 `origin == "live"` 缓存并直达直播 | ✅ `LiveOsd` 心形收藏 + `/api/live/epg`/XMLTV 2h 缓存 + 1 重试 2 备线切换 | `origin == "live"` / `source.startsWith("live_")` |
| **多仓片库增强** | ✅ 订阅线路/网盘/搜当前线路/线路排行与熔断重置 | ✅ 订阅线路/我的夸克网盘/搜当前线路/筛选条/`nocache=1` | ✅ 虚拟 `__luna__`（订阅线路）/`builtin_quark`/搜当前线路弹窗/动态筛选/`nocache=1`/服务端排行与管理员熔断重置 | `POST /api/tvbox/lines/record` 已放行普通登录用户 |
| **多账号 / 多实例切换** | N/A（浏览器标签隔离） | ✅ 设置页「切换账号」 | ✅ `SavedAccount`（最多 10 个）切换 | 登录成功后自动写入 `saved_accounts_v1` |
| **全平台客户端下载页** | ✅ 登录用户菜单展示「客户端下载」(`/downloads`) | ✅ 设置页检查更新/安装包引导 | ✅ 应用内更新检查 | `/api/downloads` 读取 `dist/` |
| **离线缓存（剧集海报墙视图）** | N/A（浏览器场景） | ✅ 下载管理 | ✅ 下载页 5 列海报墙分组 + 单剧分集弹窗 + `列表视图`/`海报墙` 切换 | `DownloadsTab.kt` |

---

## 3. 后端与服务端变更摘要（Phase 1）

1. **`web/src/app/api/tvbox/[...path]/route.ts`**：将 `POST lines/record` 对普通已登录用户放行（此前误被管理员校验拦截返回 403），同时保持 `lines/cooldown/reset` 仅管理员可调用。
2. **`web/src/app/api/server-config/route.ts`**：在响应字段中输出已启用的 `CustomCategories`，供 Web / Flutter / Android TV 三端动态挂载自定义分类入口。
3. **`engine/src/lib/danmaku/{net,tencent,iqiyi,youku,mgtv,letv,index}.js` 与 `engine/src/routes/danmaku.js`**：
   - 将原 TV 端 6 平台弹幕抓取逻辑统一下沉至源引擎；
   - 新增 `GET /danmaku/sources`，扩展 `search` / `episodes` / `list` / `match` 支持指定或聚合多弹幕源。
4. **`engine/src/routes/intro.js`**：`/intro/segments` 新增根据 `doubanId` 解析 IMDb `tt\d+` 与标题季数识别（`parseSeasonFromTitle`），直接向各客户端提供标准片头/回顾/片尾分段。

---

## 4. 构建注意事项（实测经验）

- **Web 构建环境变量**：生产构建必须显式传入 `NEXT_PUBLIC_STORAGE_TYPE=sqlite NEXT_PUBLIC_SITE_NAME=QuorTV pnpm build`（否则 Next.js 内联 `localstorage` 模式导致 `/api/tvbox/*`、`checkAuth` 鉴权返回 401）。
- **JDK 分治**：Flutter Android 构建使用 `JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64`；Android TV（Gradle 9.3.1）必须 `unset JAVA_HOME` 并导出 `ANDROID_HOME=/opt/android-sdk` 以使用缓存的 JetBrains JDK 21。
- **Linux `media_kit` 缓存**：执行 `python3 scripts/fix-media-kit-linux.py` 后如先前残存未修补的 `build/linux/x64/release` CMake 缓存，需先 `rm -rf clients/selene/build/linux/x64/release` 再 `flutter build linux --release --no-pub`，否则 Ninja 会报 `mimalloc/out/release/mimalloc.o` 缺失。
- **单机内存安全（8GB RAM）**：切勿同时运行 Flutter Gradle 与 TV Gradle 守护进程，任一构建结束后执行 `./gradlew --stop` 释放 ~2.5GB 内存。

---

## 5. 实测验收清单

- **源引擎验证**：`node /root/LunaTV-Box/engine/test/verify-engine.mjs` 全部通过，`lunatv-engine.service` 运行正常。
- **端到端冒烟与性能预算（Web sqlite 模式）**：
  - `curl -s http://127.0.0.1:3001/api/server-config`：`{"SiteName":"QuorTV","StorageType":"sqlite","Version":"1.2.2","CustomCategories":[]}`；
  - `PASSWORD=<password> scripts/smoke-local.sh`：`全部通过`（引擎健康、站点 372 条、`lines/rank`、`lines/record` 写路径、`home` 缓存首次 30931ms / 二次 27ms）；
  - `node scripts/perf-budget.mjs`：`✓ 全部在预算内`（`health` 322ms、`sites?enabled=1` 66ms、`stats/overview` 32ms、`lines/rank` 16ms、`search` 4980ms）。
- **无头浏览器（Playwright + Chromium）**：`verify-web-parity.mjs` 通过（`page_errors: []`），核验登录、公告关闭、用户菜单「客户端下载」与 `v1.2.2`、`/downloads` 产物列表、`/sources` 多仓页面。
- **Flutter 客户端**：`flutter analyze --no-pub` 零 `error`、`flutter test` 9/9 通过；`QuorTV-android.apk` 使用 `key.jks`（SHA-256 `8fcd6eb0...`）重签并通过 `apksigner verify`；`QuorTV-linux-x64.tar.gz` 验证包含 `./Selene`、`./lib/`、`./data/`。
- **Android TV 客户端**：`./gradlew testDebugUnitTest :app:assembleRelease` 全部通过（`BUILD SUCCESSFUL`）；双 ABI APK 经 `aapt2` 验证包含 `android.intent.category.LEANBACK_LAUNCHER` 且签名与手机端一致。
- **Redroid 真机/容器实测（`<redroid-ip>:5555`）**：
  - 手机端 `com.quortv.app`：成功登录 `http://<host>:3001`、同步继续观看与热门电影、设置菜单显示「视频解码方式 硬解 / 自动换源等待时间 / 切换账号 / v1.2.2」、片库显示 `全部线路 (395)` 与 `订阅线路 23`，`logcat` 零崩溃；
  - TV 端 `com.quortv.tv`：安装启动 `QuorTV-TV-arm64-v8a.apk` 零崩溃，D-pad 遍历核验片库（`搜当前线路` + 多仓筛选）、下载页（`列表视图` 切换）、设置页（`v1.2.2`、`切换账号`、`弹幕源 6 个已启用`、`片头片尾跳过 自动跳过`、`卡顿自动换源超时 12 秒`）及搜索页（`清空历史` + 长按/菜单单条删除提示）。
