package android.graphics;
public class Bitmap {
  public enum Config { ARGB_8888, RGB_565, ALPHA_8 }
  public int getWidth(){return 0;} public int getHeight(){return 0;}
  public void recycle(){} public boolean isRecycled(){return false;}
  public static Bitmap createBitmap(int w,int h,Config c){return new Bitmap();}
  public boolean compress(CompressFormat f,int q,java.io.OutputStream o){return false;}
  public enum CompressFormat { JPEG, PNG, WEBP }
}
