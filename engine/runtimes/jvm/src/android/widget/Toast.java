package android.widget;
/** 最小兼容桩：Init.show() 可能用 Toast。 */
public class Toast {
    public static Toast makeText(android.content.Context c, CharSequence s, int d) { return new Toast(); }
    public void show() {}
}
