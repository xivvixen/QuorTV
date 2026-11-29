#!/usr/bin/env bash
# 构建 spider-host.jar + 可选 fixture spider jar
# 纯 JDK：javac --release 11 + jar，不用 gradle/maven；lib/*.jar 只是真实 spider 的可选兼容依赖。
#
#   bash engines/jvm/build.sh          # 构建宿主 + fixture
#   bash engines/jvm/build.sh host     # 只构建宿主
#   bash engines/jvm/build.sh clean    # 清理 out/ dist/
set -eu
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"
MODE="${1:-all}"
if [ "$MODE" = "clean" ]; then rm -rf out dist cache; echo "[jvm] cleaned"; exit 0; fi

echo "[jvm] java: $(java -version 2>&1 | head -1)"
echo "[jvm] javac: $(javac -version 2>&1)"

rm -rf out; mkdir -p out dist
find src -name "*.java" -print > /tmp/webtv-jvm-sources.txt
echo "[jvm] compiling $(wc -l < /tmp/webtv-jvm-sources.txt) source files ..."
javac -encoding UTF-8 --release 11 -d out @/tmp/webtv-jvm-sources.txt

printf "Manifest-Version: 1.0\nMain-Class: com.webtv.host.SpiderHost\n\n" > out/MANIFEST.MF
jar cfm dist/spider-host.jar out/MANIFEST.MF -C out .
echo "[jvm] built dist/spider-host.jar ($(stat -c%s dist/spider-host.jar) bytes)"

if [ "$MODE" = "all" ]; then
  rm -rf out-fixture; mkdir -p out-fixture
  javac -encoding UTF-8 --release 11 -cp dist/spider-host.jar -d out-fixture fixtures/DemoSpider.java
  jar cf dist/fixture-spider.jar -C out-fixture .
  echo "[jvm] built dist/fixture-spider.jar ($(stat -c%s dist/fixture-spider.jar) bytes)"
fi
echo "[jvm] done"
