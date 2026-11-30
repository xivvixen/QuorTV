# 部署与运维

## 1. 最低要求

| 项 | 要求 |
|---|---|
| Docker | 20.10+ |
| Docker Compose | v2（`docker compose`） |
| 内存 | 1 GB 起（跑 JAR 爬虫建议 2 GB） |
| 磁盘 | 镜像约 700 MB + `data/`（源包与数据库） |
| 架构 | linux/amd64、linux/arm64 |

## 2. 标准部署

```bash
git clone https://github.com/xivvixen/LunaTV-Box.git
cd LunaTV-Box
cp .env.example .env
vi .env                      # 必改 ADMIN_PASSWORD
docker compose up -d --build
docker compose logs -f
```

首启会创建：

- `./data/lunatv.db`：用户、收藏、播放记录、搜索历史、跳过配置
- `./data/tvbox.db`：仓库、站点、直播源

访问 `http://<IP>:3001`。

## 3. 环境变量

| 变量 | 默认 | 何时生效 | 说明 |
|---|---|---|---|
| `PORT` | 3001 | 运行期 | Web 端口（容器内） |
| `USERNAME` | admin | 运行期 | owner 用户名 |
| `PASSWORD` | - | 运行期 | owner 密码；改完重启容器生效 |
| `NEXT_PUBLIC_SITE_NAME` | LunaTV-Box | **构建期** | 站点名；改了要 `--build` |
| `NEXT_PUBLIC_STORAGE_TYPE` | sqlite | **构建期** | `sqlite` / `localstorage` |
| `TVBOX_DATA_DIR` | /data | 运行期 | 数据目录 |
| `TVBOX_ENGINE_URL` | http://127.0.0.1:3002 | 运行期 | 引擎地址 |
| `TVBOX_PORT` | 3002 | 运行期 | 引擎端口 |
| `TVBOX_JAVA` / `TVBOX_PY` | 自动探测 | 运行期 | 指定 java / python3 路径 |
| `TVBOX_ANDROID_BRIDGE_URL` | http://127.0.0.1:9966 | 运行期 | ReDroid 加固 JAR 中转 |
| `TVBOX_VERBOSE` | - | 运行期 | 引擎详细日志 |

> `NEXT_PUBLIC_*` 会被内联到前端 bundle，属于**构建期**变量；改完必须重建镜像。

## 4. 反向代理（可选，但建议）

### Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name tv.example.com;

  ssl_certificate     /etc/ssl/fullchain.pem;
  ssl_certificate_key /etc/ssl/privkey.pem;

  client_max_body_size 200m;   # 上传源包

  location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # SSE / 流式响应必须关缓冲，否则进度条与搜索会「卡住」
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
  }
}
```

### Caddy

```caddy
tv.example.com {
  encode gzip
  reverse_proxy 127.0.0.1:3001 {
    flush_interval -1
  }
}
```

> 不要把 3002（引擎）暴露到公网：它没有鉴权，只有 Web 层做鉴权。

## 5. 备份与恢复

只备份 `data/`：

```bash
# 备份（SQLite 建议先停容器，或用 .backup）
docker compose stop
tar czf lunatv-data-$(date +%F).tgz data/
docker compose start

# 恢复
docker compose down
mv data data.bak.$(date +%s)
tar xzf lunatv-data-2026-01-01.tgz
docker compose up -d
```

不要用 `cp` 拷贝正在写入的 `*.db`（WAL 模式下会拿到不一致快照）。

## 6. 升级与回滚

```bash
git pull
docker compose up -d --build     # 重建镜像
```

回滚：

```bash
git checkout <上一个 tag>
docker compose up -d --build
```

数据库结构只做向后兼容的增量建表；如遇不兼容变更，先在 Release Notes 里看迁移说明。

## 7. 排障

| 现象 | 排查 |
|---|---|
| 容器起不来 | `docker compose logs --tail=200`；注意 3001/3002 是否被占用 |
| 页面打开但接口 502 | 引擎没起来：`docker exec lunatv-box curl -s localhost:3002/health` |
| 构建卡在 `pnpm install --frozen-lockfile` | `web/pnpm-lock.yaml` 与 `package.json` 不一致；本地 `cd web && pnpm install` 后提交 lockfile |
| 上传源包失败 | 反代的 `client_max_body_size` 太小 |
| 搜索很慢/超时 | 源站本身慢；后台停用失效站点，或调低并发 |
| `database is locked` | `data/` 放到了 NFS/SMB；改回本地磁盘 |
| 改了站点名没变 | `NEXT_PUBLIC_SITE_NAME` 是构建期变量，需要 `--build` |
| 下载页为空 | `dist/` 没挂载或没有产物 |

## 8. 以非 root 运行（可选）

镜像默认以 root 启动（方便绑定 `./data`）。如需降权：

```yaml
services:
  lunatv-box:
    user: "1000:1000"
```

并确保宿主机 `data/` 对 1000 可写。
