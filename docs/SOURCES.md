# 源接入指南

> 本仓库**不附带任何源**。下面只讲「怎么把你自己的源接进来」和「接进来为什么不工作」。

## 1. 空壳的含义

首次部署后：

- `/sources` 显示「当前为空壳状态」
- `/api/tvbox/repos` 返回空数组
- `data/tvbox.db` 里 `repos` / `sites` 表为空

这是预期行为。导入源之后才会出现内容。

## 2. 三种导入方式

进入 `/admin` → **TVBox 源管理**：

| 方式 | 输入 | 适用 |
|---|---|---|
| 多仓 URL | 一个返回仓库列表的 JSON/TXT | 常见「多仓」分发地址 |
| 单仓 URL | 一个标准 TVBox `config.json` | 单站点或自建 |
| 本地 zip | 打包好的源包 | 离线、私有、需要带 js/py/jar |

导入后引擎会：

1. 下载并解析（支持带注释的 JSON、图片隐写 `**` + Base64、多仓展开）
2. 写入 `repos` / `sites`
3. 对每个站点做一次探活，失败的站点标记但保留

## 3. 本地源包格式

```text
my-pack.zip
├── config.json          # 必须
├── js/
│   └── demo.js          # drpy / FongMi 风格 JS 爬虫
├── py/
│   └── demo.py          # Python 爬虫
└── spider.jar           # JVM 爬虫（可选）
```

`config.json` 最小示例：

```json
{
  "sites": [
    { "key": "demo_js", "name": "演示JS", "type": 3, "api": "./js/demo.js", "searchable": 1, "quickSearch": 1 },
    { "key": "demo_py", "name": "演示Py", "type": 3, "api": "./py/demo.py", "searchable": 1, "quickSearch": 1 },
    { "key": "demo_jar", "name": "演示Jar", "type": 3, "api": "csp_DemoSpider", "jar": "./spider.jar", "searchable": 1 }
  ]
}
```

JS 爬虫导出函数：`home / category / detail / search / play`（返回 JSON 字符串）。
Python 爬虫实现 `Spider` 类：`homeContent / categoryContent / detailContent / searchContent / playerContent`。
JAR 爬虫需继承 CatVod 的 `Spider`，入口类名写在 `api`。

## 4. 验源的四道闸门

按顺序判，任何一道不过就不是「源坏了」，而是「这条源不可用」：

1. **能连**：`curl -A "Mozilla/5.0" <api>` 返回 200 且是 JSON/文本，不是 WAF 页面
2. **出分类**：`?ac=list` 能拿到 `class` 数组
3. **真分页**：`?ac=videolist&t=<tid>&pg=2` 的 `list` 与第 1 页不同
4. **可播**：`?ac=detail&ids=<id>` 里的 `vod_play_url` 能切出 `m3u8`，并且 `curl` 该 m3u8 是 `#EXTM3U`

常见误判：

- **curl 默认 UA 被 WAF 拦**：一定要带浏览器 UA
- **用 search 判活**：很多站关搜索但分类正常，search 空不代表源死
- **猜 tid**：分类 id 必须从 `ac=list` 读，不能按顺序猜
- **聚合分类返回空**：有些多仓的「聚合」分类本身是空的，要切到具体站点

## 5. 网盘源

百度 / 阿里 / 夸克 / UC 等需要登录态：

- 登录态存放在 `data/panauth/*.json`
- 后台有对应的扫码/授权入口
- 这些文件**绝不要提交到仓库**

## 6. 加固 JAR（可选）

部分 JAR 带 `assets/*guard_v8.so` 原生壳，普通 JVM 跑不了，需要 ReDroid 中转：

```bash
cd scripts/redroid
docker compose up -d
bash setup-redroid-bridge.sh 127.0.0.1:5555
```

然后在引擎环境里设置 `TVBOX_ANDROID_BRIDGE_URL=http://<宿主机>:9966`。
细节见 [scripts/redroid/README.md](../scripts/redroid/README.md)。

## 7. 源失效了怎么办

- 后台单独停用站点，不要删整个仓库（下次还能恢复）
- 多仓地址经常整仓迁移，优先换仓而不是逐站修
- 播放失败先看是「详情没有 play_url」还是「m3u8 403」：前者是源的问题，后者是防盗链/UA/Referer 的问题
