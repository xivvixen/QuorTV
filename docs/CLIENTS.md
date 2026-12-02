# 客户端构建

## 0. 统一前置

| 工具 | 版本 | 说明 |
|---|---|---|
| Flutter | **3.38.5** | 与 `clients/*/.dart_tool/version` 对齐 |
| Dart | 3.10.x | 随 Flutter |
| JDK | Flutter 端 **17**，Kotlin TV 端 **21** | Flutter 的 Gradle 插件在 21/25 下会报 `Unsupported class file major version`；`clients/selene-tv` 的 wrapper 是 Gradle 9.3.1 且 `gradle/gradle-daemon-jvm.properties` 指定 daemon JVM **21**，用 17 会在配置阶段直接失败 |
| Android SDK | API 35 | 含 build-tools、platform-tools |
| NDK | 27.0.12077973（bridge）/ 29.0.14033849（selene） | 版本写在各自 `build.gradle` |
| Gradle | 9.3.1（selene-tv 自带 wrapper）/ 8.7（bridge） | selene-tv 用 AGP 9.1，必须 Gradle 9，别用系统 gradle |

```bash
export PATH=/opt/flutter/bin:$PATH
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64   # Flutter 客户端
# Kotlin TV 端用另一个 JDK：
# export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
flutter --version
```

## 1. Android 手机 / TV

```bash
cd clients/selene
flutter pub get
flutter build apk --release
# 产物：build/app/outputs/flutter-apk/app-release.apk

# TV 端是 Kotlin + Compose for TV 工程（基于官方 Selene-TV 源码二次开发），不是 Flutter
cd ../selene-tv
chmod +x gradlew
./gradlew :app:assembleRelease
# 产物按 ABI 分包：
#   app/build/outputs/apk/release/app-arm64-v8a-release.apk
#   app/build/outputs/apk/release/app-armeabi-v7a-release.apk
```

说明：

- 没有 `android/key.properties` 时，Gradle 自动回退到 debug 签名，产物可直接安装（自用足够）
- 手机版与 TV 版**包名不同**（`com.quortv.app` / `com.quortv.tv`），可以同机共存
- TV 版靠 leanback launcher 出现在电视桌面；校验：`aapt2 dump xmltree app-arm64-v8a-release.apk --file AndroidManifest.xml | grep -i leanback`
- **签名**：仓库提交了 `clients/selene-tv/key.jks` + `key.properties`（口令 `lunatv2024`，公开构建密钥），保证每次 CI 产物签名一致、可直接覆盖升级；要换成自己的，替换这两个文件即可
- **与官方 Selene-TV 冲突**：applicationId 相同但签名不同，装机前先卸载官方版
- **TV 端片库**：顶部「片库」tab 对应手机端的「片库」页。数据来自后端 `/api/tvbox/*`（由 `engine` 侧车提供）：`repos` 仓库列表（多仓展开子仓）、`sites?enabled=1` 线路列表、`home`/`category` 分类与列表分页、`detail` 取播放地址。播放链路与手机端一致，`source = "tvbox:<线路key>"`。两个兼容性处理：① 采集源封面常带 `@Referer=...@User-Agent=...` 后缀，直接请求会 404，`stripImageModifiers()` 在第一个 `@Xxx=` 处截断；② 豆瓣推荐类 jar 线路的列表项 `vod_id` 为空，点击时会用片名走一次 `search` 换成有 ID 的采集源再取详情，仍失败则再跨线路兜底一次
- **TV 端离线缓存**：详情页 →「离线缓存」多选集数入队（已缓存集自动标记且不重复入队）；首页「下载」tab 查看进度、暂停/继续/重试/删除、直接播放本地文件；「缓存设置」可调并发数（1-4）、保留天数（7/14/30/90）、单机容量上限（2/4/8/16 GB）与启动自动清理。HLS 支持主列表选最高码率、`#EXT-X-KEY` AES-128 解密、`#EXT-X-MAP` 初始化段与断点续传，直链走流式写盘。缓存文件在应用私有目录 `filesDir/offline/<id>/`，卸载即清

## 2. iOS（未签名）

