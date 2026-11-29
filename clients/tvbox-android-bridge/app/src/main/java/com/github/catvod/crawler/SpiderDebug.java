package com.github.catvod.crawler;

import android.text.TextUtils;
import android.util.Log;

public class SpiderDebug {
    private static final String TAG = "SpiderDebug";

    public static void log(Throwable th) {
        if (th != null) Log.w(TAG, Log.getStackTraceString(th));
    }

    public static void log(String msg) {
        if (!TextUtils.isEmpty(msg)) Log.d(TAG, msg.length() > 4096 ? msg.substring(0, 4096) : msg);
    }

    public static void log(String tag, String msg, Object... args) {
        if (!TextUtils.isEmpty(msg)) {
            String formatted = (args != null && args.length > 0) ? String.format(msg, args) : msg;
            Log.d(tag == null ? TAG : tag, formatted);
        }
    }
}
