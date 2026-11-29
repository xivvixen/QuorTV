# 客户端构建

## 0. 统一前置

| 工具 | 版本 | 说明 |
|---|---|---|
| Flutter | **3.38.5** | 与 `clients/*/.dart_tool/version` 对齐 |
| Dart | 3.10.x | 随 Flutter |
| JDK | **17** | 只认 `JAVA_HOME`；21/25 会让 Gradle 报 `Unsupported class file major version` |
| Android SDK | API 35 | 含 build-tools、platform-tools |
| NDK | 27.0.12077973（bridge）/ 29.0.14033849（selene） | 版本写在各自 `build.gradle` |

```bash
export PATH=/opt/flutter/bin:$PATH
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
flutter --version
```

## 1. Android 手机 / TV

```bash
cd clients/selene
flutter pub get
flutter build apk --release
# 产物：build/app/outputs/flutter-apk/app-release.apk

cd ../selene-tv
flutter pub get
flutter build apk --release
```

说明：

- 没有 `android/key.properties` 时，Gradle 自动回退到 debug 签名，产物可直接安装（自用足够）
- 手机版与 TV 版**包名相同**（`org.moontechlab.selene`），同一台设备只能装一个
- TV 版靠 leanback launcher 出现在电视桌面；校验：`aapt2 dump xmltree app-release.apk --file AndroidManifest.xml | grep -i leanback`

## 2. iOS（未签名）

```bash
cd clients/selene
flutter build ios --release --no-codesign
cd build/ios/iphoneos
mkdir -p Payload && cp -R Runner.app Payload/
zip -qry ../../../../LunaTV-Selene-ios-unsigned.ipa Payload
```

- 必须 `--no-codesign`，否则没有开发者账号会直接失败
- 用 TrollStore / Sideloadly / AltStore 安装

## 3. macOS

```bash
cd clients/selene
flutter build macos --release
APP=build/macos/Build/Products/Release/Selene.app
ditto -c -k --sequesterRsrc --keepParent "$APP" LunaTV-Selene-macos-arm64.zip

mkdir -p dmgroot
cp -R "$APP" dmgroot/
ln -s /Applications dmgroot/Applications
hdiutil create -volname "LunaTV Selene" -srcfolder dmgroot -ov -format UDZO LunaTV-Selene-macos-arm64.dmg
```

- Flutter 的 macOS 产物是**单架构**（在 Apple Silicon 上就是 arm64）。要 Universal 需分别构建再用 `lipo` 合并，CI 默认不做。
- 未签名应用首次启动：右键「打开」，或 `xattr -dr com.apple.quarantine Selene.app`

## 4. Linux

```bash
sudo apt install -y clang cmake ninja-build pkg-config libgtk-3-dev liblzma-dev libmpv-dev mpv
cd clients/selene
flutter build linux --release
```

产物在 `build/linux/x64/release/bundle`（本仓库的 CMakeLists 已把 install prefix 指到 bundle）。

**已知坑：mimalloc MD5 漂移。** `media_kit_libs_linux` 会下载 `mimalloc-2.1.2.tar.gz` 并校验 MD5，GitHub 重新打包后哈希会变：

```text
CMakeLists 期望   eca2941e7ef96fa31521a2dbc499cf8c
GitHub 现在生成   5179c8f5cf1237d2300e2d8559a7bc55
```

修复（CI 里也这么做）：

```bash
P=$(ls -d ~/.pub-cache/hosted/pub.dev/media_kit_libs_linux-*/linux/CMakeLists.txt | head -1)
cp "$P" "$P.orig"
sed -i 's/eca2941e7ef96fa31521a2dbc499cf8c/5179c8f5cf1237d2300e2d8559a7bc55/' "$P"
```

打包：

```bash
tar czf LunaTV-Selene-linux-x64.tar.gz -C build/linux/x64/release/bundle .
```

## 5. Windows

```powershell
cd clients\selene
flutter build windows --release
# 产物目录二选一：
#   build\windows\x64\runner\Release
#   C:\Program Files\<app>\   （install prefix 被改到 Program Files 时）
Compress-Archive -Path build\windows\x64\runner\Release\* -DestinationPath ..\..\LunaTV-Selene-windows-x64.zip
```

判定产物是否完整：目录里必须有 `flutter_windows.dll`、`data\`、`libmpv-2.dll`、ANGLE 的 `libEGL.dll` / `libGLESv2.dll`。只有 exe 说明装到别处了，看 `build\windows\x64\install_manifest.txt`。

**已知坑：mpv 7z 校验失败**（`Integrity check failed`）。不要反复重跑，手工下载 CMakeLists 里指定版本的 7z，校验 MD5 后放到 `build/windows/x64/` 下再构建。

## 6. ReDroid 桥接 APK

```bash
cd clients/tvbox-android-bridge
./gradlew assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

- 只编 `arm64-v8a`
- release 用 debug 证书签名（见 `app/build.gradle`），方便直接 `adb install`
- 用途是给带原生壳的 JAR 做中转，普通用户不需要

## 7. 产物放置

把文件按下面的名字放进仓库根目录 `dist/`，后台「客户端下载」就会显示：

```text
LunaTV-Selene-android.apk
LunaTV-Selene-TV-android.apk
LunaTV-Selene-ios-unsigned.ipa
LunaTV-Selene-macos-arm64.zip
LunaTV-Selene-macos-arm64.dmg
LunaTV-Selene-linux-x64.tar.gz
LunaTV-Selene-windows-x64.zip
tvbox-android-bridge.apk
```

文件名与文案的映射在 `web/src/app/api/downloads/route.ts` 的 `ARTIFACT_META`；新增产物记得同步加一条。
