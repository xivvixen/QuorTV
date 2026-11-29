package android.os;
/** 最小兼容桩：Init 字段含 android.os.Handler。 */
public class Handler {
    public Handler() {}
    public Handler(Looper l) {}
    public boolean post(Runnable r) { if (r != null) r.run(); return true; }
    public boolean postDelayed(Runnable r, long ms) { if (r != null) r.run(); return true; }
}
