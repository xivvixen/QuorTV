package com.github.catvod.crawler;
/** 最小兼容桩：dex spider 的 catch 块调用 SpiderDebug.log(Throwable)。 */
public final class SpiderDebug {
    private SpiderDebug() {}
    public static void log(Throwable t) { if (t != null) System.err.println("[spider] " + t); }
    public static void log(String s) { if (s != null) System.err.println("[spider] " + s); }
}