```bash
cd clients/selene
flutter build ios --release --no-codesign
cd build/ios/iphoneos
mkdir -p Payload && cp -R Runner.app Payload/
zip -qry ../../../../QuorTV-ios-unsigned.ipa Payload
```

- 必须 `--no-codesign`，否则没有开发者账号会直接失败
- 用 TrollStore / Sideloadly / AltStore 安装

## 3. macOS

```bash
cd clients/selene
flutter build macos --release
APP=build/macos/Build/Products/Release/Selene.app
ditto -c -k --sequesterRsrc --keepParent "$APP" QuorTV-macos-universal.zip

mkdir -p dmgroot
cp -R "$APP" dmgroot/
ln -s /Applications dmgroot/Applications
hdiutil create -volname "QuorTV" -srcfolder dmgroot -ov -format UDZO QuorTV-macos-universal.dmg
```

- GitHub 的 Apple Silicon hosted runner 经常分配不到（报 `The job was not acquired by Runner of type hosted`），因此 macOS 产物改在 **macos-15-intel** 上交叉编译：
  `ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO flutter build macos --release`，产出通用二进制（`lipo -archs` 实测同时含 `x86_64 arm64`），打包成 `QuorTV-macos-universal.zip` / `.dmg`；
  另有一个 `macos-intel` job 出纯 Intel 版 `QuorTV-macos-intel.zip`（runs-on: macos-15-intel）。
- iOS 未签名 ipa 也在同一个 macOS job 里出（Intel 主机可以正常交叉编译 iOS arm64）。
- 顺带一提：本账号下 `macos-14` 会报 `configuration macos-14-arm64-us-default is not supported`，`macos-13` 排队长到近乎卡死，实测可用的组合就是上面两个。
- 未签名应用首次启动：右键「打开」，或 `xattr -dr com.apple.quarantine Selene.app`

## 4. Linux

```bash
sudo apt install -y clang cmake ninja-build pkg-config libgtk-3-dev liblzma-dev libmpv-dev mpv
cd clients/selene
flutter pub get
python3 ../../scripts/fix-media-kit-linux.py   # 必须：修 media_kit 的 mimalloc 上游 bug
flutter build linux --release
```

产物在 `build/linux/x64/release/bundle`（本仓库的 CMakeLists 已把 install prefix 指到 bundle）。

**已知坑：media_kit 的 mimalloc 静态库有两个叠加的上游 bug，不修必失败。**

1. **MD5 漂移**：`media_kit_libs_linux` 下载 `mimalloc-2.1.2.tar.gz` 后校验 MD5，插件里写死的是 GitHub 旧包的哈希，重新打包后对不上：

   ```text
   CMakeLists 期望   eca2941e7ef96fa31521a2dbc499cf8c
   GitHub 现在生成   5179c8f5cf1237d2300e2d8559a7bc55
   ```

2. **`cd out/release` 是空操作**：插件把 `cd out/release` 写成独立的 `COMMAND`，而 CMake 的 `COMMAND` 之间既不共享工作目录也不经过 shell，于是 cmake/make 实际没在 `out/release` 下执行，ninja 随后报：

   ```text
   ninja: error: 'mimalloc/out/release/mimalloc.o', needed by
   'plugins/media_kit_libs_linux/CMakeFiles/MIMALLOC_TARGET', missing and no known rule to make it
   ```

两个 bug 由仓库脚本一次性修好（幂等，可重复执行，CI 里也用它）：

```bash
python3 scripts/fix-media-kit-linux.py                       # 自动定位 ~/.pub-cache 下的插件 CMakeLists
python3 scripts/fix-media-kit-linux.py path/to/linux/CMakeLists.txt   # 也可显式指定
```

脚本只做三件事：把 `MIMALLOC_MD5` 换成当前哈希、把解压后的构建块改成 `cmake -S … -B …/out/release` + `cmake --build …/out/release`、其余内容保持原样。如果之前已经构建失败过一次，先 `rm -rf build/linux/x64/release/mimalloc*` 再重来。

打包：

```bash
tar czf QuorTV-linux-x64.tar.gz -C build/linux/x64/release/bundle .
```

## 5. Windows

