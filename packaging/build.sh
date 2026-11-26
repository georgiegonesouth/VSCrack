#!/usr/bin/env bash
# Build the VSCrack standalone binary (Node.js Single Executable Application).
#
#   ./packaging/build.sh            → dist/vscrack-<version>-linux-x64[.tar.gz]
#
# Needs: node + npm (any recent version, for postject), curl, tar, sha256sum.
# A static official Node.js runtime is downloaded from nodejs.org (verified
# against SHASUMS256.txt) because distro builds link libnode.so dynamically and
# cannot host a SEA. node-pty uses N-API, so the addon built by `npm install`
# loads in any Node >= the version it was built for.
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

echo "==> Installing production dependencies"
cp package.json package-lock.json "$BUILD/app/"
( cd "$BUILD/app" && npm ci --omit=dev --no-audit --no-fund --loglevel=error )
[ -f "$BUILD/app/node_modules/node-pty/build/Release/pty.node" ] \
  || { echo "node-pty native build missing (need python3, make, g++)"; exit 1; }

echo "==> Staging app"
cp -r server.js public "$BUILD/app/"
# Trim things the runtime never touches.
( cd "$BUILD/app/node_modules/node-pty" && rm -rf prebuilds deps src scripts third_party build/Release/obj.target build/Release/.deps typings )
find "$BUILD/app/node_modules" \( -name '*.md' -o -name '*.ts' -o -name '*.map' -o -name 'test' -o -name 'tests' \) -prune -exec rm -rf {} +
tar -C "$BUILD/app" -czf "$BUILD/app.tgz" .
BUILD_ID="${VERSION}-$(sha256sum "$BUILD/app.tgz" | cut -c1-12)"
printf '{"version":"%s","build":"%s"}\n' "$VERSION" "$BUILD_ID" > "$BUILD/meta.json"

echo "==> Fetching Node.js ${NODE_VERSION} (${ARCH})"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/vscrack-build"; mkdir -p "$CACHE"
NODE_TGZ="node-${NODE_VERSION}-${ARCH}.tar.xz"
if [ ! -f "$CACHE/$NODE_TGZ" ]; then
  curl -fL --progress-bar -o "$CACHE/$NODE_TGZ.part" "https://nodejs.org/dist/${NODE_VERSION}/${NODE_TGZ}"
  curl -fsSL -o "$CACHE/SHASUMS256-${NODE_VERSION}.txt" "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt"
  ( cd "$CACHE" && grep " ${NODE_TGZ}\$" "SHASUMS256-${NODE_VERSION}.txt" | sed "s/${NODE_TGZ}/${NODE_TGZ}.part/" | sha256sum -c - )
  mv "$CACHE/$NODE_TGZ.part" "$CACHE/$NODE_TGZ"
fi
tar -xJf "$CACHE/$NODE_TGZ" -C "$BUILD" "node-${NODE_VERSION}-${ARCH}/bin/node"
RUNTIME="$BUILD/node-${NODE_VERSION}-${ARCH}/bin/node"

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
