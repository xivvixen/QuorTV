package com.github.catvod.bean;
import java.util.*;
public class Filter extends LinkedHashMap<String,Object> {
    public Filter() {}
    public Filter set(String k, Object v) { put(k, v); return this; }
    public String toJson() { return com.webtv.host.Json.write(this); }
}
