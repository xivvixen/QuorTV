package com.github.catvod.utils;
import java.util.*;
/** catvod.utils.Json 最小 stub：parse / toJson / get。 */
public final class Json {
    public static Object parse(String s) { return com.webtv.host.Json.parse(s); }
    public static Map<String,Object> parseObj(String s) { return com.webtv.host.Json.obj(com.webtv.host.Json.parse(s)); }
    public static String toJson(Object v) { return com.webtv.host.Json.write(v); }
    public static String string(Object v) { return com.webtv.host.Json.write(v); }
    public static Object get(Object o, String key) { return com.webtv.host.Json.obj(o).get(key); }
}