```powershell
cd clients\selene
flutter build windows --release
# 产物目录二选一：
#   build\windows\x64\runner\Release
#   C:\Program Files\<app>\   （install prefix 被改到 Program Files 时）
Compress-Archive -Path build\windows\x64\runner\Release\* -DestinationPath ..\..\QuorTV-windows-x64.zip
```

判定产物是否完整：目录里必须有 `flutter_windows.dll`、`data\`、`libmpv-2.dll`、ANGLE 的 `libEGL.dll` / `libGLESv2.dll`。只有 exe 说明装到别处了，看 `build\windows\x64\install_manifest.txt`。

**已知坑：mpv 7z 校验失败**（`Integrity check failed`）。不要反复重跑，手工下载 CMakeLists 里指定版本的 7z，校验 MD5 后放到 `build/windows/x64/` 下再构建。

## 6. ReDroid 桥接 APK

```bash
cd clients/tvbox-android-bridge
./gradlew assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

- 只编 `arm64-v8a`
- release 用 debug 证书签名（见 `app/build.gradle`），方便直接 `adb install`
- 用途是给带原生壳的 JAR 做中转，普通用户不需要

## 7. 产物放置

把文件按下面的名字放进仓库根目录 `dist/`，后台「客户端下载」就会显示：

```text
QuorTV-android.apk
QuorTV-TV-arm64-v8a.apk
QuorTV-TV-armeabi-v7a.apk
QuorTV-ios-unsigned.ipa
QuorTV-macos-universal.zip
QuorTV-macos-universal.dmg
QuorTV-linux-x64.tar.gz
QuorTV-windows-x64.zip
tvbox-android-bridge.apk
```

文件名与文案的映射在 `web/src/app/api/downloads/route.ts` 的 `ARTIFACT_META`；新增产物记得同步加一条。

## 8. 线路优选（类 OpenClash Smart）

目标是"越用越顺手"：常用的、起播快的线路自动排到前面，不用每次手动挑。

统计口径（客户端与服务端一致）：

```text
score = 成功率 × 0.45 + 起播速度 × 0.25 + 使用偏好 × 0.20 + 新鲜度 × 0.10
```

- 成功率：`ok / (ok + fail)`，取详情/首页取址的成功与失败次数
- 起播速度：`1 - avg(ms) / 8000`（超过 8 秒记 0 分）
- 使用偏好：`min(1, plays / 10)`
- 新鲜度：最近一次成功使用距今 7 天内线性衰减
- 没有任何记录的线路给 0.5，避免新线路永远排在最后

数据放在两处，互不冲突：

| 位置 | 谁写 | 用途 |
| --- | --- | --- |
| 客户端 SharedPreferences（TV）/ 本地存储（手机） | 客户端自己 | 离线也能排序，切仓库时自动选分最高的线路 |
| 服务端 `<dataDir>/line_stats.json` | 源引擎（home/category/detail 耗时）+ 客户端播放上报 | 聚合搜索时的线路并发顺序、跨线路兜底选源 |

接口：

- `GET /api/tvbox/lines/rank` → 全量线路分数（带 `?site=xxx` 查单条）
- `POST /api/tvbox/lines/record` → `{ site, ok, ms, plays }`，客户端播放成功后上报一次

客户端上报入口：TV 端 `TvboxLibraryService.reportPlay(siteKey, elapsedMs)`（打开影片成功后调用），手机端 `TvboxService.reportPlay(siteKey, ok:, ms:)`（解析惰性播放地址时调用）。上报失败一律静默，不影响播放。

### 排行入口（三端一致）

| 端 | 入口 | 数据来源 |
| --- | --- | --- |
| TV | 片库 → 仓库行「📊 线路排行」 | 本地 `TvboxLibraryService.healthOf()`，按当前仓库内线路排序 |
| 手机 | 片库头部 ⏱ 图标 | 服务端 `GET /api/tvbox/lines/rank` |
| Web | `/sources` 顶部「线路排行」按钮 | 同服务端接口，弹层显示成功率 / 平均取址耗时 / 播放次数 / 综合分 |

### 详情缓存

引擎对 `/detail` 做 90 秒内存缓存（`DETAIL_TTL_MS`），首页 5 分钟、分类 3 分钟；任一端带 `?nocache=1` 或 `?refresh=1` 可绕过。同一部片重复点开不再重复取源站的详情页。

