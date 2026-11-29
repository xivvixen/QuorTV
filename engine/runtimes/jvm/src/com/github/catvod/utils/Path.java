package com.github.catvod.utils;
import java.io.*;
public final class Path {
    public static String read(String p) {
        try { return new String(java.nio.file.Files.readAllBytes(new File(p).toPath()), "UTF-8"); }
        catch (Exception e) { return ""; }
    }
    public static boolean write(String p, String s) {
        try { java.nio.file.Files.write(new File(p).toPath(), s.getBytes("UTF-8")); return true; }
        catch (Exception e) { return false; }
    }
    public static File file(String p) { return new File(p); }
}
