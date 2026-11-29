package com.github.catvod.bean;
import java.util.*;
@SuppressWarnings("ClassNamedLikeJavaKeyword")
public class Class extends LinkedHashMap<String,Object> {
    public Class() {}
    public Class set(String k, Object v) { put(k, v); return this; }
    public String toJson() { return com.webtv.host.Json.write(this); }
}