### 本地冒烟脚本

```bash
# Web(3001) + 引擎(3002) 已启动时
PASSWORD=<部署口令> ./scripts/smoke-local.sh
```

依次校验引擎健康、站点名/版本、登录、线路清单、`lines/rank`、`lines/record` 写路径、首页缓存二次提速，任一失败即以非 0 退出，可直接接进 CI 或本地回归。


## 9. 排查记录：TV 端离线（本地文件）播放

- 症状：下载页里「已完成」的条目点播放会提示「此源播放失败」，logcat 关键字：
  `ExoPlayerImplInternal: Playback error / Source error / Caused by: ym1: Malformed URL`。
- 两个叠加原因：
  1. 本地路径是裸绝对路径（`/data/user/0/.../video.ts`），Media3 需要 `file://` 方案；
  2. 播放器统一注入的是 OkHttp 的 `OkHttpDataSource`（为了兼容自签名证书站点），
     它只接受 http(s)，遇到 `file://` 直接抛 `Malformed URL`。
- 修法：`PlayerScreen` 本地分支补 `file://`；`PlayerController` 用
  `DefaultDataSource.Factory(context, okHttpFactory)` 包一层，file/content 交给本地
  `FileDataSource`，http(s) 仍走 OkHttp。离线缓存里 `auto=true`（播放时自动预缓存）
  且失败的条目会自动删除，不再污染下载列表。
- 验证坑：**不要用 `svc wifi disable` 给电视做断网测试** —— adbd 也走 WiFi，一断网就
  再也连不上（客厅那台 TCL 只能靠遥控器重新开 WLAN）。要证明「本地播放不依赖网络」，
  看日志确认 `controller.load` 收到的是 `file://` 即可。


## 10. 弹幕 / 跳过片头 / 熔断与巡检 / 数据面板

### 10.1 弹幕（三端共用服务端，v1.2.2 起 6 平台全端对齐）

- 引擎：`GET /danmaku/sources` 返回支持的 6 平台清单（`bilibili` / `tencent` / `iqiyi` / `youku` / `mgtv` / `letv`）；
  `GET /danmaku/match?title=片名&episode=1&episodeTitle=第1集` 返回 `{ ok, data: { mediaTitle, episodeTitle, count, comments:[{timeMs,mode,color,content}] } }`；
  低层另有 `/danmaku/search`、`/danmaku/episodes`、`/danmaku/list`。详见 [docs/FEATURE_PARITY.md](FEATURE_PARITY.md)。
- 实现：B 站 search/all/v2 找番剧（PGC media_bangumi 优先，找不到退 UGC），
  pgc/view web v3（或 x/player/pagelist）取分集 cid，逐段拉 x/v2/dm/web/seg.so，
  手写 varint/length-delimited 解析 DanmakuElem（字段 2 progress、3 mode、5 color、7 content）。
  结果在引擎内存缓存 30 分钟、最多 500 条查询。
- 客户端：Web 用 web/src/components/DanmakuOverlay.tsx（rAF 跟随 video.currentTime，8 轨道，
  暂停/拖动自动同步）；手机用 lib/widgets/danmaku_overlay.dart（由
  VideoPlayerWidgetController.currentPosition 驱动，用视频时间当钟，因此暂停与 seek 天然正确）；
  TV 复用已有 DanmakuService。
- 开关：Web 存 localStorage 键 quortv_danmaku；手机与 TV 在播放器右上角切换。关闭时不发请求。

### 10.2 跳过片头

- 引擎：GET /intro/segments?imdb=tt1234567&season=1&episode=1 → IntroDB
  https://api.introdb.app/segments?imdb_id=...，返回
  segments:[{type:intro|recap|outro,startMs,endMs}]；引擎缓存 30 天（空结果 3 天）。
- 客户端取 imdb 的方式：先用豆瓣 id 调 DoubanService.getDoubanDetails 取 imdbId，再请求上面的接口；
  命中 intro/recap 且当前位置落在区间内就 seekTo(endMs) 一次（每集只跳一次）。
