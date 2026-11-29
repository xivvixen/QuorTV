package android.util;
/** 最小兼容桩：TVBox Guard/Proxy 类常用 android.util.Base64.decode(String,int)。 */
public final class Base64 {
    private Base64() {}
    public static byte[] decode(String str, int flags) {
        if (str == null) return new byte[0];
        try { return java.util.Base64.getDecoder().decode(str); }
        catch (Exception e) {
            try { return java.util.Base64.getMimeDecoder().decode(str); } catch (Exception e2) { return new byte[0]; }
        }
    }
    public static String encodeToString(byte[] input, int flags) {
        return java.util.Base64.getEncoder().encodeToString(input == null ? new byte[0] : input);
    }
    public static byte[] encode(byte[] input, int flags) {
        return java.util.Base64.getEncoder().encode(input == null ? new byte[0] : input);
    }
}
