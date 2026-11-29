package android.graphics;
public class BitmapFactory {
  public static class Options { public boolean inJustDecodeBounds; public int inSampleSize=1; public int outWidth, outHeight; public String outMimeType; }
  public static Bitmap decodeByteArray(byte[] b,int off,int len){return new Bitmap();}
  public static Bitmap decodeByteArray(byte[] b,int off,int len,Options o){return new Bitmap();}
  public static Bitmap decodeStream(java.io.InputStream in){return new Bitmap();}
}
