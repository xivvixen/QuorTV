// 此文件由 scripts/convert-changelog.js 自动生成
// 请勿手动编辑

export interface ChangelogEntry {
  version: string;
  date: string;
  added: string[];
  changed: string[];
  fixed: string[];
}

export const changelog: ChangelogEntry[] = [
  {
    version: "1.2.7",
    date: "2026-12-07",
    added: [
      "Web 直播页新增 MPEG-TS（rtp2httpd / udpxy / msd_lite 组播转 HTTP 流）原生播放支持：引入 mpegts.js、扩展 /api/live/precheck 识别 video/mp2t，并新增零缓冲流式代理 /api/proxy/stream（换台/离开自动断开上游，避免组播滞留）",
      "引擎新增轻量网页视频嗅探器 engine/src/lib/sniffer.js：Stage 1 支持 CCTV 官方直解与 MacCMS/HTML 直链提取，Stage 2 可选复用无头 Chromium（playwright-core）拦截真实 .m3u8/.mp4 流",
      "引擎 /android-proxy 与 tvbox-android-bridge 补齐 TVBox 客户端内置 do=m3u8 与 do=dnsPic 代理兜底，并清理 tvbox-xg: 等内核前缀",
    ],
    changed: [
      "结合路由器影视 CDN 直连分流 + 引擎代理/嗅探修复后，全量真流复测结果：Web 常规 CMS 源由 8/23 恢复至 18/23（总计 38/47），TVBox 可用站点由 35/360 提升至 158/360（CMS 75、XML 5、PY 2、JAR 76）",
    ],
    fixed: [],
  },
  {
    version: "1.2.6",
    date: "2026-12-07",
    added: [],
    changed: [
      "修正 TVBox 全量真流巡检（使用 home.class、支持 DASH MPD、隔离重测全部 360 站点），线上可用 TVBox 站点从 35 恢复至 107（其中 spider_jar 从 7 恢复至 72）",
    ],
    fixed: [
      "修复 engine/src/lib/android-bridge.js 未按 TVBOX_ANDROID_BRIDGE_URL 自动推导 :9978 代理地址导致 46 个 android-proxy 站点全部 HTTP 500 的问题，并补齐 DASH/HLS 清单内代理地址与 vod_pic 代理地址改写",
      "修复 android-bridge 多清晰度数组（如 B站/课堂 480P/360P）被逗号拼成非法 URL 的问题，以及 detail 按逗号截断 JSON vod_id（导致 360 官源 JSONException）的问题",
      "修复 engine/src/engines/cms.js 解析 cms_xml 缺失 <dl><dd flag> 剧集且旧版 inc/api.php 未优先使用 ac=videolist 的问题",
      "修复 android-bridge 离线状态缓存 8 秒导致桥接恢复后仍误回落桌面 JVM 的问题，并为 tvbox-android-bridge 补齐空 ClassLoader 防崩溃保护、修复 bridge_abi.c JNI 包名与 ReDroid 启动脚本包名",
    ],
  },
  {
    version: "1.2.5",
    date: "2026-12-07",
    added: [
      "引擎巡检（patrol）新增无效源自动屏蔽：连续探活失败 ≥ 6 次自动将站点置为禁用，并在启动巡检时过滤非视频/听歌/配置类站点",
      "Android TV / Flutter / Web 三端统一标题归一化与自动降级搜索：支持中文↔阿拉伯季数（「第二季」↔「第2季」/Season N）、Part 后缀、全半角与标点归一，原标题命中不足时自动按核心片名续搜并优先展示精确匹配与同季合并源",
    ],
    changed: [
      "Web /api/search/ws 接入与引擎一致的非视频站/冷却站/失败探活过滤与同端点去重，CMS 下游与引擎搜索新增垃圾回退结果过滤（防止带空格标题触发整库返回）",
    ],
    fixed: [
      "修复 Android TV 端未展开 tvbox:lazy 懒加载源导致 TVBox 线路测速全失败、详情页集数异常且无法播放的问题，并在播放器与详情页补齐自动展开与 /api/tvbox/play 令牌解析",
      "修复 Android TV 与 Flutter 本地直连搜索模式误请求 tvbox:* 非 HTTP 爬虫源的问题",
      "完成线上 47 个 CMS 采集源与 360 个启用 TVBox 站点真流（#EXTM3U / 206）全量巡检并自动屏蔽全部失效/非视频站点",
    ],
  },
  {
    version: "1.2.4",
    date: "2026-12-03",
    added: [
      "Android TV 首页「继续观看」新增批量删除与一键清空播放记录：支持标题栏进入批量选择模式多选/全选/批量删除、长按菜单快捷进入或清空全部",
    ],
    changed: [],
    fixed: [
      "修复引擎后台巡检（patrol）未按 enabledOnly 过滤导致 2000+ 已禁用/磁力站点污染线路排行，以及 /stats/overview 与 /lines/rank 缺少线路名称导致显示原始 siteId 的问题",
      "修复 TV 端首页进入/退出「继续观看」批量删除模式时的遥控器焦点回弹问题",
    ],
  },
  {
    version: "1.2.3",
    date: "2026-12-03",
    added: [],
    changed: [
      "豆瓣推荐适配：当旧版 recent_hot 接口返回空或异常时，Web / Flutter / Android TV 三端自动降级至 /rexxar/api/v2/{kind}/recommend，并避免空结果写入缓存",
    ],
    fixed: [
      "修复电视/手机/Web 首页「热门电影」「热门剧集」「热门综艺」及电影/剧集/综艺分类页偶发显示加载失败或空白的问题（并修复 movie/recommend 全部标签无 sort 时只返回 8 条的问题）",
    ],
  },
  {
    version: "1.2.2",
    date: "2026-12-02",
    added: [
      "全端 6 平台弹幕聚合：源引擎统一聚合 Bilibili / 腾讯 / 爱奇艺 / 优酷 / 芒果 / 乐视弹幕，Web、Flutter 手机/桌面与 TV 端共享接口、视觉调参及手动搜源选集（TV 保留本地 6 源兜底）",
      "全端片头片尾跳过：接入服务端 doubanId 转 IMDb 与季数解析，支持人工 /api/skipconfigs 与自动跳过 / 浮动按钮模式切换",
      "TV 端补齐单端缺失能力：多账号/多实例切换、修改密码、搜索防抖建议与单条/清空历史、动态自定义分类、多仓订阅线路/夸克网盘/搜当前线路/服务端排行与熔断重置、直播 EPG/心形收藏/重连故障转移、离线缓存剧集海报墙视图与卡顿换源超时设置",
      "Flutter 手机/桌面端新增视频解码硬解/软解开关、修改密码、动态自定义分类、同名跨源播放进度迁移与直播收藏保留播放",
      "Web 端向所有已登录用户开放用户菜单「客户端下载」与 /downloads 页面，并补齐同名跨源播放进度迁移",
    ],
    changed: [
      "放行非管理员登录用户调用 POST /api/tvbox/lines/record 上报线路健康统计；/api/server-config 透出 CustomCategories",
    ],
    fixed: [],
  },
  {
    version: "1.2.1",
    date: "2026-12-02",
    added: [
      "TV 播放器自动换源：当前源播放失败或缓冲 12 秒未起播时，自动按测速排名切到下一个可用源，并提示「已自动切换至 X」",
      "TV 单源进入自动补源：从片库某条线路/播放记录进播放器时，后台按标题聚合搜索补齐全网线路，换源面板与测速随即可用",
      "TV 画面卡顿兜底：连续丢帧过多时自动换源一次，避免一直卡成幻灯片",
    ],
    changed: [],
    fixed: [
      "修复测速优选并发探测 40+ 源时偶发闪退（OkHttp callTimeout 抛 SocketException 未捕获击穿协程）",
    ],
  },
  {
    version: "1.2.0",
    date: "2026-12-01",
    added: [
      "全端弹幕：服务端聚合 B 站弹幕（番剧匹配 + 分集），Web 播放器右上角可开关，TV 与手机端同步上线",
      "全端跳过片头：按豆瓣 imdb 从 IntroDB 取片头/回顾时间段，播放到点自动跳过",
      "线路自动熔断：同一线路连续失败 3 次自动冷却 5–30 分钟（指数退避），搜索与自动选源自动避开熔断线路",
      "源巡检定时任务：每 10 分钟轮转探测 12 条线路并回写健康分，可在数据面板手动触发一轮",
      "观看数据面板 /admin/stats：播放 / 详情成功失败 / 搜索计数、线路健康排行、熔断列表与一键解除",
      "性能预算 CI 门禁：tag 发布前跑 scripts/perf-budget.mjs，接口超预算直接失败并归档 JSON",
    ],
    changed: [
      "Web 端线路排行弹窗直接显示熔断线路并可一键解除",
    ],
    fixed: [],
  },
  {
    version: "1.1.1",
    date: "2026-12-01",
    added: [
      "全端统一新图标（Q 环 + 播放三角），含 Android 自适应图标、iOS/macOS/Windows/Linux、Web favicon 与 TV banner",
      "TV 端「播放时自动预缓存下一集」：边看边下，看完即点即播，可在缓存设置里关闭",
      "三端「线路排行」入口：TV 片库首项、手机片库头部、Web 多仓片库头部，展示成功率 / 耗时 / 播放次数 / 综合分",
      "源引擎详情响应缓存 90 秒，重复打开同一个影片更快",
    ],
    changed: [
      "线路排行按服务端统计加权排序，搜索与自动选源优先高分线路",
    ],
    fixed: [
      "TV 离线缓存播放报「此源播放失败 / Malformed URL」：本地路径改走 file:// + DefaultDataSource",
      "登录地址只填 IP:端口（无 http://）时首页「继续观看 / 我的收藏」加载失败",
      "自动预缓存失败的条目不再留在下载列表里",
      "窄屏（720p）下载页标题与顶栏重叠、顶栏 tab 折行",
      "片库切换仓库后线路与海报墙不刷新、仓库行到最右侧按右键无响应",
    ],
  },
  {
    version: "1.1.0",
    date: "2026-11-30",
    added: [
      "改名 QuorTV，客户端包名统一为 com.quortv.app / com.quortv.tv / com.quortv.bridge，可与上游版本同机共存",
      "TV 端片库：仓库 / 线路 / 分类三行筛选 + 海报网格，支持本地快照秒开与「⟳ 刷新」",
      "线路优选（类 OpenClash Smart）：按成功率 / 起播耗时 / 偏好计数 / 新鲜度加权，搜索结果与自动选线优先快而常用的线路",
      "源引擎 home / category 响应缓存（5 分钟 / 3 分钟，支持 nocache 强制刷新）",
    ],
    changed: [
      "横向筛选条跟随焦点滚动：TV 端遥控器到右边缘不再卡住，Web 端支持 Shift+滚轮与鼠标拖拽",
    ],
    fixed: [
      "登录页方向键无法在输入框之间移动（TCL / 雷鸟输入法激活时不触发布局遍历）",
      "已保存的服务器地址缺少 http:// 时，登录 cookie 刷新失败导致「继续观看 / 我的收藏」加载失败",
      "TV 片库切换仓库后海报墙、线路、分类不刷新",
    ],
  },

  {
    version: "100.1.3",
    date: "2026-05-28",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复首页热门电影、热门剧集、热门综艺在番剧接口失败时一并空白的问题",
    "番剧日历改为通过服务端代理请求，规避 bgm.tv 的 CORS 限制"
    ]
  },
  {
    version: "100.1.2",
    date: "2026-03-15",
    added: [
      // 无新增内容
    ],
    changed: [
    "移除豆瓣图片代理中的「直连」和「豆瓣官方精品 CDN」选项，历史数据自动兼容为服务器代理"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "100.1.1",
    date: "2026-02-27",
    added: [
      // 无新增内容
    ],
    changed: [
    "搜索页使用虚拟滚动，优化滚动性能"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "100.1.0",
    date: "2026-02-27",
    added: [
    "管理面板新增开关支持关闭网页直播"
    ],
    changed: [
    "优化用户数据存储结构，加速数据获取",
    "用户密码加盐存储",
    "新增数据自动迁移"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "100.0.3",
    date: "2025-10-27",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复 webkit 下播放器控件的展示 bug"
    ]
  },
  {
    version: "100.0.2",
    date: "2025-10-23",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复 /api/search/resources 接口越权问题"
    ]
  },
  {
    version: "100.0.1",
    date: "2025-09-25",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复错误的环境变量 ADMIN_USERNAME",
    "修复 bangumi 数据中没有图片导致首页崩溃问题"
    ]
  },
  {
    version: "100.0.0",
    date: "2025-08-26",
    added: [
    "新增对 SITE_BASE 环境变量的支持，解决 m3u8 重写时 base url 错误的问题"
    ],
    changed: [
    "移除授权相关逻辑",
    "移除代码混淆",
    "移除 melody-cdn-sharon"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "4.3.0",
    date: "2025-08-26",
    added: [
    "支持将 IPTV 频道添加到收藏中"
    ],
    changed: [
    "禁用 flv 直播，仅支持 m3u8 直播",
    "降低代理 ts 分片的内存占用"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "4.2.1",
    date: "2025-08-26",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复直播源加载失败或离开页面后依然无限加载的问题"
    ]
  },
  {
    version: "4.2.0",
    date: "2025-08-26",
    added: [
    "支持 flv 直播和直播地址解析到 mp4 的处理",
    "增加直播台标的 proxy 以防止 cors",
    "支持播放页选集分组的滚动翻页"
    ],
    changed: [
    "管理后台页面的按钮增加加载中的 UI"
    ],
    fixed: [
    "/api/proxy/m3u8 仅对 m3u8 内容反序列化，降低内存和 CPU 消耗"
    ]
  },
  {
    version: "4.1.1",
    date: "2025-08-25",
    added: [
      // 无新增内容
    ],
    changed: [
    "增加对 url-tvg 和多 epg url 的支持"
    ],
    fixed: [
    "修复 epg 数据清洗中去重叠逻辑未考虑日期导致的问题"
    ]
  },
  {
    version: "4.1.0",
    date: "2025-08-24",
    added: [
    "解析 m3u 自带的 epg 和自定义 epg，增加今日节目单"
    ],
    changed: [
    "直播源数据刷新改为并发刷新"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "4.0.0",
    date: "2025-08-24",
    added: [
    "增加 iptv 订阅和播放功能"
    ],
    changed: [
    "搜索页面视频卡片移动端/右键菜单添加豆瓣链接",
    "搜索建议遵循色情过滤"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "3.2.1",
    date: "2025-08-22",
    added: [
      // 无新增内容
    ],
    changed: [
    "新增色色过滤分类",
    "调整搜索建议框层级"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "3.2.0",
    date: "2025-08-22",
    added: [
    "视频源管理支持批量启用、禁用、删除",
    "用户管理支持批量设置用户组",
    "视频卡片右键/长按菜单新增新标签页播放"
    ],
    changed: [
    "视频卡片移动端 hover 时仅保留播放按钮",
    "微调管理页面 UI 和视频卡片右键/长按菜单中的收藏样式"
    ],
    fixed: [
    "修复了搜索栏 enter 键自动选中第一个建议项的问题"
    ]
  },
  {
    version: "3.1.2",
    date: "2025-08-22",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复移动端卡片无法点击的问题"
    ]
  },
  {
    version: "3.1.1",
    date: "2025-08-21",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复了视频卡片 hover 的非播放按钮点击后进入播放页的问题"
    ]
  },
  {
    version: "3.1.0",
    date: "2025-08-21",
    added: [
    "增加用户组管理和用户组播放源限制",
    "增加管理面板视频源有效性检查",
    "搜索栏增加一键删除按钮"
    ],
    changed: [
    "放宽授权心跳对于网络问题的判断标准",
    "统一管理面板弹窗使用 createPortal",
    "VideoCard 允许移动端响应 hover 事件",
    "移动端布局 header 常驻，搜索按钮移动到 header 右侧",
    "调大搜索接口超时时间"
    ],
    fixed: [
    "修复 bangumi 返回的整数评分无小数导致 UI 不对齐的问题"
    ]
  },
  {
    version: "3.0.2",
    date: "2025-08-20",
    added: [
      // 无新增内容
    ],
    changed: [
    "优化机器码生成逻辑"
    ],
    fixed: [
    "修复 redis url 不支持 rediss 协议的问题"
    ]
  },
  {
    version: "3.0.1",
    date: "2025-08-20",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复授权初始化错误"
    ]
  },
  {
    version: "3.0.0",
    date: "2025-08-20",
    added: [
    "防盗卖加固",
    "支持自定义用户可用视频源"
    ],
    changed: [
    "右键视频卡片可弹出操作菜单"
    ],
    fixed: [
    "过滤掉集数为 0 的搜索结果"
    ]
  },
  {
    version: "2.7.1",
    date: "2025-08-17",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复 iOS 下版本面板可穿透滚动背景的问题"
    ]
  },
  {
    version: "2.7.0",
    date: "2025-08-17",
    added: [
    "视频卡片新增移动端操作面板，优化触控屏操作体验"
    ],
    changed: [
    "优化集数标题的匹配和展示逻辑"
    ],
    fixed: [
    "修复设置面板和修改密码面板背景可被拖动的问题"
    ]
  },
  {
    version: "2.6.0",
    date: "2025-08-17",
    added: [
    "新增搜索流式输出接口，并设置流式搜索为默认搜索接口，优化搜索体验",
    "新增源站搜索结果内存缓存，粒度为源站+关键词+页数，缓存 10 分钟",
    "新增豆瓣 CDN provided by @JohnsonRan"
    ],
    changed: [
    "搜索结果默认为无排序状态，不再默认按照年份排序",
    "常规搜索接口无结果时，不再设置响应的缓存头",
    "移除豆瓣数据源中的 cors-anywhere 方式"
    ],
    fixed: [
    "数据导出时导出站长密码，保证迁移到新账户时原站长用户可正常登录",
    "聚合卡片优化移动端源信息展示"
    ]
  },
  {
    version: "2.4.1",
    date: "2025-08-15",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "对导入和 db 读取的配置文件做自检，防止 USERNAME 修改导致用户状态异常"
    ]
  },
  {
    version: "2.4.0",
    date: "2025-08-15",
    added: [
    "支持 kvrocks 存储（持久化 kv 存储）"
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复搜索结果排序不稳定的问题",
    "导入数据时同时更新内存缓存的管理员配置"
    ]
  },
  {
    version: "2.3.0",
    date: "2025-08-15",
    added: [
    "支持站长导入导出整站数据"
    ],
    changed: [
    "仅允许站长操作配置文件",
    "微调搜索结果过滤面板的移动端样式"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "2.2.1",
    date: "2025-08-14",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复了筛选 panel 打开时滚动页面 panel 不跟随的问题"
    ]
  },
  {
    version: "2.2.0",
    date: "2025-08-14",
    added: [
    "搜索结果支持按播放源、标题和年份筛选，支持按年份排序",
    "搜索界面视频卡片展示年份信息，聚合卡片展示播放源"
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复 /api/search/resources 返回空的问题",
    "修复 upstash 实例无法编辑自定义分类的问题"
    ]
  },
  {
    version: "2.1.0",
    date: "2025-08-13",
    added: [
    "支持通过订阅获取配置文件"
    ],
    changed: [
    "微调部分文案和 UI",
    "删除部分无用代码"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "2.0.1",
    date: "2025-08-13",
    added: [
      // 无新增内容
    ],
    changed: [
    "版本检查和变更日志请求 Github"
    ],
    fixed: [
    "微调管理面板样式"
    ]
  },
  {
    version: "2.0.0",
    date: "2025-08-13",
    added: [
    "支持配置文件在线配置和编辑",
    "搜索页搜索框实时联想",
    "去除对 localstorage 模式的支持"
    ],
    changed: [
    "播放记录删除按钮改为垃圾桶图标以消除歧义"
    ],
    fixed: [
    "限制设置面板的最大长度，防止超出视口"
    ]
  },
  {
    version: "1.1.1",
    date: "2025-08-12",
    added: [
      // 无新增内容
    ],
    changed: [
    "修正 zwei 提供的 cors proxy 地址",
    "移除废弃代码"
    ],
    fixed: [
    "[运维] docker workflow release 日期使用东八区日期"
    ]
  },
  {
    version: "1.1.0",
    date: "2025-08-12",
    added: [
    "每日新番放送功能，展示每日新番放送的番剧"
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复远程 CHANGELOG 无法提取变更内容的问题"
    ]
  },
  {
    version: "1.0.5",
    date: "2025-08-12",
    added: [
      // 无新增内容
    ],
    changed: [
    "实现基于 Git 标签的自动 Release 工作流"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "1.0.4",
    date: "2025-08-11",
    added: [
    "优化版本管理工作流，实现单点修改"
    ],
    changed: [
    "版本号现在从 CHANGELOG 自动提取，无需手动维护 VERSION.txt"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "1.0.3",
    date: "2025-08-11",
    added: [
      // 无新增内容
    ],
    changed: [
    "升级播放器 Artplayer 至版本 5.2.5"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "1.0.2",
    date: "2025-08-11",
    added: [
      // 无新增内容
    ],
    changed: [
    "版本号比较机制恢复为数字比较，仅当最新版本大于本地版本时才认为有更新",
    "[运维] 自动替换 version.ts 中的版本号为 VERSION.txt 中的版本号"
    ],
    fixed: [
      // 无修复内容
    ]
  },
  {
    version: "1.0.1",
    date: "2025-08-11",
    added: [
      // 无新增内容
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
    "修复版本检查功能，只要与最新版本号不一致即认为有更新"
    ]
  },
  {
    version: "1.0.0",
    date: "2025-08-10",
    added: [
    "基于 Semantic Versioning 的版本号机制",
    "版本信息面板，展示本地变更日志和远程更新日志"
    ],
    changed: [
      // 无变更内容
    ],
    fixed: [
      // 无修复内容
    ]
  }
];

export default changelog;
