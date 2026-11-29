package com.github.catvod.bean;
import java.util.*;
/** 纯 Map 承载的 Vod bean，字段读写落到一个 LinkedHashMap，toJson 直接可用。 */
public class Vod extends LinkedHashMap<String,Object> {
    public Vod() {}
    public Vod set(String k, Object v) { put(k, v); return this; }
    public Object getV(String k) { return get(k); }
    public String toJson() { return com.webtv.host.Json.write(this); }
}
