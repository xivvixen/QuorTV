package com.github.catvod;

public class Proxy {
    private static volatile int port = 9978;

    public static void set(int p) {
        Proxy.port = p;
    }

    public static int getPort() {
        return port;
    }

    public static String getUrl() {
        return getUrl(true);
    }

    public static String getUrl(boolean local) {
        return "http://127.0.0.1:" + getPort() + "/proxy";
    }
}
