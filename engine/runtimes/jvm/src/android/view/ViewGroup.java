package android.view;
public class ViewGroup {
  public static class LayoutParams {
    public static final int MATCH_PARENT=-1, WRAP_CONTENT=-2;
    public int width, height;
    public LayoutParams(int w,int h){width=w;height=h;}
    public LayoutParams(){width=WRAP_CONTENT;height=WRAP_CONTENT;}
  }
}
