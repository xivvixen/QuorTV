package com.lunatv.tvboxbridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import com.github.catvod.Init;
import com.github.catvod.Proxy;

public class BridgeService extends Service {
    private static final String TAG = "BridgeService";
    private static final String CHANNEL_ID = "tvbox_bridge";

    private HttpServers.BridgeHttpServer bridgeServer;
    private HttpServers.LocalProxyServer localProxyServer;

    @Override
    public void onCreate() {
        super.onCreate();
        Init.set(getApplication());
        Proxy.set(9978);
        startForegroundNotification();
        startServers();
    }

    private void startForegroundNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "TVBox JAR Bridge", NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        Notification notif = nb
                .setContentTitle("TVBox Android Bridge Running")
                .setContentText("HTTP :9966 / Proxy :9978")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(1, notif);
        }
    }

    private synchronized void startServers() {
        try {
            if (localProxyServer == null) {
                localProxyServer = new HttpServers.LocalProxyServer(this, 9978);
                localProxyServer.start(30000, false);
                Log.i(TAG, "LocalProxyServer listening on :9978");
            }
            if (bridgeServer == null) {
                bridgeServer = new HttpServers.BridgeHttpServer(this, 9966);
                bridgeServer.start(30000, false);
                Log.i(TAG, "BridgeHttpServer listening on :9966");
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to start bridge HTTP servers", t);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startServers();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        try { if (bridgeServer != null) bridgeServer.stop(); } catch (Throwable ignored) {}
        try { if (localProxyServer != null) localProxyServer.stop(); } catch (Throwable ignored) {}
        bridgeServer = null;
        localProxyServer = null;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
