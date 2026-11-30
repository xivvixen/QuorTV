# CI 与发版

## 1. 两个工作流

| 文件 | 触发 | 动作 |
|---|---|---|
| `.github/workflows/ci.yml` | push 到 main / PR / 手动 | Web 构建、引擎离线自检、Docker 构建（不推送） |
| `.github/workflows/release.yml` | push tag `v*` / 手动 | 全平台客户端 + ghcr 镜像 + GitHub Release |

## 2. 发一版

```bash
# 建议先改 VERSION
git add -A && git commit -m "chore: release v1.0.0"
git tag v1.0.0
git push origin main --tags
```

也可以在 Actions 页面手动运行 `release`，填一个 tag 名（不存在会自动创建）。

## 3. 产物清单

| Release 文件 | 来源 job | 说明 |
|---|---|---|
| `LunaTV-Selene-android.apk` | android | 手机 / 平板通用 APK |
| `LunaTV-Selene-TV-arm64-v8a.apk` | tv | Android TV（官方 Selene-TV 二次开发，arm64） |
| `LunaTV-Selene-TV-armeabi-v7a.apk` | tv | Android TV（老款 32 位盒子） |
| `tvbox-android-bridge.apk` | android | ReDroid 加固 JAR 中转 |
| `LunaTV-Selene-ios-unsigned.ipa` | macos | 未签名，TrollStore/自签 |
| `LunaTV-Selene-macos-arm64.zip` | macos | arm64（Apple Silicon）免安装包 |
| `LunaTV-Selene-macos-arm64.dmg` | macos | arm64 安装包 |
| `LunaTV-Selene-macos-intel.zip` | macos-intel | x86_64（Intel Mac）免安装包 |
| `LunaTV-Selene-linux-x64.tar.gz` | linux | 解压即用（需 libmpv） |
| `LunaTV-Selene-windows-x64.zip` | windows | 解压即用 |
| `ghcr.io/xivvixen/lunatv-box:latest` | docker | 容器镜像 |

单个平台失败不会阻塞 Release：release job 用 `if: always()` 收集已成功的产物。缺哪个就去对应 job 的日志里看。

## 4. 签名（可选）

默认全部走 debug 签名 / 不签名，装得上、能自用。要正式签名：

| Secret | 内容 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore 口令 |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key 口令 |

配置后 android job 会写出 `clients/selene/android/key.properties` 与 keystore，Gradle 自动使用 release 签名。

iOS 正式签名需要 Apple 开发者账号与证书，工作流默认不做（产出未签名 IPA）。

## 5. 镜像

- 推送到 GHCR，使用内置 `GITHUB_TOKEN`（`permissions: packages: write`）
- 标签：`latest` 与 tag 名
- 首次推送后到 GitHub → Packages 里把包设为 public，否则别人 `docker pull` 需要登录

## 6. CI 已知坑

| 现象 | 原因 | 处理 |
|---|---|---|
| Android 报 `Unsupported class file major version` | runner 默认 JDK 21/25 | Flutter 端工作流里 `setup-java 17` 并设 `JAVA_HOME` |
| TV job 46 秒失败、只看到 daemon 栈 | `clients/selene-tv` 的 Gradle 9.3.1 + `gradle-daemon-jvm.properties` 要求 JDK 21，工作流却给 17 | TV job 用 `java-version: "21"`（已修） |
| Linux 构建 `mimalloc Integrity check failed` | 上游 tar.gz 重新打包导致 MD5 漂移 | 工作流会在 `flutter pub get` 后自动改 pub-cache 里的 MD5 |
| Windows 产物只有 exe | install prefix 指到 Program Files | 工作流会同时检查两处目录，找不到完整产物就失败 |
| macOS job 慢 | 首次 `pod install` + Xcode 索引 | 正常，后续有缓存 |
| GHCR push 403 | 仓库 Settings → Actions 权限不足 | 确认 workflow 的 `permissions` 含 `packages: write` |
| Release 里少文件 | 某个 job 失败 | 看该 job 日志；release job 不会因此整体失败 |

## 7. 版本号

- `VERSION`：项目版本（用于展示）
- `web/VERSION.txt`：Web 端版本（上游遗留）
- Release tag：`vX.Y.Z`

三者不强制同步，但建议发版时一起改。
