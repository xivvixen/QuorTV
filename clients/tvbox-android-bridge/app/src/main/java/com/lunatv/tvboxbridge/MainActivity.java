package com.lunatv.tvboxbridge;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.widget.TextView;

public class MainActivity extends Activity {
    static {
        try {
            System.loadLibrary("bridge_abi");
        } catch (Throwable ignored) {}
    }

    public static native String nativeAbi();

    public static String safeNativeAbi() {
        try {
            return nativeAbi();
        } catch (Throwable t) {
            return "java-only";
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent svc = new Intent(this, BridgeService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }
        TextView tv = new TextView(this);
        tv.setPadding(40, 80, 40, 40);
        tv.setText("TVBox Android Bridge Active\nAPI: http://127.0.0.1:9966\nProxy: http://127.0.0.1:9978\nNative ABI: " + safeNativeAbi());
        setContentView(tv);
    }
}
