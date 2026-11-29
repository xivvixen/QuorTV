package org.tinylog.provider;
public interface LoggingProvider {
  void log(int depth,String tag,Object level,Throwable t,Object msg,Object[] args);
}
