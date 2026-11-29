package com.github.catvod.bean;
import java.util.*;
public class Result extends LinkedHashMap<String,Object> {
    public Result() {}
    public Result set(String k, Object v) { put(k, v); return this; }
    public String toJson() { return com.webtv.host.Json.write(this); }
}
