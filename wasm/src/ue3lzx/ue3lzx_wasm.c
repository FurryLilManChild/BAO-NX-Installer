/* bao-nx-installer (2026-12-22): one block of an Unreal Engine 3 package (Xbox 360, XMemCompress), for lib/ue3.js.
 * A block is LZX frames, each with its own header: 2 bytes of compressed size (32 KB unpacked), or 0xFF and two sizes
 * for a shorter last frame. The headers are dropped and libmspack's lzxd.c (LGPL-2.1, the port's copy) unpacks the rest,
 * as bao-nx's tools/dmc_ue3_shader_scan.cpp does; build.sh takes out the byte lzxd.c skips after an odd-sized stored
 * block, which XMemCompress does not write.
 * Exported: ue3_unpack(src, src_len, dst, dst_len, window_bits) -> 0, or libmspack's error code. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <sys/types.h>

#include "lzx.h"
#include "mspack.h"

typedef struct {
  unsigned char* data;
  size_t size, at;
} mem_file;

static int mem_read(struct mspack_file* file, void* buffer, int chars) {
  mem_file* f = (mem_file*)file;
  size_t n = f->size - f->at;
  if ((size_t)chars < n) n = (size_t)chars;
  memcpy(buffer, f->data + f->at, n);
  f->at += n;
  return (int)n;
}

static int mem_write(struct mspack_file* file, void* buffer, int chars) {
  mem_file* f = (mem_file*)file;
  if ((size_t)chars > f->size - f->at) return -1;
  memcpy(f->data + f->at, buffer, (size_t)chars);
  f->at += (size_t)chars;
  return chars;
}

static void* mem_alloc(struct mspack_system* sys, size_t chars) {
  (void)sys;
  return calloc(chars, 1);
}
static void mem_free(void* p) { free(p); }
static void mem_copy(void* src, void* dst, size_t n) { memcpy(dst, src, n); }
static void mem_message(struct mspack_file* f, const char* format, ...) {
  (void)f;
  (void)format;
}

int ue3_unpack(const unsigned char* src, uint32_t src_len, unsigned char* dst, uint32_t dst_len, int window_bits) {
  unsigned char* frames = malloc(src_len ? src_len : 1);
  if (!frames) return 100;
  uint32_t at = 0, out = 0, unpacked = 0;
  while (at + 2 <= src_len && unpacked < dst_len) {
    uint32_t u = 0x8000, c;
    if (src[at] == 0xFF) {
      if (at + 5 > src_len) break;
      u = ((uint32_t)src[at + 1] << 8) | src[at + 2];
      c = ((uint32_t)src[at + 3] << 8) | src[at + 4];
      at += 5;
    } else {
      c = ((uint32_t)src[at] << 8) | src[at + 1];
      at += 2;
    }
    if (!c || at + c > src_len) break;
    memcpy(frames + out, src + at, c);
    at += c;
    out += c;
    unpacked += u;
  }
  struct mspack_system sys;
  memset(&sys, 0, sizeof(sys));
  sys.read = mem_read;
  sys.write = mem_write;
  sys.alloc = mem_alloc;
  sys.free = mem_free;
  sys.copy = mem_copy;
  sys.message = mem_message;
  mem_file in = {frames, out, 0}, to = {dst, dst_len, 0};
  int rc = 101;
  struct lzxd_stream* lzx = lzxd_init(&sys, (struct mspack_file*)&in, (struct mspack_file*)&to, window_bits, 0, 0x8000,
                                      (off_t)dst_len, 0);
  if (lzx) {
    rc = lzxd_decompress(lzx, (off_t)dst_len);
    lzxd_free(lzx);
  }
  free(frames);
  return rc ? rc : (to.at == dst_len ? 0 : 102);
}
