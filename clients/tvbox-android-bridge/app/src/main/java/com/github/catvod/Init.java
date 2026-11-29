package com.github.catvod;

import android.app.Application;
import android.content.Context;

public class Init {
    private static volatile Application sApp;

    public static void set(Application app) {
        sApp = app;
    }

    public static Application get() {
        return sApp;
    }

    public static Context context() {
        return sApp != null ? sApp.getApplicationContext() : null;
    }
}
