package com.webtv.host;
import java.util.*;
/** 极简 JSON 解析/序列化：纯 JDK，无第三方依赖。host 协议与 normalize 全靠它。 */
public final class Json {
    public static Object parse(String s) { return s == null ? null : new Parser(s).parseValue(); }
    public static String write(Object v) { StringBuilder b = new StringBuilder(); writeTo(v, b); return b.toString(); }
    @SuppressWarnings("unchecked")
    public static Map<String,Object> obj(Object v) { return (v instanceof Map) ? (Map<String,Object>) v : new LinkedHashMap<String,Object>(); }
    @SuppressWarnings("unchecked")
    public static List<Object> arr(Object v) {
        if (v instanceof List) return (List<Object>) v;
        List<Object> l = new ArrayList<Object>(); if (v != null) l.add(v); return l;
    }
    public static String str(Object v) {
        if (v == null) return "";
        if (v instanceof String) return (String) v;
        if (v instanceof Number) {
            double d = ((Number) v).doubleValue();
            if (d == Math.rint(d) && !Double.isInfinite(d)) return String.valueOf((long) d);
            return String.valueOf(d);
        }
        if (v instanceof Boolean) return v.toString();
        if (v instanceof Map || v instanceof List) return write(v);
        return String.valueOf(v);
    }
    public static Map<String,Object> map(Object... kv) {
        Map<String,Object> m = new LinkedHashMap<String,Object>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }
    static void writeTo(Object v, StringBuilder b) {
        if (v == null) { b.append("null"); return; }
        if (v instanceof String) { writeString((String) v, b); return; }
        if (v instanceof Boolean || v instanceof Number) { b.append(v); return; }
        if (v instanceof Map) {
            b.append('{'); boolean first = true;
            for (Object e : ((Map<?,?>) v).entrySet()) {
                Map.Entry<?,?> en = (Map.Entry<?,?>) e;
                if (!first) b.append(','); first = false;
                writeString(String.valueOf(en.getKey()), b); b.append(':'); writeTo(en.getValue(), b);
            }
            b.append('}'); return;
        }
        if (v instanceof Iterable) {
            b.append('['); boolean first = true;
            for (Object x : (Iterable<?>) v) { if (!first) b.append(','); first = false; writeTo(x, b); }
            b.append(']'); return;
        }
        if (v instanceof Object[]) {
            b.append('['); boolean first = true;
            for (Object x : (Object[]) v) { if (!first) b.append(','); first = false; writeTo(x, b); }
            b.append(']'); return;
        }
        writeString(String.valueOf(v), b);
    }
    static void writeString(String s, StringBuilder b) {
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                case '\b': b.append("\\b"); break;
                case '\f': b.append("\\f"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        b.append('"');
    }
    static final class Parser {
        final String s; int i; final int n;
        Parser(String s) { this.s = s; this.n = s.length(); }
        Object parseValue() {
            ws(); if (i >= n) return null; char c = s.charAt(i);
            if (c == '{') return parseObj();
            if (c == '[') return parseArr();
            if (c == '"') return parseStr();
            if (c == 't' || c == 'T') { i += 4; return Boolean.TRUE; }
            if (c == 'f' || c == 'F') { i += 5; return Boolean.FALSE; }
            if (c == 'n' || c == 'N') { i += 4; return null; }
            return parseNum();
        }
        Map<String,Object> parseObj() {
            Map<String,Object> m = new LinkedHashMap<String,Object>(); i++; ws();
            if (i < n && s.charAt(i) == '}') { i++; return m; }
            while (i < n) {
                ws(); String k = parseStr(); ws();
                if (i < n && s.charAt(i) == ':') i++;
                m.put(k, parseValue()); ws();
                if (i < n && s.charAt(i) == ',') { i++; continue; }
                if (i < n && s.charAt(i) == '}') { i++; break; }
                break;
            }
            return m;
        }
        List<Object> parseArr() {
            List<Object> l = new ArrayList<Object>(); i++; ws();
            if (i < n && s.charAt(i) == ']') { i++; return l; }
            while (i < n) {
                l.add(parseValue()); ws();
                if (i < n && s.charAt(i) == ',') { i++; continue; }
                if (i < n && s.charAt(i) == ']') { i++; break; }
                break;
            }
            return l;
        }
        String parseStr() {
            StringBuilder b = new StringBuilder();
            if (i < n && s.charAt(i) == '"') i++;
            while (i < n) {
                char c = s.charAt(i++);
                if (c == '"') break;
                if (c == '\\') {
                    if (i >= n) break;
                    char e = s.charAt(i++);
                    switch (e) {
                        case 'n': b.append('\n'); break;
                        case 'r': b.append('\r'); break;
                        case 't': b.append('\t'); break;
                        case 'b': b.append('\b'); break;
                        case 'f': b.append('\f'); break;
                        case 'u': if (i + 4 <= n) { try { b.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); } catch (Exception ex) {} i += 4; } break;
                        default: b.append(e);
                    }
                } else b.append(c);
            }
            return b.toString();
        }
        Object parseNum() {
            int st = i;
            while (i < n) { char c = s.charAt(i); if ((c >= '0' && c <= '9') || c=='-'||c=='+'||c=='.'||c=='e'||c=='E') i++; else break; }
            String t = s.substring(st, i);
            try {
                if (t.indexOf('.') < 0 && t.indexOf('e') < 0 && t.indexOf('E') < 0) return Long.valueOf(Long.parseLong(t));
                return Double.valueOf(t);
            } catch (Exception e) { return t; }
        }
        void ws() { while (i < n) { char c = s.charAt(i); if (c==' '||c=='\t'||c=='\n'||c=='\r') i++; else break; } }
    }
}
