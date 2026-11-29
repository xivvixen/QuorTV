# ReDroid TVBox JAR Bridge 部署说明

`tvbox-android-bridge.apk`（默认取仓库根目录 `dist/tvbox-android-bridge.apk`，可用 `APK_PATH` 覆盖）会打包 `arm64-v8a` 原生桩库 (`libbridge_abi.so`)，使 Android PackageManager 将进程锁定为 `arm64-v8a`，从而通过 `libndk_translation.so` 运行带 `assets/*guard_v8.so` 加固壳的 TVBox JAR，并在 `:9966` 与 `:9978` 暴露统一中转 HTTP 接口给 LunaTV-Box 使用。

## 1. 在 Proxmox VE (PVE) 宿主机开启 `binder_linux`（如需在 LXC 容器内运行 ReDroid）
在 PVE 宿主机执行：
```bash
modprobe binder_linux devices="binder,hwbinder,vndbinder"
```
并在对应 LXC 配置（例如 `/etc/pve/lxc/102.conf`）追加后重启容器：
```text
lxc.mount.entry: /dev/binder dev/binder none bind,optional,create=file
lxc.mount.entry: /dev/hwbinder dev/hwbinder none bind,optional,create=file
lxc.mount.entry: /dev/vndbinder dev/vndbinder none bind,optional,create=file
```

## 2. 启动 ReDroid 并自动安装桥接服务
> 注意：ReDroid 镜像需包含 `libndk_translation`（如常见集成 libndk 的 `redroid/redroid` 衍生镜像或挂载 `libndk` overlay），以支持 `arm64-v8a` 的 `.so` 加固壳。

```bash
cd scripts/redroid        # 在仓库根目录执行
docker compose up -d
bash setup-redroid-bridge.sh 127.0.0.1:5555
```

## 3. LunaTV-Box 引擎对接变量
LunaTV-Box Engine 默认探测 `http://127.0.0.1:9966`；若 ReDroid 部署在独立机器，启动引擎时设置：
```bash
export TVBOX_ANDROID_BRIDGE_URL="http://<ReDroid宿主机IP>:9966"
```
