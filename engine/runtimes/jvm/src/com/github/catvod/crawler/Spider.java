package com.github.catvod.crawler;
import java.util.*;
/**
 * TVBox catvod Spider 抽象基类 stub。
 * 真实 TVBox spider jar 经 proguard 后通常不打包这些类，由宿主提供（ARCHITECTURE §5.3）。
 * 这里给出宽松签名，覆盖 FongMi / 原版 catvod 常见的多种重载。
 * 注：dex2jar 转出的 dex spider 会 invoke-super init(Landroid/content/Context;Ljava/lang/String;)V，
 * 必须提供这个精确签名，否则 NoSuchMethodError 会打断整个 init 链路。
 */
public abstract class Spider {
    public void init(Object context, String extend) {}
    public void init(android.content.Context context, String extend) {}
    public void init(String extend) {}
    public void init() {}
    public String homeContent(boolean filter) { return ""; }
    public String homeVideoContent() { return ""; }
    public String categoryContent(String tid, boolean filter, HashMap<String,String> extend) { return ""; }
    public String categoryContent(String tid, String pg, boolean filter, HashMap<String,String> extend) { return ""; }
    public String detailContent(List<String> ids) { return ""; }
    public String searchContent(String key, boolean quick) { return ""; }
    public String searchContent(String key, String pg) { return ""; }
    public String playerContent(String flag, String id, List<String> vipFlags) { return ""; }
    public String playerContent(String flag, String id, Object vipFlags) { return ""; }
    public boolean manualVideoCheck() { return false; }
    public boolean isVideoFormat(String url) {
        if (url == null) return false;
        String u = url.toLowerCase();
        return u.contains(".m3u8") || u.contains(".mp4") || u.contains(".flv") || u.contains(".mkv");
    }
    public String getName() { return getClass().getSimpleName(); }
}
