package android.net;
public class Uri {
  public static Uri parse(String s){return new Uri();}
  public static String encode(String s){return s;}
  public static String decode(String s){return s;}
  public String getQueryParameter(String k){return null;}
  public String getPath(){return "";}
  public String toString(){return "";}
}
