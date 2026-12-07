package com.github.catvod.crawler;

import com.github.catvod.Proxy;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.Map;

import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public class SpiderApi {

    public String getAddress(boolean local) {
        return "http://127.0.0.1:" + Proxy.getPort();
    }

    public String getPort() {
        return String.valueOf(Proxy.getPort());
    }

    public void log(String msg) {
        SpiderDebug.log(msg);
    }

    public String multiReq(JsonArray arr) {
        JsonArray results = new JsonArray();
        if (arr == null) return results.toString();
        for (int i = 0; i < arr.size(); i++) {
            JsonElement el = arr.get(i);
            JsonObject itemRes = new JsonObject();
            try {
                String url = "";
                String method = "GET";
                String bodyStr = null;
                JsonObject headersObj = null;
                if (el != null && el.isJsonPrimitive()) {
                    url = el.getAsString();
                } else if (el != null && el.isJsonObject()) {
                    JsonObject obj = el.getAsJsonObject();
                    if (obj.has("url") && !obj.get("url").isJsonNull()) url = obj.get("url").getAsString();
                    if (obj.has("method") && !obj.get("method").isJsonNull()) method = obj.get("method").getAsString().toUpperCase();
                    if (obj.has("body") && !obj.get("body").isJsonNull()) bodyStr = obj.get("body").getAsString();
                    if (obj.has("headers") && obj.get("headers").isJsonObject()) headersObj = obj.getAsJsonObject("headers");
                }
                if (url.isEmpty()) {
                    itemRes.addProperty("code", 0);
                    itemRes.addProperty("body", "");
                    results.add(itemRes);
                    continue;
                }
                Request.Builder rb = new Request.Builder().url(url);
                if (headersObj != null) {
                    for (Map.Entry<String, JsonElement> en : headersObj.entrySet()) {
                        if (en.getValue() != null && !en.getValue().isJsonNull()) {
                            rb.header(en.getKey(), en.getValue().getAsString());
                        }
                    }
                }
                if ("POST".equals(method)) {
                    RequestBody body = RequestBody.create(
                            bodyStr == null ? "" : bodyStr,
                            MediaType.parse("application/x-www-form-urlencoded; charset=utf-8")
                    );
                    rb.post(body);
                } else {
                    rb.get();
                }
                try (Response resp = Spider.client().newCall(rb.build()).execute()) {
                    itemRes.addProperty("code", resp.code());
                    itemRes.addProperty("body", resp.body() != null ? resp.body().string() : "");
                }
            } catch (Throwable t) {
                itemRes.addProperty("code", 0);
                itemRes.addProperty("body", "");
                itemRes.addProperty("error", String.valueOf(t.getMessage()));
            }
            results.add(itemRes);
        }
        return results.toString();
    }

    public String webParse(String url, String ua) {
        if (url == null || url.isEmpty()) return "";
        try {
            Request.Builder rb = new Request.Builder().url(url);
            if (ua != null && !ua.isEmpty()) rb.header("User-Agent", ua);
            try (Response resp = Spider.client().newCall(rb.build()).execute()) {
                return resp.body() != null ? resp.body().string() : "";
            }
        } catch (Throwable ignored) {
            return "";
        }
    }
}
