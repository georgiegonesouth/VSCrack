#!/usr/bin/env bash
# Build the VSCrack standalone binary (Node.js Single Executable Application).
#
#   ./packaging/build.sh            → dist/vscrack-<version>-linux-x64[.tar.gz]
#
# Needs: node + npm (for npm ci / postject), g++, curl, tar, sha256sum, objdump.
#
# Portability — the binary must run on any x86-64 glibc distro, not just this one:
#  * The runtime is an official static-ish Node.js from nodejs.org (verified
#    against SHASUMS256.txt); distro builds link libnode.so and can't host a SEA.
#  * node-pty's pty.node is compiled here against that runtime's headers (not
#    the distro's, which would link libnode.so), with glibc symbol versions
#    pinned to the baseline (packaging/glibc-compat.h + pty-compat.c). The build
#    fails if the result needs libnode or a glibc newer than the runtime's 2.28.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NODE_VERSION="${NODE_VERSION:-v22.22.0}"
ARCH="linux-x64"
VERSION="$(node -p "require('./package.json').version")"
NAME="vscrack-${VERSION}-${ARCH}"
BUILD="$ROOT/build"
DIST="$ROOT/dist"

rm -rf "$BUILD"; mkdir -p "$BUILD/app" "$DIST"

echo "==> Fetching Node.js ${NODE_VERSION} (${ARCH})"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/vscrack-build"; mkdir -p "$CACHE"
NODE_TGZ="node-${NODE_VERSION}-${ARCH}.tar.xz"
if [ ! -f "$CACHE/$NODE_TGZ" ]; then
  curl -fL --progress-bar -o "$CACHE/$NODE_TGZ.part" "https://nodejs.org/dist/${NODE_VERSION}/${NODE_TGZ}"
  curl -fsSL -o "$CACHE/SHASUMS256-${NODE_VERSION}.txt" "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt"
  ( cd "$CACHE" && grep " ${NODE_TGZ}\$" "SHASUMS256-${NODE_VERSION}.txt" | sed "s/${NODE_TGZ}/${NODE_TGZ}.part/" | sha256sum -c - )
  mv "$CACHE/$NODE_TGZ.part" "$CACHE/$NODE_TGZ"
fi
tar -xJf "$CACHE/$NODE_TGZ" -C "$BUILD" "node-${NODE_VERSION}-${ARCH}/bin/node" "node-${NODE_VERSION}-${ARCH}/include"
RUNTIME="$BUILD/node-${NODE_VERSION}-${ARCH}/bin/node"

echo "==> Installing production dependencies"
cp package.json package-lock.json "$BUILD/app/"
( cd "$BUILD/app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error )

echo "==> Compiling portable node-pty addon"
PTY="$BUILD/app/node_modules/node-pty"
OBJ="$BUILD/obj"; mkdir -p "$OBJ" "$PTY/build/Release"
CFLAGS=(-O2 -fPIC -fvisibility=hidden -include "$ROOT/packaging/glibc-compat.h")
gcc "${CFLAGS[@]}" -c packaging/pty-compat.c -o "$OBJ/compat.o"
g++ "${CFLAGS[@]}" -std=c++17 -fexceptions -DNAPI_CPP_EXCEPTIONS -DBUILDING_NODE_EXTENSION \
  -DNODE_GYP_MODULE_NAME=pty -I "$BUILD/node-${NODE_VERSION}-${ARCH}/include/node" \
  -I "$BUILD/app/node_modules/node-addon-api" -c "$PTY/src/unix/pty.cc" -o "$OBJ/pty.o"
g++ -shared -Wl,--as-needed -o "$PTY/build/Release/pty.node" "$OBJ/pty.o" "$OBJ/compat.o"
ADDON="$PTY/build/Release/pty.node"
if objdump -p "$ADDON" | grep -q 'NEEDED.*libnode'; then echo "pty.node links libnode — not portable"; exit 1; fi
MAXGLIBC="$(objdump -T "$ADDON" | grep -oE 'GLIBC_[0-9.]+' | sort -Vu | tail -1)"
if [ "$(printf '%s\nGLIBC_2.28\n' "$MAXGLIBC" | sort -V | tail -1)" != "GLIBC_2.28" ]; then
  echo "pty.node needs $MAXGLIBC (> GLIBC_2.28) — not portable"; exit 1
fi
echo "    pty.node OK (max $MAXGLIBC, no libnode)"
"$RUNTIME" -e '
  const p = require(process.argv[1]).spawn("/bin/sh", ["-c", "test -t 0 && echo PTY_OK"], {});
  let o = ""; p.onData((d) => (o += d));
  p.onExit(() => process.exit(o.includes("PTY_OK") ? 0 : 1));' "$PTY" \
  || { echo "pty.node smoke test failed"; exit 1; }

echo "==> Staging app"
cp -r server.js public "$BUILD/app/"
# Trim things the runtime never touches.
( cd "$BUILD/app/node_modules/node-pty" && rm -rf prebuilds deps src scripts third_party build/Release/obj.target build/Release/.deps typings )
find "$BUILD/app/node_modules" \( -name '*.md' -o -name '*.ts' -o -name '*.map' -o -name 'test' -o -name 'tests' \) -prune -exec rm -rf {} +
tar -C "$BUILD/app" -czf "$BUILD/app.tgz" .
BUILD_ID="${VERSION}-$(sha256sum "$BUILD/app.tgz" | cut -c1-12)"
printf '{"version":"%s","build":"%s"}\n' "$VERSION" "$BUILD_ID" > "$BUILD/meta.json"

echo "==> Building SEA blob"
cp packaging/sea-main.js vscrack.svg "$BUILD/"
cat > "$BUILD/sea-config.json" <<EOF
{
  "main": "sea-main.js",
  "output": "sea-prep.blob",
  "disableExperimentalSEAWarning": true,
  "useCodeCache": false,
  "assets": { "app.tgz": "app.tgz", "meta.json": "meta.json", "vscrack.svg": "vscrack.svg" }
}
EOF
( cd "$BUILD" && "$RUNTIME" --experimental-sea-config sea-config.json )

echo "==> Injecting blob"
OUT="$DIST/$NAME"
cp "$RUNTIME" "$OUT"
npx --yes postject@1.0.0-alpha.6 "$OUT" NODE_SEA_BLOB "$BUILD/sea-prep.blob" \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
chmod 755 "$OUT"

echo "==> Packaging release tarball"
PKG="$BUILD/$NAME"; mkdir -p "$PKG"
cp "$OUT" "$PKG/vscrack"
cp LICENSE README.md vscrack.svg "$PKG/"
cp packaging/install.sh "$PKG/install.sh"; chmod 755 "$PKG/install.sh"
tar -C "$BUILD" -czf "$DIST/$NAME.tar.gz" "$NAME"
( cd "$DIST" && sha256sum "$NAME" "$NAME.tar.gz" > SHA256SUMS )

echo
ls -lh "$DIST"
