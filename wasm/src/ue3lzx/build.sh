#!/usr/bin/env bash
# Builds wasm/ue3lzx.mjs + .wasm (bao-nx-installer, 2026-12-22): the Unreal Engine 3 package block unpacker
# (ue3lzx_wasm.c) over the libmspack lzxd.c the port's SDK links, for lib/ue3.js.
#   BANJO_NX   the base's or a port's checkout              (default: ../bao-nx next to the installer)
#   EMSDK      an emsdk folder with Emscripten 6.0.11       (default: D:/sonic adventure 2/_tools/emsdk)
#   OUT        output folder                                (default: the installer's wasm/)
set -eu
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INSTALLER=$(cd "$HERE/../../.." && pwd)
BANJO_NX=${BANJO_NX:-$INSTALLER/../bao-nx}
BANJO_NX=$(cd "$BANJO_NX" && pwd)
OUT=${OUT:-$INSTALLER/wasm}
mkdir -p "$OUT"
if ! command -v emcc >/dev/null 2>&1; then
  EMSDK=${EMSDK:-"D:/sonic adventure 2/_tools/emsdk"}
  command -v cygpath >/dev/null 2>&1 && EMSDK=$(cygpath -u "$EMSDK")
  [ -f "$EMSDK/.emscripten" ] || { echo "emcc not found and no emsdk at $EMSDK: set EMSDK" >&2; exit 1; }
  export EM_CONFIG="$EMSDK/.emscripten"
  for d in "$EMSDK"/python/*/ "$EMSDK"/node/*/; do PATH="$d:$PATH"; done
  PATH="$EMSDK/upstream/emscripten:$PATH"
fi
echo "emcc: $(emcc --version | head -1)"
MSPACK=$BANJO_NX/sdk/thirdparty/libmspack/libmspack/mspack
BUILD=$HERE/build
mkdir -p "$BUILD"
# XMemCompress writes no pad byte after an odd-sized stored block; lzxd.c skips one (the only change)
grep -c '(lzx->block_length & 1))' "$MSPACK/lzxd.c" | grep -qx 1 || { echo "lzxd.c is not the one this knows" >&2; exit 1; }
sed 's/(lzx->block_length & 1))/0)/' "$MSPACK/lzxd.c" > "$BUILD/lzxd_xmem.c"
emcc -O2 -w -I"$MSPACK" "$HERE/ue3lzx_wasm.c" "$BUILD/lzxd_xmem.c" -o "$OUT/ue3lzx.mjs" \
  -sEXPORT_NAME=createUe3LzxModule -sEXPORT_ES6=1 -sMODULARIZE=1 -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_FUNCTIONS=_ue3_unpack,_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8 \
  -sENVIRONMENT=web,worker,node
ls -la "$OUT/ue3lzx.mjs" "$OUT/ue3lzx.wasm"
