package com.github.catvod.utils;
import java.security.MessageDigest;
public final class MD5 {
    public static String encode(String s) {
        try {
            byte[] d = MessageDigest.getInstance("MD5").digest(s.getBytes("UTF-8"));
            StringBuilder b = new StringBuilder();
            for (byte x : d) b.append(String.format("%02x", x & 0xff));
            return b.toString();
        } catch (Exception e) { return ""; }
    }
}
