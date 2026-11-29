# 架构说明

## 1. 进程与端口

| 进程 | 端口 | 绑定 | 职责 |
|---|---|---|---|
| Next.js (`web`) | 3001 | `0.0.0.0` | 页面、鉴权、管理 API、TVBox 请求转发、客户端产物分发 |
| 源引擎 (`engine`) | 3002 | `127.0.0.1` | 仓库/站点管理、四类爬虫执行、代理与网盘解析 |
| ReDroid Bridge（可选） | 9966 / 9978 | 局域网 | 加固 JAR 中转 |

容器内由 `docker/entrypoint.sh` 先起引擎、探活 `/health`，再起 `start.js`。

## 2. 请求链路

```text
浏览器
  └─ GET /api/tvbox/home?site=xxx
       ├─ 校验 cookie 会话（getAuthInfoFromCookie）
       ├─ 站点范围校验（SITE_SCOPED_ENDPOINTS: home/category/detail/play）
       ├─ 管理端点校验（ADMIN_ONLY_PREFIXES: repos/sites/probe/pan/lives）
       └─ fetch http://127.0.0.1:3002/home?site=xxx
            └─ 引擎按 site.type 选宿主：cms / spider_js / spider_py / spider_jar
```

前端永远不直连引擎：引擎没有鉴权，只有 Web 层做会话与权限判断。

## 3. 数据布局

```text
/data
├── lunatv.db        # Web 侧：users / play_records / favorites / search_history / skip_configs / kv
├── tvbox.db         # 引擎侧：repos / sites / lives / kv
├── packs/           # 导入的源包（解压后）
├── jars/            # JAR 爬虫与缓存
└── panauth/         # 网盘登录态（aliyun/baidu/quark/uc/sessions）
```

两个库都是 SQLite + WAL，连接在进程内单例复用（`Symbol.for` 挂在 global 上，避免 Next dev 热重载重复打开）。

## 4. 关键模块

| 文件 | 作用 |
|---|---|
| `web/src/lib/db.ts` | 存储适配器选择：sqlite / localstorage |
| `web/src/lib/sqlite.db.ts` | Node 24 `node:sqlite` 实现，懒加载 + 建表 |
| `web/src/lib/config.ts` | 配置合并（api_site / custom_category / lives）与 5 分钟缓存 |
| `web/src/lib/tvbox.ts` | 引擎 URL 解析 |
| `web/src/app/api/tvbox/[...path]/route.ts` | 鉴权 + 转发 + 管理端点白名单 |
| `web/src/app/api/downloads/route.ts` | 读 `/dist` 并附带平台文案 |
| `engine/src/main.js` | HTTP 路由、CORS、优雅退出 |
| `engine/src/lib/db.js` | 引擎侧 SQLite 与数据目录解析 |
| `engine/src/lib/tvbox-loader.js` | 多仓/单仓/图片隐写/压缩包解析 |
| `engine/src/engines/*` | 四类爬虫宿主 |
| `engine/src/lib/jar-manager.js` | JAR 识别、加固壳检测、dex 处理 |
| `engine/src/lib/android-bridge.js` | 与 ReDroid Bridge 通信 |

## 5. 鉴权模型

- 登录：`/api/login`
  - `STORAGE_TYPE=localstorage`：只比对环境变量 `PASSWORD`，无多用户
  - `STORAGE_TYPE=sqlite`：`USERNAME`/`PASSWORD` 命中即 owner；其他用户查库校验
- 会话：HttpOnly cookie，签名密钥由服务端生成/保存
- 权限：owner 可进 `/admin`；普通用户只能浏览与使用自己的收藏/记录

## 6. 引擎协议

统一响应信封：

```json
{ "ok": true, "data": {}, "error": null, "ms": 12 }
```

主要路由：

```text
GET  /health
GET  /home?site=KEY
GET  /category?site=KEY&tid=..&pg=..
GET  /detail?site=KEY&id=..
GET  /search?sites=K1,K2&wd=..
GET  /play?site=KEY&id=..&ep=..
GET  /proxy?url=..            # m3u8 / 图片代理
POST /repos/import            # { url, name, expandFirst }
POST /repos/upload            # { filename, name, base64 }
GET  /repos  /sites  /lives
POST /probe                   # { repo_id }
```

## 7. 扩展点

- 新增爬虫类型：在 `engine/src/engines/` 加宿主，并在 `engine/src/lib/site-type.js`（或等价映射）注册
- 新增存储后端：实现 `IStorage`（见 `web/src/lib/types.ts`），在 `db.ts` 注册
- 新增客户端产物：放到 `dist/` 并在 `ARTIFACT_META` 加元数据
