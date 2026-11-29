package com.github.catvod.crawler;
public class SpiderReq {
    private Object resp;
    public SpiderReq(Object resp) { this.resp = resp; }
    public Object getResp() { return resp; }
    public void setResp(Object r) { this.resp = r; }
}