- IntroDB 只认 imdb_id；TIDB 的 v3/media 目前对该出口返回 HTML，已不再依赖它。
- 失败一律静默：拿不到数据不影响起播。

### 10.3 熔断与巡检

- engine/src/lib/line-stats.js：连续失败 3 次进入冷却，时长 5min × 2^(n-3)，上限 30 分钟；
  冷却期 score 固定 0.05；任意一次成功后清零冷却与连续失败计数。
- engine/src/lib/patrol.js：每 10 分钟轮转探测 12 条启用线路（并发 3、超时 6s），
  spider.probeHome 判定成功（有 list 或 class），写回健康分，落盘 data/patrol.json。
- 接口：GET /patrol/status、POST /patrol/run|start|stop、
  POST /lines/cooldown/reset?site=<key>（需 admin，Web 侧 ADMIN_ONLY_PREFIXES 已含 lines/patrol）。

### 10.4 数据面板与性能预算

- /admin/stats：读 /api/tvbox/stats/overview?days=7，30 秒自动刷新；熔断线路可一键解除；
  Web 线路排行弹窗也会显示熔断标记与解除按钮。
- scripts/perf-budget.mjs：本地 node scripts/perf-budget.mjs --site=<线路key>；
  CI 在 tag 发布时以空数据目录起引擎跑 --strict，超预算直接失败（job: engine perf budget），
  同时把 JSON 结果作为 artifact 归档。

## 12. TV 播放器自动换源（1.2.1）

- 触发条件：① ExoPlayer 报错（`PlayerScreen` 的 `LaunchedEffect(controller.error)`）；② 起播后 12 秒仍是 buffering 且未开始播放；③ 单轮 4 秒内丢帧 ≥ 60（画面卡顿）。
- 选源顺序：优先"本集还没试过"的线路，按测速分数降序（无测速结果时用线路原始顺序）；每次进入播放器最多自动切 4 次，手选源或换集会重置。
- 设备能力：`service/DeviceCapabilities.kt` 用 `MediaCodecList` 判断能否硬解 3840x2160；不能的话自动换源优先跳过名字里带 4K/2160/UHD 的线路（全是 4K 时才退回全量）——老电视（如 2019 TCL MT5879）跑 4K HEVC 会持续丢帧，这是"看着卡"的主要来源。
- 单源进入补源：从片库某条线路进播放器时，`LaunchedEffect(launch.title)` 会用 `SearchService.startSearch(title)` 在后台聚合搜索，把同名且集数非空的线路追加进 `sources`；`autoSwitchNext` 读的就是这个追加后的列表（早期版本误读 `launch.sources`，导致"换源里只有一个源"）。
- 兜底：所有候选都试过仍失败，才弹出换源面板并提示。

## 11. 客户端签名与升级

- 手机与 TV 都使用仓库内的公开测试签名 clients/selene-tv/key.jks（alias lunatv，口令 lunatv2024）。
  CI 每次都把它复制成 clients/selene/android/app/lunatv.jks 并写 key.properties，
  因此跨版本可以覆盖安装升级。
- 历史坑：之前 CI 没配密钥时会退回 Flutter 默认 debug 签名，而 debug keystore 是每个 runner
  随机生成的，新版本装上去会报 INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match。
- 之前装过 debug 签名旧包的，先卸载一次：adb uninstall com.quortv.app / com.quortv.tv，再装新包。


补充（CI 实测）：手机端 com.quortv.app 的 release APK 现在由工作流在 flutter build apk --release
之后用 apksigner 以仓库内的 clients/selene-tv/key.jks（alias lunatv）显式重签，
不再依赖 gradle 是否读到 key.properties，因此每个 tag 出来的 APK 证书固定为
8F:CD:6E:B0:...:8D:DA，可以直接覆盖安装旧版本。
两个易踩的坑：① apksigner 之前必须先 zipalign -f -p 4，否则安装报 INSTALL_PARSE_FAILED；
② 重签步骤里把产物拷到 GITHUB_WORKSPACE 的相对路径必须以 clients/selene/ 开头，
否则整步失败、android job 6 分钟挂掉、Release 里留下旧 APK（本次就是这样被坑了一轮）。
