package android.os;
/** 最小兼容桩：部分 spider 用 Looper.getMainLooper()/prepare()。 */
public class Looper {
    public static void prepare() {}
    public static void loop() {}
    public static Looper getMainLooper() { return new Looper(); }
    public static Looper myLooper() { return new Looper(); }
}
