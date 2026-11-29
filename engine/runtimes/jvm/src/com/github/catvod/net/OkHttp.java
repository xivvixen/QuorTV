package com.github.catvod.net;
import com.webtv.host.Http;
import java.util.*;
/** catvod.net.OkHttp 最小 stub：常见 string(url) / string(url,headers) / get / post。 */
public final class OkHttp {
    public static final OkHttp INSTANCE = new OkHttp();
    public static OkHttp get() { return INSTANCE; }
    public static OkHttp instance() { return INSTANCE; }
    public static String string(String url) { return string(url, (Map<String,String>) null); }
    public static String string(String url, Map<String,String> headers) {
        try { return Http.fetch(url, headers, "GET", null, 15000).text(); }
        catch (Exception e) { return ""; }
    }
    public static String string(String url, String ua) { return string(url, Collections.singletonMap("User-Agent", ua)); }
    public static String post(String url, Map<String,String> headers, String body) {
        try { return Http.fetch(url, headers, "POST", body == null ? null : body.getBytes("UTF-8"), 15000).text(); }
        catch (Exception e) { return ""; }
    }
    public static Http.Resp get(String url) { return get(url, null); }
    public static Http.Resp get(String url, Map<String,String> headers) {
        try { return Http.fetch(url, headers, "GET", null, 15000); }
        catch (Exception e) { return new Http.Resp(); }
    }
    public String newCall(String url) { return string(url); }
}
