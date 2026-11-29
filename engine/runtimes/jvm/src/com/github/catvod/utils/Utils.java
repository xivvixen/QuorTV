package com.github.catvod.utils;
import java.util.*;
public final class Utils {
    public static boolean isEmpty(String s) { return s == null || s.length() == 0; }
    public static String toString(Object o) { return o == null ? "" : String.valueOf(o); }
    public static String join(List<String> l, String sep) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; l != null && i < l.size(); i++) { if (i > 0) b.append(sep); b.append(l.get(i)); }
        return b.toString();
    }
}
