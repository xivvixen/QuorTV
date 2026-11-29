package com.github.catvod.utils;
public final class Base64 {
    public static String encode(String s) {
        try { return java.util.Base64.getEncoder().encodeToString(s.getBytes("UTF-8")); }
        catch (Exception e) { return ""; }
    }
    public static String decode(String s) {
        try { return new String(java.util.Base64.getDecoder().decode(s), "UTF-8"); }
        catch (Exception e) { return ""; }
    }
}
