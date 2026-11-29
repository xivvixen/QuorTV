package android.net;
public class UrlQuerySanitizer {
  public UrlQuerySanitizer(){} public UrlQuerySanitizer(String u){}
  public void registerParameter(String k, ValueSanitizer v){}
  public String getValue(String k){return null;}
  public static class ValueSanitizer {}
  public static class IllegalCharacterValueSanitizer extends ValueSanitizer {}
}
