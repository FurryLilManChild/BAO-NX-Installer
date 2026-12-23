// bao-nx-installer (2026-12-22): the shaders already made, kept by the browser (its private file system, OPFS), so a
// closed tab or a cancelled download does not lose hours of work: this game has about 50,000 shaders. One file per
// release (the name holds the hash of the tools that make the shaders), records only added at its end:
//   "BAOJ" u32 bytes of JSON, u32 bytes of data, the JSON ({ sha, name, size, mask, numbers, frame (its length),
//   variants: [[key (hex), length], ...] or null when they were not compiled }), then the frame and the variants.
// The two dictionaries (lib/build.js makeDictionaries) come first: { dict: 'glsl' or 'dksh', frame }, then the bytes.
// A record cut short (the tab closed while it was written) ends the file: it is cut off and made again.
const MAGIC = 0x4a4f4142;

export function encodeRecord(r) {
  if (r.dict) return frameOf({ dict: r.dict, frame: r.bytes.length }, [r.bytes]);
  return frameOf({
    sha: r.sha, name: r.name, size: r.size, mask: [...r.mask],
    numbers: { ...r.numbers, hash: r.numbers.hash.toString(16) }, frame: r.frame.length,
    variants: r.variants && r.variants.map(([k, b]) => [k.toString(16), b.length]),
  }, [r.frame, ...(r.variants || []).map(([, b]) => b)]);
}

function frameOf(json, parts) {
  const head = new TextEncoder().encode(JSON.stringify(json));
  const data = parts.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(12 + head.length + data);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, head.length, true);
  dv.setUint32(8, data, true);
  out.set(head, 12);
  let at = 12 + head.length;
  for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}

function decodeRecord(json, data) {
  const h = JSON.parse(new TextDecoder().decode(json));
  if (h.dict) return { dict: h.dict, bytes: data.slice(0, h.frame) };
  let at = h.frame;
  const variants = h.variants && h.variants.map(([k, n]) => { at += n; return [BigInt('0x' + k), data.slice(at - n, at)]; });
  return { sha: h.sha, name: h.name, size: h.size, mask: Uint32Array.from(h.mask), frame: data.slice(0, h.frame),
           numbers: { ...h.numbers, hash: BigInt('0x' + h.numbers.hash) }, variants };
}

// file: { size(), read(offset, length) -> Uint8Array, write(offset, bytes), truncate(size), flush(), close() }, all
// synchronous. Returns { records, add(record), close() }.
export function openJournal(file) {
  const records = [];
  let at = 0;
  const end = file.size();
  while (at + 12 <= end) {
    const h = file.read(at, 12);
    const dv = new DataView(h.buffer, h.byteOffset, 12);
    const json = dv.getUint32(4, true), data = dv.getUint32(8, true);
    if (dv.getUint32(0, true) !== MAGIC || at + 12 + json + data > end) break;
    try {
      const body = file.read(at + 12, json + data);
      records.push(decodeRecord(body.subarray(0, json), body.subarray(json)));
    } catch (e) {
      break;
    }
    at += 12 + json + data;
  }
  if (at !== end) file.truncate(at);
  let since = 0;
  return {
    records,
    add(record) {
      if (at < 0) return;  // no longer saving: add threw once
      const bytes = encodeRecord(record);
      try {
        file.write(at, bytes);
      } catch (e) {
        try { file.truncate(at); } catch { /* the next run stops at the cut record */ }
        at = -1;
        throw e;
      }
      at += bytes.length;
      if (++since >= 64) { file.flush(); since = 0; }
    },
    close() { file.flush(); file.close(); },
  };
}

// The browser's file for this release (a worker only), older releases' removed; null when the browser has none.
export async function browserJournal(id) {
  const name = `shaders-${id}.bin`;
  try {
    const root = await navigator.storage.getDirectory();
    for await (const old of root.keys()) if (/^shaders-.*\.bin$/.test(old) && old !== name) await root.removeEntry(old);
    const handle = await (await root.getFileHandle(name, { create: true })).createSyncAccessHandle();
    const journal = openJournal({
      size: () => handle.getSize(),
      read: (offset, length) => { const b = new Uint8Array(length); handle.read(b, { at: offset }); return b; },
      write: (offset, bytes) => { if (handle.write(bytes, { at: offset }) !== bytes.length) throw new Error('disk full'); },
      truncate: (n) => handle.truncate(n),
      flush: () => handle.flush(),
      close: () => handle.close(),
    });
    return { ...journal, remove: () => root.removeEntry(name) };
  } catch (e) {
    if (e.name === 'NoModificationAllowedError')
      throw new Error('This page is already making the package in another tab. Go on there, or close that tab and start again here.');
    return null;
  }
}
