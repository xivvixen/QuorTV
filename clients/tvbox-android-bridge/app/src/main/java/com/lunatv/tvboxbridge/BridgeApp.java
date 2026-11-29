package com.lunatv.tvboxbridge;

import android.app.Application;

import com.github.catvod.Init;
import com.github.catvod.Proxy;

public class BridgeApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        Init.set(this);
        Proxy.set(9978);
    }
}
