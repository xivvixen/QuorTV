package android.text;
/** 最小兼容桩：部分 TVBox spider 用 TextUtils.isEmpty / join。 */
public final class TextUtils {
    private TextUtils() {}
    public static boolean isEmpty(CharSequence s) { return s == null || s.length() == 0; }
    public static String join(CharSequence delimiter, Iterable tokens) {
        StringBuilder sb = new StringBuilder(); boolean first = true;
        if (tokens != null) for (Object t : tokens) { if (!first) sb.append(delimiter); sb.append(t); first = false; }
        return sb.toString();
    }
}
