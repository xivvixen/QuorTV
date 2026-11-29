#!/usr/bin/env python3
"""修补 media_kit_libs_linux 的 mimalloc 静态库构建（Linux 构建必需）。

上游两个叠加 bug，都会让 "flutter build linux" 直接失败：
1. 插件写死的 mimalloc 2.1.2 tar.gz MD5 与 GitHub 现在返回的包不一致，
   CMake 会反复删除重下并最终报 MD5 mismatch。
2. 解压后的构建命令把 "cd out/release" 单独写成一个 COMMAND，而 CMake 的
   COMMAND 之间不共享工作目录、也不做 shell 解析，导致 cmake/make 根本没在
   out/release 里执行，ninja 最后报
   "mimalloc/out/release/mimalloc.o ... missing and no known rule to make it"。

修好后用 cmake -S/-B 的形式构建（不需要 cd）：

    cmake -S <src>/mimalloc-2.1.2 -B <src>/out/release -DCMAKE_BUILD_TYPE=Release
    cmake --build <src>/out/release

用法：
    python3 scripts/fix-media-kit-linux.py            # 自动找 ~/.pub-cache 下的插件
    python3 scripts/fix-media-kit-linux.py <CMakeLists.txt 路径>

幂等：重复执行不会叠加修改。
"""
import glob
import os
import re
import sys

GOOD_MD5 = "5179c8f5cf1237d2300e2d8559a7bc55"

OLD_BLOCK = re.compile(
    r'COMMAND "\$\{CMAKE_COMMAND\}" -E tar xzf "\$\{MIMALLOC_ARCHIVE\}".*?WORKING_DIRECTORY "\$\{MIMALLOC_SRC\}"',
    re.S,
)

NEW_BLOCK = '''COMMAND "${CMAKE_COMMAND}" -E tar xzf "${MIMALLOC_ARCHIVE}"
      COMMAND "${CMAKE_COMMAND}" -S "${MIMALLOC_SRC}/mimalloc-2.1.2" -B "${MIMALLOC_SRC}/out/release" -DCMAKE_BUILD_TYPE=Release -DMI_BUILD_SHARED=OFF -DMI_BUILD_TESTS=OFF
      COMMAND "${CMAKE_COMMAND}" --build "${MIMALLOC_SRC}/out/release" --config Release
      WORKING_DIRECTORY "${MIMALLOC_SRC}"'''


def find_targets(argv):
    if len(argv) > 1:
        return [argv[1]]
    pattern = os.path.expanduser("~/.pub-cache/hosted/pub.dev/media_kit_libs_linux-*/linux/CMakeLists.txt")
    found = sorted(glob.glob(pattern))
    if not found:
        sys.exit("没找到 media_kit_libs_linux，先执行 flutter pub get")
    return found


def patch(path):
    with open(path, encoding="utf-8") as fh:
        src = fh.read()

    out = re.sub(r'set\(MIMALLOC_MD5 "[0-9a-f]{32}"\)', 'set(MIMALLOC_MD5 "%s")' % GOOD_MD5, src)

    if '-S "${MIMALLOC_SRC}/mimalloc-2.1.2"' in out:
        pass  # 已经是修好的版本
    else:
        out, n = OLD_BLOCK.subn(NEW_BLOCK, out)
        if n != 1:
            sys.exit("%s: 没匹配到 mimalloc 构建块（插件版本可能已变），请人工检查" % path)

    if out != src:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(out)
        print("patched: %s" % path)
    else:
        print("already ok: %s" % path)


if __name__ == "__main__":
    for p in find_targets(sys.argv[1:]):
        patch(p)
