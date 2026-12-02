# <img src="docs/assets/icon.png" width="72" align="top" /> QuorTV

> 自建影视聚合后端 + 全平台客户端的一体化「空壳」项目。
> Web 管理后台、TVBox 源引擎、Flutter 客户端、Docker 一键部署、GitHub Actions 自动发版。

[![CI](https://github.com/xivvixen/QuorTV/actions/workflows/ci.yml/badge.svg)](https://github.com/xivvixen/QuorTV/actions/workflows/ci.yml)
[![Release](https://github.com/xivvixen/QuorTV/actions/workflows/release.yml/badge.svg)](https://github.com/xivvixen/QuorTV/actions/workflows/release.yml)
![Node](https://img.shields.io/badge/Node-24-339933?logo=node.js)
![Next.js](https://img.shields.io/badge/Next.js-14-000?logo=nextdotjs)
![Flutter](https://img.shields.io/badge/Flutter-3.38-02569B?logo=flutter)
![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey)

---

## 这是什么

QuorTV 把三件事装进一个仓库：

| 层 | 技术 | 作用 |
|---|---|---|
| Web 前端 / 管理后台 | Next.js 14 + Tailwind + TypeScript | 浏览、搜索、播放、收藏、后台配置 |
| 源引擎（sidecar） | 零依赖 Node 24 | 把 TVBox 生态的四类爬虫（CMS / JS / Python / JAR）统一成一套 HTTP 协议 |
| 客户端 | Flutter（手机/桌面）+ Kotlin Compose（Android TV） | Android / Android TV / iOS / macOS / Linux / Windows |

**它是什么**：一个可以自己部署、自己导入源、自己编译客户端的完整骨架。
**它不是什么**：不含任何片源、直播源、订阅链接、数据库或账号数据。**开箱是空壳**，内容由部署者自行提供。

> 仓库从上游 [MoonTechLab/LunaTV](https://github.com/MoonTechLab/LunaTV) 二次开发而来，手机/桌面客户端基于 [MoonTechLab/Selene](https://github.com/MoonTechLab/Selene)，Android TV 客户端基于官方 [MoonTechLab/Selene-TV](https://github.com/MoonTechLab/Selene-TV)（源码仓 Selene-TV-source）二次开发。

---

## 功能

- 聚合搜索：一次搜索并发查询所有已启用站点，结果去重排序
- 多仓管理：一个 TVBox 多仓 URL 自动展开为多个单仓，可单独启停
- 四类爬虫宿主：CMS 采集 API、drpy/FongMi JS、Python、JVM JAR（含加固 JAR）
- 播放：HLS.js + ArtPlayer，支持多线路、选集、跳过片头片尾
- 用户体系：SQLite 内置（Node 24 `node:sqlite`），无需 Redis/Kvrocks
- 管理后台：片源 / 订阅 / 直播源 / 分类 / 用户 / 数据导入导出 / 客户端下载
- PWA：可安装到桌面与手机主屏
- 多端客户端：同一套 API，首次启动填服务器地址即可
- 片库（TV 端）：把后端接入的 TVBox 仓库/线路/采集源搬上电视 —— 仓库、线路、分类三行筛选，海报网格分页加载，点开即播（首页只给片名不给 ID 的线路会自动跨线路搜索补全片源），封面自动剥掉采集源里的 `@Referer=`/`@User-Agent=` 附加头后缀
- 线路优选（全端，类 OpenClash Smart）：每次取址/播放都记下线路的成功率、起播耗时、使用偏好与新鲜度，按 `成功率 45% + 速度 25% + 偏好 20% + 新鲜度 10%` 加权；搜索并发顺序、自动选线与同名片源挑选都偏向"又快又常用"的线路，越用越顺手。统计只落本地（`data/line_stats.json`），不上传任何数据
- 片库秒开：TV 端把仓库/线路列表存本地快照（6 小时有效，先秒开再静默刷新），源引擎对 `home`/`category` 做 5 分钟 / 3 分钟响应缓存，支持 `?nocache=1` 强制刷新
- 横向列表跟随光标：TV 端仓库/线路/分类等横向筛选条在焦点到达左右边缘时自动滚动（右侧还有内容时按右键即可继续，留 1 项预览）；Web 端支持 Shift+滚轮与鼠标左键拖拽横向滚动
- 包名独立：手机 `com.quortv.app`、TV `com.quortv.tv`、桥接 `com.quortv.bridge`，与上游 `org.moontechlab.*` 不冲突，可与上游版本同机共存
- 全端弹幕：服务端聚合 6 平台弹幕源（B站 / 腾讯 / 爱奇艺 / 优酷 / 芒果 / 乐视，按番剧名/集名匹配解析，Web 与手机、TV 同源并支持完整外观调节及手动搜源切集；TV 额外保留直连 Kotlin 6 源本地兜底）；关闭时完全不发请求
- 全端跳过片头：用豆瓣详情里的 imdb id 到 IntroDB 取片头/回顾时间段，播放到点自动跳过（拿不到数据不影响起播）
- 线路自动熔断：同一线路连续失败 3 次自动冷却，冷却时长 5→10→20→30 分钟指数退避；熔断期内综合分固定 0.05，搜索与自动选源自动跳过；Web 线路排行/数据面板可一键解除
- 源巡检定时任务：引擎每 10 分钟轮转探测 12 条线路（并发 3、超时 6 秒），结果回写健康分，data/patrol.json 记录进度
- 观看数据面板（/admin/stats）：播放 / 详情成功失败 / 搜索次数、线路健康排行、熔断列表与一键解除、巡检状态与手动触发
- 性能预算门禁：node scripts/perf-budget.mjs 逐项对比 health/sites/stats/rank/home 冷热/search 预算，CI 打 tag 时同跑，超预算即失败
- 离线缓存（TV 端）：详情页「离线缓存」选集入队，支持 m3u8/HLS（AES-128 解密）与直链下载、断点续传、并发数/保留天数/容量上限设置，未下完可暂停继续，下载页可直接播放本地文件；已下完的集在正常播放时会自动走本地文件
- 自动换源（TV 端）：当前源播放失败、12 秒未起播或画面持续丢帧时，自动按测速排名切到下一个可用源并提示；从片库单线路进入时后台按片名聚合搜索补齐全网线路；不能硬解 4K 的老电视会自动优先绕开 4K 线路

---

## 架构

```
┌──────────────────────────────┐
│  浏览器 / PWA / Flutter 客户端  │
└───────────────┬──────────────┘
                │ HTTP :3001
┌───────────────▼──────────────┐        ┌──────────────────────────┐
│  Next.js (web)               │  HTTP  │  源引擎 engine (:3002)     │
│  /api/tvbox/*  ──────────────┼───────▶│  CMS / JS / Py / JAR 宿主  │
│  /api/admin/*  配置与鉴权      │        │  SQLite: repos/sites/lives │
│  /api/downloads 客户端产物     │        └────────────┬─────────────┘
└───────────────┬──────────────┘                     │
                │                                     │ 可选
        ┌───────▼────────┐                  ┌─────────▼──────────┐
        │  /data (卷)     │                  │ ReDroid Bridge      │
        │  lunatv.db      │                  │ :9966 / :9978       │
        │  tvbox.db       │                  │ 加固 JAR 中转        │
        │  源包 / 登录态    │                  └────────────────────┘
        └────────────────┘
```

- 前端只信任服务端：所有 TVBox 请求由 `/api/tvbox/*` 鉴权后转发给引擎
- 引擎只监听 `127.0.0.1`，不直接暴露到公网
- 两个进程默认跑在同一个容器里，由 `docker/entrypoint.sh` 拉起

---

## 快速开始（Docker，推荐）

要求：Docker 20.10+ 与 Docker Compose v2。

```bash
git clone https://github.com/xivvixen/QuorTV.git
cd QuorTV
cp .env.example .env
# 打开 .env，把 ADMIN_PASSWORD 改成你自己的密码
docker compose up -d --build
```

打开 `http://<主机IP>:3001`，用 `.env` 里的 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录。

- 所有运行数据落在 `./data`：SQLite、源包、网盘登录态。**备份只备份这个目录。**
- 升级：`git pull && docker compose up -d --build`
- 停止：`docker compose down`（数据保留）

### 用现成镜像

```bash
docker run -d --name quortv \
  -p 3001:3001 \
  -v "$PWD/data:/data" \
  -e USERNAME=admin \
  -e PASSWORD='换成你的密码' \
  ghcr.io/xivvixen/quortv:latest
```

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3001` | Web 对外端口（容器内） |
| `USERNAME` / `PASSWORD` | `admin` / - | 首次启动自动创建的 owner 账号 |
| `NEXT_PUBLIC_SITE_NAME` | `QuorTV` | 站点名，写入 PWA manifest 与标题（**构建期**生效） |
| `NEXT_PUBLIC_STORAGE_TYPE` | `sqlite` | `sqlite` 或 `localstorage`（单机试用） |
| `TVBOX_DATA_DIR` | `/data` | 数据目录 |
| `TVBOX_ENGINE_URL` | `http://127.0.0.1:3002` | 引擎地址 |
| `TVBOX_PORT` | `3002` | 引擎端口（与 Web 的 `PORT` 相互独立） |

更多部署细节（反向代理、HTTPS、备份、排障）见 [docs/DEPLOY.md](docs/DEPLOY.md)。

---

## 导入你自己的源

仓库不附带任何源。部署完成后：

1. 登录 → 右上角进入 **管理后台**（`/admin`）
2. 找到 **TVBox 源管理**
3. 粘贴多仓 / 单仓 URL，或上传本地 `.zip` 源包
4. 保存后到 `/sources` 选择站点浏览

支持的源类型与排错方法见 [docs/SOURCES.md](docs/SOURCES.md)。

> 合法性与内容责任由部署者承担；请只接入你有权访问的内容。

---

## 目录结构

```text
QuorTV/
├── web/                    Next.js 14 前端 + API（:3001）
│   ├── src/app/            页面与 API 路由
│   ├── src/lib/            存储、配置、鉴权、TVBox 转发
│   └── start.js            容器内启动脚本（manifest → server → cron）
├── engine/                 零依赖 Node 源引擎（:3002）
│   ├── src/engines/        CMS / JS / Python / JAR 宿主
│   ├── src/lib/            源包解析、DB、JAR 管理、Android 桥接
│   └── test/               离线自检
├── clients/
│   ├── selene/             Flutter 手机 / 桌面端
│   ├── selene-tv/          Android TV 端（Kotlin + Compose for TV，官方 Selene-TV 二次开发）
│   └── tvbox-android-bridge/  ReDroid 加固 JAR 中转（原生 Android）
├── scripts/                开发与运维脚本（E2E、ReDroid）
├── docker/                 entrypoint
├── docs/                   部署 / 源 / 客户端 / 架构 / 发版文档
├── Dockerfile              一体化镜像（web + engine）
└── docker-compose.yml      一键部署
```

**不会进仓库的目录**：`data/`（源包 / 数据库 / 登录态）、`dist/`（构建产物）、`references/`（上游第三方克隆）。见 [.gitignore](.gitignore)。

---

## 本地开发

要求 **Node 24**（必须：SQLite 用的是 `node:sqlite`）与 pnpm 10。

```bash
# 终端 1：源引擎
cd engine
node src/main.js            # :3002，数据默认写到 ../data

# 终端 2：Web
cd web
pnpm install
cat > .env.local <<'EOF'
NEXT_PUBLIC_STORAGE_TYPE=sqlite
NEXT_PUBLIC_SITE_NAME=QuorTV
USERNAME=admin
PASSWORD=change-me
TVBOX_ENGINE_URL=http://127.0.0.1:3002
TVBOX_DATA_DIR=../data
PORT=3001
EOF
pnpm dev                    # http://127.0.0.1:3001
```

### 自检

```bash
# 引擎离线自检（不需要任何线上源；需要 python3 与 zip）
node engine/test/verify-engine.mjs

# Web 全链路 E2E（需要 web+engine 已启动，以及 playwright-core）
npm i -D playwright-core
node scripts/e2e-web.mjs
```

---

## 构建客户端

统一前置：**Flutter 3.38.5**、**JDK 17**（只设 `JAVA_HOME`，不要用 21/25）、Android SDK + NDK。

| 平台 | 命令 | 产物 |
|---|---|---|
| Android 手机 | `cd clients/selene && flutter build apk --release` | `build/app/outputs/flutter-apk/app-release.apk` |
| Android TV | `cd clients/selene-tv && ./gradlew :app:assembleRelease`（**JDK 21**：wrapper 是 Gradle 9.3.1，且 `gradle/gradle-daemon-jvm.properties` 指定 daemon JVM 21；JDK 17 会在配置阶段失败） | `app/build/outputs/apk/release/app-arm64-v8a-release.apk`、`app-armeabi-v7a-release.apk` |
| iOS（未签名） | `flutter build ios --release --no-codesign` | `build/ios/iphoneos/Runner.app` → 打成 `Payload/Runner.app` 的 ipa |
| macOS | `flutter build macos --release` | `build/macos/Build/Products/Release/Selene.app` |
| Linux | `flutter build linux --release` | `build/linux/x64/release/bundle` |
| Windows | `flutter build windows --release` | `build/windows/x64/runner/Release` |
| ReDroid 桥接 | `cd clients/tvbox-android-bridge && gradle assembleRelease`（Gradle 8.7+，仓库未带 wrapper） | `app/build/outputs/apk/release/app-release.apk` |

细节与已知坑（media_kit 的 mimalloc MD5、Windows 的 mpv 7z、Linux 的安装前缀）见 [docs/CLIENTS.md](docs/CLIENTS.md)。

> Android 客户端未配置 `key.properties` 时自动回退 debug 签名，产物可直接安装；iOS 产物为未签名 IPA。想用正式证书，见 [docs/RELEASE.md](docs/RELEASE.md)。

客户端不内置服务器地址：首次启动在登录页填写 `http://<你的服务器>:3001`。

两端客户端的「检查更新」都指向本仓库的 Release（`xivvixen/QuorTV`）：手机/桌面端读 `releases/latest` 拿版本号，TV 端按设备 ABI 选 `QuorTV-TV-<abi>.apk` 下载安装。TV 端与官方 Selene-TV 的包名相同但签名不同，**装之前先卸载官方版**。

把构建好的产物放进 `dist/`（文件名见 `web/src/app/api/downloads/route.ts` 的 `ARTIFACT_META`），后台即可直接分发下载。

---

## CI / 自动发版

| 工作流 | 触发 | 内容 |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | push / PR | Web 构建 + 引擎自检 + Docker 构建（不推送） |
| [`release.yml`](.github/workflows/release.yml) | push tag `v*` 或手动 | 构建全平台客户端 + 推 ghcr 镜像 + 创建 GitHub Release |

发一版：

```bash
git tag v1.0.0
git push origin v1.0.0
```

工作流会产出：

- `QuorTV-android.apk`、`QuorTV-TV-arm64-v8a.apk`、`QuorTV-TV-armeabi-v7a.apk`
- `QuorTV-ios-unsigned.ipa`
- `QuorTV-macos-universal.zip` / `.dmg`（通用：Apple Silicon + Intel）、`QuorTV-macos-intel.zip`（Intel 专用）
- `QuorTV-linux-x64.tar.gz`
- `QuorTV-windows-x64.zip`
- `tvbox-android-bridge.apk`
- 容器镜像 `ghcr.io/xivvixen/quortv`（`latest` + 版本号）

TV 端仓库内已带一份公开测试签名（`clients/selene-tv/key.jks`，alias `lunatv`），CI 用它签名，产物可覆盖升级；手机/桌面/iOS 默认用 debug 证书或未签名（免开发者账号）。手机端要正式签名，在仓库 Secrets 里配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`，详见 [docs/RELEASE.md](docs/RELEASE.md)。

---

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/DEPLOY.md](docs/DEPLOY.md) | 部署、环境变量、HTTPS 反代、备份、排障 |
| [docs/SOURCES.md](docs/SOURCES.md) | 源怎么导入、源包格式、四道验源闸门 |
| [docs/CLIENTS.md](docs/CLIENTS.md) | 七端客户端构建与已知坑 |
| [docs/FEATURE_PARITY.md](docs/FEATURE_PARITY.md) | v1.2.2 全平台客户端功能对齐矩阵、后端接口与验收记录 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 进程、请求链路、数据布局、接口 |
| [docs/RELEASE.md](docs/RELEASE.md) | CI、发版、签名、GHCR |

---

## 安全与隐私

- `.env`、`data/`、`dist/`、`references/`、`local.properties`、`key.properties` 全部在 `.gitignore` 中
- 首次部署**必须**修改 `ADMIN_PASSWORD`
- 建议放在反向代理后并启用 HTTPS；不要把 3002 暴露到公网
- 本仓库不含任何账号、Cookie、订阅或数据库

---

## FAQ

**Q：为什么镜像这么大？**
A：内置 JRE 17 与 Python 3，用来跑 JAR / Python 爬虫。只用 HTTP 源可以自行删掉这两个包。

**Q：启动后什么都没有？**
A：这是空壳设计。去 `/admin` 导入你自己的源。

**Q：下载页是空的？**
A：`/api/downloads` 读的是容器内 `/dist`。把产物放进仓库 `dist/` 后由 compose 挂载，或直接使用 Release 里的文件。

**Q：SQLite 报锁冲突？**
A：默认 WAL + `busy_timeout=5000`。不要把 `data/` 放到 NFS/SMB 上。

**Q：iOS 装不上？**
A：产物是未签名 IPA，需要 TrollStore 或 Sideloadly/AltStore 自签。

**Q：macOS 提示无法验证开发者？**
A：右键「打开」，或 `xattr -dr com.apple.quarantine Selene.app`。

**Q：Windows 缺 dll？**
A：安装 Microsoft Visual C++ 2015-2022 x64 运行库。

**Q：Linux 起不来？**
A：安装 `libmpv2`（Debian/Ubuntu：`apt install libmpv2`）。

---

## 不包含清单

以下内容**永远不在仓库里**，也不应该提 PR 进来：

- 任何片源、直播源、订阅链接、多仓地址
- `data/` 下的数据库、源包、网盘 Cookie / token
- `dist/` 下的构建产物
- `references/` 下的第三方仓库克隆
- 任何真实账号、密码、密钥、内网地址

---

## 许可与致谢

- 本项目沿用上游 **CC BY-NC-SA 4.0**（非商业 + 相同方式共享），见 [LICENSE](LICENSE)。
- Web 端上游：[MoonTechLab/LunaTV](https://github.com/MoonTechLab/LunaTV)
- 客户端上游：[MoonTechLab/Selene](https://github.com/MoonTechLab/Selene)
- TV 客户端上游：[MoonTechLab/Selene-TV](https://github.com/MoonTechLab/Selene-TV)（Kotlin + Compose for TV）
- 源引擎协议参考：[FongMi/TV](https://github.com/FongMi/TV)、[FongMi/CatVodSpider](https://github.com/FongMi/CatVodSpider)
- 播放器：[ArtPlayer](https://github.com/zhw2590582/ArtPlayer)、[hls.js](https://github.com/video-dev/hls.js)

## 免责声明

本项目仅用于技术研究与自建媒体库管理，不提供、不存储、不分发任何视听内容。
部署者需自行确保所接入内容的合法性，并承担由此产生的一切责任。
