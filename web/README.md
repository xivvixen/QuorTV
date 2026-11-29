# web —— LunaTV-Box 前端

这里是 LunaTV-Box 的 Web 端（Next.js 14 App Router），负责页面、鉴权、管理后台，以及把播放请求转发给源引擎。

- 完整部署与使用说明见仓库根目录的 [README.md](../README.md)
- 架构与接口见 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- 源怎么导入见 [docs/SOURCES.md](../docs/SOURCES.md)

## 本地开发

```bash
# 1) 起引擎（另一个终端，仓库根目录）
node engine/src/main.js

# 2) 起 Web
cd web
cp ../.env.example .env.local     # 至少改 PASSWORD
pnpm install
pnpm dev                          # http://localhost:3000
```

要求 Node 24（`node:sqlite`）。数据默认落在仓库根目录 `data/`。

## 与上游的差异

本目录基于 [MoonTechLab/LunaTV](https://github.com/MoonTechLab/LunaTV) 二次开发，主要改动：

- 移除 Redis / Cloudflare / Upstash 等外部存储分支，只保留 SQLite 与 localstorage
- 数据目录可配置，不再硬编码绝对路径
- 新增 TVBox 源管理与多客户端产物分发页面
- 不内置任何源、订阅或第三方登录态

## 许可

沿用上游 CC BY-NC-SA 4.0，见根目录 [LICENSE](../LICENSE)。
