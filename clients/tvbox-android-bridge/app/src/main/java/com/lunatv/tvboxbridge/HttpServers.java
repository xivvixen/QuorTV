package com.lunatv.tvboxbridge;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

import fi.iki.elonen.NanoHTTPD;

public class HttpServers {
    private static final String TAG = "BridgeHttpServers";

    static byte[] readRawBody(NanoHTTPD.IHTTPSession session) throws IOException {
        String clHeader = session.getHeaders().get("content-length");
        int contentLength = -1;
        if (clHeader != null) {
            try {
                contentLength = Integer.parseInt(clHeader.trim());
            } catch (NumberFormatException ignored) {}
        }
        InputStream is = session.getInputStream();
        ByteArrayOutputStream baos = new ByteArrayOutputStream(contentLength > 0 ? contentLength : 8192);
        byte[] buf = new byte[16384];
        int remaining = contentLength;
        while (remaining != 0) {
            int toRead = remaining > 0 ? Math.min(buf.length, remaining) : buf.length;
            int n = is.read(buf, 0, toRead);
            if (n <= 0) break;
            baos.write(buf, 0, n);
            if (remaining > 0) remaining -= n;
        }
        return baos.toByteArray();
    }

    static NanoHTTPD.Response jsonResponse(NanoHTTPD.Response.IStatus status, JSONObject obj) {
        NanoHTTPD.Response r = NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", obj.toString());
        r.addHeader("Access-Control-Allow-Origin", "*");
        return r;
    }

    static NanoHTTPD.Response handleProxyArray(Object[] rs) {
        if (rs == null || rs.length < 3) {
            return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.NOT_FOUND, "text/plain", "Empty proxy result");
        }
        int code = 200;
        if (rs[0] instanceof Integer) code = (Integer) rs[0];
        String mime = rs[1] != null ? String.valueOf(rs[1]) : "application/octet-stream";
        InputStream stream = rs[2] instanceof InputStream ? (InputStream) rs[2] : null;
        if (stream == null) {
            return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.INTERNAL_ERROR, "text/plain", "Null proxy stream");
        }
        final int statusCode = code;
        NanoHTTPD.Response.IStatus st = new NanoHTTPD.Response.IStatus() {
            @Override
            public String getDescription() {
                return statusCode + " Proxy";
            }

            @Override
            public int getRequestStatus() {
                return statusCode;
            }
        };
        NanoHTTPD.Response resp = NanoHTTPD.newChunkedResponse(st, mime, stream);
        if (rs.length > 3 && rs[3] instanceof Map) {
            @SuppressWarnings("unchecked")
            Map<Object, Object> hdrs = (Map<Object, Object>) rs[3];
            for (Map.Entry<Object, Object> e : hdrs.entrySet()) {
                if (e.getKey() == null || e.getValue() == null) continue;
                String k = String.valueOf(e.getKey());
                if ("Content-Length".equalsIgnoreCase(k) || "Transfer-Encoding".equalsIgnoreCase(k)) continue;
                resp.addHeader(k, String.valueOf(e.getValue()));
            }
        }
        resp.addHeader("Access-Control-Allow-Origin", "*");
        return resp;
    }

    public static class BridgeHttpServer extends NanoHTTPD {
        private final JarBridgeManager manager;

        public BridgeHttpServer(Context ctx, int port) {
            super("0.0.0.0", port);
            this.manager = JarBridgeManager.get(ctx);
        }

        @Override
        public Response serve(IHTTPSession session) {
            String uri = session.getUri();
            Method method = session.getMethod();
            try {
                if (method == Method.OPTIONS) {
                    Response r = newFixedLengthResponse(Response.Status.OK, "text/plain", "");
                    r.addHeader("Access-Control-Allow-Origin", "*");
                    r.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
                    r.addHeader("Access-Control-Allow-Headers", "Content-Type");
                    return r;
                }

                if ("/health".equals(uri)) {
                    return jsonResponse(Response.Status.OK, manager.healthInfo());
                }

                if ("/jar/has".equals(uri)) {
                    String key = session.getParms().get("key");
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("exists", manager.hasJar(key));
                    return jsonResponse(Response.Status.OK, o);
                }

                if ("/jar/upload".equals(uri) && method == Method.POST) {
                    String key = session.getParms().get("key");
                    byte[] raw = readRawBody(session);
                    JSONObject res = manager.uploadJar(key, raw);
                    return jsonResponse(Response.Status.OK, res);
                }

                if ("/invoke".equals(uri) && method == Method.POST) {
                    byte[] raw = readRawBody(session);
                    JSONObject req = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                    JSONObject res = manager.invoke(req);
                    return jsonResponse(Response.Status.OK, res);
                }

                if (uri.startsWith("/proxy")) {
                    Map<String, String> params = new HashMap<>(session.getParms());
                    params.putAll(session.getHeaders());
                    return handleProxyArray(manager.proxy(params));
                }

                JSONObject err = new JSONObject();
                err.put("ok", false);
                err.put("error", "Not found: " + uri);
                return jsonResponse(Response.Status.NOT_FOUND, err);
            } catch (Throwable t) {
                Log.e(TAG, "BridgeHttpServer error on " + uri, t);
                JSONObject err = new JSONObject();
                try {
                    err.put("ok", false);
                    err.put("error", t.getClass().getSimpleName() + ": " + String.valueOf(t.getMessage()));
                } catch (Exception ignored) {}
                return jsonResponse(Response.Status.INTERNAL_ERROR, err);
            }
        }
    }

    public static class LocalProxyServer extends NanoHTTPD {
        private final JarBridgeManager manager;

        public LocalProxyServer(Context ctx, int port) {
            super("0.0.0.0", port);
            this.manager = JarBridgeManager.get(ctx);
        }

        @Override
        public Response serve(IHTTPSession session) {
            String uri = session.getUri();
            if ("/health".equals(uri)) {
                return newFixedLengthResponse(Response.Status.OK, "text/plain", "ok");
            }
            Map<String, String> params = new HashMap<>(session.getParms());
            params.putAll(session.getHeaders());
            return handleProxyArray(manager.proxy(params));
        }
    }
}
