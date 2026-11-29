package com.webtv.host;
import java.io.*;
import java.lang.reflect.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.jar.*;
import java.util.regex.*;

/**
 * spider-host.jar 主类 —— TVBox .jar 爬虫宿主（契约 §5.2 / §5.3）
 *
 * stdin 每行一个 JSON 请求 -> stdout 每行一个 JSON 响应；所有日志走 stderr。
 * 纯 JDK 实现，无第三方依赖；lib/*.jar 只是给真实 spider 的可选兼容层。
 *
 * 请求: {"id":1,"action":"home","site":{"key":"x","jar":"...","ext":"csp_Xxx"},"args":{...}}
 * 响应: {"id":1,"ok":true,"data":{}} / {"id":1,"ok":false,"error":{"code":"ENGINE_ERROR","message":"..."}}
 */
public final class SpiderHost {
    private static final String ROOT = System.getProperty("webtv.root", new File("").getAbsolutePath());
    private static final File CACHE_DIR = new File(ROOT, "runtimes/jvm/cache");
    private static final android.app.Application APP_CONTEXT = new android.app.Application();
    private static final Pattern MEDIA_RE = Pattern.compile("\\.(m3u8|mp4|flv|mkv|avi|ts)(\\?|#|$)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SPLIT_RE = Pattern.compile("\\$\\$\\$|\\$\\$|\\|\\|\\|");
    private static final Map<String, Entry> ENTRIES = new HashMap<String, Entry>();

    public static void log(String s) { System.err.println("[jar-host] " + s); System.err.flush(); }

    public static void main(String[] args) {
        log("start pid=" + ProcessHandle.current().pid() + " java=" + System.getProperty("java.version") + " root=" + ROOT);
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8));
        PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, java.nio.charset.StandardCharsets.UTF_8), true);
        String line;
        try {
            while ((line = in.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                Map<String,Object> resp;
                Object rid = null;
                try {
                    Map<String,Object> req = Json.obj(Json.parse(line));
                    rid = req.get("id");
                    resp = handle(req);
                } catch (Throwable t) {
                    resp = Json.map("id", rid, "ok", false,
                        "error", Json.map("code", "ENGINE_ERROR", "message", shortErr(t)));
                    log("fatal: " + shortErr(t));
                }
                try { out.println(Json.write(resp)); }
                catch (Throwable t) { out.println("{\"id\":null,\"ok\":false,\"error\":{\"code\":\"ENGINE_ERROR\",\"message\":\"serialize failed\"}}"); }
            }
        } catch (IOException e) { log("stdin read failed: " + e); }
        log("exit");
    }

    static String shortErr(Throwable t) {
        String m = t.getMessage();
        return t.getClass().getSimpleName() + ": " + (m == null ? "" : m);
    }

    // ------------------------------------------------------------------ dispatch
    static Map<String,Object> handle(Map<String,Object> req) {
        Object rid = req.get("id");
        String action = Json.str(req.get("action"));
        try {
            Map<String,Object> site = Json.obj(req.get("site"));
            Map<String,Object> args = Json.obj(req.get("args"));
            Object data;
            if ("init".equals(action)) data = actInit(site);
            else if ("home".equals(action)) data = actHome(site, args);
            else if ("category".equals(action)) data = actCategory(site, args);
            else if ("detail".equals(action)) data = actDetail(site, args);
            else if ("search".equals(action)) data = actSearch(site, args);
            else if ("play".equals(action)) data = actPlay(site, args);
            else return Json.map("id", rid, "ok", false,
                "error", Json.map("code", "BAD_REQUEST", "message", "未知 action: " + action));
            return Json.map("id", rid, "ok", true, "data", data);
        } catch (Throwable t) {
            log("action=" + action + " 失败: " + shortErr(t));
            StringWriter sw = new StringWriter(); t.printStackTrace(new PrintWriter(sw));
            log(sw.toString());
            return Json.map("id", rid, "ok", false,
                "error", Json.map("code", "ENGINE_ERROR", "message", shortErr(t)));
        }
    }

    // ------------------------------------------------------------------ 加载 spider jar
    static final class Entry {
        Class<?> cls; Object obj; ClassLoader loader; String file; String kind;
    }

    static String safeKey(String s) { return s.replaceAll("[^A-Za-z0-9._~-]", "_"); }

    static File resolveJar(Map<String,Object> site) throws Exception {
        String jar = Json.str(site.get("jar")).trim();
        if (jar.isEmpty()) {
            String ext = Json.str(site.get("ext")).trim();
            if (ext.toLowerCase().endsWith(".jar")) jar = ext;
        }
        if (jar.isEmpty()) throw new IllegalArgumentException("site.jar 为空：jar 引擎需要 jar 指向 .jar 文件（URL 或本地路径）");
        if (jar.startsWith("file://")) {
            File f = new File(URLDecoder.decode(jar.substring(7), "UTF-8"));
            if (!f.isFile()) throw new IllegalArgumentException("file:// 路径不存在: " + f);
            return f.getAbsoluteFile();
        }
        if (!jar.matches("(?i)^https?://.*")) {
            File f = new File(jar);
            if (!f.isFile()) f = new File(ROOT, jar);
            if (!f.isFile()) throw new IllegalArgumentException("jar 既不是 URL 也不是本地文件: " + jar);
            return f.getAbsoluteFile();
        }
        if (!CACHE_DIR.isDirectory()) CACHE_DIR.mkdirs();
        String key = safeKey(Json.str(site.get("key")));
        if (key.isEmpty()) key = "x";
        File dest = new File(CACHE_DIR, key + ".jar");
        File meta = new File(CACHE_DIR, key + ".meta");
        if (dest.isFile() && meta.isFile()) {
            try {
                String old = new String(Files.readAllBytes(meta.toPath()), "UTF-8").trim();
                if (old.equals(jar)) return dest;
            } catch (Exception e) {}
        }
        Map<String,String> headers = new LinkedHashMap<String,String>();
        for (Map.Entry<String,Object> e : Json.obj(site.get("headers")).entrySet())
            headers.put(e.getKey(), Json.str(e.getValue()));
        String ref = Json.str(site.get("referer"));
        String ua = Json.str(site.get("ua"));
        if (!ref.isEmpty() && !containsKey(headers, "Referer")) headers.put("Referer", ref);
        if (!ua.isEmpty()) headers.put("User-Agent", ua);
        Http.Resp r = Http.fetch(jar, headers, "GET", null, 30000);
        if (r.code >= 400 || r.body.length == 0) throw new IOException("下载 jar 失败 HTTP " + r.code + ": " + jar);
        Files.write(dest.toPath(), r.body);
        Files.write(meta.toPath(), jar.getBytes("UTF-8"));
        log("下载 jar " + jar + " -> " + dest + " (" + r.body.length + "B)");
        return dest;
    }

    static boolean containsKey(Map<String,String> m, String k) {
        for (String x : m.keySet()) if (x.equalsIgnoreCase(k)) return true; return false;
    }

    static Entry loadEntry(Map<String,Object> site) throws Exception {
        String key = safeKey(Json.str(site.get("key")));
        File jar = resolveJar(site);
        String ck = key + "|" + jar.getAbsolutePath() + "|" + jar.lastModified();
        synchronized (ENTRIES) { if (ENTRIES.containsKey(ck)) return ENTRIES.get(ck); }

        // 类名提示只从 csp_XXX 形式的 api/ext 提取；ext 是配置 URL/JSON 时不做模糊匹配，
        // 否则整个 URL 会被当 hint，contains 永远为 false，导致按 jar 顺序随机选到别的 Spider。
        // site.spider 可显式指定完整类名（接入 TVBox 配置时由导入器写入），优先级最高。
        String explicit = Json.str(site.get("spider")).trim();
        String apiRaw = Json.str(site.get("api")).trim();
        String extRaw = Json.str(site.get("ext")).trim();
        String csp = apiRaw.startsWith("csp_") ? apiRaw : (extRaw.startsWith("csp_") ? extRaw : "");
        String hint = csp.toLowerCase();
        if (hint.startsWith("csp_")) hint = hint.substring(4);
        if (hint.endsWith("guard")) hint = hint.substring(0, hint.length() - 5);
        if (hint.endsWith(".jar")) hint = "";

        final ClassLoader parent = SpiderHost.class.getClassLoader();
        // 兼容桥：把 runtimes/jvm/lib/*.jar (org.json / okhttp / jsoup / gson / okio) 一起喂给 ClassLoader，
        // 满足 dex2jar 转出的 spider 对 Android org.json 与其它第三方类的引用。
        List<URL> urls = new ArrayList<URL>();
        urls.add(jar.toURI().toURL());
        File libDir = new File(ROOT, "runtimes/jvm/lib");
        if (!libDir.isDirectory()) libDir = new File(ROOT, "engines/jvm/lib");
        File[] libs = libDir.listFiles();
        if (libs != null) {
            for (File f : libs) if (f.isFile() && f.getName().endsWith(".jar")) {
                urls.add(f.toURI().toURL());
            }
        }
        URLClassLoader loader = new URLClassLoader(urls.toArray(new URL[0]), parent);
        List<String> names = new ArrayList<String>();
        JarFile jf = new JarFile(jar);
        try {
            Enumeration<JarEntry> en = jf.entries();
            while (en.hasMoreElements()) {
                String n = en.nextElement().getName();
                if (n.endsWith(".class") && !n.contains("$") && !n.startsWith("META-INF/")) {
                    names.add(n.substring(0, n.length() - 6).replace('/', '.'));
                }
            }
        } finally { try { jf.close(); } catch (Exception e) {} }

        Class<?> best = null; int bestScore = -1; boolean bestStatic = false;
        for (String cn : names) {
            try {
              Class<?> c = Class.forName(cn, false, loader);
              int score = -1; boolean isStatic = false;
              boolean spider = false;
              try { spider = com.github.catvod.crawler.Spider.class.isAssignableFrom(c) && !Modifier.isAbstract(c.getModifiers()); }
              catch (Throwable t) {}
              if (spider) score = 100;
              else {
                  boolean has = false;
                  for (Method m : c.getMethods()) {
                      String mn = m.getName();
                      if (mn.equals("homeContent") || mn.equals("home") || mn.equals("categoryContent")
                          || mn.equals("detailContent") || mn.equals("searchContent") || mn.equals("playerContent")) { has = true; break; }
                  }
                  if (has) { score = 50; isStatic = true; }
              }
              if (score < 0) continue;
              if (!explicit.isEmpty() && c.getName().equals(explicit)) score += 1000;
              else if (!hint.isEmpty() && c.getSimpleName().toLowerCase().contains(hint)) score += 60;
              if (score > bestScore) { bestScore = score; best = c; bestStatic = isStatic; }
            } catch (Throwable t) {
              // 单个混淆类方法签名引用了缺失的 android/第三方类时，跳过它，不影响其它类。
              log("skip class " + cn + ": " + shortErr(t));
            }
        }
        if (best == null) throw new IllegalArgumentException("jar 里找不到可用的 Spider 类（未发现 com.github.catvod.crawler.Spider 子类或带 homeContent/playerContent 的类）: " + jar);

        Object obj = null;
        if (!bestStatic || hasInstanceMethod(best)) {
            try {
                Constructor<?> ctor = best.getDeclaredConstructor();
                ctor.setAccessible(true);
                obj = ctor.newInstance();
            } catch (Throwable t) { log("实例化失败，改用静态调用: " + shortErr(t)); obj = null; }
        }
        // init(Context, String) / init(String) / init()
        callFlex(best, obj, new String[]{"init"}, new Object[][]{
            { APP_CONTEXT, Json.str(site.get("ext")) }, { Json.str(site.get("ext")) }, {}
        });
        Entry e = new Entry(); e.cls = best; e.obj = obj; e.loader = loader;
        e.file = jar.getAbsolutePath(); e.kind = bestStatic ? "static" : "class";
        log("loaded " + best.getName() + " from " + jar + " (kind=" + e.kind + ", hint=" + hint + ")");
        synchronized (ENTRIES) { ENTRIES.put(ck, e); }
        return e;
    }

    static boolean hasInstanceMethod(Class<?> c) {
        for (Method m : c.getMethods()) if (!Modifier.isStatic(m.getModifiers())) return true;
        return false;
    }

    // ------------------------------------------------------- 反射：按签名柔性调用
    static final class Coerced { boolean ok; Object value; Coerced(boolean o, Object v) { ok = o; value = v; } }
    static Coerced coerce(Object a, Class<?> t) {
        if (t == String.class) return new Coerced(true, Json.str(a));
        if (t == boolean.class || t == Boolean.class) {
            if (a instanceof Boolean) return new Coerced(true, a);
            if (a instanceof Number) return new Coerced(true, ((Number) a).intValue() != 0);
            if (a == null) return new Coerced(false, null);
            String s = Json.str(a);
            if (s.equalsIgnoreCase("true") || s.equals("1")) return new Coerced(true, Boolean.TRUE);
            if (s.equalsIgnoreCase("false") || s.equals("0") || s.isEmpty()) return new Coerced(true, Boolean.FALSE);
            return new Coerced(false, null);
        }
        if (t == int.class || t == Integer.class || t == long.class || t == Long.class
            || t == double.class || t == Double.class || t == float.class || t == Float.class) {
            if (a instanceof Number) return new Coerced(true, a);
            try { return new Coerced(true, Long.valueOf(Long.parseLong(Json.str(a).trim()))); }
            catch (Exception e) { return new Coerced(false, null); }
        }
        if (t == HashMap.class || t == Map.class || t == LinkedHashMap.class) {
            if (a == null) return new Coerced(true, new HashMap<String,Object>());
            if (a instanceof Map) return new Coerced(true, new HashMap<String,Object>(Json.obj(a)));
            return new Coerced(false, null);
        }
        if (t == List.class || t == ArrayList.class || t == Collection.class) {
            if (a == null) return new Coerced(true, new ArrayList<Object>());
            return new Coerced(true, Json.arr(a));
        }
        if (a == null) return new Coerced(!t.isPrimitive(), null);
        if (t == Object.class || t.isAssignableFrom(a.getClass())) return new Coerced(true, a);
        return new Coerced(false, null);
    }

    static Object callFlex(Class<?> cls, Object obj, String[] names, Object[][] candidates) {
        List<Method> methods = new ArrayList<Method>();
        for (Method m : cls.getMethods()) {
            for (String n : names) if (m.getName().equals(n)) { methods.add(m); break; }
        }
        methods.sort(new Comparator<Method>() {
            // 优先 spider 自身 override 的方法，避免命中基类里返回 "" 的同参空 stub
            public int compare(Method a, Method b) {
                boolean ad = a.getDeclaringClass() == cls, bd = b.getDeclaringClass() == cls;
                if (ad != bd) return ad ? -1 : 1;
                return b.getParameterCount() - a.getParameterCount();
            }
        });
        for (Method m : methods) {
            int pc = m.getParameterCount();
            Class<?>[] ps = m.getParameterTypes();
            for (Object[] cand : candidates) {
                Object[] use = new Object[pc];
                boolean good = true;
                for (int i = 0; i < pc; i++) {
                    Object a = i < cand.length ? cand[i] : null;
                    Coerced c = coerce(a, ps[i]);
                    if (!c.ok) { good = false; break; }
                    use[i] = c.value;
                }
                if (!good) continue;
                try {
                    m.setAccessible(true);
                    Object recv = Modifier.isStatic(m.getModifiers()) ? null : obj;
                    if (recv == null && !Modifier.isStatic(m.getModifiers())) continue;
                    return m.invoke(recv, use);
                } catch (InvocationTargetException ite) {
                    log("调用 " + m.getName() + " 抛异常: " + shortErr(ite.getCause()));
                } catch (Throwable t) { log("调用 " + m.getName() + " 失败: " + shortErr(t)); }
            }
        }
        return null;
    }

    static Object call(Entry e, String[] names, Object[][] candidates) {
        return callFlex(e.cls, e.obj, names, candidates);
    }

    // ------------------------------------------------------------------ 规整
    static Map<String,Object> asObj(Object x) {
        if (x == null) return new LinkedHashMap<String,Object>();
        if (x instanceof CharSequence) {
            String s = x.toString().trim();
            if (s.startsWith("{") || s.startsWith("[")) {
                Object p = Json.parse(s);
                if (p instanceof Map) return Json.obj(p);
                if (p instanceof List) return Json.map("list", p);
            }
            return Json.map();
        }
        if (x instanceof Map) return Json.obj(x);
        if (x instanceof Collection) return Json.map("list", new ArrayList<Object>((Collection<?>) x));
        return Json.map();
    }

    static String pick(Map<String,Object> d, String... names) {
        for (String n : names) {
            Object v = d.get(n);
            if (v != null && !Json.str(v).isEmpty()) return Json.str(v);
        }
        return "";
    }

    static Map<String,Object> normVod(Map<String,Object> site, Object raw) {
        Map<String,Object> r = asObj(raw);
        if (r.isEmpty()) return null;
        return Json.map(
            "site", Json.str(site.get("key")),
            "site_name", pick(site, "name", "key"),
            "vod_id", pick(r, "vod_id", "id", "ids", "vodId"),
            "vod_name", pick(r, "vod_name", "name", "title"),
            "vod_pic", pick(r, "vod_pic", "pic", "img"),
            "vod_remarks", pick(r, "vod_remarks", "remarks", "note"),
            "vod_year", pick(r, "vod_year", "year"),
            "vod_area", pick(r, "vod_area", "area"),
            "vod_lang", pick(r, "vod_lang", "lang"),
            "type_id", pick(r, "type_id", "tid"),
            "type_name", pick(r, "type_name", "tname"),
            "vod_actor", pick(r, "vod_actor", "actor"),
            "vod_director", pick(r, "vod_director", "director"),
            "vod_content", pick(r, "vod_content", "content", "des", "desc"),
            "vod_score", pick(r, "vod_score", "score"),
            "vod_play_from", pick(r, "vod_play_from", "play_from"),
            "vod_play_url", pick(r, "vod_play_url", "play_url"));
    }

    static Map<String,Object> normClass(Object raw) {
        if (raw == null) return null;
        if (raw instanceof CharSequence) {
            String s = raw.toString();
            return Json.map("type_id", s, "type_name", s, "type_pid", "0");
        }
        Map<String,Object> r = asObj(raw);
        if (r.isEmpty()) return null;
        String pid = pick(r, "type_pid", "pid");
        return Json.map("type_id", pick(r, "type_id", "id", "tid"),
            "type_name", pick(r, "type_name", "name", "title"),
            "type_pid", pid.isEmpty() ? "0" : pid);
    }

    static final class PlaySplit {
        List<String> order = new ArrayList<String>();
        Map<String,Object> flags = new LinkedHashMap<String,Object>();
    }
    static PlaySplit splitPlay(String from, String url) {
        PlaySplit out = new PlaySplit();
        String[] froms = SPLIT_RE.split(from == null ? "" : from);
        String[] groups = SPLIT_RE.split(url == null ? "" : url);
        for (int gi = 0; gi < groups.length; gi++) {
            String flag = "";
            for (String f : froms) if (!f.trim().isEmpty()) { if (gi == 0) { flag = f.trim(); break; } }
            // 按原始顺序取第 gi 个非空 from
            int seen = 0;
            for (String f : froms) {
                if (f.trim().isEmpty()) continue;
                if (seen == gi) { flag = f.trim().replaceAll("^\\$+", "").replaceAll("\\$+$", ""); break; }
                seen++;
            }
            if (flag.isEmpty()) flag = "src" + (gi + 1);
            List<Object> eps = new ArrayList<Object>();
            for (String line : groups[gi].split("#")) {
                line = line.trim(); if (line.isEmpty()) continue;
                String nm, u;
                int d = line.indexOf('$');
                if (d >= 0) { nm = line.substring(0, d); u = line.substring(d + 1); }
                else { nm = "第" + (eps.size() + 1) + "集"; u = line; }
                if (u.trim().isEmpty()) continue;
                eps.add(Json.map("name", nm.trim(), "url", u.trim()));
            }
            if (eps.isEmpty()) continue;
            List<Object> all = (List<Object>) out.flags.get(flag);
            if (all == null) { all = new ArrayList<Object>(); out.flags.put(flag, all); out.order.add(flag); }
            all.addAll(eps);
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static List<Object> epsOf(Map<String,Object> flags, String f) {
        Object o = flags.get(f); return o instanceof List ? (List<Object>) o : new ArrayList<Object>();
    }
    static boolean playable(List<Object> eps) {
        for (Object e : eps) if (MEDIA_RE.matcher(Json.str(Json.obj(e).get("url"))).find()) return true;
        return false;
    }
    static String pickFlag(PlaySplit p) {
        for (String f : p.order) if (playable(epsOf(p.flags, f))) return f;
        return p.order.isEmpty() ? "" : p.order.get(0);
    }
    static String guessType(String u) {
        String s = (u == null ? "" : u).toLowerCase();
        if (s.contains(".m3u8")) return "m3u8";
        if (s.contains(".mp4")) return "mp4";
        if (s.contains(".flv")) return "flv";
        return "proxy";
    }
    static String firstNonPlayableBefore(PlaySplit p, String chosen) {
        String first = "";
        for (String f : p.order) {
            if (f.equals(chosen)) break;
            if (!playable(epsOf(p.flags, f)) && first.isEmpty()) first = f;
        }
        return first;
    }

    // ------------------------------------------------------------------ actions
    static Map<String,Object> actInit(Map<String,Object> site) throws Exception {
        Entry e = loadEntry(site);
        return Json.map("loaded", true, "kind", e.kind, "entry", e.cls.getName(),
            "file", e.file, "requests", "pure-jdk");
    }

    static Map<String,Object> actHome(Map<String,Object> site, Map<String,Object> args) throws Exception {
        Entry e = loadEntry(site);
        Object raw = call(e, new String[]{"homeContent", "home"}, new Object[][]{
            { Boolean.FALSE }, {}, { Boolean.TRUE }
        });
        Map<String,Object> d = asObj(raw);
        List<Object> vods = new ArrayList<Object>();
        for (Object x : Json.arr(d.get("list"))) {
            Map<String,Object> v = normVod(site, x); if (v != null) vods.add(v);
        }
        if (vods.isEmpty()) {
            Object hv = call(e, new String[]{"homeVideoContent"}, new Object[][]{{}});
            for (Object x : Json.arr(asObj(hv).get("list"))) {
                Map<String,Object> v = normVod(site, x); if (v != null) vods.add(v);
            }
        }
        List<Object> cls = new ArrayList<Object>();
        for (Object x : Json.arr(d.get("class"))) {
            Map<String,Object> c = normClass(x); if (c != null) cls.add(c);
        }
        Map<String,Object> out = Json.map("class", cls, "list", vods);
        if (d.get("filters") != null) out.put("filters", d.get("filters"));
        return out;
    }

    @SuppressWarnings("unchecked")
    static Map<String,Object> actCategory(Map<String,Object> site, Map<String,Object> args) throws Exception {
        Entry e = loadEntry(site);
        String tid = Json.str(args.get("tid"));
        int page = 1; try { page = Integer.parseInt(Json.str(args.get("page"))); } catch (Exception ex) {}
        Object extObj = args.get("extend");
        Map<String,Object> extend = Json.obj(extObj instanceof String ? Json.parse((String) extObj) : extObj);
        HashMap<String,String> hm = new HashMap<String,String>();
        for (Map.Entry<String,Object> en : extend.entrySet()) hm.put(en.getKey(), Json.str(en.getValue()));
        Object raw = call(e, new String[]{"categoryContent", "category"}, new Object[][]{
            { tid, String.valueOf(page), Boolean.TRUE, hm },
            { tid, Boolean.TRUE, hm },
            { tid, Integer.valueOf(page), Boolean.TRUE, hm },
            { tid, Integer.valueOf(page), extend },
            { tid, Integer.valueOf(page) },
            { tid }
        });
        Map<String,Object> d = asObj(raw);
        List<Object> vods = new ArrayList<Object>();
        for (Object x : Json.arr(d.get("list"))) {
            Map<String,Object> v = normVod(site, x); if (v != null) vods.add(v);
        }
        int pc = 1, total = vods.size(), limit = Math.max(1, vods.size());
        try { pc = Integer.parseInt(pick(d, "pagecount", "page_count")); } catch (Exception ex) {}
        try { total = Integer.parseInt(pick(d, "total")); } catch (Exception ex) {}
        try { limit = Integer.parseInt(pick(d, "limit")); } catch (Exception ex) {}
        return Json.map("list", vods, "page", page, "pagecount", pc, "total", total, "limit", limit);
    }

    static Map<String,Object> actDetail(Map<String,Object> site, Map<String,Object> args) throws Exception {
        Entry e = loadEntry(site);
        List<String> ids = new ArrayList<String>();
        Object rawIds = args.get("ids");
        if (rawIds instanceof List) for (Object x : (List<?>) rawIds) ids.add(Json.str(x));
        else for (String s : Json.str(rawIds).split(",")) if (!s.trim().isEmpty()) ids.add(s.trim());
        Object raw = call(e, new String[]{"detailContent", "detail"}, new Object[][]{
            { ids }, { ids.isEmpty() ? "" : ids.get(0) }, { String.join(",", ids) }
        });
        Map<String,Object> d = asObj(raw);
        List<Object> lst = new ArrayList<Object>();
        for (Object x : Json.arr(d.get("list"))) {
            Map<String,Object> v = normVod(site, x); if (v != null) lst.add(v);
        }
        if (lst.isEmpty()) throw new IllegalArgumentException("DETAIL_EMPTY: " + Json.str(site.get("key")) + " ids=" + ids);
        Map<String,Object> vod = Json.obj(lst.get(0));
        PlaySplit p = splitPlay(Json.str(vod.get("vod_play_from")), Json.str(vod.get("vod_play_url")));
        String src = pickFlag(p);
        // catalog.js 读 data.flags；前端 app.js 读 episodes_by_src。两者都给，字段值一致。
        return Json.map("vod", vod, "play_from", p.order,
            "episodes", epsOf(p.flags, src), "episodes_src", src,
            "episodes_by_src", p.flags, "flags", p.flags);
    }

    static Map<String,Object> actSearch(Map<String,Object> site, Map<String,Object> args) throws Exception {
        Entry e = loadEntry(site);
        String wd = Json.str(args.get("wd"));
        boolean quick = !"0".equals(Json.str(args.get("quick"))) && !"false".equalsIgnoreCase(Json.str(args.get("quick")));
        Object raw = call(e, new String[]{"searchContent", "search"}, new Object[][]{
            { wd, Boolean.valueOf(quick) }, { wd }, { wd, String.valueOf(1) }
        });
        Map<String,Object> d = asObj(raw);
        List<Object> vods = new ArrayList<Object>();
        for (Object x : Json.arr(d.get("list"))) {
            Map<String,Object> v = normVod(site, x); if (v != null) vods.add(v);
        }
        return Json.map("list", vods);
    }

    static Map<String,Object> actPlay(Map<String,Object> site, Map<String,Object> args) throws Exception {
        Entry e = loadEntry(site);
        String vid = Json.str(args.get("id"));
        Map<String,Object> det = actDetail(site, Json.map("ids", vid));
        Map<String,Object> flags = Json.obj(det.get("episodes_by_src"));
        List<String> order = new ArrayList<String>();
        for (Object o : Json.arr(det.get("play_from"))) order.add(Json.str(o));
        String reqFlag = Json.str(args.get("flag"));
        String group = reqFlag;
        if (group.isEmpty() || !flags.containsKey(group)) {
            group = Json.str(det.get("episodes_src"));
            if (group.isEmpty() && !order.isEmpty()) group = order.get(0);
        }
        List<Object> eps = epsOf(flags, group);
        int idx = 0;
        try { idx = Integer.parseInt(Json.str(args.get("ep"))); } catch (Exception ex) {}
        if (idx < 0 || idx >= eps.size()) idx = 0;
        Map<String,Object> epObj = eps.isEmpty() ? Json.map("name", "", "url", "") : Json.obj(eps.get(idx));
        String url = Json.str(epObj.get("url"));
        Map<String,Object> headers = new LinkedHashMap<String,Object>();
        String playUrl = "";
        int parse = 0;

        // playerContent 优先：能拿 header / parse / 真实播放地址
        Object pr = call(e, new String[]{"playerContent", "play"}, new Object[][]{
            { group, url, new ArrayList<String>() }, { group, url }, { group, vid, new ArrayList<String>() }
        });
        Map<String,Object> pdata = asObj(pr);
        if (!pdata.isEmpty()) {
            if (!pick(pdata, "url", "playUrl", "play_url").isEmpty()) {
                url = pick(pdata, "url", "playUrl", "play_url");
            }
            Object h = pdata.get("header");
            if (h == null) h = pdata.get("headers");
            if (h instanceof Map) headers.putAll(Json.obj(h));
            if (pdata.get("parse") != null) { try { parse = Integer.parseInt(Json.str(pdata.get("parse"))); } catch (Exception ex) {} }
            playUrl = pick(pdata, "playUrl", "play_url");
        }
        List<Object> avail = new ArrayList<Object>();
        for (String f : order) avail.add(Json.map("flag", f, "count", epsOf(flags, f).size(), "playable", playable(epsOf(flags, f))));
        String reason = !reqFlag.isEmpty() ? "requested"
            : (firstNonPlayableBefore(flags.isEmpty() ? new PlaySplit() : rebuild(flags, order), group).isEmpty()
                ? "default_first_playable" : "skipped_non_media_flag");
        Map<String,Object> out = Json.map(
            "site", Json.str(site.get("key")), "vod_id", vid,
            "flag", group, "ep", String.valueOf(idx), "url", url,
            "type", guessType(url), "headers", headers, "play_url", playUrl,
            "parse", parse, "engine", "jar", "name", Json.str(epObj.get("name")),
            "selected_src", group, "selected_reason", reason,
            "auto_selected", reqFlag.isEmpty(),
            "fallback_from", firstNonPlayableBefore(rebuild(flags, order), group),
            "available_srcs", avail);
        return out;
    }

    static PlaySplit rebuild(Map<String,Object> flags, List<String> order) {
        PlaySplit p = new PlaySplit(); p.flags = flags; p.order = order; return p;
    }
}
