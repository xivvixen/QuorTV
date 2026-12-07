package com.quortv.bridge;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import dalvik.system.DexClassLoader;
import dalvik.system.DexFile;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

public class JarBridgeManager {
    private static final String TAG = "JarBridgeManager";
    private static volatile JarBridgeManager sInstance;

    private final Context appContext;
    private final File jarsDir;
    private final File optDir;
    private final OkHttpClient httpClient;

    private final ConcurrentHashMap<String, JarHolder> loadedJars = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Object> jarLocks = new ConcurrentHashMap<>();
    private final Map<String, Object> spiderCache;
    private volatile String recentJarKey = "";

    private static class JarHolder {
        final String key;
        final File file;
        final DexClassLoader loader;
        Method proxyMethod;
        String initError = "";

        JarHolder(String key, File file, DexClassLoader loader) {
            this.key = key;
            this.file = file;
            this.loader = loader;
        }
    }

    private JarBridgeManager(Context ctx) {
        this.appContext = ctx.getApplicationContext();
        this.jarsDir = new File(appContext.getFilesDir(), "jars");
        this.optDir = new File(appContext.getCodeCacheDir(), "dex_opt");
        if (!jarsDir.exists()) jarsDir.mkdirs();
        if (!optDir.exists()) optDir.mkdirs();

        this.httpClient = new OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .build();

        this.spiderCache = Collections.synchronizedMap(new LinkedHashMap<String, Object>(80, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, Object> eldest) {
                if (size() > 80) {
                    try {
                        invokeNoThrow(eldest.getValue(), "destroy");
                    } catch (Throwable ignored) {}
                    return true;
                }
                return false;
            }
        });
    }

    public static synchronized JarBridgeManager get(Context ctx) {
        if (sInstance == null) {
            sInstance = new JarBridgeManager(ctx);
        }
        return sInstance;
    }

    public JSONObject healthInfo() {
        JSONObject out = new JSONObject();
        try {
            out.put("ok", true);
            out.put("sdk_int", Build.VERSION.SDK_INT);
            out.put("native_abi", MainActivity.safeNativeAbi());
            out.put("supported_abis", new JSONArray(Arrays.asList(Build.SUPPORTED_ABIS)));
            out.put("is_64bit", Build.SUPPORTED_64_BIT_ABIS.length > 0);
            out.put("loaded_jars", loadedJars.size());
            out.put("cached_spiders", spiderCache.size());
            out.put("proxy_port", com.github.catvod.Proxy.getPort());
            JSONArray jarKeys = new JSONArray();
            for (String k : loadedJars.keySet()) jarKeys.put(k);
            out.put("jar_keys", jarKeys);
        } catch (Exception ignored) {}
        return out;
    }

    public JSONObject uploadJar(String key, byte[] rawBytes) throws Exception {
        String cleanKey = sanitizeKey(key);
        if (cleanKey.isEmpty()) cleanKey = sha1Hex(rawBytes);
        byte[] zipBytes = extractZipBytes(rawBytes);
        if (zipBytes == null) {
            throw new IllegalArgumentException("Uploaded payload is not a valid ZIP/JAR/APK archive (no PK header)");
        }
        File target = new File(jarsDir, cleanKey + ".jar");
        if (target.exists()) {
            target.setWritable(true);
            target.delete();
        }
        try (FileOutputStream fos = new FileOutputStream(target)) {
            fos.write(zipBytes);
            fos.getFD().sync();
        }
        // Android 14+ enforces read-only permissions for DexClassLoader files
        target.setWritable(false, false);
        target.setReadOnly();

        // Reload cleanly
        loadedJars.remove(cleanKey);
        clearSpidersForJar(cleanKey);
        JarHolder holder = loadJarFromFile(cleanKey, target);

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("key", cleanKey);
        res.put("size", zipBytes.length);
        res.put("has_proxy", holder.proxyMethod != null);
        res.put("init_error", holder.initError);
        return res;
    }

    public boolean hasJar(String key) {
        String cleanKey = sanitizeKey(key);
        if (loadedJars.containsKey(cleanKey)) return true;
        File f = new File(jarsDir, cleanKey + ".jar");
        return f.isFile() && f.length() > 64;
    }

    private void clearSpidersForJar(String jarKey) {
        synchronized (spiderCache) {
            Iterator<Map.Entry<String, Object>> it = spiderCache.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, Object> en = it.next();
                if (en.getKey().startsWith(jarKey + "::")) {
                    invokeNoThrow(en.getValue(), "destroy");
                    it.remove();
                }
            }
        }
    }

    private JarHolder ensureJar(String jarKey, String jarUrl) throws Exception {
        String cleanKey = sanitizeKey(jarKey);
        if (cleanKey.isEmpty() && jarUrl != null && !jarUrl.isEmpty()) {
            cleanKey = sha1Hex(jarUrl.getBytes(StandardCharsets.UTF_8));
        }
        if (cleanKey.isEmpty()) throw new IllegalArgumentException("Missing jar_key or jar_url");

        JarHolder cached = loadedJars.get(cleanKey);
        if (cached != null) {
            recentJarKey = cleanKey;
            return cached;
        }
        Object lock = jarLocks.computeIfAbsent(cleanKey, k -> new Object());
        synchronized (lock) {
            cached = loadedJars.get(cleanKey);
            if (cached != null) {
                recentJarKey = cleanKey;
                return cached;
            }
            File localFile = new File(jarsDir, cleanKey + ".jar");
            if (localFile.isFile() && localFile.length() > 64) {
                localFile.setWritable(false, false);
                localFile.setReadOnly();
                return loadJarFromFile(cleanKey, localFile);
            }
            if (jarUrl != null && jarUrl.startsWith("http")) {
                byte[] downloaded = downloadBytes(jarUrl);
                uploadJar(cleanKey, downloaded);
                return loadedJars.get(cleanKey);
            }
            throw new IllegalStateException("JAR_NOT_LOADED: " + cleanKey);
        }
    }

    private byte[] downloadBytes(String url) throws Exception {
        String cleanUrl = url.split(";md5;")[0].trim();
        Request req = new Request.Builder()
                .url(cleanUrl)
                .header("User-Agent", "okhttp/3.15")
                .build();
        try (Response resp = httpClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                throw new IllegalStateException("Download jar HTTP " + resp.code() + ": " + cleanUrl);
            }
            return resp.body().bytes();
        }
    }

    private JarHolder loadJarFromFile(String cleanKey, File file) throws Exception {
        File jarOptDir = new File(optDir, cleanKey);
        if (!jarOptDir.exists()) jarOptDir.mkdirs();

        DexClassLoader loader = new DexClassLoader(
                file.getAbsolutePath(),
                jarOptDir.getAbsolutePath(),
                appContext.getApplicationInfo().nativeLibraryDir,
                appContext.getClassLoader()
        );
        JarHolder holder = new JarHolder(cleanKey, file, loader);

        try {
            Class<?> initClz = loader.loadClass("com.github.catvod.spider.Init");
            Method initM = initClz.getMethod("init", Context.class);
            initM.invoke(null, appContext);
            // 检查加密壳（如 ftyguard）是否成功解密出内部 DexClassLoader；
            // 若 loader() 返回 null，后续调 DexNative.getSpider 会触发 CheckJNI SIGABRT 杀死整个桥接进程
            try {
                Method loaderM = initClz.getMethod("loader");
                Object innerLoader = loaderM.invoke(null);
                if (innerLoader == null) {
                    holder.initError = "GUARD_LOADER_NULL: native guard did not produce DexClassLoader";
                    Log.w(TAG, "Init.loader() is null for " + cleanKey + "; blocking native invoke to prevent SIGABRT");
                } else {
                    Log.i(TAG, "Init.init succeeded for " + cleanKey);
                }
            } catch (NoSuchMethodException ignored) {
                Log.i(TAG, "Init.init succeeded for " + cleanKey);
            }
        } catch (ClassNotFoundException ignored) {
        } catch (Throwable t) {
            Throwable root = (t instanceof InvocationTargetException && t.getCause() != null) ? t.getCause() : t;
            holder.initError = String.valueOf(root);
            Log.w(TAG, "Init.init failed for " + cleanKey + ": " + Log.getStackTraceString(root));
        }

        try {
            Class<?> proxyClz = loader.loadClass("com.github.catvod.spider.Proxy");
            holder.proxyMethod = proxyClz.getMethod("proxy", Map.class);
        } catch (Throwable ignored) {}

        loadedJars.put(cleanKey, holder);
        recentJarKey = cleanKey;
        return holder;
    }

    private Object getSpiderInstance(String jarKey, String jarUrl, String siteKey, String api, String ext) throws Throwable {
        JarHolder holder = ensureJar(jarKey, jarUrl);
        if (holder.initError != null && holder.initError.startsWith("GUARD_LOADER_NULL")) {
            throw new IllegalStateException(holder.initError);
        }
        String extKey = sha1Hex(String.valueOf(ext == null ? "" : ext).getBytes(StandardCharsets.UTF_8));
        String cacheKey = holder.key + "::" + siteKey + "::" + api + "::" + extKey;
        Object existing = spiderCache.get(cacheKey);
        if (existing != null) return existing;

        String clsName = api.startsWith("csp_") ? ("com.github.catvod.spider." + api.substring(4)) : api;
        Class<?> clz = holder.loader.loadClass(clsName);
        Constructor<?> ctor = clz.getDeclaredConstructor();
        ctor.setAccessible(true);
        Object spider = ctor.newInstance();

        try {
            Field f = clz.getField("siteKey");
            f.set(spider, siteKey);
        } catch (Throwable ignored) {}

        try {
            Method mApi = clz.getMethod("initApi", com.github.catvod.crawler.SpiderApi.class);
            mApi.invoke(spider, new com.github.catvod.crawler.SpiderApi());
        } catch (NoSuchMethodException ignored) {
        } catch (Throwable ignored) {}

        String extStr = ext == null ? "" : ext;
        boolean inited = false;
        try {
            Method m2 = clz.getMethod("init", Context.class, String.class);
            m2.invoke(spider, appContext, extStr);
            inited = true;
        } catch (NoSuchMethodException ignored) {
        } catch (InvocationTargetException ite) {
            throw unwrap(ite);
        }
        if (!inited) {
            try {
                Method m1 = clz.getMethod("init", Context.class);
                m1.invoke(spider, appContext);
            } catch (NoSuchMethodException ignored) {
            } catch (InvocationTargetException ite) {
                throw unwrap(ite);
            }
        }

        spiderCache.put(cacheKey, spider);
        return spider;
    }

    @SuppressWarnings("deprecation")
    public JSONObject invoke(JSONObject req) {
        JSONObject resp = new JSONObject();
        try {
            String action = req.optString("action", "").trim();
            String jarKey = req.optString("jar_key", "").trim();
            String jarUrl = req.optString("jar_url", "").trim();
            String siteKey = req.optString("site_key", "site").trim();
            String api = req.optString("api", "").trim();
            String ext = req.optString("ext", "");
            JSONObject args = req.optJSONObject("args");
            if (args == null) args = new JSONObject();

            if ("spiders".equals(action)) {
                JarHolder h = ensureJar(jarKey, jarUrl);
                List<String> names = new ArrayList<>();
                DexFile dex = new DexFile(h.file);
                try {
                    Enumeration<String> entries = dex.entries();
                    while (entries.hasMoreElements()) {
                        String n = entries.nextElement().replace('/', '.');
                        if (n.startsWith("com.github.catvod.spider.") && !n.contains("$")) {
                            names.add(n);
                        }
                    }
                } finally {
                    dex.close();
                }
                resp.put("ok", true);
                resp.put("data", new JSONArray(names));
                return resp;
            }

            Object spider = getSpiderInstance(jarKey, jarUrl, siteKey, api, ext);
            String rawResult = "";

            if ("home".equals(action)) {
                boolean filter = args.optBoolean("filter", true);
                Object rHome = invokeBest(spider, new String[]{"homeContent", "home"}, new Object[][]{{filter}, {Boolean.FALSE}, {}});
                JSONObject homeObj = parseJsonObj(stringify(rHome));
                JSONArray listArr = homeObj.optJSONArray("list");
                if (listArr == null || listArr.length() == 0) {
                    try {
                        Object rVod = invokeBest(spider, new String[]{"homeVideoContent", "homeVod"}, new Object[][]{{}});
                        JSONObject vodObj = parseJsonObj(stringify(rVod));
                        JSONArray vodList = vodObj.optJSONArray("list");
                        if (vodList != null && vodList.length() > 0) {
                            homeObj.put("list", vodList);
                        }
                    } catch (Throwable ignored) {}
                }
                resp.put("ok", true);
                resp.put("data", homeObj);
                return resp;
            }

            if ("category".equals(action)) {
                String tid = args.optString("tid", "");
                String pg = String.valueOf(args.optInt("page", 1));
                if (args.has("pg") && !args.optString("pg", "").isEmpty()) pg = args.optString("pg");
                HashMap<String, String> hm = new HashMap<>();
                Object extObj = args.opt("extend");
                if (extObj instanceof JSONObject) {
                    JSONObject eo = (JSONObject) extObj;
                    Iterator<String> it = eo.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        hm.put(k, eo.optString(k, ""));
                    }
                } else if (extObj instanceof String && !((String) extObj).trim().isEmpty()) {
                    try {
                        JSONObject eo = new JSONObject((String) extObj);
                        Iterator<String> it = eo.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            hm.put(k, eo.optString(k, ""));
                        }
                    } catch (Throwable ignored) {}
                }
                Object rCat = invokeBest(spider, new String[]{"categoryContent", "category"}, new Object[][]{
                        {tid, pg, Boolean.TRUE, hm},
                        {tid, pg, Boolean.FALSE, hm},
                        {tid, Boolean.TRUE, hm},
                        {tid, pg}
                });
                rawResult = stringify(rCat);
                resp.put("ok", true);
                resp.put("data", parseJsonAny(rawResult));
                return resp;
            }

            if ("detail".equals(action)) {
                List<String> ids = new ArrayList<>();
                Object rawIds = args.opt("ids");
                if (rawIds instanceof JSONArray) {
                    JSONArray arr = (JSONArray) rawIds;
                    for (int i = 0; i < arr.length(); i++) {
                        String s = arr.optString(i, "").trim();
                        if (!s.isEmpty()) ids.add(s);
                    }
                } else {
                    String s = args.optString("ids", args.optString("id", "")).trim();
                    if (!s.isEmpty()) ids.add(s);
                }
                Object rDet = invokeBest(spider, new String[]{"detailContent", "detail"}, new Object[][]{
                        {ids},
                        {ids.isEmpty() ? "" : ids.get(0)}
                });
                rawResult = stringify(rDet);
                resp.put("ok", true);
                resp.put("data", parseJsonAny(rawResult));
                return resp;
            }

            if ("search".equals(action)) {
                String wd = args.optString("wd", "");
                boolean quick = args.optInt("quick", 1) != 0;
                String pg = String.valueOf(args.optInt("page", 1));
                Object rSearch = invokeBest(spider, new String[]{"searchContent", "search"}, new Object[][]{
                        {wd, quick, pg},
                        {wd, quick},
                        {wd}
                });
                rawResult = stringify(rSearch);
                resp.put("ok", true);
                resp.put("data", parseJsonAny(rawResult));
                return resp;
            }

            if ("play".equals(action)) {
                String flag = args.optString("flag", "");
                String urlId = args.optString("url", args.optString("id", ""));
                List<String> vipFlags = new ArrayList<>();
                JSONArray vf = args.optJSONArray("vipFlags");
                if (vf != null) {
                    for (int i = 0; i < vf.length(); i++) vipFlags.add(vf.optString(i));
                }
                Object rPlay = invokeBest(spider, new String[]{"playerContent", "play"}, new Object[][]{
                        {flag, urlId, vipFlags},
                        {flag, urlId}
                });
                rawResult = stringify(rPlay);
                resp.put("ok", true);
                resp.put("data", parseJsonAny(rawResult));
                return resp;
            }

            resp.put("ok", false);
            resp.put("error", "Unknown action: " + action);
        } catch (Throwable t) {
            Throwable root = unwrap(t);
            Log.e(TAG, "invoke error", root);
            try {
                resp.put("ok", false);
                resp.put("error", root.getClass().getSimpleName() + ": " + String.valueOf(root.getMessage()));
            } catch (Exception ignored) {}
        }
        return resp;
    }

    public Object[] proxy(Map<String, String> params) {
        if (!recentJarKey.isEmpty()) {
            JarHolder recent = loadedJars.get(recentJarKey);
            Object[] res = invokeProxyHolder(recent, params);
            if (res != null) return res;
        }
        for (JarHolder h : loadedJars.values()) {
            if (h.key.equals(recentJarKey)) continue;
            Object[] res = invokeProxyHolder(h, params);
            if (res != null) return res;
        }
        // 内置兜底：TVBox 客户端原生支持的 do=m3u8 / do=dnsPic 代理
        Object[] builtin = handleBuiltinProxy(params);
        if (builtin != null) return builtin;
        return new Object[]{404, "text/plain", new ByteArrayInputStream("Proxy handler not found".getBytes(StandardCharsets.UTF_8))};
    }

    private Object[] handleBuiltinProxy(Map<String, String> params) {
        if (params == null) return null;
        String doType = params.get("do");
        if (doType == null) return null;
        String lower = doType.trim().toLowerCase();
        if (!"m3u8".equals(lower) && !"dnspic".equals(lower)) return null;
        String targetUrl = params.get("url");
        if (targetUrl == null || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
            return null;
        }
        try {
            Request.Builder rb = new Request.Builder().url(targetUrl);
            String referer = params.get("referer");
            if (referer != null && !referer.isEmpty()) rb.header("Referer", referer);
            String hdrRaw = params.get("headers");
            if (hdrRaw != null && !hdrRaw.isEmpty()) {
                String decoded = hdrRaw;
                if (!decoded.contains(":") && !decoded.startsWith("{")) {
                    try {
                        decoded = new String(android.util.Base64.decode(hdrRaw, android.util.Base64.DEFAULT), StandardCharsets.UTF_8);
                    } catch (Throwable ignored) {}
                }
                for (String line : decoded.split("\\r?\\n|&")) {
                    int idx = line.indexOf(':');
                    if (idx > 0) {
                        String k = line.substring(0, idx).trim();
                        String v = line.substring(idx + 1).trim();
                        try { v = java.net.URLDecoder.decode(v, "UTF-8"); } catch (Throwable ignored) {}
                        if (!k.isEmpty() && !v.isEmpty()) rb.header(k, v);
                    }
                }
            }
            try (Response resp = httpClient.newCall(rb.build()).execute()) {
                byte[] body = resp.body() != null ? resp.body().bytes() : new byte[0];
                String ct = resp.header("Content-Type", "m3u8".equals(lower) ? "application/vnd.apple.mpegurl" : "application/octet-stream");
                return new Object[]{resp.code(), ct, new ByteArrayInputStream(body)};
            }
        } catch (Throwable t) {
            Log.w(TAG, "builtin proxy (" + lower + ") failed: " + t);
            return null;
        }
    }

    private Object[] invokeProxyHolder(JarHolder h, Map<String, String> params) {
        if (h == null || h.proxyMethod == null) return null;
        try {
            Object r = h.proxyMethod.invoke(null, params);
            if (r instanceof Object[]) return (Object[]) r;
        } catch (Throwable t) {
            Log.w(TAG, "proxy invoke failed: " + t);
        }
        return null;
    }

    private static Object invokeBest(Object target, String[] names, Object[][] sigCandidates) throws Throwable {
        Class<?> clz = target.getClass();
        Throwable lastErr = null;
        for (String name : names) {
            for (Object[] args : sigCandidates) {
                Method m = matchMethod(clz, name, args);
                if (m != null) {
                    try {
                        m.setAccessible(true);
                        return m.invoke(target, args);
                    } catch (InvocationTargetException ite) {
                        throw unwrap(ite);
                    } catch (IllegalArgumentException iae) {
                        lastErr = iae;
                    }
                }
            }
        }
        if (lastErr != null) throw lastErr;
        throw new NoSuchMethodException("No matching method on " + clz.getName() + " for " + Arrays.toString(names));
    }

    private static Method matchMethod(Class<?> clz, String name, Object[] args) {
        Method[] methods = clz.getMethods();
        Arrays.sort(methods, (a, b) -> {
            boolean ad = a.getDeclaringClass() == clz;
            boolean bd = b.getDeclaringClass() == clz;
            if (ad != bd) return ad ? -1 : 1;
            boolean as = "com.github.catvod.crawler.Spider".equals(a.getDeclaringClass().getName());
            boolean bs = "com.github.catvod.crawler.Spider".equals(b.getDeclaringClass().getName());
            if (as != bs) return as ? 1 : -1;
            return b.getParameterCount() - a.getParameterCount();
        });
        for (Method m : methods) {
            if (!m.getName().equals(name)) continue;
            Class<?>[] pt = m.getParameterTypes();
            if (pt.length != args.length) continue;
            boolean ok = true;
            for (int i = 0; i < pt.length; i++) {
                if (!isAssignable(pt[i], args[i])) {
                    ok = false;
                    break;
                }
            }
            if (ok) return m;
        }
        return null;
    }

    private static boolean isAssignable(Class<?> param, Object arg) {
        if (arg == null) return !param.isPrimitive();
        Class<?> ac = arg.getClass();
        if (param.isAssignableFrom(ac)) return true;
        if (param == boolean.class && ac == Boolean.class) return true;
        if (param == int.class && ac == Integer.class) return true;
        return false;
    }

    private static void invokeNoThrow(Object target, String name) {
        if (target == null) return;
        try {
            Method m = target.getClass().getMethod(name);
            m.invoke(target);
        } catch (Throwable ignored) {}
    }

    private static Throwable unwrap(Throwable t) {
        Throwable cur = t;
        while (cur instanceof InvocationTargetException && cur.getCause() != null) {
            cur = cur.getCause();
        }
        return cur;
    }

    private static String stringify(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    private static JSONObject parseJsonObj(String raw) {
        try {
            String s = raw == null ? "" : raw.trim();
            if (s.startsWith("{")) return new JSONObject(s);
        } catch (Throwable ignored) {}
        return new JSONObject();
    }

    private static Object parseJsonAny(String raw) {
        String s = raw == null ? "" : raw.trim();
        try {
            if (s.startsWith("{")) return new JSONObject(s);
            if (s.startsWith("[")) return new JSONArray(s);
        } catch (Throwable ignored) {}
        return s;
    }

    private static byte[] extractZipBytes(byte[] raw) {
        if (raw == null || raw.length < 32) return null;
        if (raw[0] == 0x50 && raw[1] == 0x4B && raw[2] == 0x03 && raw[3] == 0x04) return raw;
        for (int i = 0; i <= raw.length - 4; i++) {
            if (raw[i] == 0x50 && raw[i + 1] == 0x4B && raw[i + 2] == 0x03 && raw[i + 3] == 0x04) {
                return Arrays.copyOfRange(raw, i, raw.length);
            }
        }
        return null;
    }

    private static String sanitizeKey(String k) {
        if (k == null) return "";
        return k.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    private static String sha1Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(data);
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < Math.min(8, d.length); i++) {
                sb.append(String.format("%02x", d[i] & 0xFF));
            }
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(Arrays.hashCode(data));
        }
    }
}
