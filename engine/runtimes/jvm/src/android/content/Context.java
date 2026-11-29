package android.content;
/** 最小占位：真实 TVBox spider 的 init(Context,String) 需要这个类存在。宿主传 null context。 */
public class Context {
    public Object getSystemService(String name) { return null; }
    public String getPackageName() { return "com.webtv.host"; }
}
