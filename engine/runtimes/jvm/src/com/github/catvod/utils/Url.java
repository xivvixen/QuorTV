package com.github.catvod.utils;
import java.net.*;
public final class Url {
    public static String join(String base, String rel) {
        try { return new URL(new URL(base), rel).toString(); }
        catch (Exception e) { return rel; }
    }
    public static String encode(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); }
        catch (Exception e) { return s; }
    }
}
