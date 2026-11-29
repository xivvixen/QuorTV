package com.webtv.host;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.zip.GZIPInputStream;
import javax.net.ssl.*;
import java.security.cert.X509Certificate;
/** 纯 JDK HTTP：给 catvod.net.OkHttp stub 用；忽略证书校验、自动跟随重定向、解 gzip。 */
public final class Http {
    public static final String UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    public static final class Resp {
        public int code; public String url = ""; public byte[] body = new byte[0];
        public Map<String,String> headers = new HashMap<String,String>();
        public String text() { return new String(body, java.nio.charset.StandardCharsets.UTF_8); }
    }
    private static final SSLSocketFactory TRUST_ALL;
    private static final HostnameVerifier ANY_HOST = new HostnameVerifier() { public boolean verify(String s, SSLSession ss) { return true; } };
    static {
        SSLSocketFactory f = null;
        try {
            TrustManager[] tm = new TrustManager[]{ new X509TrustManager() {
                public void checkClientTrusted(X509Certificate[] c, String a) {}
                public void checkServerTrusted(X509Certificate[] c, String a) {}
                public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            }};
            SSLContext sc = SSLContext.getInstance("TLS"); sc.init(null, tm, new java.security.SecureRandom());
            f = sc.getSocketFactory();
        } catch (Exception e) {}
        TRUST_ALL = f;
    }
    public static Resp fetch(String url, Map<String,String> headers, String method, byte[] post, int timeoutMs) throws Exception {
        Resp out = new Resp();
        int tries = 0; String cur = url;
        Map<String,String> h = new LinkedHashMap<String,String>();
        if (headers != null) for (Map.Entry<String,String> e : headers.entrySet()) h.put(e.getKey(), e.getValue());
        if (!containsKey(h, "User-Agent")) h.put("User-Agent", UA);
        while (tries++ < 5) {
            HttpURLConnection c = (HttpURLConnection) new URL(cur).openConnection();
            if (c instanceof HttpsURLConnection && TRUST_ALL != null) {
                ((HttpsURLConnection) c).setSSLSocketFactory(TRUST_ALL);
                ((HttpsURLConnection) c).setHostnameVerifier(ANY_HOST);
            }
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(timeoutMs); c.setReadTimeout(timeoutMs);
            c.setRequestMethod(method == null ? "GET" : method.toUpperCase());
            for (Map.Entry<String,String> e : h.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
            if (post != null && (method == null || !method.equalsIgnoreCase("GET"))) {
                c.setDoOutput(true);
                OutputStream os = c.getOutputStream(); os.write(post); os.close();
            }
            out.code = c.getResponseCode();
            for (Map.Entry<String,List<String>> e : c.getHeaderFields().entrySet())
                if (e.getKey() != null && !e.getValue().isEmpty()) out.headers.put(e.getKey().toLowerCase(), e.getValue().get(0));
            String loc = c.getHeaderField("Location");
            if (out.code >= 300 && out.code < 400 && loc != null) { cur = new URL(new URL(cur), loc).toString(); c.disconnect(); continue; }
            InputStream is = out.code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (is != null) {
                String enc = out.headers.containsKey("content-encoding") ? out.headers.get("content-encoding") : "";
                if (enc.contains("gzip")) is = new GZIPInputStream(is);
                ByteArrayOutputStream bo = new ByteArrayOutputStream(); byte[] buf = new byte[8192]; int r;
                while ((r = is.read(buf)) > 0) bo.write(buf, 0, r);
                out.body = bo.toByteArray(); try { is.close(); } catch (Exception e) {}
            }
            out.url = cur; c.disconnect(); return out;
        }
        return out;
    }
    private static boolean containsKey(Map<String,String> m, String k) {
        for (String x : m.keySet()) if (x.equalsIgnoreCase(k)) return true; return false;
    }
}
